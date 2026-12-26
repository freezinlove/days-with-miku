import { fork, execFile, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { AppConfig } from '../config.js';
import { readApiKey, redactError } from '../config.js';
import type { ExecutionFactory, ExecutionSession, HarnessEvent, InteractionAnswer, ModelSelection, ModelUsage, SessionDetails, SkillResource } from './index.js';
import type { LoginResult } from './accounts.js';
import { ShellJob } from './shell-job.js';
import { PiSessionFactory } from './pi.js';
import { backfillUsage } from './usage.js';

type OpenOptions = Parameters<ExecutionFactory['open']>[0];
export type ProcessRequest = { id: number; method: 'open' | 'run' | 'steer' | 'abort' | 'dispose' | 'inspect' | 'compact' | 'fork' | 'answer' | 'title' | 'tidy' | 'cancelMaintenance' | 'reviewSkills'; args: unknown[] };
export type WorkCall = { type: 'before-shell' } | { type: 'about-you'; text: string; expected: string }
  | { type: 'companion-inputs'; through?: string }
  | { type: 'tool'; name: string; args: Record<string, unknown> };
export type ProcessMessage = { type: 'response'; id: number; value?: unknown; error?: string }
  | { type: 'login-result'; id: number; provider: string; fingerprint: string; expired: boolean }
  | { type: 'event'; event: HarnessEvent }
  | (WorkCall & { id: number });

// One process per live session. Product queues and state remain entirely in work.
class SessionProcess {
  readonly child: ChildProcess;
  readonly exited: Promise<void>;
  private sequence = 0;
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; login?: LoginResult }>();
  private failure?: Error;
  private aborting = false;
  private job?: ShellJob;
  private shellStarted?: Promise<boolean>;
  private opened = false;
  private apiKey?: string;
  private options: OpenOptions;

  constructor(private config: AppConfig, options: OpenOptions, private readonly recordUsage: (usage: ModelUsage) => void,
    private readonly catalog: PiSessionFactory) {
    this.options = options;
    const source = import.meta.url.endsWith('.ts');
    this.child = fork(fileURLToPath(new URL(source ? './worker-entry.ts' : './worker-entry.js', import.meta.url)), [], {
      cwd: options.cwd, windowsHide: true, detached: process.platform !== 'win32',
      execArgv: source ? ['--import', import.meta.resolve('tsx')] : [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    this.exited = new Promise(resolve => {
      this.child.once('exit', (code, signal) => {
        this.job?.close();
        this.fail(new Error(`Pi 执行进程已退出（code=${code}, signal=${signal}）；核对历史与产物后再继续。`)); resolve();
      });
      this.child.once('error', () => { if (!this.child.pid) resolve(); });
    });
    this.child.once('error', error => this.fail(error));
    // Extensions may write to stdio. IPC carries data, so logs cannot corrupt it.
    this.child.stdout?.resume();
    this.child.stderr?.on('data', data => this.options.onEvent({ type: 'notice', level: 'warning', text: redactError(String(data), this.config, this.apiKey) }));
    this.child.on('message', message => { void this.receive(message as ProcessMessage).catch(error => this.fail(error)); });
  }

  private fail(error: Error) {
    this.failure ??= error;
    for (const request of this.pending.values()) request.reject(this.failure);
    this.pending.clear();
  }

  private async receive(message: ProcessMessage) {
    if (message.type === 'response') {
      const pending = this.pending.get(message.id); this.pending.delete(message.id);
      if (message.error) pending?.reject(new Error(message.error)); else pending?.resolve(message.value);
    } else if (message.type === 'login-result') {
      this.pending.get(message.id)?.login?.(message.provider, message.fingerprint, message.expired);
    } else if (message.type === 'event') {
      if (message.event.type === 'model-usage') this.recordUsage(message.event);
      else this.options.onEvent(message.event);
    }
    else {
      let value: unknown, error: string | undefined;
      try {
        if (message.type === 'before-shell') {
          if (this.aborting) throw new Error('正在停止');
          this.job ??= new ShellJob(this.child.pid!);
          this.shellStarted ??= this.job.send('begin');
          await this.shellStarted;
        } else if (message.type === 'companion-inputs') {
          if (!this.options.companionInputs) throw new Error('当前会话不能读取主聊原话');
          value = await this.options.companionInputs(message.through);
        } else if (message.type === 'about-you') {
          if (!this.options.memoryReview || !this.options.aboutYou) throw new Error('当前会话不能修改关于你的手记');
          await this.options.aboutYou.save(message.text, message.expected);
        } else {
          const tool = this.options.tools?.find(tool => tool.name === message.name);
          if (!tool) throw new Error('当前会话没有此产品工具');
          value = await tool.execute(message.args);
        }
      }
      catch (e) { error = redactError(e, this.config, this.apiKey); }
      if (this.child.connected) this.child.send({ type: 'tool-result', id: message.id, value, error }, () => {});
    }
  }

  request<T>(method: ProcessRequest['method'], ...args: unknown[]): Promise<T> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.sequence;
    return new Promise<T>((resolve, reject) => {
      const login = method === 'run' ? this.catalog.logins.begin() : undefined;
      this.pending.set(id, { resolve: value => resolve(value as T), reject, login });
      this.child.send({ id, method, args } satisfies ProcessRequest, error => {
        if (error) { this.pending.delete(id); reject(error); }
      });
    });
  }

  async open(options: OpenOptions, config: AppConfig, key: string | undefined, webAccess: boolean): Promise<ExecutionSession> {
    this.config = config;
    this.apiKey = key;
    this.options = options;
    const { onEvent: _onEvent, tools, aboutYou, companionInputs, ...rest } = options;
    const { ref } = await this.request<Pick<ExecutionSession, 'ref'>>('open', config, { ...rest,
      aboutYou: aboutYou && { text: aboutYou.text },
      hasCompanionInputs: !!companionInputs,
      tools: tools?.map(({ execute: _execute, ...tool }) => tool) }, key, webAccess);
    this.opened = true;
    return {
      ref, reviewSkills: () => this.request<SkillResource[]>('reviewSkills'), run: (text, attachments, environment) => this.execute('run', text, attachments, environment),
      generateTitle: text => this.request<string | undefined>('title', text),
      tidy: () => this.request<boolean>('tidy'),
      cancelMaintenance: () => { void this.request('cancelMaintenance').catch(() => {}); },
      steer: (text, attachments) => this.request('steer', text, attachments),
      abort: () => this.abort(), dispose: () => this.close(),
      inspect: () => this.request<SessionDetails>('inspect'), compact: text => this.execute('compact', text),
      fork: entryId => this.execute('fork', entryId),
      answer: (id: string, value: InteractionAnswer) => { void this.request('answer', id, value).catch(() => {}); },
    };
  }

  private async execute<T>(method: 'run' | 'compact' | 'fork', ...args: unknown[]): Promise<T> {
    this.aborting = false;
    this.shellStarted = undefined;
    try { return await this.request<T>(method, ...args); } finally { this.aborting = false; }
  }

  async abort() {
    // A second explicit stop is the CLI's force-exit equivalent. No task time limit.
    const force = this.failure || this.aborting || !this.opened;
    this.aborting = true;
    try {
      if (!force) await this.request('abort');
      if (this.shellStarted && !await this.job?.send('stop'))
        throw new Error('无法确认本轮命令及其子进程已经停止，请核对运行状态。');
    } finally {
      if (force) await this.terminate();
    }
  }

  async terminate() {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return this.exited;
    const pid = this.child.pid;
    if (!pid) { this.child.kill(); return; }
    if (process.platform === 'win32') {
      await promisify(execFile)(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
        .catch(error => {
          // Windows can deny process-tree enumeration even for an owned child.
          // Still stop the known Pi process so a blocked extension cannot hang shutdown.
          if (this.child.exitCode !== null || this.child.signalCode !== null || this.child.kill('SIGKILL')) return;
          // Both can fail when Pi has already exited and Node has not delivered its exit event yet.
          try { process.kill(pid, 0); } catch { return; }
          throw error;
        });
    } else { try { process.kill(-pid, 'SIGKILL'); } catch { this.child.kill('SIGKILL'); } }
    await this.exited;
  }

  async close() {
    if (this.failure) { await this.terminate(); return; }
    // Match the installed Pi RpcClient's one-second shutdown grace; never a run deadline.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.request('dispose').catch(() => {}), new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); })]);
    clearTimeout(timer);
    if (this.child.exitCode === null && this.child.signalCode === null) await this.terminate();
  }
}

export class PiFactory implements ExecutionFactory {
  private readonly sessions = new Map<string, SessionProcess>();
  private readonly catalog: PiSessionFactory;
  private readonly apiKey: string | undefined;
  private recordUsage?: (usage: ModelUsage) => void;
  readonly webAccess: boolean;
  constructor(private readonly config: AppConfig, { webAccess = false } = {}) {
    this.webAccess = webAccess;
    this.apiKey = readApiKey(config);
    this.catalog = new PiSessionFactory(config, this.apiKey);
  }
  getModels(currentThinking?: string, selected?: ModelSelection[]) { return this.catalog.getModels(currentThinking, selected); }
  setUsageRecorder(record: (usage: ModelUsage) => void) {
    this.recordUsage = record;
    this.catalog.setUsageRecorder(record);
  }
  backfillUsage(before: number, emit: (batch: readonly ModelUsage[]) => void, signal: AbortSignal) {
    return backfillUsage(join(this.config.dataDir, 'sessions'), before, emit, signal);
  }
  testModel(...args: Parameters<PiSessionFactory['testModel']>) { return this.catalog.testModel(...args); }
  modelEndpoint(model: ModelSelection) { return this.catalog.modelEndpoint(model); }
  getLoginProviders() { return this.catalog.getLoginProviders(); }
  login(...args: Parameters<PiSessionFactory['login']>) { return this.catalog.login(...args); }
  logout(provider: string) { return this.catalog.logout(provider); }
  async open(options: OpenOptions) {
    let child = this.sessions.get(options.id);
    if (!child) {
      child = new SessionProcess(this.config, options, usage => this.recordUsage?.(usage), this.catalog); this.sessions.set(options.id, child);
      const created = child;
      void child.exited.then(() => { if (this.sessions.get(options.id) === created) this.sessions.delete(options.id); });
    }
    try { return await child.open(options, this.config, this.apiKey, this.webAccess); }
    catch (error) { await child.close(); this.sessions.delete(options.id); throw error; }
  }
  async stop(id: string) { await this.sessions.get(id)?.abort(); }
  answer(sessionId: string, id: string, value: InteractionAnswer) { void this.sessions.get(sessionId)?.request('answer', id, value).catch(() => {}); }
  async close() {
    const results = await Promise.allSettled([...this.sessions.values()].map(child => child.close()));
    await this.catalog.close();
    const failed = results.find(result => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
    this.sessions.clear();
  }
  readHistory(ref: string) { return readFile(ref, 'utf8'); }
  readEvidence(...args: Parameters<PiSessionFactory['readEvidence']>) { return this.catalog.readEvidence(...args); }
  readChat(ref: string) { return this.catalog.readChat(ref); }
  readEntries(ref: string, displayWorkUpdates?: boolean) { return this.catalog.readEntries(ref, displayWorkUpdates); }
  readSteps(...args: Parameters<NonNullable<ExecutionFactory['readSteps']>>) { return this.catalog.readSteps(...args); }
  getModelPresets(selected?: ModelSelection[]) { return this.catalog.getModelPresets(selected); }
  presetDirectoryKey(provider: string) { return this.catalog.presetDirectoryKey(provider); }
}
