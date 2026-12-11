// Small, escaping Markdown renderer for her messages and written results:
// headings, paragraphs, lists, tables, quotes, code, bold, italics, inline code and links.

export const escapeHtml = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function inlineMarkup(text, renderFile) {
  const tokens = [];
  // An absolute file path may contain spaces (X:\Days with Miku\…); it runs to the closing parenthesis.
  const source = text.replaceAll('\u0000','').replace(/`([^`]+)`|(!?)\[([^\]]*)\]\((?:<([^<>]*?)>|((?:[a-z]:[\\/]|\\\\|\/)(?:[^()\n]|\([^()\n]*\))*)|([^\s()]*(?:\([^()]*\)[^\s()]*)*))\)/gi,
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
  const inline = text => inlineMarkup(text,renderFile);
  const lines = String(source).replace(/\r\n/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const body = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) body.push(lines[i]);
      i++; out.push(`<pre><code>${escapeHtml(body.join('\n'))}</code></pre>`); continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) { const level = Math.min(4, heading[1].length + 2); out.push(`<h${level}>${inline(heading[2])}</h${level}>`); i++; continue; }
    if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line), items = [];
      while (i < lines.length && (ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*+]\s+/).test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ''))}</li>`); i++;
      }
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`); continue;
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
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|\s*[-*+]\s|\s*\d+[.)]\s|>|\s*\|)/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    out.push(`<p>${para.map(inline).join('<br>')}</p>`);
  }
  return out.join('');
}
