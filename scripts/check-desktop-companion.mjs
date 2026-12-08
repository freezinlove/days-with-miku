// Layer 4 of the companion experience: the real Electron window against the real backend and a
// local fixture model. Every step saves a screenshot. Presence is checked through the window and
// system events the desktop listens to; covering by several windows, a second monitor and other
// virtual desktops still need a person at the machine.
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { powerMonitor } from 'electron';
import { request } from '../dist/client.js';
import { checkPomodoroFlow } from './check-desktop-pomodoro.mjs';

const ownTimeMarker = '以上小结和清单是我自己留下的记录';
const replyMarker = '回复等待验收';

function answer(response, value, sequence) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const tool = typeof value !== 'string';
  const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'companion-check-' + sequence, type: 'function',
    function: { name: value.name, arguments: JSON.stringify(value.args) } }] } : { role: 'assistant', content: value };
  for (const [body, finish_reason] of [[delta, null], [{}, tool ? 'tool_calls' : 'stop']]) {
    response.write('data: ' + JSON.stringify({ id: 'chunk-' + sequence, model: 'fixture', choices: [{ index: 0, delta: body, finish_reason }] }) + '\n\n');
  }
  response.end('data: [DONE]\n\n');
}

export async function checkCompanionFlow(window, shotsDir) {
  const dir = process.env.MIKU_HOME, page = window.webContents;
  const read = code => page.executeJavaScript(code);
  const click = selector => read(`document.querySelector(${JSON.stringify(selector)}).click()`);
  async function until(predicate, label, ms = 15_000) {
    const deadline = Date.now() + ms;
    while (!await predicate()) {
      if (Date.now() > deadline) throw Error('等待超时：' + label);
      await wait(50);
    }
  }
  mkdirSync(shotsDir, { recursive: true });
  page.on('console-message', ({ level, message }) => { if (level === 'error' || level === 'warning') console.log('页面' + level + '：' + message); });
  const shot = async name => {
    await wait(150);
    writeFileSync(join(shotsDir, name + '.png'), (await page.capturePage()).toPNG());
    console.log('截图', join(shotsDir, name + '.png'));
  };
  const presence = [];
  const topic = channel('undici:request:create');
  const listen = ({ request: sent }) => { if (sent.path === '/presence') presence.push(Date.now()); };
  topic.subscribe(listen);

  let ownTimeTurn = false, sequence = 0;
  const relay = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'companion' }] }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString()), last = body.messages.at(-1);
    const text = typeof last?.content === 'string' ? last.content : (last?.content ?? []).map(part => part.text ?? '').join('\n');
    const tools = (body.tools ?? []).map(t => t.function.name);
    let result = '嗯嗯。';
    if (last?.role === 'user' && text.includes(ownTimeMarker) && tools.includes('write')) {
      ownTimeTurn = true;
      result = { name: 'write', args: { path: 'check-notes/today.md', content: '验收时写的一页小记。\n' } };
    } else if (ownTimeTurn && last?.role === 'tool') {
      ownTimeTurn = false;
      // Keep her at the keyboard long enough to see the step on her monitor.
      await wait(12_000);
      result = '写了 check-notes/today.md，一页小记，做完了。';
    } else if (last?.role === 'user' && text.includes(replyMarker)) {
      result = `收到啦。\n\n第二条，慢一点出来。\n\n这是[带空格的小记](${join(dir, 'check notes', 'today.md')})`;
    }
    answer(res, result, ++sequence);
  });
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));

  try {
    // Quiet until the steps that need her own time.
    await request(dir, '/own-time', { level: 'off' });

    // ---- 1. focus together ----
    await checkPomodoroFlow(window, shot);

    // ---- 2. presence: window and system events, reported after five seconds ----
    async function reported(label, act, { atOnce = false } = {}) {
      const since = Date.now(), count = presence.length;
      act();
      await until(async () => presence.length > count, label + '后上报在场状态', 12_000).catch(async error => {
        const visible = await read('document.visibilityState');
        throw Error(`${error.message}（页面 ${visible}，最小化 ${window.isMinimized()}）`);
      });
      const after = presence[count] - since;
      if (atOnce) assert.ok(after < 1500, `${label}应立即上报，实际 ${after} ms`);
      else assert.ok(after >= 4900, `${label}应在保持 5 秒后上报，实际 ${after} ms`);
      console.log(`在场：${label}后 ${after} ms 上报`);
    }
    // Let the opening report settle first.
    await wait(6000);
    await reported('最小化', () => window.minimize());
    await reported('恢复窗口', () => window.restore());
    await reported('锁屏', () => powerMonitor.emit('lock-screen'));
    await reported('解锁', () => powerMonitor.emit('unlock-screen'));
    await reported('睡眠', () => powerMonitor.emit('suspend'), { atOnce: true });
    await reported('唤醒', () => powerMonitor.emit('resume'));
    // A blip shorter than five seconds is not reported.
    const count = presence.length;
    window.minimize(); await wait(1500); window.restore(); await wait(6500);
    assert.equal(presence.length, count, '1.5 秒的最小化不应上报');
    console.log('在场：短暂最小化未上报（防抖）');

    // ---- 3. CRT games ----
    await read("window.mikuCheck.openCrt('games', 'beat')");
    await until(() => read("window.mikuCheck.shot() === 'crt'"), 'CRT 近景');
    await wait(1500);
    await shot('crt-games-board');
    const before = await request(dir, '/arcade');
    await read("window.mikuCheck.playGame('beat')");
    await wait(500);
    assert.equal(await read('window.mikuCheck.playing()'), true, '节拍应在运行');
    for (let i = 0; i < 24; i++) {
      const key = ['D', 'F', 'J', 'K'][i % 4];
      page.sendInputEvent({ type: 'keyDown', keyCode: key }); await wait(60);
      page.sendInputEvent({ type: 'keyUp', keyCode: key }); await wait(60);
    }
    await shot('crt-game-beat');
    page.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await until(() => read('!window.mikuCheck.playing()'), 'Esc 退出游戏');
    assert.equal(await read("window.mikuCheck.shot()"), 'crt', 'Esc 只退出游戏，留在 CRT');
    assert.deepEqual(await request(dir, '/arcade'), before, '中途退出不记分');
    await read("window.mikuCheck.playGame('solder')");
    for (let i = 0; i < 3; i++) {
      page.sendInputEvent({ type: 'keyDown', keyCode: 'Space' }); await wait(20);
      page.sendInputEvent({ type: 'keyUp', keyCode: 'Space' }); await wait(20);
    }
    await until(() => read('!window.mikuCheck.playing()'), '焊点三次冷焊后结束');
    await until(async () => (await request(dir, '/arcade')).games.find(g => g.id === 'solder')?.you.length === 1, '提交一局分数');
    await shot('crt-game-result');
    await read('window.mikuCheck.leaveCrt()');
    await until(() => read("window.mikuCheck.shot() === 'main'"), '回到主镜头');
    console.log('CRT：游戏栏和排行、键盘游玩、Esc 不记分、结束后记分通过。');

    // ---- 4. a model for her ----
    await click('[data-open=settings]');
    await until(() => read("!!document.querySelector('[data-add-provider]')"), '模型设置');
    await click('[data-add-provider]');
    await click('[data-relay=openai-completions]');
    await read(`document.querySelector('[data-name]').value='Companion check';
      document.querySelector('[data-endpoint]').value=${JSON.stringify('http://127.0.0.1:' + relay.address().port + '/v1')};
      document.querySelector('[data-secret]').value='companion-check-fixture';
      document.querySelector('[data-model]').value='companion'`);
    await click('.connection-form [type=submit]');
    await until(() => read("!!document.querySelector('[data-provider-edit]')"), '保存连接', 90_000);
    await click('[data-role=companion] summary');
    const choice = `[...document.querySelectorAll('[data-role=companion] .combo-list button')].find(b => b.textContent === 'companion')`;
    await until(() => read(`!!(${choice})`), '模型选项');
    await read(`${choice}.click()`);
    await until(() => read("!document.querySelector('#input').disabled"), '选好模型');
    await click('[data-nav=close]');

    // ---- 5. her own time: typing, her monitor, the line over her head; then the screensaver ----
    const idle = async () => (await request(dir, '/snapshot')).runs.every(r => r.status !== 'queued' && r.status !== 'running');
    // Choosing a model lets whatever was waiting go out (the focus end line); it is queued a tick later.
    // She reaches for the phone herself: no message bubble.
    let bubbleSeen = false;
    const watchBubble = setInterval(() => { void read('window.mikuCheck.scene()?.bubble').then(on => { bubbleSeen ||= !!on; }, () => {}); }, 50);
    await wait(3000);
    await until(idle, '先说完等着的话', 30_000);
    await wait(1500);
    clearInterval(watchBubble);
    assert.equal(bubbleSeen, false, '她主动开口拿手机时不弹来信气泡');
    // After a chat she keeps the phone a while; her own time is shown as typing once it is down.
    await until(async () => await idle() && await read("['seated-idle', 'handheld-play', 'sleep-breathing'].includes(window.mikuCheck.scene().action)"),
      '聊完放下手机', 90_000);
    await request(dir, '/own-time', { level: 'normal' });
    await until(async () => (await request(dir, '/snapshot')).activity?.running && (await request(dir, '/snapshot')).activity?.step, '她自己的时间开始并走到第一步', 30_000);
    const seen = [];
    await until(async () => {
      const snapshot = await request(dir, '/snapshot');
      const runs = snapshot.runs.filter(r => r.status === 'running' || r.status === 'queued')
        .map(r => `${r.sessionId === snapshot.companionId ? 'main' : r.sessionId.slice(0, 6)}:${r.source}/${r.trigger ?? ''}`).join(',');
      const action = (await read('window.mikuCheck.scene().action')) + ' [' + runs + ']';
      if (seen.at(-1) !== action) seen.push(action);
      return action.startsWith('typing ');
    }, '她自己的时间里在打字').catch(error => { throw Error(`${error.message}（动作依次为 ${seen.join(' → ')}）`); });
    assert.equal(await read('window.mikuCheck.scene().monitor'), 'replay', '打字时显示器是 PowerShell');
    assert.equal(await read("!!document.querySelector('.chat-open .now')"), false, '头像不再有悬停行');
    // The pointer on her head shows what she is doing; elsewhere nothing.
    const hover = async at => { page.sendInputEvent({ type: 'mouseMove', x: Math.round(at.x), y: Math.round(at.y) }); await wait(250); };
    const herNow = "document.querySelector('.her-now.on')?.textContent || ''";
    const head = await read('window.mikuCheck.head()');
    assert.ok(head && head.r > 4, '能取到她头部的位置');
    await hover({ x: head.x + head.r * 4, y: head.y + head.r * 4 });
    assert.equal(await read(herNow), '', '鼠标不在头上不显示');
    await hover(head);
    await until(async () => { await hover(await read('window.mikuCheck.head()')); return /^正在写/.test(await read(herNow)); }, '悬停头部显示她在做什么');
    console.log('悬停：' + await read(herNow));
    await wait(1000);
    await shot('own-time-terminal');
    await until(async () => (await request(dir, '/snapshot')).activity?.running === false, '她自己的时间结束', 30_000);
    await until(async () => { await hover(await read('window.mikuCheck.head()')); return await read(herNow) === ''; }, '没在做事时悬停不显示');
    await hover({ x: 5, y: 5 });
    await until(() => read("window.mikuCheck.scene().monitor === 'saver'"), '不打字时显示器是屏保', 30_000);
    await wait(1500);
    await shot('own-time-screensaver');
    console.log('她自己的时间：打字、PowerShell、头顶悬停行、结束后屏保通过。');

    // ---- 6. her reply waits until she holds the phone, then comes out bubble by bubble ----
    await until(idle, '主动开口说完', 30_000);
    await read("document.querySelector('#chat-open').click()");
    const sent = Date.now();
    bubbleSeen = false;
    const watchReply = setInterval(() => { void read('window.mikuCheck.scene()?.bubble').then(on => { bubbleSeen ||= !!on; }, () => {}); }, 50);
    await read(`document.querySelector('#input').value=${JSON.stringify(replyMarker)}; document.querySelector('#send-btn').click()`);
    let returned = 0, shown = 0, action = '';
    const bubbles = "[...document.querySelectorAll('#stream .m.her .bub.say')].map(b => b.textContent)";
    const times = [];
    await until(async () => {
      if (!returned) {
        const run = (await request(dir, '/snapshot')).runs.find(r => r.input?.includes?.(replyMarker));
        if (run?.result?.includes('收到啦')) returned = Date.now();
      }
      const list = await read(bubbles), from = list.findIndex(text => text.includes('收到啦'));
      if (from >= 0) {
        const count = list.length - from;
        if (!shown) { shown = Date.now(); action = await read('window.mikuCheck.scene().action'); }
        while (times.length < count) times.push(Date.now());
      }
      return returned && times.length >= 3;
    }, '回复逐条出现', 30_000);
    clearInterval(watchReply);
    const waited = shown - returned;
    console.log(`回复：发送后 ${returned - sent} ms 存好，再过 ${waited} ms 显示，此时动作 ${action}；气泡间隔 ${times[1] - times[0]} / ${times[2] - times[1]} ms`);
    assert.equal(action, 'phone-reading', '她拿起手机后才显示');
    assert.equal(bubbleSeen, true, '用户发消息时弹来信气泡');
    assert.ok(times[1] - times[0] >= 400 && times[2] - times[1] >= 400, '气泡一条一条出来');
    assert.ok(await read("!!document.querySelector('#stream .ts')"), '有时间分隔');
    assert.ok(await read("[...document.querySelectorAll('#stream a.lk')].some(a => a.title.includes('check notes'))"), '带空格的路径链接可以点');
    await shot('reply-after-phone');
    console.log('桌面陪伴检查通过。截图在 ' + shotsDir);
  } finally {
    topic.unsubscribe(listen);
    relay.closeAllConnections();
    await new Promise(resolve => relay.close(resolve));
  }
}
