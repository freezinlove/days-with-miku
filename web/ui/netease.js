import { escapeHtml as esc } from './markdown.js';
import { feedback } from './settings-feedback.js';
import { icon } from './panel.js';

// One modal at a time. Closing the login window invalidates its QR poll, including
// requests still in flight. Only the main process has the account credentials.
export function neteaseSettings(page, api, music, signal, confirmChange) {
  const get = selector => page.querySelector(selector);
  const login = get('[data-login]'), logout = get('[data-logout]'), note = get('[data-note]');
  let dialog, signedIn = false;

  async function account() {
    const info = await api.account();
    if (signal.aborted) return;
    signedIn = info.signedIn;
    get('[data-account]').textContent = info.expired ? '登录已过期' : info.name;
    login.hidden = signedIn;
    login.textContent = info.expired ? '重新登录' : '扫码登录';
    logout.hidden = !info.name;
  }
  function report(error) { if (!signal.aborted) feedback(note, error.message, 'bad'); }
  void account().catch(report);
  signal.addEventListener('abort', music.subscribe(({ expired }) => {
    if (expired) void account().catch(report);
  }), { once:true });
  signal.addEventListener('abort', () => dialog?.close(), { once:true });

  function modal(type, title, body) {
    dialog?.close();
    const box = document.createElement('dialog');
    dialog = box;
    box.className = 'settings-confirm music-dialog ' + type;
    box.setAttribute('aria-labelledby', 'music-dialog-title');
    box.setAttribute('closedby','any');
    box.innerHTML = `<header><h3 id="music-dialog-title" ${type === 'music-login' ? 'tabindex="-1" autofocus' : ''}>${title}</h3>
      <button type="button" class="ib" aria-label="关闭" data-close>${icon('x')}</button></header>${body}`;
    document.body.append(box);
    box.querySelector('[data-close]').onclick = () => box.close();
    box.addEventListener('close', () => {
      box.remove();
      if (dialog === box) {
        dialog = null;
        if (!signal.aborted) (login.hidden ? get('[data-add-menu]') : login).focus({preventScroll:true});
      }
    });
    box.showModal();
    return box;
  }

  function scan(share) {
    const box = modal('music-login', '登录网易云音乐', `
      <div class="music-qr"></div>
      <div role="status" data-cloud-note></div>
      <button class="text-action" data-refresh>${icon('refresh')}刷新二维码</button>`);
    const qr = box.querySelector('.music-qr'), note = box.querySelector('[data-cloud-note]');
    const refresh = box.querySelector('[data-refresh]');
    let serial, timer, attempt = 0;
    function reset() {
      attempt++;
      clearTimeout(timer);
      if (serial) void api.cancel(serial);
      serial = undefined;
      qr.replaceChildren();
    }
    box.addEventListener('close', reset, {once:true});
    async function start() {
      reset();
      const active = attempt;
      const stale = () => signal.aborted || !box.open || attempt !== active;
      refresh.disabled = true;
      qr.innerHTML = '<span class="spin"></span>';
      feedback(note, '正在获取二维码…');
      try {
        const challenge = await api.login();
        if (stale()) return void api.cancel(challenge.serial);
        serial = challenge.serial;
        const image = new Image();
        image.alt = '网易云音乐登录二维码';
        image.src = challenge.image;
        qr.replaceChildren(image);
        feedback(note, '用网易云音乐 App 扫码登录');
        let failures = 0;
        async function poll() {
          if (stale()) return;
          try {
            const state = await api.poll(challenge.serial);
            if (stale()) return;
            if (state === 'ok') {
              await account();
              if (stale()) return;
              box.close();
              choose(share);
              return;
            }
            if (state === 'expired') {
              reset();
              qr.innerHTML = icon('refresh');
              feedback(note, '二维码已过期，请刷新');
              return;
            }
            failures = 0;
            feedback(note, state === 'confirm' ? '已扫码，请在手机上确认' : '用网易云音乐 App 扫码登录');
          } catch (error) {
            if (stale()) return;
            if (++failures >= 3) { reset(); feedback(note,error.message,'bad'); return; }
            feedback(note, '正在重新连接…');
          }
          timer = setTimeout(poll,1800);
        }
        timer = setTimeout(poll,1500);
      } catch (error) {
        if (!stale()) { reset(); feedback(note,error.message,'bad'); }
      } finally { refresh.disabled = false; }
    }
    refresh.onclick = start;
    void start();
  }

  async function choose(share) {
    const box = modal('music-picker', share ? '粘贴歌单链接' : '选择网易云歌单', `
      <div class="fld"><input autofocus type="${share ? 'text' : 'search'}" maxlength="2048"
        aria-label="${share ? '歌单链接' : '搜索歌单'}" placeholder="${share ? '网易云歌单链接、分享文本或 ID' : '搜索自建和收藏的歌单'}"></div>
      ${share ? '' : '<div class="cloud-albums"></div>'}
      <div data-cloud-note role="status"></div>
      <footer><button class="b2" data-cancel>取消</button><button class="b1" data-add disabled>添加歌单</button></footer>`);
    const search = box.querySelector('input'), list = box.querySelector('.cloud-albums');
    const add = box.querySelector('[data-add]'), message = box.querySelector('[data-cloud-note]');
    const selected = () => share ? search.value.trim() : [...list.querySelectorAll('input:checked:enabled')].map(c => c.value);
    const sync = () => {
      const count = selected().length;
      add.disabled = !count;
      add.textContent = !share && count ? `添加 ${count} 个歌单` : '添加歌单';
    };
    box.querySelector('[data-cancel]').onclick = () => box.close();
    search.oninput = () => {
      if (share) return sync();
      const term = search.value.trim().toLowerCase();
      for (const row of list.children) row.hidden = !row.title.toLowerCase().includes(term);
      feedback(message, list.querySelector('label:not([hidden])') ? '' : '没有匹配的歌单');
    };
    search.onkeydown = e => { if (!e.isComposing && e.key === 'Enter' && share) add.click(); };
    add.onclick = async () => {
      const chosen = selected();
      if (!chosen.length) return;
      add.disabled = search.disabled = true;
      if (list) list.inert = true;
      feedback(message, '正在读取完整曲目列表…');
      try {
        const count = await api.add(chosen);
        if (!box.open) return;
        box.close();
        feedback(note, count ? `已添加 ${count} 个歌单。` : '这份歌单已在列表里。', 'ok');
        setTimeout(() => { if (note.classList.contains('ok') && note.textContent.includes('已添加')) feedback(note, ''); }, 3000);
      } catch (error) {
        if (box.open) feedback(message, error.message, 'bad');
        void account().catch(report);
      } finally {
        add.disabled = search.disabled = false;
        if (list) list.inert = false;
      }
    };
    if (share) return;
    feedback(message, '正在读取歌单…');
    try {
      const items = await api.library();
      if (!box.open) return;
      const saved = new Set(music.state().playlists.map(p => p.folder));
      list.innerHTML = items.map(item => {
        const exists = saved.has('netease:' + item.id);
        return `<label title="${esc(item.name)}"><span class="cloud-check">
            <input type="checkbox" value="${esc(item.id)}" ${exists ? 'disabled checked' : ''}>${icon('check')}</span>
          <span class="cloud-name">${esc(item.name)}</span>
          <small>${exists ? '已添加' : item.owned ? '自建' : '收藏'} · ${Number(item.count)} 首</small></label>`;
      }).join('');
      list.onchange = sync;
      search.oninput();
    } catch (error) {
      if (box.open) feedback(message, error.message, 'bad');
      void account().catch(report);
    }
  }

  page.addEventListener('click', async event => {
    const button = event.target.closest('[data-login],[data-logout],[data-library],[data-share]');
    if (!button || button.disabled) return;
    event.stopPropagation();
    get('#album-add').hidePopover();
    feedback(note, '');
    if (button === logout) {
      if (!await confirmChange('退出网易云音乐？','将从本机移除网易云歌单，云端的收藏和歌曲会保留。','退出登录','取消')) return;
      try { await api.logout(); await account(); login.focus(); } catch (error) { report(error); }
      return;
    }
    const share = button.hasAttribute('data-share');
    if (!signedIn) scan(share);
    else void choose(share);
  }, {signal});
}
