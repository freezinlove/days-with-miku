import { randomUUID } from 'node:crypto';
import { temporaryDirectory, releaseTemporary } from '../dist/cache.js';
import { imageFile, pictureInfo } from '../dist/images.js';
import { copyFile, mkdir, open, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { app, nativeImage } from 'electron';

// Only images made by this app need a private copy. Edits can produce several
// draft captures before the user sends one. Keep drafts out of backups.
const drafts = new Map();
let cache;
async function stage(kind, bytes) {
  const location = cache?.();
  if (!drafts.has(location?.path)) {
    const dir = temporaryDirectory('drafts',location);
    drafts.set(location?.path,dir);
    app.once('will-quit', () => releaseTemporary(dir));
  }
  const path = join(drafts.get(location?.path), 'miku-' + kind + '-' + randomUUID() + '.png');
  await writeFile(path, bytes, {flag:'wx', mode:0o600});
  return path;
}

export async function keepAttachments(dataDir, paths) {
  if (!drafts.size || !Array.isArray(paths)) return paths;
  const dir = join(dataDir, 'attachments');
  return Promise.all(paths.map(async path => {
    if (typeof path !== 'string' || ![...drafts.values()].includes(dirname(path))) return path;
    await mkdir(dir, {recursive:true});
    const saved = join(dir, basename(path));
    await copyFile(path, saved);
    return saved;
  }));
}

// Only the trusted room can ask for a small image. Never probe a network
// share while scrolling. Use the existing result viewer for the original.
const thumbnails = new Map();
// A bounded header read lets the renderer decide whether to pre-decode
// neighbors. Unknown dimensions never prevent an explicit open.
async function dimensions(path,size) {
  const handle = await open(path,'r');
  try {
    const bytes = Buffer.alloc(Math.min(size,64*1024));
    const {bytesRead} = await handle.read(bytes,0,bytes.length,0);
    const {width,height} = pictureInfo(bytes.subarray(0,bytesRead));
    return {width,height};
  } finally { await handle.close(); }
}

export async function attachmentInfo(path) {
  if (typeof path !== 'string' || !/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(path)) return {};
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return { missing:true };
  const size = info.size;
  if (!imageFile.test(path)) return {size};
  const key = JSON.stringify([path, size, info.mtimeMs]);
  if (!thumbnails.has(key)) {
    if (thumbnails.size >= 64) thumbnails.delete(thumbnails.keys().next().value);
    thumbnails.set(key, Promise.all([
      nativeImage.createThumbnailFromPath(path, {width:420, height:300})
        .then(image => image.isEmpty() ? undefined : image.toDataURL()).catch(() => undefined),
      dimensions(path,size).catch(() => ({})),
    ]).then(([thumbnail,dims])=>({size,thumbnail,...dims})));
  }
  return thumbnails.get(key);
}

export function registerChatAttachments(handle,getCache) {
  cache = getCache;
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
