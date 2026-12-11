// Runs inside the result document. Only annotation data crosses to the desktop page.
(() => {
  // The preview shows the app's thin scrollbars; a page's own scrollbar styles still win.
  const thin = document.createElement('style');
  thin.textContent = '::-webkit-scrollbar{width:10px;height:10px}::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}'
    + '::-webkit-scrollbar-button{display:none}::-webkit-scrollbar-thumb{background:rgba(128,128,128,.45);border-radius:10px;border:2px solid transparent;background-clip:padding-box}';
  (document.head || document.documentElement).prepend(thin);
  const appOrigin = 'miku://app';
  const originals = new Map();
  let tool;
  function report(kind, el, fields = {}) {
    const { x, y, width: w, height: h } = el.getBoundingClientRect();
    const tag = el.localName;
    const sel = el.id ? tag + '#' + el.id : [tag, ...[...el.classList].slice(0, 2)].join('.');
    parent.postMessage({ kind, sel, r: { x, y, w, h }, ...fields }, appOrigin);
  }
  addEventListener('message', e => {
    if (e.source !== parent || e.origin !== appOrigin) return;
    if (e.data?.kind === 'restore-scroll') { scrollTo(e.data.x || 0,e.data.y || 0); return; }
    if (e.data?.kind !== 'annotation') return;
    tool = e.data.tool;
    for (const [el, text] of originals) el.textContent = text;
    originals.clear();
    for (const note of e.data.edits) {
      const el = document.querySelector(note.target);
      if (el) { if (!originals.has(el)) originals.set(el, el.textContent); el.textContent = note.to; }
    }
  });
  addEventListener('scroll', () => parent.postMessage({kind:'result-scroll',x:scrollX,y:scrollY},appOrigin), {passive:true});
  addEventListener('DOMContentLoaded', () => {
    const root = document.documentElement;
    const reportSize = () => {
      // The root includes collapsed margins around the first and last blocks.
      const height = Math.ceil(root.getBoundingClientRect().height);
      parent.postMessage({kind:'result-size',height},appOrigin);
    };
    new ResizeObserver(reportSize).observe(root);
    reportSize();
  });
  addEventListener('mousemove', e => {
    if (tool === 'select' && e.target instanceof Element) report('hover', e.target);
  });
  addEventListener('click', e => {
    const el = e.target;
    if (!(el instanceof HTMLElement) || !['select', 'type'].includes(tool) || el.isContentEditable) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (tool === 'select') return report('select', el);
    const from = el.textContent, parts = [];
    for (let n = el; n.parentElement; n = n.parentElement) parts.unshift(':nth-child(' + ([...n.parentElement.children].indexOf(n) + 1) + ')');
    const target = ['html', ...parts].join(' > ');
    el.contentEditable = 'true'; el.focus();
    el.addEventListener('blur', () => {
      el.contentEditable = 'false';
      const to = el.textContent.trim();
      if (to && to !== from) {
        if (!originals.has(el)) originals.set(el, from);
        report('edit', el, { target, to, from: from.trim().slice(0, 40) });
      } else el.textContent = from;
    }, { once: true });
  }, true);
})();
