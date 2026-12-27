import { icon } from './panel.js';
import { showPdf } from './pdf.js';
import { escapeHtml as esc, markdown } from './markdown.js';

export const fileName = path => path.split(/[\\/]/).pop();
const groups = {
  page: ['html','htm'], image: ['png','jpg','jpeg','gif','webp','svg','avif','bmp'],
  video: ['mp4','webm','mov','ogv'], audio: ['mp3','ogg','wav','m4a','flac','opus','aac'],
  code: ['js','mjs','cjs','jsx','ts','tsx','css','scss','py','sh','ps1','rs','go','java','c','cpp','h','cs','json','yaml','yml','toml','sql','vue','svelte'],
  table: ['csv','tsv'], document: ['md','markdown','txt'], pdf: ['pdf'],
};
export function fileKind(path) {
  const ext = path.split('.').pop().toLowerCase();
  return Object.keys(groups).find(kind => groups[kind].includes(ext)) || 'file';
}
export async function mountPlayer(holder,kind) {
  const root = '/videojs/';
  await Promise.all([import(root + kind + '-neutral.js'), import(root + 'locales/zh-CN.js')]);
  holder.innerHTML = `<media-i18n lang="zh-CN"><${kind}-player><${kind}-neutral-skin><${kind} playsinline preload="metadata"></${kind}></${kind}-neutral-skin></${kind}-player></media-i18n>`;
  return holder.querySelector(kind);
}

