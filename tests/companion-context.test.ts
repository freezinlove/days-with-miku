import assert from 'node:assert/strict';
import test from 'node:test';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { companionTools, contextMessage, contextSummaryFallback, contextSummaryLimit, contextSummaryNote, contextSummaryPrompt, contextSummaryShorten,
  outreachOpening, reflectionPrompt } from '../src/companion/index.js';
import { PiFactory, type AppTool } from '../src/harness/index.js';
import { companionIdleThreshold, companionKeepRecentTokens, companionUserLabel } from '../src/harness/companion-context.js';
import { WorkService } from '../src/work/index.js';
import type { TaskMessage } from '../src/work/types.js';
import { answer, fixture, type Packet } from './model-fixture.js';
import { until } from './helpers.js';

const nativePrompt = 'Create a structured context checkpoint summary';
const long = 'x'.repeat(40_000);
const entries = (ref: string) => readFileSync(ref, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Packet);
const compacted = (ref: string) => entries(ref).filter(entry => entry.type === 'compaction');
const text = (message: Packet) => typeof message.content === 'string' ? message.content :
  Array.isArray(message.content) ? message.content.filter(part => part.type === 'text').map(part => part.text).join('') : '';
const prompt = (request: Packet) => text(request.messages[0]);
const latest = (request: Packet) => text(request.messages.at(-1));
const latestUser = (request: Packet) => text(request.messages.findLast((m: Packet) => m.role === 'user'));
const pad = (n: number) => String(n).padStart(2, '0');
const time = (d: Date) => pad(d.getHours()) + ':' + pad(d.getMinutes());
const note = (d: Date) => contextSummaryNote((d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日 ' + time(d));
function bad(response: ServerResponse, message: string) {
  response.writeHead(400, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ error: { message, type: 'invalid_request_error' } }));
}

