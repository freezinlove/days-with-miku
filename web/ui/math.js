// Protect formulas before Markdown interprets *, | and backslashes. The
// original source remains selectable even if the optional renderer fails.
export function mathTokens(source, inlineToken, escape) {
  const tokens=[];
  const pattern=new RegExp('^\x60\x60\x60[^\\n]*\\n[\\s\\S]*?(?:^\x60\x60\x60[^\\n]*|(?![\\s\\S]))|'+inlineToken.source+
    String.raw`|https?:\/\/\S+|\\[\\$]|\\\[[\s\S]*?\\\]|\\\([^\n]*?\\\)|\$\$[\s\S]*?\$\$|(?<!\$)\$(?![\s$])(?:\\\$|[^$\n])+?(?<!\s)\$(?![\d$])`,'gim');
  const text=source.replace(/[\u0001\u0002]/g,'').replace(pattern,raw=>{
    const display=raw.startsWith('$$') || raw.startsWith('\\[');
    if (!display && !raw.startsWith('\\(') && !raw.startsWith('$')) return raw;
    if (raw.length>16000 || /^\$[\d,.]+(?:\s*(?:USD|元))?\$$/i.test(raw)) return raw;
    tokens.push('<miku-math'+(display?' class="math-block"':'')+'>'+escape(raw)+'</miku-math>');
    return '\u0001'+(tokens.length-1)+'\u0002';
  });
  return {text,restore:html=>html.replace(/\u0001(\d+)\u0002/g,(_,i)=>tokens[i])};
}

let renderer;
function loadMath() {
  if (!renderer) {
    const css=document.createElement('link');
    css.rel='stylesheet';
    css.href='/katex/katex.min.css';
    const style=new Promise((resolve,reject)=>{css.onload=resolve;css.onerror=reject;});
    document.head.append(css);
    renderer=Promise.all([import('/katex/katex.mjs'),style]).then(([module])=>module.default);
  }
  return renderer;
}

export function selectedText(selection) {
  if (!selection?.rangeCount || selection.isCollapsed) return '';
  const range=selection.getRangeAt(0).cloneRange();
  const math=node=>(node.nodeType===1?node:node.parentElement)?.closest('miku-math');
  const start=math(range.startContainer), end=math(range.endContainer);
  if (start) range.setStartBefore(start);
  if (end) range.setEndAfter(end);
  const content=range.cloneContents();
  const expressions=content.querySelectorAll('miku-math');
  if (!expressions.length) return selection.toString();
  for (const item of expressions) item.replaceWith(item.dataset.source ?? item.textContent);
  for (const br of content.querySelectorAll('br')) br.replaceWith('\n');
  for (const p of content.querySelectorAll('p,li,h3,h4,tr')) p.append('\n');
  return content.textContent.trim();
}

if (globalThis.customElements) {
  customElements.define('miku-math',class extends HTMLElement {
    async connectedCallback() {
      if (this.dataset.source) return;
      const raw=this.textContent;
      if (!raw) return;
      this.dataset.source=raw;
      const width=raw.startsWith('$') && !raw.startsWith('$$')?1:2;
      const displayMode=this.classList.contains('math-block');
      try {
        const katex=await loadMath();
        if (!this.isConnected) {delete this.dataset.source;return;}
        katex.render(raw.slice(width,-width),this,{displayMode,trust:false,throwOnError:true,
          strict:'ignore',maxSize:20,maxExpand:400,output:'htmlAndMathml'});
      } catch { this.textContent=raw; }
    }
  });
  document.addEventListener('copy',event=>{
    const selection=getSelection();
    if (!event.clipboardData || !selection?.rangeCount || selection.isCollapsed) return;
    const range=selection.getRangeAt(0);
    const root=range.commonAncestorContainer;
    if (!root.parentElement?.closest('miku-math') && !root.matches?.('miku-math') &&
        !Array.from(root.querySelectorAll?.('miku-math') ?? []).some(item=>range.intersectsNode(item))) return;
    event.clipboardData.setData('text/plain',selectedText(selection));
    event.preventDefault();
  });
}
