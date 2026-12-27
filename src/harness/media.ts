import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import type { ContextEvent, ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { loadPhoton } from './native.js';
import { lstat, readFile } from 'node:fs/promises';
import { resizeImage, type SessionManager } from '@earendil-works/pi-coding-agent';
import { modelPixels } from '../images.js';

const seen = '[图片已省略：这张图之前看过，看完得出的结论仍然有效。为了给新图腾地方才拿掉的；重新读会把别的图挤掉，不要全部重读。]';
const notSent = '[图片已省略：这张图这次放不下，没有发出去。需要的话单独再读一次；还放不下就不用它，并照实说明。]';
const maxImages = 50;
const maxBytes = 20_000_000;

// The application resolves chat references to files. Pi references are
// resolved only against this session's already-loaded branch, never by path.
export async function recallImages(manager:SessionManager, selected:unknown, signal?:AbortSignal) {
  const refs=selected as {entry:string;indices:number[]} | {file:string;label:string}[];
  const content:(TextContent|ImageContent)[]=[];
  let remaining=maxBytes;
  const add=(image:ImageContent)=>{
    if (image.data.length>remaining || content.length>=maxImages) throw Error('所选图片超过一次查看的容量，请分批查看。');
    remaining-=image.data.length;
    content.push(image);
  };
  const preview=async(data:Buffer)=>{
    const {bytes,mimeType}=await modelPixels(data);
    const resized=await resizeImage(bytes,mimeType);
    signal?.throwIfAborted();
    if (!resized) throw Error('无法解码这张聊天图片。');
    add({type:'image',mimeType:resized.mimeType,data:resized.data});
  };
  signal?.throwIfAborted();
  if (!Array.isArray(refs)) {
    const e=manager.getBranch().find(e=>e.id===refs.entry);
    if (e?.type!=='message' || (e.message.role!=='user' && e.message.role!=='toolResult') ||
        !Array.isArray(e.message.content)) throw Error('这张图不在当前聊天记录中。');
    const images=e.message.content.filter((p):p is ImageContent=>p.type==='image');
    for (const n of refs.indices) {
      const image=images[n-1];
      if (!image || image.type!=='image') throw Error('没有这张聊天图片。');
      // Older user entries may predate preview resizing. Don't put an
      // oversized original back into a request that already rejected it.
      if (image.data.length>maxBytes) await preview(Buffer.from(image.data,'base64'));
      else add(image);
    }
  } else {
    for (const {file} of refs) {
      signal?.throwIfAborted();
      const info=await lstat(file).catch(()=>null);
      if (!info?.isFile()) throw Error('原图片已移动或不可用，请说明情况。');
      const bytes=await readFile(file,{signal}).catch(()=>{
        signal?.throwIfAborted();
        throw Error('原图片已移动或不可用，请说明情况。');
      });
      await preview(bytes);
    }
  }
  return {content,details:{}};
}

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
type Slot = { message:number; block:number; bytes:number; user:boolean; ordinal:number; pictureId?:string };
const fits = (count: number, bytes: number) => count <= maxImages && bytes <= maxBytes;

/** Replay image batches without changing the transcript or moving old cuts. */
export function limitRequestImages(messages: Messages, firstAfterCompaction?: number, reference?:(slot:Slot)=>string,
    published?:ReadonlyMap<string,string[]>): Messages {
  if (firstAfterCompaction === undefined) {
    const summary = messages.find(message => message.role === 'compactionSummary');
    if (summary) firstAfterCompaction = messages.findIndex(message => message.timestamp > summary.timestamp);
  }
  if (firstAfterCompaction === -1) firstAfterCompaction = messages.length;

  let active:Slot[] = [], batch:Slot[] = [], lastUser:Slot[] = [], lastTool:Slot[] = [];
  let selected:string[]|undefined, lastShared:string[]|undefined;
  const bytes = (slots:Slot[]) => slots.reduce((sum,slot)=>sum+slot.bytes,0);
  const notes = new Map<number, Map<number, string>>();
  const omit = (slot: Slot, note: string) => {
    const blocks = notes.get(slot.message) ?? new Map<number, string>();
    blocks.set(slot.block, note + (reference?.(slot) ?? ''));
    notes.set(slot.message, blocks);
  };
  // Replay the same decisions after reopening. Don't touch previous images
  // until a hard boundary, and don't evict them for an unsendable new image.
  const cut = (incoming:Slot[]=[]) => {
    // The incoming batch always wins. Keep the latest user input and the
    // last group actually delivered to chat. A later inspection isn't a share.
    const keep = new Set(incoming);
    let size=bytes(incoming);
    const shared=lastShared && active.filter(s=>s.pictureId && lastShared!.includes(s.pictureId));
    const previousTool = shared?.length ? shared : lastTool;
    for (const group of [lastUser,previousTool]) {
      for (const slot of [...group].reverse()) {
        if (!keep.has(slot) && active.includes(slot) && fits(keep.size+1,size+slot.bytes)) {
          keep.add(slot);
          size+=slot.bytes;
        }
      }
    }
    for (const slot of active) if (!keep.has(slot)) omit(slot,seen);
    active = active.filter(slot=>keep.has(slot));
  };
  const finishBatch = () => {
    if (!batch.length) return;
    const incoming:Slot[]=[];
    let size=0;
    for (const slot of batch.reverse()) {
      if (!fits(incoming.length+1,size+slot.bytes)) omit(slot,notSent);
      else { incoming.push(slot); size+=slot.bytes; }
    }
    batch=[];
    if (!incoming.length) return;
    incoming.reverse();
    const user=incoming.filter(slot=>slot.user), tool=incoming.filter(slot=>!slot.user);
    if (user.length) lastUser=user;
    if (tool.length) lastTool=tool;
    if (!fits(active.length+incoming.length,bytes(active)+size)) {
      cut(incoming);
    }
    active.push(...incoming);
  };

  for (let i = 0; i <= messages.length; i++) {
    if (i === firstAfterCompaction) {
      finishBatch();
      cut();
    }
    const message = messages[i];
    if (!message) break;
    if (message.role === 'assistant') {
      finishBatch();
      if (selected && message.stopReason!=='toolUse') {
        lastShared=selected;
        selected=undefined;
      }
    }
    else if ((message.role === 'user' || message.role === 'toolResult' || message.role === 'custom') && Array.isArray(message.content)) {
      const meta=message.role==='toolResult' ? message.details as {
        pictureId?:string; pictureIds?:string[]; selectedPictureIds?:string[];
      }|undefined : undefined;
      if (published && Array.isArray(meta?.selectedPictureIds)) {
        for (const id of meta.selectedPictureIds) selected=published.get(id) ?? selected;
      }
      let ordinal=0;
      for (const [block, part] of message.content.entries()) {
        if (part.type !== 'image') continue;
        const pictureId=meta?.pictureIds?.[ordinal] ?? meta?.pictureId;
        batch.push({message:i,block,bytes:part.data.length,user:message.role==='user',ordinal:++ordinal,pictureId});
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

export const media = (recall:boolean,published?:ReadonlyMap<string,string[]>): ExtensionFactory => pi => {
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
    // References identify the saved message, never a filesystem path. Build
    // this lookup only for a main-chat request that actually needs a cut.
    let ids:Map<string,string|undefined>|undefined;
    const key=(m:Messages[number])=>JSON.stringify([m.role,m.timestamp,m.role==='toolResult'?m.toolCallId:'']);
    const limited = limitRequestImages(messages, boundary, recall ? slot=>{
      if (!ids) {
        ids=new Map();
        for (const e of sessionManager.getBranch()) {
          if (e.type!=='message' || !['user','toolResult'].includes(e.message.role)) continue;
          const k=key(e.message);
          ids.set(k,ids.has(k)?undefined:e.id);
        }
      }
      const id=ids.get(key(messages[slot.message]!));
      return id?' [chat_view_image: pi:'+id+' / '+slot.ordinal+']':'';
    }:undefined,published);
    if (limited !== messages) return { messages: limited };
  });
};
