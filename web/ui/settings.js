// Settings: models, tools and extensions, Miku (her time and profile), me (avatar and what she
// remembers about you), desktop pet, general (music, data, about).
import { escapeHtml as esc, markdown } from './markdown.js';
import { animate } from './motion.js';
import { feedback } from './settings-feedback.js';
import { header, icon } from './panel.js';
import { connectionForm } from './connections.js';
import { mountResources } from './resources.js';
import { replayResultTour } from './result-tour.js';
import { clearAvatar, hasAvatar, setAvatar } from './avatar.js';
import { activityCalendar } from './activity.js';
import { helpIcon } from './tooltips.js';

// The remembered lines are the file's list items; the rest of the file (its title) is kept as is.
const item = /^\s*[-*]\s+(.*\S)\s*$/;
const remembered = text => text.split(/\r?\n/).map((line, at) => ({ at, text: item.exec(line)?.[1] })).filter(line => line.text);

function renderUpdate(root, { phase, version, percent }) {
  const status = {
    idle: '', checking: '正在检查更新…', current: '已是最新版本', available: '发现新版本 ' + version,
    downloading: '正在下载 ' + version + ' · ' + percent + '%', ready: version + ' 已准备好',
    error: '暂时无法获取更新，请检查 GitHub 连接或稍后重试。',
  };
  const action = (key, label) => `<button class="b2" data-update="${key}">${label}</button>`;
  const buttons = phase === 'available' ? action('download', '下载更新') + action('later', '稍后提醒') + action('skip', '跳过此版本')
    : phase === 'ready' ? '<button class="b2" data-maintain="install">重启并更新</button>'
    : ['checking', 'downloading'].includes(phase) ? '' : action('check', '检查更新');
  root.innerHTML = `<small role="status" class="${phase === 'error' ? 'bad' : ''}">${esc(status[phase])}</small>
    <div class="settings-actions">${buttons}</div>`;
}

