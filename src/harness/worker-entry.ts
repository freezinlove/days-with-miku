import { configureCache } from '../cache.js';
import { PiSessionFactory } from './pi.js';
import { piNative } from './native.js';
import type { CompanionInputBatch, ExecutionFactory, ExecutionSession } from './index.js';
import type { AppConfig } from '../config.js';
import { redactError } from '../config.js';
import type { ProcessMessage, ProcessRequest, WorkCall } from './process.js';

let factory: PiSessionFactory | undefined, session: ExecutionSession | undefined, config: AppConfig | undefined;
let toolId = 0;
let activeKey: string | undefined;
let opening = Promise.resolve();
const toolCalls = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
const send = (message: ProcessMessage) => { if (process.connected) process.send?.(message, () => {}); };

function callWork(message: WorkCall) {
  return new Promise<unknown>((resolve, reject) => {
    const id = ++toolId;
    toolCalls.set(id, { resolve, reject });
    send({ ...message, id });
  });
}

process.on('message', message => {
  const input = message as ProcessRequest & { type?: string; value?: unknown; error?: string };
  if (input.type === 'tool-result') {
    const call = toolCalls.get(input.id); toolCalls.delete(input.id);
    if (input.error) call?.reject(new Error(input.error)); else call?.resolve(input.value);
    return;
  }
  const result = input.method === 'open' ? opening.then(() => dispatch(input)) : dispatch(input);
  if (input.method === 'open') opening = result.then(() => {}, () => {});
  void result.then(value => send({ type: 'response', id: input.id, value }),
    error => send({ type: 'response', id: input.id, error: config ? redactError(error, config, activeKey) : String(error) }));
});

async function dispatch(input: ProcessRequest): Promise<unknown> {
  const [first, second, third, webAccess] = input.args;
  if (input.method === 'open') {
    config = first as AppConfig;
    if (webAccess) configureCache(config.dataDir);
    activeKey = typeof third === 'string' ? third : undefined;
    factory ??= new PiSessionFactory(config, activeKey, webAccess === true,
      process.platform === 'win32' ? () => callWork({ type: 'before-shell' }) : undefined);
    factory.setUsageRecorder(usage => send({ type: 'event', event: { type: 'model-usage', ...usage } }));
    const options = second as Parameters<ExecutionFactory['open']>[0] & { hasCompanionInputs?: boolean };
    session = await factory.open({ ...options,
      companionInputs: options.hasCompanionInputs
        ? through => callWork({ type: 'companion-inputs', through }) as Promise<CompanionInputBatch> : undefined,
      onEvent: event => send({ type: 'event', event }),
      aboutYou: options.aboutYou && { text: options.aboutYou.text,
        save: async (text, expected) => { await callWork({ type: 'about-you', text, expected }); } },
      tools: options.tools?.map(tool => ({ ...tool, execute: args => callWork({ type: 'tool', name: tool.name, args }) })),
    });
    return { ref: session.ref };
  }
  if (input.method === 'dispose') { await shutdown(); return; }
  if (input.method === 'abort') { for (const call of toolCalls.values()) call.reject(new Error('已停止等待产品工具；操作可能已发生，请核对记录')); toolCalls.clear(); await session?.abort(); return; }
  if (input.method === 'answer') { factory?.answer('', first as string, second as string | boolean | undefined); return; }
  if (!session || !factory) throw new Error('Pi 会话尚未初始化');
  switch (input.method) {
    case 'reviewSkills': return session.reviewSkills?.() ?? [];
    case 'tidy': return session.tidy?.();
    case 'cancelMaintenance': return session.cancelMaintenance?.();
    case 'title': return session.generateTitle?.(first as string);
    case 'run': {
      const { id } = input;
      factory.logins.onResult = (provider, fingerprint, expired) =>
        send({ type: 'login-result', id, provider, fingerprint, expired });
      return session.run(first as string, second as string[] | undefined, third as string | undefined);
    }
    case 'steer': return session.steer(first as string, second as string[] | undefined);
    case 'inspect': return session.inspect?.();
    case 'compact': return session.compact?.(first as string | undefined);
    case 'fork': return session.fork?.(first as string);
  }
}

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  for (const call of toolCalls.values()) call.reject(new Error('后台连接已关闭；工具操作不自动重放'));
  toolCalls.clear();
  try { await session?.abort(); await factory?.close(); }
  finally { (await piNative()).shell.killTrackedDetachedChildren(); if (process.connected) process.disconnect(); }
}
process.once('disconnect', () => { void shutdown().finally(() => process.exit()); });
process.once('SIGTERM', () => { void shutdown().finally(() => process.exit()); });
