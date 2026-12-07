import { CombinedAutocompleteProvider, ProcessTerminal, matchesKey, type Terminal } from '@earendil-works/pi-tui';
import { resolve } from 'node:path';
import { events, installSource, request } from '../client.js';
import type { MessageReceipt, ResourceInfo, RevisionDiff, SessionModels, SessionRecord, Snapshot, WorkspaceState } from '../protocol.js';
import { runLabel, TerminalState } from './state.js';
import { TerminalView } from './view.js';
import { showSkills } from './skills.js';
import { showSchedules } from './schedules.js';
import { history, login, respond, thinking } from './session-controls.js';

const commands = [
  { name: 'tasks', description: '查看 Worker 的状态与结果' },
  { name: 'rename', description: '修改当前普通 session 的名称' },
  { name: 'main', description: '回到主 Agent' }, { name: 'use', description: '进入指定 session' },
  { name: 'stop', description: '停止当前或指定 session' }, { name: 'steer', description: '立即引导或空闲时开始' }, { name: 'queue', description: '查看待发送消息；带文本时排到下一轮' },
  { name: 'resume', description: '核对记录后继续' }, { name: 'result', description: '查看 Worker 结果' },
  { name: 'help', description: '使用说明' }, { name: 'quit', description: '离开前台，后台继续' },
  { name: 'deliveries', description: '查看历史副本资料' }, { name: 'checkpoint', description: '手动保存历史副本' },
  { name: 'skills', description: '查看、启用或撤回 Skill 改进' }, { name: 'refine', description: '复盘此项工作，可填写关注点' },
  { name: 'resources', description: '查看共享 Skill、Pi 包与 MCP' },
  { name: 'mcp', description: 'Pi 原生命令，查看 MCP 连接与登录' },
  { name: 'model', description: '搜索并切换当前会话的模型' },
  { name: 'login', description: '全局服务商登录，所有会话共享' }, { name: 'logout', description: '全局登出服务商' },
  { name: 'thinking', description: '当前会话的推理级别' }, { name: 'respond', description: '答复等待中的扩展对话' },
  { name: 'attach', description: '添加下一条消息的文件或图片附件' }, { name: 'attachments', description: '查看或移除待发送附件' },
  { name: 'history', description: '查看 Pi 对话历史' }, { name: 'fork', description: '从历史节点新开工作 session' },
  { name: 'compact', description: '手动压缩工作 session 的上下文' },
  { name: 'schedules', description: '定时创建 Worker 的安排列表' },
  { name: 'reload', description: '重新加载当前会话的 Pi 资源和工具连接' },
  { name: 'install', description: '安装 Pi package 或本地资源路径' }, { name: 'uninstall', description: '移除共享 Pi package' },
];
function receiptText(receipt: MessageReceipt): string {
  return { started: '输入已接收，沿用当前会话开始执行。', steering: '追加要求已接收，将在回合边界生效。', queued: '消息已保存，轮到此会话且有执行空位时处理。' }[receipt.delivery];
}

