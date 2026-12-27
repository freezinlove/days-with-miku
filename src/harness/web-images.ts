import { randomUUID,createHash } from 'node:crypto';
import { mkdir, writeFile, unlink, readFile } from 'node:fs/promises';
import { resizeImage } from '@earendil-works/pi-coding-agent';
import { imageMime, pictureInfo, modelPixels, maxWebImageBytes, imageTooLarge } from '../images.js';
import { temporaryDirectory, releaseTemporary, cacheLimit, pictureBudget } from '../cache.js';
import { identity } from '../storage-files.js';
import { join } from 'node:path';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { webTarget, type Result } from './web-network.js';
import type { Picture, Region } from './web-render.js';
import type { SharedPicture } from './index.js';

export type ShareTarget = {stage:(pictures:Saved[])=>void};
type Image = Extract<Result['content'][number],{type:'image'}>;
type Original = {size:number;digest:string;file:string; version:string; dispose:()=>void};
export type Saved = {id:string;digest:string;image:Image; source:string; label:string; created:number; original?:Original; selected?:boolean; release?:()=>void};

export function regionOf(value:unknown):Region|undefined {
  if (!value || typeof value!=='object') return;
  const {x,y,width,height}=value as Region;
  if ([x,y,width,height].every(Number.isInteger) && x>=0 && y>=0 && width>0 && height>0 &&
      x+width<=1280 && y+height<=800) return {x,y,width,height};
}

const clean=(value?:string)=>value?.replace(/\s+/g,' ').trim().slice(0,150);
export function candidates(base:string, input:Picture[]) {
  const unique = new Map<string,Picture>();
  for (const item of input) {
    const parsed = item.url && URL.parse(item.url,base);
    if (!parsed || parsed.href.length>2048 || !webTarget(parsed.href)) continue;
    parsed.hash='';
    const {width,height}=item;
    if ((width && width<60) || (height && height<60) || /\.(?:svg|ico)$/i.test(parsed.pathname) ||
      /(?:^|[\/_.-])(?:ads?|avatar|favicon|icon|logo|sprite|tracking|pixel|banner-ad|spacer|placeholder)(?:[\/_.-]|$)/i.test(parsed.pathname)) continue;
    const picture={url:parsed.href,label:clean(item.label),context:clean(item.context),width:width||undefined,height:height||undefined,priority:item.priority};
    const old=unique.get(parsed.href);
    if (!old) unique.set(parsed.href,picture);
    else {
      old.label ||= picture.label;
      old.context ||= picture.context;
      old.width ||= picture.width;
      old.height ||= picture.height;
      old.priority=Math.max(old.priority??0,picture.priority??0);
    }
  }
  const score=(p:Picture)=>(p.priority??0)+(p.label?1:0)+(p.context?1:0)+
    ((p.width??0)>=400 && (p.height??0)>=240 ? 2 : 0);
  return [...unique.values()].sort((a,b)=>score(b)-score(a));
}

// A srcset URL runs to whitespace, not to the first comma. CDN transforms
// such as /c_fill,w_800/ must survive verbatim. Only rank w/x descriptors.
export function bestImageSource(value:string) {
  let best='', weight=0;
  const candidates=/[^\s,]\S*/g;
  let match;
  while ((match=candidates.exec(value))) {
    const token=match[0];
    let descriptor='';
    if (!token.endsWith(',')) {
      const next=value.indexOf(',',candidates.lastIndex);
      descriptor=value.slice(candidates.lastIndex,next<0?undefined:next).trim();
      candidates.lastIndex=next<0?value.length:next+1;
    }
    if (descriptor && !/^(?:\d+w|(?:\d+\.?\d*|\.\d+)x)$/.test(descriptor)) continue;
    const size=descriptor?parseFloat(descriptor):1;
    if (size>weight && !/^data:/i.test(token)) { best=token.replace(/,+$/,''); weight=size; }
  }
  return best;
}

