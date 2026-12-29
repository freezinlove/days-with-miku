import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { confirmDataIdentity, loadConfig, readApiKey, redactError, type AppConfig } from './config.js';
import { configureCache, manageCache } from './cache.js';
import { rotateLog } from './log.js';
import { companionTools, contextMessage, loadCharacter, loadCompanionPrompt, parseRoomAction, type MessageContext } from './companion/index.js';
import { configuredModel, PiAccounts, PiFactory, PiResources, type ExecutionFactory } from './harness/index.js';
import { checkRegisteredHome, WorkService } from './work/index.js';
import { deleteConnection, desktopProviders, discoverDraft, providerAuthChanged, requireActiveModel, saveConnection, visibleConnections, savePresetKey } from './model-connections.js';
import { ConnectionChecks } from './connection-checks.js';
import { connectionError } from './connection-errors.js';
import { Pomodoro } from './pomodoro.js';
import { Activity } from './activity.js';
import type { AboutYou, ConnectionInfo, ConnectionRemoval, DesktopModelRequest, DiscoverRequest, IntroductionResult, ModelCheck, NetworkCheck, PresetSaveRequest, RelaySaveRequest, SkillsOverview, SkillsSettings, TypingReceipt } from './protocol.js';

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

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
  checkRegisteredHome(config.dataDir);
  const activeKey = readApiKey(config);
  const formatError = (error: unknown) => redactError(error, config, activeKey);
  const checks = new ConnectionChecks(config, factory);
  const accounts = new PiAccounts(factory, formatError, provider => changeModels(() => {
    providerAuthChanged(config, provider, true);
    checks.clear(provider);
    work.connectionsChanged();
  }));
  const lockPath = resolve(config.dataDir, 'server.lock');
  const connectionPath = resolve(config.dataDir, 'server.json');
  acquireLock(lockPath);
  let work: WorkService;
  let pomodoro: Pomodoro;
  let activity: Activity;
  const historySignal = new AbortController();
  let activityHistory: Promise<void> | undefined;
  const resources = new PiResources(config, skillsChanged => work.resourcesChanged(skillsChanged), factory instanceof PiFactory && factory.webAccess);
  // The running companion keeps the texts it started with; an edit applies from the next backend start.
  const characterTexts = {
    '/background': { custom: resolve(config.dataDir, 'background.md'), fallback: config.defaultBackgroundPath, running: '' },
    '/persona': { custom: resolve(config.dataDir, 'persona.md'), fallback: config.defaultPersonaPath, running: '' },
  };
  try {
    characterTexts['/background'].running = readFileSync(config.backgroundPath, 'utf8');
    characterTexts['/persona'].running = readFileSync(config.personaPath, 'utf8');
    work = new WorkService({
      dataDir: config.dataDir,
      personalMemory:true, persona:loadCharacter(config),
      companionPrompt: loadCompanionPrompt(config), factory, maxWorkers: config.maxWorkers,
      defaultModel: () => configuredModel(config),
      skillInterval: config.skills?.creation_nudge_interval,
      skillWriteApproval: config.skills?.write_approval,
      automaticSkillReviews: config.auxiliary?.background_review.enabled, skillKeyEnv: config.model.apiKeyEnv,
      resourceDiagnostics: (loaded, failed) => resources.extensionDiagnostics(loaded, failed),
      formatError, now,
    });
    work.setCompanionTools(companionTools(work));
    pomodoro = new Pomodoro(config.dataDir, now, undefined, ({ state, node }) => work.focusChanged(state, node));
    activity = new Activity(config.dataDir, pomodoro, work, now);
    factory.setUsageRecorder?.(record => {
      try { activity.record(record); }
      catch { console.error('无法保存模型用量统计'); }
    });
    work.focusChanged(pomodoro.snapshot());
  } catch (error) { unlinkSync(lockPath); throw error; }
  const token = randomBytes(32).toString('hex');
  const streams = new Set<ServerResponse>();
  let composerId: string | undefined;
  let closed = false;
  let modelSave = Promise.resolve();
  const pendingChecks = new Map<string, { id?: string; path: string; result: Promise<ModelCheck | NetworkCheck> }>();
  function changeModels<T>(operation: () => T | Promise<T>) {
    const result = modelSave.then(operation);
    modelSave = result.then(() => {}, () => {});
    return result;
  }
  const currentProviders = () => desktopProviders(config, factory, work.desktopSelections());
  async function removal(provider: string): Promise<ConnectionRemoval> {
    const providers = await currentProviders();
    const relay = providers.relays.find(p => p.id === provider);
    const preset = providers.native.find(p => p.id === provider && p.configured);
    const name = relay?.name ?? preset?.name;
    if (!name) throw Error('连接不存在');
    const external = preset?.external ?? (relay && config.model.provider === provider
      ? config.model.apiKeyEnv ? 'environment' : config.model.apiKeyFile ? 'file' : undefined : undefined);
    return { name, relay: !!relay, external, sharedAuth: preset?.sharedAuth, ...work.connectionUsage(provider) };
  }
  let admitted = 0, readers = 0;
  const server = createServer((request, response) => {
    admitted++;
    if (request.method === 'GET') readers++;
    void handle(request, response).catch(error => {
      if (!response.headersSent) json(response, 400, { error: formatError(error) });
      else response.destroy();
    }).finally(() => {
      admitted--;
      if (request.method === 'GET') readers--;
    });
  });

  async function handle(request: IncomingMessage, response: ServerResponse) {
    if (request.headers.authorization !== `Bearer ${token}`) return json(response, 401, { error: '需要本机连接凭据' });
    if (request.headers.origin) return json(response, 403, { error: '此阶段仅接受本机 CLI；Web 接入需显式配置来源' });
    if (closed) return json(response, 503, { error: '后台正在关闭' });
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] === 'sessions' && parts[1]) {
      const session = work.getSession(parts[1]);
      if (session.skillReview) throw new Error('请通过 Skill 列表查看复盘');
      if (session.ownTime) throw new Error('自主活动不在普通会话列表中');
    }
    if (request.method === 'GET') {
      if (url.pathname === '/skills/sources') return json(response, 200, work.skills.sources());
      if (url.pathname === '/skills') return json(response, 200, { candidates: work.skills.list(), reviews: work.skills.status(),
        writeApproval: work.skills.writeApproval, skills: work.skills.library.list() } satisfies SkillsOverview);
      if (parts[0] === 'skills' && parts[1] === 'library' && parts[2] && parts[3] === 'document')
        return json(response, 200, work.skills.library.document(parts[2], url.searchParams.get('file')));
      if (parts[0] === 'skills' && parts[1] && parts[2] === 'diff') return json(response, 200, work.skills.diff(parts[1]));
      if (url.pathname === '/health') return json(response, 200, { status: 'ready', companionId: work.companionId,
        version, protocol: 1, pid: process.pid, desktopExit: true });
      if (url.pathname === '/cache/idle') return json(response,200,{idle:work.canCloseForMaintenance() && !resources.busy});
      if (url.pathname === '/pomodoro') return json(response, 200, pomodoro.snapshot());
      if (url.pathname === '/activity') {
        await activityHistory;
        return json(response, 200, activity.year(Number(url.searchParams.get('year'))));
      }
      if (url.pathname === '/own-time') return json(response, 200, work.ownTimeSettings());
      if (url.pathname === '/arcade') return json(response, 200, work.arcadeBoard(url.searchParams.get('roundId') ?? undefined));
      if (url.pathname === '/snapshot') return json(response, 200, work.snapshot());
      if (url.pathname === '/conversation') return json(response, 200, work.conversationPage(url.searchParams.get('before') ?? undefined));
      if (url.pathname === '/resources') return json(response, 200, await resources.list());
      if (url.pathname === '/resources/import-sources') return json(response, 200, await resources.importSources());
      if (parts[0] === 'resources' && parts.length === 2) return json(response, 200, await resources.detail(parts[1]!));
      if (url.pathname === '/schedules') return json(response, 200, work.listSchedules());
      if (url.pathname === '/auth/providers') return json(response, 200, await accounts.providers());
      if (url.pathname === '/auth') return json(response, 200, accounts.snapshot());
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'details') return json(response, 200, await work.details(parts[1]));
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'entries') return json(response, 200, await work.entries(parts[1]));
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'models') return json(response, 200, await work.models(parts[1]));
      if (parts[0] === 'runs' && parts[1]) return json(response, 200, work.getRun(parts[1]));
      if (parts[0] === 'tasks' && parts[1] && parts[2] === 'steps') return json(response, 200, await work.taskSteps(parts[1], url.searchParams.get('runId') ?? undefined));
      if (parts[0] === 'tasks' && parts[1]) return json(response, 200, work.taskResult(parts[1]));
      if (url.pathname === '/persona' || url.pathname === '/background') return json(response, 200, characterText(url.pathname));
      if (url.pathname === '/diary') {
        const author = url.searchParams.get('diary');
        if (author !== 'miku' && author !== 'user') throw new Error('日记作者无效。');
        return json(response,200,activity.diary(work.diaryPage(url.searchParams.get('date') ?? '',author)));
      }
      if (url.pathname === '/self') return json(response, 200, work.selfNote());
      if (url.pathname === '/about-you') return json(response, 200, work.aboutYou() satisfies AboutYou);
      if (url.pathname === '/connections') return json(response, 200, visibleConnections(config));
      if (url.pathname === '/desktop-providers' || url.pathname === '/desktop-models') {
        const providers = await currentProviders();
        if (url.pathname === '/desktop-models') return json(response, 200, await work.desktopModels(providers));
        for (const p of [...providers.native, ...providers.relays]) Object.assign(p, checks.get(p.id));
        return json(response, 200, providers);
      }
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
        const owner = url.searchParams.get('client') === 'desktop' ? randomBytes(12).toString('hex') : undefined;
        if (owner) {
          if (composerId) work.reportPresence('away', false, true);
          composerId = owner;
          work.reportRoomAction(undefined);
        }
        write({ type: 'snapshot', ...work.snapshot(owner !== undefined), composerId: owner });
        const unsubscribe = work.subscribe(write);
        const heartbeat = setInterval(() => { if (!response.write(': alive\n\n')) response.destroy(); }, 20000);
        heartbeat.unref();
        response.on('close', () => {
          unsubscribe();
          clearInterval(heartbeat);
          streams.delete(response);
          if (owner && owner === composerId) {
            composerId = undefined;
            work.reportRoomAction(undefined);
            if (!closed) {
              // A terminal can keep the backend alive after a desktop crash.
              work.reportPresence('away', false, true);
              work.typing({ draft: false });
            }
          }
        });
        return;
      }
    }
    if (request.method === 'POST') {
      const input = await body(request);
      if (closed) return json(response, 503, { error: '后台正在关闭' });
      if (url.pathname === '/maintenance') {
        if (input.pid !== process.pid) return json(response, 409, { error: '后台已变化，请重新检查。' });
        // A reconnect refreshes the desktop models and history asynchronously.
        // Let in-flight reads finish briefly, then recheck every shutdown guard.
        if (input.action !== 'desktop-exit' && readers && work.canCloseForMaintenance()) {
          for (let i = 0; i < 30 && !closed && readers && admitted === readers + 1; i++) await wait(50);
          if (closed || response.destroyed) return json(response, 503, { error: '后台正在关闭' });
        }
        const busy = accounts.snapshot().status === 'running' || !work.canCloseForMaintenance();
        if (input.action === 'desktop-exit') {
          if (resources.busy) return json(response, 409, { error: '正在写入资源，请完成后再退出。' });
          if (busy && input.confirmed !== true) return json(response, 200, { accepted: false, busy: true });
          pomodoro.command({ action: 'detach', owner: input.owner, at: input.at });
          work.reportPresence('away', false, true);
        } else {
          if (pomodoro.snapshot().phase) return json(response, 409, { error: '请先结束当前番茄钟。' });
          if (admitted !== 1 || resources.busy || busy)
            return json(response, 409, { error: '还有任务、排队消息或后台操作，已暂缓。请等完成后重试。' });
        }
        json(response, 202, { accepted: true });
        await close();
        return;
      }
      if (url.pathname === '/diary' || url.pathname === '/diary/comment') {
        const { date, diary, text, expected } = input;
        if (typeof date !== 'string' || typeof text !== 'string') throw new Error('需要日期和正文。');
        if (url.pathname === '/diary/comment') {
          if (diary !== 'miku' && diary !== 'user') throw new Error('日记作者无效。');
          return json(response,200,activity.diary(work.commentDiary({date,diary,text})));
        }
        if (typeof expected !== 'string' || diary !== undefined) throw new Error('只能编辑自己的日记，需提供读取时的原文。');
        const saved = work.saveDiary(date,text,expected);
        if (!saved) return json(response,409,{error:'日记已有改动，请核对最新正文。'});
        return json(response,200,activity.diary(saved));
      }
      if (url.pathname === '/about-you') {
        const { text, expected, forget, undo } = input;
        if (typeof text !== 'string' && typeof forget !== 'number') throw new Error('text 必须为文本');
        if (typeof expected !== 'string') throw new Error('expected 必须为读取时的原文');
        if (forget !== undefined && (text !== undefined || undo !== undefined)) throw new Error('删除记忆时请只指定行号。');
        const saved = typeof text === 'string' ? work.saveAboutYou(text, expected, undo === true)
          : work.forgetAboutYou(Number(forget), expected);
        if (!saved) return json(response, 409, { error: '手记已更新，请核对最新内容。' });
        return json(response, 200, saved satisfies AboutYou);
      }
      if (url.pathname === '/presence') {
        if (!composerId || input.composerId !== composerId) throw new Error('输入窗口连接已失效');
        work.reportPresence(input.state, input.restored === true, true);
        return json(response, 200, { ok: true });
      }
      if (url.pathname === '/room-action') {
        if (!composerId || input.composerId !== composerId) throw new Error('输入窗口连接已失效');
        work.reportRoomAction(parseRoomAction(input.action));
        return json(response, 200, { ok: true });
      }
      if (url.pathname === '/typing') {
        if (typeof input.draft !== 'boolean') throw new Error('draft 必须为布尔值');
        if (!composerId || input.composerId !== composerId) throw new Error('输入窗口连接已失效');
        const time = (value: unknown) => {
          if (value === undefined) return;
          if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('输入时间无效');
          return value;
        };
        work.typing({ draft: input.draft, clearedAt: time(input.clearedAt), pickerAt: time(input.pickerAt) });
        return json(response, 200, { ok: true } satisfies TypingReceipt);
      }
      if (url.pathname === '/pomodoro') {
        const result = pomodoro.command(input);
        const opening = result.cause === 'start' ? work.openFocusStart() : undefined;
        return json(response, 200, opening ? { ...result, opening } : result);
      }
      if (url.pathname === '/introduction') return json(response, 200, work.introduce(input.heard === true) satisfies IntroductionResult);
      if (url.pathname === '/listening') { work.reportListening(input); return json(response, 200, { ok: true }); }
      if (url.pathname === '/own-time') return json(response, 200, work.setOwnTimeLevel(input.level));
      if (url.pathname === '/arcade' && input.herPlay === true) return json(response, 200, await work.playArcade(input));
      if (url.pathname === '/arcade') return json(response, 200, work.playArcade(input));
      if (url.pathname === '/connections/discover') {
        const discovery = new AbortController();
        response.once('close', () => discovery.abort());
        return json(response, 200, await discoverDraft(config, input as unknown as DiscoverRequest, factory, discovery.signal));
      }
      if (url.pathname === '/connections/removal') return json(response, 200, await removal(text(input, 'provider')));
      if (url.pathname === '/connections/delete') {
        const provider = text(input, 'provider');
        const plan = await changeModels(async () => {
          const plan = await removal(provider);
          if (accounts.snapshot().status === 'running' && accounts.snapshot().provider === provider) throw Error('请先完成或取消正在进行的登录');
          if (!plan.relay && plan.active) throw Error('此服务商仍有运行中或排队中的工作，请等待结束或先停止相关工作。');
          if (plan.sharedAuth && input.sharedAuth !== plan.sharedAuth) throw Error('Pi 的共享认证已变化，请重新确认删除。');
          await deleteConnection(config, provider, plan.relay ? undefined : {
            logout: plan.sharedAuth ? () => accounts.logout(provider) : undefined,
          });
          checks.clear(provider);
          return plan;
        });
        work.connectionsChanged();
        const external = plan.external ?? (!plan.relay
          ? (await currentProviders().catch(() => undefined))?.native.find(p => p.id === provider)?.external
          : undefined);
        return json(response, 200, { ok: true, external });
      }
      // Older backends must reject a checked save, never treat it as an unconditional key rotation.
      const checked = url.pathname === '/connections/test-and-save';
      if (checked || url.pathname === '/connections' || url.pathname === '/connections/preset') {
        if (checked) text(input, 'testModel');
        const preset = checked ? 'provider' in input : url.pathname === '/connections/preset';
        const saved = await changeModels(async () => {
          if (!preset) {
            const saved = await saveConnection(config, input as unknown as RelaySaveRequest, factory);
            checks.clear(saved.id);
            return saved;
          }
          const provider = text(input, 'provider');
          if (accounts.snapshot().status === 'running' && accounts.snapshot().provider === provider) throw Error('请先完成或取消正在进行的登录');
          await savePresetKey(config, factory, input as unknown as PresetSaveRequest, work.desktopSelections());
          checks.clear(provider);
          return { ok: true };
        });
        work.connectionsChanged();
        return json(response, 200, saved);
      }
      if (url.pathname === '/desktop-model') {
        return json(response, 200, await changeModels(async () => work.selectDesktopModel(input as unknown as DesktopModelRequest, await currentProviders())));
      }
      if (url.pathname === '/desktop-model/test' || url.pathname === '/connections/check') {
        const path = url.pathname, network = path === '/connections/check';
        const provider = text(input, 'provider'), id = network && input.id === undefined ? undefined : text(input, 'id');
        const reply = async (pending: Promise<ModelCheck | NetworkCheck>) => {
          const result = await pending;
          if ('ok' in result && input.detailed !== true) {
            if (!result.ok) throw connectionError(result);
            return json(response, 200, { ok: true });
          }
          return json(response, 200, result);
        };
        const pending = pendingChecks.get(provider);
        if (pending) {
          if (pending.id !== id || pending.path !== path) throw Error('该服务商正在检测，请稍候。');
          return reply(pending.result);
        }
        const result = changeModels(async () => {
          const providers = await currentProviders();
          const relay = providers.relays.find(p => p.id === provider);
          const preset = providers.native.find(p => p.id === provider && p.configured);
          const models = relay?.models ?? preset?.models.map(m => m.id) ?? [];
          const model = { provider, id: id ?? relay?.tested ?? preset?.tested ?? models[0] ?? '' };
          requireActiveModel(config.dataDir, model);
          if (!models.includes(model.id)) throw Error('模型不存在，请检查模型 ID 或重新选择模型');
          if (accounts.snapshot().status === 'running' && accounts.snapshot().provider === provider) throw Error('请先完成或取消正在进行的登录');
          return network ? checks.network(model, relay) : checks.model(model);
        }).finally(() => {
          pendingChecks.delete(provider);
        });
        pendingChecks.set(provider, { id, path, result });
        return reply(result);
      }
      if (url.pathname === '/skills/review') return json(response, 202, work.skills.request(text(input, 'sessionId'), true, input.focus === undefined ? '' : text(input, 'focus')));
      if (url.pathname === '/skills/settings') {
        if (typeof input.writeApproval !== 'boolean') throw new Error('writeApproval 必须为布尔值');
        work.skills.setWriteApproval(input.writeApproval);
        return json(response, 200, { writeApproval: work.skills.writeApproval } satisfies SkillsSettings);
      }
      if (parts[0] === 'skills' && parts[1] === 'library' && parts.length === 4) {
        if (parts[3] === 'archive') {
          work.skills.archive(parts[2]!);
          return json(response, 200, { archived: true });
        }
        if (parts[3] === 'restore') return json(response, 200, work.skills.restore(parts[2]!));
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
        const method = input.method;
        return json(response, 202, await changeModels(() => accounts.start(text(input, 'provider'), method)));
      }
      if (url.pathname === '/auth/cancel') return json(response, 200, accounts.cancel(text(input, 'flowId')));
      if (url.pathname === '/auth/logout') {
        const provider = text(input, 'provider');
        await changeModels(async () => {
          await accounts.logout(provider);
          providerAuthChanged(config, provider, false);
          checks.clear(provider);
        });
        work.connectionsChanged();
        return json(response, 200, { ok: true });
      }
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
          const { status, message, id, choose } = await resources.add(text(input, 'source'), input.action === 'add', undefined,
            input.skills === undefined ? undefined : { commit: input.commit, skills: input.skills });
          return json(response, status, input.action === 'install' ? { ...await resources.list(), message } : { message, ...(id ? { id } : {}), ...(choose ? { choose } : {}) });
        }
        if (input.action === 'check') return json(response, 200, await resources.check(text(input, 'id')));
        if (input.action === 'remove' || input.action === 'enable' || input.action === 'disable') {
          const legacy = input.action === 'remove' && input.id === undefined;
          const message = await resources.change(input.action, text(input, legacy ? 'source' : 'id'), () => work.hasRunningWork(), legacy);
          return json(response, 200, legacy ? { ...await resources.list(), message } : { message });
        }
        throw new Error('未知资源操作。');
      }
      if (url.pathname === '/tasks') return json(response, 202, work.delegate(text(input, 'title'), text(input, 'goal'), text(input, 'cwd'),
        { attachments: input.attachments as string[] | undefined }));
      if (url.pathname === '/messages') {
        const id = text(input, 'sessionId', work.companionId);
        if (input.mode !== undefined && input.mode !== 'steer' && input.mode !== 'followUp') throw new Error('mode 必须为 steer 或 followUp');
        if (input.queuedRunId !== undefined && input.text !== undefined) throw new Error('引导已有消息时不要重复提交文本');
        const context = messageContext(input.context, input.attachments);
        if (input.folders !== undefined && (input.queuedRunId !== undefined || !Array.isArray(input.folders)))
          throw Error('文件夹引用只能随新消息发送');
        if (context && (id !== work.companionId || input.queuedRunId !== undefined)) throw new Error('任务上下文只能随发给 Miku 的新消息提交');
        const contextual = context && await withContext(context, typeof input.text === 'string' ? input.text : '');
        const message = input.queuedRunId !== undefined ? { queuedRunId: text(input, 'queuedRunId') }
          : contextual?.prompt ?? text(input, 'text');
        if (input.attachments !== undefined && (!Array.isArray(input.attachments) || input.attachments.some((item: unknown) => typeof item !== 'string'))) throw new Error('attachments 必须为文件路径列表');
        const roomAction = id === work.companionId && typeof message === 'string' ? parseRoomAction(input.roomAction) : undefined;
        return json(response, 202, await work.send(id, message, input.mode, 'user', input.attachments,
          contextual && { ...contextual.message, attachments: input.attachments }, roomAction, input.folders));
      }
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'queue' && parts[3] && parts[4] === 'cancel') {
        work.cancelQueued(parts[1], parts[3]);
        return json(response, 200, { cancelled: true });
      }
      if (url.pathname === '/messages/interrupt') {
        return json(response, 202, work.requestStop(work.companionId, text(input, 'runId')));
      }
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'stop') {
        return json(response, 202, work.requestStop(parts[1]));
      }
      if (parts[0] === 'sessions' && parts[1] && parts[2] === 'resume') return json(response, 202, await work.resume(parts[1]));
      if (url.pathname === '/persona' || url.pathname === '/background') {
        if (url.pathname === '/persona' && config.externalPersona)
          throw new Error('当前档案由 personaPath 指定，请直接修改外部文件。');
        const { custom } = characterTexts[url.pathname];
        if (input.reset === true) { if (existsSync(custom)) unlinkSync(custom); }
        // Another character may need no background at all, so that text can be empty.
        else writeFileSync(custom, url.pathname === '/background' && input.text === '' ? '' : text(input, 'text'), 'utf8');
        return json(response, 200, characterText(url.pathname));
      }
      if (url.pathname === '/shutdown') {
        json(response, 202, { accepted: true });
        setImmediate(() => { void close(); });
        return;
      }
    }
    json(response, 404, { error: '接口不存在' });
  }

  function characterText(route: keyof typeof characterTexts) {
    const { custom, fallback, running } = characterTexts[route];
    const externalPath = route === '/persona' && config.externalPersona ? config.personaPath : undefined;
    const managed = !externalPath && existsSync(custom);
    const text = readFileSync(externalPath ?? (managed ? custom : fallback), 'utf8');
    return { text, custom: managed, active: text === running, externalPath };
  }

  function messageContext(value: unknown, attachments: unknown): MessageContext | undefined {
    if (value === undefined) return undefined;
    const input = value as Record<string, unknown>;
    if (!input || typeof input !== 'object' || typeof input.taskId !== 'string') throw new Error('context.taskId 必须为文本');
    if (input.step !== undefined && (!Number.isInteger(input.step) || (input.step as number) < 0)) throw new Error('context.step 必须为非负整数');
    if (input.file !== undefined && (typeof input.file !== 'string' || !input.file.trim())) throw new Error('context.file 必须为文件路径');
    if (input.notes !== undefined && (!Array.isArray(input.notes) || input.notes.some(note => typeof note !== 'string'))) throw new Error('context.notes 必须为文本列表');
    const groups = input.annotationGroups;
    if (groups !== undefined && (!Array.isArray(groups) || !groups.length || !Array.isArray(attachments) ||
        groups.length > attachments.length || groups.some(g => !g || typeof g.file !== 'string' || !g.file.trim() ||
          !Number.isSafeInteger(g.count) || g.count < 1) || !Array.isArray(input.notes) ||
        groups.reduce((n, group) => n + group.count, 0) !== input.notes.length))
      throw new Error('批注与附件不匹配。');
    return { taskId: input.taskId, file: input.file as string | undefined, step: input.step as number | undefined,
      notes: input.notes as string[] | undefined, annotationGroups: groups as MessageContext['annotationGroups'] };
  }

  async function withContext(context: MessageContext, said: string) {
    const { task } = work.companionTask(context.taskId);
    const step = context.step === undefined ? undefined : (await work.taskSteps(task.id)).steps[context.step];
    if (context.step !== undefined && !step) throw new Error('引用的步骤不存在');
    if (!said.trim() && context.step === undefined && !context.notes?.length) throw new Error('输入不能为空');
    return { prompt: contextMessage(task, context, said, step), message: { ...context, title: task.title, text: said } };
  }

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    historySignal.abort();
    for (const response of streams) response.end();
    const stopped = new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
    await Promise.all([accounts.close(), work.close()]);
    await stopped;
    await activityHistory;
    activity.close();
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
    const before = activity.historyBefore();
    if (before !== undefined && factory.backfillUsage) {
      activityHistory = factory.backfillUsage(before, batch => activity.recordBatch(batch), historySignal.signal)
        .then(() => { if (!historySignal.signal.aborted) activity.finishHistory(); })
        .catch(() => { if (!historySignal.signal.aborted) console.error('部分历史模型用量暂时无法读取'); });
    }
    confirmDataIdentity(config.dataDir,work.companionId);
    work.startBackground();
    return { connection, work, close };
  } catch (error) { await work.close(); activity.close(); pomodoro.close(); server.close(); if (existsSync(lockPath)) unlinkSync(lockPath); throw error; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = loadConfig();
  const cache = configureCache(config.dataDir);
  try {
    const app = await startServer(config, new PiFactory(config, { webAccess: true }));
    if (cache) {
      const cleanWhenIdle = () => {
        if (!app.work.canCloseForMaintenance()) {
          setTimeout(cleanWhenIdle,60_000).unref();
          return;
        }
        void manageCache(cache,'auto').catch(()=>{});
      };
      setTimeout(cleanWhenIdle,15_000).unref();
    }
    setInterval(() => { try { rotateLog(config.dataDir); } catch { /* retry later */ } },60_000).unref();
    console.log(`Days with Miku 后台已启动（PID ${process.pid}，仅本机）。`);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void app.close(); });
  } catch (error) {
    console.error(redactError(error, config));
    process.exitCode = 1;
  }
}
