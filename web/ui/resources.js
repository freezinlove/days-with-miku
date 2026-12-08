// Tools and extensions: Skills, Pi packages and MCP servers as one grouped list, plus one detail
// panel. The backend decides what a source is, what each item is and whether it works; this
// file only shows those facts and sends the user's actions back.
import { escapeHtml as esc, markdown } from './markdown.js';
import { header, rerender } from './panel.js';

const groups = [['skill', 'Skill'], ['package', 'Pi 包'], ['mcp', 'MCP']];
const statusText = { ok: '', disabled: '已停用', missing: '找不到文件', failed: '加载失败', installing: '正在安装…' };
const live = event => event.type === 'resources' || event.type === 'snapshot';

function row(item) {
  const detail = item.status === 'failed' || item.status === 'missing' ? item.error || statusText[item.status] : item.summary || item.source;
  return `<button class="rs ${esc(item.status)}" data-res="${esc(item.id)}"><span class="st" aria-hidden="true"></span>
    <span class="tx"><b>${esc(item.name)}</b><span>${esc(detail || '')}</span></span>
    <span class="rt">${esc(statusText[item.status] ?? '')}</span></button>`;
}

/** The 「工具与扩展」 page inside settings. Returns a cleanup function. */
export function mountResources(pg, { api, desktop, store, nav, signal }) {
  pg.innerHTML = `<div class="fld"><label for="res-source">添加</label>
      <div class="row add"><textarea id="res-source" rows="1" placeholder="Skill 文件夹路径、GitHub 链接、npm 包名，或粘贴 MCP 配置 JSON"></textarea><button class="b1" data-add>添加</button></div>
      <small data-note role="status"></small>
      <small>Pi 包里的扩展会以你的权限运行代码，只添加你信任的来源。</small></div>
    <div data-list><p class="from">正在读取…</p></div>
    <div class="row"><button class="b2" data-config-folder>打开配置文件夹</button></div>`;
  const list = pg.querySelector('[data-list]'), source = pg.querySelector('#res-source');
  const addButton = pg.querySelector('[data-add]'), note = pg.querySelector('[data-note]');
  let directory = '';
  const say = (text, bad = false) => { note.textContent = text; note.classList.toggle('bad', bad); };

  async function load() {
    try {
      const resources = await api('/resources');
      if (signal.aborted) return;
      directory = resources.directory;
      const items = resources.items || [];
      const html = groups.map(([kind, label]) => {
        const rows = items.filter(item => item.kind === kind);
        return rows.length ? `<div class="gh"><span>${label}</span><span>${rows.length}</span></div>${rows.map(row).join('')}` : '';
      }).join('') || '<p class="from">还没有添加任何 Skill、Pi 包或 MCP。</p>';
      rerender(pg.closest('#ws') || pg, () => { list.innerHTML = html; });
    } catch (error) { if (!signal.aborted) list.innerHTML = `<p class="bad">${esc(error.message)}</p>`; }
  }

  async function add() {
    const value = source.value.trim();
    if (!value || addButton.disabled) return;
    addButton.disabled = source.disabled = true;
    say('正在添加…');
    try {
      const result = await api('/resources', { action: 'add', source: value });
      if (signal.aborted) return;
      source.value = '';
      source.style.height = '';
      // Background installs report their state on the row, including the final result.
      const message = result?.message || '已添加';
      say(message === '正在安装…' || message === '已在安装' ? '' : message);
    } catch (error) { if (!signal.aborted) say(error.message, true); }
    finally {
      if (!signal.aborted) { addButton.disabled = source.disabled = false; void load(); }
    }
  }

  pg.addEventListener('click', event => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.hasAttribute('data-add')) return void add();
    if (target.hasAttribute('data-config-folder')) return void desktop.shell.open(directory).catch(error => say(error.message, true));
    if (target.dataset.res) nav.open('resource', { id: target.dataset.res });
  }, { signal });
  source.addEventListener('keydown', event => {
    // Enter adds a single-line source; pasted JSON keeps its newlines with Shift+Enter.
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void add(); }
  }, { signal });
  source.addEventListener('input', () => { source.style.height = ''; source.style.height = Math.min(source.scrollHeight, 200) + 'px'; }, { signal });
  const unsubscribe = store.subscribe((_state, events = []) => { if (events.some(live)) void load(); });
  signal.addEventListener('abort', unsubscribe);
  void load();
}

function detailHtml(item) {
  const status = statusText[item.status];
  const lines = [];
  if (status || item.error) lines.push(`<p class="${item.status === 'failed' || item.status === 'missing' ? 'bad' : 'from'}">${esc([status, item.error].filter(Boolean).join('：'))}</p>`);
  // A package's summary repeats its contents, which are listed below.
  if (item.summary && item.kind !== 'package') lines.push(`<p>${esc(item.summary)}</p>`);
  lines.push(item.builtin ? '<p class="from src">来源：随应用自带，可以停用</p>' : `<p class="from src">来源：<bdi>${esc(item.source)}</bdi></p>`);
  if (item.kind === 'package') {
    const { skills = [], prompts = [], extensions = [] } = item.contents || {};
    const part = (label, names, extra = '') => names.length ? `<div class="sw"><div><b>${label}</b><span>${esc(names.join('、'))}${extra}</span></div></div>` : '';
    lines.push(part('Skill', skills) + part('提示模板', prompts.map(name => '/' + name))
      + part('扩展', extensions, '（会以你的权限运行代码）') || '<p class="from">这个包没有带来可加载的内容。</p>');
  }
  if (item.kind === 'skill') {
    if (!item.editable) lines.push('<p class="from">这个 Skill 在 Miku 的共享目录之外，Miku 不会改动它的文件。</p>');
    if (item.body !== undefined) lines.push(`<article class="doc md res-body">${markdown(item.body)}</article>`);
  }
  if (item.kind === 'mcp') lines.push('<div data-check></div>');
  return lines.join('');
}

