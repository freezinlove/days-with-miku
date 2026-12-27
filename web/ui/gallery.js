import { icon } from './panel.js';

export function imageViewport(holder,task=false) {
  holder.innerHTML = '<div class="image-scroll"><div class="canvas"></div></div>';
  const actions = holder.parentElement.querySelector('.file-actions');
  actions.querySelector('[data-file-open]').insertAdjacentHTML('beforebegin','<button class="ib image-zoom" aria-label="放大图片">'+icon('search')+'</button>');
  const viewport = holder.querySelector('.image-scroll'), zoom = actions.querySelector('.image-zoom');
  const canvas = viewport.firstElementChild;
  const fit = () => {
    canvas.style.width = viewport.clientWidth + 'px'; canvas.style.height = viewport.clientHeight + 'px';
  };
  fit(); const resize = new ResizeObserver(fit); resize.observe(viewport);
  if (!task) canvas.onclick = () => zoom.click();
  zoom.onclick = () => {
    const enlarge = canvas.style.zoom !== '2';
    viewport.classList.toggle('zoomed',enlarge);
    canvas.style.zoom = enlarge ? '2' : '1'; zoom.setAttribute('aria-label',enlarge ? '适应面板' : '放大图片');
  };
  return {canvas,resize,zoom};
}

// Each gallery retains only its active photo and neighbors. Previews carry
// both a local URL and a file watcher, so eviction also closes the preview.
export function createGallery(holder,desktop,photos,changed) {
  holder.className='image-result';
  const {canvas,resize,zoom}=imageViewport(holder);
  const budget=128*1024*1024, cache=new Map();
  let active, generation=0, idle, closed=false;

  function drop(photo) {
    const entry=cache.get(photo);
    if (!entry) return;
    cache.delete(photo);
    if (entry.url) void desktop.preview.close(entry.url);
    if (entry.img && entry.img.parentNode!==canvas) entry.img.removeAttribute('src');
  }
  function load(photo) {
    const hit=cache.get(photo);
    if (hit) return hit.ready;
    const entry={};
    cache.set(photo,entry);
    entry.ready=(async()=>{
      const url=await desktop.preview.open(undefined,photo.file);
      if (cache.get(photo)!==entry) { void desktop.preview.close(url); return; }
      entry.url=url;
      const img=entry.img=new Image();
      img.className='page-img';
      img.alt=photo.label || '图片成果';
      img.src=url;
      await img.decode();
      if (cache.get(photo)!==entry) return;
      entry.bytes=img.naturalWidth*img.naturalHeight*4;
      return img;
    })().catch(error=>{
      if (cache.get(photo)===entry) drop(photo);
      throw error;
    });
    return entry.ready;
  }
  function neighbors(i) {
    return [...new Set([photos[(i+1)%photos.length],photos[(i+photos.length-1)%photos.length]])];
  }
  async function warm(i,version) {
    let used=cache.get(active)?.bytes ?? budget;
    for (const photo of neighbors(i)) {
      if (closed || version!==generation) return;
      if (used>=budget) { drop(photo); continue; }
      try { await load(photo); } catch { continue; }
      if (closed || version!==generation) return;
      const size=cache.get(photo)?.bytes ?? 0;
      if (used+size>budget) drop(photo);
      else used+=size;
    }
  }
  async function show(i,refresh=false) {
    const version=++generation;
    cancelIdleCallback(idle);
    active=photos[i];
    if (refresh) drop(active);
    const keep=new Set([active,...neighbors(i)]);
    for (const photo of cache.keys()) if (!keep.has(photo)) drop(photo);
    holder.setAttribute('aria-busy','true');
    try {
      const image=await load(active);
      if (closed || version!==generation || !image) return;
      if (canvas.style.zoom==='2' && !refresh) zoom.click();
      canvas.replaceChildren(image);
      zoom.disabled=false;
      changed(false,refresh);
      idle=requestIdleCallback(()=>void warm(i,version),{timeout:450});
    } catch {
      if (closed || version!==generation) return;
      if (canvas.style.zoom==='2') zoom.click();
      zoom.disabled=true;
      canvas.innerHTML='<div class="file-state"><b>图片暂不可用</b><button data-retry-file>重试</button></div>';
      changed(true,refresh);
    } finally {
      if (!closed && version===generation) holder.removeAttribute('aria-busy');
    }
  }
  const stop=desktop.preview.onChanged?.(host=>{
    for (const [photo,entry] of cache) {
      if (!entry.url || new URL(entry.url).hostname!==host) continue;
      delete photo.info;
      if (photo===active) void show(photos.indexOf(photo),true);
      else drop(photo);
      break;
    }
  });
  return {show,close() {
    closed=true;
    cancelIdleCallback(idle);
    resize.disconnect();
    stop?.();
    for (const photo of cache.keys()) drop(photo);
  }};
}
