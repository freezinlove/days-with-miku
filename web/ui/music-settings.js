import { icon } from './panel.js';
import { helpIcon } from './tooltips.js';
import { feedback } from './settings-feedback.js';
import { onlineMusicSettings } from './online-music.js';
import { services } from './music.js';

export function musicSettings(pg, desktop, music, signal, onStep) {
  pg.innerHTML = `<section class="general-section music-prefs">
      ${Object.entries(services).map(([source,title])=>`<div class="setting-row"><span>${title}</span>
        <div class="music-account" data-source="${source}"><small data-account></small>
          <button class="b2" data-login="${source}">扫码登录</button><button class="b2" data-logout="${source}" hidden>退出登录</button>
        </div></div>`).join('')}
      <div class="setting-row"><span>播放模式</span>
        <div class="seg" role="group" aria-label="播放模式"><button data-playback-mode="order">顺序</button><button data-playback-mode="shuffle">随机</button><button data-playback-mode="repeat">单曲</button></div>
      </div>
    </section>
    <section class="general-section music-shelf">
      <div class="general-line"><b>我的歌单</b>${helpIcon('音乐文件夹说明')}
        <div class="album-actions">
          <button class="ib" data-refresh-all aria-label="刷新全部歌单" title="刷新全部歌单">${icon('refresh')}</button>
          <button class="b2" data-add-menu popovertarget="album-add">${icon('plus')}添加歌单</button>
        </div></div>
      <div class="menu album-menu" id="album-add" popover>
        <button data-library="netease">${icon('music-note')}从网易云选择</button>
        <button data-library="qq">${icon('music-note')}从 QQ 音乐选择</button>
        <button data-library="kugou">${icon('music-note')}从酷狗音乐选择</button>
        <button data-share>${icon('copy')}粘贴歌单链接</button>
        <button data-folder>${icon('folder')}本地文件夹</button>
      </div>
      <div data-playlists></div>
      <small data-music-error class="warn" role="status" hidden></small>
      <div data-note role="status"></div></section>`;
  onlineMusicSettings(pg, desktop.music, music, signal, onStep);
  const modes = pg.querySelectorAll('[data-playback-mode]');
  for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.playbackMode === music.state().playbackMode));
  const list = pg.querySelector('[data-playlists]'), help = pg.querySelector('[aria-label="音乐文件夹说明"]');
  const error = pg.querySelector('[data-music-error]'), message = pg.querySelector('[data-note]');
  const note = (text, tone = 'bad') => feedback(message, text, tone);
  let serial = 0;
  function newRow(p) {
    const id = 'album-actions-' + (++serial);
    const row = document.createElement('div');
    row.className = 'album';
    row.dataset.album = p.folder;
    row.innerHTML = `<div class="album-row"><button data-select-album class="album-choice">
        <span class="album-copy"><span class="album-title"></span>
          <small><span>${p.bundled ? '内置' : p.source === 'netease' ? '网易云' : services[p.source] || '本地'} · <span data-count>…</span></span>
            <span class="album-partial" title="在「…」中刷新歌单即可重新读取" hidden>未完整导入</span>
            <span class="album-sync" role="img" hidden></span></small>
        </span><span class="album-play"></span>
      </button><button class="ib" data-album-menu popovertarget="${id}">${icon('dots')}</button></div>
      <div class="menu album-menu" id="${id}" popover>
        ${services[p.source] ? `<button data-refresh-album>${icon('refresh')}刷新歌单</button>` :
          `<button data-album-open>${icon('folder')}打开文件夹</button>`}
        ${p.bundled ? '' : `<button data-rename>${icon('edit')}重命名</button><button data-remove-album>${icon('trash')}移除歌单</button>`}
      </div>`;
    return row;
  }
  function count(row, n, expected) {
    const text = n == null ? '离线' : (expected>n ? n+' / '+expected : n) + ' 首';
    const label = row.querySelector('[data-count]');
    if (label.textContent !== text) label.textContent = text;
  }
  async function scanLocal() {
    const counts = await desktop.music.counts();
    if (signal.aborted) return;
    const entries = new Map(counts.map(p => [p.folder,p.count]));
    const {folder,playlists} = music.state();
    const local = new Set(playlists.filter(p => !p.source && p.folder !== folder).map(p => p.folder));
    for (const row of list.children) {
      const key = row.dataset.album;
      if (local.has(key) && entries.has(key)) count(row,entries.get(key));
    }
  }
  // Reuse the row itself: updates must not destroy an editor, open menu or focus.
  function render({tracks, playlists, folder, unavailable, online, activeFolder, loadingFolder, playbackError}) {
    help.dataset.help = `点名称播放，也可在 CRT 上切换。当前歌单共有 ${tracks.length} 首歌曲。移除只影响本机列表。`;
    error.hidden = !unavailable;
    error.textContent = !unavailable ? '' : online ? '本机列表不可用，请刷新歌单。' : '歌单暂时无法读取。恢复访问后会自动更新。';
    const rows = new Map([...list.children].map(row => [row.dataset.album, row]));
    let scan = false;
    for (const [i,p] of playlists.entries()) {
      let row = rows.get(p.folder);
      if (!row) {
        row = newRow(p);
        if (!p.source && p.folder !== folder) scan = true;
      }
      rows.delete(p.folder);
      if (row !== list.children[i]) list.insertBefore(row, list.children[i] ?? null);
      const button = row.querySelector('[data-select-album]'), title = button.querySelector('.album-title');
      if (title.textContent !== p.name) {
        title.textContent = p.name;
        button.title = p.source ? p.name : p.folder;
        row.querySelector('[data-album-menu]').setAttribute('aria-label', '管理 ' + p.name);
      }
      const selected = p.folder === (activeFolder || folder);
      const loading = p.folder === loadingFolder;
      const failed = p.folder===folder && playbackError && !loading;
      const action = loading ? '加载中' : failed ? '重试' : selected ? '当前' : '播放';
      if (button.getAttribute('aria-current') !== String(selected)) {
        button.setAttribute('aria-current',String(selected));
      }
      const play=button.querySelector('.album-play');
      if (play.textContent!==action) {
        button.setAttribute('aria-busy',String(loading));
        play.innerHTML=(loading ? '<span class="spin"></span>' : icon(failed?'refresh':selected?'check':'play'))+action;
      }
      if (folder===p.folder) count(row, unavailable ? null : tracks.length,p.expected);
      else if (p.source) count(row,p.count,p.expected);
      row.querySelector('.album-partial').hidden=!p.partial;
      const status = row.querySelector('.album-sync');
      if (status.dataset.state !== p.refreshState) {
        status.hidden = !p.refreshState;
        if (p.refreshState) {
          status.dataset.state = p.refreshState;
          const failed = p.refreshState === 'failed';
          status.title = failed ? '更新失败，已保留上次的歌单。可在「…」中重试。' : '正在更新歌单';
          status.setAttribute('aria-label',status.title);
          status.innerHTML = icon(failed ? 'info' : 'refresh');
        } else delete status.dataset.state;
      }
    }
    for (const row of rows.values()) row.remove();
    if (scan) void scanLocal().catch(() => {});
  }
  signal.addEventListener('abort', music.subscribe(render), {once:true});

  const refresh = pg.querySelector('[data-refresh-all]');
  refresh.onclick = async () => {
    if (refresh.ariaBusy === 'true') return;
    refresh.ariaBusy = refresh.ariaDisabled = 'true';
    note('正在刷新全部歌单…','');
    try {
      const failed = await desktop.music.refreshAll();
      if (signal.aborted) return;
      await music.reload();
      await scanLocal();
      if (!signal.aborted) {
        if (failed) note(`${failed} 个在线歌单未能更新，已保留原有曲目。`);
        else note('歌单已刷新。','');
      }
    } catch (error) {
      if (!signal.aborted) note(error.message);
    } finally {
      refresh.ariaBusy = refresh.ariaDisabled = 'false';
    }
  };

  pg.addEventListener('click', async event => {
    const t = event.target.closest('[data-playback-mode],[data-folder],[data-album] button');
    if (!t || t.disabled) return;
    event.stopPropagation();
    try {
      if (t.hasAttribute('data-folder')) {
        pg.querySelector('#album-add').hidePopover();
        t.disabled = true;
        try { return await desktop.music.choose(); }
        finally { t.disabled = false; }
      }
      if (t.dataset.playbackMode) {
        await music.setMode(t.dataset.playbackMode);
        if (!signal.aborted) for (const b of pg.querySelectorAll('[data-playback-mode]'))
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
          await music.selectPlaylist(folder,{play:true});
        }
        else if (t.hasAttribute('data-refresh-album')) {
          note('正在刷新歌单…','');
          try { await desktop.music.edit('refresh', folder); }
          catch (error) {
            if (!signal.aborted) note(error.message+'已保留原有曲目。');
            return;
          }
          if (!signal.aborted) note('歌单已更新。', '');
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
              void desktop.music.edit('rename', folder, input.value).catch(error => { if (!signal.aborted) note(error.message); });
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
          if (signal.aborted) return;
          pg.querySelector('[data-add-menu]').focus();
          note((selected ? '已移除歌单，切回内置歌单。' : '已移除歌单。') +
            (Object.hasOwn(services,folder.split(':',1)[0]) ? '云端歌单已保留。' : '原文件已保留。'), '');
        }
        return;
      }
    } catch (error) {
      if (!signal.aborted) note(error.message);
    }
  }, {signal});
}
