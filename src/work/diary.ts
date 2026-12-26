import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DiaryAuthor, DiaryComment, DiaryPage, DiaryReply } from '../protocol.js';
import { journalDay, journalEntry, journalSections, type DiaryUpdate } from '../companion/index.js';
import type { WorkStore } from './store.js';

function localDate(now: number) {
  const d = new Date(now);
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
}

function checkDate(date: string, now: number) {
  if (typeof date !== 'string') throw new Error('请选择有效的日记日期。');
  const parsed = Date.parse(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed) ||
      new Date(parsed).toISOString().slice(0,10) !== date || date > localDate(now)) throw new Error('请选择有效的日记日期。');
}

function content(text: string) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('内容不能为空。');
  return text.trim();
}

// All segments originate from validated dates and authors. Reject junctions and links, including dangling ones.
function fileIn(root: string, ...parts: string[]) {
  let path = root;
  for (const part of ['', ...parts]) {
    path = join(path,part);
    if (lstatSync(path, {throwIfNoEntry:false})?.isSymbolicLink()) throw new Error('日记路径不能是链接。');
  }
  return path;
}
function read(path: string) {
  try { return readFileSync(path,'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw error; }
}
export function replaceNote(path: string, text: string) {
  const dir = dirname(path);
  mkdirSync(dir,{recursive:true});
  const temp = join(dir,'.' + randomUUID() + '.tmp');
  try {
    writeFileSync(temp,text,{flag:'wx',mode:0o600});
    renameSync(temp,path);
  } finally { rmSync(temp,{force:true}); }
}

interface Change { date:string; diary:DiaryAuthor; at:string; comment?:number }
type ReplyRef = Change & { comment:number };
interface PendingWrite {
  ref: Change;
  before: string;
  after: string;
  publication?: string;
}
const digest = (text:string) => createHash('sha256').update(text).digest('hex');
const journalMarker = 'journal';
const journalDigest = (date:string, body:string) => digest(JSON.stringify(['journal',date,body]));

/** All diary writes run synchronously in the work process. One pending file can need reconciliation. */
export class Diary {
  constructor(private root:string, private store:WorkStore, private now:()=>number, private changed:()=>void) {}

  private file(date:string, suffix:string) {
    return fileIn(this.root,'diary',date.slice(0,7),date.slice(8) + suffix);
  }
  private month(date:string) {
    return fileIn(this.root,'journal',date.slice(0,7) + '.md');
  }
  private pending() { return this.store.life<Change[]>('diary-changes') ?? []; }
  private replies() { return this.store.life<ReplyRef[]>('diary-replies') ?? []; }
  private published() { return this.store.life<string[]>('diary-published') ?? []; }
  private target({date,diary,comment}:Change) {
    if (comment !== undefined) return this.file(date,'.'+diary+'.jsonl');
    return diary === 'user' ? this.file(date,'.md') : this.month(date);
  }

  private register({ref,publication}:PendingWrite) {
    this.store.transaction(()=>{
      if (publication) {
        const published = [...this.published(),publication];
        if (ref.comment === undefined) published.push(journalMarker);
        this.store.saveLife('diary-published',published);
        if (ref.comment !== undefined) this.store.saveLife('diary-replies',[...this.replies(),ref]);
      } else {
        this.store.saveLife('diary-changes',[...this.pending(),ref]);
      }
      this.store.saveLife('diary-write',null);
    });
    this.changed();
  }

  // A restart can only complete bookkeeping. Never replay a file write or a model action.
  recover() {
    const write=this.store.life<PendingWrite>('diary-write');
    if (!write) return;
    const actual=digest(read(this.target(write.ref)));
    if (actual === write.after) return this.register(write);
    this.store.saveLife('diary-write',null);
    if (actual !== write.before) throw new Error('日记在保存中断后又有变动，已保留磁盘原文，请核对。');
  }

  private saveFile(ref:Change, text:string, publication?:string) {
    const path=this.target(ref);
    const write={ref,before:digest(read(path)),after:digest(text),publication};
    this.store.saveLife('diary-write',write);
    replaceNote(path,text);
    try { this.register(write); }
    catch (cause) { throw new Error('日记已写入，后台登记未完成。请核对原文，不要重复提交。',{cause}); }
  }

  page(date:string, diary:DiaryAuthor): DiaryPage {
    checkDate(date,this.now());
    if (diary !== 'user' && diary !== 'miku') throw new Error('日记作者无效。');
    const text = diary === 'user' ? read(this.file(date,'.md')) : journalDay(read(this.month(date)),date);
    return {date,diary,text,comments:this.comments(date,diary)};
  }

  private comments(date:string, diary:DiaryAuthor): DiaryComment[] {
    const lines = read(this.file(date,'.'+diary+'.jsonl')).split(/\r?\n/).filter(Boolean);
    return lines.map(line=>{
      const item = JSON.parse(line);
      if (!item || !['miku','user'].includes(item.author) || typeof item.text !== 'string' ||
          typeof item.at !== 'string' || !Number.isFinite(Date.parse(item.at))) throw new Error('日记留言格式有误。');
      return item;
    });
  }

  save(date:string, text:string, expected:string) {
    this.recover();
    const page = this.page(date,'user');
    if (page.text !== expected) return;
    content(text);
    if (text !== expected)
      this.saveFile({date,diary:'user',at:new Date(this.now()).toISOString()},text);
    return {...page,text};
  }

  comment({date,diary,text}:DiaryReply, author:DiaryAuthor, stale?:(current:string)=>boolean) {
    this.recover();
    const page = this.page(date,diary);
    if (!page.text.trim()) throw new Error('这一天没有这篇日记。');
    const body=content(text);
    const publication = author === 'miku' ? digest(JSON.stringify(['comment',date,diary,body])) : undefined;
    if (publication && this.published().includes(publication)) return page;
    if (stale?.(page.text))
      throw new Error('这篇日记在回顾期间已修改，留言未发表。新正文会在下次回顾时提供。');
    const at = new Date(this.now()).toISOString();
    const ref = {date,diary,at,comment:page.comments.length};
    page.comments.push({author,at,text:body});
    this.saveFile(ref,page.comments.map(c=>JSON.stringify(c)+'\n').join(''),publication);
    return page;
  }

  // Older interrupted reviews recorded only digests, including those of comments.
  // The most recent journal can be from an earlier month, even after a long break.
  private recoverJournalMarker() {
    const published = this.published();
    if (!published.length || published.includes(journalMarker)) return;
    const dir = fileIn(this.root,'journal');
    if (!existsSync(dir)) return;
    const name = readdirSync(dir).filter(file => /^\d{4}-\d{2}\.md$/.test(file)).sort().at(-1);
    if (!name) return;
    const month = read(fileIn(dir,name)), headers = journalSections(month);
    for (const [i, header] of headers.entries()) {
      const body = month.slice(header.index + header[0].length, headers[i+1]?.index).trim();
      const entries = header[2] ? [body] : body.split(/\r?\n[ \t]*\r?\n/);
      if (entries.some(entry => published.includes(journalDigest(header[1]!, journalEntry(entry))))) {
        this.store.saveLife('diary-published', [...published, journalMarker]);
        return;
      }
    }
  }

  append(text:string) {
    this.recover();
    const published = this.published();
    if (published.includes(journalMarker)) return false;
    const date = localDate(this.now()), path = this.month(date);
    const body = journalEntry(content(text));
    if (/^#{1,2}\s/m.test(body)) throw new Error('只提供正文，月份和日期标题由程序添加。');
    const publication = journalDigest(date,body);
    if (published.includes(publication)) return false;
    const month = read(path) || '# '+date.slice(0,7);
    const headers = journalSections(month);
    const last = headers.findLastIndex(h=>h[1]===date);
    const end = last < 0 ? month.length : headers[last+1]?.index ?? month.length;
    const eol = month.includes('\r\n') ? '\r\n' : '\n';
    const entry = (last < 0 || headers[last]![2] ? '## '+date+'\n\n' : '') + body;
    const result=month.slice(0,end).trimEnd()+eol+eol+entry.replace(/\r?\n/g,eol)+eol+(end<month.length ? eol+month.slice(end) : '');
    this.saveFile({date,diary:'miku',at:new Date(this.now()).toISOString()},result,publication);
    return true;
  }

  replyBatch() {
    this.recover();
    const refs = this.replies();
    if (!refs.length) return;
    const notes = refs.flatMap(({date,diary,comment,at})=>{
      const item = this.comments(date,diary)[comment];
      return item?.author === 'miku' && item.at === at ? [{date,diary,text:item.text}] : [];
    });
    return {
      notes,
      confirm:()=>this.store.saveLife('diary-replies',this.replies().slice(refs.length)),
    };
  }

  // Only changes already captured here may be consumed by this review.
  reviewBatch() {
    this.recover();
    this.recoverJournalMarker();
    const pending = this.pending(), pages = new Map<string,DiaryUpdate>();
    for (const {date,diary,at,comment} of pending) {
      const key = date+diary;
      let page = pages.get(key);
      if (!page) {
        page = {...this.page(date,diary), at, newComments:[], edited:false};
        pages.set(key,page);
      }
      if (comment === undefined) { page.edited = true; page.at = at; }
      else if (page.comments[comment]?.author === 'user') page.newComments.push(comment);
    }
    return {
      pages:[...pages.values()].filter(page=>page.edited || page.newComments.length),
      append:(text:string)=>this.append(text),
      comment:(reply:DiaryReply)=>{
        const {date,diary} = reply;
        this.comment(reply,'miku',current=>{
          if (diary !== 'user') return false;
          const captured = pages.get(date+diary);
          if (captured) return captured.text !== current;
          // Older pages read on demand have no snapshot. Defer if edited during this review.
          return this.pending().slice(pending.length).some(c=>c.date===date && c.diary===diary && c.comment===undefined);
        });
      },
      finish:()=>{
        this.store.saveLife('diary-changes',this.pending().slice(pending.length));
        this.store.saveLife('diary-published',[]);
      },
    };
  }
}