const help = `主对话里可以随时接着说。工作会话忙时默认排队，可用 /steer 插话。

- Enter 发送；Ctrl+J 换行（支持的终端也可用 Shift+Enter）；支持多行粘贴。
- F2 或 /tasks 查看任务、结果，或停止正在执行的工作。
- F4 或 /main：返回主 Agent；每个会话保留自己的未发送草稿。
- F5：任务结果；/deliveries：旧版本留下的副本资料。新工作直接修改项目文件。
- /checkpoint：仅用于手动保存已有历史副本；普通任务不生成文件快照。
- /stop [sessionId]：仅停止当前或指定会话；/resume [sessionId]：核对现状后继续。
- F6 或 /queue：查看待发送消息，可将一条立即引导或取消。
- /queue 要求：留到下一轮。/steer 要求：按 Pi 回合边界引导当前执行，空闲时立即开始。
- /result taskId：查看返回结果。停止会取消尚未执行的排队消息。
- /refine [关注点] 复盘工作；/skills 查看进度、差异、启用与撤回。
- /resources 查看共享 Skill、Pi 包与 MCP；/install 来源、/uninstall 来源管理资源。/mcp 查看当前会话的 MCP 连接与登录。
- /model [搜索词]：选择当前会话的模型；沿用 Pi 模型目录与已有凭据，从下一轮执行生效。
- /schedules：创建、修改、暂停或删除定时安排，查看最近一次结果；也可直接让主 Agent 安排。
- /reload：重新加载当前会话的 Pi 资源和工具连接，保留工作记录；执行中输入时默认排队。
- /login、/logout：全局登录／登出，所有会话共享 Pi 凭据；/thinking 调整当前会话推理级别。
- /attach 路径：添加文件或图片，随下一条普通消息或 /steer 发送；/attachments 查看和移除。
- /history 查看历史；工作 session / Worker 可用 /fork 从节点建立对话分支，/compact [要求] 手动压缩。
- 主 Agent 保持连续的个人对话，自动压缩沿用 Pi，不开放手动分支和压缩。
- /respond 答复扩展的选择、确认、输入与编辑；/skill:名称、提示模板和扩展命令交给 Pi。
- Pi 专属快捷键和自定义终端组件不复刻；使用自定义组件的扩展会明确报错。
- 停止长时间未响应时，可再次 /stop 强制终止该会话进程；之后核对记录再继续。
- PgUp / PgDn 滚动对话；Ctrl+End 回到末尾；选择列表用 ↑↓、Enter、Esc。
- /quit：只关闭前台。Ctrl+C 有草稿时先清空，空输入时离开；弹窗内先关闭弹窗。

界面展示已登记的输入、追加要求与最终返回；执行中的文本为实时预览。完整工具记录仍保存在 Pi 会话文件，可用 CLI history 命令读取。

“已返回”不等于已经验证成功。工作会话直接修改指定项目目录；多个会话可以共享文件，各自保留工作记录。F5 查看任务结果。/deliveries 仅访问旧版本留下的副本资料，历史文件撤回不撤销部署、网络操作或会话历史。`;

interface TerminalOptions {
  dataDir: string;
  sessionId?: string;
  terminal?: Terminal;
  formatError?: (error: unknown) => string;
}

