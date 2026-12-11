// Tools and extensions: Skills, extension packages and MCP servers as one grouped list with a
// switch on each row, an add panel and one detail panel. The backend decides what a source is,
// what each item is and whether it works; this file only shows those facts and sends the user's
// actions back.
import { escapeHtml as esc, markdown } from './markdown.js';
import { header, icon, rerender } from './panel.js';

const groups = [['skill', 'Skill'], ['package', '扩展包'], ['mcp', 'MCP 服务器']];
const kindName = Object.fromEntries(groups);
const statusText = { ok: '', disabled: '已停用', missing: '找不到文件', failed: '加载失败', installing: '正在安装…' };
const live = event => event.type === 'resources' || event.type === 'snapshot';
const iconFor = item => item.builtin ? 'globe' : { skill: 'book', package: 'box', mcp: 'plug' }[item.kind];
// Missing and installing items have nothing to switch; everything else does.
const switchable = item => item.status !== 'missing' && item.status !== 'installing';
// What the add panel reported, shown once when the list comes back.
let pendingNote = '';

function toggle(item) {
  return `<input type="checkbox" role="switch" class="toggle" data-toggle="${esc(item.id)}" aria-label="启用 ${esc(item.name)}" ${item.status === 'disabled' ? '' : 'checked'}>`;
}

function row(item) {
  const bad = item.status === 'failed' || item.status === 'missing';
  const detail = bad ? [statusText[item.status], item.error].filter(Boolean).join(' · ')
    : item.status === 'installing' ? statusText.installing : item.summary || item.source;
  const control = item.status === 'installing' ? '<span class="spin" aria-hidden="true"></span>' : switchable(item) ? toggle(item) : '';
  return `<div class="rs ${esc(item.status)}"><button class="rs-open" data-res="${esc(item.id)}">
      <span class="rs-ic" aria-hidden="true">${icon(iconFor(item))}</span>
      <span class="tx"><b>${esc(item.name)}${item.builtin ? '<em>内置</em>' : ''}</b><span>${esc(detail || '')}</span></span></button>${control}</div>`;
}

async function setEnabled(api, input) {
  input.disabled = true;
  try { await api('/resources', { action: input.checked ? 'enable' : 'disable', id: input.dataset.toggle }); }
  catch (error) { if (input.isConnected) input.checked = !input.checked; throw error; }
  finally { if (input.isConnected) input.disabled = false; }
}

/** The 「工具与扩展」 page inside settings. */
export function mountResources(pg, { api, desktop, store, nav, signal }) {
  pg.innerHTML = `<div class="res-head"><div><b>工具与扩展</b><span>她和派出去的帮手干活时能用的能力。</span></div>
      <button class="ib" data-config-folder title="打开配置文件夹" aria-label="打开配置文件夹">${icon('folder')}</button>
      <button class="b1" data-add>${icon('plus')}添加</button></div>
    <small class="res-note" data-note role="status"></small>
    <div data-list><p class="from">正在读取…</p></div>`;
  const list = pg.querySelector('[data-list]'), note = pg.querySelector('[data-note]');
  let directory = '';
  const say = (text, bad = false) => { note.textContent = text; note.classList.toggle('bad', bad); };
  if (pendingNote) { say(pendingNote); pendingNote = ''; }

  async function load() {
    try {
      const resources = await api('/resources');
      if (signal.aborted) return;
      directory = resources.directory;
      const items = resources.items || [];
      const html = groups.map(([kind, label]) => {
        const rows = items.filter(item => item.kind === kind);
        return rows.length ? `<div class="gh"><span>${label}</span><span>${rows.length}</span></div>${rows.map(row).join('')}` : '';
      }).join('') || '<div class="res-empty"><b>还没有添加工具</b><p class="from">Skill、扩展包和 MCP 服务器都从右上角的「添加」放进来。</p></div>';
      rerender(pg.closest('#ws') || pg, () => { list.innerHTML = html; });
    } catch (error) { if (!signal.aborted) list.innerHTML = `<p class="bad">${esc(error.message)}</p>`; }
  }

  pg.addEventListener('click', event => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.hasAttribute('data-add')) return void nav.open('resourceAdd');
    if (target.hasAttribute('data-config-folder')) return void desktop.shell.open(directory).catch(error => say(error.message, true));
    if (target.dataset.res) nav.open('resource', { id: target.dataset.res });
  }, { signal });
  pg.addEventListener('change', event => {
    const input = event.target.closest('[data-toggle]');
    if (!input) return;
    say('');
    setEnabled(api, input).then(() => { if (!signal.aborted) void load(); }, error => { if (!signal.aborted) say(error.message, true); });
  }, { signal });
  const unsubscribe = store.subscribe((_state, events = []) => { if (events.some(live)) void load(); });
  signal.addEventListener('abort', unsubscribe);
  void load();
}

