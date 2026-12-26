import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readApiKey, redactError, rememberModelKeys, type AppConfig, type ModelConfig } from './config.js';
import { connectionError, connectionFailure } from './connection-errors.js';
import { modelLimit } from './model-limits.js';
import type { ExecutionFactory, ModelSelection } from './harness/index.js';
import type { CloudTarget, CatalogModel, DesktopProviders, DiscoverRequest, DiscoverResult, ModelOverride, PresetSaveRequest, RelayApi, RelayDiscoverRequest, RelaySaveRequest } from './protocol.js';

const relayApis: readonly RelayApi[] = ['openai-completions', 'openai-responses', 'anthropic-messages'];
type ModelLimits = Omit<ModelOverride, 'id'>;
interface ModelChoices { overrides: ModelOverride[]; tested?: string }
interface PresetChoices extends ModelChoices {
  preferAccount?: boolean;
  cloud?: CloudTarget;
  models?: string[]; retired?: string[]; metadata?: Record<string, ModelLimits>;
}
interface Connection extends ModelChoices {
  id: string; name: string; api: RelayApi; baseUrl: string;
  models: string[]; retired?: string[];
  legacy?: boolean; deleted?: boolean; metadata?: Record<string, ModelLimits>;
}
type KeyReference = Pick<ModelConfig, 'apiKeyFile' | 'apiKeyEnv'>;
interface ConnectionBook {
  connections: Connection[]; credentials: Record<string, KeyReference>;
  presets?: Record<string, PresetChoices>; removedPresets?: string[];
}
export interface ConnectionCandidate { book: ConnectionBook; apiKey?: string }

export const bookPath = (dir: string) => join(dir, 'model-connections.json');
function storedBook(dir: string): ConnectionBook {
  const path = bookPath(dir);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { connections: [], credentials: {} };
}

// Pi also knows archived models for workers bound before removal. New selections
// check the local book synchronously, in the same turn that persists the work.
export function modelRemoved(dir: string, model?: ModelSelection) {
  if (!model) return false;
  const book = storedBook(dir);
  if (book.removedPresets?.includes(model.provider) || removingPresets.get(dir)?.has(model.provider)) return true;
  const relay = book.connections.find(c => c.id === model.provider);
  if (!relay) return book.presets?.[model.provider]?.models?.includes(model.id) === false;
  if (relay.deleted || relay.retired?.includes(model.id)) return true;
  return !relay.legacy && !relay.models.includes(model.id);
}

export function requireActiveModel(dir: string, model?: ModelSelection, slot = '模型', pinned = false) {
  if (pinned && model && !presetRemoved(dir, model.provider)) return;
  if (modelRemoved(dir, model)) throw Error(slot + '或所属服务已移除，请在设置中重新选择模型。');
}

const removingPresets = new Map<string, Set<string>>();
function presetRemoved(dir: string, provider: string) {
  return removingPresets.get(dir)?.has(provider) || storedBook(dir).removedPresets?.includes(provider);
}

export function readBook(config: AppConfig): ConnectionBook {
  const book = storedBook(config.dataDir);
  // A direct config.json endpoint shares the original Pi provider's catalog.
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
    const current = readBook(config).credentials[provider];
    if (current && current.apiKeyFile !== ref.apiKeyFile) key = read(current);
  }
  if (key) rememberModelKeys(config.dataDir, [key]);
  return key;
}
function publicOverrides(overrides: ModelOverride[]) {
  return overrides.filter(m => m.contextWindow !== undefined || m.maxTokens !== undefined || m.input !== undefined || m.reasoning !== undefined);
}

export function visibleConnections(config: AppConfig): DesktopProviders['relays'] {
  const book = readBook(config);
  return book.connections.filter(c => !c.deleted).map(({ id, name, api, baseUrl, tested, models, overrides }) => ({
    id, name, api, baseUrl, tested, models, overrides: publicOverrides(overrides), hasKey: Boolean(connectionKey(config, book, id)),
  }));
}

