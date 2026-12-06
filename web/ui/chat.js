// The one conversation: transcript from the companion's runs, her replies as they stream,
// extension dialogs as plain system cards, and the composer with its optional context.
import { deliveryReply } from './chat-results.js';
import { escapeHtml as esc, markdown } from './markdown.js';

const icon = id => `<svg class="i"><use href="#${id}"/></svg>`;
const failed = { failed: '这一轮没有完成', stopped: '已停止', interrupted: '后台重启，这一轮被中断' };

// A message sent about a task is stored as the companion's input; show only what the user said.
export function userWords(input, message) {
  if (message) {
    const step = message.step === undefined ? '' : ' · 第 ' + (message.step + 1) + ' 步';
    const file = message.file ? ' · ' + esc(message.file) : '';
    const notes = message.notes?.length ? ' · ' + message.notes.length + ' 条批注' : '';
    return { text: message.text, ref: '关于 <b>' + esc(message.title) + '</b>' + file + step + notes };
  }
  // Older histories stored the task context only in the model input.
  if (!input.startsWith('（用户在看后台任务「')) return { text: input };
  const title = /「(.+?)」/.exec(input)?.[1] ?? '';
  const step = /引用第 (\d+) 步/.exec(input)?.[1];
  const notes = (input.match(/^\d+\. /gm) || []).length;
  const said = /用户原话：([\s\S]*)$/.exec(input)?.[1] ?? '';
  const ref = `关于 <b>${esc(title)}</b>` + (step ? ` · 第 ${step} 步` : '') + (notes ? ` · ${notes} 条批注` : '');
  return { text: said, ref };
}

