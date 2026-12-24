import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { ModelConfig, AppConfig } from '../config.js';
import type { CredentialStore, ApiKeyCredential } from '@earendil-works/pi-ai';
import { piCredentials } from './native.js';
import { readBook, connectionKey, cloudEnvironment } from '../model-connections.js';
import { isDeepStrictEqual } from 'node:util';
import type { ModelPreset, ModelSelection } from './index.js';
import type { ModelOverride } from '../protocol.js';
import legacy from '../../shared/pi-legacy-models.json' with { type: 'json' };

type PiModel = NonNullable<ReturnType<ModelRuntime['getModel']>>;

function legacyModel(provider: string, id: string): PiModel | undefined {
  const key = provider + '/' + id;
  if (!Object.hasOwn(legacy, key)) return;
  return { ...legacy[key as keyof typeof legacy], type: 'chat', provider, id, name: id } as PiModel;
}

// Only restore IDs actually referenced by a saved selection. The data contains
// the removed chat entries from the v0.1.0 catalog, never credentials or code.
// Reuse the provider's native transport (including Azure and OAuth). A new
// endpoint requires review, even when a provider still has the same name.
export function restoreSelections(runtime: ModelRuntime, selections: readonly ModelSelection[]) {
  const additions = new Map<string, Map<string, PiModel>>();
  for (const { provider, id } of selections) {
    const saved = legacyModel(provider, id);
    if (!saved || runtime.getModel(provider, id)) continue;
    // Model-only overrides keep native routing. Don't extend a custom transport.
    const registration = runtime.getRegisteredProviderConfig(provider);
    if (registration && Object.keys(registration).some(field => field !== 'models')) continue;
    const peer = runtime.getModels(provider).find(m => m.api === saved.api && m.baseUrl === saved.baseUrl);
    if (!peer || runtime.getAllModels(provider).some(m => m.id === id)) continue;
    const group = additions.get(provider) ?? new Map<string, PiModel>();
    group.set(id, { ...saved, headers: peer.headers });
    additions.set(provider, group);
  }
  for (const [id, models] of additions) {
    const overrides = runtime.getRegisteredProviderConfig(id)?.models;
    if (overrides) {
      runtime.registerProvider(id, { models: [...overrides, ...models.values()] });
      continue;
    }
    const original = runtime.getProvider(id)!;
    runtime.registerNativeProvider({ ...original,
      getModels: () => [...original.getModels(), ...models.values()],
      getAllModels: () => [...(original.getAllModels?.() ?? original.getModels()), ...models.values()],
    });
  }
}
const capabilities = (m: PiModel) => ({ input: [...m.input].sort(), reasoning: m.reasoning, contextWindow: m.contextWindow, maxTokens: m.maxTokens });
const agrees = (candidates: PiModel[]) => {
  const first = candidates[0];
  return first && candidates.every(m => isDeepStrictEqual(capabilities(m), capabilities(first))) ? first : undefined;
};

// Relay names need not match the upstream provider. Only infer capabilities
// when the old catalog agrees, without inheriting URLs, headers or prices.
function legacySource(id: string, api?: string) {
  const candidates: PiModel[] = [];
  for (const key of Object.keys(legacy)) {
    const slash = key.indexOf('/');
    if (key.slice(slash + 1) !== id) continue;
    const model = legacyModel(key.slice(0, slash), id)!;
    if (!api || model.api === api) candidates.push(model);
  }
  return agrees(candidates);
}

const enumerablePresets = new Set([
  'openai', 'anthropic', 'deepseek', 'moonshotai-cn', 'moonshotai',
  'qwen-token-plan', 'qwen-token-plan-cn', 'qwen-token-plan-individual', 'qwen-token-plan-individual-cn',
]);

export function presetDirectory(runtime: ModelRuntime, id: string): ModelPreset['directory'] {
  const provider = runtime.getProvider(id);
  const models = runtime.getModels(id);
  if (!provider?.auth.apiKey || !models.length) return;
  const { api: nativeApi, baseUrl } = models[0]!;
  // A unique native route can host manual IDs. Catalog enumeration is enabled
  // only for providers with a separately determined directory protocol.
  const api = (['openai-completions', 'openai-responses', 'anthropic-messages'] as const).find(api => api === nativeApi);
  if (!api) return;
  if (models.some(model => model.api !== api || model.baseUrl !== baseUrl)) return;
  if (/[{}]/.test(baseUrl)) return;
  const url = URL.parse(baseUrl);
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return;
  // Anthropic's SDK and the directory share the root, without the API's /v1 suffix.
  if (api === 'anthropic-messages' && /\/v1\/?$/.test(url.pathname)) return;
  return { api, baseUrl: url.href.replace(/\/$/, ''), enumerable: enumerablePresets.has(id) };
}

