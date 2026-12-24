// Tools and extensions: Skills, extension packages and MCP servers as one grouped list with a
// switch on each row, an add panel and one detail panel. The backend decides what a source is,
// what each item is and whether it works; this file only shows those facts and sends the user's
// actions back.
import { escapeHtml as esc, markdown } from './markdown.js';
import { header, icon, rerender } from './panel.js';
import { helpIcon } from './tooltips.js';
import { feedback } from './settings-feedback.js';

const groups = [['skill', 'Skill'], ['package', '扩展包'], ['mcp', 'MCP 服务器']];
const kindName = Object.fromEntries(groups);
const statusText = { ok: '', disabled: '已停用', missing: '找不到文件', failed: '加载失败', installing: '正在安装…' };
const live = event => event.type === 'resources' || event.type === 'snapshot';
const iconFor = item => item.builtin ? 'globe' : { skill: 'book', package: 'box', mcp: 'plug' }[item.kind];
// A GitHub copy that is still running or has failed: a row of its own until it ends or is dismissed.
const importing = item => item.id.startsWith('import:');
// Only something that is loaded or switched off has a switch. Invalid MCP configs, failed installs
// and failed GitHub copies cannot be switched on; their detail says why.
const switchable = item => !importing(item) && (item.status === 'ok' || item.status === 'disabled'
  || (item.status === 'failed' && (item.kind === 'skill' || item.builtin)));
const takesEffect = '从下一轮对话或工作起生效。';
// What the add panel just did, for the list it returns to: shown once, and only right after.
let handoff;
// The rows the list showed last time, so the ones an add brings can be marked.
let shownIds;

function toggle(item) {
  return `<input type="checkbox" role="switch" class="toggle" data-toggle="${esc(item.id)}" aria-label="启用 ${esc(item.name)}" ${item.status === 'disabled' ? '' : 'checked'}>`;
}

function row(item, fresh) {
  const bad = item.status === 'failed' || item.status === 'missing';
  const detail = bad ? [importing(item) ? '没有添加成功' : statusText[item.status], item.error].filter(Boolean).join(' · ')
    : item.status === 'installing' ? (importing(item) ? '正在添加…' : statusText.installing) : item.summary;
  const control = item.status === 'installing' ? '<span class="spin" aria-hidden="true"></span>' : switchable(item) ? toggle(item) : '';
  const tags = (item.builtin ? '<em>内置</em>' : '') + (item.duplicate ? '<em class="dup" title="有另一个同名 Skill，只会加载其中一个">重名</em>' : '');
  return `<div class="rs ${esc(item.status)}${fresh ? ' fresh' : ''}"><button class="rs-open" data-res="${esc(item.id)}">
      <span class="rs-ic" aria-hidden="true">${icon(iconFor(item))}</span>
      <span class="tx"><b>${esc(item.name)}${tags}</b>${detail ? `<span>${esc(detail)}</span>` : ''}</span></button>${control}</div>`;
}

async function setEnabled(api, input) {
  input.disabled = true;
  try { return await api('/resources', { action: input.checked ? 'enable' : 'disable', id: input.dataset.toggle }); }
  catch (error) { if (input.isConnected) input.checked = !input.checked; throw error; }
  finally { if (input.isConnected) input.disabled = false; }
}

