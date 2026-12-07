// The ten stickers. Each one stands for an emotion tag; both sides send only the tag `[表情:标签]`,
// and the model never sees the picture. The glyphs are placeholders until the sticker art is ready.
export const stickers = [
  ['开心', '😄'], ['喜欢', '🥰'], ['得意', '😎'], ['惊讶', '😮'], ['疑惑', '🤔'],
  ['委屈', '🥺'], ['生气', '😠'], ['困', '😪'], ['无语', '😑'], ['收到', '👌'],
];
const glyphs = new Map(stickers);

export const stickerText = tag => `[表情:${tag}]`;

/** The tag when the whole text is one known sticker, otherwise undefined. */
export function stickerTag(text) {
  const tag = /^\s*\[表情[:：]\s*([^\]\s]+)\s*\]\s*$/.exec(text)?.[1];
  return glyphs.has(tag) ? tag : undefined;
}

export const stickerHtml = tag => `<span class="sticker" role="img" aria-label="${tag}">${glyphs.get(tag)}</span>`;
