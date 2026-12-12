import {
  Container, Editor, Input, Markdown, ScrollView, SelectList, Text, TuiAltScreen, VStack,
  fuzzyFilter, matchesKey, stripTerminalSequences, truncateToWidth,
  type Component, type MarkdownTheme, type SelectItem, type SelectListTheme, type Terminal,
} from '@earendil-works/pi-tui';
import { runLabel, TerminalState } from './state.js';
import type { Interaction, InteractionAnswer, ModelSelection, RunRecord, RunPreview, SessionModels } from '../protocol.js';

const tint = (code: number) => (text: string) => `\x1b[${code}m${text}\x1b[0m`;
const accent = tint(36), dim = tint(90), bold = tint(1);
export const safeText = (text: string) => stripTerminalSequences(text).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
const selectTheme: SelectListTheme = { selectedPrefix: accent, selectedText: accent, description: dim, scrollInfo: dim, noMatch: dim };
const markdownTheme: MarkdownTheme = {
  heading: bold, link: accent, linkUrl: dim, code: accent, codeBlock: text => text,
  codeBlockBorder: dim, quote: dim, quoteBorder: dim, hr: dim, listBullet: accent,
  bold, italic: tint(3), strikethrough: tint(9), underline: tint(4),
};

// Titles and task rows never wrap and steal the input area's height.
class Lines implements Component {
  lines: string[] = [];
  render(width: number) { return this.lines.map(line => truncateToWidth(line, Math.max(1, width), '…')); }
  invalidate() {}
}

export class TerminalView {
  readonly tui: TuiAltScreen;
  readonly editor: Editor;
  private readonly title = new Lines();
  private readonly workers = new Lines();
  private readonly queue = new Lines();
  private readonly hint = new Lines();
  private readonly status = new Lines();
  private readonly transcript = new Container();
  private readonly scroll = new ScrollView(this.transcript, { follow: 'end', primary: true });
  private readonly blocks = new Map<string, { container: Container; input: Text; directives: Text; result: Markdown; progress: Text; status: Text }>();
  private readonly replies = new Map<string, Markdown>();
  private modal?: () => void;
  private refreshModal?: () => void;
  private lastSession?: string;

  constructor(terminal: Terminal) {
    // Native terminal selection remains available; do not capture mouse/clipboard.
    this.tui = new TuiAltScreen(terminal, true, undefined, { mouse: false });
    this.editor = new Editor(this.tui, { borderColor: accent, selectList: selectTheme }, { paddingX: 1, autocompleteMaxVisible: 5 });
    this.tui.setLayoutRoot(new VStack([
      { component: this.title, shrink: 0 },
      { component: this.scroll, grow: 1, basis: 0, minSize: 1 },
      { component: this.workers, shrink: 0, visible: viewport => viewport.height >= 24 && !this.editor.capturesViewportInput },
      { component: this.queue, shrink: 0 },
      { component: this.status, shrink: 0 },
      { component: this.hint, shrink: 0 },
      { component: this.editor, shrink: 0 },
    ]));
    this.tui.setFocus(this.editor);
  }