test('attachment names decorate Miku’s requests and chat search, but not history or worker input', async () => {
  let offset = 0, taskId = '';
  const f = await fixture({}, (input, response) => {
    if (prompt(input).includes('attachment fixture companion') && input.messages.at(-1).role === 'user') {
      if (latestUser(input).includes('修改面板成果'))
        return answer(response, { name: 'task_send', args: { taskId, message: '按批注修改', when: 'after' } });
      if (latestUser(input).includes('搜索上一轮'))
        return answer(response, { name: 'chat_search', args: { query: '请看参考资料' } });
    }
    answer(response, '收到。');
  });
  const work = new WorkService({ dataDir: f.config.dataDir, factory: new PiFactory(f.config), companionPrompt: 'attachment fixture companion',
    notifyCompanion: false, now: () => Date.now() + offset });
  work.setCompanionTools(companionTools(work));
  const id = work.companionId;
  const send = async (text: string, attachments?: string[], panel?: TaskMessage) => {
    await work.send(id, text, 'followUp', 'user', attachments, panel);
    offset += 3000; work.backgroundTick();
    await work.wait(id);
  };
  try {
    const ref = join(f.cwd, 'ref.png'), plan = join(f.cwd, 'plan.pdf');
    const png = 'iVBORw0KGgoAAAANSUhEUgAAABcAAAAQAQAAAADVVNm1AAAAKElEQVR42mN8+Ogww+F2PoZ2PhlGPj4ZJj4ZCyYZiwImi8JHjETIAQBSNRLgGTZntgAAAABJRU5ErkJggg==';
    writeFileSync(ref, Buffer.from(png, 'base64'));
    writeFileSync(plan, 'PLAN_TEXT');
    await send('请看参考资料', [ref, plan]);
    await send('请看参考资料');
    const transcript = work.getSession(id).ref!;
    const users = () => entries(transcript).filter(entry => entry.message?.role === 'user');
    const [attached, plain] = users();
    const modelUsers = f.requests.at(-1)!.messages.filter((message: Packet) => message.role === 'user').map(text);
    const attachedLabel = `[u${attached!.id} · 附件：ref.png, plan.pdf] `;
    const plainLabel = `[u${plain!.id}] `;
    assert.ok(modelUsers.includes(attachedLabel + text(attached!.message)));
    assert.ok(modelUsers.includes(plainLabel + '请看参考资料'));
    assert.equal(text(plain!.message), '请看参考资料');
    assert.ok((await work.entries(id)).filter(entry => entry.role === 'user').every(entry => !entry.text.startsWith('[u')));
    assert.ok(!readFileSync(transcript, 'utf8').includes(attachedLabel));
    assert.equal(companionUserLabel('unnamed', ['']), '[uunnamed · 附件：图片] ');

    const search = companionTools(work).find(tool => tool.name === 'chat_search')!;
    const lines = String(await search.execute({ query: '请看参考资料' })).split('\n');
    assert.deepEqual(lines.map(line => line.slice(0, line.indexOf('] ') + 2)), [attachedLabel, plainLabel]);
    await send('搜索上一轮');
    const toolResult = f.requests.at(-1)!.messages.at(-1);
    assert.equal(toolResult.role, 'tool');
    assert.equal(text(toolResult), lines.join('\n'));
    assert.ok(!readFileSync(transcript, 'utf8').includes(attachedLabel));

    const task = work.delegate('面板成果', '先做成果', f.cwd);
    taskId = task.id;
    await work.wait(task.sessionId);
    const panel = { taskId, title: task.title, text: '修改面板成果', file: 'result.html', notes: ['调整这行'], attachments: [ref] };
    const panelPrompt = contextMessage(task, panel, panel.text);
    await send(panelPrompt, panel.attachments, panel);
    await work.wait(task.sessionId);
    const panelEntry = users().at(-1)!;
    const panelLabel = `[u${panelEntry.id} · 附件：ref.png] `;
    const request = f.requests.findLast(input => prompt(input).includes('attachment fixture companion'))!;
    assert.ok(latestUser(request).startsWith(panelLabel));
    assert.ok(String(await search.execute({ query: panel.text })).startsWith(panelLabel));
    const worker = work.taskResult(taskId).run;
    const context = panelPrompt.slice(0, panelPrompt.lastIndexOf('\n用户原话：'));
    assert.equal(worker.input, '用户的原话：\n修改面板成果\n\nMiku 的交代：\n按批注修改\n\n' + context);
    assert.deepEqual(worker.attachments, panel.attachments);
    const workerRequest = f.requests.findLast(input => !prompt(input).includes('attachment fixture companion') && latestUser(input).includes('修改面板成果'))!;
    assert.equal(latestUser(workerRequest), `<file name="${ref}"></file>\n` + worker.input);
    assert.ok(workerRequest.messages.at(-1).content.some((part: Packet) => part.type === 'image_url'));
    assert.match(text(request.messages.at(-1)), /已附文件：ref\.png/);

    const large = join(f.cwd, 'large.txt'), second = join(f.cwd, 'second.txt');
    writeFileSync(large, 'BULK_NOT_INLINE'.repeat(2000));
    writeFileSync(second, 'SECOND_NOT_INLINE'.repeat(1800));
    const originals = [large, ref, plan, second];
    await send('只看小附件', originals);
    const last = f.requests.at(-1)!;
    assert.match(latestUser(last), /附件：large.txt, ref.png, plan.pdf, second.txt/);
    assert.match(latestUser(last), /PLAN_TEXT/);
    assert.doesNotMatch(latestUser(last), /BULK_NOT_INLINE|SECOND_NOT_INLINE/);
    assert.equal(latestUser(last).match(/正文未展开/g)?.length, 2);
    assert.ok(last.messages.at(-1).content.some((part: Packet) => part.type === 'image_url'));
    const quoted = await work.companionQuotes(['u' + users().at(-1)!.id]);
    assert.deepEqual(quoted[0]!.attachments, originals);
    assert.equal(readFileSync(large, 'utf8'), 'BULK_NOT_INLINE'.repeat(2000));
  } finally { await work.close(); await f.close(); }
});