export async function desktopProviders(config: AppConfig, factory: ExecutionFactory, slots?: ModelSelection[]): Promise<DesktopProviders> {
  const presets = await factory.getModelPresets?.(slots) ?? [];
  const book = readBook(config);
  const native = presets.map(p => {
    const saved = Object.hasOwn(book.presets ?? {}, p.id) ? book.presets?.[p.id] : undefined;
    const hasKey = Boolean(connectionKey(config, book, p.id));
    const authenticated = p.authenticated ?? false;
    const removed = book.removedPresets?.includes(p.id) || undefined;
    const ref = book.credentials[p.id] ?? (config.model.provider === p.id ? config.model : undefined);
    const external = (ref?.apiKeyEnv && process.env[ref.apiKeyEnv] ? 'environment'
      : ref?.apiKeyFile && !managedKey(ref.apiKeyFile) ? 'file' : p.external) ?? undefined;
    const known = p.models.map(({ id, name }) => ({ id, name }));
    const selected = saved?.models;
    const models = selected?.map(id => ({ id, name: known.find(m => m.id === id)?.name ?? id })) ?? known;
    return { id: p.id, name: p.name, methods: p.methods, models, selected, presets: selected ? known : undefined,
      cloud: saved?.cloud, cloudDefaults: cloudDefaults(p.id, p.sharedAuth === 'api_key' && !hasKey),
      canDiscover: !!p.directory?.enumerable, canAddModel: !!p.directory,
      configured: !removed && (!!saved || hasKey || authenticated || !!p.sharedAuth), removed, hasKey, authenticated,
      external, sharedAuth: p.sharedAuth, ...(p.loginExpired && { loginExpired: p.loginExpired }), preferAccount: saved?.preferAccount,
      overrides: publicOverrides(saved?.overrides ?? []), tested: saved?.tested };
  });
  return { supportsModelDirectory: true, native, relays: visibleConnections(config) };
}

function endpoint(value: unknown, api: RelayApi) {
  const url = URL.parse(required(value, '接口地址'));
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href.includes('?') || url.href.includes('#')) throw Error('请输入不含凭据、查询参数或片段的 HTTP(S) 地址');
  const path = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|messages|models)$/, '');
  // Anthropic's SDK appends /v1/messages; the OpenAI SDK appends /responses or /chat/completions.
  url.pathname = api === 'anthropic-messages' ? path.replace(/\/v1$/, '') : path || '/v1';
  return url.href.replace(/\/$/, '');
}