/** Adding: one field for any source, a folder picker and a drop target. */
export function resourceAddPanel({ api, desktop }) {
  return {
    child: true,
    render(el, _params, nav) {
      el.innerHTML = header({ title: '添加', back: true }) + `<div class="wb"><div class="pad">
          <div class="res-drop" data-drop>
            <textarea id="res-source" rows="3" aria-label="来源" placeholder="https://github.com/anthropics/skills/tree/main/skills/pdf"></textarea>
            <div class="row"><button class="b2" data-pick-folder>${icon('folder')}选择文件夹…</button><span>或把 Skill 文件夹拖到这里</span><button class="b1" data-add>添加</button></div>
          </div>
          <small class="res-add-note warn" data-note role="status">扩展包和 MCP 会以你的权限运行程序，只添加你信任的来源。</small>
          <ul class="res-kinds">
            <li>${icon('book')}<b>Skill</b><span>本地文件夹，或 GitHub 上某个 Skill 目录的链接</span></li>
            <li>${icon('box')}<b>扩展包</b><span>npm 包名、Git 地址或本地 Pi 包</span></li>
            <li>${icon('plug')}<b>MCP</b><span>粘贴 mcpServers 配置 JSON</span></li>
          </ul></div></div>`;
      const source = el.querySelector('#res-source'), drop = el.querySelector('[data-drop]');
      const addButton = el.querySelector('[data-add]'), note = el.querySelector('[data-note]');
      const warning = note.textContent;
      let closed = false;
      const say = (text, bad = false) => { note.textContent = text || warning; note.classList.toggle('bad', bad); note.classList.toggle('warn', !text); };
      const fill = path => { if (path) { source.value = path; say(''); source.focus(); } };

      async function add() {
        const value = source.value.trim();
        if (!value) { say('先填一个来源。', true); return source.focus(); }
        if (addButton.disabled) return;
        addButton.disabled = source.disabled = true;
        say('正在添加…');
        try {
          const result = await api('/resources', { action: 'add', source: value });
          if (closed) return;
          // Background installs report their state on the list row instead.
          const message = result?.message || '已添加';
          pendingNote = message === '正在安装…' || message === '已在安装' ? '' : message;
          nav.back();
        } catch (error) {
          if (!closed) { say(error.message, true); addButton.disabled = source.disabled = false; source.focus(); }
        }
      }

      el.onclick = event => {
        const button = event.target.closest('button');
        if (!button) return;
        if (button.hasAttribute('data-add')) return void add();
        if (button.hasAttribute('data-pick-folder')) desktop.files.pickFolder().then(fill, error => say(error.message, true));
      };
      source.addEventListener('keydown', event => {
        // Enter adds; pasted JSON keeps its newlines, and Shift+Enter adds one by hand.
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void add(); }
      });
      source.addEventListener('input', () => { if (note.classList.contains('bad')) say(''); });
      // The chat takes drops anywhere on the page as attachments; a drop here is a source instead.
      drop.addEventListener('dragover', event => {
        if (!event.dataTransfer?.types.includes('Files')) return;
        event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy';
        drop.classList.add('over');
      });
      drop.addEventListener('dragleave', event => { if (!drop.contains(event.relatedTarget)) drop.classList.remove('over'); });
      drop.addEventListener('drop', event => {
        drop.classList.remove('over');
        if (!event.dataTransfer?.files.length) return;
        event.preventDefault(); event.stopPropagation();
        desktop.files.dropped(event.dataTransfer.files).then(([first]) => fill(first?.path), error => say(error.message, true));
      });
      source.focus();
      return () => { closed = true; el.onclick = null; };
    },
  };
}

function detailHtml(item) {
  const lines = [];
  const bad = item.status === 'failed' || item.status === 'missing';
  if (bad || item.status === 'installing') lines.push(`<p class="${bad ? 'bad' : 'from'}">${esc([statusText[item.status], item.error].filter(Boolean).join('：'))}</p>`);
  // A package's summary repeats its contents, which are listed below.
  if (item.summary && item.kind !== 'package') lines.push(`<p>${esc(item.summary)}</p>`);
  if (item.kind === 'package') {
    const { skills = [], prompts = [], extensions = [] } = item.contents || {};
    const part = (label, names, extra = '') => names.length ? `<div class="sw"><div><b>${label}</b><span>${esc(names.join('、'))}${extra}</span></div></div>` : '';
    lines.push(part('Skill', skills) + part('提示模板', prompts.map(name => '/' + name))
      + part('扩展', extensions, '（会以你的权限运行代码）') || (item.builtin ? '' : '<p class="from">这个包没有带来可加载的内容。</p>'));
  }
  if (item.kind === 'mcp') {
    lines.push(`<div class="res-check"><span data-check-text class="from">${item.status === 'disabled' ? '已停用，不会连接。' : '还没有检查连接。'}</span>
      <button class="b2" data-check-now>${icon('refresh')}检查连接</button></div><p class="res-tools" data-tools hidden></p>`);
  }
  if (item.kind === 'skill') {
    if (!item.editable) lines.push('<p class="from">这个 Skill 在 Miku 的共享目录之外，Miku 不会改动它的文件。</p>');
    // The frontmatter's name and description are already the title and the line above.
    const body = item.body?.replace(/^﻿?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '').trim();
    if (body) lines.push(`<article class="doc md res-body">${markdown(body)}</article>`);
  }
  return lines.join('');
}