test('threshold compaction labels Pi messages, and review still receives the original work runs', async () => {
  let trigger = false, offset = 0, review = '';
  const file = 'summary-material.txt';
  const notice = 'TYPED_NOTICE_' + '报'.repeat(650) + '_REPORT_END';
  const literal = '工作有更新：用户自己写的消息';
  const panelTask = { id: 'test-task', title: '作品', sessionId: 'test-worker' };
  const panelContext = { taskId: panelTask.id };
  const panelWords = 'PANEL_' + '批'.repeat(650) + '_PANEL_END';
  const panel = contextMessage(panelTask, panelContext, panelWords);
  const steeredPanel = contextMessage(panelTask, panelContext, 'STEERED_PANEL');
  const attachment = 'panel-material.txt';
  const materialFile = 'TOOL_START_' + 'z'.repeat(289) + 'NEVER_IN_SUMMARY';
  const outreachWithMaterial = outreachOpening + '\n\nOUTREACH_PRIVATE_MATERIAL';
  let steering = false, waitingTool: ServerResponse | undefined;
  const f = await fixture({ retry: { enabled: false } }, (input, response) => {
    if (prompt(input) === contextSummaryPrompt) return answer(response, '阈值整理');
    if (prompt(input).includes(reflectionPrompt.slice(0, 40))) {
      review = latest(input); return answer(response, '回顾完成');
    }
    if (trigger) return answer(response, 'RECENT_FOREGROUND_' + long, 50_000);
    if (latestUser(input).includes('READ_FOR_SUMMARY')) {
      if (steering && input.messages.at(-1).role === 'tool') { waitingTool = response; return; }
      if (input.messages.at(-1).role === 'user' && !input.messages.at(-2)?.tool_calls)
        return answer(response, { name: 'read', args: { path: join(f.cwd, file) } });
    }
    answer(response, '主对话答复');
  });
  const openWork = () => new WorkService({ dataDir: f.config.dataDir, factory: new PiFactory(f.config), companionPrompt: 'fixture companion',
    personalMemory: true, notifyCompanion: false, now: () => Date.now() + offset });
  let work = openWork();
  const id = work.companionId;
  const send = async (input: string) => {
    await work.send(id, input, 'followUp');
    offset += 3000; work.backgroundTick();
    await work.wait(id);
  };
  const submit = async (input: string, source: 'notification' | 'review') => {
    work.submit(id, input, source); await work.wait(id);
  };
  try {
    writeFileSync(join(f.cwd, file), materialFile);
    writeFileSync(join(f.cwd, attachment), 'ATTACHMENT_TEXT');
    work.reportListening({ file: 'ENVIRONMENT_NOT_IN_SUMMARY.mp3', title: 'Fixture', playing: true });
    await send('BEFORE_COMPACTION_SEARCH');
    await send('DB_INPUT');
    await submit(notice, 'notification');
    await send(literal);
    await work.send(id, panel, 'followUp', 'user', [join(f.cwd, attachment)],
      { ...panelContext, title: panelTask.title, text: panelWords }, undefined, [f.cwd]);
    offset += 3000; work.backgroundTick();
    await work.wait(id);
    await submit(outreachOpening, 'review');
    await submit(outreachWithMaterial, 'review');
    steering = true;
    await work.send(id, 'READ_FOR_SUMMARY');
    offset += 3000; work.backgroundTick();
    await until(() => !!waitingTool, 8000);
    // Pi assigns the entry ID to a panel directive delivered during a streaming turn.
    await work.send(id, steeredPanel, 'steer', 'user', [join(f.cwd, attachment)], { ...panelContext, title: panelTask.title, text: 'STEERED_PANEL' });
    steering = false;
    answer(waitingTool!, '工具完成');
    await work.wait(id);
    const ref = work.getSession(id).ref!;
    await work.close();
    const records = entries(ref);
    for (const entry of records) {
      if (entry.message?.role === 'user' && text(entry.message) === 'DB_INPUT') entry.message.content = 'PI_ONLY_INPUT';
    }
    const extension = records.find(entry => entry.customType === 'miku-outreach-message');
    Object.assign(extension!, { customType: 'test-extension', content: 'EXTENSION_RECORD' });
    writeFileSync(ref, records.map(entry => JSON.stringify(entry)).join('\n') + '\n');
    work = openWork();
    trigger = true;
    await send('THRESHOLD_SPLIT_PREFIX');
    trigger = false;
    assert.equal(work.getSession(id).ref, ref);
    const requests = f.requests.filter(request => prompt(request) === contextSummaryPrompt);
    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.messages.length, 2);
    assert.ok(!requests[0]!.tools?.length);
    assert.ok(!f.requests.some(request => JSON.stringify(request.messages).includes(nativePrompt)));
    const body = latest(requests[0]!);
    const wire = f.requests.findLast(request => latestUser(request).includes('THRESHOLD_SPLIT_PREFIX') && prompt(request) !== contextSummaryPrompt)!;
    assert.doesNotMatch(prompt(wire), /主对话原记录：/);
    const wireUsers = wire.messages.filter((message: Packet) => message.role === 'user').map(text);
    const persisted = entries(ref);
    const exactLine = (source: string, content: string, ts: string | number) => {
      const d = new Date(ts);
      assert.ok(body.includes('[' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + time(d) + ' ' + source + '] ' + content), content.slice(0, 100));
    };
    for (const entry of persisted) {
      if (entry.type === 'custom_message') {
        if (entry.customType === 'miku-environment') continue;
        const source = entry.customType === 'miku-work-update' ? '工作更新'
          : entry.customType === 'test-extension' ? '我·工具' : '主动开口';
        exactLine(source, source === '主动开口' ? entry.content.split('\n')[0] : entry.content, entry.timestamp);
        assert.ok(wireUsers.includes(entry.content));
      } else if (entry.message?.role === 'user') {
        const content = text(entry.message);
        const isPanel = content.includes(panelWords) || content.includes(steeredPanel);
        if (content.includes(panelWords)) assert.ok(content.includes(panel.split('\n')[0]+'\n用户引用的文件夹（仅路径）：\n'+f.cwd));
        exactLine(isPanel ? '面板消息' : '用户', content, entry.message.timestamp);
        const label = '[u' + entry.id + (isPanel ? ' · 附件：' + attachment : '') + '] ';
        assert.ok(wireUsers.includes(label + content), content.slice(0, 100));
      }
    }
    assert.match(body, /面板消息\] <file name="[^"]+panel-material\.txt">\s+ATTACHMENT_TEXT/);
    assert.ok(body.includes('我] 主对话答复'));
    assert.ok(body.includes('我·工具] read ' + join(f.cwd, file)));
    assert.ok(body.includes('我·工具] read ' + materialFile.slice(0, 300)));
    assert.ok(!body.includes('NEVER_IN_SUMMARY'));
    assert.ok(!body.includes('OUTREACH_PRIVATE_MATERIAL'));
    assert.ok(!body.includes('ENVIRONMENT_NOT_IN_SUMMARY'));
    assert.ok(!body.includes('RECENT_FOREGROUND'));
    for (const internal of [notice, panel, steeredPanel]) {
      assert.ok(!body.includes('用户] ' + internal));
    }
    const d = new Date(persisted.find(entry => entry.message?.role === 'user' && text(entry.message) === 'THRESHOLD_SPLIT_PREFIX')!.message.timestamp);
    assert.deepEqual(compacted(ref).map(entry => entry.summary), [note(d) + '\n阈值整理']);
    // Six completed user turns above count toward the 15-turn review.
    for (let i = 0; i < 9; i++) await send('REVIEW_INTERVAL_' + i);
    offset += 61_000;
    work.backgroundTick();
    await until(() => !!work.getSession(id).memoryProgress?.through, 8000);
    assert.ok(review.includes('用户】\nDB_INPUT'));
    assert.ok(!review.includes('ENVIRONMENT_NOT_IN_SUMMARY'));
    assert.ok(review.includes('工作结果】\n收到工作回报'));
    assert.ok(!review.includes(notice));
    assert.ok(review.includes('用户】\n' + literal));
    assert.ok(review.includes('用户 · 关于「作品」 · 有附件】\n' + panelWords));
    assert.ok(review.includes('用户 · 关于「作品」 · 有附件】\nSTEERED_PANEL'));
    assert.doesNotMatch(review,/test-task|panel-material\.txt|ATTACHMENT_TEXT|OUTREACH_PRIVATE_MATERIAL/);
    assert.ok(!review.includes('PI_ONLY_INPUT'));
    assert.ok(review.includes('RECENT_FOREGROUND_' + long));
    assert.ok(!review.includes('阈值整理'));

    const search = companionTools(work).find(tool => tool.name === 'chat_search')!;
    const result = String(await search.execute({ query:'before_compaction_search' }));
    const olderUser = persisted.find(entry => entry.message?.role === 'user' && text(entry.message) === 'BEFORE_COMPACTION_SEARCH')!;
    assert.ok(result.startsWith('[u' + olderUser.id + '] '));
    assert.match(result, /\d{2}-\d{2} \d{2}:\d{2} 用户：BEFORE_COMPACTION_SEARCH$/);
    const nextTurn = f.requests.find(request => latestUser(request).includes('REVIEW_INTERVAL_0'))!;
    assert.doesNotMatch(JSON.stringify(nextTurn.messages), /BEFORE_COMPACTION_SEARCH/);
    assert.deepEqual(await work.companionQuotes(['u' + olderUser.id]), [{ prompt: 'BEFORE_COMPACTION_SEARCH' }]);
    for (const marker of ['NEVER_IN_SUMMARY','OUTREACH_PRIVATE_MATERIAL','ENVIRONMENT_NOT_IN_SUMMARY','EXTENSION_RECORD','ATTACHMENT_TEXT','阈值整理'])
      assert.equal(await search.execute({ query:marker }), '没找到。', marker);
    assert.match(String(await search.execute({ query:'用户自己写的消息' })), /用户：工作有更新：用户自己写的消息/);
    assert.match(String(await search.execute({ query:'主对话答复', limit:1 })), /我：主对话答复\n还有 \d+ 条，缩小日期范围或换个词再找$/);
    assert.equal(await search.execute({ from:'2000-01-01', to:'2000-12-31' }), '没找到。');
  } finally { waitingTool?.destroy(); await work.close(); await f.close(); }
});