async function discover(c: Pick<Connection, 'baseUrl' | 'api'>, key: string, paginate: boolean, excluded: string[] = [], cancel?: AbortSignal) {
  const headers: Record<string, string> = c.api === 'anthropic-messages'
    ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { Authorization: 'Bearer ' + key };
  const first = new URL(c.baseUrl.replace(/\/$/, '') + (c.api === 'anthropic-messages' ? '/v1/models' : '/models'));
  const seen = new Set<string>(), ids = new Set<string>(), candidates = new Map<string, CatalogModel>();
  const nonChat = new Set(excluded);
  const result = () => ({ ids: [...ids], models: [...candidates.values()] });
  let page = new URL(first);
  const timeout = AbortSignal.timeout(paginate ? 30000 : 4000);
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  let remaining = 8 * 1024 * 1024;
  for (;;) {
    if (page.origin !== first.origin || page.username || page.password || page.hash || seen.has(page.href)) throw Error('模型目录的下一页地址无效');
    seen.add(page.href);
    const res = await fetch(page, { headers, signal, redirect: 'manual' });
    if (!res.ok) {
      await res.body?.cancel();
      throw Object.assign(Error(res.status >= 300 && res.status < 400 ? '目录接口发生重定向，请填写最终服务地址' : ''),
        { httpStatus: res.status, first: seen.size === 1 });
    }
    const chunks: Uint8Array[] = [];
    if (res.body) for await (const chunk of res.body) {
      remaining -= chunk.length;
      if (remaining < 0) throw Error('模型目录过大，可手动添加模型');
      chunks.push(chunk);
    }
    let payload: unknown;
    try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw Error('目录接口未返回有效 JSON，请检查地址和协议，或手动添加模型'); }
    const data = payload as { data?: { id: string; name?: unknown; display_name?: unknown; created?: unknown; created_at?: unknown;
      context_window?: unknown; context_length?: unknown; contextWindow?: unknown;
      max_input_tokens?: unknown; max_tokens?: unknown; max_output_tokens?: unknown; max_completion_tokens?: unknown; maxTokens?: unknown;
      top_provider?: { max_completion_tokens?: unknown };
      type?: unknown; model_type?: unknown; reasoning?: unknown; input_modalities?: unknown; output_modalities?: unknown;
      architecture?: { input_modalities?: unknown; output_modalities?: unknown };
      capabilities?: { image_input?: { supported?: unknown }; thinking?: { supported?: unknown } } }[];
      error?: unknown; has_more?: boolean; last_id?: string; next?: string; next_page?: string | number };
    if (data?.error || !Array.isArray(data?.data) || data.data.some(m => typeof m?.id !== 'string' || !m.id.trim() ||
      /[\r\n\0]/.test(m.id) || m.id.trim() === key || key.length >= 8 && m.id.includes(key)))
      throw Error('接口没有返回有效的模型目录，请核对地址、协议和凭据，或手动添加模型');
    for (const m of data.data) {
      const id = m.id.trim();
      ids.add(id);
      const label = m.display_name ?? m.name;
      const name = typeof label === 'string' && label !== id && !label.includes(key) ? label.trim() : undefined;
      const date = m.created ?? m.created_at;
      const timestamp = typeof date === 'string' && /^\d{10,13}$/.test(date) ? Number(date) : date;
      const created = typeof timestamp === 'string' ? positiveLimit(Date.parse(timestamp))
        : positiveLimit(typeof timestamp === 'number' && timestamp < 1e12 ? timestamp * 1000 : timestamp);
      const contextWindow = positiveLimit(m.context_window ?? m.context_length ?? m.contextWindow ?? m.max_input_tokens);
      const maxTokens = positiveLimit(m.max_output_tokens ?? m.max_completion_tokens ?? m.maxTokens ?? m.top_provider?.max_completion_tokens ??
        (c.api === 'anthropic-messages' ? m.max_tokens : undefined));
      const kind = m.model_type ?? m.type, outputs = m.output_modalities ?? m.architecture?.output_modalities;
      const inputs = m.input_modalities ?? m.architecture?.input_modalities;
      const incompatible = nonChat.has(id) || typeof kind === 'string' &&
        ['image', 'image-generation', 'audio', 'speech', 'tts', 'transcription', 'video', 'embedding', 'embeddings', 'rerank', 'classifier'].includes(kind.toLowerCase()) ||
        Array.isArray(outputs) && outputs.length > 0 && !outputs.includes('text');
      const image = Array.isArray(inputs) && inputs.includes('text') ? inputs.includes('image') : m.capabilities?.image_input?.supported;
      const input: ModelOverride['input'] = typeof image === 'boolean' ? image ? ['text', 'image'] : ['text'] : undefined;
      const reasoningFlag = m.reasoning ?? m.capabilities?.thinking?.supported;
      const reasoning = typeof reasoningFlag === 'boolean' ? reasoningFlag : undefined;
      if (incompatible || name || created || contextWindow || maxTokens || input || reasoning !== undefined) candidates.set(id,
        { id, name, created, contextWindow, maxTokens: maxTokens && contextWindow ? Math.min(maxTokens, contextWindow) : maxTokens,
          input, reasoning, incompatible: incompatible ? '当前接口仅支持对话模型' : undefined });
    }
    if (!paginate) return result();
    const link = data.next || data.next_page || res.headers.get('link')?.match(/<([^>]+)>;\s*rel="?next"?/i)?.[1];
    if (link) {
      const pageNumber = typeof link === 'string' && /^\d+$/.test(link) ? Number(link) : link;
      if (positiveLimit(pageNumber)) {
        page = new URL(first);
        page.searchParams.set('page', String(pageNumber));
      }
      else {
        const next = typeof link === 'string' && URL.parse(link, page.href);
        if (!next) throw Error('模型目录的下一页地址无效');
        page = next;
      }
    } else if (data.has_more === true) {
      const cursor = data.last_id || data.data.at(-1)?.id;
      if (typeof cursor !== 'string' || !cursor.trim()) throw Error('模型目录缺少分页游标');
      page = new URL(first);
      page.searchParams.set(c.api === 'anthropic-messages' ? 'after_id' : 'after', cursor);
    } else return result();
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

function draft(config: AppConfig, book: ConnectionBook, input: RelayDiscoverRequest) {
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

export async function discoverDraft(config: AppConfig, input: DiscoverRequest, factory?: ExecutionFactory, cancel?: AbortSignal): Promise<DiscoverResult> {
  const book = readBook(config);
  const native = 'provider' in input;
  const preset = native ? (await factory?.getModelPresets?.())?.find(p => p.id === input.provider) : undefined;
  if (native && !preset) throw Error('未知的 Pi 提供商');
  const route = native ? preset?.directory : draft(config, book, input);
  if (!route || native && !preset?.directory?.enumerable) {
    return { ids: [], unavailable: '该服务商没有可用的目录接口。可从 Pi 预设选择或手动添加。' };
  }
  const newKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  const savedKey = native && connectionKey(config, book, input.provider);
  if (native && !newKey && (input.authMethod === 'oauth' || (input.authMethod !== 'api_key' && book.presets?.[input.provider]?.preferAccount)
      || (preset?.sharedAuth === 'oauth' && !savedKey)))
    return { ids: [], unavailable: '此登录方式没有可用的目录接口。可从 Pi 预设选择，或填写 API Key。' };
  const key = native ? newKey || savedKey || await factory?.presetDirectoryKey?.(input.provider) : 'key' in route ? route.key : undefined;
  if (!key) throw Error('请填写用于获取目录的 API Key，或检查已保存的凭据');
  try {
    const result = await discover(route, key, true, preset?.nonChat, cancel);
    return { ids: result.ids, ...((native || input.includeMetadata === true) && result.models.length ? { models: result.models } : {}) };
  } catch (error) {
    const { httpStatus, first } = error as { httpStatus?: number; first?: boolean };
    if (native && first && (httpStatus === 404 || httpStatus === 405 || httpStatus === 501))
      return { ids: [], unavailable: '服务端未开放模型目录（HTTP ' + httpStatus + '）。可从 Pi 预设选择或手动添加。' };
    if (error instanceof TypeError || httpStatus && httpStatus >= 400 || error instanceof DOMException) throw connectionError(connectionFailure(error, config, key));
    throw Error(redactError(error, config, key));
  }
}

function ids(value: unknown) {
  if (!Array.isArray(value)) throw Error('模型列表无效');
  return [...new Set(value.map(id => required(id, '模型 ID')))];
}

function overridesFor(value: unknown, models: string[]): ModelOverride[] {
  if (value !== undefined && !Array.isArray(value)) throw Error('模型能力列表无效');
  const overrides = new Map<string, ModelOverride>();
  for (const entry of value ?? []) {
    const model = modelOverride(entry);
    if (!models.includes(model.id)) throw Error('只能覆盖已列出的模型能力');
    overrides.set(model.id, model);
  }
  return [...overrides.values()];
}

function catalogFor(value: unknown, selected: string[], previous: Record<string, ModelLimits> = {}) {
  if (value !== undefined && !Array.isArray(value)) throw Error('模型目录无效');
  const entries = new Map(Object.entries(previous));
  for (const entry of value ?? []) {
    if (!selected.includes(entry?.id)) continue;
    if (entry.incompatible) throw Error('当前接口不支持所选模型 ' + entry.id);
    const { id, ...model } = modelOverride(entry);
    const old = entries.get(id);
    entries.set(id, { contextWindow: model.contextWindow ?? old?.contextWindow, maxTokens: model.maxTokens ?? old?.maxTokens,
      input: model.input ?? old?.input, reasoning: model.reasoning ?? old?.reasoning });
  }
  return Object.fromEntries(entries);
}

// Test the exact book about to be published, including unsaved capability changes.
// A failed candidate must never replace a key used by another session.
async function testCandidate(config: AppConfig, factory: ExecutionFactory | undefined, provider: string,
  id: string, book: ConnectionBook, apiKey?: string) {
  if (!factory?.testModel) throw Error('当前执行器不支持连接测试');
  try { await factory.testModel({ provider, id }, { book, apiKey }); }
  catch (error) { throw connectionError(connectionFailure(error, config, apiKey)); }
}

export async function saveConnection(config: AppConfig, input: RelaySaveRequest, factory?: ExecutionFactory) {
  const models = ids(input.models);
  if (!models.length) throw Error('请至少填写一个模型 ID');
  if (input.testModel !== undefined && !models.includes(input.testModel)) throw Error('请选择要保存的模型');
  const book = readBook(config);
  const { existing, api, baseUrl, key, newKey } = draft(config, book, input);
  if (input.name !== undefined && typeof input.name !== 'string') throw Error('连接名称无效');
  const c: Connection = {
    ...existing, id: existing?.id ?? 'relay-' + randomUUID(), api, baseUrl, name: input.name?.trim() || new URL(baseUrl).host,
    models, overrides: overridesFor(input.overrides, models), tested: undefined, legacy: undefined,
    retired: [...new Set([...existing?.retired ?? [], ...existing?.models ?? []])].filter(id => !models.includes(id)),
    metadata: existing?.api === api && endpoint(existing.baseUrl, api) === baseUrl ? existing.metadata : undefined,
  };
  if (input.catalog !== undefined) c.metadata = catalogFor(input.catalog, models, c.metadata);
  else {
    try {
      const catalog = await discover(c, key, false);
      c.metadata = catalogFor(catalog.models.filter(m => !m.incompatible), models, c.metadata);
    } catch { /* Manual IDs still work without a usable directory. */ }
  }
  if (existing) book.connections[book.connections.indexOf(existing)] = c;
  else book.connections.push(c);
  if (input.testModel) {
    await testCandidate(config, factory, c.id, input.testModel, book, key);
    c.tested = input.testModel;
  }
  writeBook(config, book, c.id, newKey || undefined);
  return { id: c.id };
}

// Only non-secret resource identifiers may cross the desktop bridge. Never accept an arbitrary host or env map.
function cloudTarget(provider: string, value: CloudTarget | undefined): CloudTarget | undefined {
  if (value === undefined) return;
  if (!value || typeof value !== 'object') throw Error('请检查云资源配置。');
  if (provider === 'azure') {
    const resource = required(value.resource, 'Azure 资源名称').toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(resource)) throw Error('请填写 Azure 资源名称，例如 my-resource，不要粘贴完整网址。');
    return { resource };
  }
  if (provider !== 'cloudflare-ai-gateway' && provider !== 'cloudflare-workers-ai') throw Error('此服务商无需云资源配置。');
  const account = required(value.account, 'Cloudflare 账户 ID');
  if (!/^[\da-f]{32}$/i.test(account)) throw Error('Cloudflare 账户 ID 应为 32 位十六进制字符。');
  if (provider === 'cloudflare-workers-ai') return { account };
  const gateway = required(value.gateway, 'Cloudflare 网关 ID');
  if (!/^[a-z0-9_-]+$/i.test(gateway)) throw Error('网关 ID 只能包含英文字母、数字、短横线和下划线。');
  return { account, gateway };
}

export function cloudEnvironment(provider: string, value?: CloudTarget): Record<string,string> | undefined {
  const target = cloudTarget(provider, value);
  if (!target) return;
  if (target.resource) return { AZURE_OPENAI_BASE_URL:'https://' + target.resource + '.openai.azure.com/openai/v1' };
  return { CLOUDFLARE_ACCOUNT_ID:target.account!, ...(target.gateway && { CLOUDFLARE_GATEWAY_ID:target.gateway }) };
}

function cloudDefaults(provider: string, shared: boolean) {
  if (provider === 'azure') return !!(process.env.AZURE_OPENAI_BASE_URL || process.env.AZURE_OPENAI_RESOURCE_NAME);
  if (provider === 'cloudflare-ai-gateway' || provider === 'cloudflare-workers-ai')
    return shared || !!(process.env.CLOUDFLARE_ACCOUNT_ID && (provider === 'cloudflare-workers-ai' || process.env.CLOUDFLARE_GATEWAY_ID));
}

export async function savePresetKey(config: AppConfig, factory: ExecutionFactory, input: PresetSaveRequest, slots?: ModelSelection[]) {
  const provider = required(input.provider, '提供商');
  const preset = (await factory.getModelPresets?.(slots))?.find(p => p.id === provider);
  if (!preset) throw Error('未知的 Pi 提供商');
  const book = readBook(config);
  const key = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (key && !preset.methods.includes('api_key')) throw Error('此服务商只支持账号登录。');
  const previous = book.presets?.[provider];
  const method = input.authMethod;
  if (method !== undefined && !preset.methods.includes(method)) throw Error('此服务商不支持所选连接方式。');
  if (method === 'oauth' && (key || preset.sharedAuth !== 'oauth')) throw Error('请先完成账号登录。');
  if (method === 'api_key' && !key && !connectionKey(config, book, provider) &&
      (preset.sharedAuth === 'oauth' || (!preset.external && preset.sharedAuth !== 'api_key'))) throw Error('请填写 API Key。');
  const preferAccount = method === 'oauth' || (!method && !key && previous?.preferAccount) || undefined;
  const cloud = cloudTarget(provider, input.cloud ?? previous?.cloud);
  if (!cloud && cloudDefaults(provider, preset.sharedAuth === 'api_key' && !key && !book.credentials[provider]) === false)
    throw Error(provider === 'azure' ? '请填写 Azure 资源名称。' : '请填写 Cloudflare 账户 ID。');
  if (!key && cloud && (cloud.resource !== previous?.cloud?.resource || cloud.account !== previous?.cloud?.account || cloud.gateway !== previous?.cloud?.gateway))
    throw Error('云资源已更改，请重新填写对应的 API Key。');
  if (!key && !preset.authenticated && !connectionKey(config, book, provider))
    throw Error(preset.methods.includes('api_key') ? (preset.methods.includes('oauth') ? '请填写 API Key 或完成账号登录。' : '请填写 API Key。') : '请先完成账号登录。');
  if (book.removedPresets?.includes(provider))
    book.removedPresets = book.removedPresets.filter(id => id !== provider);
  const known = preset.models.map(m => m.id);
  let selected = input.models === undefined ? previous?.models : ids(input.models);
  if (input.models !== undefined && !selected?.length) throw Error('请至少选择一个模型');
  if (input.appendModels && selected) {
    // Older connections without a saved list follow the entire Pi catalog.
    const existing = previous?.models ?? (previous || preset.authenticated || book.credentials[provider] ? known : []);
    selected = selected.every(id => existing.includes(id)) ? previous?.models : [...new Set([...existing, ...selected])];
  }
  if (selected?.some(id => preset.nonChat?.includes(id))) throw Error('所选目录包含当前接口不支持的模型');
  if (selected?.some(id => !known.includes(id) && !previous?.models?.includes(id) && !previous?.retired?.includes(id))) {
    if (!preset.directory) throw Error('此服务商缺少新模型所需的协议或接口地址。请选择 Pi 预设。');
    if (preferAccount || (!key && preset.sharedAuth === 'oauth' && !book.credentials[provider]))
      throw Error('此登录方式无法配置新的模型 ID。请选择 Pi 预设，或提供服务商 API Key。');
  }
  if (input.overrides !== undefined || input.models !== undefined || input.cloud !== undefined || preferAccount !== previous?.preferAccount) {
    const retired = selected && [...new Set([...previous?.retired ?? [], ...previous?.models ?? [],
      ...previous?.overrides.map(model => model.id) ?? []])].filter(id => !selected.includes(id));
    const overrides = input.overrides === undefined ? previous?.overrides ?? [] : [
      ...(previous?.overrides ?? []).filter(model => retired?.includes(model.id)), ...overridesFor(input.overrides, selected ?? known),
    ];
    book.presets = { ...book.presets, [provider]: { cloud, models: selected, retired, overrides, preferAccount,
      metadata: catalogFor(input.catalog, selected ?? known, previous?.metadata),
      tested: !key && preferAccount === previous?.preferAccount && input.overrides === undefined && previous?.tested && (selected ?? known).includes(previous.tested) ? previous.tested : undefined } };
  } else if (key && Object.hasOwn(book.presets ?? {}, provider)) {
    delete book.presets![provider]!.tested;
  }
  if (input.testModel !== undefined) {
    if (!(selected ?? known).includes(input.testModel)) throw Error('请选择要保存的模型');
    await testCandidate(config, factory, provider, input.testModel, book, key || undefined);
    book.presets ??= {};
    (book.presets[provider] ??= { overrides: [] }).tested = input.testModel;
  }
  writeBook(config, book, provider, key || undefined);
}

export async function deleteConnection(config: AppConfig, provider: string, preset?: { logout?: () => Promise<void> }) {
  const book = readBook(config), c = book.connections.find(c => c.id === provider && !c.deleted);
  if (c) {
    // Archived credentials and models remain resolvable by workers pinned to this provider.
    c.deleted = true;
    delete c.tested;
    writeBook(config, book, provider);
    return;
  }
  if (!preset) throw Error('连接不存在');
  const removing = removingPresets.get(config.dataDir) ?? new Set<string>();
  removingPresets.set(config.dataDir, removing);
  removing.add(provider);
  try {
    await preset.logout?.();
    const previous = book.credentials[provider]?.apiKeyFile;
    delete book.credentials[provider];
    if (book.presets) delete book.presets[provider];
    book.removedPresets = [...new Set([...book.removedPresets ?? [], provider])];
    writeBook(config, book, provider);
    cleanKey(config, book, previous);
  } finally {
    removing.delete(provider);
    if (!removing.size) removingPresets.delete(config.dataDir);
  }
}

export function providerAuthChanged(config: AppConfig, provider: string, login: boolean) {
  const book = readBook(config);
  const entry = book.presets?.[provider];
  const removed = login && book.removedPresets?.includes(provider);
  if (!entry?.tested && !removed) return;
  if (entry) delete entry.tested;
  if (removed) book.removedPresets = book.removedPresets?.filter(id => id !== provider);
  writeBook(config, book, provider);
}

export function recordModelTest(config: AppConfig, provider: string, id: string, ok = true) {
  const book = readBook(config);
  const entry = book.connections.find(c => c.id === provider) ?? book.presets?.[provider];
  if (!ok) {
    if (entry?.tested !== id) return;
    delete entry.tested;
  } else if (entry) {
    if (entry.tested === id) return;
    entry.tested = id;
  } else {
    book.presets = { ...book.presets, [provider]: { overrides: [], tested: id } };
  }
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
  if (next) cleanKey(config, book, previous);
}

const managedKey = (file: string) => /^model-key-[0-9a-f-]{36}$/.test(file);
function cleanKey(config: AppConfig, book: ConnectionBook, file?: string) {
  if (!file || !managedKey(file)) return;
  const target = resolve(config.dataDir, file);
  const refs = [config.model, ...Object.values(book.credentials)];
  if (refs.some(ref => ref.apiKeyFile && resolve(config.dataDir, ref.apiKeyFile).toLowerCase() === target.toLowerCase())) return;
  rmSync(target, { force: true });
}