/** The 「工具与扩展」 page inside settings. */
export function mountResources(pg, { api, desktop, store, nav, signal }) {
  pg.innerHTML = `<div class="res-head"><b>工具与扩展</b><div class="settings-actions">
    <button class="ib" data-config-folder hidden aria-label="打开工具配置文件夹">${icon('folder')}</button><button class="b1" data-add>${icon('plus')}添加</button></div></div>
    <div class="res-note" data-note role="status"></div>
    <div data-list><p class="from">正在读取…</p></div>`;
  const list = pg.querySelector('[data-list]'), note = pg.querySelector('[data-note]'), folder = pg.querySelector('[data-config-folder]');
  let directory = '', revision = 0;
  const say = (text, bad = false) => feedback(note, text, bad ? 'bad' : '');
  // An add from the panel: its message now, and its row marked when the list arrives. A background
  // add is followed until its row finishes or fails.
  const added = handoff && Date.now() - handoff.at < 5000 ? handoff : undefined;
  handoff = undefined;
  let mark = !!added, watching = added?.id, fresh = new Set(), freshUntil = 0;
  if (added) say(added.message);

  async function load() {
    const request = ++revision;
    try {
      const resources = await api('/resources');
      if (signal.aborted || request !== revision) return;
      if (list.querySelector('[data-reload-resources]')) say('');
      directory = resources.directory;
      folder.hidden = !directory;
      const items = resources.items || [];
      const before = shownIds;
      shownIds = new Set(items.map(item => item.id));
      if (watching) {
        const item = items.find(item => item.id === watching);
        if (item?.status === 'failed') { say('没有添加成功：' + (item.error || '原因不明'), true); watching = undefined; }
        else if (!item || item.status !== 'installing') {
          // The copy's own row is replaced by the Skills it brought; a package keeps its row.
          const names = items.filter(entry => entry.id === watching || (before && !before.has(entry.id))).map(entry => '「' + entry.name + '」');
          say(names.length ? '已添加 ' + names.join('') : '已添加。');
          watching = undefined; mark = true;
        }
      }
      // Marked rows stay marked through the refreshes the add itself triggers.
      if (mark && before) { fresh = new Set(items.filter(item => !before.has(item.id) || item.id === added?.id).map(item => item.id)); freshUntil = Date.now() + 2500; }
      if (Date.now() > freshUntil) fresh = new Set();
      mark = false;
      const html = groups.map(([kind, label]) => {
        const rows = items.filter(item => item.kind === kind);
        return rows.length ? `<div class="gh"><span>${label}</span><span>${rows.length}</span></div>${rows.map(item => row(item, fresh.has(item.id))).join('')}` : '';
      }).join('') || '<div class="res-empty"><b>还没有添加工具</b><p class="from">Skill、扩展包和 MCP 服务器都从右上角的「添加」放进来。</p></div>';
      rerender(pg.closest('#ws') || pg, () => { list.innerHTML = html; });
    } catch (error) {
      if (!signal.aborted && request === revision) {
        say(error.message, true);
        list.innerHTML = '<button class="b2" data-reload-resources>重新读取</button>';
      }
    }
  }

  pg.addEventListener('click', event => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.hasAttribute('data-reload-resources')) { target.disabled = true; say(''); return void load(); }
    if (target.hasAttribute('data-add')) return void nav.open('resourceAdd');
    if (target.hasAttribute('data-config-folder')) return void desktop.shell.open(directory).catch(error => say(error.message, true));
    if (target.dataset.res) nav.open('resource', { id: target.dataset.res });
  }, { signal });
  pg.addEventListener('change', event => {
    const input = event.target.closest('[data-toggle]');
    if (!input) return;
    say('');
    setEnabled(api, input).then(result => { if (!signal.aborted) { say(result.message.replace(/。$/, '，') + takesEffect); void load(); } },
      error => { if (!signal.aborted) say(error.message, true); });
  }, { signal });
  const unsubscribe = store.subscribe((_state, events = []) => { if (events.some(live)) void load(); });
  signal.addEventListener('abort', unsubscribe);
  return load();
}

const pickRow = skill => `<label class="res-pick"><input type="checkbox" value="${esc(skill.path)}" ${skill.exists ? '' : 'checked'}>
      <span class="tx"><b>${esc(skill.name)}${skill.exists ? '<em>已有同名</em>' : ''}</b>${skill.description ? `<span>${esc(skill.description)}</span>` : ''}</span></label>`;
const pickActions = `<div class="row settings-actions"><button class="b2" data-pick-all>${icon('check')}全选</button><button class="b1" data-add-picked></button></div>`;
function pickHtml(choose) {
  return `<div class="res-choose" data-choose><div class="gh"><span>这个链接下有 ${choose.skills.length} 个 Skill，选要添加的</span></div>${choose.skills.map(pickRow).join('')}
      ${pickActions}</div>`;
}
// Skills installed for other apps, grouped by app; each picked folder is added like a local folder.
function importHtml(sources) {
  // Only what Miku does not have yet.
  const groups = sources.map(source => ({ ...source, skills: source.skills.filter(skill => !skill.exists) })).filter(source => source.skills.length);
  if (!groups.length) return '<p class="from">Codex 和 Claude Code 的 Skill 目录里没有 Miku 还没有的 Skill。</p>';
  return `<div class="res-choose" data-choose>${groups.map(group => `<div class="gh"><span class="help-label">${esc(group.app)}${helpIcon(group.app + ' 的 Skill 来源', group.dir)}</span></div>${group.skills.map(pickRow).join('')}`).join('')}
      ${pickActions}</div>`;
}

