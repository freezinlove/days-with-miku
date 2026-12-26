// Settings keep the same categories and detail pages at both panel widths.
import { escapeHtml as esc, markdown } from './markdown.js';
import { animate } from './motion.js';
import { feedback } from './settings-feedback.js';
import { header, icon } from './panel.js';
import { connectionForm } from './connections.js';
import { mountResources } from './resources.js';
import { replayResultTour } from './result-tour.js';
import { clearAvatar, hasAvatar, setAvatar } from './avatar.js';
import { activityCalendar } from './activity.js';
import { neteaseSettings } from './netease.js';
import { helpIcon } from './tooltips.js';

const memoryLimit = 1500;
const normalized = text => text.replace(/\r\n?/g, '\n');
const restartHint = '<small>改动在后台重启后生效。可从系统托盘退出，再打开应用。</small>';
// Preserve original offsets for deletion, including blank lines and Markdown headings.
const remembered = text => text.split(/\r?\n/).map((line, at) => ({
  at, text:line.trim().replace(/^[-*•]\s+/, ''),
})).filter(line => line.text && !/^#{1,6}\s/.test(line.text));

function confirmChange(title, detail, action, stay) {
  if (document.querySelector('.settings-confirm[open]')) return Promise.resolve(false);
  const dialog = document.createElement('dialog');
  dialog.className = 'settings-confirm';
  dialog.setAttribute('aria-labelledby', 'settings-confirm-title');
  dialog.setAttribute('aria-describedby', 'settings-confirm-detail');
  dialog.innerHTML = `<form method="dialog"><h3 id="settings-confirm-title">${esc(title)}</h3>
    <p id="settings-confirm-detail">${esc(detail)}</p>
    <div class="connection-actions"><button class="b2" value="stay" autofocus>${esc(stay)}</button>
      <button class="b1" value="discard">${esc(action)}</button></div></form>`;
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.onclose = () => { dialog.remove(); resolve(dialog.returnValue === 'discard'); };
    dialog.showModal();
  });
}

