import { icon } from './panel.js';
import { helpIcon } from './tooltips.js';
import { feedback } from './settings-feedback.js';

function size(bytes) {
  if (!bytes) return '0 B';
  const units = ['B','KB','MB','GB','TB'];
  const power = Math.min(units.length-1,Math.floor(Math.log(bytes)/Math.log(1024)));
  return Number((bytes/1024**power).toFixed(1))+' '+units[power];
}

export function cacheSettings(page,app,signal) {
  const section = document.createElement('section');
  section.className = 'general-section cache-settings';
  const action = (type,label) => `<button class="b2" data-cache="${type}" disabled>${label}</button>`;
  section.innerHTML = `<b>缓存管理</b>
    <div class="fld">
      <div class="help-label"><label for="cache-folder">缓存位置</label>${helpIcon('缓存位置说明','用于联网内容和临时文件。更改位置会短暂重启本机后台。浏览器数据和更新包仍由系统管理。')}
        <button class="text-action" data-cache="reset" hidden>恢复默认</button></div>
      <div class="row settings-path"><input id="cache-folder" readonly placeholder="正在读取…">
        <button class="ib" data-cache="open" aria-label="打开缓存文件夹" disabled>${icon('folder')}</button>
        ${action('choose','更改')}</div>
      <small data-fallback hidden></small>
    </div>
    <div class="setting-row"><span>应用缓存</span><small data-size="app">计算中…</small>${action('clear','清理')}</div>
    <div class="setting-row" hidden><span>更新缓存</span><small data-size="update"></small>${action('update','清理')}</div>
    <small>缓存超过 1 GB 时自动清理。聊天记录、附件和个人设置会保留。</small>
    <div data-note role="status" aria-live="polite"></div>`;
  page.append(section);
  const get = selector => section.querySelector(selector);
  const btn = key => get('[data-cache="'+key+'"]');
  const note = get('[data-note]');
  const updating = get('[data-size="update"]');
  const folder = get('#cache-folder');
  let busy = false, info;
  function paint() {
    if (!info) return;
    folder.value = folder.title = info.path || '暂不可用';
    btn('open').disabled = !info.path;
    btn('choose').disabled = !info.path;
    btn('reset').hidden = !info.custom;
    btn('reset').disabled = false;
    const fallback = get('[data-fallback]');
    fallback.hidden = !info.fallback;
    fallback.textContent = info.fallback ? '所选位置暂不可用，正在使用默认位置。原设置为 '+info.preferred : '';
    get('[data-size="app"]').textContent = size(info.bytes);
    btn('clear').disabled = !info.bytes;
    updating.parentElement.hidden = info.updateBytes == null;
    updating.textContent = size(info.updateBytes);
    btn('update').disabled = !info.updateBytes || !!info.blocked;
    btn('update').title = info.blocked ? '有更新待处理，暂时不能清理' : '';
  }
  async function run(type) {
    if (busy || signal.aborted) return;
    busy = true;
    const button = btn(type);
    button?.setAttribute('aria-busy','true');
    section.querySelectorAll('button[data-cache]').forEach(b=>b.disabled=true);
    feedback(note,'');
    try {
      const value = await app.cache(type);
      if (signal.aborted || !value) return;
      info = value;
      feedback(note,value.message || (value.released == null ? '' : '已释放 '+size(value.released)+'。'));
    } catch (error) {
      if (!signal.aborted) feedback(note,error.message,'bad');
    } finally {
      busy = false;
      button?.removeAttribute('aria-busy');
      if (!signal.aborted) paint();
    }
  }
  section.addEventListener('click',event=>{
    const button = event.target.closest('[data-cache]');
    if (!button) return;
    event.stopPropagation();
    if (!button.disabled) void run(button.dataset.cache);
  },{signal});
  signal.addEventListener('abort',app.onUpdate(state=>{
    if (!info || busy) return;
    if (['checking','downloading','ready','installing'].includes(state.phase)) btn('update').disabled = true;
    else void run('info');
  }),{once:true});
  void run('info');
}
