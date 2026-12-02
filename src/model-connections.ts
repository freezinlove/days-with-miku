import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readApiKey, rememberModelKeys, type AppConfig, type ModelConfig } from './config.js';

export const relayApis = ['openai-completions', 'openai-responses', 'anthropic-messages'] as const;
export type RelayApi = typeof relayApis[number];
export interface RelayModel extends Pick<ModelConfig, 'input' | 'reasoning' | 'contextWindow' | 'maxTokens'> {
  id: string;
  base?: { provider: string; id: string };
}
export interface Connection {
  id: string; name: string; api: RelayApi; baseUrl: string;
  discovered: string[]; manual: RelayModel[]; retired?: string[];
  legacy?: boolean;
}
type KeyReference = Pick<ModelConfig, 'apiKeyFile' | 'apiKeyEnv'>;
interface ConnectionBook { connections: Connection[]; credentials: Record<string, KeyReference> }

export const bookPath = (dir: string) => join(dir, 'model-connections.json');
export function readBook(config: AppConfig): ConnectionBook {
  const path = bookPath(config.dataDir);
  const book: ConnectionBook = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { connections: [], credentials: {} };
  const m = config.model;
  if (m.baseUrl && m.provider && m.model && relayApis.includes((m.api ?? 'openai-completions') as RelayApi) &&
      !book.connections.some(c => c.id === m.provider)) {
    const { input, reasoning, contextWindow, maxTokens } = m;
    book.credentials[m.provider] ??= { apiKeyEnv: m.apiKeyEnv, apiKeyFile: m.apiKeyFile };
    book.connections.unshift({ id: m.provider, name: m.provider, api: (m.api ?? 'openai-completions') as RelayApi,
      baseUrl: m.baseUrl, discovered: [], manual: [{ id: m.model, input, reasoning, contextWindow, maxTokens }], legacy: true });
  }
  return book;
}

export function connectionKey(config: AppConfig, book: ConnectionBook, provider: string) {
  const ref = book.credentials[provider];
  if (!ref) return;
  const read = (reference: KeyReference) => readApiKey({ ...config, model: { provider, model: '', ...reference } });
  let key = read(ref);
  // Another process can rotate and retire a managed key just after this book was read.
  if (!key && ref.apiKeyFile?.startsWith('model-key-')) {
    const current = readBook(config).credentials[provider];
    if (current && current.apiKeyFile !== ref.apiKeyFile) key = read(current);
  }
  if (key) rememberModelKeys(config.dataDir, [key]);
  return key;
}
export function visibleConnections(config: AppConfig) {
  const book = readBook(config);
  return book.connections.map(({ retired: _retired, ...c }) => ({ ...c, hasKey: Boolean(connectionKey(config, book, c.id)) }));
}

function endpoint(value: unknown, api: RelayApi) {
  const url = new URL(required(value, '接口地址'));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error('请输入不含凭据和查询参数的 HTTP(S) 地址');
  const path = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|messages|models)$/, '');
  // Anthropic's SDK appends /v1/messages; the OpenAI SDK appends /responses or /chat/completions.
  url.pathname = api === 'anthropic-messages' ? path.replace(/\/v1$/, '') : path || '/v1';
  return url.href.replace(/\/$/, '');
}