export function settingsPanel({ api, desktop, updates, music, models, store, focus, resolution, showTour }) {
  const pages = [
    ['general', '画面与声音', 'tv'], ['playlists', '歌单', 'music-note'], ['miku', 'Miku', 'heart'],
    ...(desktop.pet.supported ? [['pet', 'fufu', 'smile']] : []), ['me', '我', 'person'],
    ['model', '模型', 'box'], ['ext', '工具与扩展', 'plug'],
    ['data', '数据管理', 'folder'], ['help', '帮助与更新', 'info'],
  ];
  const details = {
    profile: ['miku', '她的档案'],
    memory: ['me', '管理记忆'],
  };
  // A resource detail temporarily replaces the settings panel. Keep drafts only
  // for this visit, including provider forms that hold unsaved credentials.
  const drafts = new Map();
  let active;
  const section = key => details[key]?.[0] ?? key;
  const label = key => pages.find(p => p[0] === key)?.[1];
  const dirtySections = () => {
    const keys = new Set(Array.from(drafts.keys(), section));
    const current = active?.dirtySection();
    if (current) keys.add(current);
    return keys;
  };
  const hasDraft = () => drafts.size > 0 || !!active?.dirtySection();
  function discard(key) {
    drafts.get(key)?.view.abort();
    drafts.delete(key);
  }
  return {
    hasDraft,
    confirmLeave() {
      const dirty = dirtySections();
      if (!dirty.size) return true;
      const names = pages.filter(([key]) => dirty.has(key)).map(([,name]) => name);
      return confirmChange('放弃未保存的更改？', `离开设置会丢失${names.map(name => '「' + name + '」').join('、')}里的草稿。`, '放弃更改', '继续编辑');
    },
    back: () => active?.back(),
    dispose() {
      for (const draft of drafts.values()) draft.view.abort();
      drafts.clear();
    },
    render(el, params, nav) {
      el.innerHTML = header({ title:'设置', back:true, settings:true }) + `<div class="set">
        <nav aria-label="设置分类">${pages.map(([key, name, glyph]) =>
          `<button data-page="${key}">${icon(glyph)}${name}<i class="draft-dot" aria-hidden="true"></i>${icon('back')}</button>`).join('')}</nav>
        <div class="pg" hidden></div></div>`;
      const layout = el.querySelector('.set'), menu = layout.querySelector('nav'), pg = layout.querySelector('.pg');
      const title = el.querySelector('.wh .tb b'), up = el.querySelector('[data-nav=back]');
      const positions = params.positions ??= new Map();
      let compact = true, page = '', view, record;
      let undo, undoTimer, changingMemory = false;
      function clearUndo() {
        clearTimeout(undoTimer);
        undo = undefined;
        pg.querySelector('.memory-undo')?.remove();
      }
      const itemFor = key => menu.querySelector(`[data-page="${key}"]`);
      const editing = () => pg.dataset.editing
        ? pg.querySelector('[data-long]').value !== normalized(record.text)
        : page === 'model' && !!record?.step?.changed?.();
      const dirtySection = () => editing() ? section(page) : '';
      function syncDrafts() {
        const sections = dirtySections();
        for (const button of menu.children) {
          const key = button.dataset.page;
          const dirty = sections.has(key);
          if (dirty === button.hasAttribute('data-draft')) continue;
          button.toggleAttribute('data-draft', dirty);
          if (dirty) button.setAttribute('aria-label', label(key) + '，有草稿');
          else button.removeAttribute('aria-label');
        }
      }
      function syncNavigation() {
        const owner = section(page);
        const step = record?.step;
        syncDrafts();
        layout.classList.toggle('compact', compact);
        menu.hidden = compact && !!page;
        pg.hidden = !page;
        up.hidden = !page || (!compact && !details[page] && !step);
        up.setAttribute('aria-label', step ? (page === 'playlists' ? '返回歌单' : '返回模型设置') : details[page] ? '返回' + label(owner) : '返回设置');
        title.title = title.textContent = step ? step.title : details[page]?.[1] ?? (compact && page ? label(page) : '设置');
        for (const button of menu.children) {
          button.setAttribute('aria-current', button.dataset.page === owner ? 'page' : 'false');
        }
      }
      const show = async (next, modelHome = false) => {
        const previous = page;
        const changed = previous !== next;
        if (changed) clearUndo();
        if (changed && previous && !pg.dataset.editing) positions.set(previous, pg.scrollTop);
        if ((changed || modelHome) && editing()) {
          drafts.set(previous, { view, node:pg.firstElementChild, editing:pg.dataset.editing, record });
        } else view?.abort();
        record = undefined;
        delete pg.dataset.editing;
        delete pg.dataset.dir;
        page = params.page = next;
        syncNavigation();
        if (!page) {
          view = undefined;
          pg.replaceChildren();
          itemFor(previous)?.focus();
          return;
        }
        if (changed && !up.hidden) up.focus({ preventScroll:true });
        const draft = !modelHome && drafts.get(page);
        if (draft) {
          drafts.delete(page);
          ({ view, record } = draft);
          if (draft.editing) pg.dataset.editing = draft.editing;
          pg.replaceChildren(draft.node);
          syncNavigation();
          pg.scrollTop = positions.get(page) ?? 0;
          return;
        }
        view = new AbortController();
        const { signal } = view;
        if (next !== 'model') pg.innerHTML = '<p class="from">正在读取…</p>';
        try {
          await views[page](signal);
          if (signal.aborted) return;
          pg.scrollTop = positions.get(page) ?? 0;
          if (details[previous]?.[0] === page) pg.querySelector(`[data-detail="${previous}"]`)?.focus({preventScroll:true});
          if (changed && previous) animate(pg, [{ opacity:.58 }, { opacity:1 }]);
        } catch (error) {
          if (signal.aborted) return;
          pg.innerHTML = '<div role="alert"></div><div><button class="b2" data-retry>重新读取</button></div>';
          feedback(pg.firstElementChild, error.message, 'bad');
          pg.querySelector('[data-retry]').onclick = () => show(page);
        }
      };
      const back = () => {
        if (record?.step) {
          if (pg.querySelector('form[inert]')) return true;
          if (page === 'model' && editing()) void show('model', true);
          else record.step.goBack();
        } else if (details[page]) void show(section(page));
        else if (page && compact) void show('');
        else return false;
        return true;
      };
      const resize = new ResizeObserver(([entry]) => {
        const narrow = entry.contentRect.width < 570;
        if (compact === narrow) return;
        compact = narrow;
        if (!compact && !page) void show('general');
        else syncNavigation();
      });
      resize.observe(layout);
      const detailLink = (key, value = '') => `<button class="general-link" data-detail="${key}">
        ${details[key][1]}<span><span>${value}</span>${icon('back')}</span></button>`;
      // A long text edited in place: the box fills the page, save and cancel stay at the bottom.
      const editor = (text, save) => {
        clearUndo();
        positions.set(page, pg.scrollTop);
        view?.abort();
        view = new AbortController();
        const memory = save === 'about';
        pg.innerHTML = `<div class="long-edit">
          ${memory ? '<small>每行一条，可直接输入文字。</small>' : ''}
          <textarea data-long aria-label="${memory ? '编辑记忆' : '编辑她的档案'}"></textarea>
          <div class="long-acts"><button class="b1" data-long-save>保存</button><button class="b2" data-long-cancel>取消</button>
            ${memory ? '<span data-count></span>' : ''}</div><div data-note role="status"></div></div>`;
        pg.dataset.editing = save;
        const field = pg.querySelector('[data-long]');
        field.value = text;
        if (memory) {
          const count = pg.querySelector('[data-count]'), button = pg.querySelector('[data-long-save]');
          field.oninput = () => {
            const length = Array.from(field.value).length;
            count.textContent = length + ' / ' + memoryLimit;
            count.classList.toggle('bad', length > memoryLimit);
            field.setAttribute('aria-invalid', String(length > memoryLimit));
            button.disabled = length > memoryLimit || button.hasAttribute('aria-busy');
          };
          field.oninput();
        }
        field.focus();
      };
      const views = {
        async model(signal) {
          const mount = document.createElement('div');
          pg.replaceChildren(mount);
          const model = record = {};
          const onStep = (title, goBack, changed, id) => {
            if (signal.aborted) return;
            model.step = goBack && { title, goBack, changed, id };
            if (!goBack && drafts.get('model')?.record === model) discard('model');
            active?.syncNavigation();
          };
          await connectionForm(mount, { api, desktop, models, edit:params.edit, signal, onStep,
            onDraft: () => active?.syncDrafts() });
          const parked = drafts.get('model');
          if (!signal.aborted && parked) {
            const form = parked.record.step;
            const resume = document.createElement('button');
            resume.className = 'general-link resume-provider';
            resume.innerHTML = `<b>继续编辑</b><span>${esc(form.title)}${icon('back')}</span>`;
            resume.onclick = () => show('model');
            mount.prepend(resume);
            mount.addEventListener('click', async event => {
              const button = event.target.closest('[data-add-provider],[data-provider-edit],[data-provider-delete]');
              if (!button || !drafts.has('model')) return;
              event.stopPropagation();
              if (form.id === button.dataset.providerEdit && !button.hasAttribute('data-provider-delete')) return show('model');
              if (await confirmChange('放弃服务商草稿？', `继续操作会丢失「${form.title}」的未保存更改。`, '放弃更改', '返回') && !signal.aborted) {
                discard('model');
                resume.remove();
                syncDrafts();
                button.click();
              }
            }, {capture:true, signal});
          }
          if (!signal.aborted) params.edit = undefined;
        },
        ext(signal) { return mountResources(pg, { api, desktop, store, nav, signal }); },
        async miku(signal) {
          const [own, profile] = await Promise.all([api('/own-time'), api('/persona')]);
          if (signal.aborted) return;
          const levels = [['off','关'], ['low','少'], ['normal','正常']];
          const { dailyLimits = { normal:3, low:2 }, focusMinutes = 5 } = own;
          pg.innerHTML = `<section class="general-section"><b>陪伴</b>
            <div class="setting-row"><div class="help-label">自主活动${helpIcon('自主活动说明',
              `Miku 会自己阅读、创作或打磨已有作品。房间和 fufu 的陪伴时长合并计算。每天从本地 05:00 起计，「正常」最多 ${dailyLimits.normal} 次，「少」最多 ${dailyLimits.low} 次。每组番茄钟累计专注满 ${focusMinutes} 分钟后也可能开始，计入当天次数。`)}</div>
              <div class="seg" role="radiogroup" aria-label="自主活动">${levels.map(([value, name]) =>
                `<button role="radio" aria-checked="${own.level === value}" data-own-time="${value}">${name}</button>`).join('')}</div></div>
            <small>使用你的模型，可能产生费用。</small><div data-note role="status"></div></section>
            <section class="general-section"><b>人格</b>
              ${detailLink('profile', drafts.has('profile') ? '有草稿' : profile.custom ? '自定义' : '默认')}
              ${profile.active ? '' : restartHint}</section>`;
        },
        async profile(signal) {
          const profile = await api('/persona');
          if (signal.aborted) return;
          record = profile;
          pg.innerHTML = `<div class="general-line"><b>${profile.custom ? '自定义档案' : '默认档案'}</b>
            ${profile.custom ? `<button class="ib" data-reset-persona aria-label="恢复默认档案">${icon('undo')}</button>` : ''}
            <button class="b2" data-edit-persona aria-label="编辑她的档案">${icon('edit')}编辑</button></div>
            ${profile.active ? '' : restartHint}
            <div data-note role="status"></div><article class="doc md profile">${markdown(profile.text)}</article>`;
        },
        me(signal) {
          pg.innerHTML = `<section class="general-section"><b>个人资料</b>
            <div class="setting-row">我的头像<div class="avatar-row">
              ${hasAvatar() ? `<button class="ib" data-clear-avatar aria-label="恢复默认头像">${icon('undo')}</button>` : ''}
              <button class="avatar-pick" data-pick-avatar aria-label="更换头像"><span class="av you"></span><span class="avatar-tip">更换</span></button>
            </div></div>
            <input type="file" accept="image/*" data-avatar-file hidden><div data-note role="status"></div></section>
            <section class="general-section"><div class="activity-calendar"></div></section>
            <section class="general-section"><b>个人记忆</b>
              ${detailLink('memory', drafts.has('memory') ? '有草稿' : '')}</section>`;
          activityCalendar(pg.querySelector('.activity-calendar'), { api, focus, signal });
          if (!drafts.has('memory')) {
            const count = pg.querySelector('[data-detail=memory] span span');
            void api('/about-you').then(({text}) => {
              if (!signal.aborted) count.textContent = remembered(text).length + ' 条';
            }).catch(() => {}); // Keep the entry usable if its summary is unavailable.
          }
        },
        async memory(signal) {
          const loaded = await api('/about-you');
          if (signal.aborted) return;
          record = { text:loaded.text };
          const lines = remembered(record.text);
          pg.innerHTML = `<div class="general-line"><b>她记得的关于你</b>
              <button class="b2" data-edit-about aria-label="${lines.length ? '编辑全部记忆' : '添加记忆'}">
                ${lines.length ? icon('edit') + '编辑' : icon('plus') + '添加记忆'}</button></div>
            <div data-note role="status"></div>
            ${lines.length ? `<ul class="memory-list">${lines.map(line => `<li><span>${esc(line.text)}</span><button class="ib danger" data-forget="${line.at}" aria-label="删除该条记忆">${icon('trash')}</button></li>`).join('')}</ul>`
              : '<p class="from">还没有记忆。可以写下希望 Miku 记住的偏好。</p>'}`;
          if (undo && undo.after === record.text) {
            pg.insertAdjacentHTML('afterbegin', '<div class="memory-undo" role="status">已删除一条记忆<button class="b2" data-undo-memory>撤销</button></div>');
          } else clearUndo();
        },
        async pet(signal) {
          const pet=await desktop.pet.settings();
          if (signal.aborted) return;
          pg.innerHTML = `<section class="general-section"><b>显示</b>
            <label class="sw"><div><b>启用 fufu</b><span>切出房间时出现，全屏时也保持置顶。</span></div>
              <input type="checkbox" role="switch" class="toggle" data-pet="petEnabled"></label>
            <div data-note role="status"></div></section>
            <div class="pet-options" hidden>
              <section class="general-section"><b>大小与预览</b>
                <div class="general-line pet-size">
                  <label class="rng"><span>大小</span><input type="range" min="50" max="200" step="1" data-pet-scale><span></span></label>
                  <button type="button" class="text-action" data-pet-reset>重置</button>
                </div>
                <div class="pet-stage"><canvas class="pet-sample" tabindex="0" aria-label="试用 fufu，点击后按键或移动鼠标"></canvas></div>
                <small>摸摸 fufu，或点一下预览再按键。</small>
              </section>
              <section class="general-section"><b>互动与消息</b>
                <label class="sw"><div><b>全局键鼠联动</b><span>fufu 可见时，其他应用的输入也会触发动作，包括输入密码时。只有小键盘上的键会亮起，不保存或上传输入。</span></div>
                  <input type="checkbox" role="switch" class="toggle" data-pet="petInput"></label>
                <label class="sw"><div><b>气泡显示消息正文</b><span>关闭后只显示信封和未读数。</span></div>
                  <input type="checkbox" role="switch" class="toggle" data-pet="petPreview"></label>
                <small data-pet-error role="status" hidden></small>
              </section>
            </div>`;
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
            note.textContent=next.unavailable==='window'
              ? 'fufu 暂时无法显示，请稍后重新启用。'
              : next.unavailable ? '全局键鼠联动不可用。仍可摸头和查看来信。' : '';
            if (!next.enabled) { dispose?.(); dispose=undefined; }
            else if (!dispose) void import('../pet/sample.js').then(({petSample})=>{
              if (signal.aborted || next!==current) return;
              dispose=petSample(sample);
            });
          }
          const set=(key,value)=>desktop.prefs.set({[key]:value}).catch(()=>{
            if (signal.aborted) return;
            refresh(current);
            feedback(pg.querySelector('[data-note]'),'无法保存 fufu 设置。','bad');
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
          pg.innerHTML = `<section class="general-section"><b>画面</b>
            <div class="setting-row"><div class="help-label">显示模式<kbd>F11</kbd></div>
              <div class="seg" role="group" aria-label="显示模式"><button data-screen="window">窗口</button><button data-screen="full">全屏</button></div></div>
            <div class="setting-row"><div class="help-label">渲染分辨率${helpIcon('渲染分辨率说明', '按窗口实际像素渲染。自动在接近 2K 时提高上限。1080p 和 2K 分别以 1920×1080 和 2560×1440 为上限。')}</div>
              <div class="seg" role="group" aria-label="渲染分辨率"><button data-resolution="auto">自动</button><button data-resolution="1080p">1080p</button><button data-resolution="2k">2K</button></div></div>
          </section>
          <section class="general-section"><b>声音</b>
            <label class="rng"><span>音量</span><input type="range" min="0" max="100" value="${volume}" style="--progress:${volume}%" data-volume><span>${volume}%</span></label>
            <label class="sw"><div><b>失去焦点时静音</b><span>最小化或隐藏到托盘时也静音，保留番茄钟提醒。</span></div>
              <input type="checkbox" role="switch" class="toggle" data-mute-away ${muteAway ? 'checked' : ''}></label>
          </section><div data-note role="status"></div>`;
          for (const b of pg.querySelectorAll('[data-resolution]'))
            b.setAttribute('aria-pressed', String(b.dataset.resolution === (prefs.resolution ?? 'auto')));
          const slider = pg.querySelector('[data-volume]');
          let pendingVolume, previewing = false;
          function showVolume(control, percent) {
            control.value = percent;
            control.style.setProperty('--progress', percent + '%');
            control.nextElementSibling.textContent = percent + '%';
          }
          function commitVolume() {
            clearTimeout(pendingVolume);
            pendingVolume = undefined;
            previewing = false;
            void music.saveVolume().catch(() => {
              const current = el.querySelector('.set [data-volume]');
              if (!current) return;
              showVolume(current, Math.round(music.volume() * 100));
              feedback(current.closest('.pg').querySelector('[data-note]'), '音量未能保存，已恢复上次的音量。', 'bad');
            });
          }
          slider.oninput = () => {
            clearTimeout(pendingVolume);
            if (!previewing) feedback(pg.querySelector('[data-note]'), '');
            previewing = true;
            showVolume(slider, slider.valueAsNumber);
            music.setVolume(slider.valueAsNumber / 100);
          };
          // Dragging commits on release. Combine consecutive keyboard steps.
          slider.onchange = () => {
            clearTimeout(pendingVolume);
            pendingVolume = setTimeout(commitVolume, 250);
          };
          signal.addEventListener('abort', () => { if (previewing) commitVolume(); }, {once:true});
          const mute = pg.querySelector('[data-mute-away]');
          mute.onchange = () => {
            void desktop.prefs.set({ muteAway: mute.checked }).catch(() => {
              if (signal.aborted) return;
              mute.checked = muteAway;
              feedback(pg.querySelector('[data-note]'), '无法保存静音设置，请检查配置目录权限。', 'bad');
            });
          };
          const modes = pg.querySelectorAll('[data-screen]');
          const displayMode = active => modes.forEach(button =>
            button.setAttribute('aria-pressed', String((button.dataset.screen === 'full') === active)));
          displayMode(info.fullScreen);
          signal.addEventListener('abort', desktop.app.onFullScreen(displayMode), { once: true });
        },
        async data(signal) {
          const info = await desktop.app.info();
          if (signal.aborted) return;
          pg.dataset.dir = info.dataDir;
          pg.innerHTML = `<section class="general-section"><b>本地数据</b>
            <div class="fld"><div class="help-label"><label for="settings-data-folder">数据位置</label>${helpIcon('数据位置说明', '对话、记忆、月笔记和任务记录都存放在这里。')}</div>
              <div class="row settings-path"><input id="settings-data-folder" readonly value="${esc(info.dataDir)}"><button class="ib" data-open-data aria-label="打开数据文件夹">${icon('folder')}</button></div></div>
          </section>
          <section class="general-section"><b>备份与迁移</b>
            <div class="setting-row">备份数据<button class="b2" data-maintain="backup">备份</button></div>
            ${info.canMove ? '<div class="setting-row">迁移数据<button class="b2" data-maintain="move">迁移</button></div>' : '<small>数据位置由 MIKU_HOME 指定。</small>'}
            <div data-note role="status"></div></section>`;
        },
        async help(signal) {
          const info = await desktop.app.info();
          if (signal.aborted) return;
          pg.innerHTML = `<section class="general-section"><b>版本与更新</b>
            <div class="setting-row">Days with Miku<small>${esc(info.version)}</small></div>
            ${info.update ? '<div class="general-line" data-release></div>' : ''}
            <button class="general-link" data-url="https://github.com/freezinlove/days-with-miku/releases/latest">GitHub 下载与更新说明${icon('ext')}</button>
            <button class="general-link" data-url="https://cnb.cool/freezinlove/days-with-miku/-/releases/tag/stable">国内备用下载${icon('ext')}</button>
            <button class="general-link" data-url="https://github.com/freezinlove/days-with-miku">源代码${icon('ext')}</button>
          </section>
          <section class="general-section"><b>使用引导</b>
            <button class="general-link" data-tour>房间引导<span>重新查看 ${icon('back')}</span></button>
            <button class="general-link" data-result-tour>成果引导<span>重新查看 ${icon('back')}</span></button>
            <small role="status" data-tour-status hidden>下次打开任务成果时，会再带你看一遍。</small>
          </section><div data-note role="status"></div>`;
          if (info.update) updates(pg.querySelector('[data-release]'), signal);
        },
        playlists(signal) {
          pg.innerHTML = `<section class="general-section music-prefs">
              <div class="setting-row"><span>网易云音乐</span><div class="music-account"><small data-account></small>
                <button class="b2" data-login>扫码登录</button><button class="b2" data-logout hidden>退出登录</button></div></div>
              <div class="setting-row"><span>播放模式</span>
                <div class="seg" role="group" aria-label="播放模式"><button data-playback-mode="order">顺序</button><button data-playback-mode="shuffle">随机</button><button data-playback-mode="repeat">单曲</button></div>
              </div>
            </section>
            <section class="general-section music-shelf">
              <div class="general-line"><b>我的歌单</b>${helpIcon('音乐文件夹说明')}
                <button class="b2" data-add-menu popovertarget="album-add">${icon('plus')}添加歌单</button></div>
              <div class="menu album-menu" id="album-add" popover>
                <button data-library>${icon('music-note')}从网易云选择</button>
                <button data-share>${icon('copy')}粘贴歌单链接</button>
                <button data-folder>${icon('folder')}本地文件夹</button>
              </div>
              <div data-playlists></div>
              <small data-music-error class="warn" role="status" hidden></small>
              <div data-note role="status"></div></section>`;
          const library = record = {};
          neteaseSettings(pg, desktop.music, music, signal, step => {
            library.step = step;
            syncNavigation();
          });
          for (const button of pg.querySelectorAll('[data-playback-mode]'))
            button.setAttribute('aria-pressed', String(button.dataset.playbackMode === music.state().playbackMode));
          const list = pg.querySelector('[data-playlists]'), help = pg.querySelector('[aria-label="音乐文件夹说明"]');
          const error = pg.querySelector('[data-music-error]');
          let last;
          const unsubscribe = music.subscribe(({ tracks, playlists, folder, unavailable }) => {
            help.dataset.help = `点名称播放，也可在 CRT 上切换。当前歌单共有 ${tracks.length} 首歌曲。移除只影响本机列表。`;
            error.hidden = !unavailable;
            error.textContent = unavailable ? '歌单暂时无法读取。恢复访问后会自动更新。' : '';
            const key = JSON.stringify([folder, playlists]);
            if (key !== last) {
              last = key;
              const focused = document.activeElement?.closest('[data-album]')?.dataset.album;
              const focusControl = document.activeElement?.matches('[data-select-album]') ? '[data-select-album]' : '[data-album-menu]';
              list.innerHTML = playlists.map((p,i) => `<div class="album" data-album="${esc(p.folder)}">
                <div class="album-row"><button data-select-album title="${esc(p.source ? p.name : p.folder)}" class="album-choice" aria-current="${p.folder === folder}">
                  <span class="album-copy"><span class="album-title">${esc(p.name)}</span>
                    <small>${p.bundled ? '内置' : p.source === 'netease' ? '网易云' : '本地'} · <span data-count>…</span></small>
                  </span><span class="album-play">${p.folder === folder ? icon('check') + '当前' : icon('play') + '播放'}</span>
                </button><button class="ib" data-album-menu popovertarget="album-actions-${i}" aria-label="管理 ${esc(p.name)}">${icon('dots')}</button></div>
                <div class="menu album-menu" id="album-actions-${i}" popover>
                  ${p.source === 'netease' ? `<button data-refresh-album>${icon('refresh')}刷新歌单</button>` :
                    `<button data-album-open>${icon('folder')}打开文件夹</button>`}
                  ${p.bundled ? '' : `<button data-rename>${icon('edit')}重命名</button><button data-remove-album>${icon('trash')}移除歌单</button>`}
                </div>
              </div>`).join('');
              if (focused) [...list.children].find(row => row.dataset.album === focused)?.querySelector(focusControl).focus({preventScroll:true});
              void desktop.music.counts().then(counts => {
                if (signal.aborted || key !== last) return;
                for (const row of list.children) {
                  if (row.dataset.album === folder) continue;
                  const count = counts.find(p => p.folder === row.dataset.album)?.count;
                  row.querySelector('[data-count]').textContent = count == null ? '离线' : count + ' 首';
                }
              });
            }
            const active = list.querySelector('[data-select-album][aria-current=true]');
            if (active) active.querySelector('[data-count]').textContent = unavailable ? '离线' : tracks.length + ' 首';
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
        if (t.dataset.page) {
          const next = t.dataset.page;
          if (next === 'playlists' && page === next && record?.step) return back();
          const draft = [...drafts.keys()].find(key => section(key) === next);
          return next !== page && show(draft ?? next);
        }
        if (t.dataset.detail) return show(t.dataset.detail);
        // A reply that arrives after the user moved to another page must not pull them back.
        const at = view, owner = page, targetPage = t.closest('.long-edit') ?? pg;
        // Only a retained draft keeps its signal alive across navigation.
        const current = () => !at.signal.aborted;
        const saved = () => {
          if (drafts.delete(owner)) at.abort();
          return active?.refreshSaved(owner);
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
            for (const b of pg.querySelectorAll('[data-resolution]'))
              b.setAttribute('aria-pressed', String(b.dataset.resolution === t.dataset.resolution));
            return;
          }
          if (t.dataset.playbackMode) {
            await music.setMode(t.dataset.playbackMode);
            if (current()) for (const b of pg.querySelectorAll('[data-playback-mode]'))
              b.setAttribute('aria-pressed', String(b === t));
            return;
          }
          const album = t.closest('[data-album]');
          if (album) {
            const folder = album.dataset.album;
            const menu = album.lastElementChild;
            if (t.hasAttribute('data-album-menu')) return;
            if (menu.matches(':popover-open')) menu.hidePopover();
            if (t.hasAttribute('data-select-album')) {
              await desktop.music.edit('select', folder);
              await music.reload();
              const state = music.state();
              if (state.folder === folder && state.index >= 0 && !state.playing && !state.pending) void music.play(state.index);
            }
            else if (t.hasAttribute('data-refresh-album')) {
              note('正在刷新歌单…','');
              await desktop.music.edit('refresh', folder);
              if (current()) note('歌单已更新。', '');
            }
            else if (t.hasAttribute('data-album-open')) {
              const error = await desktop.shell.open(folder);
              if (error) note(error);
            }
            else if (t.hasAttribute('data-rename')) {
              const input = document.createElement('input');
              input.className = 'album-name';
              input.setAttribute('aria-label','歌单名称');
              input.value = album.querySelector('.album-title').textContent;
              const label = album.querySelector('[data-select-album]');
              const trigger = album.querySelector('[data-album-menu]');
              label.before(input);
              label.hidden = true;
              const finish = save => {
                input.onblur = null;
                input.remove();
                label.hidden = false;
                if (save && input.value.trim() && input.value !== label.querySelector('.album-title').textContent)
                  void desktop.music.edit('rename', folder, input.value).catch(error => { if (current()) note(error.message); });
              };
              input.onkeydown = e => {
                if (e.isComposing || !['Enter','Escape'].includes(e.key)) return;
                e.preventDefault();
                e.stopPropagation();
                finish(e.key === 'Enter');
                trigger.focus();
              };
              input.onblur = () => finish(true);
              input.focus(); input.select();
            } else if (t.hasAttribute('data-remove-album')) {
              const selected = music.state().folder === folder;
              await desktop.music.edit('remove', folder);
              if (!current()) return;
              pg.querySelector('[data-add-menu]').focus();
              note((selected ? '已移除歌单，切回内置歌单。' : '已移除歌单。') +
                (folder.startsWith('netease:') ? '云端歌单已保留。' : '原文件已保留。'), '');
            }
            return;
          }
          if (t.dataset.screen) {
            if (t.getAttribute('aria-pressed') !== 'true') await desktop.app.setFullScreen(t.dataset.screen === 'full');
            return;
          }
          if (t.dataset.maintain) {
            const maintenance = t.dataset.maintain;
            if (maintenance !== 'backup' && drafts.size)
              return note('请先保存或取消其他设置页里的编辑草稿。');
            t.disabled = true;
            try {
              note('', '');
              if (maintenance === 'backup') note('正在准备备份…', '');
              const result = await desktop.app.maintain(maintenance);
              if (current()) note(result || '', result ? 'ok' : '');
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
          if (t.hasAttribute('data-edit-persona')) return editor(record.text, 'persona');
          if (t.hasAttribute('data-edit-about')) return editor(record.text, 'about');
          if (t.hasAttribute('data-long-cancel')) return show(page);
          if (t.hasAttribute('data-long-save') && !editing()) return show(page);
          if (t.hasAttribute('data-long-save') && pg.dataset.editing === 'persona') {
            const draft = pg.querySelector('[data-long]'), text = draft.value;
            t.disabled = true;
            const profile = record;
            try { await api('/persona', { text }); }
            finally { t.disabled = false; }
            if (current()) {
              if (draft.value === text) return saved();
              profile.text = text;
              active?.syncDrafts();
              note('已保存提交的内容。草稿还有修改，可以继续保存。', 'ok');
            }
            return;
          }
          if (t.hasAttribute('data-reset-persona')) {
            t.disabled = true;
            try {
              if (!await confirmChange('恢复默认档案？', '当前自定义档案将被删除，无法撤销。', '恢复默认档案', '取消') || !current()) return;
              await api('/persona', { reset:true });
              if (current()) return show('profile');
            }
            finally { t.disabled = false; }
          }
          if (t.hasAttribute('data-forget') || t.hasAttribute('data-undo-memory')) {
            if (changingMemory) return;
            const restoring = t.hasAttribute('data-undo-memory');
            if (restoring && !undo) return;
            const expected = record.text;
            const text = restoring ? undo.before : expected.split(/(?<=\n)/).filter((_, i) => i !== Number(t.dataset.forget)).join('');
            changingMemory = true;
            t.disabled = true;
            positions.set('memory', pg.scrollTop);
            try {
              await api('/about-you', { text, expected });
              if (!current()) return;
              clearUndo();
              if (!restoring) {
                undo = { before:expected, after:text };
                undoTimer = setTimeout(clearUndo, 6000);
              }
              return show('memory');
            } catch (error) {
              const latest = await api('/about-you').catch(() => null);
              if (!current()) return;
              if (!latest || latest.text === expected) throw error;
              clearUndo();
              await show('memory');
              if (page === 'memory') note(restoring ? '记忆已更新，未覆盖新内容。' : '记忆已更新，未删除。请重新选择。');
            } finally { changingMemory = false; t.disabled = false; }
            return;
          }
          if (t.hasAttribute('data-long-save')) {
            const draft = pg.querySelector('[data-long]');
            const memory = record, expected = memory.text, text = draft.value;
            t.disabled = true;
            t.setAttribute('aria-busy', 'true');
            try {
              await api('/about-you', { text, expected });
            } catch (error) {
              const latest = await api('/about-you').catch(() => null);
              if (!current()) return;
              if (!latest || latest.text === expected) { t.disabled = false; throw error; }
              memory.text = latest.text;
              if (!targetPage.querySelector('[data-latest]')) draft.insertAdjacentHTML('beforebegin',
                '<label>最新内容（只读）</label><textarea data-latest readonly></textarea><label>你的草稿</label>');
              targetPage.querySelector('[data-latest]').value = memory.text;
              note('记忆已更新。已保留草稿，请核对并修改后再保存。');
              active?.syncDrafts();
              draft.focus();
              return;
            } finally { t.removeAttribute('aria-busy'); }
            if (!current()) return;
            if (draft.value !== text) {
              memory.text = text;
              draft.oninput();
              active?.syncDrafts();
              note('已保存提交的内容。草稿还有修改，可以继续保存。', 'ok');
              return;
            }
            return saved();
          }
          if (t.hasAttribute('data-folder')) {
            pg.querySelector('#album-add').hidePopover();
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
        if (page === 'model') syncDrafts();
        if (event.target.matches('[data-avatar-file]')) {
          const file = event.target.files?.[0];
          const { signal } = view;
          event.target.value = '';
          if (file) void setAvatar(file).then(() => { if (!signal.aborted) void show('me'); }, error => {
            if (!signal.aborted) feedback(pg.querySelector('[data-note]'), '这张图片读不了：' + error.message, 'bad');
          });
        }
      };
      el.oninput = () => {
        if (pg.dataset.editing || page === 'model') syncDrafts();
      };

      // What she remembers can change while the page is open; an open editor is left alone.
      const unsubscribe = store.subscribe((_state, events = []) => {
        if (page === 'memory' && !changingMemory && !pg.querySelector('[data-long]') && events.some(event => event.type === 'about-you')) void show('memory');
      });
      active = {
        dirtySection, back, syncNavigation, syncDrafts,
        // A resource detail may have replaced and remounted the panel during the save.
        refreshSaved(owner) {
          if (page === owner || page === section(owner)) return show(page);
        },
      };
      syncNavigation();
      if (label(params.page)) void show(params.page);
      return () => {
        clearUndo();
        resize.disconnect();
        if (page) positions.set(page, pg.scrollTop);
        view?.abort();
        active = undefined;
        unsubscribe();
        el.onclick = el.oninput = el.onchange = null;
      };
    },
  };
}