export async function openTerminal(options: TerminalOptions) {
  const initial = await request<Snapshot>(options.dataDir, '/snapshot');
  if (!Array.isArray(initial.previews)) throw new Error('后台版本较旧；请在工作结束后重新构建并重启后台，再打开 TUI。');
  const state = new TerminalState(initial, options.sessionId);
  const view = new TerminalView(options.terminal ?? new ProcessTerminal());
  const abort = new AbortController();
  let disposed = false, sending = false;
  let conversationSends = Promise.resolve();
  let finish!: () => void;
  const closed = new Promise<void>(resolve => { finish = resolve; });
  const render = () => { if (!disposed) view.update(state); };
  const message = (text: string) => { state.notice = text; render(); };
  const report = (error: unknown) => {
    const text = options.formatError?.(error) ?? (error instanceof Error ? error.message : String(error));
    message(text);
    if (text.includes('\n') || text.length > 120) view.show('操作未完成', text);
  };
  const connected = () => { if (!state.connected) throw new Error('后台尚未连接，输入已保留；连接恢复后再发送。'); };
  const invoke = (action: () => void | Promise<void>) => { void Promise.resolve().then(action).catch(report); };

  async function models(query: string) {
    connected();
    const id = state.selected, title = state.session.title;
    const catalog = await request<SessionModels>(options.dataDir, `/sessions/${encodeURIComponent(id)}/models`);
    if (disposed || state.selected !== id) return;
    if (!catalog.models.length) {
      view.show('暂无可用模型', 'Pi 没有找到具备凭据的模型。请先在 Miku 共享 Pi 目录完成服务商登录，或配置已有本机密钥；自定义接口使用 pi/models.json。配置方法见 README 的“配置模型”。/model 负责选择模型，不会把命令发给模型。');
      return;
    }
    view.models(`${title} · 选择模型`, catalog, model => invoke(async () => {
      connected();
      await request<SessionRecord>(options.dataDir, `/sessions/${encodeURIComponent(id)}/model`, { provider: model.provider, id: model.id });
      message(`「${title}」已选择 ${model.provider}/${model.id}，下一轮执行生效；其他会话不变。`);
    }), query);
  }

  async function resources(action?: 'install' | 'remove', source?: string) {
    connected();
    if (action) message('正在修改共享资源；可继续交流。安装状态不明确时先查看 /resources，不自动重试。');
    if (action) {
      const result = await request<{ message: string }>(options.dataDir, '/resources',
        { action, source: action === 'install' && source ? installSource(source) : source }, 300000);
      if (!disposed) message(result.message + ' · /resources 查看');
      return;
    }
    const info = await request<ResourceInfo>(options.dataDir, '/resources');
    if (disposed) return;
    const status = { ok: '正常', disabled: '已停用', missing: '缺失', failed: '失败', installing: '正在安装' };
    const kind = { skill: 'Skill', package: 'Pi 包', mcp: 'MCP' };
    view.show('工具与扩展', `目录：${info.directory}\n\nMCP 配置：${info.mcpConfig}\n\n${info.items.map(item =>
      `- ${kind[item.kind]}「${item.name}」 · ${status[item.status]} · ${item.source}${item.error || item.summary ? '\n  ' + (item.error ?? item.summary) : ''}`).join('\n') || '暂无共享资源。'}`);
  }

  function select(id: string) {
    if (!state.snapshot.sessions.some(session => session.id === id)) throw new Error('session 不存在');
    state.drafts.set(state.selected, view.editor.getExpandedText());
    state.selected = id;
    view.editor.setText(state.drafts.get(id) ?? '');
    view.editor.setAutocompleteProvider(new CombinedAutocompleteProvider(commands, state.session.cwd));
    state.notice = ''; render();
  }

  async function control(kind: 'stop' | 'resume', id: string) {
    connected();
    await request(options.dataDir, `/sessions/${encodeURIComponent(id)}/${kind}`, {});
    message(kind === 'stop' ? '已请求停止该会话，最终状态以后台记录为准。' : '已请求核对现状后继续。');
  }

  function result(taskId: string) {
    const task = state.snapshot.tasks.find(task => task.id === taskId);
    if (!task) throw new Error('找不到任务');
    const run = state.latest(task.sessionId);
    view.show(task.title, `${runLabel(run)}\n\n${run?.result ?? state.preview(run?.id ?? '')?.text ?? '暂无返回内容'}${run?.error ? `\n\n${run.error}` : ''}${run?.deliveryError ? `\n\n文件版本未保存：${run.deliveryError}` : ''}${run?.revisionId ? '\n\n文件版本已保存，可用 /deliveries 查看历史版本。' : ''}`);
  }

  function taskActions(taskId: string) {
    const task = state.snapshot.tasks.find(task => task.id === taskId)!;
    view.pick(task.title, () => {
      const run = state.latest(task.sessionId);
      return [
        { value: 'result', label: '查看当前返回', description: runLabel(run) },
        ...(run?.status === 'running' || run?.status === 'queued' ? [
          { value: 'stop', label: '停止这项工作', description: '不撤回已有文件修改' },
        ] : []),
      ];
    }, action => invoke(async () => {
      if (action === 'result') result(taskId);
      else if (action === 'stop') await control('stop', task.sessionId);
    }));
  }

  function queuedMessages(sessionId = state.selected) {
    if (!state.queued(sessionId).length) { message('此会话没有待发送消息。'); return; }
    view.pick('待发送消息', () => state.queued(sessionId).map((run, index) => ({ value: run.id,
      label: `${index + 1}. ${run.input.replace(/\s+/g, ' ')}`, description: '等待会话与执行空位，可引导当前执行或取消' })), runId => {
      const run = state.snapshot.runs.find(item => item.id === runId);
      if (!run) return;
      view.pick(run.input, () => [
        { value: 'steer', label: '立即引导', description: '交给当前执行；若尚未开始，仍需等待执行空位' },
        { value: 'cancel', label: '取消这条消息', description: '保留记录，不停止正在执行的工作' },
      ], action => invoke(async () => {
        connected();
        if (action === 'steer') {
          const receipt = await request<MessageReceipt>(options.dataDir, '/messages', { sessionId, queuedRunId: runId, mode: 'steer' });
          message(receiptText(receipt));
        } else {
          await request(options.dataDir, `/sessions/${sessionId}/queue/${runId}/cancel`, {});
          message('已取消这条待发送消息。');
        }
      }));
    });
  }

  function tasks() {
    view.pick('后台 Workers', () => state.tasks.map(task => ({ value: task.id, label: task.title,
      description: runLabel(state.latest(task.sessionId)) })), taskActions);
  }

  async function fileAction(path: string, input: Record<string, unknown>, notice: string) {
    connected(); message('正在处理文件，请等待后台确认。');
    await request(options.dataDir, path, input);
    message(notice);
  }
  function revisions(files: WorkspaceState, id: string) {
    const workspace = files.workspaces.find(item => item.id === id)!;
    view.pick(`${workspace.title} · 文件版本`, () => [
      { value: 'info', label: '查看副本与原项目路径', description: `${workspace.status} · 可在副本目录体验成果` },
      ...files.operations.filter(item => item.workspaceId === id && ['pending', 'needs-attention'].includes(item.status)).map(item => ({ value: `recover:${item.id}`, label: '核对中断的文件操作', description: item.error ?? item.status })),
      ...(files.workspaces.find(item => item.id === id)?.lastOperationId ? [{ value: 'undo', label: '撤回最近一次文件操作', description: '保留后续修改；冲突时停止。撤回一次撤回即重做' }] : []),
      ...files.revisions.filter(item => item.workspaceId === id).reverse().map(item => ({ value: item.id, label: `${item.createdAt.slice(0, 19).replace('T', ' ')} · ${item.changedFiles} 个文件`, description: item.id === files.workspaces.find(value => value.id === id)?.appliedRevisionId ? '当前已应用版本' : '候选版本 · 未验收' })),
    ], value => invoke(async () => {
      if (value === 'info') view.show(workspace.title, `原项目：${workspace.source}\n\n工作副本：${workspace.cwd}\n\n类型：${workspace.kind} · 状态：${workspace.status}\n\n${workspace.error ?? ''}\n\n副本不包含依赖缓存、构建产物与常见密钥文件；Git 项目也排除被忽略的未跟踪文件。文件版本不包含外部服务的操作。`);
      else if (value === 'undo') {
        const operation = files.workspaces.find(item => item.id === id)!.lastOperationId!;
        await fileAction(`/operations/${operation}/undo`, {}, '文件操作已撤回，会话记录保留。');
      } else if (value.startsWith('recover:')) {
        const operation = value.slice(8);
        view.pick('核对中断操作', () => [
          { value: 'finish', label: '完成本次文件操作', description: '仅补齐仍为操作前状态的文件；外部修改冲突时停止' },
          { value: 'rollback', label: '回退本次文件操作', description: '恢复操作前文件；不会重放 Agent 任务' },
        ], action => invoke(() => fileAction(`/operations/${operation}/recover`, { action }, '文件操作已核对完成。')));
      } else revisionActions(files, value);
    }));
  }
  function revisionActions(files: WorkspaceState, id: string) {
    const revision = files.revisions.find(item => item.id === id)!;
    view.pick(`文件版本 · ${revision.changedFiles} 个文件`, () => [
      { value: 'diff', label: '查看文件变化', description: '相对创建副本时的原项目；应用时另行核对当前状态' },
      { value: 'apply', label: '应用到原项目', description: '检查冲突后写入；不表示已经验证或部署' },
    ], action => invoke(async () => {
      if (action === 'apply') await fileAction(`/revisions/${id}/apply`, {}, '文件版本已应用，可在 /deliveries 撤回本次历史操作。');
      else {
        const diff = await request<RevisionDiff>(options.dataDir, `/revisions/${id}/diff`);
        const content = diff.files.map(file => `### ${file.path} · ${file.kind}\n\n${file.binary ? '二进制或大文本文件；请在副本目录检查。' : `原内容：\n\n~~~~\n${file.before ?? ''}\n~~~~\n\n候选内容：\n\n~~~~\n${file.after ?? ''}\n~~~~`}${file.truncated ? '\n\n显示已截断；保存的文件版本完整。' : ''}`).join('\n\n');
        view.show('文件变化（非验收结果）', content || '没有受管文件变化。');
      }
    }));
  }
  async function deliveries() {
    connected();
    const files = await request<WorkspaceState>(options.dataDir, '/deliveries');
    if (disposed) return;
    view.pick('历史副本资料', () => files.workspaces.length ? [...files.workspaces].reverse().map(item => ({ value: item.id, label: item.title,
      description: `${item.status} · ${files.revisions.filter(value => value.workspaceId === item.id).length} 个版本${item.appliedRevisionId ? ' · 有已应用版本' : ''}` }))
      : [{ value: '', label: '暂无历史副本', description: '新任务直接修改项目文件，结果请按 F5 查看' }], id => { if (id) revisions(files, id); });
  }

  async function submit(value: string) {
    if (!value.trim() || disposed) return;
    const id = state.selected;
    view.editor.addToHistory(value);
    if (id === state.snapshot.companionId && !value.trimStart().startsWith('/')) {
      // Capture each Enter and its attachments now, even while an earlier HTTP
      // acknowledgement is in flight. Never retry an ambiguous submission.
      const attachments = state.attachments.get(id);
      state.attachments.delete(id);
      const wasConnected = state.connected;
      state.notice = '';
      conversationSends = conversationSends.then(async () => {
        try {
          if (!wasConnected) throw new Error('后台尚未连接，输入已保留；连接恢复后再发送。');
          connected();
          await request(options.dataDir, '/messages', { sessionId: id, text: value, attachments });
        } catch (error) {
          const draft = state.selected === id ? view.editor.getExpandedText() : state.drafts.get(id);
          const restored = [draft, value].filter(Boolean).join('\n');
          state.drafts.set(id, restored);
          if (state.selected === id) view.editor.setText(restored);
          if (attachments) state.attachments.set(id, [...attachments, ...state.attachments.get(id) ?? []]);
          report(error);
        }
      });
      render(); return;
    }
    if (sending) { state.drafts.set(id, value); view.editor.setText(value); message('上一条请求尚在确认，请稍候。'); return; }
    sending = true;
    try {
      const match = value.match(/^(\/\S+)(?:\s+([\s\S]*))?$/);
      const command = match?.[1], arg = match?.[2]?.trim() ?? '';
      if (command === '/quit') { void close(); return; }
      else if (command === '/help') view.show('使用说明', help);
      else if (command === '/tasks') tasks();
      else if (command === '/deliveries') await deliveries();
      else if (command === '/checkpoint') await fileAction(`/sessions/${id}/checkpoint`, {}, '历史副本已保存，可用 /deliveries 查看。');
      else if (command === '/main') select(state.snapshot.companionId);
      else if (command === '/use') select(arg);
      else if (command === '/rename') {
        connected();
        if (state.session.role !== 'user') throw new Error('请先进入要改名的普通 session');
        const title = arg || await view.prompt('新的会话名称', state.session.title);
        if (title?.trim()) await request(options.dataDir, `/sessions/${id}/title`, { title });
      }
      else if (command === '/stop' || command === '/resume') await control(command.slice(1) as 'stop' | 'resume', arg || id);
      else if (command === '/result') result(arg);
      else if (command === '/queue' && !arg) queuedMessages();
      else if (command === '/skills' || command === '/refine') { connected(); await showSkills(options.dataDir, view, id, message, command === '/refine', arg); }
      else if (command === '/resources') await resources();
      else if (command === '/model') await models(arg);
      else if (command === '/login' || command === '/logout') { connected(); await login(options.dataDir, view, () => disposed, command === '/logout'); }
      else if (command === '/thinking') { connected(); await thinking(options.dataDir, id, view); message('推理设置下一轮生效。'); }
      else if (command === '/respond') { connected(); await respond(options.dataDir, view); }
      else if (command === '/history' || command === '/fork') {
        connected();
        if (command === '/fork' && state.session.role === 'companion') throw new Error('主 Agent 保持连续个人对话；请在工作 session 或 Worker 中建立分支。');
        await history(options.dataDir, id, view, command === '/fork');
      }
      else if (command === '/attach') {
        const path = arg || await view.prompt('附件路径（文件或图片）');
        if (path) { state.attachments.set(id, [...state.attachments.get(id) ?? [], resolve(path.replace(/^"|"$/g, ''))]); message('附件已加入下一条消息。'); }
      }
      else if (command === '/attachments') {
        const paths = state.attachments.get(id) ?? [];
        const remove = await view.choose('待发送附件 · 选择后移除', paths.map((path, index) => ({ value: String(index), label: path })));
        if (remove !== undefined) state.attachments.set(id, paths.filter((_, index) => index !== Number(remove)));
      }
      else if (command === '/schedules') { connected(); await showSchedules(options.dataDir, view, result, report, message); }
      else if (command === '/install' || command === '/uninstall') invoke(() => resources(command === '/install' ? 'install' : 'remove', arg));
      else {
        connected();
        const text = command === '/steer' || command === '/queue' ? arg : value;
        const mode = command === '/steer' ? 'steer' : command === '/queue' ? 'followUp' : undefined;
        message('正在发送，请等待后台确认；期间可继续编辑下一条输入。');
        const receipt = await request<MessageReceipt>(options.dataDir, '/messages', { sessionId: id, text, mode, attachments: state.attachments.get(id) });
        state.attachments.delete(id);
        message(receiptText(receipt));
      }
    } catch (error) {
      // Do not retry mutations: a lost acknowledgement can hide an accepted request.
      if (state.selected === id && !view.editor.getText()) view.editor.setText(value);
      else if (state.selected !== id && !state.drafts.get(id)) state.drafts.set(id, value);
      report(error);
    } finally { sending = false; render(); }
  }

  view.editor.onSubmit = submit;
  view.editor.onChange = () => { state.drafts.set(state.selected, view.editor.getExpandedText()); };
  view.editor.setAutocompleteProvider(new CombinedAutocompleteProvider(commands, state.session.cwd));
  view.tui.addInputListener(data => {
    if (matchesKey(data, 'ctrl+c')) {
      if (view.hasModal) view.closeModal();
      else if (view.editor.getText()) { view.editor.setText(''); message('已清空输入；再次 Ctrl+C 离开前台。'); }
      else void close();
    } else if (matchesKey(data, 'f1')) view.show('使用说明', help);
    else if (matchesKey(data, 'f2')) tasks();
    else if (matchesKey(data, 'f4')) { view.closeModal(); select(state.snapshot.companionId); }
    else if (matchesKey(data, 'f5')) view.pick('任务结果', () => state.tasks.map(task => ({ value: task.id, label: task.title, description: runLabel(state.latest(task.sessionId)) })), result);
    else if (matchesKey(data, 'f6')) queuedMessages();
    else return undefined;
    view.tui.requestRender(); return { consume: true };
  });

  const stream = events(options.dataDir, event => {
    if (disposed) return;
    const previous = state.selected;
    state.receive(event);
    if (previous !== state.selected) {
      state.drafts.set(previous, view.editor.getExpandedText());
      view.editor.setText(state.drafts.get(state.selected) ?? '');
      view.editor.setAutocompleteProvider(new CombinedAutocompleteProvider(commands, state.session.cwd));
    }
    render();
  }, abort.signal, value => { state.connected = value; render(); });

  async function close(): Promise<void> {
    if (disposed) return closed;
    disposed = true;
    abort.abort(); view.closeModal();
    // Drain late key releases before returning terminal ownership to the shell.
    await view.tui.terminal.drainInput();
    view.tui.stop();
    process.off('SIGINT', onSignal); process.off('SIGTERM', onSignal);
    await stream; finish();
  }
  const onSignal = () => { void close(); };
  process.on('SIGINT', onSignal); process.on('SIGTERM', onSignal);
  render();
  try { view.tui.start(); } catch (error) { await close(); throw error; }
  return { closed, close, state, view };
}