test('personal notes and journal excerpts stay fixed until successful idle or Pi threshold compaction, reload, or reopen', async () => {
  let usage = 10, offset = 0;
  const f = await fixture({}, (input, response) => {
    if (prompt(input) === contextSummaryPrompt) return answer(response, '已整理旧对话');
    answer(response, usage < 100 ? '收到。' : '保留的近期原文' + long, usage);
  });
  const notes = join(f.config.dataDir, 'memory'), page = join(notes, 'self.md'), notebooks = join(notes, 'journal');
  const openWork = () => new WorkService({ dataDir: f.config.dataDir, factory: new PiFactory(f.config), companionPrompt: 'fixture companion',
    personalMemory: true, notifyCompanion: false, now: () => Date.now() + offset });
  let work = openWork();
  const id = work.companionId;
  const send = async (input: string) => {
    const { runId } = await work.send(id, input);
    offset += 3000; work.backgroundTick();
    await work.wait(id);
    assert.equal(work.getRun(runId).status, 'returned');
  };
  // The background reviewer can finish after the foreground request on reopen.
  const lastSystem = () => prompt(f.requests.findLast(request => prompt(request).includes('fixture companion'))!);
  try {
    mkdirSync(notebooks, { recursive: true });
    writeFileSync(page, 'SELF_AT_OPEN');
    writeFileSync(join(notebooks, '2026-11.md'), '## 2026-11-30\n旧月笔记');
    const currentMonth=join(notebooks,'2026-12.md');
    const updateJournal=(text:string)=>writeFileSync(currentMonth,'## 2026-12-01\nEARLY_MARKER'+'旧'.repeat(4300)+'\n\n## 2026-12-12\n'+text);
    await send('第一轮');
    const initial = lastSystem();
    assert.match(initial, /2026-11\.md[\s\S]*旧月笔记[\s\S]*SELF_AT_OPEN/);

    writeFileSync(page, 'SELF_AT_IDLE');
    updateJournal('JOURNAL_AT_IDLE');
    await send('文件已改，系统提示仍旧');
    assert.equal(lastSystem(), initial);
    for (const [input, source] of [[outreachOpening, 'review'], ['已完成的工作通知', 'notification']] as const) {
      work.submit(id, input, source);
      await work.wait(id);
      assert.equal(lastSystem(), initial);
    }
    usage = 47_000;
    await send('闲置整理前的长回复');
    const ref = work.getSession(id).ref!;
    assert.equal(lastSystem(), initial);
    assert.equal(compacted(ref).length, 0);
    offset += 60 * 60_000 + 1_000;
    work.backgroundTick();
    await until(() => !!work.getSession(id).memoryProgress?.compactedThrough, 8000);
    assert.equal(compacted(ref).length, 1);
    usage = 10;
    await send('闲置整理后');
    const afterIdle = lastSystem();
    assert.match(afterIdle, /2026-12\.md[\s\S]*JOURNAL_AT_IDLE[\s\S]*SELF_AT_IDLE/);
    assert.doesNotMatch(afterIdle,/EARLY_MARKER|旧月笔记/);
    assert.doesNotMatch(afterIdle, /主对话原记录：/);
    assert.doesNotMatch(afterIdle, /2026-11\.md|SELF_AT_OPEN/);

    updateJournal('JOURNAL_AT_THRESHOLD');
    await send('只有日记在同一月更新');
    assert.equal(lastSystem(), afterIdle);
    writeFileSync(page, 'SELF_AT_THRESHOLD');
    usage = 50_000;
    await send('让 Pi 在轮后达到压缩阈值');
    assert.equal(lastSystem(), afterIdle);
    assert.equal(compacted(ref).length, 2);
    usage = 10;
    await send('自动压缩后');
    assert.match(lastSystem(), /JOURNAL_AT_THRESHOLD[\s\S]*SELF_AT_THRESHOLD/);
    assert.doesNotMatch(lastSystem(), /SELF_AT_IDLE/);

    updateJournal('JOURNAL_AT_RELOAD');
    writeFileSync(page, 'SELF_AT_RELOAD');
    await send('/reload');
    await send('资源重载后');
    assert.match(lastSystem(), /JOURNAL_AT_RELOAD[\s\S]*SELF_AT_RELOAD/);

    writeFileSync(page, 'SELF_AT_CONFIG_CHANGE');
    writeFileSync(join(f.pi, 'settings.json'), JSON.stringify({ cacheWarming: 'off', retry: { enabled: false } }));
    await send('Pi 配置变化重建运行时后');
    assert.match(lastSystem(), /SELF_AT_CONFIG_CHANGE/);

    updateJournal('JOURNAL_AT_REOPEN');
    writeFileSync(page, 'SELF_AT_REOPEN');
    await work.close();
    work = openWork();
    await send('后台重开后');
    assert.match(lastSystem(), /JOURNAL_AT_REOPEN[\s\S]*SELF_AT_REOPEN/);
    assert.doesNotMatch(lastSystem(),/EARLY_MARKER/);
    assert.equal(work.getSession(id).ref, ref);
    assert.equal(compacted(ref).length, 2);
  } finally { await work.close(); await f.close(); }
});

