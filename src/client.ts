import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import type { ConnectionInfo, RoomAction, RoomActionRequest, ServerEvent, TypingReceipt, TypingRequest, TypingState } from './protocol.js';

export function connection(dataDir: string): ConnectionInfo {
  try { return JSON.parse(readFileSync(resolve(dataDir, 'server.json'), 'utf8')); }
  catch { throw new Error('后台尚未启动；请先运行 npm run cli -- start'); }
}

// A local install path belongs to the invoking terminal, not the backend cwd.
// Sources copied from Pi's package list are passed unchanged when uninstalling.
export function installSource(source: string): string {
  source = source.trim();
  if (source.startsWith('{')) return source;
  const path = source.replace(/^"|"$/g, '');
  return /^\.{1,2}([\\/]|$)/.test(path) || existsSync(resolve(path)) ? resolve(path) : source;
}

export async function request<T = unknown>(dataDir: string, path: string, body?: unknown, timeoutMs = 15000): Promise<T> {
  const info = connection(dataDir);
  const payload = body === undefined ? undefined : JSON.stringify(body);
  let response: Response, result: T & { error?: string };
  try {
    response = await fetch(`http://127.0.0.1:${info.port}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' },
      body: payload,
      signal: AbortSignal.timeout(timeoutMs),
    });
    result = await response.json() as T & { error?: string };
  } catch (error) {
    if (path === '/messages' && payload !== undefined)
      throw new Error('发送结果待确认，请重连后核对聊天记录，再决定是否重发。', { cause: error });
    if ((path === '/diary' || path === '/diary/comment') && payload !== undefined)
      throw new Error('未收到保存回执，请先核对日记，避免重复提交。', { cause: error });
    throw error;
  }
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
  return result;
}

export function sendTyping(dataDir: string, state: TypingState, composerId: string): Promise<TypingReceipt> {
  const { draft, clearedAt, pickerAt } = state;
  return request<TypingReceipt>(dataDir, '/typing', { draft, clearedAt, pickerAt, composerId } satisfies TypingRequest);
}

export function sendRoomAction(dataDir: string, action: RoomAction | null, composerId: string) {
  return request(dataDir, '/room-action', { action, composerId } satisfies RoomActionRequest, 2500);
}

export async function events(dataDir: string, receive: (event: ServerEvent) => void, signal: AbortSignal,
  onConnection?: (connected: boolean) => void, options?: { desktop: boolean }): Promise<void> {
  while (!signal.aborted) {
    try {
      const info = connection(dataDir);
      const response = await fetch(`http://127.0.0.1:${info.port}/events${options?.desktop ? '?client=desktop' : ''}`, { headers: { Authorization: `Bearer ${info.token}` }, signal });
      if (!response.ok || !response.body) throw new Error('事件连接不可用');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      try {
        while (!signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          let end: number;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const message = buffer.slice(0, end); buffer = buffer.slice(end + 2);
            if (message.startsWith('data: ')) {
              const event = JSON.parse(message.slice(6)) as ServerEvent;
              receive(event);
              if (event.type === 'snapshot') onConnection?.(true);
            }
          }
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    } catch { if (signal.aborted) break; }
    if (!signal.aborted) onConnection?.(false);
    await setTimeout(750, undefined, { signal }).catch(() => {});
  }
}
