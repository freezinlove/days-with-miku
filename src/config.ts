import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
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
  externalPersona: boolean;
  defaultPersonaPath: string;
  backgroundPath: string;
  defaultBackgroundPath: string;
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

export class MissingDataDirectory extends Error {}

function saveRegistration(location:string,value:string) {
  const temporary = location + '.' + randomUUID();
  writeFileSync(temporary, value + '\n', { flag: 'wx', mode: 0o600, flush: true });
  renameSync(temporary, location);
}

export function registerDataDir(directory: string, root = userDataDir(), companion?:string) {
  if (companion) saveRegistration(resolve(root,'data-identity'),companion);
  saveRegistration(resolve(root,'data-directory'),directory);
}

export function registration(directory:string,root=userDataDir()) {
  const path=resolve(root,'data-directory');
  if (!existsSync(path) || resolve(readFileSync(path,'utf8').trim())!==resolve(directory)) return;
  const id=resolve(root,'data-identity');
  return {id:existsSync(id) ? readFileSync(id,'utf8').trim() : undefined};
}

export function confirmDataIdentity(directory:string,id:string,root=userDataDir()) {
  const current=registration(directory,root);
  if (!current || current.id===id) return;
  if (current.id!==undefined && current.id!=='initializing') throw new MissingDataDirectory('当前目录与登记的 Miku 身份不一致。');
  saveRegistration(resolve(root,'data-identity'),id);
}

export function defaultDataDir(root = userDataDir(), legacy = resolve(installationDir, '.miku')): string {
  root = resolve(root); legacy = resolve(legacy);
  const location = resolve(root, 'data-directory');
  const identity = resolve(root,'data-identity');
  if (!existsSync(location)) {
    if (existsSync(identity)) throw new MissingDataDirectory('原数据位置登记缺失，请重新选择已有的私人目录。');
    mkdirSync(root, { recursive: true });
    const entries = readdirSync(root);
    const fresh = entries.length === 0;
    const directory = fresh && existsSync(legacy) && readdirSync(legacy).length > 0 ? legacy
      : process.platform === 'win32' && entries.every(name => name === 'Data') ? resolve(root, 'Data') : root;
    if (directory !== legacy) mkdirSync(directory, { recursive: true });
    try {
      writeFileSync(location, directory + '\n', { flag: 'wx', mode: 0o600 });
      if (!existsSync(resolve(directory,'work.sqlite')))
        writeFileSync(identity,'initializing\n',{flag:'wx',mode:0o600,flush:true});
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const directory = readFileSync(location, 'utf8').trim();
  if (!isAbsolute(directory) || !existsSync(directory) || !statSync(directory).isDirectory()) {
    throw new MissingDataDirectory(`已登记的 Miku 数据目录不可用；请检查 ${location}，不会自动创建空白身份。`);
  }
  if (!existsSync(resolve(directory,'work.sqlite')) && registration(directory,root)?.id!=='initializing')
    throw new MissingDataDirectory('登记位置缺少原来的聊天数据库，不会自动创建空白身份。');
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
  if (input.personaPath !== undefined && typeof input.personaPath !== 'string') throw new Error('personaPath 必须是字符串');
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
  const customBackground = resolve(dataDir, 'background.md'), defaultBackgroundPath = resolve(installationDir, 'personas/miku-background.md');
  return {
    dataDir,
    // A persona edited in the desktop settings lives with the user's data, not in the installation.
    externalPersona: !!input.personaPath,
    personaPath: input.personaPath ? resolve(installationDir, input.personaPath)
      : existsSync(resolve(dataDir, 'persona.md')) ? resolve(dataDir, 'persona.md') : resolve(installationDir, 'personas/miku.md'),
    defaultPersonaPath: resolve(installationDir, 'personas/miku.md'),
    backgroundPath: existsSync(customBackground) ? customBackground : defaultBackgroundPath, defaultBackgroundPath,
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
  const text = modelRedactor(config, activeKey)(error instanceof Error ? error.message : String(error));
  return text.includes('OAuth refresh failed for ') ? redactLoginDetail(text) : text;
}

// OAuth diagnostics may contain a raw JSON body, form fields or free text.
export function redactLoginDetail(text: string, credential?: Record<string, unknown>) {
  for (const field of ['access', 'refresh', 'accountId', 'account_id', 'userId', 'email', 'idToken']) {
    const secret = credential?.[field];
    if (typeof secret === 'string' && secret) text = text.replaceAll(secret, '[redacted]');
  }
  return text.replace(/((?:access|refresh|(?:access|refresh|id)?[_-]?token|(?:chatgpt[_-]?)?(?:account|user)[_ -]?id|email)["']?\s*[:=]\s*["']?)[^"'\s,}&]+/gi, '$1[redacted]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[redacted]')
    .replace(/(?<![\w.+-])[\w.+-]+@[\w.-]+\.\w+/g, '[redacted]');
}

// Read credentials once when projecting a whole task history.
export function modelRedactor(config: AppConfig, activeKey?: string) {
  let key: string | undefined;
  try { key = readApiKey(config); } catch { /* A missing/unreadable credential must not mask the original error. */ }
  const keys = new Set([key, activeKey, ...(connectionKeys.get(config.dataDir) ?? [])]);
  return (text: string) => {
    for (const secret of keys) if (secret) text = text.split(secret).join('[redacted]');
    return text.replace(/(Bearer\s+)\S+/gi, '$1[redacted]');
  };
}

export function saveSkillWriteApproval(dataDir: string, writeApproval: boolean): void {
  const path = resolve(dataDir, 'config.json');
  const input = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  input.skills = { ...input.skills, write_approval: writeApproval };
  writeFileSync(path, JSON.stringify(input, null, 2) + '\n');
}