test('Pi overflow retries with the shared summary or the deterministic fallback, never native English', async () => {
  let overflow = 0;
  let summaryMode: 'normal' | 'fail' | 'empty' = 'normal';
  const f = await fixture({ retry: { enabled: false } }, (input, response) => {
    if (prompt(input) === contextSummaryPrompt) return summaryMode === 'fail' ? bad(response, 'summary unavailable')
      : answer(response, summaryMode === 'empty' ? '无' : '上次有效状态');
    if (JSON.stringify(input.messages).includes(nativePrompt)) return answer(response, 'NATIVE_SHOULD_NOT_RUN');
    if (latestUser(input).includes('OVERFLOW_') && input.messages.at(-1).role === 'user')
      return answer(response, { name: 'large_output', args: { sessionId: 'test-session' } });
    if (input.messages.at(-1).role === 'tool' && overflow++ % 2 === 0)
      return bad(response, 'This model maximum context length is 65536 tokens. Please reduce the length of the messages.');
    answer(response, 'RECOVERED');
  });
  const factory = new PiFactory(f.config);
  const tool: AppTool = { name: 'large_output', description: 'test', parameters: { type: 'object' }, execute: async () => long + 'x'.repeat(1000) };
  const inputs = ['OVERFLOW_NORMAL', 'OVERFLOW_FAIL_' + '原'.repeat(160), 'OVERFLOW_EMPTY'];
  try {
    const options = { id: 'main', cwd: f.cwd, tools: [tool], onEvent() {} };
    const main = await factory.open({ ...options, personalContext: 'SELF_BEFORE_OVERFLOW' });
    await main.run('earlier conversation');
    for (const [i, mode] of ['normal', 'fail', 'empty'].entries()) {
      summaryMode = mode as typeof summaryMode;
      const previous = i === 0 ? 'SELF_BEFORE_OVERFLOW' : `SELF_AT_OVERFLOW_${i - 1}`;
      const opened = await factory.open({ ...options, ref: main.ref, personalContext: `SELF_AT_OVERFLOW_${i}` });
      const start = f.requests.length;
      assert.equal((await opened.run(inputs[i]!)).text, 'RECOVERED');
      assert.ok(prompt(f.requests[start]!).includes(previous));
      assert.ok(prompt(f.requests.at(-1)!).includes(`SELF_AT_OVERFLOW_${i}`));
    }
    assert.equal(overflow, 6);
    assert.equal(f.requests.filter(request => prompt(request) === contextSummaryPrompt).length, 3);
    assert.ok(!f.requests.some(request => JSON.stringify(request.messages).includes(nativePrompt)));
    const saved = compacted(main.ref).map(entry => entry.summary as string);
    assert.equal(saved.length, 3);
    assert.equal(saved[0]!.split('\n')[1], '上次有效状态');
    const user = entries(main.ref).find(entry => entry.message?.role === 'user' && text(entry.message) === inputs[1])!;
    assert.equal(saved[1], note(new Date(user.message.timestamp)) + '\n' + contextSummaryFallback('上次有效状态', [inputs[1]!.slice(0, 100)]));
    assert.equal(saved[2]!.split('\n')[1], '无');
    assert.ok(saved.every(summary => summary.split('以下是较早对话的整理').length === 2));
  } finally { await factory.close(); await f.close(); }
});