/** Adding: one field for any source, a folder picker and a drop target. */
export function resourceAddPanel({ api, desktop }) {
  return {
    child: true,
    render(el, _params, nav) {
      el.innerHTML = header({ title: '添加', back: true, settings: true }) + `<div class="wb"><div class="pad">
          <textarea id="res-source" class="res-source" rows="3" aria-label="来源"
            placeholder="粘贴 GitHub 链接、npm 包名或 MCP 配置，也可以把 Skill 文件夹拖进来&#10;例如 https://github.com/anthropics/skills"></textarea>
          <div class="res-actions"><button class="b2" data-pick-folder>${icon('folder')}选择文件夹</button><button class="b2" data-import-apps>${icon('reply')}从其他应用导入</button><button class="b1" data-add>${icon('plus')}添加</button></div>
          <small class="res-add-note warn" data-note role="status">扩展包和 MCP 会以你的权限运行程序，只添加你信任的来源。</small>
          <div data-below><ul class="res-kinds">
            <li>${icon('book')}<b>Skill</b>${helpIcon('Skill 来源格式', '支持本地文件夹、GitHub 仓库或目录，以及 SKILL.md 的链接。')}</li>
            <li>${icon('box')}<b>扩展包</b>${helpIcon('扩展包来源格式', '支持 npm 包名、Git 地址和本地 Pi 包。')}</li>
            <li>${icon('plug')}<b>MCP</b>${helpIcon('MCP 配置格式', '可粘贴含 mcpServers 字段的 JSON 配置。')}</li>
          </ul></div></div></div>`;
      const source = el.querySelector('#res-source'), below = el.querySelector('[data-below]');
      const addButton = el.querySelector('[data-add]'), note = el.querySelector('[data-note]');
      const kinds = below.innerHTML, warning = note.textContent;
      let closed = false, choose;
      const say = (text, bad = false) => { note.textContent = text || warning; note.classList.toggle('bad', bad); note.classList.toggle('warn', !text); };
      const unchoose = () => { if (choose) { choose = undefined; below.innerHTML = kinds; } };
      const fill = path => { if (path) { source.value = path; unchoose(); say(''); source.focus(); } };
      const busy = on => el.querySelectorAll('button, textarea, [data-choose] input').forEach(control => { control.disabled = on; });
      const picked = () => [...el.querySelectorAll('[data-choose] input:checked')].map(input => input.value);
      const count = () => {
        const button = el.querySelector('[data-add-picked]'), n = picked().length;
        if (button) { button.textContent = n ? `添加选中的 ${n} 个` : '先选一个'; button.disabled = !n; }
      };
      const done = result => {
        handoff = { message: result.message === '已在安装' ? '已经在安装了。' : result.message || '已添加。', id: result.id, at: Date.now() };
        nav.back();
      };

      async function importApps() {
        unchoose(); busy(true); say('正在查找…');
        try {
          const { sources } = await api('/resources/import-sources');
          if (closed) return;
          choose = { imports: true };
          below.innerHTML = importHtml(sources);
          say(''); busy(false); count();
        } catch (error) { if (!closed) { busy(false); say(error.message, true); } }
      }
      async function importPicked(paths) {
        busy(true); say('正在添加…');
        const failed = [];
        let added = 0, id;
        for (const path of paths) {
          try { const result = await api('/resources', { action: 'add', source: path }); added++; id ??= result.id; }
          catch (error) { failed.push(path.split(/[\\/]/).pop() + '：' + error.message); }
        }
        if (closed) return;
        if (!failed.length) return done({ message: `已添加 ${added} 个 Skill。`, id: added === 1 ? id : undefined });
        busy(false); count(); say((added ? `已添加 ${added} 个；` : '') + failed.join('；'), true);
      }
      async function send(body, pending) {
        busy(true); say(pending);
        try {
          const result = await api('/resources', { action: 'add', ...body });
          if (closed) return;
          if (result.choose) {
            choose = result.choose;
            below.innerHTML = pickHtml(choose);
            say(''); busy(false); count();
            return;
          }
          done(result);
        } catch (error) {
          if (!closed) { busy(false); count(); say(error.message, true); source.focus(); }
        }
      }
      function add() {
        const value = source.value.trim();
        if (!value) { say('先填一个来源。', true); return source.focus(); }
        unchoose();
        void send({ source: value }, /^https?:\/\/github\.com\//i.test(value) ? '正在读取这个仓库…' : '正在添加…');
      }

      el.onclick = event => {
        const button = event.target.closest('button');
        if (!button || button.disabled) return;
        if (button.hasAttribute('data-add')) return void add();
        if (button.hasAttribute('data-import-apps')) return void importApps();
        if (button.hasAttribute('data-add-picked')) return void (choose.imports ? importPicked(picked()) : send({ source: choose.source, commit: choose.commit, skills: picked() }, '正在添加…'));
        if (button.hasAttribute('data-pick-all')) {
          const boxes = [...el.querySelectorAll('[data-choose] input')], all = boxes.every(box => box.checked);
          boxes.forEach(box => { box.checked = !all; }); return count();
        }
        if (button.hasAttribute('data-pick-folder')) {
          button.disabled = true;
          void desktop.files.pickFolder().then(path => { if (!closed) fill(path); }, error => { if (!closed) say(error.message, true); })
            .finally(() => { button.disabled = false; });
        }
      };
      el.onchange = event => { if (event.target.closest('[data-choose]')) count(); };
      source.addEventListener('keydown', event => {
        // Enter adds; pasted JSON keeps its newlines, and Shift+Enter adds one by hand.
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); add(); }
      });
      source.addEventListener('input', () => { unchoose(); if (note.classList.contains('bad')) say(''); });
      // The chat takes drops anywhere on the page as attachments; a drop on the field is a source instead.
      source.addEventListener('dragover', event => {
        if (!event.dataTransfer?.types.includes('Files')) return;
        event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy';
        source.classList.add('over');
      });
      source.addEventListener('dragleave', () => source.classList.remove('over'));
      source.addEventListener('drop', event => {
        source.classList.remove('over');
        if (!event.dataTransfer?.files.length) return;
        event.preventDefault(); event.stopPropagation();
        desktop.files.dropped(event.dataTransfer.files).then(([first]) => fill(first?.path), error => say(error.message, true));
      });
      source.focus();
      return () => { closed = true; el.onclick = el.onchange = null; };
    },
  };
}

