import type { AppTool } from '../harness/index.js';
import type { DiaryPage, DiaryReply } from '../protocol.js';
import { localTime } from './life.js';

export interface DiaryUpdate extends DiaryPage { at:string; newComments:number[]; edited:boolean }

// A comment on an old page can be years apart from both the page and this review.
function diaryTime(at: string) {
  const date = new Date(at);
  return date.getFullYear() + ' 年 ' + localTime(date);
}

export function diaryMaterial(pages: DiaryUpdate[], completeDays?: ReadonlySet<string>) {
  const entries: { at:string; text:string }[] = [];
  for (const {date,diary,text,at,edited,comments,newComments} of pages) {
    const page = (diary === 'user' ? '对方' : '你') + '的日记 · ' + date;
    if (edited) entries.push({at,text:'【'+page+' · 本次新增或更新于 '+diaryTime(at)+'】\n'+text});
    const line = (i:number) => {
      const item = comments[i]!;
      return (item.author === 'miku' ? '你' : '对方')+'（'+diaryTime(item.at)+'）：'+item.text;
    };
    // Only new user comments are events. Intervening replies belong with the next user comment.
    let start=0;
    for (const i of newComments) {
      const context:string[]=[];
      if (!start && !edited && (diary === 'user' || !completeDays?.has(date))) context.push('日记原文：\n'+text);
      if (start<i) context.push('此前的留言：\n'+comments.slice(start,i).map((_,j)=>line(start+j)).join('\n'));
      const background = context.length ? ['【前情 · '+page+' · 仅供理解留言】',...context] : [];
      entries.push({at:comments[i]!.at,text:[...background,'【'+page+' · 对方的新留言】',line(i)].join('\n')});
      start=i+1;
    }
  }
  return entries;
}

export function diaryTools(actions: {append(text:string):boolean; comment(reply:DiaryReply):void}): AppTool[] {
  return [{
    name:'journal_append',
    description:'在今天的月笔记末尾追加一则日记。只写正文，不加日期或标题。',
    parameters:{type:'object',properties:{text:{type:'string'}},required:['text'],additionalProperties:false},
    async execute({text}) {
      return actions.append(text as string) ? '已写入今天的日记。' : '这次的日记已经写过了。';
    },
  },{
    name:'diary_comment',
    description:'给某一天的日记留言。diary 是日记作者，user 指对方，miku 指自己。date 是所属日记的日期 YYYY-MM-DD，text 是原样发表的留言。',
    parameters:{type:'object',properties:{diary:{type:'string',enum:['user','miku']},date:{type:'string'},text:{type:'string'}},
      required:['diary','date','text'],additionalProperties:false},
    async execute({date,diary,text}) {
      actions.comment({date,diary,text} as DiaryReply);
      return '留言已发表。';
    },
  }];
}