  update(state: TerminalState): void {
    const current = state.latest();
    const main = state.session.role === 'companion';
    this.title.lines = [bold(` Days with Miku  /  ${safeText(state.session.title)}  ·  ${state.session.role === 'companion' ? '主对话' : state.session.role === 'worker' ? 'Worker' : '工作 session'}`),
      ...(state.session.role === 'companion' ? [] : [dim(` ${safeText(state.session.cwd)}`)])];
    if (this.lastSession !== state.selected) {
      this.blocks.clear(); this.replies.clear(); this.tui.resetTextSelection(); this.scroll.scrollToEnd(); this.lastSession = state.selected;
    }
    this.transcript.clear();
    const runs = state.snapshot.runs.filter(run => run.sessionId === state.selected && run.status !== 'steered'
      && (run.source !== 'review' || run.directives.length || (run.status !== 'running' && (run.result || run.error))));
    if (!runs.length) this.transcript.addChild(new Text('想聊什么？', 1, 1));
    for (const run of runs) {
      if (main) { this.showConversation(run, state.preview(run.id)); continue; }
      let block = this.blocks.get(run.id);
      if (!block) {
        const container = new Container(), input = new Text('', 1, 1), directives = new Text('', 1, 0);
        const result = new Markdown('', 1, 1, markdownTheme), progress = new Text('', 1, 0), status = new Text('', 1, 0);
        for (const item of [input, directives, result, progress, status]) container.addChild(item);
        block = { container, input, directives, result, progress, status }; this.blocks.set(run.id, block);
      }
      const author = run.source === 'delegation' ? '委托要求' : '你';
      block.input.setText(`${accent(author)}\n${safeText(run.input)}`);
      block.directives.setText(run.directives.map(value => `${accent('追加要求')}\n${safeText(value)}`).join('\n'));
      const preview = state.preview(run.id);
      const reply = run.status === 'running' ? preview?.text ?? '' : run.result ?? '';
      block.result.setText(safeText(reply));
      block.progress.setText([
        preview?.activity ? dim(safeText(preview.activity)) : '',
        preview?.toolOutput ? `${dim(`${safeText(preview.outputName ?? '')}${preview.toolError ? ' · 工具报错' : ''}`)}\n${safeText(preview.toolOutput.split('\n').slice(-12).join('\n'))}` : '',
        ...(run.notices ?? []).map(item => `${item.level === 'error' ? '错误' : item.level === 'warning' ? '提醒' : '提示'}：${safeText(item.text)}`),
      ].filter(Boolean).join('\n'));
      block.status.setText(dim(`${runLabel(run)}${preview?.tool ? ` · 工具：${safeText(preview.tool)}` : ''}${preview?.truncated ? ' · 仅显示最近的执行输出，完整过程见 Pi 记录' : ''}`) + (run.error ? `\n${safeText(run.error)}` : ''));
      this.transcript.addChild(block.container);
    }
    const tasks = state.tasks;
    const running = tasks.filter(task => state.latest(task.sessionId)?.status === 'running').length;
    this.workers.lines = main ? (running ? [dim(` 进行中的工作 · ${tasks.filter(task => state.latest(task.sessionId)?.status === 'running').map(task => safeText(task.title)).join('、')}`)] : []) : [dim(` ─ Worker 列表 · ${running} 运行 / ${tasks.length} 总计 · F2 展开 / 新建 ─`),
      ...tasks.slice(0, 3).map(task => {
        const run = state.latest(task.sessionId), tool = run && state.preview(run.id)?.tool;
        return ` ${safeText(task.title)}  ·  ${runLabel(run)}${tool ? ` · ${safeText(tool)}` : ''}`;
      }),
      ...(!tasks.length ? [dim(' 暂无 Worker，交代工作后由主 Agent 委托，也可在列表中手动新建。')] : []),
      ...(tasks.length > 3 ? [dim(` 还有 ${tasks.length - 3} 项，F2 查看全部`)] : []),
    ];
    this.status.lines = [state.connected ? (state.notice ? safeText(state.notice) : dim(' 已连接 · 关闭终端不停止后台')) : tint(33)(' 后台连接中断，正在重连 · 未发送的输入保留')];
    const queued = state.queued();
    this.queue.lines = [
      ...(!main && queued.length ? [accent(` 待发送 ${queued.length} 条 · F6 查看 / 立即引导 / 取消`)] : []),
      ...(state.snapshot.interactions?.length ? [accent(` ${state.snapshot.interactions.length} 项扩展等待答复 · /respond`)] : []),
      ...(state.attachments.get(state.selected)?.length ? [dim(` 附件：${safeText(state.attachments.get(state.selected)!.join('，'))} · /attachments 管理`)] : []),
      ...(state.snapshot.storageError ? [tint(31)(safeText(state.snapshot.storageError))] : []),
    ];
    this.hint.lines = [dim(!main && current?.status === 'running'
      ? ' Enter 排队 · /steer 立即引导 · F6 待发送 · Ctrl+J 换行 · F2 Workers · /stop 停止'
      : ' Enter 发送 · Ctrl+J 换行 · F2 任务 · F4 主对话 · F5 结果 · F1 帮助')];
    this.refreshModal?.();
    this.tui.requestRender();
  }

