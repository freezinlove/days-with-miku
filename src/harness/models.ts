import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { ModelConfig, AppConfig } from '../config.js';
import { readBook, connectionKey } from '../model-connections.js';
import { isDeepStrictEqual } from 'node:util';

type PiModel = NonNullable<ReturnType<ModelRuntime['getModel']>>;
const capabilities = (m: PiModel) => ({ input: [...m.input].sort(), reasoning: m.reasoning, contextWindow: m.contextWindow, maxTokens: m.maxTokens });
const agrees = (candidates: PiModel[]) => {
  const first = candidates[0];
  return first && candidates.every(m => isDeepStrictEqual(capabilities(m), capabilities(first))) ? first : undefined;
};

function describe(config: ModelConfig, existing: PiModel | undefined, source: PiModel | undefined) {
  const input = config.input ?? source?.input, reasoning = config.reasoning ?? source?.reasoning;
  const contextWindow = config.contextWindow ?? source?.contextWindow, maxTokens = config.maxTokens ?? source?.maxTokens;
  if (!input || reasoning === undefined || !contextWindow || !maxTokens || maxTokens > contextWindow) return;
  const api = config.api ?? existing?.api ?? 'openai-completions';
  return { ...existing, id: config.model, name: existing?.name ?? config.model, api, baseUrl: config.baseUrl!,
    input, reasoning, contextWindow, maxTokens, thinkingLevelMap: source?.api === api ? source.thinkingLevelMap : undefined,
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

export function configureModel(runtime: ModelRuntime, config: ModelConfig, allowIncomplete = false): void {
  if (!config.baseUrl) return;
  const url = new URL(config.baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('模型 baseUrl 必须为不含凭据的 HTTP(S) 地址');
  const existing = runtime.getModel(config.provider, config.model);
  const model = describe(config, existing, existing ?? agrees(runtime.getModels().filter(m => m.id === config.model)));
  if (!model && allowIncomplete) return;
  if (!model) throw Error(`模型 ${config.provider}/${config.model} 缺少能力描述，请配置基础模型或补充能力。`);
  runtime.registerProvider(config.provider, { baseUrl: config.baseUrl, api: model.api,
    authHeader: existing ? runtime.getCompatibilityRequestConfig(existing).authHeader : model.api !== 'anthropic-messages',
    models: [...runtime.getAllModels(config.provider).filter(m => m.id !== model.id), model] });
}

export async function registerConnections(runtime: ModelRuntime, config: AppConfig) {
  // Execution children consume the normalized book without migrating it on disk.
  const book = readBook(config, false);
  const relays = new Set(book.connections.map(c => c.id));
  const byId = indexModels(runtime, relays);
  const catalogModel = (api: string, id: string) => byId.get(id)?.find(model => model.api === api);
  for (const id of Object.keys(book.credentials)) {
    if (relays.has(id) || !runtime.getProvider(id)) continue;
    const key = connectionKey(config, book, id);
    if (key) await runtime.setRuntimeApiKey(id, key);
  }
  for (const c of book.connections) {
    const key = connectionKey(config, book, c.id);
    const overrides = new Map(c.overrides.map(m => [m.id, m]));
    const models = [...new Set([...c.models, ...c.retired ?? []])].map(id => {
      const m = overrides.get(id);
      const existing = c.legacy ? runtime.getModel(c.id, id) : undefined;
      const base = m?.base && !relays.has(m.base.provider) ? runtime.getModel(m.base.provider, m.base.id) : undefined;
      const source = base ?? existing ?? catalogModel(c.api, id) ?? (id.includes('/') ? catalogModel(c.api, id.split('/').at(-1)!) : undefined);
      const remote = Object.hasOwn(c.metadata ?? {}, id) ? c.metadata?.[id] : undefined;
      const contextWindow = m?.contextWindow ?? source?.contextWindow ?? remote?.contextWindow ?? 272000;
      const maxTokens = Math.min(contextWindow, m?.maxTokens ?? source?.maxTokens ?? remote?.maxTokens ?? 32000);
      return { ...existing, provider: c.id, id, name: existing?.name ?? id, baseUrl: c.baseUrl, api: c.api, contextWindow, maxTokens,
        input: m?.input ?? source?.input ?? ['text', 'image'] as const, reasoning: m?.reasoning ?? source?.reasoning ?? false,
        thinkingLevelMap: source?.api === c.api ? source.thinkingLevelMap : undefined,
        cost: existing?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
    });
    if (!models.length) continue;
    const siblings = c.legacy ? runtime.getAllModels(c.id).filter(m => !models.some(model => model.id === m.id)) : [];
    runtime.registerProvider(c.id, { baseUrl: c.baseUrl, api: c.api, authHeader: c.api !== 'anthropic-messages', models: [...siblings, ...models] });
    if (key) await runtime.setRuntimeApiKey(c.id, key);
  }
  for (const [provider, settings] of Object.entries(book.presets ?? {})) {
    if (!runtime.getProvider(provider) || !settings.overrides.length) continue;
    const overrides = new Map(settings.overrides.map(model => [model.id, model]));
    const models = runtime.getAllModels(provider).map(model => {
      const override = overrides.get(model.id);
      if (!override || !('reasoning' in model)) return model;
      const contextWindow = override.contextWindow ?? model.contextWindow;
      return { ...model, contextWindow, maxTokens: Math.min(contextWindow, override.maxTokens ?? model.maxTokens),
        input: override.input ?? model.input, reasoning: override.reasoning ?? model.reasoning };
    });
    runtime.registerProvider(provider, { models });
  }
}
