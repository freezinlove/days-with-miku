// The same tokenizer is used before splitting bubbles and before Markdown.
// Without an escape function the caller gets the original source back.
export function mathTokens(source, inlineToken, escape, done=true) {
  const tokens=[];
  source=source.replace(/[\u0001\u0002]/g,'');
  const pattern=new RegExp('^\x60\x60\x60[^\\n]*\\n[\\s\\S]*?(?:^\x60\x60\x60[^\\n]*|(?![\\s\\S]))|'+inlineToken.source+
    String.raw`|https?:\/\/\S+|\\[\\$]|\\\[|\$\$|\\\([^\n]*?\\\)|(?<!\$)\$(?![\s$])(?:\\\$|[^$\n])+?(?<!\s)\$(?![\d$])`,'gim');
  let text='', previous=0, match;
  while ((match=pattern.exec(source))) {
    let raw=match[0];
    const display=raw==='$$' || raw==='\\[';
    if (!display && !raw.startsWith('\\(') && !raw.startsWith('$')) continue;
    if (display) {
      // A new card or code fence ends a malformed block. At end of stream
      // release the original lines for normal paragraph parsing.
      const rest=source.slice(pattern.lastIndex,pattern.lastIndex+16000);
      const limit=rest.search(/\n[ \t]*(?:\x60{3}|:::|\[表情[:：]|\[[^\]\n]+\]\()/);
      const end=rest.indexOf(raw==='$$'?'$$':'\\]');
      // Recover at a fresh opener rather than consuming the next equation.
      if (end>=0 && (raw==='$$' ? /\n[ \t]*$/.test(rest.slice(0,end)) &&
          /^\$\$[^\s$]/.test(rest.slice(end)) && rest.indexOf('$$',end+2)>=0
        : rest.slice(0,end).includes('\\['))) continue;
      if (limit>=0 && (end<0 || limit<end)) continue;
      if (end<0 && (done || rest.length===16000)) continue;
      pattern.lastIndex+=end<0 ? rest.length : end+2;
      raw=source.slice(match.index,pattern.lastIndex);
    } else if (/^\$\d+(?:[,.]\d+)*(?:[，。；！？、：]|[,.](?!\d)|\s*\p{Script=Han}|\s+[a-z]{2,}\b)/iu.test(raw)) {
      // The closing $ could be the opener of the next formula.
      pattern.lastIndex--;
      continue;
    }
    if (raw.length>16000) continue;
    text+=source.slice(previous,match.index)+'\u0001'+tokens.length+'\u0002';
    previous=pattern.lastIndex;
    tokens.push(escape?'<miku-math'+(display?' class="math-block"':'')+'>'+escape(raw)+'</miku-math>':raw);
  }
  return {text:text+source.slice(previous),restore:html=>html.replace(/\u0001(\d+)\u0002/g,(_,i)=>tokens[i])};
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
