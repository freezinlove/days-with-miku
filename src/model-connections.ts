import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readApiKey, rememberModelKeys, type AppConfig, type ModelConfig } from './config.js';
import { modelLimit } from './model-limits.js';
import type { ExecutionFactory } from './harness/index.js';
import type { DesktopProviders, DiscoverRequest, DiscoverResult, ModelOverride, PresetSaveRequest, RelayApi, RelaySaveRequest } from './protocol.js';

const relayApis: readonly RelayApi[] = ['openai-completions', 'openai-responses', 'anthropic-messages'];
interface RelayModel extends ModelOverride {
  base?: { provider: string; id: string };
}
type ModelLimits = Pick<ModelOverride, 'contextWindow' | 'maxTokens'>;
interface ModelChoices { overrides: RelayModel[]; tested?: string }
interface Connection extends ModelChoices {
  id: string; name: string; api: RelayApi; baseUrl: string;
  models: string[]; retired?: string[];
  legacy?: boolean; deleted?: boolean; metadata?: Record<string, ModelLimits>;
}
type KeyReference = Pick<ModelConfig, 'apiKeyFile' | 'apiKeyEnv'>;
interface ConnectionBook { connections: Connection[]; credentials: Record<string, KeyReference>; presets?: Record<string, ModelChoices> }
type StoredChoices = Omit<ModelChoices, 'overrides'> & { overrides?: RelayModel[]; manual?: RelayModel[]; enabled?: string[] };
type StoredConnection = Omit<Connection, 'models' | 'overrides'> & StoredChoices & { models?: string[]; discovered?: string[] };
type StoredBook = Omit<ConnectionBook, 'connections' | 'presets'> & { connections: StoredConnection[]; presets?: Record<string, StoredChoices> };

export const bookPath = (dir: string) => join(dir, 'model-connections.json');
export function readBook(config: AppConfig, migrate = true): ConnectionBook {
  const path = bookPath(config.dataDir);
  const stored: StoredBook = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { connections: [], credentials: {} };
  let changed = false;
  const migrateChoices = <T extends StoredChoices>(entry: T) => {
    const { overrides, manual, enabled: _enabled, ...rest } = entry;
    changed ||= !overrides || manual !== undefined || _enabled !== undefined;
    return { ...rest, overrides: overrides ?? manual ?? [] };
  };
  const book: ConnectionBook = { ...stored,
    connections: stored.connections.map(entry => {
      const { models, discovered, ...rest } = migrateChoices(entry);
      changed ||= !models || discovered !== undefined;
      const retired = new Set(entry.retired);
      return { ...rest, models: models ?? [...new Set(entry.enabled ??
        [...discovered ?? [], ...rest.overrides.map(model => model.id)].filter(id => !retired.has(id)))] };
    }),
    presets: stored.presets && Object.fromEntries(Object.entries(stored.presets).map(([id, entry]) => [id, migrateChoices(entry)])),
  };
  if (migrate && changed) writeBook(config, book);
  const m = config.model;
  const api = m.api ?? 'openai-completions';
  if (m.baseUrl && m.provider && m.model && api !== 'google-generative-ai' &&
      !book.connections.some(c => c.id === m.provider)) {
    const { input, reasoning, contextWindow, maxTokens } = m;
    book.credentials[m.provider] ??= { apiKeyEnv: m.apiKeyEnv, apiKeyFile: m.apiKeyFile };
    book.connections.unshift({ id: m.provider, name: m.provider, api, baseUrl: m.baseUrl,
      models: [m.model], overrides: [{ id: m.model, input, reasoning, contextWindow, maxTokens }], legacy: true });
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
    const current = readBook(config, false).credentials[provider];
    if (current && current.apiKeyFile !== ref.apiKeyFile) key = read(current);
  }
  if (key) rememberModelKeys(config.dataDir, [key]);
  return key;
}
function publicOverrides(overrides: RelayModel[]): ModelOverride[] {
  return overrides.map(({ base: _base, ...override }) => override)
    .filter(m => m.contextWindow !== undefined || m.maxTokens !== undefined || m.input !== undefined || m.reasoning !== undefined);
}