function detailHtml(item) {
  const lines = [];
  const bad = item.status === 'failed' || item.status === 'missing';
  const state = importing(item) ? (bad ? '没有添加成功' : '正在添加…') : statusText[item.status];
  if (bad || item.status === 'installing') lines.push(`<p class="${bad ? 'bad' : 'from'}">${esc([state, item.error].filter(Boolean).join('：'))}</p>`);
  if (item.duplicate) lines.push(`<p class="warn">${item.kind === 'package' ? '这个包里有 Skill 和别处的 Skill 同名' : '另一个 Skill 或扩展包里也有叫「' + esc(item.name) + '」的 Skill'}，只会加载其中一个。不用的那个可以停用。</p>`);
  // A package's summary repeats its contents, which are listed below.
  if (item.summary && item.kind === 'mcp') lines.push(`<p>${esc(item.summary)}</p>`);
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
    // The frontmatter's name and description are already the title and the line above.
    let body = item.body?.replace(/^﻿?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '').trim();
    // The description is the subtitle; a body that opens with the same paragraph does not repeat it.
    const [first, ...rest] = body?.split(/\r?\n\s*\r?\n/) ?? [];
    if (item.summary && first?.trim() === item.summary.trim()) body = rest.join('\n\n').trim();
    if (body) lines.push(`<article class="doc md res-body">${markdown(body)}</article>`);
  }
  return lines.join('');
}

// What the second click will do, said before it happens.
function removeNote(item) {
  if (importing(item)) return '只是去掉这一行。';
  if (item.kind === 'skill') return item.editable ? '会删除这个 Skill 的文件夹。' : '只是不再加载，原文件保留。';
  if (item.kind === 'package') return /^(npm:|git:|https?:)/.test(item.source) ? '会卸载这个包。' : '只取消登记，原文件夹保留。';
  return '会从 MCP 配置里删掉这一项。';
}