// What the second click will do, said before it happens.
function removeNote(item) {
  if (item.kind === 'skill') return item.editable ? '会删除这个 Skill 的文件夹。' : '只是不再加载，原文件保留。';
  if (item.kind === 'package') return /^(npm:|git:|https?:)/.test(item.source) ? '会卸载这个包。' : '只取消登记，原文件夹保留。';
  return '会从 MCP 配置里删掉这一项。';
}

function footHtml(item) {
  const acts = [];
  if (item.kind === 'skill' && item.editable && item.path) acts.push('<button class="b2" data-edit>用编辑器打开</button>');
  if (item.kind === 'mcp') acts.push('<button class="b2" data-check-now>检查连接</button>');
  // Built-in extensions ship with the app: they can be switched off, not removed.
  if (item.kind === 'mcp' || item.builtin) {
    acts.push(item.status === 'disabled' ? '<button class="b2" data-act="enable">启用</button>' : '<button class="b2" data-act="disable">停用</button>');
  }
  if (!item.builtin) acts.push('<button class="b2 danger" data-remove>移除</button>');
  return acts.length ? `<div class="wf">${acts.join('')}<small data-note role="status"></small></div>` : '';
}

/** Detail of one item: what it is, where it comes from, and the actions that apply to it. */
export function resourcePanel({ api, desktop, store }) {
  return {
    child: true,
    render(el, { id }, nav) {
      const controller = new AbortController(), { signal } = controller;
      el.innerHTML = header({ title: '工具与扩展', back: true }) + '<div class="wb"><div class="pad"><p class="from">正在读取…</p></div></div>';
      let item;
      const say = (text, bad = false) => { const note = el.querySelector('[data-note]'); if (note) { note.textContent = text; note.classList.toggle('bad', bad); } };
      async function load() {
        try {
          item = await api('/resources/' + encodeURIComponent(id));
          if (signal.aborted) return;
          rerender(el, () => { el.innerHTML = header({ title: item.name, back: true }) + `<div class="wb"><div class="pad res-detail">${detailHtml(item)}</div></div>${footHtml(item)}`; });
        } catch (error) {
          if (!signal.aborted) el.querySelector('.pad').innerHTML = `<p class="bad">${esc(error.message)}</p>`;
        }
      }
      async function act(button, run) {
        el.querySelectorAll('.wf button').forEach(b => { b.disabled = true; });
        try { await run(); }
        catch (error) { if (!signal.aborted) say(error.message, true); }
        finally { if (!signal.aborted && button.isConnected) el.querySelectorAll('.wf button').forEach(b => { b.disabled = false; }); }
      }
      let confirmTimer;
      el.onclick = event => {
        const button = event.target.closest('button');
        if (!button || !item) return;
        if (button.hasAttribute('data-edit')) return void desktop.shell.open(item.path).catch(error => say(error.message, true));
        if (button.hasAttribute('data-check-now')) return void act(button, async () => {
          say('正在检查…');
          const result = await api('/resources', { action: 'check', id });
          if (signal.aborted) return;
          say('');
          const box = el.querySelector('[data-check]');
          box.innerHTML = result.status === 'connected'
            ? `<p class="ok">已连接 · ${result.tools.length} 个工具</p>${result.tools.length ? `<p class="from">${esc(result.tools.join('、'))}</p>` : ''}`
            : `<p class="bad">${esc(result.status === 'disabled' ? '已停用，没有连接' : '连接失败：' + (result.error || '原因不明'))}</p>`;
        });
        if (button.dataset.act) return void act(button, async () => {
          const result = await api('/resources', { action: button.dataset.act, id });
          if (!signal.aborted) { await load(); say(result?.message || ''); }
        });
        if (button.hasAttribute('data-remove')) {
          // Two clicks: the first states what will happen, the second does it.
          if (!button.dataset.armed) {
            button.dataset.armed = '1';
            button.textContent = '确认移除';
            say(removeNote(item));
            clearTimeout(confirmTimer);
            confirmTimer = setTimeout(() => { if (button.isConnected) { delete button.dataset.armed; button.textContent = '移除'; say(''); } }, 4000);
            return;
          }
          return void act(button, async () => {
            await api('/resources', { action: 'remove', id });
            if (!signal.aborted) nav.back();
          });
        }
      };
      const unsubscribe = store.subscribe((_state, events = []) => { if (events.some(live) && !el.querySelector('[data-check] p')) void load(); });
      void load();
      return () => { controller.abort(); unsubscribe(); clearTimeout(confirmTimer); el.onclick = null; };
    },
  };
}