test('an unrecovered empty length stop fails the main run without changing ordinary session behavior', async () => {
  const f = await fixture({ retry: { enabled: false } }, (input, response) => {
    if (prompt(input) === contextSummaryPrompt) return answer(response, '上次状态');
    return answer(response, '', 65_536, 'length');
  });
  const factory = new PiFactory(f.config);
  try {
    const main = await factory.open({ id: 'main-length', cwd: f.cwd, personalContext: '', onEvent() {} });
    await assert.rejects(main.run('放不进的小窗口'), /模型本轮未返回可显示文字/);
    const ordinary = await factory.open({ id: 'ordinary-length', cwd: f.cwd, onEvent() {} });
    assert.equal((await ordinary.run('放不进的小窗口')).text, '');
  } finally { await factory.close(); await f.close(); }
});

test('an over-budget summary gets one shorten request and the full result is kept', async () => {
  const initial = '初'.repeat(contextSummaryLimit + 1);
  const shortened = '  ## 进行中的事\n- ACTIVE_' + '要'.repeat(contextSummaryLimit) +
    '\n## 最近的相处\n- 最近聊过的话题：\n  - OLD_TOPIC (2026-11-01)\n## 最近了结的\n- OLD_DONE (2026-11-03)\n';
  const f = await fixture({ compaction: { enabled: false } }, (input, response) => {
    if (prompt(input) === contextSummaryPrompt) return answer(response, initial);
    if (prompt(input) === contextSummaryShorten) return answer(response, shortened);
    answer(response, 'RECENT_' + long, 47_000);
  });
  const factory = new PiFactory(f.config);
  try {
    const main = await factory.open({ id: 'main', cwd: f.cwd, personalContext: '', onEvent() {} });
    await main.run('first material');
    await main.run('more material');
    assert.equal(await main.tidy!(), true);
    const summaries = f.requests.filter(request => [contextSummaryPrompt, contextSummaryShorten].includes(prompt(request)));
    assert.deepEqual(summaries.map(prompt), [contextSummaryPrompt, contextSummaryShorten]);
    assert.equal(latest(summaries[1]!), initial);
    assert.ok(Array.from(shortened).length > contextSummaryLimit);
    assert.equal((compacted(main.ref)[0]!.summary as string).split('\n').slice(1).join('\n'), shortened.trim());
  } finally { await factory.close(); await f.close(); }
});