  private showConversation(run: RunRecord, preview?: RunPreview): void {
    const say = (key: string, text: string) => {
      if (!text) return;
      let reply = this.replies.get(key);
      if (!reply) { reply = new Markdown('', 1, 1, markdownTheme); this.replies.set(key, reply); }
      reply.setText(safeText(text)); this.transcript.addChild(reply);
    };
    const user = (text: string) => this.transcript.addChild(new Text(`${accent('你')}\n${safeText(text)}`, 1, 1));
    if (run.source === 'user') user(run.input);
    if (run.source === 'resume') user('/resume');
    const reply = run.status === 'running' ? (run.source === 'review' ? '' : preview?.text) : run.result;
    const after = Math.min(preview?.after ?? run.replyAfter ?? run.directives.length, run.directives.length);
    for (let i = 0; i <= run.directives.length; i++) {
      if (i) user(run.directives[i - 1]!);
      run.earlierReplies?.forEach((item, n) => {
        if (Math.min(item.after, run.directives.length) === i) say(`${run.id}/${n}`, item.text);
      });
      if (reply && after === i) say(run.id, reply);
    }
    if (preview?.activity) this.transcript.addChild(new Text(dim(safeText(preview.activity)), 1, 0));
    for (const notice of run.notices ?? []) {
      if (!/^(work_|session_)\w+：/.test(notice.text)) this.transcript.addChild(new Text(safeText(notice.text), 1, 0));
    }
    const failure = run.error ?? (['stopped', 'interrupted', 'failed'].includes(run.status) ? runLabel(run) : '');
    if (failure) this.transcript.addChild(new Text(safeText(failure), 1, 0));
  }

  closeModal(): void { this.refreshModal = undefined; this.modal?.(); this.modal = undefined; }
  get hasModal() { return Boolean(this.modal); }

  pick(title: string, items: () => SelectItem[], choose: (value: string) => void, cancel?: () => void): void {
    this.closeModal();
    let list: SelectList, signature = '';
    const container: Container & Component = new Container();
    const heading = new Text(`${bold(title)}\n${dim('↑↓ 选择 · Enter 确认 · Esc 返回')}`, 1, 1);
    const refresh = () => {
      const nextItems = items().map(item => ({ ...item, label: safeText(item.label), description: item.description && safeText(item.description) }));
      const next = JSON.stringify(nextItems);
      if (next === signature) return;
      signature = next;
      const selected = list?.getSelectedItem()?.value;
      list = new SelectList(nextItems, Math.max(3, Math.min(12, this.tui.terminal.rows - 8)), selectTheme);
      list.setSelectedIndex(Math.max(0, nextItems.findIndex(item => item.value === selected)));
      list.onSelect = item => { this.modal = undefined; this.refreshModal = undefined; overlay.hide(); choose(item.value); };
      list.onCancel = () => this.closeModal();
      container.clear(); container.addChild(heading); container.addChild(list);
    };
    container.handleInput = data => list.handleInput(data);
    refresh();
    const overlay = this.tui.showOverlay(container, { width: '90%', maxHeight: '90%' });
    this.modal = () => { overlay.hide(); cancel?.(); }; this.refreshModal = refresh;
  }

  choose(title: string, items: SelectItem[]): Promise<string | undefined> {
    return new Promise(resolve => this.pick(title, () => items, resolve, () => resolve(undefined)));
  }

  async interact(request: Interaction): Promise<InteractionAnswer> {
    const title = `${safeText(request.title)}${request.message ? `\n${safeText(request.message)}` : ''}`;
    if (request.kind === 'confirm') {
      const value = await this.choose(title, [{ value: 'yes', label: '确认' }, { value: 'no', label: '拒绝' }]);
      return value === undefined ? undefined : value === 'yes';
    }
    if (request.kind === 'select') return this.choose(title, request.options ?? []);
    return this.prompt(title, request.initial, undefined, { secret: request.secret, allowEmpty: true });
  }