function footHtml(item) {
  const edit = (item.kind === 'skill' && item.editable && item.path ? `<button class="ib" data-edit aria-label="用编辑器打开此 Skill">${icon('edit')}</button>` : '')
    + (item.kind === 'skill' && item.path ? `<button class="ib" data-reveal aria-label="在文件夹中显示此 Skill">${icon('folder')}</button>` : '');
  // Built-in extensions ship with the app: they can be switched off, not removed.
  // Skills outside Miku's folder are not hers to delete; they can only be switched off.
  const remove = item.builtin || (item.kind === 'skill' && !item.editable && !importing(item)) ? '' :
    `<button class="ib danger" data-remove aria-label="移除 ${esc(item.name)}">${icon('trash')}<span></span></button>`;
  return edit || remove || switchable(item) ? `<div class="wf">${edit}<small class="res-note" data-note role="status"></small>${remove}</div>` : '';
}

/** Detail of one item: what it is, where it comes from, and the actions that apply to it. */
export function resourcePanel({ api, desktop, store }) {
  return {
    child: true,
    render(el, { id }, nav) {
      const controller = new AbortController(), { signal } = controller;
      el.innerHTML = header({ title: '工具与扩展', back: true, settings: true }) + '<div class="wb"><div class="pad"><p class="from">正在读取…</p></div></div>';
      // The footer note survives the refreshes a change triggers; the next action replaces it.
      let item, revision = 0, shown = ['', false];
      const say = (text, bad = false) => {
        shown = [text, bad];
        const note = el.querySelector('[data-note]');
        if (note) { note.textContent = text; note.classList.toggle('bad', bad); }
        else if (text && bad) el.querySelector('.pad')?.insertAdjacentHTML('afterbegin', `<p class="bad">${esc(text)}</p>`);
      };
      async function load() {
        const request = ++revision;
        try {
          const result = await api('/resources/' + encodeURIComponent(id));
          if (signal.aborted || request !== revision) return;
          item = result;
          const source = item.builtin ? '随应用自带' : item.source;
          rerender(el, () => {
            // A Skill is introduced by its description; its folder is one click away instead of a cut-off path.
            const sub = item.kind === 'skill' && item.summary ? `<span class="res-sub" title="${esc(item.summary)}">${esc(item.summary)}</span>` : esc(kindName[item.kind]);
            const external = item.kind === 'skill' && !item.editable && !importing(item);
            const description = external ? source + '\n此 Skill 位于外部目录，只能停用，Miku 不会改动它的文件。' : source;
            el.innerHTML = header({ title: item.name, back: true, sub, settings: true,
              right: helpIcon('查看资源来源', description) + (switchable(item) ? toggle(item) : '') })
              + `<div class="wb"><div class="pad res-detail">${detailHtml(item)}</div></div>${footHtml(item)}`;
          });
          if (shown[0]) say(...shown);
        } catch (error) {
          if (!signal.aborted && request === revision) el.querySelector('.pad').innerHTML = `<p class="bad">${esc(error.message)}</p>`;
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
        setEnabled(api, input).then(result => { if (!signal.aborted) { say(result.message.replace(/。$/, '，') + takesEffect); void load(); } },
          error => { if (!signal.aborted) say(error.message, true); });
      };
      el.onclick = event => {
        const button = event.target.closest('button');
        if (!button || button.disabled || !item) return;
        if (button.hasAttribute('data-edit')) return void desktop.shell.open(item.path).catch(error => say(error.message, true));
        if (button.hasAttribute('data-reveal')) return void desktop.shell.show(item.path).catch(error => say(error.message, true));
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
          const label = button.querySelector('span');
          const disarm = () => {
            delete button.dataset.armed;
            button.setAttribute('aria-label', '移除 ' + item.name);
            button.classList.remove('txt');
            label.textContent = '';
          };
          // Two clicks: the first states what will happen, the second does it.
          if (!button.dataset.armed) {
            button.dataset.armed = '1';
            button.removeAttribute('aria-label');
            button.classList.add('txt');
            label.textContent = '确认移除';
            say(removeNote(item));
            clearTimeout(confirmTimer);
            confirmTimer = setTimeout(() => {
              if (!button.isConnected || button.disabled) return;
              disarm();
              say('');
            }, 4000);
            return;
          }
          clearTimeout(confirmTimer);
          return void act(async () => {
            say('正在移除…');
            try { await api('/resources', { action: 'remove', id }); }
            catch (error) { disarm(); throw error; }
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
