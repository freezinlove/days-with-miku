import { request } from '../client.js';
import type { CandidateDetails, RunRecord, SessionRecord, SkillsOverview } from '../protocol.js';
import type { TerminalView } from './view.js';

const labels = { pending: '等你确认', applied: '在用的', rejected: '已拒绝', reverted: '已撤回', applying: '启用待完成', reverting: '撤回待完成' };

export async function showSkills(dataDir: string, view: TerminalView, selected: string,
  message: (text: string) => void, refine = false, focus?: string) {
  if (refine) {
    const choices = await request<Pick<SessionRecord,'id'|'title'|'cwd'>[]>(dataDir, '/skills/sources');
    if (!choices.length) { message('当前还没有可复盘的工作会话。'); return; }
    const source = choices.find(s => s.id === selected)?.id ?? await view.choose('选择要复盘的工作',
      choices.map(s => ({ value: s.id, label: s.title, description: s.cwd })));
    if (!source) return;
    const review = await request<{ status: string }>(dataDir, '/skills/review', { sessionId: source, focus: focus || undefined });
    message(review.status === 'after-turn' ? '本轮工作完成后复盘，/skills 查看候选。' : '已安排后台复盘，/skills 查看进度和候选。');
    return;
  }
  const { candidates, reviews } = await request<SkillsOverview>(dataDir, '/skills');
  const choice = await view.choose('Skill 改进 · 选择候选查看依据和操作', [
    ...candidates.map(c => ({ value: c.id, label: labels[c.status] + ' · ' + c.title, description: c.summary })),
    { value: '+', label: '复盘一次工作', description: '可从当前会话或已有 worker 提炼经验' },
    ...reviews.map(r => ({ value: 'review/' + r.id, label: '复盘 · ' + r.title, description: r.error || r.result || r.status })),
  ]);
  if (!choice) return;
  if (choice === '+') return showSkills(dataDir, view, selected, message, true);
  const review = reviews.find(r => 'review/' + r.id === choice);
  if (review) { view.show(review.title, [review.error || review.result || '复盘正在排队或运行。', ...(review.notices ?? []).map(n => n.text)].join('\n\n')); return; }
  const item = await request<CandidateDetails>(dataDir, '/skills/' + choice + '/diff');
  const actions = item.status === 'pending' ? [['approve','启用'],['reject','拒绝']] :
    item.status === 'applied' || item.status === 'reverting' ? [['undo','撤回']] : item.status === 'applying' ? [['approve','继续启用']] : [];
  for (;;) {
    const action = await view.choose(item.title + ' · ' + labels[item.status], [
      { value: 'diff', label: '查看完整差异和工作依据', description: item.rationale ?? item.summary },
      ...actions.map(([value, label]) => ({ value: value!, label: label! })),
      { value: 'evidence', label: '查看来源工作记录' },
    ]);
    if (!action) return;
    if (action === 'evidence') {
      const records = await Promise.all(item.sources.flatMap(s => s.runIds).map(id => request<RunRecord>(dataDir, '/runs/' + id)));
      const evidence = records.map(r => [r.input, ...r.directives, r.result || r.error].filter(Boolean).join('\n\n')).join('\n\n---\n\n');
      if (!await new Promise<boolean>(back => view.show('来源工作记录', evidence, back))) return;
    } else if (action === 'diff') {
      const content = [item.rationale, item.summary, ...item.sources.map(s => s.title + ' · ' + s.runIds.join(', ')),
        ...(item.checks ?? []), '```diff\n' + item.diff + '\n```',
        ...item.conflicts.map(text => '当前文件与候选依据的差异\n```diff\n' + text + '\n```')].filter(Boolean).join('\n\n');
      if (!await new Promise<boolean>(back => view.show(item.title, content, back))) return;
    } else {
      const updated = await request<CandidateDetails>(dataDir, '/skills/' + choice + '/' + action, {});
      message(item.title + ' · ' + labels[updated.status]);
      return;
    }
  }
}
