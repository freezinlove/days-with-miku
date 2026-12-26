import stickers from '../../shared/stickers.json' with { type: 'json' };
import type { RunRecord } from '../work/index.js';

type Entry = { at: string; text: string; label?: string };
const triggers = { introduction:'初见', greeting:'问候', outreach:'主动开口', arcade:'小游戏反超', 'focus-start':'开始专注', 'focus-rest':'专注休息', 'focus-end':'结束专注' };

export const reviewRequest = `请按回顾指引处理新增材料。四项各自选择，可以都不写。

写哪一项都只写有根据的事实，设想就写成设想。别补写当时的动作和内心戏。

self.md 每次都先重读一遍，对照这次的经历，看它说的还是不是现在的你。只改已经说不准的句子。改完通读一遍，前后不能打架，不留事情经过，也不搬人格卡里的话。

月笔记没有自己的想法就不写。要写就只挑一件事，开头说清楚是什么事，剩下的多写你自己的想法。`;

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