export function visibleConnections(config: AppConfig): DesktopProviders['relays'] {
  const book = readBook(config);
  return book.connections.filter(c => !c.deleted).map(({ id, name, api, baseUrl, tested, models, overrides }) => ({
    id, name, api, baseUrl, tested, models, overrides: publicOverrides(overrides), hasKey: Boolean(connectionKey(config, book, id)),
  }));
}

export async function desktopProviders(config: AppConfig, factory: ExecutionFactory): Promise<DesktopProviders> {
  const presets = await factory.getModelPresets?.() ?? [];
  const book = readBook(config);
  const native = presets.map(p => {
    const saved = Object.hasOwn(book.presets ?? {}, p.id) ? book.presets?.[p.id] : undefined;
    const hasKey = Boolean(connectionKey(config, book, p.id));
    const authenticated = p.authenticated ?? false;
    return { id: p.id, name: p.name, methods: p.methods, models: p.models.map(({ id, name }) => ({ id, name })),
      configured: !!saved || hasKey || authenticated, hasKey, authenticated, overrides: publicOverrides(saved?.overrides ?? []), tested: saved?.tested };
  });
  return { native, relays: visibleConnections(config) };
}

function endpoint(value: unknown, api: RelayApi) {
  const url = new URL(required(value, '接口地址'));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error('请输入不含凭据和查询参数的 HTTP(S) 地址');
  const path = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|messages|models)$/, '');
  // Anthropic's SDK appends /v1/messages; the OpenAI SDK appends /responses or /chat/completions.
  url.pathname = api === 'anthropic-messages' ? path.replace(/\/v1$/, '') : path || '/v1';
  return url.href.replace(/\/$/, '');
}

async function discover(c: Pick<Connection, 'baseUrl' | 'api'>, key: string, paginate: boolean) {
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
      const contextWindow = positiveLimit(m.context_window ?? m.context_length ?? m.contextWindow);
      const maxTokens = positiveLimit(m.max_output_tokens ?? m.max_completion_tokens ?? m.maxTokens ?? m.top_provider?.max_completion_tokens);
      if (contextWindow || maxTokens) metadata[m.id] = { contextWindow, maxTokens };
    }
    if (!paginate) return { ids: [...ids], metadata };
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
const positiveLimit = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined;
function required(value: unknown, field: string) {
  if (typeof value !== 'string' || !value.trim()) throw Error('请填写' + field);
  return value.trim();
}
function modelOverride(value: unknown): ModelOverride {
  if (!value || typeof value !== 'object') throw Error('无效的模型描述');
  const m = value as ModelOverride;
  if (m.input !== undefined && (!Array.isArray(m.input) || !m.input.length || m.input.some(v => v !== 'image' && v !== 'text'))) throw Error('输入类型无效');
  if (m.reasoning !== undefined && typeof m.reasoning !== 'boolean') throw Error('推理设置无效');
  const contextWindow = modelLimit(m.contextWindow), maxTokens = modelLimit(m.maxTokens);
  if (contextWindow !== undefined && maxTokens !== undefined && maxTokens > contextWindow) throw Error('最大输出不能超过上下文窗口');
  return { id: required(m.id, '模型 ID'), input: m.input, reasoning: m.reasoning, contextWindow, maxTokens };
}

function draft(config: AppConfig, book: ConnectionBook, input: DiscoverRequest) {
  const existing = book.connections.find(c => c.id === input.id && !c.deleted);
  if (input.id && !existing) throw Error('连接不存在');
  const { api } = input;
  if (!relayApis.includes(api)) throw Error('请选择接口协议');
  const baseUrl = endpoint(input.baseUrl, api);
  const newKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (existing && baseUrl !== endpoint(existing.baseUrl, api as RelayApi) && !newKey) throw Error('更换服务地址时请提供目标地址的 API Key');
  const key = newKey || (existing && connectionKey(config, book, existing.id));
  if (!key) throw Error('请填写该连接的 API Key');
  return { existing, api, baseUrl, key, newKey };
}