test('a failed shorten request keeps the first summary instead of the fallback', async () => {
  const initial = '初'.repeat(contextSummaryLimit + 1);
  const f = await fixture({ retry: { enabled: false }, compaction: { enabled: false } }, (input, response) => {
    if (prompt(input) === contextSummaryPrompt) return answer(response, initial);
    if (prompt(input) === contextSummaryShorten) return bad(response, 'shorten unavailable');
    answer(response, 'RECENT_' + long, 47_000);
  });
  const factory = new PiFactory(f.config);
  try {
    const main = await factory.open({ id: 'main', cwd: f.cwd, personalContext: '', onEvent() {} });
    await main.run('first material');
    await main.run('more material');
    assert.equal(await main.tidy!(), true);
    assert.equal((compacted(main.ref)[0]!.summary as string).split('\n').slice(1).join('\n'), initial);
  } finally { await factory.close(); await f.close(); }
});

test('failed or empty idle summaries leave the transcript and context unchanged', async () => {
  let reply: string | undefined;
  const f = await fixture({ retry: { enabled: false }, compaction: { enabled: false } }, (input, response) => {
    if (prompt(input) === contextSummaryPrompt) {
      return reply === undefined ? bad(response, 'idle summary unavailable') : answer(response, reply);
    }
    answer(response, 'RECENT_' + long, 47_000);
  });
  const factory = new PiFactory(f.config);
  try {
    const main = await factory.open({ id: 'main', cwd: f.cwd, personalContext: '', onEvent() {} });
    assert.equal(await main.tidy!(), false);
    await main.run('first material');
    await main.run('more material');
    const before = readFileSync(main.ref, 'utf8');
    await assert.rejects(main.tidy!(), /idle summary unavailable/);
    assert.equal(readFileSync(main.ref, 'utf8'), before);
    for (reply of ['无', '']) {
      assert.equal(await main.tidy!(), false);
      assert.equal(readFileSync(main.ref, 'utf8'), before);
    }
    await main.run('still the full conversation');
    assert.match(JSON.stringify(f.requests.at(-1)?.messages), /first material.*more material/);
  } finally { await factory.close(); await f.close(); }
});