export function showResult(holder,{task,runId,file,desktop,annotate,onPlayback,previousHeight,scrollTop = 0, pagePosition,onMissing,onPreview,onImageChange,renderMarkdown = markdown}) {
  let closed = false, url, detach, media, reading, refreshError, hasText = false;
  const kind = fileKind(file), isText = ['table','document','code'].includes(kind);
  // Keep the list or previous tab's space until this preview can size itself.
  holder.setAttribute('aria-busy','true');
  if (previousHeight) holder.style.setProperty('--preview-height', previousHeight + 'px');
  let dismiss;
  function ready() {
    if (closed || !holder.hasAttribute('aria-busy')) return;
    holder.removeAttribute('aria-busy');
    dismiss = onPreview?.(holder,kind);
  }
  function stopPreview() {
    holder.removeAttribute('aria-busy');
    dismiss?.();
  }
  function unsupported() {
    stopPreview();
    holder.className = 'wb';
    holder.innerHTML = '<div class="file-state"><b>暂不支持预览此格式</b><button data-file-open="folder">在资源管理器中显示</button></div>';
  }
  function failure(message) {
    if (closed) return;
    stopPreview();
    holder.className = 'wb';
    const missing = /^(?:原位置找不到|文件不存在)/.test(message);
    onMissing(missing);
    holder.innerHTML = '<div class="file-state"><b>' + (missing ? '找不到此文件' : esc(message)) +
      '</b><span>' + esc(file) + '</span><button data-retry-file>重试</button></div>';
  }
  async function load() {
    url = await desktop.preview.open(task?.id,file,runId);
    if (closed) return desktop.preview.close(url);
    onMissing(false);
    if (kind === 'page' || kind === 'image') {
      holder.className = kind === 'page' ? 'canvas' : 'image-result';
      let canvas = holder, resize;
      if (kind === 'image') {
        holder.innerHTML = '<div class="image-scroll"><div class="canvas"></div></div>';
        const actions = holder.parentElement.querySelector('.file-actions');
        actions.querySelector('[data-file-open]').insertAdjacentHTML('beforebegin','<button class="ib image-zoom" aria-label="放大图片">'+icon('search')+'</button>');
        const viewport = holder.querySelector('.image-scroll'), zoom = actions.querySelector('.image-zoom');
        canvas = viewport.firstElementChild;
        const fit = () => {
          canvas.style.width = viewport.clientWidth + 'px'; canvas.style.height = viewport.clientHeight + 'px';
        };
        fit(); resize = new ResizeObserver(fit); resize.observe(viewport);
        if (!task) canvas.onclick = () => zoom.click();
        zoom.onclick = () => {
          const enlarge = canvas.style.zoom !== '2';
          viewport.classList.toggle('zoomed',enlarge);
          canvas.style.zoom = enlarge ? '2' : '1'; zoom.setAttribute('aria-label',enlarge ? '适应面板' : '放大图片');
        };
      }
      canvas.innerHTML = kind === 'page' ? '<iframe class="page-frame" title="网页成果" sandbox="allow-scripts allow-same-origin"></iframe>' : '<img class="page-img" alt="图片成果">';
      const surface = canvas.firstElementChild;
      surface.addEventListener('load',ready,{once:true});
      if (kind === 'image') surface.addEventListener('load',() => {
        holder.style.aspectRatio = surface.naturalWidth+' / '+surface.naturalHeight;
      });
      surface.addEventListener('error',() => failure('无法显示 ' + file));
      const detachMarks = task && annotate(canvas,task,file,holder);
      detach = () => { resize?.disconnect(); detachMarks?.(); };
      if (kind === 'page' && pagePosition) {
        const receive = e => {
          if (e.source !== surface.contentWindow || e.origin !== new URL(url).origin) return;
          if (e.data?.kind === 'result-size' && Number.isFinite(e.data.height)) {
            holder.style.height = Math.ceil(e.data.height)+'px';
          } else if (e.data?.kind === 'result-scroll') {
            pagePosition.x = e.data.x; pagePosition.y = e.data.y;
          }
        };
        window.addEventListener('message',receive);
        const clear = detach;
        detach = () => { window.removeEventListener('message',receive); clear(); };
        surface.addEventListener('load',() => surface.contentWindow.postMessage({kind:'restore-scroll',...pagePosition},new URL(url).origin));
      }
      surface.src = url;
    } else if (kind === 'video' || kind === 'audio') {
      holder.className = 'media-result ' + kind;
      media = await mountPlayer(holder,kind);
      if (closed) return;
      media.addEventListener('loadedmetadata',ready,{once:true});
      media.onplay = () => onPlayback(true);
      media.onpause = media.onended = () => onPlayback(false);
      media.onerror = () => { onPlayback(false); unsupported(); };
      media.src = url;
    } else if (kind === 'pdf') {
      detach = showPdf(holder,url,error => failure('无法读取 PDF：' + error.message),ready);
    } else if (isText) await showText();
    else unsupported();
  }
  function showTable(text, top) {
    const {data} = window.Papa.parse(text,{ delimiter: /\.tsv$/i.test(file) ? '\t' : ',', skipEmptyLines:true });
    const row = (values,tag) => '<tr>' + values.map(v=>`<${tag}>${esc(v)}</${tag}>`).join('') + '</tr>';
    holder.innerHTML = '<table class="result-table"><thead>' + row(data[0] || [],'th') + '</thead><tbody></tbody></table>';
    const body = holder.querySelector('tbody');
    // Append in place so selections survive across batches and the input stays usable.
    let index = 1, restored;
    function append() {
      if (closed || !holder.contains(body)) return;
      if (top && restored !== undefined && holder.scrollTop !== restored) top = 0;
      let html = '', cells = 0;
      while (index < data.length && cells < 1600) {
        cells += data[index].length;
        html += row(data[index++],'td');
      }
      body.insertAdjacentHTML('beforeend', html);
      if (top) {
        holder.scrollTop = top;
        restored = holder.scrollTop;
        if (restored >= top - 1) top = 0;
      }
      if (index < data.length) setTimeout(append, 0);
    }
    append();
  }
  async function showText() {
    reading?.abort();
    reading = new AbortController();
    const {signal} = reading;
    try {
      const res = await fetch(url, {signal});
      if (!res.ok) throw Error(res.status === 404 ? '原位置找不到 ' + file : '无法读取此文件');
      const text = await res.text();
      const hljs = kind === 'code' && (await import('/syntax/highlight.min.js')).default;
      if (signal.aborted) return;
      const top = hasText ? holder.scrollTop : scrollTop;
      refreshError?.remove();
      if (kind === 'table') showTable(text, top);
      else if (hljs) {
        const language = file.split('.').pop().toLowerCase();
        const lang = ({mjs:'js',cjs:'js',jsx:'js',tsx:'ts',ps1:'powershell'})[language] || language;
        const code = hljs.getLanguage(lang) ? hljs.highlight(text,{language:lang}).value : esc(text);
        const numbers = text.trimEnd().split('\n').map((_,i)=>i+1).join('\n');
        holder.innerHTML = '<div class="source-view"><pre class="line-numbers" aria-hidden="true">'+numbers+'</pre><pre>'+code+'</pre></div>';
      } else {
        holder.innerHTML = '<article class="doc md">' + (/\.txt$/i.test(file) ? '<div class="plain-text">' + esc(text) + '</div>' : renderMarkdown(text)) + '</article>';
        holder.querySelectorAll('a[data-href]').forEach(link => link.setAttribute('href', '#'));
      }
      if (kind !== 'table') holder.scrollTop = top;
      hasText = true;
      ready();
    } catch (error) {
      if (signal.aborted) return;
      if (!hasText) return failure(error.message);
      refreshError ??= document.createElement('div');
      refreshError.className = 'reload-error';
      refreshError.setAttribute('role','status');
      refreshError.textContent = '文件刷新失败，仍显示上次的内容。';
      holder.before(refreshError);
    }
  }
  // When the file changes on disk the view reloads in place and keeps its position.
  async function reload() {
    if (closed || !url) return;
    if (kind === 'page') holder.querySelector('iframe')?.setAttribute('src',url);
    else if (kind === 'image') {
      const img = holder.querySelector('img');
      if (img) img.src = url + '?v=' + Date.now();
      onImageChange?.();
    }
    else if (isText) await showText();
  }
  const stopWatching = desktop.preview.onChanged?.(host => { if (url && new URL(url).hostname === host) void reload(); });
  void load().then(() => { if (!closed && !isText) holder.scrollTop = scrollTop; }).catch(error => failure(error.message.replace(/^Error invoking remote method .*?: Error: /,'')));
  return () => {
    closed = true; stopPreview(); reading?.abort(); refreshError?.remove(); detach?.(); stopWatching?.();
    if (media) { media.onplay = media.onpause = media.onerror = media.onended = null; media.pause(); media.removeAttribute('src'); media.load(); onPlayback(false); }
    if (url) void desktop.preview.close(url);
  };
}