export async function discoverDraft(config: AppConfig, input: DiscoverRequest): Promise<DiscoverResult> {
  const { api, baseUrl, key } = draft(config, readBook(config, false), input);
  try { return { ids: (await discover({ api, baseUrl }, key, true)).ids }; }
  catch (error) { throw Error((error instanceof Error ? error.message : String(error)).split(key).join('[redacted]')); }
}

function ids(value: unknown) {
  if (!Array.isArray(value)) throw Error('模型列表无效');
  return [...new Set(value.map(id => required(id, '模型 ID')))];
}

function overridesFor(value: unknown, models: string[], previous: RelayModel[] = []): RelayModel[] {
  if (value !== undefined && !Array.isArray(value)) throw Error('模型能力列表无效');
  // The editor no longer sends mappings, but an existing mapping still applies.
  const overrides = new Map<string, RelayModel>(previous.flatMap(({ id, base }) => base ? [[id, { id, base }]] : []));
  for (const entry of value ?? []) {
    const model = modelOverride(entry);
    if (!models.includes(model.id)) throw Error('只能覆盖已列出的模型能力');
    overrides.set(model.id, { ...overrides.get(model.id), ...model });
  }
  return [...overrides.values()];
}

// The server serializes writes. Publish a key reference only after the key exists.
export async function saveConnection(config: AppConfig, input: RelaySaveRequest) {
  const models = ids(input.models);
  if (!models.length) throw Error('请至少填写一个模型 ID');
  const book = readBook(config);
  const { existing, api, baseUrl, key, newKey } = draft(config, book, input);
  if (input.name !== undefined && typeof input.name !== 'string') throw Error('连接名称无效');
  const c: Connection = {
    ...existing, id: existing?.id ?? 'relay-' + randomUUID(), api, baseUrl, name: input.name?.trim() || new URL(baseUrl).host,
    models, overrides: overridesFor(input.overrides, models, existing?.overrides), tested: undefined, legacy: undefined,
    retired: [...new Set([...existing?.retired ?? [], ...existing?.models ?? []])].filter(id => !models.includes(id)),
    metadata: existing?.api === api && endpoint(existing.baseUrl, api) === baseUrl ? existing.metadata : undefined,
  };
  try {
    const { metadata } = await discover(c, key, false);
    const limits = new Map(Object.entries(c.metadata ?? {}));
    for (const [id, { contextWindow, maxTokens }] of Object.entries(metadata)) {
      const old = limits.get(id);
      limits.set(id, { contextWindow: contextWindow ?? old?.contextWindow, maxTokens: maxTokens ?? old?.maxTokens });
    }
    c.metadata = Object.fromEntries(limits);
  } catch { /* A service may not expose /models. The explicit list is authoritative. */ }
  if (existing) book.connections[book.connections.indexOf(existing)] = c;
  else book.connections.push(c);
  writeBook(config, book, c.id, newKey || undefined);
  return { id: c.id };
}

export async function savePresetKey(config: AppConfig, factory: ExecutionFactory, input: PresetSaveRequest) {
  const provider = required(input.provider, '提供商');
  const preset = (await factory.getModelPresets?.())?.find(p => p.id === provider);
  if (!preset) throw Error('未知的 Pi 提供商');
  const book = readBook(config);
  const key = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (input.overrides !== undefined) {
    const overrides = overridesFor(input.overrides, preset.models.map(m => m.id));
    book.presets = { ...book.presets, [provider]: { overrides } };
  } else if (key && Object.hasOwn(book.presets ?? {}, provider)) {
    delete book.presets![provider]!.tested;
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
  const entry = book.connections.find(c => c.id === provider) ?? (book.presets[provider] ??= { overrides: [] });
  entry.tested = id;
  writeBook(config, book, provider);
}

function writeBook(config: AppConfig, book: ConnectionBook, provider?: string, key?: string) {
  const previous = provider && book.credentials[provider]?.apiKeyFile;
  const next = provider && key ? 'model-key-' + randomUUID() : undefined;
  const path = bookPath(config.dataDir), tmp = path + '.' + randomUUID();
  try {
    if (next && key && provider) {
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