const limits = (override: ModelOverride | undefined, source: Partial<ModelOverride> | undefined) => {
  const contextWindow = override?.contextWindow ?? source?.contextWindow ?? 272000;
  const maxTokens = Math.min(contextWindow, override?.maxTokens ?? source?.maxTokens ?? 32000);
  return { contextWindow, maxTokens };
};

function describe(config: ModelConfig, existing: PiModel | undefined, source: PiModel | undefined) {
  const input = config.input ?? source?.input, reasoning = config.reasoning ?? source?.reasoning;
  const contextWindow = config.contextWindow ?? source?.contextWindow, maxTokens = config.maxTokens ?? source?.maxTokens;
  if (!input || reasoning === undefined || !contextWindow || !maxTokens) return;
  const api = config.api ?? existing?.api ?? 'openai-completions';
  return { ...existing, id: config.model, name: existing?.name ?? config.model, api, baseUrl: config.baseUrl!,
    input, reasoning, contextWindow, maxTokens: Math.min(contextWindow, maxTokens),
    thinkingLevelMap: source?.api === api ? source.thinkingLevelMap : undefined,
    cost: existing?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
}

function indexModels(runtime: ModelRuntime, relays: Set<string>) {
  const byId = new Map<string, PiModel[]>();
  for (const model of [...runtime.getModels()].sort((a, b) => a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0)) {
    if (relays.has(model.provider)) continue;
    const group = byId.get(model.id);
    if (group) group.push(model); else byId.set(model.id, [model]);
  }
  return byId;
}

export function configureModel(runtime: ModelRuntime, config: ModelConfig): void {
  if (!config.baseUrl) return;
  const url = new URL(config.baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('模型 baseUrl 必须为不含凭据的 HTTP(S) 地址');
  // Resolve the exact ID before looking at other providers. A custom endpoint
  // must be registered with its own URL even if Pi dropped the original ID.
  const existing = runtime.getModel(config.provider, config.model) ?? legacyModel(config.provider, config.model);
  const matches = existing ? [] : runtime.getModels().filter(m => m.id === config.model);
  const model = describe(config, existing, existing ?? (matches.length ? agrees(matches) : legacySource(config.model)));
  if (!model) return;
  runtime.registerProvider(config.provider, { baseUrl: config.baseUrl, api: model.api,
    authHeader: existing ? runtime.getCompatibilityRequestConfig(existing).authHeader : model.api !== 'anthropic-messages',
    models: [...runtime.getAllModels(config.provider).filter(m => m.id !== model.id), model] });
}

// Pi's runtime key shortcut drops credential.env. Keep cloud IDs next to the key
// for this runtime only, including a draft being tested before it is saved.
export async function cloudCredentials(path: string, config: AppConfig, book: ReturnType<typeof readBook>,
  candidate?: { provider: string; key: string }): Promise<CredentialStore | undefined> {
  const keys = new Map<string, ApiKeyCredential>();
  for (const [id, preset] of Object.entries(book.presets ?? {})) {
    const env = cloudEnvironment(id, preset.cloud);
    if (!env) continue;
    const key = candidate?.provider === id ? candidate.key : connectionKey(config, book, id);
    if (key) keys.set(id, { type: 'api_key', key, env });
  }
  if (!keys.size) return;
  const store = await piCredentials(path);
  return {
    async read(id, options) {
      options?.signal?.throwIfAborted();
      return keys.get(id) ?? store.read(id, options);
    },
    async list(options) {
      const saved = (await store.list(options)).filter(entry => !keys.has(entry.providerId));
      return [...saved, ...[...keys.keys()].map(providerId => ({ providerId, type: 'api_key' as const }))];
    },
    modify: store.modify.bind(store), delete: store.delete.bind(store),
  };
}

export async function registerConnections(runtime: ModelRuntime, config: AppConfig, book = readBook(config)) {
  const relays = new Set(book.connections.map(c => c.id));
  // Don't use old IDs restored for a different connection to infer relay capabilities.
  const byId = indexModels(runtime, relays);
  restoreSelections(runtime, Object.entries(book.presets ?? {}).flatMap(([provider, entry]) =>
    relays.has(provider) || book.removedPresets?.includes(provider) ? [] :
      [...entry.models ?? [], ...entry.retired ?? [], ...entry.overrides.map(m => m.id)].map(id => ({ provider, id }))));
  const catalogModel = (api: string, id: string) => byId.get(id)?.find(model => model.api === api);
  for (const id of Object.keys(book.credentials)) {
    if (relays.has(id) || book.presets?.[id]?.cloud || book.presets?.[id]?.preferAccount || !runtime.getProvider(id)) continue;
    const key = connectionKey(config, book, id);
    if (key) await runtime.setRuntimeApiKey(id, key);
  }
  for (const c of book.connections) {
    const key = connectionKey(config, book, c.id);
    const overrides = new Map(c.overrides.map(m => [m.id, m]));
    const models = [...new Set([...c.models, ...c.retired ?? []])].map(id => {
      const m = overrides.get(id);
      const existing = c.legacy ? runtime.getModel(c.id, id) : undefined;
      const shortId = id.includes('/') ? id.split('/').at(-1) : undefined;
      const source = existing ?? catalogModel(c.api, id) ?? (shortId ? catalogModel(c.api, shortId) : undefined)
        ?? legacySource(id, c.api) ?? (shortId ? legacySource(shortId, c.api) : undefined);
      const remote = Object.hasOwn(c.metadata ?? {}, id) ? c.metadata?.[id] : undefined;
      const contextWindow = m?.contextWindow ?? remote?.contextWindow ?? source?.contextWindow ?? 272000;
      const maxTokens = Math.min(contextWindow, m?.maxTokens ?? remote?.maxTokens ?? source?.maxTokens ?? 32000);
      return { ...existing, provider: c.id, id, name: existing?.name ?? id, baseUrl: c.baseUrl, api: c.api, contextWindow, maxTokens,
        input: m?.input ?? remote?.input ?? source?.input ?? ['text', 'image'] as const,
        reasoning: m?.reasoning ?? remote?.reasoning ?? source?.reasoning ?? false,
        thinkingLevelMap: source?.api === c.api ? source.thinkingLevelMap : undefined,
        cost: existing?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
    });
    if (!models.length) continue;
    const siblings = c.legacy ? runtime.getAllModels(c.id).filter(m => !models.some(model => model.id === m.id)) : [];
    runtime.registerProvider(c.id, { baseUrl: c.baseUrl, api: c.api, authHeader: c.api !== 'anthropic-messages', models: [...siblings, ...models] });
    if (key) await runtime.setRuntimeApiKey(c.id, key);
  }
  for (const [provider, settings] of Object.entries(book.presets ?? {})) {
    if (!runtime.getProvider(provider) || !settings.overrides.length && !settings.models?.length) continue;
    const route = presetDirectory(runtime, provider);
    const overrides = new Map(settings.overrides.map(model => [model.id, model]));
    const models = runtime.getAllModels(provider).map(model => {
      const override = overrides.get(model.id);
      if (!override || !('reasoning' in model)) return model;
      return { ...model, ...limits(override, model),
        input: override.input ?? model.input, reasoning: override.reasoning ?? model.reasoning };
    });
    const newModels = [...new Set([...settings.models ?? [], ...settings.retired ?? []])].filter(id => !models.some(model => model.id === id));
    if (route) for (const id of newModels) {
      const metadata = settings.metadata?.[id], override = overrides.get(id);
      models.push({ id, name: id, provider, api: route.api, baseUrl: route.baseUrl, ...limits(override, metadata),
        input: override?.input ?? metadata?.input ?? ['text'], reasoning: override?.reasoning ?? metadata?.reasoning ?? false,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
    }
    // Azure supplies the endpoint at authentication time. Re-registering it
    // as a custom provider would require a URL and lose that native behavior.
    if (settings.overrides.length && provider === 'azure' && !runtime.getRegisteredProviderConfig(provider)) {
      const native = runtime.getProvider(provider)!;
      runtime.registerNativeProvider({ ...native, getAllModels: () => models,
        getModels: () => models.filter((m): m is PiModel => 'reasoning' in m) });
    } else if (settings.overrides.length || route && newModels.length)
      runtime.registerProvider(provider, { ...runtime.getRegisteredProviderConfig(provider), models });
  }
  // A missing OAuth credential otherwise lets Pi resolve an ambient API key.
  // Keep the login methods available, but disable key resolution for this runtime.
  for (const [id, settings] of Object.entries(book.presets ?? {})) {
    if (!settings.preferAccount || relays.has(id)) continue;
    const provider = runtime.getProvider(id);
    if (!provider?.auth.apiKey) continue;
    runtime.registerNativeProvider({ ...provider, auth: { ...provider.auth, apiKey: {
      ...provider.auth.apiKey, check: async () => undefined, resolve: async () => undefined,
    } } });
  }
}
