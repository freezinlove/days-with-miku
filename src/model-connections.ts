import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readApiKey, rememberModelKeys, type AppConfig, type ModelConfig } from './config.js';
import { modelLimit } from './model-limits.js';

export const relayApis = ['openai-completions', 'openai-responses', 'anthropic-messages'] as const;
export type RelayApi = typeof relayApis[number];
export interface RelayModel extends Pick<ModelConfig, 'input' | 'reasoning' | 'contextWindow' | 'maxTokens'> {
  id: string;
  base?: { provider: string; id: string };
}
export type ModelLimits = Pick<RelayModel, 'contextWindow' | 'maxTokens'>;
export interface ModelChoices { enabled?: string[]; manual: RelayModel[]; tested?: string }
export interface Connection {
  id: string; name: string; api: RelayApi; baseUrl: string;
  discovered: string[]; manual: RelayModel[]; retired?: string[];
  legacy?: boolean; enabled?: string[]; tested?: string; deleted?: boolean; metadata?: Record<string, ModelLimits>;
}
type KeyReference = Pick<ModelConfig, 'apiKeyFile' | 'apiKeyEnv'>;
interface ConnectionBook { connections: Connection[]; credentials: Record<string, KeyReference>; presets?: Record<string, ModelChoices> }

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
  return book.connections.filter(c => !c.deleted).map(({ retired: _retired, ...c }) => ({ ...c, hasKey: Boolean(connectionKey(config, book, c.id)) }));
}

function endpoint(value: unknown, api: RelayApi) {
  const url = new URL(required(value, '接口地址'));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error('请输入不含凭据和查询参数的 HTTP(S) 地址');
  const path = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|messages|models)$/, '');
  // Anthropic's SDK appends /v1/messages; the OpenAI SDK appends /responses or /chat/completions.
  url.pathname = api === 'anthropic-messages' ? path.replace(/\/v1$/, '') : path || '/v1';
  return url.href.replace(/\/$/, '');
}