test('window budgets cap at both ends and native worker, ordinary and review compaction are isolated', async () => {
  assert.deepEqual([8192, 65536, 1_000_000].map(companionKeepRecentTokens), [1228, 9830, 20_000]);
  assert.deepEqual([10000, 64000, 1_000_000].map(companionIdleThreshold), [7000, 44800, 200000]);
  const f = await fixture({ compaction: { keepRecentTokens: 1, modelOverrides: { 'fixture/fixture': { keepRecentTokens: 3 } } } },
    (input, response) => {
      if (prompt(input) === contextSummaryPrompt) return answer(response, '主会话摘要');
      if (JSON.stringify(input.messages).includes(nativePrompt)) return answer(response, 'NATIVE_CHECKPOINT');
      if (latest(input).includes('MIDDLE')) return answer(response, 'MIDDLE_TAIL_' + 'x'.repeat(11_000));
      if (latest(input).includes('HIGH_TRIGGER')) return answer(response, 'KEPT_TAIL_' + 'x'.repeat(11_000), 21_000);
      answer(response, 'native history');
    }, 32_768);
  const factory = new PiFactory(f.config);
  const settingsPath = join(f.pi, 'settings.json'), before = readFileSync(settingsPath, 'utf8');
  try {
    for (const [id, extra] of [['worker', {}], ['normal', {}],
      ['review', { memoryReview: true, projectContext: false, appendPrompt: reflectionPrompt }],
      ['main', { personalContext: '' }]] as const) {
      const start = f.requests.length;
      const handle = await factory.open({ id, cwd: f.cwd, onEvent() {}, ...extra });
      if (id === 'main') await handle.run('/reload');
      await handle.run('OLD_CONTEXT_FOR_' + id);
      await handle.run('MIDDLE');
      await handle.run('HIGH_TRIGGER');
      await handle.run('NEXT_REQUEST');
      const requests = f.requests.slice(start);
      const native = requests.some(request => JSON.stringify(request.messages).includes(nativePrompt));
      assert.equal(native, id !== 'main');
      assert.equal(requests.some(request => prompt(request) === contextSummaryPrompt), id === 'main');
      const projected = JSON.stringify(requests.at(-1)?.messages);
      assert.ok(projected.includes(id === 'main' ? '主会话摘要' : 'NATIVE_CHECKPOINT'));
      assert.ok(!projected.includes('OLD_CONTEXT_FOR_' + id));
      assert.equal(projected.includes('MIDDLE_TAIL_'), id === 'main');
    }
    assert.equal(readFileSync(settingsPath, 'utf8'), before);
  } finally { await factory.close(); await f.close(); }
});
