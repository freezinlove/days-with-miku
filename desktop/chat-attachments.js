import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { app, nativeImage } from 'electron';

// Only images made by this app need a private copy. Edits can produce several
// draft captures before the user sends one. Keep drafts out of backups.
let drafts;
async function stage(kind, bytes) {
  if (!drafts) {
    drafts = mkdtempSync(join(app.getPath('temp'), 'miku-drafts-'));
    app.once('will-quit', () => { try { rmSync(drafts, {recursive:true, force:true}); } catch { /* Still in use. */ } });
  }
  const path = join(drafts, 'miku-' + kind + '-' + randomUUID() + '.png');
  await writeFile(path, bytes, {flag:'wx', mode:0o600});
  return path;
}

export async function keepAttachments(dataDir, paths) {
  if (!drafts || !Array.isArray(paths)) return paths;
  const dir = join(dataDir, 'attachments');
  return Promise.all(paths.map(async path => {
    if (typeof path !== 'string' || dirname(path) !== drafts) return path;
    await mkdir(dir, {recursive:true});
    const saved = join(dir, basename(path));
    await copyFile(path, saved);
    return saved;
  }));
}

// Only the trusted room can ask for a small image. Never probe a network
// share while scrolling. Use the existing result viewer for the original.
const thumbnails = new Map();
export async function attachmentInfo(path) {
  if (typeof path !== 'string' || !/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(path)) return {};
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return { missing:true };
  const size = info.size;
  if (!/\.(?:png|jpe?g|webp|gif|avif)$/i.test(path)) return {size};
  const key = JSON.stringify([path, size, info.mtimeMs]);
  if (!thumbnails.has(key)) {
    if (thumbnails.size >= 64) thumbnails.delete(thumbnails.keys().next().value);
    thumbnails.set(key, nativeImage.createThumbnailFromPath(path, {width:420, height:300})
      .then(image => image.isEmpty() ? undefined : image.toDataURL()).catch(() => undefined));
  }
  return {size, thumbnail:await thumbnails.get(key)};
}

export function registerChatAttachments(handle) {
  handle('files:info', (_, path) => attachmentInfo(path));
  handle('files:capture', async (event, rect) => {
    const image = await event.sender.capturePage(rect);
    if (image.isEmpty()) throw Error('未能截取批注画面。');
    return stage('annotation', image.toPNG());
  });
  handle('files:paste', (_, bytes) => {
    if (!(bytes instanceof Uint8Array)) throw Error('无法读取粘贴的图片。');
    const image = nativeImage.createFromBuffer(Buffer.from(bytes));
    if (image.isEmpty()) throw Error('无法读取粘贴的图片。');
    return stage('paste', image.toPNG());
  });
}
