import assert from 'node:assert/strict';
import test from 'node:test';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { contextMessage, contextSummaryFallback, contextSummaryLimit, contextSummaryNote, contextSummaryPrompt, contextSummaryShorten,
  ownTimePrompt, reflectionPrompt } from '../src/companion/index.js';
import { PiFactory, type AppTool } from '../src/harness/index.js';
import { companionIdleThreshold, companionKeepRecentTokens } from '../src/harness/companion-context.js';
import { WorkService } from '../src/work/index.js';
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

test('threshold compaction labels Pi messages, and review still receives the original work runs', async () => {
  let trigger = false, offset = 0, review = '';
  const file = 'summary-material.txt';
  const notice = 'TYPED_NOTICE_' + '报'.repeat(650) + '_REPORT_END';
  const legacyNotices = ['工作有更新：LEGACY_FIRST', '后台工作有更新：LEGACY_SECOND'];
  const panelTask = { id: 'test-task', title: '作品', sessionId: 'test-worker' };
  const panelContext = { taskId: panelTask.id };
  const panelWords = 'PANEL_' + '批'.repeat(650) + '_PANEL_END';
  const panel = contextMessage(panelTask, panelContext, panelWords);
  const steeredPanel = contextMessage(panelTask, panelContext, 'STEERED_PANEL');
  const attachment = 'panel-material.txt';
  const materialFile = 'TOOL_START_' + 'z'.repeat(289) + 'NEVER_IN_SUMMARY';
  const outreachWithMaterial = ownTimePrompt + '\n\nOUTREACH_PRIVATE_MATERIAL';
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
    await send('DB_INPUT');
    await submit(notice, 'notification');
    for (const legacy of legacyNotices) await submit(legacy, 'notification');
    await work.send(id, panel, 'followUp', 'user', [join(f.cwd, attachment)], { ...panelContext, title: panelTask.title, text: panelWords });
    offset += 3000; work.backgroundTick();
    await work.wait(id);
    await submit(ownTimePrompt, 'review');
    await submit(ownTimePrompt, 'review');
    await submit(ownTimePrompt, 'review');
    await submit(outreachWithMaterial, 'review');
    steering = true;
    await work.send(id, 'READ_FOR_SUMMARY');
    offset += 3000; work.backgroundTick();
    await until(() => !!waitingTool, 8000);
    // Pi assigns the entry ID to a panel directive delivered during a streaming turn.
    await work.send(id, steeredPanel, 'steer', 'user', undefined, { ...panelContext, title: panelTask.title, text: 'STEERED_PANEL' });
    steering = false;
    answer(waitingTool!, '工具完成');
    await work.wait(id);
    const ref = work.getSession(id).ref!;
    await work.close();
    const records = entries(ref);
    for (const entry of records) {
      if (entry.customType === 'miku-work-update' && legacyNotices.includes(entry.content)) {
        const { id, parentId, timestamp, content } = entry;
        Object.keys(entry).forEach(key => delete entry[key]);
        Object.assign(entry, { type: 'message', id, parentId, timestamp, message: { role: 'user', content, timestamp: Date.parse(timestamp) } });
      }
      if (entry.message?.role === 'user' && text(entry.message) === 'DB_INPUT') entry.message.content = 'PI_ONLY_INPUT';
    }
    const [oldOutreach, extension, oldMarker] = records.filter(entry => entry.customType === 'miku-outreach-message');
    Object.assign(oldOutreach!, { customType: 'miku-outreach', content: 'LEGACY_OUTREACH' });
    Object.assign(extension!, { customType: 'test-extension', content: 'EXTENSION_RECORD' });
    oldMarker!.content = '[Miku 主动发言]';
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
    assert.ok(wire.messages.some((message: Packet) => text(message).includes('主对话原记录：' + ref)));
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
        const legacy = legacyNotices.includes(content), isPanel = content.includes(panel) || content === steeredPanel;
        exactLine(legacy ? '工作更新' : isPanel ? '面板消息' : '用户', content, entry.message.timestamp);
        assert.ok(wireUsers.includes(legacy ? content : '[u' + entry.id + '] ' + content), content.slice(0, 100));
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
    for (const internal of [notice, ...legacyNotices, panel, steeredPanel, '[Miku 主动发言]', 'LEGACY_OUTREACH']) {
      assert.ok(!body.includes('用户] ' + internal));
    }
    const d = new Date(persisted.find(entry => entry.message?.role === 'user' && text(entry.message) === 'THRESHOLD_SPLIT_PREFIX')!.message.timestamp);
    assert.deepEqual(compacted(ref).map(entry => entry.summary), [note(d) + '\n阈值整理']);
    for (let i = 0; i < 6; i++) await send('REVIEW_INTERVAL_' + i);
    offset += 61_000;
    work.backgroundTick();
    await until(() => !!work.getSession(id).memoryProgress?.through, 8000);
    assert.ok(review.includes('用户：DB_INPUT'));
    assert.ok(!review.includes('ENVIRONMENT_NOT_IN_SUMMARY'));
    for (const report of [notice, ...legacyNotices]) {
      assert.ok(review.includes('收到的工作回报：' + report));
      assert.ok(!review.includes('用户：' + report));
    }
    assert.ok(review.includes('用户：' + panel));
    assert.ok(review.includes('用户：' + steeredPanel));
    assert.ok(!review.includes('PI_ONLY_INPUT'));
    assert.ok(review.includes('RECENT_FOREGROUND_' + long));
    assert.ok(!review.includes('阈值整理'));
  } finally { waitingTool?.destroy(); await work.close(); await f.close(); }
});

