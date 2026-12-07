import { isDeepStrictEqual } from 'node:util';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeModel, loadConfig, modelFromSettings, readApiKey, redactError, saveModelConfig, type AppConfig, type ModelSettings } from './config.js';
import { companionTools, contextMessage, loadCompanionPrompt, type MessageContext } from './companion/index.js';
import { PiAccounts, PiFactory, PiResources, type ExecutionFactory } from './harness/index.js';
import { WorkService } from './work/index.js';
import { deleteConnection, discoverDraft, readBook, recordModelTest, saveConnection, visibleConnections, savePresetKey, connectionKey } from './model-connections.js';
import { Pomodoro } from './pomodoro.js';
import type { ConnectionInfo, DesktopModel, DesktopModels, SkillsOverview, SkillsSettings, TypingReceipt } from './protocol.js';

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('请求超过 1 MiB');
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请求必须是 JSON 对象');
  return value;
}

function text(input: Record<string, unknown>, key: string, fallback?: string): string {
  const value = input[key] ?? fallback;
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${key} 必须为非空文本`);
  return value;
}

function acquireLock(path: string): void {
  if (existsSync(path)) {
    const pid = Number(readFileSync(path, 'utf8'));
    if (!Number.isInteger(pid) || pid < 1) throw new Error('后台锁文件异常，请核对后处理');
    let alive = true;
    try { process.kill(pid, 0); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') alive = false;
    }
    if (alive) throw new Error('这个数据目录已有后台进程；请连接已有后台');
    unlinkSync(path);
  }
  const fd = openSync(path, 'wx', 0o600);
  try { writeFileSync(fd, String(process.pid)); } finally { closeSync(fd); }
}

export async function startServer(config: AppConfig, factory: ExecutionFactory = new PiFactory(config), now?: () => number) {
  let activeKey = readApiKey(config);
  const formatError = (error: unknown) => redactError(error, config, activeKey);
  const accounts = new PiAccounts(factory, formatError);
  const lockPath = resolve(config.dataDir, 'server.lock');
  const connectionPath = resolve(config.dataDir, 'server.json');
  acquireLock(lockPath);
  let work: WorkService;
  let pomodoro: Pomodoro;
  const resources = new PiResources(config, () => work.resourcesChanged());
  try {
    work = new WorkService({
      dataDir: config.dataDir,
      personalMemory:true, persona:readFileSync(config.personaPath, 'utf8'),
      companionPrompt: loadCompanionPrompt(config.personaPath), factory, maxWorkers: config.maxWorkers,
      skillInterval: config.skills?.creation_nudge_interval,
      skillWriteApproval: config.skills?.write_approval,
      automaticSkillReviews: config.auxiliary?.background_review.enabled, skillKeyEnv: config.model.apiKeyEnv,
      resourceDiagnostics: (loaded, failed) => resources.extensionDiagnostics(loaded, failed),
      formatError, now,
    });
    work.setCompanionTools(companionTools(work));
    pomodoro = new Pomodoro(config.dataDir);
  } catch (error) { unlinkSync(lockPath); throw error; }
  const token = randomBytes(32).toString('hex');
  const streams = new Set<ServerResponse>();
  let closed = false;
  let modelSave = Promise.resolve();
  const server = createServer((request, response) => {
    void handle(request, response).catch(error => {
      if (!response.headersSent) json(response, 400, { error: formatError(error) });
      else response.destroy();
    });
  });

  async function handle(request: IncomingMessage, response: ServerResponse) {
    if (request.headers.authorization !== `Bearer ${token}`) return json(response, 401, { error: '需要本机连接凭据' });
    if (request.headers.origin) return json(response, 403, { error: '此阶段仅接受本机 CLI；Web 接入需显式配置来源' });
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] === 'sessions' && parts[1] && work.getSession(parts[1]).skillReview) throw new Error('请通过 Skill 列表查看复盘');
    if (request.method === 'GET') {
      if (url.pathname === '/skills/sources') return json(response, 200, work.skills.sources());
      if (url.pathname === '/skills') return json(response, 200, { candidates: work.skills.list(), reviews: work.skills.status(),
        writeApproval: work.skills.writeApproval, skills: work.skills.library.list() } satisfies SkillsOverview);
      if (parts[0] === 'skills' && parts[1] && parts[2] === 'diff') return json(response, 200, work.skills.diff(parts[1]));
      if (url.pathname === '/health') return json(response, 200, { status: 'ready', companionId: work.companionId });
      if (url.pathname === '/pomodoro') return json(response, 200, pomodoro.snapshot());
      if (url.pathname === '/snapshot') return json(response, 200, work.snapshot());
      if (url.pathname === '/resources') return json(response, 200, await resources.list());
      if (parts[0] === 'resources' && parts.length === 2) return json(response, 200, await resources.detail(parts[1]!));
      if (url.pathname === '/schedules') return json(response, 200, work.listSchedules());
      if (url.pathname === '/auth/providers') return json(response, 200, await accounts.providers());
      if (url.pathname === '/auth') return json(response, 200, accounts.snapshot());
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'details') return json(response, 200, await work.details(parts[1]));
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'entries') return json(response, 200, await work.entries(parts[1]));
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'models') return json(response, 200, await work.models(parts[1]));
      if (url.pathname === '/deliveries') return json(response, 200, work.listWorkspaces());
      if (parts[0] === 'revisions' && parts[1] && parts[2] === 'diff') return json(response, 200, await work.revisionDiff(parts[1]));
      if (parts[0] === 'runs' && parts[1]) return json(response, 200, work.getRun(parts[1]));
      if (parts[0] === 'tasks' && parts[1] && parts[2] === 'steps') return json(response, 200, await work.taskSteps(parts[1]));
      if (parts[0] === 'tasks' && parts[1]) return json(response, 200, work.taskResult(parts[1]));
      if (url.pathname === '/persona') return json(response, 200, persona());
      if (url.pathname === '/model-config') return json(response, 200, await modelSettings());
      if (url.pathname === '/connections') return json(response, 200, visibleConnections(config));
      if (url.pathname === '/desktop-providers') return json(response, 200, await desktopProviders());
      if (url.pathname === '/desktop-models') return json(response, 200, await desktopModels());
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'history') {
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const limit = Number(url.searchParams.get('limit') ?? 16000);
        if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 64000) throw new Error('记录分页参数不合法');
        const history = await work.history(parts[1]);
        return json(response, 200, { text: history.slice(offset, offset + limit), nextOffset: Math.min(offset + limit, history.length), total: history.length });
      }
      if (url.pathname === '/events') {
        response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        streams.add(response);
        const write = (value: unknown) => {
          if (response.destroyed || response.writableEnded) return;
          // A large snapshot may fill the buffer; Node still sends that write.
          // Disconnect only if more events arrive before it drains, then resync.
          if (response.writableNeedDrain) { response.destroy(); return; }
          response.write(`data: ${JSON.stringify(value)}\n\n`);
        };
        // Snapshot and subscription are synchronous; no awaited gap can lose a transition.
        write({ type: 'snapshot', ...work.snapshot() });
        const unsubscribe = work.subscribe(write);
        const heartbeat = setInterval(() => { if (!response.write(': alive\n\n')) response.destroy(); }, 20000);
        heartbeat.unref();
        response.on('close', () => { unsubscribe(); clearInterval(heartbeat); streams.delete(response); });
        return;
      }
    }
    if (request.method === 'POST') {
      const input = await body(request);
      if (url.pathname === '/typing') {
        if (Object.keys(input).length) throw new Error('请求必须是空 JSON 对象');
        work.typing();
        return json(response, 200, { ok: true } satisfies TypingReceipt);
      }
      if (url.pathname === '/pomodoro') return json(response, 200, pomodoro.command(input));
      if (url.pathname === '/connections/discover') {
        const result = await discoverDraft(config, input);
        return json(response, 200, { ...result, matches: await factory.getRelayModelMatches?.(result) ?? [] });
      }
      if (url.pathname === '/connections/delete') {
        const save = modelSave.then(() => deleteConnection(config, text(input, 'provider')));
        modelSave = save.catch(() => {});
        await save;
        return json(response, 200, { ok: true });
      }
      if (url.pathname === '/connections') {
        const save = modelSave.then(() => saveConnection(config, input, async (api, ids) => {
          const [presets, matches] = await Promise.all([factory.getModelPresets?.(), factory.getRelayModelMatches?.({ api, ids })]);
          const defaults = new Map(matches?.map(m => [m.id, m.limits]));
          return model => model.base ? presets?.find(p => p.id === model.base?.provider)?.models.find(m => m.id === model.base?.id) : defaults.get(model.id);
        }));
        modelSave = save.then(() => {}, () => {});
        return json(response, 200, await save);
      }
      if (url.pathname === '/connections/preset') {
        const provider = text(input, 'provider');
        const presets = await factory.getModelPresets?.() ?? [];
        const preset = presets.find(p => p.id === provider);
        if (!preset) throw Error('未知的 Pi 提供商');
        const save = modelSave.then(() => savePresetKey(config, provider, input, preset.models));
        modelSave = save.catch(() => {});
        await save;
        return json(response, 200, { ok: true });
      }
      if (url.pathname === '/desktop-model' || url.pathname === '/desktop-model/test') {
        const model = { provider: text(input, 'provider'), id: text(input, 'id') };
        if (url.pathname.endsWith('/test')) {
          if (!factory.testModel) throw Error('当前执行器不支持连接测试');
          const test = factory.testModel.bind(factory);
          const save = modelSave.then(async () => { await test(model); recordModelTest(config, model.provider, model.id); });
          modelSave = save.catch(() => {});
          await save;
          return json(response, 200, { ok: true });
        }
        if (!(await desktopModels()).groups.some(g => g.provider === model.provider && g.models.some(m => m.id === model.id && m.available))) throw Error('模型不可用，请检查是否启用及其能力和凭据');
        return json(response, 200, await work.selectDesktopModel(model, input.thinking === undefined ? undefined : text(input, 'thinking')));
      }
      if (url.pathname === '/skills/review') return json(response, 202, work.skills.request(text(input, 'sessionId'), true, input.focus === undefined ? '' : text(input, 'focus')));
      if (url.pathname === '/skills/settings') {
        if (typeof input.writeApproval !== 'boolean') throw new Error('writeApproval 必须为布尔值');
        work.skills.setWriteApproval(input.writeApproval);
        return json(response, 200, { writeApproval: work.skills.writeApproval } satisfies SkillsSettings);
      }
      if (parts[0] === 'skills' && parts[1] === 'library' && parts.length === 4) {
        if (parts[3] === 'restore') return json(response, 200, work.skills.library.restore(parts[2]!));
        if (parts[3] === 'pin') {
          if (typeof input.pinned !== 'boolean') throw new Error('pinned 必须为布尔值');
          return json(response, 200, work.skills.library.pin(parts[2]!, input.pinned));
        }
      }
      if (parts[0] === 'skills' && parts[1] && (parts[2] === 'approve' || parts[2] === 'reject' || parts[2] === 'undo')) {
        return json(response, 200, await work.skills.decide(parts[1], parts[2]));
      }
      if (url.pathname === '/auth/login') {
        if (input.method !== 'oauth' && input.method !== 'api_key') throw new Error('无效的登录方式');
        return json(response, 202, accounts.start(text(input, 'provider'), input.method));
      }
      if (url.pathname === '/auth/cancel') return json(response, 200, accounts.cancel());
      if (url.pathname === '/auth/logout') { await accounts.logout(text(input, 'provider')); return json(response, 200, { ok: true }); }
      if (url.pathname === '/auth/answer' || (parts[0] === 'sessions' && parts[2] === 'answer')) {
        if (input.value !== undefined && typeof input.value !== 'string' && typeof input.value !== 'boolean') throw new Error('交互答复必须为文字、布尔值或取消');
        if (parts[0] === 'auth') return json(response, 200, accounts.answer(text(input, 'id'), input.value));
        work.answer(parts[1]!, text(input, 'id'), input.value); return json(response, 200, { ok: true });
      }
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'thinking') return json(response, 200, await work.selectThinking(parts[1], text(input, 'thinking')));
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'title') return json(response, 200, work.renameSession(parts[1], text(input, 'title')));
      if (parts[0] === 'schedules') {
        if (parts[1] && parts[2]) {
          if (!['pause', 'resume', 'remove'].includes(parts[2])) throw new Error('未知定时操作');
          work.controlSchedule(parts[1], parts[2] as 'pause' | 'resume' | 'remove');
          return json(response, 200, { ok: true });
        }
        return json(response, parts[1] ? 200 : 201, work.saveSchedule({
          title: text(input, 'title'), goal: text(input, 'goal'), cwd: text(input, 'cwd'), when: text(input, 'when'),
          timezone: input.timezone === undefined ? undefined : text(input, 'timezone'),
        }, parts[1]));
      }
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'model') {
        return json(response, 200, await work.selectModel(parts[1], { provider: text(input, 'provider'), id: text(input, 'id') }));
      }
      if (url.pathname === '/resources') {
        if (input.action === 'add' || input.action === 'install') {
          const { status, message } = await resources.add(text(input, 'source'), input.action === 'add');
          return json(response, status, input.action === 'install' ? { ...await resources.list(), message } : { message });
        }
        if (input.action === 'check') return json(response, 200, await resources.check(text(input, 'id')));
        if (input.action === 'remove' || input.action === 'enable' || input.action === 'disable') {
          const legacy = input.action === 'remove' && input.id === undefined;
          const message = await resources.change(input.action, text(input, legacy ? 'source' : 'id'), () => work.hasRunningWork(), legacy);
          return json(response, 200, legacy ? { ...await resources.list(), message } : { message });
        }
        throw new Error('未知资源操作。');
      }
      const workspaceId = input.workspaceId === undefined ? undefined : text(input, 'workspaceId');
      if (url.pathname === '/tasks') return json(response, 202, work.delegate(text(input, 'title'), text(input, 'goal'), workspaceId ? undefined : text(input, 'cwd'),
        { workspaceId, attachments: input.attachments as string[] | undefined }));
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'checkpoint') return json(response, 201, await work.checkpoint(parts[1]));
      if (parts[0] === 'revisions' && parts[1] && parts[2] === 'apply') return json(response, 200, await work.applyRevision(parts[1]));
      if (parts[0] === 'operations' && parts[1] && parts[2] === 'undo') return json(response, 200, await work.undoOperation(parts[1]));
      if (parts[0] === 'operations' && parts[1] && parts[2] === 'recover') {
        if (input.action !== 'finish' && input.action !== 'rollback') throw new Error('action 必须为 finish 或 rollback');
        return json(response, 200, await work.recoverOperation(parts[1], input.action));
      }
      if (url.pathname === '/messages') {
        const id = text(input, 'sessionId', work.companionId);
        if (input.mode !== undefined && input.mode !== 'steer' && input.mode !== 'followUp') throw new Error('mode 必须为 steer 或 followUp');
        if (input.queuedRunId !== undefined && input.text !== undefined) throw new Error('引导已有消息时不要重复提交文本');
        const context = messageContext(input.context);
        if (context && (id !== work.companionId || input.queuedRunId !== undefined)) throw new Error('任务上下文只能随发给 Miku 的新消息提交');
        const contextual = context && await withContext(context, typeof input.text === 'string' ? input.text : '');
        const message = input.queuedRunId !== undefined ? { queuedRunId: text(input, 'queuedRunId') }
          : contextual?.prompt ?? text(input, 'text');
        if (input.attachments !== undefined && (!Array.isArray(input.attachments) || input.attachments.some((item: unknown) => typeof item !== 'string'))) throw new Error('attachments 必须为文件路径列表');
        return json(response, 202, await work.send(id, message, input.mode, 'user', input.attachments, contextual && { ...contextual.message, attachments: input.attachments }));
      }
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'queue' && parts[3] && parts[4] === 'cancel') {
        work.cancelQueued(parts[1], parts[3]);
        return json(response, 200, { cancelled: true });
      }
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'stop') {
        work.getSession(parts[1]);
        void work.stop(parts[1]).catch(() => { /* Run result reports cancellation errors. */ });
        return json(response, 202, { accepted: true, message: '已请求停止；最终状态以运行记录为准' });
      }
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'resume') return json(response, 202, await work.resume(parts[1]));
      if (url.pathname === '/model-config') {
        const save = modelSave.then(() => updateModel(input as unknown as ModelSettings));
        modelSave = save.catch(() => {});
        await save;
        return json(response, 200, await modelSettings());
      }
      if (url.pathname === '/persona') {
        const custom = resolve(config.dataDir, 'persona.md');
        if (input.reset === true) { if (existsSync(custom)) unlinkSync(custom); }
        else writeFileSync(custom, text(input, 'text'), 'utf8');
        return json(response, 200, persona());
      }
      if (url.pathname === '/shutdown') {
        json(response, 202, { accepted: true });
        setImmediate(() => { void close(); });
        return;
      }
    }
    json(response, 404, { error: '接口不存在' });
  }

  async function updateModel(settings: ModelSettings) {
    if (!['preset', 'openai-compatible', 'anthropic-compatible'].includes(settings.kind)) throw new Error('未知的服务商类型');
    if (typeof settings.model !== 'string' || !settings.model.trim()) throw new Error('请填写模型名');
    if (settings.apiKey !== undefined && typeof settings.apiKey !== 'string') throw new Error('API Key 必须为文本');
    settings = { ...settings, apiKey: settings.apiKey?.trim() || undefined };
    const saved = loadConfig(config.dataDir);
    const savedKey = readApiKey(saved);
    let next = modelFromSettings(saved.model, settings, config.dataDir);
    const key = settings.apiKey ?? readApiKey({ ...saved, model: next });
    const previous = describeModel(saved.model);
    const sameConnection = previous.kind === settings.kind && previous.model === next.model && (settings.kind === 'preset'
      ? previous.provider === next.provider : previous.baseUrl === settings.baseUrl?.trim() || previous.baseUrl === next.baseUrl);
    if (sameConnection) {
      if (key === savedKey) return;
      // The desktop form exposes only a subset of a custom connection.
      next = { ...saved.model, apiKeyFile: next.apiKeyFile };
      delete next.apiKeyEnv;
    }
    await factory.checkModel?.(next);
    saveModelConfig(config.dataDir, next, settings.apiKey);
    if (isDeepStrictEqual(next, config.model) && key === activeKey) {
      work.setModelWhenIdle(undefined);
      return;
    }
    work.setModelWhenIdle(() => {
      factory.setModelConnection?.(next, key);
      config.model = next;
      activeKey = key;
    });
  }

  async function modelSettings() {
    const saved = loadConfig(config.dataDir).model;
    const key = Boolean(saved.apiKeyEnv && process.env[saved.apiKeyEnv]) || Boolean(saved.apiKeyFile && existsSync(resolve(config.dataDir, saved.apiKeyFile)));
    return { pending: work.modelChangePending, current: { ...describeModel(saved), hasKey: key }, running: describeModel(config.model), presets: await factory.getModelPresets?.() ?? [] };
  }

  async function desktopModels(): Promise<DesktopModels> {
    await modelSave;
    const [catalog, matches, presets] = await Promise.all([
      factory.getModels && work.models(work.companionId), factory.getRelayModelMatches?.(), factory.getModelPresets?.(),
    ]);
    const groups: DesktopModels['groups'] = [];
    const book = readBook(config);
    const connections = book.connections;
    const remaining = new Map<string, Map<string, DesktopModel>>();
    for (const model of catalog?.models ?? []) {
      if (!remaining.has(model.provider)) remaining.set(model.provider, new Map());
      remaining.get(model.provider)!.set(model.id, { ...model, match: 'configured', available: true });
    }
    const addGroup = (provider: string, name: string, models: DesktopModel[]) => {
      groups.push({ provider, name, total: models.length, available: models.filter(m => m.available).length, models });
    };
    for (const connection of connections) {
      const provider = connection.id, available = remaining.get(provider);
      remaining.delete(provider);
      if (connection.deleted) continue;
      const metadata = new Map(matches?.filter(m => m.provider === provider).map(m => [m.id, m]));
      const ids = new Set(connection.enabled ?? [...connection.discovered, ...connection.manual.map(m => m.id), ...metadata.keys(), ...available?.keys() ?? []]);
      const models = [...ids].map(id => {
        const model = available?.get(id), match = metadata.get(id);
        return { provider, id, name: id, available: false, match: 'unmatched' as const, ...model, ...match };
      });
      addGroup(provider, connection.name, models);
    }
    for (const [provider, models] of remaining) {
      const enabled = book.presets?.[provider]?.enabled;
      addGroup(provider, presets?.find(p => p.id === provider)?.name ?? provider, [...models.values()].filter(m => !enabled || enabled.includes(m.id)));
    }
    const selected = catalog?.selected ?? groups.flatMap(g => g.models).find(m => m.available);
    return { selected: selected && { provider: selected.provider, id: selected.id }, groups };
  }

  async function desktopProviders() {
    await modelSave;
    const book = readBook(config);
    const [presets, available, matches] = await Promise.all([
      factory.getModelPresets?.() ?? [], factory.getModels?.(), factory.getRelayModelMatches?.() ?? [],
    ]);
    const native = presets.map(p => {
      const saved = Object.hasOwn(book.presets ?? {}, p.id) ? book.presets?.[p.id] : undefined;
      const models = available?.models.filter(m => m.provider === p.id).map(m => m.id) ?? [];
      const hasKey = Boolean(connectionKey(config, book, p.id));
      const authenticated = p.authenticated || models.length > 0;
      return { ...p, configured: !!saved || hasKey || authenticated, hasKey, authenticated,
        enabled: saved?.enabled ?? models, manual: saved?.manual ?? [], tested: saved?.tested };
    });
    const relays = visibleConnections(config).map(c => ({
      ...c,
      enabled: c.enabled ?? [...new Set([...c.discovered, ...c.manual.map(m => m.id), ...(available?.models.filter(m => m.provider === c.id).map(m => m.id) ?? [])])],
      matches: matches.filter(m => m.provider === c.id),
    }));
    return { native, relays };
  }

  // The running companion keeps the persona it started with; an edit applies from the next backend start.
  function persona() {
    const custom = resolve(config.dataDir, 'persona.md');
    const path = existsSync(custom) ? custom : config.defaultPersonaPath;
    return { text: readFileSync(path, 'utf8'), custom: existsSync(custom), active: config.personaPath === path };
  }

  function messageContext(value: unknown): MessageContext | undefined {
    if (value === undefined) return undefined;
    const input = value as Record<string, unknown>;
    if (!input || typeof input !== 'object' || typeof input.taskId !== 'string') throw new Error('context.taskId 必须为文本');
    if (input.step !== undefined && (!Number.isInteger(input.step) || (input.step as number) < 0)) throw new Error('context.step 必须为非负整数');
    if (input.file !== undefined && (typeof input.file !== 'string' || !input.file.trim())) throw new Error('context.file 必须为文件路径');
    if (input.notes !== undefined && (!Array.isArray(input.notes) || input.notes.some(note => typeof note !== 'string'))) throw new Error('context.notes 必须为文本列表');
    return { taskId: input.taskId, file: input.file as string | undefined, step: input.step as number | undefined, notes: input.notes as string[] | undefined };
  }

  async function withContext(context: MessageContext, said: string) {
    const { task } = work.taskResult(context.taskId);
    const step = context.step === undefined ? undefined : (await work.taskSteps(task.id)).steps[context.step];
    if (context.step !== undefined && !step) throw new Error('引用的步骤不存在');
    if (!said.trim() && context.step === undefined && !context.notes?.length) throw new Error('输入不能为空');
    return { prompt: contextMessage(task, context, said, step), message: { ...context, title: task.title, text: said } };
  }

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    for (const response of streams) response.end();
    const stopped = new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
    await accounts.close();
    await work.close();
    await stopped;
    pomodoro.close();
    if (existsSync(connectionPath)) unlinkSync(connectionPath);
    if (existsSync(lockPath)) unlinkSync(lockPath);
  }

  try {
    await new Promise<void>((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('无法取得本机监听端口');
    const connection: ConnectionInfo = { port: address.port, token, pid: process.pid };
    writeFileSync(connectionPath, JSON.stringify(connection), { mode: 0o600 });
    work.startBackground();
    return { connection, work, close };
  } catch (error) { pomodoro.close(); await work.close(); server.close(); if (existsSync(lockPath)) unlinkSync(lockPath); throw error; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  try {
    const app = await startServer(config);
    console.log(`Days with Miku 后台已启动（PID ${process.pid}，仅本机）。`);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void app.close(); });
  } catch (error) {
    console.error(redactError(error, config));
    process.exitCode = 1;
  }
}