type Node = DefaultTreeAdapterMap['node'];
function caption(n:Node):string {
  if ('value' in n) return n.value;
  if ('tagName' in n && ['script','style','template'].includes(n.tagName)) return '';
  return 'childNodes' in n ? n.childNodes.map(caption).join(' ').slice(0,200) : '';
}

export function pagePictures(html:string,base:string) {
  const items:Picture[]=[], assets=new Set<string>();
  let resolved=base, scripts=false, lazy=false;
  function visit(node:Node, nearby='', priority=0) {
    if ('tagName' in node) {
      const name=node.tagName;
      if (name==='script') scripts=true;
      if (['nav','header','footer','aside'].includes(name)) priority=-5;
      else if (priority>=0 && ['main','article','figure'].includes(name)) priority=2;
      if (['script','style','template','noscript'].includes(name)) return;
      const a=Object.fromEntries(node.attrs.map(attr=>[attr.name,attr.value]));
      if (name==='base' && a.href && resolved===base) {
        const next=URL.parse(a.href,base);
        if (next && webTarget(next.href)) resolved=next.href;
      }
      if (name==='figure') {
        const fig=node.childNodes.find(n=>'tagName' in n && n.tagName==='figcaption');
        if (fig) nearby=caption(fig);
      } else if (name==='p' && node.childNodes.some(n=>'tagName' in n && n.tagName==='img')) nearby=caption(node);
      const meta=name==='meta' && /^(og:image(:url)?|twitter:image(:src)?)$/i.test(a.property||a.name||'');
      if (name==='img' || (name==='source' && node.parentNode && 'tagName' in node.parentNode && node.parentNode.tagName==='picture') || meta) {
        const srcset=a['data-srcset'] || a.srcset;
        const best=srcset && bestImageSource(srcset);
        if (priority>=0 && (a['data-src'] || a['data-srcset'] || a['data-lazy-src'] ||
            name==='img' && !a.src && !best)) lazy=true;
        const src=meta?a.content:a['data-src']||a['data-original']||a['data-lazy-src']||best||a.src;
        if (src) {
          const link=URL.parse(src,resolved);
          if (link && webTarget(link.href)) {
            assets.add(link.origin);
            items.push({url:link.href,label:a.alt||a.title,context:nearby,width:Number(a.width),height:Number(a.height),priority:meta?-1:priority});
          }
        }
      }
      if (name==='link' && /^(stylesheet|preload)$/i.test(a.rel||'') && a.href) {
        const link=URL.parse(a.href,resolved);
        if (link && webTarget(link.href)) assets.add(link.origin);
      }
    }
    if ('childNodes' in node) for (const n of node.childNodes) visit(n,nearby,priority);
  }
  visit(parse(html));
  const pictures=candidates(base,items);
  assets.delete(new URL(base).origin);
  const rich=pictures.filter(p=>(p.priority??0)>=0 && (p.label || p.context || (p.width??0)>=400)).length>=4;
  const dynamic=scripts && (!rich || lazy || /(?:data-gallery|data-carousel|swiper-container|data-lazy|createElement\(\s*['"]img['"])/i.test(html));
  return {pictures,assets:[...assets],dynamic};
}

export function pictureList(items:Picture[],offset=0,id?:string) {
  const lines:string[]=[];
  let length=0;
  for (const p of items.slice(offset,offset+24)) {
    const line=[offset+lines.length+1+'.',p.label,p.width && p.height ? p.width+'×'+p.height : '',p.context,p.url].filter(Boolean).join(' ');
    if (length+line.length>24000) break;
    lines.push(line);
    length+=line.length+1;
  }
  const next=offset+lines.length;
  if (next<items.length) lines.push('还有 '+(items.length-next)+' 张候选。使用同一网址和 view="images", imageOffset='+next+(id?' 和 imageListId="'+id+'"':'')+' 继续查看。');
  if (id) lines.unshift('imageListId="'+id+'"。用 view="image"、imageListId 和 indices 选择编号，无需重写网址。');
  return lines.join('\n');
}

// Ordinary readable results already contain Markdown image references.
// Remember their source without issuing a second HTTP request.
export function embeddedPictures(base:string,text:string) {
  if (!text.includes('![')) return [];
  const entries:Picture[]=[];
  for (const match of text.matchAll(/!\[([^\]\n]{0,180})\]\(<?([^\s)>]{1,2048})>?(?:\s+"[^"\n]*")?\)/g)) {
    entries.push({url:match[2]!,label:match[1]});
    if (entries.length===160) break;
  }
  return candidates(base,entries);
}

// One session owns both the gallery snapshots and its temporary originals.
// Durable attachments live separately and are never swept here.
const pictureLifetime=60*60_000;
const galleryLifetime=15*60_000;
export class WebImages {
  private readonly recent=new Map<string,Saved>();
  private readonly sources=new Map<string,string>();
  private readonly galleries=new Map<string,{id:string;items:Picture[];created:number;failed:Set<string>;dynamic:boolean}>();
  private budget=cacheLimit;
  private checkedAt=0;
  constructor(readonly target?:ShareTarget) {}
  clear() {
    for (const item of this.recent.values()) if (!item.selected) item.release?.();
    this.recent.clear();
    this.sources.clear();
    this.galleries.clear();
  }
  note(page:string,pictures:Picture[]) {
    for (const p of pictures) this.sources.set(p.url,page);
    while (this.sources.size>256) this.sources.delete(this.sources.keys().next().value!);
  }
  snapshot(page:string, id?:unknown) {
    const g=this.galleries.get(page);
    if (!g || Date.now()-g.created>=galleryLifetime || (id!==undefined && g.id!==id)) return;
    return g;
  }
  gallery(page:string,items:Picture[],dynamic=false,extend?:string) {
    if (extend) {
      const existing=this.snapshot(page,extend);
      if (!existing) throw Error('图片列表已过期，请重新获取。');
      // Never re-sort a list the model has already seen. Preserve its ID,
      // indices, known failures and expiry while appending new URLs.
      const known=new Set(existing.items.map(p=>p.url));
      const before=existing.items.length;
      for (const item of items) if (!known.has(item.url)) existing.items.push(item);
      existing.dynamic=true;
      const added=existing.items.length-before;
      return (added ? '动态补充了 '+added+' 张。\n':'动态检查完毕，没有新增图片。\n')+
        this.page(page,added?before:0,extend);
    }
    this.galleries.delete(page);
    for (const [key,g] of this.galleries) {
      if (Date.now()-g.created>=galleryLifetime || this.galleries.size>=8) this.galleries.delete(key);
    }
    this.galleries.set(page,{id:'gallery-'+randomUUID(),items,created:Date.now(),failed:new Set(),dynamic});
    return this.page(page,0)!;
  }
  page(page:string,offset:number,id?:unknown) {
    const gallery=this.snapshot(page,id);
    if (!gallery) return;
    this.note(page,gallery.items.slice(offset,offset+24));
    const list=gallery.items.length>offset ? pictureList(gallery.items,offset,gallery.id) : '没有更多合适的图片。';
    return gallery.dynamic ? list : list+'\n以上是静态候选。如需补充动态图片，用同一网址、view="images"、dynamic=true 和原 imageListId。';
  }
  pick(id:unknown,indices:unknown) {
    const entry=[...this.galleries].find(([,g])=>g.id===id);
    if (!entry || Date.now()-entry[1].created>=galleryLifetime) throw Error('图片列表已过期，请重新获取。');
    const [page,g]=entry;
    if (!Array.isArray(indices) || !indices.length || indices.some(i=>!Number.isSafeInteger(i) || i<1 || i>g.items.length))
      throw Error('图片序号超出列表范围。');
    const photos=[...new Set(indices)].map(i=>g.items[i-1]!);
    this.note(page,photos);
    return {urls:photos.map(p=>p.url), failed:g.failed};
  }
  async checkBudget() {
    if (Date.now()-this.checkedAt<30_000) return;
    this.checkedAt=Date.now();
    this.budget=await pictureBudget();
  }
  private trim() {
    let memory=0, disk=0;
    for (const item of this.recent.values()) if (item.selected) disk+=item.original?.size ?? 0;
    for (const item of [...this.recent.values()].reverse()) {
      if (item.selected) continue;
      if (Date.now()-item.created>=pictureLifetime || (item.original
          ? (disk+=item.original.size)>this.budget
          : (memory+=item.image.data.length)>40_000_000)) item.release?.();
    }
  }
  remember(image:Image,url:string,kind='图片',original?:Original) {
    if (!this.target || !webTarget(url) || !imageMime.test(image.mimeType) || !image.data) return;
    const id='pic-'+randomUUID();
    const source=kind==='图片'?this.sources.get(url)||url:url;
    const label=kind+' · '+new URL(source).hostname;
    const digest=original?.digest ?? createHash('sha256').update(image.data,'base64').digest('hex');
    const saved:Saved={image:original?{...image,data:''}:image,source,label,created:Date.now(),original,id,digest};
    const expire=setTimeout(()=>{ if (!saved.selected) saved.release?.(); },pictureLifetime);
    expire.unref();
    saved.release=()=>{
      clearTimeout(expire);
      this.recent.delete(id);
      original?.dispose();
    };
    this.recent.set(id,saved);
    this.trim();
    return this.recent.has(id)?id:undefined;
  }
  async share(ids:unknown,signal?:AbortSignal):Promise<Result> {
    const fail=(error:string):Result=>({isError:true,content:[{type:'text',text:error}],details:{error}});
    const target=this.target;
    if (!target || !Array.isArray(ids) || !ids.length) return fail('请在主聊天里指定已读取的图片编号。');
    this.trim();
    const chosen=new Map<string,Saved>();
    const staged=new Set([...this.recent.values()].filter(p=>p.selected).map(p=>p.digest));
    for (const id of ids) {
      const item=this.recent.get(id);
      if (!item) return fail('图片编号无效或已过期，请重新读取。');
      if (!chosen.has(item.digest) && !staged.has(item.digest)) chosen.set(item.digest,item);
    }
    signal?.throwIfAborted();
    const selected=[...chosen.values()];
    if (selected.length) target.stage(selected);
    for (const item of selected) item.selected=true;
    const text=selected.length?'已选中 '+selected.length+' 张图片，将随本轮回复一起发送。':'已选过这些图片，本轮只发送一次。';
    return {content:[{type:'text',text}],details:{shared:selected.length,selectedPictureIds:selected.map(p=>p.id)},
      structuredContent:{responseId:null,urls:[]}};
  }
}

// Publish only after a final reply. Remove just this attempt's files on failure.
export async function savePictures(directory:string, selected:Set<Saved>, signal:AbortSignal) {
  const files:SharedPicture[]=[];
  try {
    signal.throwIfAborted();
    await mkdir(directory,{recursive:true});
    for (const {id,image,label,source,original} of selected) {
      signal.throwIfAborted();
      let bytes:Buffer;
      if (original) {
        if (identity(original.file).version!==original.version) throw Error('图片文件已变化。');
        bytes=await readFile(original.file,{signal});
        if (identity(original.file).version!==original.version) throw Error('图片文件已变化。');
      } else bytes=Buffer.from(image.data,'base64');
      const ext=image.mimeType.split('/')[1];
      const file=join(directory,'miku-web-'+randomUUID()+'.'+ext);
      files.push({file,label,source,pictureId:id});
      await writeFile(file,bytes,{flag:'wx',mode:0o600,signal}).catch(e=>{
        if (e.code==='EEXIST') files.pop();
        throw e;
      });
      signal.throwIfAborted();
    }
    return files;
  } catch (error) {
    await Promise.allSettled(files.map(p=>unlink(p.file)));
    signal.throwIfAborted();
    throw Error('图片保存失败。');
  }
}

// Keep the exact network bytes off the Pi transcript. Only the independently
// resized preview goes into the model's tool result.
export async function originalReply(url:string, raw:Image, images:WebImages, vision:boolean,signal?:AbortSignal):Promise<Result> {
  const bytes=Buffer.from(raw.data,'base64');
  if (bytes.length>maxWebImageBytes) throw Error(imageTooLarge);
  const info=pictureInfo(bytes);
  const mime=info.mimeType;
  if (mime!==raw.mimeType) throw Error('此链接未返回可用的图片。');
  const pixels=await modelPixels(bytes,info);
  const preview=await resizeImage(pixels.bytes,pixels.mimeType);
  signal?.throwIfAborted();
  if (!preview) throw Error('无法解码这张图片。');
  const label='原图 '+info.width+'×'+info.height+'，预览 '+preview.width+'×'+preview.height;
  const image:Image={type:'image',mimeType:preview.mimeType,data:preview.data};
  const row={url,title:'图片',content:label,mimeType:mime,error:null};
  const result:Result={content:[{type:'text',text:label},image],details:{},structuredContent:{responseId:null,urls:[row]}};
  if (!images.target) return imageReply(result,url,images,vision);
  await images.checkBudget();
  signal?.throwIfAborted();
  const dir=temporaryDirectory('pictures');
  const file=join(dir,'original.'+mime.slice(6));
  try {
    await writeFile(file,bytes,{flag:'wx',mode:0o600,signal});
    signal?.throwIfAborted();
    const version=identity(file).version;
    const digest=createHash('sha256').update(bytes).digest('hex');
    const original={file,version,digest,size:bytes.length,dispose:()=>{
      try { if (identity(file).version===version) releaseTemporary(dir); } catch { /* file replaced */ }
    }};
    return imageReply(result,url,images,vision,undefined,original,mime);
  } catch (error) { releaseTemporary(dir); throw error; }
}

export function imageReply(result:Result, url:string, images:WebImages, vision:boolean, kind?:string,original?:Original,originalMime?:string) {
  const image=result.content.find((part):part is Image=>part.type==='image');
  if (!image || result.isError) return result;
  const id=images.remember(originalMime?{...image,mimeType:originalMime}:image,url,kind,original);
  if (!id) original?.dispose();
  const tag=(id?'图片编号 '+id+'。':'')+(vision?'':'当前模型仅接收文字，未传入图片像素。');
  const content=vision?[...result.content]:result.content.filter(p=>p.type!=='image');
  if (tag) content.push({type:'text',text:tag});
  return {...result,content,details:{...result.details as object,pictureId:id,vision}};
}

export function visualParameters(share:boolean) {
  return {
    view:{type:'string',enum:['images','image','screenshot'],description:
      'images: discover image URLs and captions on one public HTTPS page without downloading pictures. image: inspect direct image URL(s). screenshot: capture one public HTTPS page (1280×800 viewport). Omit for normal reads.'},
    imageListId:{type:'string',description:'Use with view=image and indices to inspect exact listed images, or with view=images, url and imageOffset to continue the snapshot.'},
    dynamic:{type:'boolean',description:'For view=images only. Set true with the same URL and imageListId to append JavaScript-loaded pictures if the static list was insufficient. Omit list ID and dynamic for a fresh list.'},
    indices:{type:'array',items:{type:'integer',minimum:1},minItems:1,description:'For view=image, choose 1-based indices from imageListId instead of passing URLs. Prefer this for discovered images.'},
    imageOffset:{type:'integer',minimum:0,description:'For view=images, continue at the next offset returned by the previous page.'},
    region:{type:'object',description:'Optional screenshot crop in CSS pixels measured from top left.',
      required:['x','y','width','height'],additionalProperties:false,properties:{
        x:{type:'integer',minimum:0},y:{type:'integer',minimum:0},width:{type:'integer',minimum:1},height:{type:'integer',minimum:1}}},
    ...(share?{share:{type:'array',items:{type:'string'},minItems:1,description:
      'Attach selected picture IDs from earlier fetch_content results to this chat reply. Use alone, only for pictures you want the user to see. No URL or file path.'}}:{}),
  };
}
