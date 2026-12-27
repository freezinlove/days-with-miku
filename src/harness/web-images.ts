import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { webTarget, type Result } from './web-network.js';
import type { Picture, Region } from './web-render.js';
import type { SharedPicture } from './index.js';

export type ShareTarget = {stage:(pictures:Saved[])=>void};
type Image = Extract<Result['content'][number],{type:'image'}>;
export type Saved = {image:Image; source:string; label:string; created:number};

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
    const picture={url:parsed.href,label:clean(item.label),context:clean(item.context),width:width||undefined,height:height||undefined};
    const old=unique.get(parsed.href);
    if (!old) unique.set(parsed.href,picture);
    else {
      old.label ||= picture.label;
      old.context ||= picture.context;
      old.width ||= picture.width;
      old.height ||= picture.height;
    }
  }
  return [...unique.values()].slice(0,24);
}

type Node = DefaultTreeAdapterMap['node'];
function caption(n:Node):string {
  if ('value' in n) return n.value;
  if ('tagName' in n && ['script','style','template'].includes(n.tagName)) return '';
  return 'childNodes' in n ? n.childNodes.map(caption).join(' ').slice(0,200) : '';
}

export function pagePictures(html:string,base:string) {
  const items:Picture[]=[], assets=new Set<string>();
  let resolved=base;
  function visit(node:Node, nearby='') {
    if ('tagName' in node) {
      const name=node.tagName;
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
        const best=srcset?.split(',').map(s=>s.trim().split(/\s+/)).sort((l,r)=>parseFloat(r[1]||'1')-parseFloat(l[1]||'1'))[0]?.[0];
        const src=meta?a.content:a['data-src']||a['data-original']||a['data-lazy-src']||best||a.src;
        if (src) {
          const link=URL.parse(src,resolved);
          if (link && webTarget(link.href)) {
            assets.add(link.origin);
            items.push({url:link.href,label:a.alt||a.title,context:nearby,width:Number(a.width),height:Number(a.height)});
          }
        }
      }
      if (name==='link' && /^(stylesheet|preload)$/i.test(a.rel||'') && a.href) {
        const link=URL.parse(a.href,resolved);
        if (link && webTarget(link.href)) assets.add(link.origin);
      }
    }
    if ('childNodes' in node) for (const n of node.childNodes) visit(n,nearby);
  }
  visit(parse(html));
  const pictures=candidates(base,items);
  assets.delete(new URL(base).origin);
  return {pictures,assets:[...assets]};
}

export function pictureList(items:Picture[]) {
  const lines:string[]=[];
  let length=0;
  for (const p of items) {
    const line=[lines.length+1+'.',p.label,p.width && p.height ? p.width+'×'+p.height : '',p.context,p.url].filter(Boolean).join(' ');
    if (length+line.length>24000) break;
    lines.push(line);
    length+=line.length+1;
  }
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

// Decoded Pi images and screenshots live only in this session. Persist only
// an explicit selection, never a URL, path or image payload supplied by the model.
export class WebImages {
  private readonly recent=new Map<string,Saved>();
  private readonly sources=new Map<string,string>();
  constructor(readonly target?:ShareTarget) {}
  clear() { this.recent.clear(); this.sources.clear(); }
  note(page:string,pictures:Picture[]) {
    for (const p of pictures) this.sources.set(p.url,page);
    while (this.sources.size>256) this.sources.delete(this.sources.keys().next().value!);
  }
  private trim() {
    let bytes=0;
    for (const [id,item] of [...this.recent].reverse()) {
      if (Date.now()-item.created>15*60_000 || (bytes+=item.image.data.length)>40_000_000) this.recent.delete(id);
    }
  }
  remember(image:Image,url:string,kind='图片') {
    if (!this.target || !webTarget(url) || !/^image\/(jpeg|png|gif|webp)$/.test(image.mimeType) || !image.data) return;
    const id='pic-'+randomUUID().slice(0,12);
    const source=kind==='图片'?this.sources.get(url)||url:url;
    const label=kind+' · '+new URL(source).hostname;
    this.recent.set(id,{image,source,label,created:Date.now()});
    this.trim();
    return this.recent.has(id)?id:undefined;
  }
  async share(ids:unknown,signal?:AbortSignal):Promise<Result> {
    const fail=(error:string):Result=>({isError:true,content:[{type:'text',text:error}],details:{error}});
    const target=this.target;
    if (!target || !Array.isArray(ids) || !ids.length || ids.length>10) return fail('主聊天一次可分享 1 到 10 张已读取的图片。');
    this.trim();
    const selected=[...new Set(ids)].map(id=>this.recent.get(id));
    if (selected.some(item=>!item)) return fail('图片编号无效或已过期，请重新读取。');
    signal?.throwIfAborted();
    target.stage(selected as Saved[]);
    return {content:[{type:'text',text:'已选中 '+selected.length+' 张图片，将随本轮回复一起发送。'}],
      details:{shared:selected.length},structuredContent:{responseId:null,urls:[]}};
  }
}

// Keep the selection in memory until Pi has a final reply. No draft files
// survive failed requests, aborted tool calls or a worker process crash.
export async function savePictures(directory:string, selected:Set<Saved>, signal:AbortSignal) {
  const files:SharedPicture[]=[];
  try {
    signal.throwIfAborted();
    await mkdir(directory,{recursive:true});
    for (const {image,label,source} of selected) {
      const ext=image.mimeType.split('/')[1];
      const file=join(directory,'miku-web-'+randomUUID()+'.'+ext);
      files.push({file,label,source});
      await writeFile(file,Buffer.from(image.data,'base64'),{flag:'wx',mode:0o600,signal}).catch(e=>{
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

export function imageReply(result:Result, url:string, images:WebImages, vision:boolean, kind?:string) {
  const image=result.content.find((part):part is Image=>part.type==='image');
  if (!image || result.isError) return result;
  const id=images.remember(image,url,kind);
  const tag=(id?'图片编号 '+id+'。':'')+(vision?'':'当前模型仅接收文字，未传入图片像素。');
  const content=vision?[...result.content]:result.content.filter(p=>p.type!=='image');
  if (tag) content.push({type:'text',text:tag});
  return {...result,content,details:{...result.details as object,pictureId:id,vision}};
}

export function visualParameters(share:boolean) {
  return {
    view:{type:'string',enum:['images','image','screenshot'],description:
      'images: discover image URLs and captions on one public HTTPS page without downloading pictures. image: inspect direct image URL(s). screenshot: capture one public HTTPS page (1280×800 viewport). Omit for normal reads.'},
    region:{type:'object',description:'Optional screenshot crop in CSS pixels measured from top left.',
      required:['x','y','width','height'],additionalProperties:false,properties:{
        x:{type:'integer',minimum:0},y:{type:'integer',minimum:0},width:{type:'integer',minimum:1},height:{type:'integer',minimum:1}}},
    ...(share?{share:{type:'array',items:{type:'string'},minItems:1,maxItems:10,description:
      'Attach selected picture IDs from earlier fetch_content results to this chat reply. Use alone, only for pictures you want the user to see. No URL or file path.'}}:{}),
  };
}