  models(title: string, catalog: SessionModels, choose: (model: ModelSelection) => void, query = ''): void {
    this.closeModal();
    const input = new Input({ placeholder: '搜索服务商、模型名称或 ID' });
    input.setValue(query);
    const models = [...catalog.models].sort((a, b) => `${a.provider}/${a.id}`.localeCompare(`${b.provider}/${b.id}`));
    const items = models.map((model, index) => ({ value: String(index), label: safeText(`${model.provider}/${model.id}`),
      description: safeText(`${model.name}${model.provider === catalog.selected?.provider && model.id === catalog.selected.id ? ' · 已选' : ''}`) }));
    const container: Container & Component = new Container();
    let list: SelectList;
    const refresh = () => {
      const matches = fuzzyFilter(items, input.getValue(), item => `${item.label} ${item.description}`);
      list = new SelectList(matches, Math.max(2, Math.min(10, this.tui.terminal.rows - 12)), selectTheme);
      if (!input.getValue()) list.setSelectedIndex(Math.max(0, matches.findIndex(item => models[Number(item.value)]?.provider === catalog.selected?.provider && models[Number(item.value)]?.id === catalog.selected?.id)));
      list.onSelect = item => { this.closeModal(); choose(models[Number(item.value)]!); };
      container.clear();
      container.addChild(new Text(`${bold(safeText(title))}\n${dim(`已选：${safeText(catalog.selected ? `${catalog.selected.provider}/${catalog.selected.id}` : '未选择')} · 切换从下一轮执行生效`)}\n${dim('输入搜索 · ↑↓ 选择 · Enter 切换当前会话 · Esc 取消')}`, 1, 1));
      container.addChild(input); container.addChild(list);
      this.tui.requestRender();
    };
    Object.defineProperty(container, 'focused', { get: () => input.focused, set: (value: boolean) => { input.focused = value; } });
    container.handleInput = data => {
      if (matchesKey(data, 'escape')) this.closeModal();
      else if ((['up', 'down', 'pageUp', 'pageDown', 'enter'] as const).some(key => matchesKey(data, key))) list.handleInput(data);
      else { const previous = input.getValue(); input.handleInput(data); if (input.getValue() !== previous) refresh(); }
    };
    refresh();
    const overlay = this.tui.showOverlay(container, { width: '94%', maxHeight: '95%' });
    this.modal = () => overlay.hide();
  }

  prompt(title: string, initial = '', onChange?: (text: string) => void, options: { secret?: boolean; allowEmpty?: boolean } = {}): Promise<string | undefined> {
    this.closeModal();
    return new Promise(resolve => {
      const editor = new Editor(this.tui, { borderColor: accent, selectList: selectTheme });
      editor.setText(initial);
      editor.onChange = () => onChange?.(editor.getExpandedText());
      const container: Container & Component = new Container();
      container.addChild(new Text(`${bold(title)}\n${dim('Enter 确认 · Ctrl+J 换行 · Esc 取消')}`, 1, 1));
      // Secret input is kept only in the transient editor, never rendered or added to history.
      container.addChild(options.secret ? { render: width => [truncateToWidth('•'.repeat(editor.getExpandedText().length), width)], invalidate() {} } : editor);
      // Forward focus so Pi's hardware cursor tracks the editor (including IME).
      Object.defineProperty(container, 'focused', { get: () => editor.focused, set: (value: boolean) => { editor.focused = value; } });
      container.handleInput = data => { if (matchesKey(data, 'escape')) this.closeModal(); else editor.handleInput(data); };
      const overlay = this.tui.showOverlay(container, { width: '90%', maxHeight: '90%' });
      this.modal = () => { overlay.hide(); resolve(undefined); };
      editor.onSubmit = text => {
        if (!options.allowEmpty && !text.trim()) { editor.setText(initial); return; }
        this.modal = undefined; overlay.hide(); resolve(options.allowEmpty ? text : text.trim());
      };
    });
  }

  show(title: string, content: string, onBack?: (back: boolean) => void): { isOpen(): boolean } {
    this.closeModal();
    let escaped = false;
    const markdown = new Markdown(safeText(content), 1, 1, markdownTheme);
    let offset = 0;
    const terminal = this.tui.terminal;
    const component: Component = {
      render: width => {
        const lines = markdown.render(width);
        const height = Math.max(1, terminal.rows - 7);
        offset = Math.min(offset, Math.max(0, lines.length - height));
        return [truncateToWidth(bold(title), width), dim(' ↑↓ / PgUp PgDn 滚动 · Esc 返回'), ...lines.slice(offset, offset + height)];
      },
      invalidate: () => markdown.invalidate(),
      handleInput: data => {
        if (matchesKey(data, 'escape')) { escaped = true; this.closeModal(); }
        else if (matchesKey(data, 'up')) offset = Math.max(0, offset - 1);
        else if (matchesKey(data, 'down')) offset++;
        else if (matchesKey(data, 'pageUp')) offset = Math.max(0, offset - 10);
        else if (matchesKey(data, 'pageDown')) offset += 10;
        this.tui.requestRender();
      },
    };
    const overlay = this.tui.showOverlay(component, { width: '94%', maxHeight: '95%' });
    const close = () => { overlay.hide(); onBack?.(escaped); };
    this.modal = close;
    return { isOpen: () => this.modal === close };
  }
}