async function discover(c: Connection, key: string): Promise<string[]> {
  const headers: Record<string, string> = c.api === 'anthropic-messages'
    ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { Authorization: 'Bearer ' + key };
  const first = new URL(c.baseUrl.replace(/\/$/, '') + (c.api === 'anthropic-messages' ? '/v1/models' : '/models'));
  const seen = new Set<string>(), ids = new Set<string>();
  let page = first;
  const signal = AbortSignal.timeout(30000);
  for (;;) {
    if (page.origin !== first.origin || page.username || page.password || seen.has(page.href)) throw Error('模型目录的下一页地址无效');
    seen.add(page.href);
    const res = await fetch(page, { headers, signal, redirect: 'error' });
    if (!res.ok) throw Error('获取模型目录失败 HTTP ' + res.status + (res.status === 401 || res.status === 403 ? '，请核对密钥权限' : '，请核对接口地址'));
    const data = await res.json() as { data?: { id: string }[]; has_more?: boolean; last_id?: string; next?: string; next_page?: string };
    if (!Array.isArray(data.data) || data.data.some(m => typeof m?.id !== 'string' || !m.id.trim())) throw Error('接口没有返回有效的模型目录，可手动添加模型');
    for (const m of data.data) ids.add(m.id);
    const link = data.next || data.next_page || res.headers.get('link')?.match(/<([^>]+)>;\s*rel="?next"?/i)?.[1];
    if (link) page = new URL(link, page);
    else if (data.has_more) {
      const cursor = data.last_id || data.data.at(-1)?.id;
      if (!cursor) throw Error('模型目录缺少分页游标');
      page = new URL(first);
      page.searchParams.set(c.api === 'anthropic-messages' ? 'after_id' : 'after', cursor);
    } else return [...ids];
  }
}
function required(value: unknown, field: string) {
  if (typeof value !== 'string' || !value.trim()) throw Error('请填写' + field);
  return value.trim();
}
function manualModel(value: unknown): RelayModel {
  if (!value || typeof value !== 'object') throw Error('无效的模型描述');
  const m = value as RelayModel;
  const model: RelayModel = { id: required(m.id, '模型 ID') };
  if (m.base) model.base = { provider: required(m.base.provider, '基础提供商'), id: required(m.base.id, '基础模型') };
  if (m.input !== undefined || m.reasoning !== undefined || m.contextWindow !== undefined || m.maxTokens !== undefined) {
    if (!Array.isArray(m.input) || !m.input.length || m.input.some(v => v !== 'image' && v !== 'text') || typeof m.reasoning !== 'boolean' ||
        !Number.isSafeInteger(m.contextWindow) || !(m.contextWindow! > 0) || !Number.isSafeInteger(m.maxTokens) || !(m.maxTokens! > 0)) throw Error('请填写完整的输入类型、推理能力、上下文和输出上限');
    Object.assign(model, { input: m.input, reasoning: m.reasoning, contextWindow: m.contextWindow, maxTokens: m.maxTokens });
  }
  return model;
}

// The server serializes writes. Publish a key reference only after the key exists.
export async function saveConnection(config: AppConfig, input: Record<string, unknown>) {
  const book = readBook(config);
  const existing = book.connections.find(c => c.id === input.id);
  if (input.id && !existing) throw Error('连接不存在');
  const api = input.api ?? existing?.api;
  if (!relayApis.includes(api as RelayApi)) throw Error('请选择接口协议');
  const baseUrl = endpoint(input.baseUrl ?? existing?.baseUrl, api as RelayApi);
  if (existing && (baseUrl !== endpoint(existing.baseUrl, existing.api) || api !== existing.api)) throw Error('要更换协议或地址，请新建连接');
  const c: Connection = existing ?? { id: 'relay-' + randomUUID(), api: api as RelayApi, baseUrl, name: '', discovered: [], manual: [] };
  c.name = required(input.name ?? c.name, '连接名称');
  c.baseUrl = baseUrl;
  const key = typeof input.apiKey === 'string' && input.apiKey.trim() || connectionKey(config, book, c.id);
  if (!key) throw Error('请填写该连接的 API Key');
  if (input.manual) {
    const m = manualModel(input.manual);
    c.manual = [...c.manual.filter(old => old.id !== m.id), m];
  }
  let warning: string | undefined;
  if (!existing || input.apiKey || input.refresh) {
    try {
      const ids = await discover({ ...c, baseUrl }, key);
      c.retired = [...new Set([...(c.retired ?? []), ...c.discovered])].filter(id => !ids.includes(id));
      c.discovered = ids;
    } catch (error) {
      warning = (error instanceof Error ? error.message : String(error)).split(key).join('[redacted]');
    }
  }
  if (!existing) book.connections.push(c);
  writeBook(config, book, c.id, input.apiKey ? key : undefined);
  return { id: c.id, warning };
}

export function savePresetKey(config: AppConfig, provider: string, key: string) {
  const book = readBook(config);
  writeBook(config, book, provider, key.trim());
}

function writeBook(config: AppConfig, book: ConnectionBook, provider: string, key?: string) {
  const previous = book.credentials[provider]?.apiKeyFile;
  const next = key ? 'model-key-' + randomUUID() : undefined;
  const path = bookPath(config.dataDir), tmp = path + '.' + randomUUID();
  try {
    if (next && key) {
      writeFileSync(join(config.dataDir, next), key + '\n', { mode: 0o600, flag: 'wx' });
      book.credentials[provider] = { apiKeyFile: next };
      rememberModelKeys(config.dataDir, [key]);
    }
    writeFileSync(tmp, JSON.stringify(book, null, 2), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
  } catch (error) {
    if (next) rmSync(join(config.dataDir, next), { force: true });
    throw error;
  } finally { rmSync(tmp, { force: true }); }
  if (next && previous && /^model-key-[0-9a-f-]{36}$/.test(previous) && !Object.values(book.credentials).some(r => r.apiKeyFile === previous)) {
    rmSync(join(config.dataDir, previous), { force: true });
  }
}
