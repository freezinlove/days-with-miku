import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { ModelConfig, AppConfig } from '../config.js';
import { readBook, connectionKey, bookPath, type RelayModel } from '../model-connections.js';
import { existsSync } from 'node:fs';

type PiModel = NonNullable<ReturnType<ModelRuntime['getModel']>>;
const capabilities = (m: PiModel) => ({ input: m.input, reasoning: m.reasoning, contextWindow: m.contextWindow, maxTokens: m.maxTokens });

function describe(config: ModelConfig, existing: PiModel | undefined, candidates: PiModel[], base?: PiModel) {
  const first = candidates[0];
  const source = base ?? existing ?? (first && candidates.every(m => JSON.stringify(capabilities(m)) === JSON.stringify(capabilities(first))) ? first : undefined);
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
  const model = describe(config, existing, runtime.getModels().filter(m => m.id === config.model));
  if (!model && allowIncomplete) return;
  if (!model) throw Error(`模型 ${config.provider}/${config.model} 缺少能力描述，请配置基础模型或补充能力。`);
  runtime.registerProvider(config.provider, { baseUrl: config.baseUrl, api: model.api,
    authHeader: existing ? runtime.getCompatibilityRequestConfig(existing).authHeader : model.api !== 'anthropic-messages',
    models: [...runtime.getAllModels(config.provider).filter(m => m.id !== model.id), model] });
}

export async function registerConnections(runtime: ModelRuntime, config: AppConfig) {
  if (!existsSync(bookPath(config.dataDir))) return;
  const book = readBook(config);
  for (const id of Object.keys(book.credentials)) {
    if (book.connections.some(c => c.id === id) || !runtime.getProvider(id)) continue;
    const key = connectionKey(config, book, id);
    if (key) await runtime.setRuntimeApiKey(id, key);
  }
  const byId = new Map<string, PiModel[]>();
  for (const model of runtime.getModels()) {
    const group = byId.get(model.id);
    if (group) group.push(model); else byId.set(model.id, [model]);
  }
  for (const c of book.connections) {
    const key = connectionKey(config, book, c.id);
    if (!key) continue;
    const manual = new Map(c.manual.map(m => [m.id, m]));
    const models = new Map(runtime.getAllModels(c.id).map(m => [m.id, m]));
    for (const id of new Set([...c.discovered, ...manual.keys(), ...(c.retired ?? [])])) {
      const m: RelayModel = manual.get(id) ?? { id };
      const base = m.base && runtime.getModel(m.base.provider, m.base.id);
      const model = describe({ ...m, provider: c.id, model: id, baseUrl: c.baseUrl, api: c.api }, runtime.getModel(c.id, id), byId.get(id) ?? [], base);
      if (model) models.set(id, { ...model, provider: c.id });
    }
    if (!models.size) continue;
    runtime.registerProvider(c.id, { baseUrl: c.baseUrl, api: c.api, authHeader: c.api !== 'anthropic-messages', models: [...models.values()] });
    await runtime.setRuntimeApiKey(c.id, key);
  }
}