async function discover(c: Pick<Connection, 'baseUrl' | 'api'>, key: string) {
  const headers: Record<string, string> = c.api === 'anthropic-messages'
    ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { Authorization: 'Bearer ' + key };
  const first = new URL(c.baseUrl.replace(/\/$/, '') + (c.api === 'anthropic-messages' ? '/v1/models' : '/models'));
  const seen = new Set<string>(), ids = new Set<string>();
  const metadata: Record<string, ModelLimits> = Object.create(null);
  let page = first;
  const signal = AbortSignal.timeout(30000);
  for (;;) {
    if (page.origin !== first.origin || page.username || page.password || seen.has(page.href)) throw Error('模型目录的下一页地址无效');
    seen.add(page.href);
    const res = await fetch(page, { headers, signal, redirect: 'error' });
    if (!res.ok) throw Error('获取模型目录失败 HTTP ' + res.status + (res.status === 401 || res.status === 403 ? '，请核对密钥权限' : '，请核对接口地址'));
    const data = await res.json() as { data?: { id: string; context_window?: unknown; context_length?: unknown; contextWindow?: unknown;
      max_output_tokens?: unknown; max_completion_tokens?: unknown; maxTokens?: unknown; top_provider?: { max_completion_tokens?: unknown } }[];
      has_more?: boolean; last_id?: string; next?: string; next_page?: string };
    if (!Array.isArray(data.data) || data.data.some(m => typeof m?.id !== 'string' || !m.id.trim())) throw Error('接口没有返回有效的模型目录，可手动添加模型');
    for (const m of data.data) {
      ids.add(m.id);
      const contextWindow = m.context_window ?? m.context_length ?? m.contextWindow;
      const maxTokens = m.max_output_tokens ?? m.max_completion_tokens ?? m.maxTokens ?? m.top_provider?.max_completion_tokens;
      if (typeof contextWindow === 'number' && typeof maxTokens === 'number' && Number.isSafeInteger(contextWindow) &&
          Number.isSafeInteger(maxTokens) && maxTokens > 0 && maxTokens <= contextWindow) metadata[m.id] = { contextWindow, maxTokens };
    }
    const link = data.next || data.next_page || res.headers.get('link')?.match(/<([^>]+)>;\s*rel="?next"?/i)?.[1];
    if (link) page = new URL(link, page);
    else if (data.has_more) {
      const cursor = data.last_id || data.data.at(-1)?.id;
      if (!cursor) throw Error('模型目录缺少分页游标');
      page = new URL(first);
      page.searchParams.set(c.api === 'anthropic-messages' ? 'after_id' : 'after', cursor);
    } else return { ids: [...ids], metadata };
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
  if (m.input !== undefined && (!Array.isArray(m.input) || !m.input.length || m.input.some(v => v !== 'image' && v !== 'text'))) throw Error('输入类型无效');
  if (m.reasoning !== undefined && typeof m.reasoning !== 'boolean') throw Error('推理设置无效');
  const contextWindow = modelLimit(m.contextWindow), maxTokens = modelLimit(m.maxTokens);
  if (contextWindow !== undefined && maxTokens !== undefined && maxTokens > contextWindow) throw Error('最大输出不能超过上下文窗口');
  Object.assign(model, { input: m.input, reasoning: m.reasoning, contextWindow, maxTokens });
  return model;
}

function draft(config: AppConfig, book: ConnectionBook, input: Record<string, unknown>) {
  const existing = book.connections.find(c => c.id === input.id && !c.deleted);
  if (input.id && !existing) throw Error('连接不存在');
  const api = input.api ?? existing?.api;
  if (!relayApis.includes(api as RelayApi)) throw Error('请选择接口协议');
  const baseUrl = endpoint(input.baseUrl ?? existing?.baseUrl, api as RelayApi);
  const newKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (existing && baseUrl !== endpoint(existing.baseUrl, api as RelayApi) && !newKey) throw Error('更换服务地址时请提供目标地址的 API Key');
  const key = newKey || (existing && connectionKey(config, book, existing.id));
  if (!key) throw Error('请填写该连接的 API Key');
  return { existing, api: api as RelayApi, baseUrl, key, newKey };
}

export async function discoverDraft(config: AppConfig, input: Record<string, unknown>) {
  const { api, baseUrl, key } = draft(config, readBook(config), input);
  try { return { ...await discover({ api, baseUrl }, key), api, baseUrl }; }
  catch (error) { throw Error((error instanceof Error ? error.message : String(error)).split(key).join('[redacted]')); }
}

function ids(value: unknown) {
  if (!Array.isArray(value)) throw Error('模型列表无效');
  return [...new Set(value.map(id => required(id, '模型 ID')))];
}

function choices(input: Record<string, unknown>, previous: ModelChoices, candidates: string[], defaults?: (model: RelayModel) => ModelLimits | undefined) {
  if (!Array.isArray(input.models)) throw Error('模型能力列表无效');
  const manual = input.models.map(manualModel);
  for (const model of manual) {
    const source = defaults?.(model);
    const context = model.contextWindow ?? source?.contextWindow, max = model.maxTokens ?? source?.maxTokens;
    if (context && max && max > context) throw Error(model.id + ' 的最大输出不能超过上下文窗口');
  }
  const enabled = ids(input.enabled);
  const known = new Set([...candidates, ...manual.map(m => m.id)]);
  if (enabled.some(id => !known.has(id))) throw Error('请选择候选模型或先手动添加');
  // Retain overrides outside the current candidate list for pinned historical tasks.
  return { enabled, manual: [...previous.manual.filter(m => !known.has(m.id)), ...manual] };
}

// The server serializes writes. Publish a key reference only after the key exists.
export async function saveConnection(config: AppConfig, input: Record<string, unknown>,
  limits?: (api: RelayApi, ids: string[]) => Promise<(model: RelayModel) => ModelLimits | undefined>) {
  const book = readBook(config);
  const { existing, api, baseUrl, key, newKey } = draft(config, book, input);
  const c: Connection = existing ?? { id: 'relay-' + randomUUID(), api: api as RelayApi, baseUrl, name: '', discovered: [], manual: [] };
  c.name = required(input.name ?? c.name, '连接名称');
  const changed = c.baseUrl !== baseUrl || c.api !== api;
  if (changed || newKey || input.enabled !== undefined) delete c.tested;
  c.baseUrl = baseUrl; c.api = api;
  if (input.manual) {
    const m = manualModel(input.manual);
    c.manual = [...c.manual.filter(old => old.id !== m.id), m];
  }
  let warning: string | undefined;
  if (input.enabled !== undefined) {
    const previous = c.discovered;
    const historical = c.enabled ?? [...previous, ...c.manual.map(m => m.id)];
    if (input.discovered !== undefined) {
      c.discovered = ids(input.discovered);
      const received = Object.fromEntries(Object.entries((input.metadata ?? {}) as Record<string, ModelLimits>)
        .filter(([id, limits]) => c.discovered.includes(id) && Number.isSafeInteger(limits?.contextWindow) &&
          Number.isSafeInteger(limits?.maxTokens) && limits.maxTokens! > 0 && limits.maxTokens! <= limits.contextWindow!));
      c.metadata = { ...c.metadata, ...received };
    } else if (changed || newKey) { c.discovered = []; c.metadata = {}; }
    c.retired = [...new Set([...(c.retired ?? []), ...historical])];
    const known = [...c.discovered, ...previous, ...(c.retired ?? []), ...c.manual.map(m => m.id)];
    const inherited = await limits?.(api, known);
    Object.assign(c, choices(input, c, known, model => inherited?.(model) ??
      (Object.hasOwn(c.metadata ?? {}, model.id) ? c.metadata?.[model.id] : undefined)));
  } else if (!existing || input.apiKey || input.refresh) {
    try {
      const { ids, metadata } = await discover(c, key);
      c.retired = [...new Set([...(c.retired ?? []), ...c.discovered])].filter(id => !ids.includes(id));
      c.discovered = ids;
      c.metadata = metadata;
    } catch (error) {
      warning = (error instanceof Error ? error.message : String(error)).split(key).join('[redacted]');
    }
  }
  if (!existing) book.connections.push(c);
  writeBook(config, book, c.id, newKey || undefined);
  return { id: c.id, warning };
}

export function savePresetKey(config: AppConfig, provider: string, input: Record<string, unknown>, models: ({ id: string } & ModelLimits)[]) {
  const book = readBook(config);
  const key = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (input.enabled !== undefined) {
    book.presets ??= {};
    const defaults = new Map(models.map(model => [model.id, model]));
    book.presets[provider] = choices(input, book.presets[provider] ?? { manual: [] }, [...defaults.keys()], model => defaults.get(model.id));
  }
  writeBook(config, book, provider, key || undefined);
}

export function deleteConnection(config: AppConfig, provider: string) {
  const book = readBook(config), c = book.connections.find(c => c.id === provider && !c.deleted);
  if (!c) throw Error('连接不存在');
  // Archived credentials and models remain resolvable by workers pinned to this provider.
  c.deleted = true;
  writeBook(config, book, provider);
}

export function recordModelTest(config: AppConfig, provider: string, id: string) {
  const book = readBook(config);
  book.presets ??= {};
  const entry = book.connections.find(c => c.id === provider) ?? (book.presets[provider] ??= { manual: [] });
  entry.tested = id;
  writeBook(config, book, provider);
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
