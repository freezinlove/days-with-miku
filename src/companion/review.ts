import stickers from '../../shared/stickers.json' with { type: 'json' };
import type { RunRecord } from '../work/index.js';

type Entry = { at: string; text: string; label?: string };
const triggers = { introduction:'初见', greeting:'问候', outreach:'主动开口', arcade:'小游戏反超', 'focus-start':'开始专注', 'focus-rest':'专注休息', 'focus-end':'结束专注' };

export const reviewRequest = `请按回顾指引处理新增材料。四项各自选择，可以都不写。

写哪一项都只写有根据的事实，设想就写成设想。别复述聊天，别补写当时的动作和内心戏。

self.md 每次都先重读一遍，对照这次的经历，看它说的还是不是现在的你。只改已经说不准的句子。改完通读一遍，前后不能打架，不留事情经过，也不搬人格卡里的话。

下面几条只管月笔记。

只有例行要求、工作确认或手记更正时，默认不写月笔记。不要为了凑一篇给普通应答补上隐情。

如果写月笔记，只挑一件小事。日记上方只有日期，看不到聊天记录。开头就说清楚具体是什么东西、什么事，别让以后的自己猜「那个」指什么。省掉其余的经过。

像示例那样写几句轻松可爱的日常碎碎念，通常百来字就够，长短看内容。主要写现在私下还在想什么。比如真有机会试一次，你会怎么玩？有什么是你偷偷盼着的？也可以只是惦记着一个小细节。顺着这个念头往下想，想完就停。

用平时说话的大白话，一读就懂。别讲技术原理或分析自己的性格。别打比方、抒情或升华。`;

// A merged message or steering input has a position in the turn, not its own timestamp.
export function reviewConversation(run: RunRecord, results: string[]): Entry[] {
  const lines: Entry[] = [];
  const user = (index: number, input: string) => {
    const panel = run.taskMessages?.[index];
    const files = index ? run.directiveAttachments?.[index-1] : run.attachments;
    const label = ['用户', panel && '关于「' + panel.title + '」', (files?.length || panel?.attachments?.length) && '有附件'].filter(Boolean).join(' · ');
    const notes = panel?.notes?.filter(note => note.trim()).map(note => '批注：' + note) ?? [];
    const at = index === 0 ? run.queuedAt ?? run.startedAt : run.startedAt;
    lines.push({ at, label, text:[panel?.text ?? input, ...notes].filter(Boolean).join('\n') });
  };
  if (run.source === 'user') user(0, run.input);
  if (run.source === 'notification' && run.status === 'returned') {
    lines.push({ at:run.startedAt, label:'工作结果', text:results.join('\n') || '收到工作回报' });
  }
  const label = run.source === 'review' ? 'Miku · ' + triggers[run.trigger ?? 'outreach'] : 'Miku';
  const replies = [...run.earlierReplies ?? []];
  if (run.result) replies.push({ after:run.replyAfter ?? run.directives.length, text:run.result });
  for (let i = 0; i <= run.directives.length; i++) {
    if (i) user(i, run.directives[i-1]!);
    for (const reply of replies) {
      if (Math.min(reply.after,run.directives.length) !== i) continue;
      const at = i === run.directives.length && reply === replies.at(-1) && run.result ? run.endedAt : undefined;
      const incomplete = run.status !== 'returned' && run.result && reply === replies.at(-1);
      lines.push({ at:at ?? run.startedAt, label: incomplete ? label + ' · 回复中断' : label, text:reply.text });
    }
  }
  return lines;
}

export function reviewMaterial(pages: string, entries: Entry[]) {
  const pad = (n: number) => String(n).padStart(2,'0');
  const lines: string[] = [];
  const used = new Set<string>();
  let day = '';
  for (const { at, label, text } of entries.sort((a,b) => a.at.localeCompare(b.at))) {
    const date = new Date(at);
    const current = [date.getFullYear(),pad(date.getMonth()+1),pad(date.getDate())].join('-');
    if (current !== day) {
      day = current;
      lines.push('## ' + day);
    }
    // Diary pages already carry both the date of the page and the time of the change.
    if (!label) { lines.push(text); continue; }
    for (const match of text.matchAll(/\[表情:(\d{2})\]/g)) used.add(match[1]!);
    lines.push(`【${pad(date.getHours())}:${pad(date.getMinutes())} · ${label}】\n${text}`);
  }
  const meanings = stickers.filter(([id]) => used.has(id!)).map(([id, meaning]) => `[表情:${id}] ${meaning}`);
  return [
    '<existing_notes>\n' + pages + '\n</existing_notes>',
    meanings.length && '本批表情的可能含义（按语境理解）：\n' + meanings.join('\n'),
    '<new_experiences>\n' + lines.join('\n\n') + '\n</new_experiences>',
    reviewRequest,
  ].filter(Boolean).join('\n\n');
}
