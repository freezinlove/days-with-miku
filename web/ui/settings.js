// Settings: model connection, tools and extensions, persona, sound and music folder, data, about.
import { escapeHtml as esc } from './markdown.js';
import { header } from './panel.js';
import { connectionForm } from './connections.js';
import { mountResources } from './resources.js';
import { clearAvatar, hasAvatar, setAvatar } from './avatar.js';

const pages = [['model', '模型'], ['ext', '工具与扩展'], ['persona', '人格'], ['me', '我'], ['sound', '声音'], ['focus', '番茄钟'], ['data', '数据'], ['about', '关于']];

export function settingsPanel({ api, desktop, music, models, store, pomodoro }) {
  return {
    render(el, params, nav) {
      let page = params.page || 'model';
      el.innerHTML = header({ title: '设置' }) + `<div class="set"><nav>${pages.map(([k, n]) => `<button data-page="${k}">${n}</button>`).join('')}</nav><div class="pg"></div></div>`;
      const pg = el.querySelector('.pg');
      let view;
      const show = async next => {
        view?.abort(); view = new AbortController();
        const { signal } = view;
        page = params.page = next;
        el.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.page === page));
        pg.innerHTML = '<p class="from">正在读取…</p>';
        try { await views[page](signal); } catch (error) { if (!signal.aborted) pg.innerHTML = `<p class="bad">${esc(error.message)}</p>`; }
      };
      const views = {
        async model(signal) {
          const mount = document.createElement('div');
          pg.replaceChildren(mount);
          await connectionForm(mount, { api, desktop, models, edit: params.edit, signal });
          params.edit = undefined;
        },
        ext(signal) { mountResources(pg, { api, desktop, store, nav, signal }); },
        async persona() {
          const [persona, own] = await Promise.all([api('/persona'), api('/own-time')]);
          const levels = [['off', '关'], ['low', '少'], ['normal', '正常']];
          pg.innerHTML = `<div class="fld"><label>她自己的时间</label>
            <div class="seg" role="radiogroup" aria-label="她自己的时间">${levels.map(([value, name]) =>
              `<button role="radio" aria-checked="${own.level === value}" data-own-time="${value}">${name}</button>`).join('')}</div>
            <small>没事的时候她会上网逛逛、写点东西、做点小玩意；一起专注时她也去做自己的。这些和她主动找你说话一样，会用你的模型调用量；选“少”或“关”可以减少。</small></div>
            <div class="fld"><label>她的档案</label><textarea data-persona>${esc(persona.text)}</textarea>
            <small>${persona.active ? '' : '改动在下次启动后台时生效。'}${persona.custom ? '这是改过的版本。' : '这是默认档案。'}</small></div>
            <div class="row" style="display:flex;gap:1.2rem"><button class="b1" data-save-persona>保存</button>${persona.custom ? '<button class="b2" data-reset-persona>恢复默认</button>' : ''}<span data-note class="ok"></span></div>`;
        },
        me() {
          pg.innerHTML = `<div class="fld"><label>我的头像</label>
            <div class="row" style="display:flex;align-items:center;gap:1rem"><div class="av you" style="width:3.4rem;height:3.4rem"></div>
            <button class="b2" data-pick-avatar>选择图片…</button>${hasAvatar() ? '<button class="b2" data-clear-avatar>恢复默认</button>' : ''}</div>
            <input type="file" accept="image/*" data-avatar-file hidden><p class="bad" data-note></p></div>`;
        },
        async sound() {
          const prefs = await desktop.prefs.get();
          const listing = await desktop.music.list();
          pg.innerHTML = `<label class="rng"><span style="text-align:left;color:inherit">音乐</span><input type="range" min="0" max="100" value="${Math.round((prefs.volume ?? .3) * 100)}" data-volume><span>${Math.round((prefs.volume ?? .3) * 100)}</span></label>
            <div class="fld"><label>音乐文件夹</label><div class="row"><input readonly value="${esc(listing.folder)}"><button class="b2" data-folder>更换…</button></div><small>${listing.files.length} 首。CRT 上的歌单来自这里</small></div>`;
        },
        // Long rest and reminders; minutes and rounds are set in the focus popover.
        focus() {
          const current = pomodoro.state()?.settings;
          if (!current) throw new Error('番茄钟还没准备好');
          const running = !!pomodoro.state()?.phase;
          const box = (name, label) => `<label class="chk"><input type="checkbox" data-focus-set="${name}"${current[name] ? ' checked' : ''}>${label}</label>`;
          const num = (name, label, max) => `<label class="focus-num"><input type="number" min="1" max="${max}" data-focus-set="${name}" value="${current[name]}"${running ? ' disabled' : ''}><span>${label}</span></label>`;
          pg.innerHTML = `<div class="fld"><label>长休息</label>${box('longEnabled', '启用长休息')}
              <div class="focus-fields">${num('longEvery', '轮一次', 24)}${num('longRest', '分钟长休息', 99)}</div>
              <small>${running ? '专注进行中，长休息在这组结束后才能改。' : '每隔几轮，把普通休息换成一次长休息。'}</small></div>
            <div class="fld"><label>提醒</label>${box('sound', '阶段提示音')}${box('notifications', '最小化时通知')}</div>
            <p class="bad" data-note></p>`;
          if (running) pg.querySelector('[data-focus-set=longEnabled]').disabled = true;
        },
        async data() {
          const info = await desktop.app.info();
          pg.innerHTML = `<div class="fld"><label>数据位置</label><div class="row"><input readonly value="${esc(info.dataDir)}"><button class="b2" data-open-data>打开文件夹</button></div><small>对话、记忆、月笔记和任务记录都在这里</small></div>`;
          pg.dataset.dir = info.dataDir;
        },
        async about() {
          const info = await desktop.app.info();
          pg.innerHTML = `<p class="note-her" style="font-size:1.4rem">Days with Miku</p><p class="from">${esc(info.version)} · 开源，在本机运行，接你自己的模型服务</p>
            <div class="sw"><div><b>源代码</b><span>github.com/freezinlove/days-with-miku</span></div><button class="b2" data-url="https://github.com/freezinlove/days-with-miku">打开</button></div>`;
        },
      };
      el.onclick = async event => {
        const t = event.target.closest('button'); if (!t) return;
        if (t.dataset.page) return show(t.dataset.page);
        // A reply that arrives after the user moved to another page must not pull them back.
        const at = view, current = () => view === at;
        const note = text => { const n = pg.querySelector('[data-note]'); if (n) n.textContent = text; };
        try {
          if (t.dataset.ownTime) {
            await api('/own-time', { level: t.dataset.ownTime });
            return current() && pg.querySelectorAll('[data-own-time]').forEach(b => b.setAttribute('aria-checked', String(b === t)));
          }
          if (t.hasAttribute('data-save-persona')) { await api('/persona', { text: pg.querySelector('[data-persona]').value }); return current() && show('persona'); }
          if (t.hasAttribute('data-reset-persona')) { await api('/persona', { reset: true }); return current() && show('persona'); }
          if (t.hasAttribute('data-folder')) { await desktop.music.choose(); await music.reload(); return current() && show('sound'); }
          if (t.hasAttribute('data-pick-avatar')) return pg.querySelector('[data-avatar-file]').click();
          if (t.hasAttribute('data-clear-avatar')) { clearAvatar(); return show('me'); }
          if (t.hasAttribute('data-open-data')) return await desktop.shell.open(pg.dataset.dir);
          if (t.dataset.url) return await desktop.shell.open(t.dataset.url);
        } catch (error) {
          if (!current()) return;
          note(error.message); if (!pg.querySelector('[data-note]')) pg.insertAdjacentHTML('beforeend', `<p class="bad">${esc(error.message)}</p>`);
        }
      };
      el.onchange = event => {
        if (event.target.matches('[data-avatar-file]')) {
          const file = event.target.files?.[0];
          if (file) void setAvatar(file).then(() => show('me'), error => { pg.querySelector('[data-note]').textContent = '这张图片读不了：' + error.message; });
          return;
        }
        const input = event.target.closest('[data-focus-set]');
        if (!input || page !== 'focus') return;
        if (input.type === 'number' && !input.checkValidity()) return;
        const value = input.type === 'checkbox' ? input.checked : input.valueAsNumber;
        const note = pg.querySelector('[data-note]');
        void pomodoro.command('settings', { settings: { [input.dataset.focusSet]: value } })
          .then(update => { note.textContent = update.error || ''; }, error => { note.textContent = error.message; });
      };
      el.oninput = event => {
        if (event.target.matches('[data-volume]')) {
          const value = +event.target.value / 100;
          event.target.nextElementSibling.textContent = event.target.value;
          music.setVolume(value);
        }
      };

      void show(page);
      return () => { view?.abort(); el.onclick = el.oninput = el.onchange = null; };
    },
  };
}
