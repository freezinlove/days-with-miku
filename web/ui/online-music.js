import { escapeHtml as esc } from './markdown.js';
import { feedback } from './settings-feedback.js';
import { icon } from './panel.js';
import { services } from './music.js';

function linkSource(value) {
  if (/^collection(?:_\d{1,19}){4}$/.test(value)) return 'kugou';
  const raw = value.match(/https?:\/\/[^\s，。“”<>]+/i)?.[0];
  const host = raw && URL.parse(raw)?.hostname;
  if (!host) return;
  if (/^(?:www|m|activity|h5|t1)\.kugou\.com$/.test(host)) return 'kugou';
  if (/^(?:(?:i\.|c6?\.|u\.)?y\.qq\.com|y\.qq\.cn|y\.tencentmusic\.com)$/.test(host)) return 'qq';
  if (/^(?:(?:y\.)?music\.163\.com|163cn\.(?:tv|link))$/.test(host)) return 'netease';
}

// The settings panel owns the heading and Back/Escape navigation. Each inner
// view owns its requests; leaving the view also retires any pending QR poll.
export function onlineMusicSettings(page, api, music, signal, onStep) {
  const get = selector => page.querySelector(selector);
  const note = get('[data-note]'), home = [...page.children], accounts = new Map();
  let view, scroll = 0, opener, noticeTimer, kugouCatalog;
  function setAccount(source,info) {
    if (signal.aborted || !Object.hasOwn(services,source)) return;
    if (source === 'kugou') kugouCatalog = undefined;
    accounts.set(source,info);
    const row = get('[data-source="'+source+'"]');
    const name = row.querySelector('[data-account]');
    name.title = name.textContent = info.expired ? '登录已过期' : info.name;
    const login = row.querySelector('[data-login]');
    login.hidden = info.signedIn;
    login.textContent = info.expired ? '重新登录' : '扫码登录';
    row.querySelector('[data-logout]').hidden = !info.name;
  }
  function report(error) { if (!signal.aborted) feedback(note, error.message, 'bad'); }
  signal.addEventListener('abort', api.onAccount(info => setAccount(info.source,info)), {once:true});
  for (const source of Object.keys(services)) {
    void api.account(source).then(info => { if (!accounts.has(source)) setAccount(source,info); }).catch(report);
  }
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

  function scan(source, link = '') {
    let method = source === 'qq' ? 'qq' : undefined;
    const box = openStep('music-login', '登录'+services[source], `
      <div class="music-scan">
        ${method ? `<div class="seg qr-methods" role="group" aria-label="扫码方式">
          <button data-qr-method="qq" aria-pressed="true">手机 QQ</button>
          <button data-qr-method="wx" aria-pressed="false">微信</button>
        </div>` : ''}
        <div class="music-qr" aria-hidden="true"><span class="qr-indicator"></span></div>
        <div role="status" aria-atomic="true" data-note data-cloud-note></div>
        <button class="b2" data-refresh>${icon('refresh')}刷新二维码</button>
      </div>
      <footer><button class="b2" data-cancel>取消</button></footer>`);
    const qr = box.querySelector('.music-qr'), note = box.querySelector('[data-cloud-note]');
    const refresh = box.querySelector('[data-refresh]');
    const methods = box.querySelectorAll('[data-qr-method]');
    for (const button of methods) button.onclick = () => {
      if (method === button.dataset.qrMethod) return;
      method = button.dataset.qrMethod;
      for (const option of methods) option.setAttribute('aria-pressed', String(button === option));
      void start();
    };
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
        for (const option of methods) option.disabled = state === 'authorized' || state === 'success';
      }
      if (note.textContent !== message) feedback(note, message, state === 'failed' ? 'bad' : '');
    }
    function reset() {
      attempt++;
      clearTimeout(timer);
      if (serial) void api.cancel(serial,source);
      serial = undefined;
      image.removeAttribute('src');
    }
    view.signal.addEventListener('abort', reset, {once:true});
    async function start() {
      reset();
      const active = attempt;
      const stale = () => signal.aborted || !box.isConnected || attempt !== active;
      const instruction = method ? '用' + (method === 'wx' ? '微信' : '手机 QQ ') + '扫码登录 QQ 音乐' : '用'+services[source]+' App 扫码登录';
      show('loading', '正在获取二维码…');
      try {
        const challenge = await api.login(source,method);
        if (stale()) return void api.cancel(challenge.serial,source);
        serial = challenge.serial;
        image.src = challenge.image;
        show('waiting', instruction);
        let failures = 0;
        async function poll() {
          if (stale()) return;
          try {
            const state = await api.poll(challenge.serial,source);
            if (stale()) return;
            failures = 0;
            if (state === 'cancelled') {
              reset();
              show('failed', '登录已取消，请重新获取二维码');
              return;
            }
            if (state === 'refused') {
              reset();
              show('failed', '已在手机上取消授权，刷新二维码后可重新登录');
              return;
            }
            if (state === 'expired') {
              reset();
              show('expired', '二维码已过期，请刷新');
              return;
            }
            if (state === 'authorized') {
              show(state, method ? '已确认，正在登录 QQ 音乐…' : '授权成功，正在登录…');
              // Continue immediately, even when the phone skipped the confirmation screen.
              timer = setTimeout(poll, 0);
              return;
            }
            if (state === 'ok') {
              serial = undefined;
              show('success', '登录成功');
              box.querySelector('[data-cancel]').textContent = '返回歌单';
              const library = link ? undefined : loadLibrary(source);
              timer = setTimeout(() => {
                if (!stale()) void choose(source, library, link);
              }, 400);
              return;
            }
            const scanned = state === 'confirm';
            show(state, scanned ? '已扫码，请在手机上确认' : instruction);
            timer = setTimeout(poll, scanned ? 750 : 1500);
          } catch (error) {
            if (stale()) return;
            if (++failures >= 3 || qr.dataset.state === 'authorized') { reset(); show('failed', error.message); return; }
            feedback(note, '正在重新连接…');
            timer = setTimeout(poll, 1500);
          }
        }
        timer = setTimeout(poll, method ? 500 : 1500);
      } catch (error) {
        if (!stale()) { reset(); show('failed', error.message); }
      }
    }
    refresh.onclick = start;
    void start();
  }

  // The list may resolve while the confirmation is shown or after the user left.
  function loadLibrary(source, refresh = false) {
    if (source === 'kugou' && !refresh && kugouCatalog && Date.now()-kugouCatalog.at < 60000)
      return kugouCatalog.result;
    const result = api.library(source).then(items => ({items}), error => {
      if (kugouCatalog?.result === result) kugouCatalog = undefined;
      return {error};
    });
    if (source === 'kugou') kugouCatalog = {at:Date.now(),result};
    return result;
  }
  async function choose(source, library, link = '') {
    const share = !source || !!link;
    const box = openStep('music-picker', share ? '粘贴歌单链接' : '选择'+services[source]+'歌单', `
      <div class="fld${share ? '' : ' cloud-search'}"><input type="${share ? 'text' : 'search'}" maxlength="2048"
        aria-label="${share ? '歌单链接' : '搜索歌单'}" placeholder="${share ? '粘贴歌单链接、分享文本或歌单 ID' : '搜索自建和收藏的歌单'}">
        ${share ? '' : `<button class="ib" data-refresh-library aria-label="刷新歌单列表" title="刷新歌单列表">${icon('refresh')}</button>`}
      </div>
      ${share ? `<div class="seg music-id-source" role="group" aria-label="歌单 ID 所属平台" hidden>
        <button data-id-source="netease">网易云音乐</button><button data-id-source="qq">QQ 音乐</button></div>`
        : '<div class="cloud-albums"></div>'}
      <div data-note data-cloud-note role="status"></div>
      <footer><button class="b2" data-cancel>取消</button><button class="b1" data-add disabled>添加歌单</button></footer>`);
    const search = box.querySelector('input'), list = box.querySelector('.cloud-albums');
    const add = box.querySelector('[data-add]'), message = box.querySelector('[data-cloud-note]');
    const selected = () => share ? search.value.trim() : [...list.querySelectorAll('input:checked:enabled')].map(c => c.value);
    const platforms = box.querySelector('[data-id-source]')?.parentElement;
    const refresh = box.querySelector('[data-refresh-library]');
    const backButton = box.querySelector('[data-cancel]');
    let selectedSource = source, loading = false, imported = false;
    const sync = () => {
      const count = selected().length;
      if (share) {
        const numeric = /^\d+$/.test(selected());
        platforms.hidden = !numeric;
        if (!numeric) selectedSource = linkSource(selected());
        else if (platforms.dataset.numeric !== 'true' && selected() !== link) selectedSource = undefined;
        platforms.dataset.numeric = String(numeric);
        for (const b of platforms.children) b.setAttribute('aria-pressed',String(b.dataset.idSource === selectedSource));
        feedback(message, !count ? '' : !selectedSource ? (numeric ? '请选择歌单所属平台' : '请粘贴网易云、QQ 音乐或酷狗音乐的歌单链接') :
          '来自'+services[selectedSource]);
      }
      add.disabled = loading || !count || !selectedSource;
      const retry = count && list?.querySelectorAll('label[data-import=failed] input:checked:enabled').length===count;
      add.textContent = retry ? `重试 ${count} 个歌单` : !share && count ? `添加 ${count} 个歌单` : '添加歌单';
    };
    if (share) {
      search.value = link;
      platforms.onclick = event => {
        const button = event.target.closest('[data-id-source]');
        if (button) { selectedSource = button.dataset.idSource; sync(); }
      };
      sync();
    }
    search.oninput = () => {
      if (share) return sync();
      const term = search.value.trim().toLowerCase();
      for (const row of list.querySelectorAll('label')) row.hidden = !row.title.toLowerCase().includes(term);
      if (!loading && !message.classList.contains('bad')) {
        feedback(message, !list.firstElementChild ? '还没有歌单' : list.querySelector('label:not([hidden])') ? '' : '没有匹配的歌单');
      }
    };
    search.onkeydown = e => { if (!e.isComposing && e.key === 'Enter' && share) add.click(); };
    add.onclick = async () => {
      const chosen = selected();
      if (!chosen.length || !selectedSource) return;
      const service = selectedSource;
      if (share && !accounts.get(service)?.signedIn) return scan(service,chosen);
      if (platforms) platforms.inert = true;
      backButton.textContent = '停止导入';
      add.disabled = search.disabled = true;
      if (list) list.inert = refresh.disabled = true;
      feedback(message, '正在读取曲目列表…');
      const id = crypto.randomUUID();
      const owner = view.signal;
      const labels = {loading:'正在读取…', saved:'已添加', expired:'请重新登录', limited:'稍后重试',
        partial:'未完整导入',empty:'未读到曲目',incomplete:'数据不完整',storage:'保存失败',denied:'无访问权限',transient:'连接失败',timeout:'读取超时'};
      const done=new Set();
      let saved=0, failed=0;
      function progress(event) {
        if (owner.aborted || event.id!==id || event.source!==service) return;
        if (done.has(event.album)) return;
        const {state,loaded,total}=event;
        const reading=state==='loading' && Number.isInteger(loaded) && Number.isInteger(total);
        const count=reading ? loaded+' / '+total+' 首' : '';
        if (!list || chosen.length===1) {
          if (reading) feedback(message,(loaded===total?'正在核对 ':'正在读取 ')+count);
          if (!list) return;
        }
        const input=list.querySelector('input[value="'+CSS.escape(event.album)+'"]');
        if (!input) return;
        const row=input.closest('label');
        const added=state==='saved' || state==='partial';
        const bad=state!=='loading' && !added;
        row.dataset.import=bad?'failed':state;
        row.querySelector('small').textContent=count || labels[state];
        if (added) { input.disabled=true; imported=true; saved++; }
        if (bad) failed++;
        if (state!=='loading') done.add(event.album);
        if (chosen.length>1) feedback(message,`已处理 ${done.size} / ${chosen.length} 个歌单`+(failed ? `，${failed} 个失败` : ''));
      }
      const unsubscribe=api.onImport(progress);
      const cancel = () => void api.cancelAdd(id,service);
      owner.addEventListener('abort', cancel, {once:true});
      owner.addEventListener('abort',unsubscribe,{once:true});
      if (list) {
        search.value='';
        for (const row of list.children) {
          row.hidden=false;
          if (row.querySelector('input:checked:enabled')) row.querySelector('small').textContent='等待中';
        }
      }
      try {
        const reply = await api.add(id, chosen, service);
        owner.removeEventListener('abort', cancel);
        if (reply === null || signal.aborted) return;
        // A final IPC reply can beat the last progress notification.
        const {count,results}=reply;
        for (const event of results) progress(event);
        const partial=results.filter(r=>r.state==='partial').length;
        const warning=partial ? '其中 '+partial+' 个未完整导入，可在「…」中刷新歌单。' : '';
        if (failed && box.isConnected) {
          feedback(message,`已添加 ${saved} 个歌单。${warning}${failed} 个失败，可重试已勾选项。`,'bad');
          return;
        }
        if (box.isConnected) back();
        else if (view) return;
        const summary = count ? `已添加 ${count} 个歌单。${warning}` : '这份歌单已在列表里。';
        feedback(note, summary);
        noticeTimer = setTimeout(() => { if (note.textContent === summary) feedback(note, ''); }, 3000);
      } catch (error) {
        if (box.isConnected) feedback(message, error.message, 'bad');
      } finally {
        unsubscribe();
        owner.removeEventListener('abort',unsubscribe);
        owner.removeEventListener('abort', cancel);
        backButton.textContent = imported ? '完成' : '取消';
        search.disabled = false;
        if (list) sync(); else add.disabled=false;
        if (list) list.inert = refresh.disabled = false;
        if (platforms) platforms.inert = false;
      }
    };
    if (share) return;
    list.onchange = sync;
    refresh.onclick = () => reload(undefined,true);
    async function reload(pending,force=false) {
      if (loading || refresh.disabled) return;
      loading = true;
      refresh.ariaBusy = refresh.ariaDisabled = list.ariaBusy = 'true';
      sync();
      if (!list.firstElementChild) {
        list.innerHTML = '<div class="album-placeholder" aria-hidden="true"><i></i><i></i><i></i><i></i></div>';
      }
      feedback(message, '正在读取歌单…');
      const {items,error} = await (pending ?? loadLibrary(source,force));
      if (!box.isConnected) return;
      loading = false;
      refresh.ariaBusy = refresh.ariaDisabled = list.ariaBusy = 'false';
      list.querySelector('.album-placeholder')?.remove();
      if (error) {
        sync();
        return feedback(message,error.message,'bad');
      }
      const saved = new Map(music.state().playlists.map(p => [p.folder,p]));
      const checked = new Set(selected());
      const top = list.scrollTop;
      const focused = list.contains(document.activeElement) && document.activeElement.value;
      list.innerHTML = items.map(item => {
        const exists = saved.get(source + ':' + item.id);
        return `<label title="${esc(item.name)}"><span class="cloud-check">
            <input type="checkbox" value="${esc(item.id)}" ${exists ? 'disabled checked' : checked.has(item.id) ? 'checked' : ''}>${icon('check')}</span>
          <span class="cloud-name">${esc(item.name)}</span>
          <small>${exists?.partial ? '未完整导入' : exists ? '已添加' : item.owned ? '自建' : '收藏'} · ${Number(exists?.partial ? exists.count : item.count)} 首</small></label>`;
      }).join('');
      feedback(message,'');
      search.oninput();
      sync();
      list.scrollTop = top;
      if (focused) (list.querySelector('input:enabled[value="'+CSS.escape(focused)+'"]') ?? search).focus();
    }
    await reload(library);
  }

  page.addEventListener('click', event => {
    const button = event.target.closest('[data-login],[data-logout],[data-library],[data-share]');
    if (!button || button.disabled) return;
    event.stopPropagation();
    get('#album-add').hidePopover();
    clearTimeout(noticeTimer);
    feedback(note, '');
    opener = button.closest('#album-add') ? get('[data-add-menu]') : button;
    if (button.hasAttribute('data-share')) return void choose();
    const source = button.dataset.login || button.dataset.logout || button.dataset.library;
    if (button.hasAttribute('data-logout')) {
      const box = openStep('music-logout', '退出'+services[source], `
        <div>退出后将从本机移除${services[source]}的歌单，云端的收藏和歌曲会保留。</div>
        <div data-note role="status"></div>
        <footer><button class="b2" data-cancel>取消</button><button class="b1" data-confirm-logout>退出登录</button></footer>`);
      const confirm = box.querySelector('[data-confirm-logout]');
      confirm.onclick = async () => {
        confirm.disabled = true;
        try {
          await api.logout(source);
          if (box.isConnected) { back(); get('[data-login="'+source+'"]').focus(); }
        } catch (error) {
          feedback(box.querySelector('[data-note]'), error.message, 'bad');
          confirm.disabled = false;
        }
      };
      return;
    }
    if (!accounts.get(source)?.signedIn) scan(source);
    else void choose(source);
  }, {signal});
}
