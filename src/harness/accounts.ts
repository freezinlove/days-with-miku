import { randomUUID } from 'node:crypto';
import type { ExecutionFactory, Interaction, InteractionAnswer, LoginLink } from './index.js';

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
