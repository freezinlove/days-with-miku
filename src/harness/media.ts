import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import type { ContextEvent, ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { loadPhoton } from './native.js';

const seen = '[图片已省略：这张图之前看过，看完得出的结论仍然有效。为了给新图腾地方才拿掉的；重新读会把别的图挤掉，不要全部重读。]';
const notSent = '[图片已省略：这张图这次放不下，没有发出去。需要的话单独再读一次；还放不下就不用它，并照实说明。]';
const maxImages = 50;
const maxBytes = 15_000_000;

async function compressImage<T extends TextContent | ImageContent>(image: T): Promise<T> {
  if (image.type !== 'image' || image.mimeType === 'image/jpeg') return image;
  const bytes = Buffer.from(image.data, 'base64');
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return image;
  try {
    const photon = await loadPhoton();
    if (!photon) return image;
    const decoded = photon.PhotonImage.new_from_byteslice(bytes);
    try {
      const rgba = decoded.get_raw_pixels();
      for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return image;
      const jpeg = decoded.get_bytes_jpeg(85);
      if (jpeg.length < bytes.length) return { ...image, mimeType: 'image/jpeg', data: Buffer.from(jpeg).toString('base64') };
    } finally {
      decoded.free();
    }
  } catch {
    // Keep the original on decode failure, just as Pi's tool normalization does.
  }
  return image;
}

export async function compressImages<T extends TextContent | ImageContent>(content: T[]): Promise<T[]> {
  let compressed: T[] | undefined;
  for (const [i, block] of content.entries()) {
    if (block.type !== 'image') continue;
    const image = await compressImage(block);
    if (image !== block) (compressed ??= content.slice())[i] = image;
  }
  return compressed ?? content;
}

type Messages = ContextEvent['messages'];
type Slot = { message: number; block: number; bytes: number };
const fits = (count: number, bytes: number) => count <= maxImages && bytes <= maxBytes;

/** Replay image batches without changing the transcript or moving old cuts. */
export function limitRequestImages(messages: Messages, firstAfterCompaction?: number): Messages {
  if (firstAfterCompaction === undefined) {
    const summary = messages.find(message => message.role === 'compactionSummary');
    if (summary) firstAfterCompaction = messages.findIndex(message => message.timestamp > summary.timestamp);
  }
  if (firstAfterCompaction === -1) firstAfterCompaction = messages.length;

  let active: Slot[] = [], latest: Slot[] = [], batch: Slot[] = [];
  let activeBytes = 0, latestBytes = 0, batchBytes = 0;
  const notes = new Map<number, Map<number, string>>();
  const omit = (slot: Slot, note: string) => {
    const blocks = notes.get(slot.message) ?? new Map<number, string>();
    blocks.set(slot.block, note);
    notes.set(slot.message, blocks);
  };
  const finishBatch = () => {
    if (!batch.length) return;
    if (!fits(active.length + batch.length, activeBytes + batchBytes)) {
      for (const slot of active) omit(slot, seen);
      active = [];
      activeBytes = 0;
    }
    latest = [];
    latestBytes = 0;
    for (let i = batch.length - 1; i >= 0; i--) {
      const slot = batch[i]!;
      if (!fits(latest.length + 1, latestBytes + slot.bytes)) omit(slot, notSent);
      else {
        latest.push(slot);
        latestBytes += slot.bytes;
      }
    }
    active.push(...latest);
    activeBytes += latestBytes;
    batch = [];
    batchBytes = 0;
  };

  for (let i = 0; i <= messages.length; i++) {
    if (i === firstAfterCompaction) {
      finishBatch();
      for (const slot of active.slice(0, active.length - latest.length)) omit(slot, seen);
      active = latest.slice();
      activeBytes = latestBytes;
    }
    const message = messages[i];
    if (!message) break;
    if (message.role === 'assistant') finishBatch();
    else if ((message.role === 'user' || message.role === 'toolResult' || message.role === 'custom') && Array.isArray(message.content)) {
      for (const [block, part] of message.content.entries()) {
        if (part.type !== 'image') continue;
        batch.push({ message: i, block, bytes: part.data.length });
        batchBytes += part.data.length;
      }
    }
  }
  finishBatch();

  return notes.size ? messages.map((message, i) => {
    const blocks = notes.get(i);
    if (!blocks || (message.role !== 'user' && message.role !== 'toolResult' && message.role !== 'custom') ||
        !Array.isArray(message.content)) return message;
    const content = message.content.map((part, j): TextContent | ImageContent => {
      const text = blocks.get(j);
      return text === undefined ? part : { type: 'text', text };
    });
    return { ...message, content };
  }) : messages;
}

export const media: ExtensionFactory = pi => {
  pi.on('tool_result', async event => {
    const content = await compressImages(event.content);
    if (content !== event.content) return { content, structuredContent: event.structuredContent };
  });
  pi.on('context', ({ messages }, { sessionManager }) => {
    let boundary: number | undefined;
    if (messages.some(message => message.role === 'compactionSummary')) {
      // Pi projects the summary *ahead* of the kept tail, even though it was appended after it.
      // The first child of that entry is the first post-compaction entry, including on same-ms ties.
      const { entries } = sessionManager.buildSessionProjection();
      const first = entries[0]?.sourceEntry;
      if (first?.type === 'compaction') {
        const after = entries.findIndex(entry => entry.sourceEntry.parentId === first.id);
        const visible = entries.flatMap(entry => entry.messages).filter(message => message.role !== 'system');
        if (visible.every((message, i) => message.role === messages[i]?.role && message.timestamp === messages[i]?.timestamp)) {
          boundary = (after < 0 ? visible : entries.slice(0, after).flatMap(entry => entry.messages)
            .filter(message => message.role !== 'system')).length;
        }
      }
    }
    const limited = limitRequestImages(messages, boundary);
    if (limited !== messages) return { messages: limited };
  });
};
