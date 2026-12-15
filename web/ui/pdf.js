import { icon } from './panel.js';

// Render one page at a time so a long local PDF does not allocate a canvas per page.
export function showPdf(holder, url, onError, onReady) {
  holder.innerHTML = `<div class="pdf-controls"><button class="ib" data-prev aria-label="上一页">${icon('back')}</button><span></span><button class="ib" data-next aria-label="下一页">${icon('back')}</button></div><canvas class="pdf-page" aria-label="PDF 正文"></canvas>`;
  const [previous,next] = holder.querySelectorAll('button');
  const label = holder.querySelector('.pdf-controls span'), canvas = holder.querySelector('canvas');
  let loading, document, rendering, number = 1, sequence = 0, closed = false;
  async function draw() {
    const current = ++sequence;
    previous.disabled = number === 1; next.disabled = number === document.numPages;
    label.textContent = number + ' / ' + document.numPages;
    rendering?.cancel();
    const page = await document.getPage(number);
    if (closed || sequence !== current) return;
    const viewport = page.getViewport({scale:1});
    const scale = Math.max(1,holder.clientWidth) / viewport.width * devicePixelRatio;
    const scaled = page.getViewport({scale});
    canvas.width = Math.ceil(scaled.width); canvas.height = Math.ceil(scaled.height);
    rendering = page.render({canvas, viewport:scaled});
    try { await rendering.promise; }
    catch (error) { if (!closed && current === sequence) throw error; }
    if (!closed && current === sequence) onReady();
  }
  async function open() {
    const pdf = await import('/pdfjs/build/pdf.min.mjs');
    if (closed) return;
    pdf.GlobalWorkerOptions.workerSrc = '/pdfjs/build/pdf.worker.min.mjs';
    const base = new URL('/pdfjs/',location.href).href;
    loading = pdf.getDocument({url, cMapUrl:base+'cmaps/', cMapPacked:true, standardFontDataUrl:base+'standard_fonts/', wasmUrl:base+'wasm/', isEvalSupported:false});
    document = await loading.promise;
    if (!closed) await draw();
  }
  previous.disabled = next.disabled = true;
  previous.onclick = () => { number--; holder.scrollTop = 0; void draw().catch(onError); };
  next.onclick = () => { number++; holder.scrollTop = 0; void draw().catch(onError); };
  void open().catch(error => { if (!closed) onError(error); });
  return () => { closed = true; rendering?.cancel(); void loading?.destroy(); };
}
