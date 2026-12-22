import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { ownTimeRole } from '../src/companion/index.js';
import { temporary } from './helpers.js';

export type Packet = Record<string, any>;
type ToolCall = { name: string; args: Packet; preamble?: string };
export function answer(response: ServerResponse, content: string | ToolCall | ToolCall[], inputTokens = 10, finish?: 'length', cachedTokens?: number) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const tool = typeof content !== 'string';
  const calls = !tool ? [] : Array.isArray(content) ? content : [content];
  const delta = tool ? { role: 'assistant', content: calls[0]?.preamble, tool_calls: calls.map((call, index) => ({ index, id: index ? `call-fixture-${index}` : 'call-fixture',
    type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } })) } : { role: 'assistant', content };
  const usage = { prompt_tokens: inputTokens, completion_tokens: 1, total_tokens: inputTokens + 1,
    prompt_tokens_details: cachedTokens === undefined ? undefined : { cached_tokens: cachedTokens } };
  for (const [value, finish_reason] of [[delta, null], [{}, finish ?? (tool ? 'tool_calls' : 'stop')]]) response.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta: value, finish_reason }], usage })}\n\n`);
  response.end('data: [DONE]\n\n');
}

const ownTimeHeading = ownTimeRole.split('\n')[0]!;

/** `ownTime: true` passes her own-time turns to `respond` instead of ending them at once. */
export async function fixture(settings: Packet = {}, respond: (input: Packet, response: ServerResponse) => void = (_input, response) => answer(response, 'FINAL_FIXTURE'),
  contextWindow = 65536, { ownTime = false } = {}) {
  const tmp = temporary(), cwd = tmp.dir('project'), config = loadConfig(tmp.dir('state')), pi = tmp.dir('state/pi');
  const requests: Packet[] = [];
  const server = createServer((incoming, response) => { void (async () => {
    const chunks: Buffer[] = []; for await (const chunk of incoming) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString());
    // A fresh backend may start her own time at once; these tests are about other turns, so it ends quietly.
    if (!ownTime && JSON.stringify(input.messages?.[0] ?? '').includes(ownTimeHeading)) return answer(response, '没什么要说的。');
    requests.push(input); respond(input, response);
  })().catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  config.model = { provider: 'fixture', model: 'fixture' };
  writeFileSync(join(pi, 'settings.json'), JSON.stringify({ cacheWarming: 'off', ...settings }));
  writeFileSync(join(pi, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: `http://127.0.0.1:${address.port}/v1`, api: 'openai-completions', apiKey: 'test-fixture-not-secret',
    models: [{ id: 'fixture', reasoning: true, input: ['text', 'image'], contextWindow, maxTokens: 4096 }],
  } } }));
  return { tmp, cwd, config, pi, requests, async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); tmp.cleanup(); } };
}
