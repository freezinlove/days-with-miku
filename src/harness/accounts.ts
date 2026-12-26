import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import type { CredentialStore, OAuthCredential } from '@earendil-works/pi-ai';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { LoginError, loginFailure } from '../connection-errors.js';
import { redactLoginDetail } from '../config.js';
import type { ExecutionFactory, Interaction, InteractionAnswer, LoginLink } from './index.js';

// Pi writes the new access token and expiry before returning from refresh.
// Rewriting another provider or reordering JSON fields leaves this stamp intact.
const version = ({ access, refresh, expires, accountId }: OAuthCredential) =>
  createHash('sha256').update(JSON.stringify([access, refresh, expires, accountId])).digest('hex');
export type LoginResult = (provider: string, fingerprint: string, expired: boolean) => void;
type LoginAttempt = { credential: OAuthCredential; refreshStatus?: number };

// Observe Pi's existing reads and locked refreshes. Runtime API keys bypass
// these reads, even if auth.json also contains an OAuth login for the provider.
export class PiLogins {
  private readonly attempts = new AsyncLocalStorage<Map<string, LoginAttempt>>();
  private readonly expired = new Map<string, string>();
  private sequence = 0;
  private readonly latest = new Map<string, number>();
  onResult?: LoginResult;

  // Main chat, workers and explicit checks may finish in a different order.
  begin(): LoginResult {
    const order = ++this.sequence;
    return (provider, fingerprint, expired) => {
      if (order <= (this.latest.get(provider) ?? 0)) return;
      this.latest.set(provider, order);
      if (expired) this.expired.set(provider, fingerprint);
      else if (this.expired.get(provider) === fingerprint) this.expired.delete(provider);
    };
  }
  clear(provider: string) {
    this.latest.set(provider, ++this.sequence);
    this.expired.delete(provider);
  }

  async reconcile(store: CredentialStore, types: Map<string, string>) {
    for (const [id, fingerprint] of this.expired) {
      const current = types.get(id) === 'oauth' && await store.read(id);
      if (this.expired.get(id) === fingerprint && (!current || current.type !== 'oauth' || version(current) !== fingerprint))
        this.expired.delete(id);
    }
    return this.expired;
  }

  observe(store: CredentialStore): CredentialStore {
    const attempts = this.attempts;
    return {
      list: store.list.bind(store), delete: store.delete.bind(store),
      async read(id, options) {
        const credential = await store.read(id, options);
        if (credential?.type === 'oauth') attempts.getStore()?.set(id, { credential });
        else attempts.getStore()?.delete(id);
        return credential;
      },
      async modify(id, change, options) {
        const active = attempts.getStore();
        const saved = await store.modify(id, async current => {
          try { return await change(current); }
          catch (error) {
            // Pi flattens the cause to text in chat. Some providers (Radius)
            // put the HTTP status only on the original cause.
            if (current?.type === 'oauth' && error instanceof Error && error.message.startsWith('OAuth refresh failed for ')) {
              active?.set(id, { credential: current, refreshStatus: (error.cause as { status?: number })?.status });
              // Sanitize before Pi can copy this message into retry notices or history.
              error.message = redactLoginDetail(error.message, current);
            }
            throw error;
          }
        }, options);
        if (saved?.type === 'oauth') active?.set(id, { credential: saved });
        return saved;
      },
    };
  }

  async track<T>(runtime: ModelRuntime, provider: (success: boolean) => string | undefined, request: () => Promise<T>): Promise<T> {
    const report = this.onResult ?? this.begin();
    const attempts = new Map<string, LoginAttempt>();
    try {
      const result = await this.attempts.run(attempts, request);
      const id = provider(true), attempt = id && attempts.get(id);
      if (id && attempt) report(id, version(attempt.credential), false);
      return result;
    } catch (error) {
      const id = provider(false), attempt = id && attempts.get(id);
      if (!id || !attempt || !(error instanceof Error)) throw error;
      const status = attempt.refreshStatus ?? (error as { httpStatus?: number }).httpStatus;
      const failure = loginFailure(error.message, runtime.getProvider(id) ?? { id, name: id }, status);
      if (failure?.expired) report(id, version(attempt.credential), true);
      const detail = redactLoginDetail(error.message, attempt.credential);
      if (failure) throw new LoginError(failure.message, detail, failure.status);
      if (detail !== error.message) throw Object.assign(new Error(detail), { httpStatus: status });
      throw error;
    } finally { attempts.clear(); }
  }
}

export interface LoginState {
  status: 'idle' | 'running' | 'done' | 'failed'; provider?: string; flowId?: string;
  request?: Interaction; messages: string[]; error?: string;
  link?: LoginLink;
}

// One global authentication flow. Credentials stay in Pi's shared credential store.
export class PiAccounts {
  private state: LoginState = { status: 'idle', messages: [] };
  private abort?: AbortController;
  private reply?: (answer: InteractionAnswer) => void;
  private pending?: Promise<void>;
  constructor(private factory: ExecutionFactory, private formatError: (error: unknown) => string,
    private onLogin?: (provider: string) => Promise<void>) {}
  snapshot(): LoginState { return { ...this.state, messages: [...this.state.messages] }; }
  async providers() { return await this.factory.getLoginProviders?.() ?? []; }
  start(provider: string, method: 'api_key' | 'oauth') {
    if (this.state.status === 'running') throw new Error('已有全局登录正在进行');
    if (!this.factory.login) throw new Error('当前执行器不支持登录');
    this.abort = new AbortController(); this.state = { status: 'running', provider, flowId: randomUUID(), messages: [] };
    this.pending = this.factory.login(provider, method, { signal: this.abort.signal,
      notify: (text, link) => {
        this.state.messages = [...this.state.messages, text];
        if (link) this.state.link = link;
      },
      ask: (request, signal) => new Promise(resolve => {
        const id = randomUUID();
        const finish = (value?: InteractionAnswer) => {
          signal?.removeEventListener('abort', cancelled); this.abort?.signal.removeEventListener('abort', cancelled);
          if (this.state.request?.id === id) { this.state.request = undefined; this.reply = undefined; }
          resolve(value);
        };
        const cancelled = () => finish();
        if (signal?.aborted || this.abort?.signal.aborted) { finish(); return; }
        signal?.addEventListener('abort', cancelled, { once: true }); this.abort?.signal.addEventListener('abort', cancelled, { once: true });
        this.state.request = { ...request, id }; this.reply = finish;
      }),
    }).then(async () => { await this.onLogin?.(provider); this.state.status = 'done'; })
      .catch(error => { this.state.status = 'failed'; this.state.error = this.formatError(error); })
      .finally(() => { this.state.request = undefined; this.state.link = undefined; this.reply = undefined; });
    return this.snapshot();
  }
  answer(id: string, value: InteractionAnswer) {
    if (this.state.request?.id !== id) throw new Error('登录交互已经结束，请刷新');
    this.reply?.(value); return this.snapshot();
  }
  cancel(flowId: string) {
    if (this.state.flowId === flowId && this.state.status === 'running') this.abort?.abort();
    return this.snapshot();
  }
  async logout(provider: string) {
    if (this.state.status === 'running') throw new Error('请先完成或取消正在进行的登录');
    if (!this.factory.logout) throw new Error('当前执行器不支持登出');
    await this.factory.logout(provider);
  }
  async close() { this.abort?.abort(); await this.pending; }
}
