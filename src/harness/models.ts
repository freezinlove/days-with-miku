import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { ModelConfig, AppConfig } from '../config.js';
import { readBook, connectionKey, bookPath, type RelayModel } from '../model-connections.js';
import { existsSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { RelayModelMatch } from './index.js';

type PiModel = NonNullable<ReturnType<ModelRuntime['getModel']>>;
const capabilities = (m: PiModel, includeThinking: boolean) => ({ input: [...m.input].sort(), reasoning: m.reasoning, contextWindow: m.contextWindow,
  maxTokens: m.maxTokens, thinkingLevelMap: includeThinking ? m.thinkingLevelMap : undefined });
const agrees = (candidates: PiModel[], includeThinking = true) => {
  const first = candidates[0];
  return first && candidates.every(m => isDeepStrictEqual(capabilities(m, includeThinking), capabilities(first, includeThinking))) ? first : undefined;
};

function describe(config: ModelConfig, existing: PiModel | undefined, source: PiModel | undefined) {
  const input = config.input ?? source?.input, reasoning = config.reasoning ?? source?.reasoning;
  const contextWindow = config.contextWindow ?? source?.contextWindow, maxTokens = config.maxTokens ?? source?.maxTokens;
  if (!input || reasoning === undefined || !contextWindow || !maxTokens) return;
  const api = config.api ?? existing?.api ?? 'openai-completions';
  return { ...existing, id: config.model, name: existing?.name ?? config.model, api, baseUrl: config.baseUrl!,
    input, reasoning, contextWindow, maxTokens, thinkingLevelMap: source?.api === api ? source.thinkingLevelMap : undefined,
    cost: existing?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
}

export function configureModel(runtime: ModelRuntime, config: ModelConfig, allowIncomplete = false): void {
  if (!config.baseUrl) return;
  const url = new URL(config.baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('模型 baseUrl 必须为不含凭据的 HTTP(S) 地址');
  const existing = runtime.getModel(config.provider, config.model);
  const model = describe(config, existing, existing ?? agrees(runtime.getModels().filter(m => m.id === config.model), false));
  if (!model && allowIncomplete) return;
  if (!model) throw Error(`模型 ${config.provider}/${config.model} 缺少能力描述，请配置基础模型或补充能力。`);
  runtime.registerProvider(config.provider, { baseUrl: config.baseUrl, api: model.api,
    authHeader: existing ? runtime.getCompatibilityRequestConfig(existing).authHeader : model.api !== 'anthropic-messages',
    models: [...runtime.getAllModels(config.provider).filter(m => m.id !== model.id), model] });
}

export async function registerConnections(runtime: ModelRuntime, config: AppConfig) {
  const matches: RelayModelMatch[] = [];
  const book = readBook(config);
  const saved = existsSync(bookPath(config.dataDir));
  const relays = new Set(book.connections.map(c => c.id));
  for (const id of Object.keys(book.credentials)) {
    if (book.connections.some(c => c.id === id) || !runtime.getProvider(id)) continue;
    const key = connectionKey(config, book, id);
    if (key) await runtime.setRuntimeApiKey(id, key);
  }
  const byId = new Map<string, PiModel[]>();
  for (const model of runtime.getModels()) {
    if (relays.has(model.provider)) continue;
    const group = byId.get(model.id);
    if (group) group.push(model); else byId.set(model.id, [model]);
  }
  for (const c of book.connections) {
    const key = connectionKey(config, book, c.id);
    const manual = new Map(c.manual.map(m => [m.id, m]));
    const configured = runtime.getModels(c.id);
    const models = new Map(configured.map(m => [m.id, m]));
    for (const id of new Set([...c.discovered, ...manual.keys(), ...models.keys(), ...(c.retired ?? [])])) {
      const m: RelayModel = manual.get(id) ?? { id };
      const base = m.base && !relays.has(m.base.provider) ? runtime.getModel(m.base.provider, m.base.id) : undefined;
      const existing = models.get(id);
      const candidates = (byId.get(id) ?? []).filter(model => model.api === c.api);
      const explicit = !!m.input && m.reasoning !== undefined && !!m.contextWindow && !!m.maxTokens;
      const automatic = m.base ? undefined : agrees(candidates);
      const match = base ? 'mapped' : explicit ? 'explicit' : m.base ? 'unmatched' : existing ? 'configured'
        : automatic ? 'automatic' : candidates.length > 1 ? 'conflict' : 'unmatched';
      if (!c.retired?.includes(id) || manual.has(id)) matches.push({ provider: c.id, id, match,
        candidates: match === 'conflict' ? candidates.map(model => ({ provider: model.provider, id: model.id })) : undefined });
      const model = match === 'unmatched' || match === 'conflict' ? undefined
        : describe({ ...m, provider: c.id, model: id, baseUrl: c.baseUrl, api: c.api }, existing, base ?? existing ?? automatic);
      if (model) models.set(id, { ...model, provider: c.id });
    }
    if (!saved || !key || !models.size) continue;
    runtime.registerProvider(c.id, { baseUrl: c.baseUrl, api: c.api, authHeader: c.api !== 'anthropic-messages', models: [...models.values()] });
    await runtime.setRuntimeApiKey(c.id, key);
  }
  return matches;
}
