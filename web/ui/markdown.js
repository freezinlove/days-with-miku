import {mathTokens} from './math.js';
// Small, escaping Markdown renderer for her messages and written results:
// headings, paragraphs, lists, tables, quotes, code, bold, italics, inline code and links.

export const escapeHtml = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Absolute file paths may include spaces. Use the same link grammar for cards and inline links.
const inlineToken = /`([^`]+)`|(!?)\[([^\]]*)\]\((?:<([^<>]*?)>|((?:[a-z]:[\\/]|\\\\|\/)(?:[^()\n]|\([^()\n]*\))*)|([^\s()]*(?:\([^()]*\)[^\s()]*)*))\)/gi;

export function messageLines(source,done) {
  const masked=mathTokens(source,inlineToken,undefined,done);
  return masked.text.split('\n').map(masked.restore);
}

export function standaloneDocument(source) {
  const match = source.matchAll(inlineToken).next().value;
  if (!match || match[0] !== source || match[1] || match[2] || !match[3].trim()) return;
  const href = match[4] ?? match[5]?.trim() ?? match[6];
  if (!/\.(?:md|markdown)$/i.test(href) || /^(?:\/\/|#)/.test(href)) return;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[a-z]:[\\/]/i.test(href)) return;
  return { title: match[3].trim(), href };
}

function inlineMarkup(text, renderFile) {
  const tokens = [];
  const source = text.replaceAll('\u0000','').replace(inlineToken,
    (_, code, embed, label, spaced, local, plain) => {
      let html;
      if (code !== undefined) html = renderFile?.('',code) ?? '<code>'+escapeHtml(code)+'</code>';
      else {
        const path = spaced ?? local?.trim() ?? plain;
        html = renderFile?.(label,path,Boolean(embed)) ??
          (embed || '')+'<a'+(/^miku:(?:skill\/|settings\/resources$)/.test(path) ? ' href="#"' : '')+' data-href="'+escapeHtml(path)+'">'+escapeHtml(label)+'</a>';
      }
      return '\u0000'+(tokens.push(html)-1)+'\u0000';
    });
  const links = source.replace(/(^|[\s(])(https?:\/\/[^\s<)\u0000]+)/g, (_, pre, url) => {
    const escaped = escapeHtml(url);
    return pre + '\u0000' + (tokens.push(`<a data-href="${escaped}">${escaped}</a>`) - 1) + '\u0000';
  });
  let html = escapeHtml(links);
  html = html.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>');
  return html.replace(/\u0000(\d+)\u0000/g, (_, i) => tokens[i]);
}

export function markdown(source, renderFile) {
  const math = mathTokens(String(source).replace(/\r\n/g, '\n'),inlineToken,escapeHtml);
  const inline = text => math.restore(inlineMarkup(text,renderFile));
  const lines = math.text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (/^\s*---+\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
    if (/^```/.test(line)) {
      const body = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) body.push(lines[i]);
      i++; out.push(`<pre><code>${escapeHtml(body.join('\n'))}</code></pre>`); continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) { const level = Math.min(4, heading[1].length + 2); out.push(`<h${level}>${inline(heading[2])}</h${level}>`); i++; continue; }
    if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line), items = [];
      const start = ordered ? Number.parseInt(line, 10) : 1;
      while (i < lines.length && (ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*+]\s+/).test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ''))}</li>`); i++;
        if (ordered) while (i < lines.length && !lines[i].trim()) i++;
      }
      out.push(ordered ? `<ol${start === 1 ? '' : ` start="${start}"`}>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`); continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] || '')) {
      const cells = row => row.trim().replace(/^\||\|$/g, '').split('|').map(cell => inline(cell.trim()));
      const head = cells(line); i += 2;
      const body = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) body.push(cells(lines[i++]));
      out.push(`<table><thead><tr>${head.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quote = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) quote.push(lines[i++].replace(/^>\s?/, ''));
      out.push(`<blockquote>${inline(quote.join(' '))}</blockquote>`); continue;
    }
    if (!line.trim()) { i++; continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|\s*---+\s*$|\s*[-*+]\s|\s*\d+[.)]\s|>|\s*\|)/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    out.push(`<p>${para.map(inline).join('<br>')}</p>`);
  }
  return out.join('');
}
