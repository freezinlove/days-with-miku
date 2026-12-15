import stickers from '../../shared/stickers.json' with { type: 'json' };
import { turnPage } from './motion.js';
import { escapeHtml } from './markdown.js';

export { stickers };
const meanings = new Map(stickers);

// Earlier conversations used named emoji. Keep their original appearance on read.
const glyphs = new Map([
  ['开心', '😄'], ['喜欢', '🥰'], ['得意', '😎'], ['惊讶', '😮'], ['疑惑', '🤔'],
  ['委屈', '🥺'], ['生气', '😠'], ['困', '😪'], ['无语', '😑'], ['收到', '👌'],
]);

export const stickerText = tag => `[表情:${tag}]`;

/** The tag when the whole text is one known sticker, otherwise undefined. */
export function stickerTag(text) {
  const tag = /^\s*\[表情[:：]\s*([^\]\s]+)\s*\]\s*$/.exec(text)?.[1];
  return meanings.has(tag) || glyphs.has(tag) ? tag : undefined;
}

export function stickerHtml(tag) {
  const meaning = meanings.get(tag);
  if (meaning) {
    const src = new URL(`../media/stickers/${tag}.jpg`, import.meta.url).href;
    return `<img class="sticker" src="${escapeHtml(src)}" alt="${escapeHtml(meaning)}" draggable="false">`;
  }
  return glyphs.has(tag) ? `<span class="sticker" role="img" aria-label="${tag}">${glyphs.get(tag)}</span>` : '';
}

// Keep the current page while this window is open, including between consecutive sends.
export function mountStickerPicker(picker, pick, onPageChange) {
  const size = 10, count = Math.ceil(stickers.length / size);
  const grid = picker.querySelector('.sticker-grid'), dots = picker.querySelector('.sticker-dots');
  const [prev, next] = picker.querySelectorAll('.sticker-pages > button');
  grid.innerHTML = stickers.map(([tag, label]) =>
    `<button data-sticker="${tag}" title="${escapeHtml(label)}">${stickerHtml(tag)}</button>`).join('');
  const items = [...grid.children];
  let current;
  function show(page) {
    if (page === current) return;
    if (current !== undefined) {
      onPageChange();
      turnPage(grid, Math.sign(page - current));
    }
    current = page;
    prev.disabled = page === 0;
    next.disabled = page === count - 1;
    items.forEach((button, index) => { button.hidden = Math.floor(index / size) !== page; });
    for (const button of dots.children) button.setAttribute('aria-pressed', String(button === dots.children[page]));
  }
  prev.onclick = () => show(current - 1);
  next.onclick = () => show(current + 1);
  for (let page = 0; page < count; page++) {
    const button = document.createElement('button');
    button.setAttribute('aria-label', `表情第 ${page + 1} 页`);
    button.onclick = () => show(page);
    dots.append(button);
  }
  grid.onclick = event => {
    const tag = event.target.closest('[data-sticker]')?.dataset.sticker;
    if (tag) pick(stickerText(tag));
  };
  show(0);
}