export function settingsPanel({ api, desktop, music, models, store, focus, resolution, showTour }) {
  const pages = [['model', '模型'], ['ext', '工具与扩展'], ['miku', 'Miku'], ['me', '我']];
  if (desktop.pet.supported) pages.push(['pet','桌宠']);
  pages.push(['general','通用']);
  return {
    render(el, params, nav) {
      let page = pages.some(([key]) => key === params.page) ? params.page : 'model';
      el.innerHTML = header({ title: '设置', settings: true }) + `<div class="set"><nav>${pages.map(([k, n]) => `<button data-page="${k}">${n}</button>`).join('')}</nav><div class="pg"></div></div>`;
      const pg = el.querySelector('.pg');
      const drafts = new Map();
      let view, persona, aboutYou = '';
      const show = async next => {
        const changed = page !== next;
        if (changed && (pg.dataset.editing || pg.querySelector('.connection-form'))) {
          drafts.set(page, { view, node: pg.firstElementChild, editing: pg.dataset.editing, scroll: pg.scrollTop });
        } else view?.abort();
        delete pg.dataset.editing;
        if (changed) pg.scrollTop = 0;
        page = params.page = next;
        el.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-current', b.dataset.page === page ? 'page' : 'false'));
        const draft = drafts.get(page);
        if (draft) {
          drafts.delete(page);
          view = draft.view;
          if (draft.editing) pg.dataset.editing = draft.editing;
          pg.replaceChildren(draft.node);
          pg.scrollTop = draft.scroll;
          return;
        }
        view = new AbortController();
        const { signal } = view;
        if (next !== 'model') pg.innerHTML = '<p class="from">正在读取…</p>';
        try {
          await views[page](signal);
          if (!signal.aborted && changed) animate(pg, [{ opacity: .58 }, { opacity: 1 }]);
        } catch (error) {
          if (signal.aborted) return;
          pg.innerHTML = '<div role="alert"></div><div><button class="b2" data-retry>重新读取</button></div>';
          feedback(pg.firstElementChild, error.message, 'bad');
          pg.querySelector('[data-retry]').onclick = () => show(page);
        }
      };
      // A long text edited in place: the box fills the page, save and cancel stay at the bottom.
      const editor = (text, save) => {
        view?.abort();
        view = new AbortController();
        pg.innerHTML = `<div class="long-edit"><textarea data-long>${esc(text)}</textarea>
          <div class="long-acts"><button class="b1" data-long-save>保存</button><button class="b2" data-long-cancel>取消</button></div><div data-note role="status"></div></div>`;
        pg.querySelector('[data-long]').focus();
        pg.dataset.editing = save;
      };
      const views = {
        async model(signal) {
          const mount = document.createElement('div');
          pg.replaceChildren(mount);
          await connectionForm(mount, { api, desktop, models, edit: params.edit, signal });
          if (!signal.aborted) params.edit = undefined;
        },
        ext(signal) { mountResources(pg, { api, desktop, store, nav, signal }); },
        async miku(signal) {
          const [own, profile] = await Promise.all([api('/own-time'), api('/persona')]);
          if (signal.aborted) return;
          persona = profile;
          const levels = [['off', '关'], ['low', '少'], ['normal', '正常']];
          // A restarted window can still be connected to the previous backend.
          const { dailyLimits = { normal: 3, low: 2 }, focusMinutes = 5 } = own;
          pg.innerHTML = `<div class="fld"><div class="help-label"><label>自主活动</label>${helpIcon('自主活动说明',
            `Miku 会自己找感兴趣的事做，比如上网阅读、创作或打磨已有作品。房间和桌宠的陪伴时长合并计算。每天从本地 05:00 起计，「正常」最多 ${dailyLimits.normal} 次，「少」最多 ${dailyLimits.low} 次。每组番茄钟累计专注满 ${focusMinutes} 分钟后也可能开始，计入当天次数。`)}</div>
            <div class="seg" role="radiogroup" aria-label="自主活动">${levels.map(([value, name]) =>
              `<button role="radio" aria-checked="${own.level === value}" data-own-time="${value}">${name}</button>`).join('')}</div>
            <small>使用你的模型，可能产生费用。</small><small data-note class="bad" role="status"></small></div>
            <div class="fld"><div class="fld-head"><label>她的档案</label>
              ${persona.custom ? `<button class="ib" data-reset-persona aria-label="恢复默认档案">${icon('undo')}</button>` : ''}<button class="ib" data-edit-persona aria-label="编辑她的档案">${icon('edit')}</button></div>
              <article class="doc md profile">${markdown(persona.text)}</article>
              ${persona.active ? '' : '<small>改动在下次启动后台时生效。</small>'}</div>`;
        },
        async me(signal) {
          const loaded = await api('/about-you');
          if (signal.aborted) return;
          aboutYou = loaded.text;
          const lines = remembered(aboutYou);
          pg.innerHTML = `<div class="fld"><label>我的头像</label>
            <div class="avatar-row"><button class="avatar-pick" data-pick-avatar aria-label="更换头像"><span class="av you"></span><span class="avatar-tip">更换</span></button>
            ${hasAvatar() ? `<button class="ib" data-clear-avatar aria-label="恢复默认头像">${icon('undo')}</button>` : ''}</div>
            <input type="file" accept="image/*" data-avatar-file hidden><div data-note role="status"></div></div>
            <div class="activity-calendar"></div>
            <div class="fld"><div class="fld-head"><label>她记得的关于你</label>${aboutYou.trim() ? `<button class="ib" data-edit-about aria-label="编辑全部记忆">${icon('edit')}</button>` : ''}</div>
              ${lines.length ? `<ul class="memory-list">${lines.map(line => `<li><span>${esc(line.text)}</span><button class="ib danger" data-forget="${line.at}" aria-label="删除该条记忆">${icon('trash')}</button></li>`).join('')}</ul>`
                : '<p class="from">她还没记下什么。聊得多了，她会记下关于你的事，这里都看得到。</p>'}</div>`;
          activityCalendar(pg.querySelector('.activity-calendar'), { api, focus, signal });
        },
        async pet(signal) {
          const pet=await desktop.pet.settings();
          if (signal.aborted) return;
          pg.innerHTML = `<section class="general-section"><b>Fufu 桌宠</b>
              <label class="sw"><div><b>启用桌宠</b><span>切换到其他应用、最小化或收进托盘时出现。全屏和演示时自动隐藏。</span></div>
                <input type="checkbox" role="switch" class="toggle" data-pet="petEnabled"></label>
              <div class="pet-options" hidden>
                <div class="general-line pet-size">
                  <label class="rng"><span>桌宠大小</span><input type="range" min="50" max="200" step="1" data-pet-scale><span></span></label>
                  <button type="button" class="text-action" data-pet-reset>重置</button>
                </div>
                <div class="pet-stage"><canvas class="pet-sample" tabindex="0" aria-label="试用 Fufu，点击后按键或移动鼠标"></canvas></div>
                <small>在房间窗口内移动鼠标即可试用。摸摸 Fufu，或点一下预览再按键。</small>
                <label class="sw"><div><b>全局键鼠联动</b><span>桌宠显示时，其他应用里的输入也会触发动作，包括输入密码时。只有小键盘上的键会亮起，不保存或上传。</span></div>
                  <input type="checkbox" role="switch" class="toggle" data-pet="petInput"></label>
                <label class="sw"><div><b>气泡显示消息正文</b><span>显示最新一条原文。关闭后只显示信封和未读数。</span></div>
                  <input type="checkbox" role="switch" class="toggle" data-pet="petPreview"></label>
                <small data-pet-error role="status" hidden></small>
              </div>
            </section><div data-note role="status"></div>`;
          const sample=pg.querySelector('.pet-sample'), group=pg.querySelector('.pet-options');
          const controls=pg.querySelectorAll('[data-pet]');
          const note=pg.querySelector('[data-pet-error]');
          const scale=pg.querySelector('[data-pet-scale]');
          const reset=pg.querySelector('[data-pet-reset]');
          function previewSize(value) {
            scale.value=value;
            scale.style.setProperty('--progress', (value-scale.min)*100/(scale.max-scale.min)+'%');
            scale.setAttribute('aria-valuetext',value+'%');
            scale.nextElementSibling.textContent=value+'%';
            sample.style.width=value*100/scale.max+'%';
          }
          const fields={petEnabled:'enabled',petInput:'input',petPreview:'preview'};
          let dispose, current;
          function refresh(next) {
            if (signal.aborted) return;
            current=next;
            previewSize(next.scale);
            for (const control of controls) control.checked=next[fields[control.dataset.pet]];
            group.hidden=!next.enabled;
            note.hidden=!next.unavailable;
            note.textContent=next.unavailable==='guard'
              ? '无法检测全屏状态，桌宠已隐藏。请检查 Python 环境后重新启用桌宠。'
              : next.unavailable ? '全局键鼠联动不可用。仍可摸头和查看来信。' : '';
            if (!next.enabled) { dispose?.(); dispose=undefined; }
            else if (!dispose) void import('../pet/sample.js').then(({petSample})=>{
              if (signal.aborted || next!==current) return;
              dispose=petSample(sample);
            });
          }
          const set=(key,value)=>desktop.prefs.set({[key]:value}).catch(()=>{
            refresh(current);
            feedback(pg.querySelector('[data-note]'),'无法保存桌宠设置。','bad');
          });
          for (const control of controls) control.onchange=()=>set(control.dataset.pet,control.checked);
          scale.oninput=()=>previewSize(scale.valueAsNumber);
          scale.onchange=()=>set('petScale',scale.valueAsNumber);
          reset.onclick=()=>{previewSize(100);set('petScale',100);};
          refresh(pet);
          const unsubscribePet=desktop.pet.onSettings(refresh);
          signal.addEventListener('abort',()=>{unsubscribePet();dispose?.();},{once:true});
        },
        async general(signal) {
          let muteAway;
          signal.addEventListener('abort', desktop.app.onAudio(state => {
            muteAway = state.muteAway;
            const control = pg.querySelector('[data-mute-away]');
            if (control) control.checked = muteAway;
          }), { once: true });
          const [info, prefs] = await Promise.all([desktop.app.info(), desktop.prefs.get()]);
          if (signal.aborted) return;
          muteAway ??= !!prefs.muteAway;
          const volume = Math.round(music.volume() * 100);
          pg.innerHTML = `<section class="general-section"><b>显示</b><div class="settings-actions display-mode"><span>显示模式</span>
              <div class="seg" role="group" aria-label="显示模式"><button data-screen="window">窗口</button><button data-screen="full">全屏</button></div>
              <small>F11</small></div>
            <div class="settings-actions display-mode"><span>渲染分辨率</span>
              <div class="seg" role="group" aria-label="渲染分辨率"><button data-resolution="auto">自动</button><button data-resolution="1080p">1080p</button><button data-resolution="2k">2K</button></div>
              ${helpIcon('渲染分辨率说明', '按窗口实际像素渲染。自动在接近 2K 时提高上限。1080p 和 2K 分别以 1920×1080 和 2560×1440 为上限。')}</div></section>
            <section class="general-section"><b>声音</b>
            <label class="rng"><span>音量</span><input type="range" min="0" max="100" value="${volume}" style="--progress:${volume}%" data-volume><span>${volume}</span></label>
            <label class="sw"><div><b>失去焦点时静音</b><span>最小化或隐藏到托盘时也静音，保留番茄钟提醒</span></div>
              <input type="checkbox" role="switch" class="toggle" data-mute-away ${muteAway ? 'checked' : ''}></label></section>
            <section class="general-section"><div class="general-line"><b>歌单</b>${helpIcon('音乐文件夹说明')}
              <button class="text-action" data-folder>${icon('plus')} 添加歌单</button></div>
              <div data-playlists></div>
              <small data-music-error class="warn" role="status" hidden></small></section>
            <section class="general-section"><b>数据</b>
            <div class="fld"><div class="help-label"><label for="settings-data-folder">数据位置</label>${helpIcon('数据位置说明', '对话、记忆、月笔记和任务记录都存放在这里。')}</div>
              <div class="row settings-path"><input id="settings-data-folder" readonly value="${esc(info.dataDir)}"><button class="ib" data-open-data aria-label="打开数据文件夹">${icon('folder')}</button></div>
              <div class="settings-actions"><button class="b2" data-maintain="backup">备份数据</button>
                ${info.canMove ? '<button class="b2" data-maintain="move">迁移数据</button>' : '<small>位置由 MIKU_HOME 指定</small>'}</div></div>
            <div data-note role="status"></div></section>
            <section class="general-section"><b>使用引导</b>
              <button class="general-link" data-tour>房间引导<span>重新查看 ${icon('back')}</span></button>
              <button class="general-link" data-result-tour>成果引导<span>重新查看 ${icon('back')}</span></button>
              <small role="status" data-tour-status hidden>下次打开任务成果时，会再带你看一遍。</small></section>
            <section class="general-section"><div class="general-line"><b>Days with Miku</b><small>${esc(info.version)}</small></div>
              ${info.update ? '<div class="general-line" data-release></div>' : ''}
              <button class="general-link" data-url="https://github.com/freezinlove/days-with-miku/releases/latest">更新说明${icon('ext')}</button>
              <button class="general-link" data-url="https://github.com/freezinlove/days-with-miku">源代码${icon('ext')}</button></section>`;
          for (const b of pg.querySelectorAll('[data-resolution]'))
            b.setAttribute('aria-pressed', String(b.dataset.resolution === (prefs.resolution ?? 'auto')));
          const mute = pg.querySelector('[data-mute-away]');
          mute.onchange = () => {
            void desktop.prefs.set({ muteAway: mute.checked }).catch(() => {
              if (signal.aborted) return;
              mute.checked = muteAway;
              feedback(pg.querySelector('[data-note]'), '无法保存静音设置，请检查配置目录权限。', 'bad');
            });
          };
          pg.dataset.dir = info.dataDir;
          const modes = pg.querySelectorAll('[data-screen]');
          const displayMode = active => modes.forEach(button =>
            button.setAttribute('aria-pressed', String((button.dataset.screen === 'full') === active)));
          displayMode(info.fullScreen);
          signal.addEventListener('abort', desktop.app.onFullScreen(displayMode), { once: true });
          if (info.update) {
            const root = pg.querySelector('[data-release]');
            renderUpdate(root, info.update);
            const stop = desktop.app.onUpdate(update => renderUpdate(root, update));
            signal.addEventListener('abort', stop, { once: true });
          }
          const list = pg.querySelector('[data-playlists]'), help = pg.querySelector('[aria-label="音乐文件夹说明"]');
          const error = pg.querySelector('[data-music-error]');
          let last;
          const unsubscribe = music.subscribe(({ tracks, playlists, folder, unavailable }) => {
            help.dataset.help = `一个文件夹对应一份歌单，在 CRT 上切换。当前歌单共有 ${tracks.length} 首歌曲。移除歌单不会删除文件。`;
            error.hidden = !unavailable;
            error.textContent = unavailable ? '歌单暂时无法读取。恢复访问后会自动更新。' : '';
            const key = JSON.stringify([folder, playlists]);
            if (key !== last) {
              last = key;
              const focused = document.activeElement?.closest('[data-album]')?.dataset.album;
              list.innerHTML = playlists.map((p,i) => `<div class="album" data-album="${esc(p.folder)}">
                <div class="general-line"><span title="${esc(p.folder)}" class="album-title" aria-current="${p.folder === folder}">${esc(p.name)}</span>
                <small></small><button class="ib" data-album-menu popovertarget="album-actions-${i}" aria-label="管理 ${esc(p.name)}">${icon('dots')}</button></div>
                <div class="menu album-menu" id="album-actions-${i}" popover>
                  <button data-album-open>${icon('folder')}打开文件夹</button>
                  ${p.bundled ? '' : `<button data-rename>${icon('edit')}重命名</button><button data-remove-album>${icon('trash')}移除歌单</button>`}
                </div>
              </div>`).join('');
              if (focused) [...list.children].find(row => row.dataset.album === focused)?.querySelector('[data-album-menu]').focus({preventScroll:true});
              void desktop.music.counts().then(counts => {
                if (signal.aborted || key !== last) return;
                for (const row of list.children) {
                  if (row.dataset.album === folder) continue;
                  const count = counts.find(p => p.folder === row.dataset.album)?.count;
                  row.querySelector('small').textContent = count == null ? '离线' : count + ' 首';
                }
              });
            }
            const active = list.querySelector('[aria-current=true]');
            if (active) active.nextElementSibling.textContent = unavailable ? '离线' : tracks.length + ' 首';
          });
          signal.addEventListener('abort', unsubscribe, { once: true });
        },
      };
      el.onclick = async event => {
        const t = event.target.closest('button'); if (!t || t.disabled || t.hasAttribute('data-help')) return;
        if (t.hasAttribute('data-tour')) return showTour();
        if (t.hasAttribute('data-result-tour')) {
          replayResultTour();
          pg.querySelector('[data-tour-status]').hidden = false;
          return;
        }
        if (t.dataset.page) return t.dataset.page !== page && show(t.dataset.page);
        // A reply that arrives after the user moved to another page must not pull them back.
        const at = view, owner = page, targetPage = t.closest('.long-edit') ?? pg;
        const current = () => !at.signal.aborted && (view === at || drafts.get(owner)?.view === at);
        const saved = () => {
          if (view === at) return show(owner);
          drafts.delete(owner);
          at.abort();
        };
        const note = (text, tone = 'bad') => {
          const target = targetPage.querySelector('[data-note]');
          if (target) feedback(target, text, tone);
        };
        if (t.matches('[data-own-time],[data-long-save],[data-folder],[data-open-data],[data-url],[data-pick-avatar],[data-forget]')) note('', '');
        try {
          if (t.dataset.resolution) {
            await desktop.prefs.set({ resolution: t.dataset.resolution });
            resolution(t.dataset.resolution);
            for (const b of pg.querySelectorAll('[data-resolution]')) b.setAttribute('aria-pressed', String(b === t));
            return;
          }
          const album = t.closest('[data-album]');
          if (album) {
            const folder = album.dataset.album;
            const menu = album.lastElementChild;
            if (t.hasAttribute('data-album-menu')) return;
            if (menu.matches(':popover-open')) menu.hidePopover();
            if (t.hasAttribute('data-album-open')) {
              const error = await desktop.shell.open(folder);
              if (error) note(error);
            }
            else if (t.hasAttribute('data-rename')) {
              const input = document.createElement('input');
              input.className = 'album-name';
              input.setAttribute('aria-label','歌单名称');
              input.value = album.querySelector('.album-title').textContent;
              const label = album.querySelector('.album-title');
              const trigger = album.querySelector('[data-album-menu]');
              label.before(input);
              label.hidden = true;
              const close = () => { input.remove(); label.hidden = false; };
              input.onkeydown = e => {
                if (e.isComposing) return;
                if (e.key === 'Escape') { e.stopPropagation(); input.onblur = null; close(); trigger.focus(); }
                if (e.key === 'Enter') { e.preventDefault(); trigger.focus(); }
              };
              input.onblur = () => {
                close();
                if (input.value.trim() && input.value !== album.querySelector('.album-title').textContent)
                  void desktop.music.edit('rename', folder, input.value).catch(error => note(error.message));
              };
              input.focus(); input.select();
            } else if (t.hasAttribute('data-remove-album')) {
              const selected = music.state().folder === folder;
              await desktop.music.edit('remove', folder);
              if (!current()) return;
              pg.querySelector('[data-folder]').focus();
              note(selected ? '已移除歌单，切回内置歌单。原文件已保留。' : '已移除歌单，原文件已保留。', 'ok');
            }
            return;
          }
          if (t.dataset.screen) {
            if (t.getAttribute('aria-pressed') !== 'true') await desktop.app.setFullScreen(t.dataset.screen === 'full');
            return;
          }
          if (t.dataset.maintain || t.dataset.update) {
            const maintenance = t.dataset.maintain;
            if (maintenance && maintenance !== 'backup' && drafts.size)
              return note('请先保存或取消其他设置页里的编辑草稿。');
            t.disabled = true;
            try {
              note('', '');
              if (maintenance) {
                if (maintenance === 'backup') note('正在准备备份…', '');
                const result = await desktop.app.maintain(maintenance);
                if (current() && !result) note('', '');
                if (result && current()) note(result, 'ok');
              } else await desktop.app.update(t.dataset.update);
            } finally { t.disabled = false; }
            return;
          }
          if (t.dataset.ownTime) {
            const levels = pg.querySelectorAll('[data-own-time]');
            levels.forEach(b => { b.disabled = true; });
            try {
              await api('/own-time', { level: t.dataset.ownTime });
              if (current()) levels.forEach(b => b.setAttribute('aria-checked', String(b === t)));
              return;
            } finally { levels.forEach(b => { b.disabled = false; }); }
          }
          if (t.hasAttribute('data-edit-persona')) return editor(persona.text, 'persona');
          if (t.hasAttribute('data-edit-about')) return editor(aboutYou, 'about');
          if (t.hasAttribute('data-long-cancel')) return show(page);
          if (t.hasAttribute('data-long-save') && pg.dataset.editing === 'persona') {
            const draft = pg.querySelector('[data-long]'), text = draft.value;
            t.disabled = true;
            try { await api('/persona', { text }); }
            finally { t.disabled = false; }
            if (current()) {
              persona.text = text;
              if (draft.value === text) return saved();
              note('已保存提交的内容。草稿还有修改，可以继续保存。', 'ok');
            }
            return;
          }
          if (t.hasAttribute('data-reset-persona')) {
            t.disabled = true;
            try { await api('/persona', { reset: true }); return current() && show('miku'); }
            finally { t.disabled = false; }
          }
          if (t.dataset.forget !== undefined || t.hasAttribute('data-long-save')) {
            const draft = pg.querySelector('[data-long]');
            const expected = aboutYou;
            const text = draft ? draft.value : expected.split(/(?<=\n)/).filter((_, i) => i !== Number(t.dataset.forget)).join('');
            t.disabled = true;
            try {
              await api('/about-you', { text, expected });
            } catch (error) {
              const latest = await api('/about-you').catch(() => null);
              if (!current()) return;
              if (!latest || latest.text === expected) { t.disabled = false; throw error; }
              if (!draft) {
                await show('me');
                if (page === 'me') note('手记有更新，未删除。请在最新内容里重新选择。');
                return;
              }
              aboutYou = latest.text;
              if (!targetPage.querySelector('[data-latest]')) draft.insertAdjacentHTML('beforebegin',
                '<label>最新内容（只读）</label><textarea data-latest readonly></textarea><label>你的草稿</label>');
              targetPage.querySelector('[data-latest]').value = aboutYou;
              note('手记有更新。已保留草稿，请核对并修改后再保存。');
              draft.addEventListener('input', () => { t.disabled = false; }, { once: true });
              draft.focus();
              return;
            }
            if (!current()) return;
            if (draft && draft.value !== text) { aboutYou = text; t.disabled = false; return; }
            return saved();
          }
          if (t.hasAttribute('data-folder')) {
            t.disabled = true;
            try { return await desktop.music.choose(); }
            finally { t.disabled = false; }
          }
          if (t.hasAttribute('data-pick-avatar')) return pg.querySelector('[data-avatar-file]').click();
          if (t.hasAttribute('data-clear-avatar')) { clearAvatar(); return show('me'); }
          if (t.hasAttribute('data-open-data')) return await desktop.shell.open(pg.dataset.dir);
          if (t.dataset.url) return await desktop.shell.open(t.dataset.url);
        } catch (error) {
          if (!current()) return;
          note(error.message);
        }
      };
      el.onchange = event => {
        if (event.target.matches('[data-avatar-file]')) {
          const file = event.target.files?.[0];
          const { signal } = view;
          event.target.value = '';
          if (file) void setAvatar(file).then(() => { if (!signal.aborted) void show('me'); }, error => {
            if (!signal.aborted) feedback(pg.querySelector('[data-note]'), '这张图片读不了：' + error.message, 'bad');
          });
        }
      };
      el.oninput = event => {
        if (event.target.matches('[data-volume]')) {
          const value = +event.target.value / 100;
          event.target.style.setProperty('--progress', event.target.value + '%');
          event.target.nextElementSibling.textContent = event.target.value;
          music.setVolume(value);
        }
      };

      // What she remembers can change while the page is open; an open editor is left alone.
      const unsubscribe = store.subscribe((_state, events = []) => {
        if (page === 'me' && !pg.querySelector('[data-long]') && events.some(event => event.type === 'about-you')) void show('me');
      });
      void show(page);
      return () => {
        view?.abort();
        for (const draft of drafts.values()) draft.view.abort();
        drafts.clear();
        unsubscribe();
        el.onclick = el.oninput = el.onchange = null;
      };
    },
  };
}