test('personal notes and monthly paths stay fixed until successful idle or Pi threshold compaction, reload, or reopen', async () => {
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
  const lastSystem = () => prompt(f.requests.findLast(request => prompt(request) !== contextSummaryPrompt)!);
  try {
    mkdirSync(notebooks, { recursive: true });
    writeFileSync(page, 'SELF_AT_OPEN');
    writeFileSync(join(notebooks, '2026-11.md'), '旧月笔记');
    await send('第一轮');
    const initial = lastSystem();
    assert.match(initial, /2026-11\.md[\s\S]*SELF_AT_OPEN/);

    writeFileSync(page, 'SELF_AT_IDLE');
    writeFileSync(join(notebooks, '2026-12.md'), '新月笔记');
    await send('文件已改，系统提示仍旧');
    assert.equal(lastSystem(), initial);
    for (const [input, source] of [[ownTimePrompt, 'review'], ['已完成的工作通知', 'notification']] as const) {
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
    assert.match(afterIdle, /2026-12\.md[\s\S]*SELF_AT_IDLE/);
    assert.ok(afterIdle.includes('主对话原记录：' + ref));
    assert.doesNotMatch(afterIdle, /2026-11\.md|SELF_AT_OPEN/);

    writeFileSync(page, 'SELF_AT_THRESHOLD');
    usage = 50_000;
    await send('让 Pi 在轮后达到压缩阈值');
    assert.equal(lastSystem(), afterIdle);
    assert.equal(compacted(ref).length, 2);
    usage = 10;
    await send('自动压缩后');
    assert.match(lastSystem(), /SELF_AT_THRESHOLD/);
    assert.doesNotMatch(lastSystem(), /SELF_AT_IDLE/);

    writeFileSync(page, 'SELF_AT_RELOAD');
    await send('/reload');
    await send('资源重载后');
    assert.match(lastSystem(), /SELF_AT_RELOAD/);

    writeFileSync(page, 'SELF_AT_CONFIG_CHANGE');
    writeFileSync(join(f.pi, 'settings.json'), JSON.stringify({ cacheWarming: 'off', retry: { enabled: false } }));
    await send('Pi 配置变化重建运行时后');
    assert.match(lastSystem(), /SELF_AT_CONFIG_CHANGE/);

    writeFileSync(page, 'SELF_AT_REOPEN');
    await work.close();
    work = openWork();
    await send('后台重开后');
    assert.match(lastSystem(), /SELF_AT_REOPEN/);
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
