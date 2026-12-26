import { escapeHtml as esc } from './markdown.js';
import { feedback } from './settings-feedback.js';
import { icon } from './panel.js';

// The settings panel owns the heading and Back/Escape navigation. Each inner
// view owns its requests; leaving the view also retires any pending QR poll.
export function neteaseSettings(page, api, music, signal, onStep) {
  const get = selector => page.querySelector(selector);
  const login = get('[data-login]'), logout = get('[data-logout]'), note = get('[data-note]');
  const home = [...page.children];
  let view, signedIn = false, scroll = 0, opener, noticeTimer;

  function setAccount(info) {
    if (signal.aborted) return;
    signedIn = info.signedIn;
    get('[data-account]').textContent = info.expired ? '登录已过期' : info.name;
    login.hidden = signedIn;
    login.textContent = info.expired ? '重新登录' : '扫码登录';
    logout.hidden = !info.name;
  }
  function report(error) { if (!signal.aborted) feedback(note, error.message, 'bad'); }
  let notified = false;
  signal.addEventListener('abort', api.onAccount(info => {
    notified = true;
    setAccount(info);
  }), {once:true});
  void api.account().then(info => { if (!notified) setAccount(info); }).catch(report);
  signal.addEventListener('abort', () => {
    clearTimeout(noticeTimer);
    view?.abort();
  }, { once:true });

  function back() {
    view?.abort();
    view = undefined;
    for (const section of home) section.hidden = false;
    onStep(null);
    page.scrollTop = scroll;
    (opener.hidden ? get('[data-add-menu]') : opener).focus({preventScroll:true});
  }
  function openStep(type, title, body) {
    if (!view) {
      scroll = page.scrollTop;
      for (const section of home) section.hidden = true;
    }
    view?.abort();
    view = new AbortController();
    const box = document.createElement('section');
    box.className = 'music-step ' + type;
    box.setAttribute('aria-label', title);
    box.innerHTML = body;
    page.append(box);
    page.scrollTop = 0;
    view.signal.addEventListener('abort', () => box.remove(), {once:true});
    box.querySelector('[data-cancel]').onclick = back;
    onStep({title, goBack:back});
    box.querySelector('input, [data-cancel]')?.focus({preventScroll:true});
    return box;
  }

  function scan(share) {
    const box = openStep('music-login', '登录网易云音乐', `
      <div class="music-scan">
        <div class="music-qr" aria-hidden="true"><span class="qr-indicator"></span></div>
        <div role="status" aria-atomic="true" data-note data-cloud-note></div>
        <button class="b2" data-refresh>${icon('refresh')}刷新二维码</button>
      </div>
      <footer><button class="b2" data-cancel>取消</button></footer>`);
    const qr = box.querySelector('.music-qr'), note = box.querySelector('[data-cloud-note]');
    const refresh = box.querySelector('[data-refresh]');
    const indicator = qr.querySelector('.qr-indicator');
    const image = new Image();
    image.alt = '';
    qr.prepend(image);
    let serial, timer, attempt = 0;
    function show(state, message) {
      if (qr.dataset.state !== state) {
        qr.dataset.state = state;
        const glyph = { confirm:'music-phone', success:'check', expired:'refresh', failed:'info' }[state];
        indicator.innerHTML = glyph ? icon(glyph) : state === 'waiting' ? '' : '<span class="spin"></span>';
        refresh.disabled = ['loading', 'authorized', 'success'].includes(state);
      }
      if (note.textContent !== message) feedback(note, message, state === 'failed' ? 'bad' : '');
    }
    function reset() {
      attempt++;
      clearTimeout(timer);
      if (serial) void api.cancel(serial);
      serial = undefined;
      image.removeAttribute('src');
    }
    view.signal.addEventListener('abort', reset, {once:true});
    async function start() {
      reset();
      const active = attempt;
      const stale = () => signal.aborted || !box.isConnected || attempt !== active;
      show('loading', '正在获取二维码…');
      try {
        const challenge = await api.login();
        if (stale()) return void api.cancel(challenge.serial);
        serial = challenge.serial;
        image.src = challenge.image;
        show('waiting', '用网易云音乐 App 扫码登录');
        let failures = 0;
        async function poll() {
          if (stale()) return;
          try {
            const state = await api.poll(challenge.serial);
            if (stale()) return;
            failures = 0;
            if (state === 'expired') {
              reset();
              show('expired', '二维码已过期，请刷新');
              return;
            }
            if (state === 'authorized') {
              show(state, '授权成功，正在登录…');
              // Continue immediately, even when the phone skipped the confirmation screen.
              timer = setTimeout(poll, 0);
              return;
            }
            if (state === 'ok') {
              serial = undefined;
              show('success', '登录成功');
              box.querySelector('[data-cancel]').textContent = '返回歌单';
              const library = share ? undefined : loadLibrary();
              timer = setTimeout(() => {
                if (!stale()) void choose(share, library);
              }, 400);
              return;
            }
            const scanned = state === 'confirm';
            show(state, scanned ? '已扫码，请在手机上确认' : '用网易云音乐 App 扫码登录');
            timer = setTimeout(poll, scanned ? 750 : 1500);
          } catch (error) {
            if (stale()) return;
            if (++failures >= 3) { reset(); show('failed', error.message); return; }
            feedback(note, '正在重新连接…');
            timer = setTimeout(poll, 1500);
          }
        }
        timer = setTimeout(poll, 1500);
      } catch (error) {
        if (!stale()) { reset(); show('failed', error.message); }
      }
    }
    refresh.onclick = start;
    void start();
  }

  // The list may resolve while the confirmation is shown or after the user left.
  const loadLibrary = () => api.library().then(items => ({items}), error => ({error}));
  async function choose(share, library) {
    const box = openStep('music-picker', share ? '粘贴歌单链接' : '选择网易云歌单', `
      <div class="fld"><input type="${share ? 'text' : 'search'}" maxlength="2048"
        aria-label="${share ? '歌单链接' : '搜索歌单'}" placeholder="${share ? '网易云歌单链接、分享文本或 ID' : '搜索自建和收藏的歌单'}"></div>
      ${share ? '' : '<div class="cloud-albums"></div>'}
      <div data-note data-cloud-note role="status"></div>
      <footer><button class="b2" data-cancel>取消</button><button class="b1" data-add disabled>添加歌单</button></footer>`);
    const search = box.querySelector('input'), list = box.querySelector('.cloud-albums');
    const add = box.querySelector('[data-add]'), message = box.querySelector('[data-cloud-note]');
    const selected = () => share ? search.value.trim() : [...list.querySelectorAll('input:checked:enabled')].map(c => c.value);
    const sync = () => {
      const count = selected().length;
      add.disabled = !count;
      add.textContent = !share && count ? `添加 ${count} 个歌单` : '添加歌单';
    };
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
      const id = crypto.randomUUID();
      const owner = view.signal;
      const cancel = () => void api.cancelAdd(id);
      owner.addEventListener('abort', cancel, {once:true});
      try {
        const count = await api.add(id, chosen);
        owner.removeEventListener('abort', cancel);
        if (count === null || signal.aborted) return;
        if (box.isConnected) back();
        else if (view) return;
        const summary = count ? `已添加 ${count} 个歌单。` : '这份歌单已在列表里。';
        feedback(note, summary);
        noticeTimer = setTimeout(() => { if (note.textContent === summary) feedback(note, ''); }, 3000);
      } catch (error) {
        if (box.isConnected) feedback(message, error.message, 'bad');
      } finally {
        owner.removeEventListener('abort', cancel);
        add.disabled = search.disabled = false;
        if (list) list.inert = false;
      }
    };
    if (share) return;
    feedback(message, '正在读取歌单…');
    try {
      const {items, error} = await (library ?? loadLibrary());
      if (!box.isConnected) return;
      if (error) throw error;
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
      if (box.isConnected) feedback(message, error.message, 'bad');
    }
  }

  page.addEventListener('click', event => {
    const button = event.target.closest('[data-login],[data-logout],[data-library],[data-share]');
    if (!button || button.disabled) return;
    event.stopPropagation();
    get('#album-add').hidePopover();
    clearTimeout(noticeTimer);
    feedback(note, '');
    opener = button.closest('#album-add') ? get('[data-add-menu]') : button;
    if (button === logout) {
      const box = openStep('music-logout', '退出网易云音乐', `
        <div>退出后将从本机移除网易云歌单，云端的收藏和歌曲会保留。</div>
        <div data-note role="status"></div>
        <footer><button class="b2" data-cancel>取消</button><button class="b1" data-confirm-logout>退出登录</button></footer>`);
      const confirm = box.querySelector('[data-confirm-logout]');
      confirm.onclick = async () => {
        confirm.disabled = true;
        try {
          await api.logout();
          if (box.isConnected) { back(); login.focus(); }
        } catch (error) {
          feedback(box.querySelector('[data-note]'), error.message, 'bad');
          confirm.disabled = false;
        }
      };
      return;
    }
    const share = button.hasAttribute('data-share');
    if (!signedIn) scan(share);
    else void choose(share);
  }, {signal});
}
