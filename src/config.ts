import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ModelConfig {
  provider: string;
  model: string;
  apiKeyEnv?: string;
  apiKeyFile?: string;
  baseUrl?: string;
  api?: 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai';
  contextWindow?: number;
  maxTokens?: number;
  input?: ('text' | 'image')[];
  reasoning?: boolean;
}

export interface AppConfig {
  dataDir: string;
  personaPath: string;
  defaultPersonaPath: string;
  model: ModelConfig;
  maxWorkers: number;
  skills?: { creation_nudge_interval: number; write_approval: boolean };
  auxiliary?: { background_review: { enabled: boolean; provider?: string; model?: string; max_input_tokens?: number } };
}

const installationDir = fileURLToPath(new URL('../', import.meta.url));

export function userDataDir(): string {
  if (process.platform === 'win32') return resolve(process.env.LOCALAPPDATA || resolve(homedir(), 'AppData', 'Local'), 'Days with Miku');
  if (process.platform === 'darwin') return resolve(homedir(), 'Library', 'Application Support', 'Days with Miku');
  return resolve(process.env.XDG_DATA_HOME || resolve(homedir(), '.local', 'share'), 'days-with-miku');
}

// One stable location record, not a data migration framework. Existing SQLite,
// Pi refs, package paths and legacy workspaces stay at their original paths.
export function defaultDataDir(root = userDataDir(), legacy = resolve(installationDir, '.miku')): string {
  root = resolve(root); legacy = resolve(legacy);
  const location = resolve(root, 'data-directory');
  if (!existsSync(location)) {
    mkdirSync(root, { recursive: true });
    const directory = readdirSync(root).length === 0 && existsSync(legacy) && readdirSync(legacy).length > 0 ? legacy : root;
    try { writeFileSync(location, directory + '\n', { flag: 'wx', mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const directory = readFileSync(location, 'utf8').trim();
  if (!isAbsolute(directory) || !existsSync(directory) || !statSync(directory).isDirectory()) {
    throw new Error(`已登记的 Miku 数据目录不可用；请检查 ${location}，不会自动创建空白身份。`);
  }
  return directory;
}

export function loadConfig(dataDir?: string): AppConfig {
  dataDir ??= process.env.MIKU_HOME ?? defaultDataDir();
  if (!dataDir.trim() || !isAbsolute(dataDir)) throw new Error('MIKU_HOME／数据目录必须为绝对路径');
  dataDir = resolve(dataDir);
  mkdirSync(dataDir, { recursive: true });
  const path = resolve(dataDir, 'config.json');
  const input = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('config.json 必须是对象');
  const model = input.model ?? {};
  if (typeof model !== 'object' || Array.isArray(model)) throw new Error('model 必须是对象');
  for (const key of ['personaPath']) {
    if (input[key] !== undefined && typeof input[key] !== 'string') throw new Error(`${key} 必须是字符串`);
  }
  for (const key of ['provider', 'model', 'apiKeyEnv', 'apiKeyFile', 'baseUrl', 'api']) {
    if (model[key] !== undefined && typeof model[key] !== 'string') throw new Error(`model.${key} 必须是字符串`);
  }
  if (model.api && !['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'].includes(model.api)) throw new Error('不支持该 model.api 协议');
  const integer = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) ? value
    : typeof value === 'string' && /^[+-]?\d+$/.test(value.trim()) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
  const interval = integer(input.skills?.creation_nudge_interval) ?? 15;
  const writeApproval = input.skills?.write_approval === true;
  const review = input.auxiliary?.background_review ?? {};
  const background = ![false, 0, '0', 'false', 'no', 'off'].includes(typeof review.enabled === 'string' ? review.enabled.trim().toLowerCase() : review.enabled);
  const maxWorkers = input.maxWorkers ?? 4;
  if (!Number.isInteger(maxWorkers) || maxWorkers < 1 || maxWorkers > 32) throw new Error('maxWorkers 必须为 1—32 的整数');
  for (const key of ['contextWindow', 'maxTokens']) {
    if (model[key] !== undefined && (!Number.isInteger(model[key]) || model[key] < 1)) throw new Error(`model.${key} 必须是正整数`);
  }
  if (model.reasoning !== undefined && typeof model.reasoning !== 'boolean') throw new Error('model.reasoning 必须为布尔值');
  if (model.input !== undefined && (!Array.isArray(model.input) || !model.input.length || model.input.some((value: unknown) => value !== 'text' && value !== 'image'))) throw new Error('model.input 必须为 text／image 数组');
  return {
    dataDir,
    // Old workspace remains in the user's file but no longer chooses task cwd.
    // A persona edited in the desktop settings lives with the user's data, not in the installation.
    personaPath: input.personaPath ? resolve(installationDir, input.personaPath)
      : existsSync(resolve(dataDir, 'persona.md')) ? resolve(dataDir, 'persona.md') : resolve(installationDir, 'personas/miku.md'),
    defaultPersonaPath: resolve(installationDir, 'personas/miku.md'),
    model: { provider: '', model: '', ...model },
    maxWorkers, skills: { creation_nudge_interval: interval, write_approval: writeApproval }, auxiliary: { background_review: { enabled: background, provider: typeof review.provider === 'string' ? review.provider.trim() : undefined, model: typeof review.model === 'string' ? review.model.trim() : undefined, max_input_tokens: integer(review.max_input_tokens) } },
  };
}

export function readApiKey(config: AppConfig): string | undefined {
  if (config.model.apiKeyEnv && process.env[config.model.apiKeyEnv]) return process.env[config.model.apiKeyEnv];
  if (config.model.apiKeyFile) {
    const path = resolve(config.dataDir, config.model.apiKeyFile);
    try { return readFileSync(path, 'utf8').trim() || undefined; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return undefined;
}

const connectionKeys = new Map<string, Set<string>>();
export function rememberModelKeys(dir: string, keys: string[]) {
  if (!keys.length) return;
  const known = connectionKeys.get(dir) ?? new Set<string>();
  for (const key of keys) known.add(key);
  connectionKeys.set(dir, known);
}

export function redactError(error: unknown, config: AppConfig, activeKey?: string): string {
  let text = error instanceof Error ? error.message : String(error);
  let key: string | undefined;
  try { key = readApiKey(config); } catch { /* A missing/unreadable credential must not mask the original error. */ }
  for (const secret of [key, activeKey, ...(connectionKeys.get(config.dataDir) ?? [])]) if (secret) text = text.split(secret).join('[redacted]');
  return text.replace(/(Bearer\s+)\S+/gi, '$1[redacted]');
}

/** What the desktop settings edit: one connection, either a Pi preset provider or a compatible endpoint. */
export interface ModelSettings {
  kind: 'preset' | 'openai-compatible' | 'anthropic-compatible';
  provider?: string; model: string; baseUrl?: string; apiKey?: string;
}
const compatible = { 'openai-compatible': 'openai-completions', 'anthropic-compatible': 'anthropic-messages' } as const;

export function describeModel(model: ModelConfig): Omit<ModelSettings, 'apiKey'> {
  const kind = model.baseUrl ? (model.api === 'anthropic-messages' ? 'anthropic-compatible' : 'openai-compatible') : 'preset';
  return { kind, provider: kind === 'preset' ? model.provider : undefined, model: model.model, baseUrl: model.baseUrl };
}

/** The model section that settings would write; existing key sources are kept unless a new key is given. */
export function modelFromSettings(previous: ModelConfig, input: ModelSettings, dataDir: string): ModelConfig {
  if (!input.model.trim()) throw new Error('请填写模型名');
  const sameEndpoint = input.kind === 'preset'
    ? !previous.baseUrl && previous.provider === input.provider
    : !!previous.baseUrl && new URL(previous.baseUrl).href.replace(/\/$/, '') === new URL(input.baseUrl ?? '').href.replace(/\/$/, '');
  const keep = input.apiKey ? { apiKeyFile: resolve(dataDir, 'model-key') }
    : sameEndpoint ? { ...(previous.apiKeyFile && { apiKeyFile: previous.apiKeyFile }), ...(previous.apiKeyEnv && { apiKeyEnv: previous.apiKeyEnv }) } : {};
  // Capabilities written for the same model stay with it.
  const same = sameEndpoint && previous.model === input.model.trim()
    ? Object.fromEntries((['contextWindow', 'maxTokens', 'input', 'reasoning'] as const).filter(key => previous[key] !== undefined).map(key => [key, previous[key]])) : {};
  if (input.kind === 'preset') {
    if (!input.provider) throw new Error('请选择服务商');
    return { provider: input.provider, model: input.model.trim(), ...keep, ...same };
  }
  const url = new URL(input.baseUrl ?? '');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('接口地址必须是不含凭据的 http(s) 地址');
  return { provider: input.kind, model: input.model.trim(), baseUrl: url.toString().replace(/\/$/, ''), api: compatible[input.kind], ...keep, ...same };
}

function updateConfigFile(dataDir: string, update: (input: Record<string, unknown>) => Record<string, unknown>): void {
  const path = resolve(dataDir, 'config.json');
  const input = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  writeFileSync(path, JSON.stringify(update(input), null, 2) + '\n');
}

/** Write the model section of config.json, and the key file when a new key is given. Other settings are kept. */
export function saveModelConfig(dataDir: string, model: ModelConfig, apiKey?: string): void {
  updateConfigFile(dataDir, input => {
    if (apiKey) writeFileSync(resolve(dataDir, 'model-key'), apiKey.trim() + '\n', { mode: 0o600 });
    return { ...input, model };
  });
}

export function saveSkillWriteApproval(dataDir: string, writeApproval: boolean): void {
  updateConfigFile(dataDir, input => ({ ...input,
    skills: { ...(input.skills as Record<string, unknown> | undefined), write_approval: writeApproval },
  }));
}
