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
      result = '写了 check-notes/today.md，一页小记，做完了。没什么要说的。';
    } else if (last?.role === 'user' && text.includes(replyMarker)) result = '收到啦。';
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

    // ---- 5. her own time: typing, her monitor's terminal, the avatar line; then the screensaver ----
    const idle = async () => (await request(dir, '/snapshot')).runs.every(r => r.status !== 'queued' && r.status !== 'running');
    // Choosing a model lets whatever was waiting go out (the focus end line); it is queued a tick later.
    await wait(3000);
    await until(idle, '先说完等着的话', 30_000);
    // After a chat she keeps the phone a while; her own time is shown as typing once it is down.
    await until(async () => await idle() && await read("['seated-idle', 'handheld-play', 'sleep-breathing'].includes(window.mikuCheck.scene().action)"),
      '聊完放下手机', 90_000);
    await request(dir, '/own-time', { level: 'normal' });
    await until(async () => (await request(dir, '/snapshot')).activity?.running && (await request(dir, '/snapshot')).activity?.step, '她自己的时间开始并走到第一步', 30_000);
    await until(() => read("/在写/.test(document.querySelector('.chat-open .now')?.textContent || '')"), '头像悬停行显示当前步骤');
    const seen = [];
    await until(async () => {
      const snapshot = await request(dir, '/snapshot');
      const runs = snapshot.runs.filter(r => r.status === 'running' || r.status === 'queued')
        .map(r => `${r.sessionId === snapshot.companionId ? 'main' : r.sessionId.slice(0, 6)}:${r.source}/${r.trigger ?? ''}`).join(',');
      const action = (await read('window.mikuCheck.scene().action')) + ' [' + runs + ']';
      if (seen.at(-1) !== action) seen.push(action);
      return action.startsWith('typing ');
    }, '她自己的时间里在打字').catch(error => { throw Error(`${error.message}（动作依次为 ${seen.join(' → ')}）`); });
    await wait(1500);
    await shot('own-time-terminal');
    await until(async () => (await request(dir, '/snapshot')).activity?.running === false, '她自己的时间结束', 30_000);
    await until(() => read("(document.querySelector('.chat-open .now')?.textContent || '').startsWith('写了')"), '头像悬停行显示小结第一句');
    await wait(1500);
    await shot('own-time-screensaver');
    console.log('她自己的时间：打字、显示器终端、悬停行、结束后屏保通过。');

    // ---- 6. her reply waits for the phone, at most three seconds ----
    await until(idle, '主动开口说完', 30_000);
    const sent = Date.now();
    await read(`document.querySelector('#input').value=${JSON.stringify(replyMarker)}; document.querySelector('#send-btn').click()`);
    let returned = 0, shown = 0, action = '';
    await until(async () => {
      if (!returned) {
        const run = (await request(dir, '/snapshot')).runs.find(r => r.input?.includes?.(replyMarker));
        if (run?.result?.includes('收到啦')) returned = Date.now();
      }
      if (!shown && await read("document.querySelector('#stream').textContent.includes('收到啦')")) {
        shown = Date.now(); action = await read('window.mikuCheck.scene().action');
      }
      return returned && shown;
    }, '回复出现', 20_000);
    const waited = shown - returned;
    console.log(`回复：发送后 ${returned - sent} ms 存好，再过 ${waited} ms 显示，此时动作 ${action}`);
    assert.ok(waited <= 3300, '文字到达后最多再等 3 秒');
    assert.ok(action === 'phone-reading' || waited >= 2700, '要么她已在看手机，要么等满了 3 秒');
    await shot('reply-after-phone');
    console.log('桌面陪伴检查通过。截图在 ' + shotsDir);
  } finally {
    topic.unsubscribe(listen);
    relay.closeAllConnections();
    await new Promise(resolve => relay.close(resolve));
  }
}