// What the second click will do, said before it happens.
function removeNote(item) {
  if (item.kind === 'skill') return item.editable ? '会删除这个 Skill 的文件夹。' : '只是不再加载，原文件保留。';
  if (item.kind === 'package') return /^(npm:|git:|https?:)/.test(item.source) ? '会卸载这个包。' : '只取消登记，原文件夹保留。';
  return '会从 MCP 配置里删掉这一项。';
}

function footHtml(item) {
  const edit = item.kind === 'skill' && item.editable && item.path ? '<button class="b2" data-edit>用编辑器打开</button>' : '';
  // Built-in extensions ship with the app: they can be switched off, not removed.
  const remove = item.builtin ? '' : '<button class="b2 danger" data-remove>移除</button>';
  return edit || remove ? `<div class="wf">${edit}<small class="res-note" data-note role="status"></small>${remove}</div>` : '';
}

/** Detail of one item: what it is, where it comes from, and the actions that apply to it. */
export function resourcePanel({ api, desktop, store }) {
  return {
    child: true,
    render(el, { id }, nav) {
      const controller = new AbortController(), { signal } = controller;
      el.innerHTML = header({ title: '工具与扩展', back: true }) + '<div class="wb"><div class="pad"><p class="from">正在读取…</p></div></div>';
      let item;
      const say = (text, bad = false) => {
        const note = el.querySelector('[data-note]');
        if (note) { note.textContent = text; note.classList.toggle('bad', bad); }
        else if (text && bad) el.querySelector('.pad')?.insertAdjacentHTML('afterbegin', `<p class="bad">${esc(text)}</p>`);
      };
      async function load() {
        try {
          item = await api('/resources/' + encodeURIComponent(id));
          if (signal.aborted) return;
          const source = item.builtin ? '随应用自带' : item.source;
          rerender(el, () => {
            el.innerHTML = header({ title: item.name, back: true,
              sub: `<span class="res-sub" title="${esc(source)}">${esc(kindName[item.kind] + ' · ')}<bdi>${esc(source)}</bdi></span>`,
              right: switchable(item) ? toggle(item) : '' })
              + `<div class="wb"><div class="pad res-detail">${detailHtml(item)}</div></div>${footHtml(item)}`;
          });
        } catch (error) {
          if (!signal.aborted) el.querySelector('.pad').innerHTML = `<p class="bad">${esc(error.message)}</p>`;
        }
      }
      async function act(run) {
        el.querySelectorAll('.wf button, [data-check-now]').forEach(b => { b.disabled = true; });
        try { await run(); }
        catch (error) { if (!signal.aborted) say(error.message, true); }
        finally { if (!signal.aborted) el.querySelectorAll('.wf button, [data-check-now]').forEach(b => { b.disabled = false; }); }
      }
      let confirmTimer;
      el.onchange = event => {
        const input = event.target.closest('[data-toggle]');
        if (!input) return;
        say('');
        setEnabled(api, input).then(() => { if (!signal.aborted) void load(); }, error => { if (!signal.aborted) say(error.message, true); });
      };
      el.onclick = event => {
        const button = event.target.closest('button');
        if (!button || !item) return;
        if (button.hasAttribute('data-edit')) return void desktop.shell.open(item.path).catch(error => say(error.message, true));
        if (button.hasAttribute('data-check-now')) return void act(async () => {
          const text = el.querySelector('[data-check-text]'), tools = el.querySelector('[data-tools]');
          text.className = 'from'; text.textContent = '正在检查…'; tools.hidden = true;
          const result = await api('/resources', { action: 'check', id });
          if (signal.aborted) return;
          button.lastChild.textContent = '重新检查';
          if (result.status === 'connected') {
            text.className = 'ok'; text.textContent = `已连接 · ${result.tools.length} 个工具`;
            tools.textContent = result.tools.join(' · '); tools.hidden = !result.tools.length;
          } else {
            text.className = 'bad';
            text.textContent = result.status === 'disabled' ? '已停用，没有连接。' : '连接失败：' + (result.error || '原因不明');
          }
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
          return void act(async () => {
            await api('/resources', { action: 'remove', id });
            if (!signal.aborted) nav.back();
          });
        }
      };
      // Keep a shown check result; it would be lost on a refresh.
      const unsubscribe = store.subscribe((_state, events = []) => { if (events.some(live) && el.querySelector('[data-tools]')?.hidden !== false) void load(); });
      void load();
      return () => { controller.abort(); unsubscribe(); clearTimeout(confirmTimer); el.onclick = el.onchange = null; };
    },
  };
}
