// Her reply is one text; the chat shows it as messages. A blank line starts the next bubble,
// a `::: 标题` … `:::` block is a card, and a known `[表情:编号]` is a sticker, even inside a paragraph.
// While the reply is still streaming, the unfinished tail is left out (the chat shows typing dots).
import { stickerTag } from './stickers.js';

const fence = /^\s*```/;

export function segments(text, done) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let block = [], card = null, code = false;
  const flush = () => {
    const body = block.join('\n').trim();
    block = [];
    if (!body) return;
    // A known sticker written inside a paragraph is still its own message, in place.
    let text = '';
    const bubble = () => { if (text.trim()) out.push({ kind: 'bubble', text: text.trim() }); text = ''; };
    for (const piece of body.includes('```') ? [body] : body.split(/(\[表情[:：][^\]]*\])/)) {
      const tag = stickerTag(piece);
      if (tag) { bubble(); out.push({ kind: 'sticker', tag }); } else text += piece;
    }
    bubble();
  };
  for (const line of lines) {
    if (card) {
      if (!code && /^\s*:::\s*$/.test(line)) { out.push({ kind: 'card', title: card.title, text: card.lines.join('\n').trim() }); card = null; continue; }
      if (fence.test(line)) code = !code;
      card.lines.push(line);
      continue;
    }
    const open = !code && /^\s*:::\s*(\S.*)$/.exec(line);
    if (open) { flush(); card = { title: open[1].trim(), lines: [] }; continue; }
    if (fence.test(line)) code = !code;
    if (!code && !line.trim()) { flush(); continue; }
    block.push(line);
  }
  if (card) {
    // An unclosed card is still being written; a finished reply shows what it has.
    if (done) out.push({ kind: 'card', title: card.title, text: card.lines.join('\n').trim() });
    return { parts: out, pending: !done };
  }
  if (done) { flush(); return { parts: out, pending: false }; }
  // Streaming: the last paragraph is complete only once a blank line has followed it.
  const pending = block.some(line => line.trim());
  return { parts: out, pending };
}

/** One line of plain text for the collapsed preview. */
export function plainLine(part) {
  if (part.kind === 'sticker') return '[表情]';
  const text = part.kind === 'card' ? part.title : part.text;
  return text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*_>#|]/g, '').replace(/\s+/g, ' ').trim();
}