export function createChat({ store, api, desktop, onOpenTask, onSent, onLink }) {
  const stream = document.getElementById('stream'), chat = document.getElementById('chat');
  const input = document.getElementById('input'), ctxRow = document.getElementById('ctx');
  const nodes = new Map();
  let context = null, sending = false;
  let expanded = localStorage.getItem('chat-expanded') === 'true';
  const toggle = document.getElementById('chat-toggle'), latest = document.getElementById('chat-latest');

  // ---- transcript ----
  function items(state) {
    const list = [];
    const user = (key, input, context) => {
      const words = userWords(input, context);
      list.push({ key, me: true, html: `<div class="av you">我</div><div class="bub">${words.ref ? `<span class="rf">${words.ref}</span>` : ''}${esc(words.text || '（看一下这些批注）')}</div>` });
    };
    const reply = (key, text, run) => list.push({ key, her: true,
      html: `<div class="av"></div><div class="bub"><div class="sec say md">${run ? deliveryReply(store,run,text) : markdown(text)}</div></div>` });
    for (const run of store.companionRuns()) {
      const preview = store.preview(run.id);
      const liveRun = store.isLive(run);
      const outreachLike = run.source === 'review';
      if (run.source === 'user') user(run.id + '/in', run.input, run.taskMessages?.[0]);
      const text = liveRun ? (outreachLike ? '' : preview?.text) : run.result;
      const after = Math.min(preview?.after ?? run.replyAfter ?? run.directives.length, run.directives.length);
      for (let i = 0; i <= run.directives.length; i++) {
        if (i) user(`${run.id}/d${i}`, run.directives[i - 1], run.taskMessages?.[i]);
        run.earlierReplies?.forEach((item, n) => { if (Math.min(item.after, run.directives.length) === i) reply(`${run.id}/e${n}`, item.text); });
        if (after === i && text && !/^\s*NO_REPLY\s*$/.test(text)) reply(run.id + '/out', text, run);
      }
      if (liveRun && !text && run.source !== 'review') {
        list.push({ key: run.id + '/typing', her: true, html: '<div class="av"></div><div class="bub"><div class="dots"><i></i><i></i><i></i></div></div>' });
        // Model retries and waits are system facts, shown in plain text.
        if (preview?.activity) list.push({ key: run.id + '/activity', sys: true, html: esc(preview.activity) });
      }
      // Notices meant for the user carry a link to where they can act on them.
      run.notices?.forEach((notice, n) => {
        if (notice.link) list.push({ key: `${run.id}/n${n}`, sys: true, linked: true, html: `${esc(notice.text)} <a href="#" data-href="${esc(notice.link)}">去查看</a>` });
      });
      const failure = run.error || failed[run.status];
      // A failure is one plain line; the full text (stacks, paths) stays in the tooltip.
      const firstLine = run.error?.split(/\r?\n/)[0].replace(/\s+Require stack:.*$/, '');
      if (failure && run.source !== 'review') list.push({ key: run.id + '/err', sys: true,
        html: run.error ? `<span title="${esc(run.error)}">${esc('出错了：' + firstLine)}</span>` : esc(failure) });
    }
    if (state.storageError) list.push({ key: 'storage-error', sys: true, html: esc(state.storageError) });
    for (const [id, { sessionId, request }] of state.interactions) list.push({ key: 'ask/' + id, sys: true, ask: { id, sessionId, request } });
    return list;
  }
  function askHtml({ id, sessionId, request }) {
    const title = sessionId === store.state.companionId ? undefined : store.tasks().find(t => t.sessionId === sessionId)?.title;
    const owner = title ? `（${esc(title)}）` : '';
    const head = `<b>${esc(request.title)}</b>${owner}${request.message ? `<br>${esc(request.message)}` : ''}`;
    let body = '';
    if (request.kind === 'select') body = (request.options || []).map(o => `<button data-answer="${esc(o.value)}">${esc(o.label)}</button>`).join('');
    else if (request.kind === 'confirm') body = '<button data-answer="true">确定</button><button data-answer="false">取消</button>';
    else body = `<input data-field type="${request.secret ? 'password' : 'text'}" value="${esc(request.initial || '')}"><button data-answer-field>提交</button><button data-answer="">取消</button>`;
    return `<div class="ask" data-ask="${esc(id)}" data-session="${esc(sessionId)}">${head}<div class="ask-acts">${body}</div></div>`;
  }
  function render(state) {
    const list = items(state);
    const keep = new Set(list.map(item => item.key));
    for (const [key, el] of nodes) if (!keep.has(key)) { el.remove(); nodes.delete(key); }
    let previous = null;
    for (const item of list) {
      let el = nodes.get(item.key);
      const html = item.ask ? askHtml(item.ask) : item.html;
      if (!el) {
        el = document.createElement('div');
        nodes.set(item.key, el);
      }
      el.className = item.sys ? 'sys' : item.me ? 'm me' : 'm her';
      el.dataset.urgent = String(item.key === 'storage-error' || ((item.linked || item.key.endsWith('/err')) && item === list.at(-1)));
      if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
      if (previous ? previous.nextSibling !== el : stream.firstChild !== el) (previous ? previous.after(el) : stream.prepend(el));
      previous = el;
    }
    markLast();
    if (pinned) stream.scrollTop = stream.scrollHeight;
  }
  function markLast() {
    stream.querySelector('.last')?.classList.remove('last');
    const children = [...stream.children];
    const urgent = children.findLast(el => el.querySelector('.ask') || el.dataset.urgent === 'true');
    (urgent ?? children.findLast(el => el.matches('.m') && !el.querySelector('.dots')) ?? children.at(-1))?.classList.add('last');
  }
  let pinned = true;
  stream.addEventListener('scroll', () => {
    if (!expanded) return;
    pinned = stream.scrollHeight - stream.scrollTop - stream.clientHeight <= 4;
    latest.hidden = pinned;
  });
  new ResizeObserver(() => { if (pinned) stream.scrollTop = stream.scrollHeight; }).observe(stream);
  store.subscribe(render);
  render(store.state);

  stream.addEventListener('click', async event => {
    const task = event.target.closest('[data-task]');
    if (task) return onOpenTask({id:task.dataset.task,file:task.dataset.file,runId:task.dataset.run,
      changes:task.hasAttribute('data-changes'),listFiles:task.hasAttribute('data-list-files')});
    const link = event.target.closest('[data-href]');
    if (link) { event.preventDefault(); return onLink(link.dataset.href); }
    const ask = event.target.closest('[data-ask]');
    if (ask) {
      const button = event.target.closest('[data-answer], [data-answer-field]');
      if (!button) return;
      const raw = button.hasAttribute('data-answer-field') ? ask.querySelector('[data-field]').value : button.dataset.answer;
      const value = raw === 'true' ? true : raw === 'false' ? false : raw === '' ? undefined : raw;
      await api(`/sessions/${encodeURIComponent(ask.dataset.session)}/answer`, { id: ask.dataset.ask, value }).catch(error => system(error.message));
      return;
    }
  });

  function layout() {
    chat.classList.toggle('short', !expanded);
    document.body.classList.toggle('chat-full', expanded);
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.title = expanded ? '收起对话' : '展开对话';
    toggle.setAttribute('aria-label', toggle.title);
    latest.hidden = true;
    pinned = true;
    stream.scrollTop = stream.scrollHeight;
  }
  toggle.onclick = () => {
    expanded = !expanded;
    localStorage.setItem('chat-expanded', String(expanded));
    layout();
  };
  latest.onclick = () => { pinned = true; stream.scrollTop = stream.scrollHeight; latest.hidden = true; };
  layout();

  // ---- composer ----
  let attachments = [];
  function renderContext() {
    ctxRow.hidden = !context && !attachments.length;
    if (ctxRow.hidden) { input.placeholder = '和 Miku 说点什么'; return; }
    let label = '', mark = 'list';
    if (context?.taskId && (context.file || context.step !== undefined || !context.annotations?.length)) {
      const task = store.task(context.taskId);
      label = `关于 <b>${esc(context.file || task?.title || '任务')}</b>` + (context.step !== undefined ? ` · 第 ${context.step + 1} 步` : '');
    }
    if (context?.quote) { mark = 'quote'; label = (label ? label + ' · ' : '') + `引用 <b>${esc(context.quote.slice(0, 22))}${context.quote.length > 22 ? '…' : ''}</b>`; }
    if (attachments.length && !context) mark = 'file';
    const attachmentRow = attachments.length ? '<div class="annotation-item"><span>附件 <b>' +
      esc(attachments.map(f => f.path.split(/[\\/]/).pop()).join('、')) +
      '</b></span><button class="x" data-clear-files aria-label="移除附件">'+icon('x')+'</button></div>' : '';
    const groups = context?.annotations || [];
    const rows = groups.map((draft,i) => `<div class="annotation-item"><span><b>${esc(draft.file)}</b> · ${draft.notes.length} 条批注</span><button class="x" data-remove="${i}" aria-label="移除 ${esc(draft.file)} 的批注">${icon('x')}</button></div>`).join('');
    const ordinary = label ? `<div class="annotation-item"><span class="tx">${label}</span><button class="x" data-clear title="移除引用">${icon('x')}</button></div>` : '';
    ctxRow.innerHTML = icon(mark) + '<div class="annotation-list">'+rows+ordinary+attachmentRow+'</div>';
    ctxRow.onclick = event => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.hasAttribute('data-remove')) return removeAnnotation(groups[Number(button.dataset.remove)]);
      if (button.hasAttribute('data-clear-files')) { attachments = []; renderContext(); return; }
      if (context) setContext(groups.length ? {taskId:context.taskId,annotations:groups} : null);
    };
    input.placeholder = groups.length ? '再补一句（可以不写）' : '和 Miku 说点什么';
  }
  function removeAnnotation(draft) {
    if (!context?.annotations?.includes(draft)) return;
    const annotations = context.annotations.filter(item => item !== draft);
    setContext(annotations.length || context.file || context.quote || context.step !== undefined ? {...context,annotations} : null);
  }
  function updateAnnotation(taskId,draft) {
    if (!draft.notes.length) return removeAnnotation(draft);
    const base = context?.taskId === taskId ? context : {taskId};
    const annotations = [...(base.annotations || [])];
    if (!annotations.includes(draft)) annotations.push(draft);
    setContext({...base,file:base.file === draft.file ? undefined : base.file,annotations});
  }
  const contextListeners = new Set();
  function setContext(next) { context = next; renderContext(); for (const notify of contextListeners) notify(); }
  function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, innerHeight * .2) + 'px'; }
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void send(); }
  });
  document.getElementById('send-btn').onclick = () => void send();
  document.getElementById('attach-btn').onclick = async () => {
    const files = await desktop.files.pick();
    attachments.push(...files.map(path => ({ path })));
    renderContext();
  };

  async function send() {
    if (sending) return;
    const original = input.value;
    let text = original.trim();
    const ctx = context;
    if (ctx?.quote) text = `「${ctx.quote}」\n${text}`;
    const groups = (ctx?.annotations || []).map(draft => ({draft, marks:[...draft.notes], shot:draft.shot}));
    const submitted = attachments.slice();
    const files = submitted.map(file => file.path);
    if (!text && !groups.length && !files.length) return;
    sending = true;
    try {
      const shots = await Promise.all(groups.map(group => group.shot));
      if (shots.some(shot => !shot)) throw new Error('未能截取批注画面，请打开成果后重试。');
      const notes = groups.flatMap(({draft,marks},i) => marks.map(n => draft.file +
        (groups.length > 1 ? '（截图 '+shots[i].split(/[\\/]/).pop()+'）' : '') +
        (n.sel ? ' [' + n.sel + ']' : '') + '：' + (n.text || '见截图')));
      const body = { text: text || '看一下这些附件', attachments:[...files,...shots] };
      if (!body.attachments.length) delete body.attachments;
      if (ctx?.taskId) body.context = { taskId: ctx.taskId, file: ctx.file || (groups.length === 1 ? groups[0].draft.file : undefined), step: ctx.step, notes };
      if (ctx?.taskId) body.text = text;
      await api('/messages', body);
      if (input.value.startsWith(original)) { input.value = input.value.slice(original.length); autosize(); }
      attachments = attachments.filter(file => !submitted.includes(file));
      for (const {draft,marks} of groups) draft.consume(marks);
      if (context === ctx) {
        const remaining = groups.filter(({draft}) => draft.notes.length).map(({draft}) => draft);
        setContext(remaining.length ? {taskId:ctx.taskId,annotations:remaining} : null);
      } else {
        for (const {draft} of groups) if (!draft.notes.length) removeAnnotation(draft);
        renderContext();
      }
      onSent(ctx);
    } catch (error) { system(error.message); }
    finally { sending = false; }
  }

  // System failures are plain text, never her voice.
  function system(text) {
    const el = document.createElement('div');
    el.className = 'sys'; el.textContent = text; el.dataset.urgent = 'true';
    stream.append(el); markLast();
    if (pinned) stream.scrollTop = stream.scrollHeight;
    setTimeout(() => { el.remove(); markLast(); }, 8000);
  }

  return {
    reference(next) {
      setContext({...next,annotations:context?.taskId === next.taskId ? context.annotations : undefined});
    },
    updateAnnotation, context: () => context, system,
    onContextChange(fn) { contextListeners.add(fn); return () => contextListeners.delete(fn); },
    busy: () => !!input.value.trim(),
    focus: () => input.focus(),
    setEnabled(on, placeholder) {
      input.disabled = !on; document.getElementById('comp').classList.toggle('disabled', !on);
      input.placeholder = on ? '和 Miku 说点什么' : placeholder;
    },
  };
}
