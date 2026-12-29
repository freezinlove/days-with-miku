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
  let active, displayed, generation=0, idle, closed=false;

  function drop(photo) {
    const entry=cache.get(photo);
    if (!entry) return;
    cache.delete(photo);
    if (entry.url) void desktop.preview.close(entry.url);
    if (entry.img && entry.img.parentNode!==canvas) entry.img.removeAttribute('src');
  }
  function load(photo, estimate=0) {
    const hit=cache.get(photo);
    if (hit) return hit.ready;
    // Reserve the cost while decoding, even if navigation starts a new warm-up.
    const entry={bytes:estimate};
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
  function used() {
    let bytes=0;
    for (const entry of cache.values()) bytes+=entry.bytes ?? 0;
    return bytes;
  }
  async function warm(i,version) {
    for (const photo of neighbors(i)) {
      if (closed || version!==generation) return;
      if (cache.has(photo) || used()>=budget) continue;
      try {
        const {width,height}=await (photo.info ?? desktop.files.info(photo.file));
        if (closed || version!==generation) return;
        const estimate=width*height*4;
        if (!(width>0 && height>0) || used()+estimate>budget) continue;
        await load(photo,estimate);
        if (version===generation && used()>budget) drop(photo);
      } catch { /* Optional preloads must not interrupt navigation. */ }
    }
  }
  async function show(i,refresh=false) {
    const version=++generation;
    cancelIdleCallback(idle);
    active=photos[i];
    if (refresh) drop(active);
    const keep=new Set([active,...neighbors(i)]);
    for (const [photo,entry] of cache) {
      // A superseded manual load has no estimate. Do not silently keep it
      // as a preload when the user reverses direction before decode.
      if (photo!==active && photo!==displayed && (!keep.has(photo) || !entry.bytes)) drop(photo);
    }
    holder.setAttribute('aria-busy','true');
    let image;
    try {
      image=await load(active);
    } catch {
      if (closed || version!==generation) return;
      if (displayed && active!==displayed) {
        active=displayed;
        changed(i,refresh,true,true);
        return;
      }
      displayed=undefined;
      if (canvas.style.zoom==='2') zoom.click();
      zoom.disabled=true;
      canvas.innerHTML='<div class="file-state"><b>图片暂不可用</b><button data-retry-file>重试</button></div>';
      changed(i,refresh,true);
      return;
    } finally {
      if (!closed && version===generation) holder.removeAttribute('aria-busy');
    }
    if (closed || version!==generation || !image) return;
    if (canvas.style.zoom==='2' && !refresh) zoom.click();
    canvas.replaceChildren(image);
    zoom.disabled=false;
    displayed=active;
    for (const photo of cache.keys()) if (photo!==active && (!keep.has(photo) || used()>budget)) drop(photo);
    changed(i,refresh,false);
    idle=requestIdleCallback(()=>void warm(i,version),{timeout:450});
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
