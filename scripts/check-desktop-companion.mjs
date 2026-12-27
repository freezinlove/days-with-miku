// A real Electron window and real input, driven against a local fixture model.
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { app, dialog, powerMonitor } from 'electron';
import { request } from '../dist/client.js';
import { checkPomodoroFlow } from './check-desktop-pomodoro.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const skippedSong = 'アンノウン・マザーグース';
const js = JSON.stringify;

function answer(res, value, sequence) {
  const tool = typeof value !== 'string';
  const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'round2-' + sequence, type: 'function',
    function: { name: value.name, arguments: js(value.args) } }] } : { role: 'assistant', content: value };
  for (const [body, finish_reason] of [[delta, null], [{}, tool ? 'tool_calls' : 'stop']]) {
    res.write('data: ' + js({ id: 'chunk-' + sequence, model: 'companion', choices: [{ index: 0, delta: body, finish_reason }] }) + '\n\n');
  }
  res.end('data: [DONE]\n\n');
}

export async function checkCompanionFlow(window, shotsDir) {
  const data = process.env.MIKU_HOME, page = window.webContents;
  const http = (route, body) => request(data, route, body);
  const read = code => page.executeJavaScript(code);
  const say = '#stream .m.her .bub.say';
  const dots = '!!document.querySelector("#stream .m.me .dots")';
  const scene = 'window.mikuCheck.scene()';
  const snap = () => http('/snapshot');
  const input = event => page.sendInputEvent(event);
  async function until(predicate, label, ms = 20_000) {
    const deadline = Date.now() + ms;
    do {
      const result = await (typeof predicate === 'string' ? read(predicate) : predicate());
      if (result) return result;
      await wait(30);
    } while (Date.now() < deadline);
    throw Error('等待超时：' + label);
  }
  const pos = selector => until('(() => { const e = document.querySelector(' + js(selector) + '); if (!e?.checkVisibility() || e.closest("[inert]")) return null;'
    + ' const r = e.getBoundingClientRect(); return r.width && r.height && {x: Math.round(r.x+r.width/2), y: Math.round(r.y+r.height/2)}; })()', selector);
  const move = ({ x, y }) => input({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
  const clickAt = ({ x, y }) => {
    move({ x, y });
    for (const type of ['mouseDown','mouseUp']) input({ type, x, y, button: 'left', clickCount: 1 });
  };
  const click = async selector => clickAt(await pos(selector));
  const key = (keyCode, modifiers = []) => {
    input({ type: 'keyDown', keyCode, modifiers });
    // A real Enter also sends its character; the page cancels it on keydown when Enter sends.
    if (keyCode === 'Enter') input({ type: 'char', keyCode: String.fromCharCode(13), modifiers });
    input({ type: 'keyUp', keyCode, modifiers });
  };
  const type = text => { for (const char of text) input({ type: 'char', keyCode: char }); };
  // Like a user, wait until the message has gone (the box empties) before writing the next one.
  const send = async text => {
    await click('#input'); type(text); await click('#send-btn');
    await until('document.querySelector("#input").value === ""', '消息已发出');
  };
  const expanded = () => read('document.querySelector("#chat-open").getAttribute("aria-expanded") === "true"');
  const chat = async () => { if (!await expanded()) await click('#chat-open'); };
  const awayFromChat = () => clickAt({ x: 15, y: 100 });
  const has = (selector, content) => '[...document.querySelectorAll(' + js(selector) + ')].some(e=>e.textContent.includes(' + js(content) + '))';
  const main = async () => {
    const s = await snap();
    return s.runs.filter(r => r.sessionId === s.companionId);
  };
  const idle = async () => (await main()).every(r => !['running','queued'].includes(r.status));

  mkdirSync(shotsDir, { recursive: true });
  const shot = async name => {
    const file = join(shotsDir, name + '.png');
    writeFileSync(file, (await page.capturePage()).toPNG());
    console.log('截图', file);
  };
  const failed = [], blocked = [];
  async function item(number, check, { needsChat = false } = {}) {
    if (needsChat && !modelReady) { blocked.push(number); console.log(number, '未验证：模拟模型接入失败'); return; }
    try { await check(); await shot('r2-' + number); console.log(number, '通过'); }
    catch (error) {
      failed.push(number);
      console.error(number, '不通过', error);
      if (String(number).startsWith('18')) {
        const detail = await read("(()=>{const h=window.mikuCheck.head();const at=h&&document.elementFromPoint(h.x,h.y);return {head:h, action:window.mikuCheck.scene().action, camera:window.mikuCheck.scene().camera, hit:at?.id||at?.className};})()").catch(() => null);
        console.error('悬停失败状态', detail);
      }
      await shot('r2-' + number + '-failure').catch(() => {});
    }
  }

  const typingRequests = [], presence = [];
  const topic = channel('undici:request:create');
  const listener = ({ request: sent }) => {
    if (sent.path === '/typing') typingRequests.push(Date.now());
    if (sent.path === '/presence') presence.push(Date.now());
  };
  topic.subscribe(listener);
  const taskDir = join(data, 'round2-worker');
  mkdirSync(taskDir, { recursive: true });
  let sequence = 0, mode, modelReady = false;
  const pending = {};
  const hold = (name, ms = 15_000) => new Promise(resolve => {
    const timer = setTimeout(() => { delete pending[name]; resolve(); }, ms);
    pending[name] = () => { clearTimeout(timer); delete pending[name]; resolve(); };
  });
  const relay = createServer(async (req, res) => {
    try {
      if (req.method === 'GET') { res.setHeader('Content-Type', 'application/json'); return res.end(js({ data: [{ id: 'companion' }] })); }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString()), last = body.messages.at(-1);
      const text = typeof last?.content === 'string' ? last.content : (last?.content ?? []).map(x => x.text ?? '').join('\n');
      const tools = (body.tools ?? []).map(t => t.function.name);
      let result = 'NO_REPLY';
      if (last?.role === 'user' && text.includes('以上小结和清单是我自己留下的记录') && tools.includes('write')) {
        mode = 'own';
        result = { name: 'write', args: { path: 'check-notes/today.html', content: '<h1>Round two own time</h1>' } };
      } else if (last?.role === 'tool' && !tools.includes('task_start') && mode === 'own') {
        await hold('own', 30_000);
        result = '写了 studio/check-notes/today.html。';
      } else if (last?.role === 'user' && text.includes('R2-DELEGATE') && tools.includes('task_start')) {
        mode = 'worker';
        result = { name: 'task_start', args: { title: 'R2 worker', brief: 'Write a small fixture', cwd: taskDir } };
      } else if (last?.role === 'user' && !tools.includes('task_start') && mode === 'worker') {
        result = { name: 'write', args: { path: 'worker.md', content: '# Round two worker\n' } };
      } else if (last?.role === 'tool' && mode === 'worker') {
        if (tools.includes('task_start')) result = '已经交给她啦。';
        else { await hold('worker', 30_000); result = 'Worker finished.'; }
      } else if (text.includes('小游戏「葱葱蛇」') && text.includes('超过了我的最高')) {
        result = '哎！\n\n[表情:10]\n\n我的葱葱蛇纪录被你抢走了！';
      } else if (text.includes('R2-FIRST')) {
        const id = ++sequence;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const part = (delta, finish_reason) => res.write('data: ' + js({ id:'chunk-' + id, model:'companion', choices:[{index:0,delta,finish_reason}] }) + '\n\n');
        part({ role:'assistant', content:'FIRST-FIXTURE\n\n' }, null);
        await hold('first', 25_000);
        part({ content:'LAST-FIRST-FIXTURE' }, null); part({}, 'stop');
        return res.end('data: [DONE]\n\n');
      } else if (text.includes('R2-NEXT')) {
        result = 'NEXT-FIXTURE';
      } else if (text.includes('R2-LONG')) {
        result = Array.from({ length: 14 }, (_, i) => 'HISTORY-' + i + ' ' + 'Visible chat text to fill the scroll area. '.repeat(2)).join('\n\n');
      } else if (last?.role === 'user' && text.endsWith('[表情:02]')) {
        result = '[表情:17]';
      } else if (text.includes('R2-TIME')) {
        await hold('time'); result = 'TIMED-ASSISTANT\n\nTIMED-SECOND';
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      answer(res, result, ++sequence);
    } catch (error) { res.destroy(error); }
  });
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));

  try {
    window.focus();
    await http('/own-time', { level: 'off' });

    // Preserve the old focus and presence smoke checks, but make their failure independent.
    await item('legacy-focus', () => checkPomodoroFlow(window, shot, { click, escape: () => key('Escape') }));
    await item('legacy-presence', async () => {
      window.show(); window.focus(); page.focus();
      await wait(5500);
      for (const [label, change] of [
        ['minimize', () => window.minimize()], ['restore', () => window.restore()],
        ['lock', () => powerMonitor.emit('lock-screen')], ['unlock', () => powerMonitor.emit('unlock-screen')],
        ['suspend', () => powerMonitor.emit('suspend')], ['resume', () => powerMonitor.emit('resume')],
      ]) {
        const n = presence.length, t = Date.now();
        change();
        await until(() => presence.length > n, label, 12_000);
        const elapsed = presence[n] - t;
        assert.ok(elapsed < 1500, label + ' ' + elapsed + 'ms');
        console.log('在场', label, elapsed, 'ms');
      }
      window.focus(); page.focus();
      await wait(500);
      const n = presence.length;
      window.minimize(); await wait(1500); window.restore(); window.focus(); await wait(5500);
      assert.equal(presence.length, n+2, '短时最小化和恢复都要及时上报');
    });

    // A failed minimize probe must not leave all subsequent input tests hidden.
    if (window.isMinimized()) window.restore();
    window.focus(); page.focus();

    await item('26', async () => {
      const prefsFile = join(app.getPath('userData'), 'desktop.json');
      if (existsSync(prefsFile)) assert.equal(JSON.parse(readFileSync(prefsFile, 'utf8')).volume, undefined);
      if (!await read('!!document.querySelector("[data-page=general]")')) await click('[data-open=settings]');
      await click('[data-page=general]');
      await until('!!document.querySelector("[data-volume]")', '音量设置');
      assert.equal(await read('document.querySelector("[data-volume]").value'), '50');
      // Audio is detached from the DOM. Inspect the existing instance, not a newly created player.
      page.debugger.attach();
      try {
        const cmd = (...args) => page.debugger.sendCommand(...args);
        const proto = (await cmd('Runtime.evaluate', { expression:'HTMLAudioElement.prototype' })).result.objectId;
        const players = (await cmd('Runtime.queryObjects', { prototypeObjectId:proto })).objects.objectId;
        const result = await cmd('Runtime.callFunctionOn', { objectId:players, returnByValue:true,
          functionDeclaration:"function(){return Array.from(this).filter(e=>e.src.includes('/music/')).map(e=>e.volume);}" });
        assert.deepEqual(result.result.value, [.5], '实际页面播放器默认音量');
      } finally { page.debugger.detach(); }
      await shot('r2-26-fresh-volume');
      await click('[data-nav=close]');
    });

    await item('28', async () => {
      const listing = await read('window.miku.music.list()');
      assert.ok(listing.files.length > 0, '必须真的载入歌单，而不是空列表');
      assert.ok(listing.files.every(f => !f.includes(skippedSong)));
      assert.ok(!readFileSync(join(root, 'music', 'playlist.m3u8'), 'utf8').includes(skippedSong));
      assert.ok(readdirSync(join(root, 'music')).every(f => !f.includes(skippedSong)));
      await click('[data-open=settings]'); await click('[data-page=general]');
      await until('!!document.querySelector("[data-volume]")', '歌单来源与曲数');
      // The title and artist are display text. A click must not close the current panel or move the camera.
      await until(scene + '.camera.target==="portrait" && '+scene+'.camera.arrived','设置面板镜头到位');
      const shotBefore = await read('window.mikuCheck.shot()');
      await click('#music .tt b');
      await wait(300);
      assert.equal(await read('window.mikuCheck.shot()'), shotBefore);
      assert.ok(await read('!!document.querySelector("[data-volume]") && !document.querySelector("#music [data-crt]")'));
      assert.equal(await read('getComputedStyle(document.querySelector("#music .tt")).cursor'), 'auto');
      assert.equal(await read('getComputedStyle(document.querySelector("#music .tt b")).textDecorationLine'), 'none');
      const song = () => read('document.querySelector("#music .tt b").textContent');
      const original = await song();
      await click('[data-m=next]');
      await until(async () => (await song()) !== original, '下一首');
      await click('[data-m=prev]');
      await until(async () => (await song()) === original, '上一首');
      await shot('r2-28-bundled-playlist');
      console.log('28', listing.files.length, 'titles; removed title absent from playlist, listing and files');
      await click('[data-nav=close]');
    });

    // Passive renderer probes, installed after app startup and removed with this window.
    // They observe product rendering and do not open panels, switch state, or send model input.
    await read("(async()=>{ const T=await import('three'); const obs=window.r2Obs={crt:[], notes:0, saver:null};"
      + " const fill=CanvasRenderingContext2D.prototype.fillText;"
      + " CanvasRenderingContext2D.prototype.fillText=function(t,...a){"
      + " if(this.canvas.width===768&&this.canvas.height===576&&['STEREO','PAUSED','歌单'].includes(t))"
      + " obs.crt.push({mode:t==='歌单'?'list':'now',at:Date.now(),camera:window.mikuCheck.scene().camera});"
      + " return fill.call(this,t,...a);};"
      + " const notes=new WeakMap(); const sprite=T.Sprite.prototype.onBeforeRender;"
      + " T.Sprite.prototype.onBeforeRender=function(...a){"
      + " if(this.renderOrder===2&&this.material?.map?.image?.width===64){const now=performance.now();"
      + " if(!notes.has(this)||now-notes.get(this)>600)obs.notes++; notes.set(this,now); obs.noteSeen=now;}"
      + " return sprite?.apply(this,a);};"
      + " const mesh=T.Mesh.prototype.onBeforeRender;"
      + " T.Mesh.prototype.onBeforeRender=function(...a){if(this.name==='PowerShell display'&&this.material.uniforms?.time)"
      + " obs.saver={time:this.material.uniforms.time.value, shader:this.material.fragmentShader};"
      + " return mesh?.apply(this,a);}; })()");

    await item('17', async () => {
      await until(scene + '.camera.target==="main" && '+scene+'.camera.arrived','关面板后回到主机位');
      // Use actual scene hit testing: find the case first, then wait for the dwell and fade.
      const canvas = await read('(()=>{const r=document.querySelector("#stage").getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};})()');
      let at;
      for (let y = .58; y <= .8 && !at; y += .04) {
        for (let x = .23; x <= .30 && !at; x += .04) {
          const point = { x: Math.round(canvas.x + x * canvas.w), y: Math.round(canvas.y + y * canvas.h) };
          move(point); await wait(12);
          if (await read('document.querySelector("#stage").style.cursor==="pointer" && document.querySelector("#stage").matches(":hover")')) at = point;
        }
      }
      assert.ok(at, '真实鼠标应能命中 CRT');
      await until('document.querySelector("#hint.on")?.textContent.includes("歌单")', 'CRT 悬停标签');
      await wait(220);
      await shot('r2-17-before');
      input({ type:'mouseDown', ...at, button:'left', clickCount:1 });
      await wait(130);
      await shot('r2-17-press');
      const outside = { x:Math.round(canvas.w / 2), y:Math.round(canvas.h / 2) };
      move(outside);
      input({ type:'mouseUp', ...outside, button:'left', clickCount:1 });
      await wait(200);
      assert.equal(await read(scene + '.camera.target'), 'main', '拖出取消');
      const t = Date.now();
      clickAt(at);
      let moving;
      await until(async () => {
        const cam = await read(scene + '.camera');
        if (cam.target !== 'crt' || cam.frame <= 1) return false;
        moving = Date.now();
        return true;
      }, 'CRT 镜头开始动', 5000);
      console.log('17 click → camera frame > 1:', moving - t, 'ms (polling upper bound)');
      await until(scene + '.camera.arrived', 'CRT 镜头到位');
      const list = await until('window.r2Obs.crt.find(e=>e.at >= ' + t + ' && e.mode==="list")', '进入后画列表');
      assert.equal(list.camera.arrived, true);
      assert.equal(list.camera.target, 'crt');
      assert.equal(await read('document.querySelector("#chat").checkVisibility()'), false, '电台隐藏聊天');
      await shot('r2-17-arrived-list');
      const back = Date.now();
      await click('#back-scene');
      const now = await until('window.r2Obs.crt.find(e=>e.at >= ' + back + ' && e.mode==="now")', '返回时切回电台');
      assert.equal(now.camera.target, 'main');
      assert.equal(now.camera.arrived, false);
      await until(scene + '.camera.arrived', '回主镜头');
    });

    await item('25', async () => {
      const control = '.skill-settings input[role=switch]';
      await click('[data-open=skills]'); await pos(control);
      assert.equal(await read('document.querySelector(".skill-settings label").textContent.trim()'), '她整理的做法先给我确认');
      assert.equal(await read('document.querySelector(".skill-settings .bad").textContent.trim()'), '');
      const before = (await http('/skills')).writeApproval;
      await click(control); await until(async () => (await http('/skills')).writeApproval === !before, '后台保存确认设置');
      await click('[data-nav=close]');
      // A fading sheet can still be visible. Reopen as soon as it gives up input.
      await until('document.querySelector("#ws").inert && !document.body.classList.contains("panel-open")', '做法面板交还操作');
      await click('[data-open=skills]'); await pos(control);
      assert.equal(await read('document.querySelector(".skill-settings input").checked'), !before);
      await shot('r2-25-confirm-toggle');
      await click('[data-nav=close]');
    });

    try {
      // Use the same isolated relay setup as the other desktop checks.
      const {id} = await http('/connections/test-and-save', {api:'openai-completions', name:'Companion check',
        baseUrl:'http://127.0.0.1:' + relay.address().port + '/v1', apiKey:'companion-check-fixture',
        models:['companion'], testModel:'companion', catalog:[]});
      await http('/desktop-model', {role:'companion', provider:id, id:'companion'});
      // Opening the model page refreshes the renderer's cached model selection.
      await click('[data-open=settings]');
      await click('[data-page=model]');
      await until('!!document.querySelector("[data-role=companion] summary")','已配置的聊天模型');
      await until('!document.querySelector("#input").disabled', '模拟模型可用', 25_000);
      modelReady = true;
      if (await read('!!document.querySelector("[data-nav=close]")')) await click('[data-nav=close]');
      await until('document.querySelector("#ws").inert && !document.body.classList.contains("panel-open")', '设置面板关闭');
      await until(idle, '固定节点或问候结束');
    } catch (error) { console.error('Fixture setup', error); failed.push('model-fixture'); }

    await item('arcade', async () => {
      if (await expanded()) awayFromChat();
      await pos('#chat-open');
      const avatar = 'document.querySelector("#chat-open").checkVisibility()';
      const playing = 'window.mikuCheck.playing()';
      try {
        await read("window.mikuCheck.openCrt('games', 'leek-loop')");
        await until(scene + '.camera.target==="crt" && ' + scene + '.camera.arrived && !' + avatar, '排行榜隐藏聊天头像');
        await read("window.mikuCheck.playGame('leek-loop')");
        await until(playing + ' && mikuCheck.gameState()?.mode==="home" && !' + avatar, '标题就绪且隐藏头像');
        await shot('arcade-title');
        key('Enter');
        await wait(1600);
        await shot('arcade-play');
        await until('!' + playing + ' && !' + avatar, '结算时隐藏头像');
        await shot('arcade-score');
        const score = (await http('/arcade')).games.find(g => g.id === 'leek-loop').you[0];
        assert.ok(score.score >= 10);
        // The first leek is straight ahead. Exercise the lead notification separately.
        if (score.score <= 50) await http('/arcade', { game: 'leek-loop', score: 60 });
        await wait(3600);
        await read("window.mikuCheck.playGame('beat-wing')");
        // During this round there are no other UI sounds. Count actual Web Audio starts.
        await read(`(() => {
          const proto = AudioBufferSourceNode.prototype, start = proto.start;
          window.r2Obs.cues = 0;
          proto.start = function (...args) { window.r2Obs.cues++; return start.apply(this, args); };
          window.r2Obs.restoreSound = () => { proto.start = start; };
        })()`);
        const run = await until(async () => (await main()).find(r => r.trigger === 'arcade' && r.result), '收到反超消息', 45_000);
        console.log('反超到搭话启动', Date.parse(run.startedAt) - Date.parse(score.at), 'ms');
        await until(has(say, '葱葱蛇纪录'), '取机后收到消息');
        await wait(6200);
        assert.equal(await read('window.r2Obs.cues'), 1, '主动消息的三个气泡只响一次');
        const during = await read('({playing:' + playing + ',avatar:' + avatar + ',shot:' + scene + '.camera.target,panel:document.querySelector(".rb.on")?.dataset.open ?? null})');
        assert.deepEqual(during, {playing:true, avatar:false, shot:'crt', panel:null});
        key('Escape');
        await until('!' + playing + ' && !' + avatar + ' && !document.querySelector("#chat-peek").checkVisibility()', '回到排行榜仍隐藏头像和预览');
        await click('#back-scene');
        await until(avatar + ' && document.querySelector("#chat-peek").checkVisibility() && ' +
          has('#chat-peek', '葱葱蛇纪录'), '退出 CRT 后才开始显示预览');
        await wait(250);
        await shot('arcade-peek');
        await click('#chat-open');
        await until(expanded, '点击回到房间后的头像展开对话');
        await pos('#input');
        awayFromChat();
        await until(async () => !await expanded(), '点击空白处收起对话');
      } catch (error) {
        await shot('arcade-interrupted');
        throw error;
      } finally {
        await read('window.r2Obs.restoreSound?.(); window.mikuCheck.leaveCrt()');
      }
      await until(scene + '.camera.target==="main" && ' + scene + '.camera.arrived', '回到房间');
    }, { needsChat:true });

    let draftProof;
    if (modelReady) {
      try {
        // A fixed line can be queued a tick after the model is chosen: start from a settled idle chat.
        await wait(1500); await until(idle, '开始前主聊天空闲');
        await chat(); await click('#input');
        const start = typingRequests.length;
        type('R2-'); await until(() => typingRequests.length >= start + 1, '空到有字');
        type('FIRST'); await wait(250);
        const continued = typingRequests.length - start, beforeSend = await read(dots);
        await shot('r2-13-unsent');
        await click('#send-btn');
        await until(async () => (await main()).some(r => r.input === 'R2-FIRST'), '第一条已接收');
        await until('document.querySelector("#input").value === ""', '发送后清草稿');
        await click('#input'); type('draft');
        await until(async () => (await main()).some(r => r.input === 'R2-FIRST' && r.status === 'queued'), '等待中的第一条');
        await wait(300);
        const waiting = await read(dots);
        await shot('r2-11-13-draft');
        await wait(3300);
        const held = !pending.first, afterWait = typingRequests.length - start;
        const erased = Date.now();
        key('A', ['control']); key('Backspace');
        await until(() => !!pending.first, '清空草稿后开启第一轮', 4500);
        const clearToRequest = Date.now() - erased, afterClear = typingRequests.length - start;
        await until(has(say, 'FIRST-FIXTURE'), '第一轮回复已经开始展示');
        await click('#input'); type('R2-NEXT');
        const running = await read(dots);
        await shot('r2-13-running');
        draftProof = { continued, beforeSend, waiting, held, afterWait, clearToRequest, afterClear, running };
        console.log('11/13', js(draftProof));
      } catch (error) { console.error('11/13 取证未完成', error); }
    }

    await item('11', async () => {
      assert.ok(draftProof, '草稿阶段取证未完成');
      const { continued, held, afterWait, afterClear, clearToRequest } = draftProof;
      assert.ok(clearToRequest >= 2000, '手动删空后必须重新等两秒');
      assert.deepEqual([continued, afterWait, afterClear], [1,3,4], '/typing 只在空与有字间改变时发');
      assert.ok(held);
    }, { needsChat: true });

    await item('13', async () => {
      assert.ok(draftProof, '草稿阶段取证未完成');
      assert.deepEqual([draftProof.beforeSend, draftProof.waiting, draftProof.running], [false,true,false]);
    }, { needsChat: true });

    await item('12', async () => {
      assert.ok(pending.first && await read('document.querySelector("#input").value === "R2-NEXT"'));
      const stop = '#stream .writing + button[data-interrupt]';
      await until('document.querySelectorAll('+js(stop)+').length === 1', '两个流式段落之间可以停止当前回复');
      const first = (await main()).find(r => r.input === 'R2-FIRST');
      assert.equal(await read('document.querySelector('+js(stop)+').dataset.interrupt'), first.id);
      await click('#send-btn');
      await until(async () => (await main()).some(r => r.input === 'R2-NEXT' && r.status === 'queued'), '第二条进入队列');
      assert.equal(await read('document.querySelector('+js(stop)+')?.dataset.interrupt'), first.id);
      assert.ok(!(await main()).find(r => r.input === 'R2-FIRST').directives.includes('R2-NEXT'));
      await shot('r2-12-queued');
      pending.first();
      await until(has(say, 'NEXT-FIXTURE'), '下一轮的回复显示');
      const order = await read('[...document.querySelectorAll("#stream .bub")].map(e=>e.textContent)');
      const lastFirst = order.indexOf('LAST-FIRST-FIXTURE');
      assert.ok(lastFirst >= 0 && lastFirst < order.indexOf('R2-NEXT'), order.join(' | '));
      assert.ok(order.indexOf('R2-NEXT') < order.indexOf('NEXT-FIXTURE'));
    }, { needsChat: true });
    pending.first?.();
    if (modelReady) await until(idle, '连发检查后的主聊天空闲').catch(() => {});

    await item('19', async () => {
      await chat(); await send('R2-LONG');
      await until(has(say, 'HISTORY-13'), '消息足够滚动', 55_000);
      const metrics = '(()=>{const s=document.querySelector("#stream"), c=document.querySelector("#comp").getBoundingClientRect(),'
        + ' b=document.querySelector("#chat-latest");const r=b.getBoundingClientRect();return {gap:s.scrollHeight-s.scrollTop-s.clientHeight,'
        + ' h:c.height, hidden:b.hidden, above:r.bottom<=c.top, clickable:document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2)===b};})()';
      const before = await read(metrics);
      assert.ok(before.gap <= 2);
      await click('#input'); type('line one');
      for (const line of ['line two','line three','line four']) { key('Enter', ['shift']); type(line); }
      const after = await read(metrics);
      assert.ok(after.h > before.h && after.gap <= 2 && after.hidden, js({ before, after }));
      await shot('r2-19-multiline-pinned');
      await wait(300); // Distinguish a deliberate wheel turn from the resize scroll event.
      const p = await pos('#stream');
      input({ type:'mouseWheel', x:p.x, y:p.y, deltaX:0, deltaY:950, canScroll:true });
      await until('!document.querySelector("#chat-latest").hidden', '向上滚动后回到最新浮层');
      assert.deepEqual(await read(metrics).then(x => [x.above,x.clickable]), [true,true]);
      await shot('r2-19-overlay');
      await click('#chat-latest');
      await until(async () => (await read(metrics)).gap <= 2, '点回到底部');
      await click('#input'); key('A', ['control']); key('Backspace');
    }, { needsChat: true });

    await item('20', async () => {
      const setTime = n => read('window.r2RealNow ??= Date.now; Date.now = () => window.r2RealNow() + ' + n + '; 0');
      const stamps = 'document.querySelectorAll("#stream .ts").length';
      const stampBefore = selector => '[...document.querySelectorAll("#stream .m")].find(e=>e.textContent.includes(' + js(selector) + '))?.previousElementSibling?.classList.contains("ts")';
      await chat();
      const before = await read(stamps);
      try {
        await setTime(301_000);
        await send('R2-TIME');
        await until(stampBefore('R2-TIME'), '隔 5 分钟，时间与用户气泡一起出现');
        assert.equal(await read(stamps), before + 1);
        await shot('r2-20-user-time');
        await until(() => !!pending.time, '模拟模型等待');
        await setTime(602_000);
        pending.time();
        await until(async () => (await main()).some(r => r.input === 'R2-TIME' && r.status === 'returned'), '模型已返回');
        // If she is still holding the phone her reply shows at once; otherwise it waits for her to pick it up.
        // Either way the time must not show before her first visible bubble.
        if (!await read(has(say, 'TIMED-ASSISTANT'))) {
          assert.equal(await read(stamps), before + 1, '时间不能抢先出现');
          await shot('r2-20-before-assistant-reveal');
        }
        await until(stampBefore('TIMED-ASSISTANT'), '时间和她的第一条可见气泡一起出现');
        assert.equal(await read(stamps), before + 2);
      } finally { pending.time?.(); await read('if(window.r2RealNow)Date.now=window.r2RealNow; 0'); }
    }, { needsChat: true });

    await item('21', async () => {
      await chat();
      // Real two-message batch with a draft holding the run; avatars belong to the visible tail.
      await send('R2-AVATAR-ONE'); await send('R2-AVATAR-TWO');
      const avatars = '(()=>{const rows=[...document.querySelectorAll("#stream .m.me")].filter(e=>e.textContent.includes("R2-AVATAR-"));'
        + 'return rows.map(e=>{const a=e.querySelector(".av.you");const s=getComputedStyle(a);return {tail:e.classList.contains("tail"),'
        + 'visible:s.visibility!=="hidden"&&s.display!=="none"&&Number(s.opacity)>0, text:getComputedStyle(a,"::after").content, image:s.backgroundImage};});})()';
      await until(async () => (await read(avatars)).length === 2, '连发的两个用户泡');
      const original = await read(avatars);
      assert.deepEqual(original.map(x=>x.tail), [false,true]);
      assert.deepEqual(original.map(x=>x.visible), [false,true]);
      assert.equal(original[1].text, '"我"');
      await shot('r2-21-default');
      await click('[data-open=settings]'); await click('[data-page=me]');
      const file = join(data, 'fixture-avatar.png');
      writeFileSync(file, (await page.capturePage({ x: 2, y: 2, width: 48, height: 48 })).toPNG());
      page.debugger.attach();
      try {
        // User clicks the visible chooser. CDP supplies its selected file in lieu of the OS dialog.
        await page.debugger.sendCommand('Page.enable');
        await page.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled:true });
        const chooser = new Promise(resolve => {
          const handler = (_e, method, params) => {
            if (method !== 'Page.fileChooserOpened') return;
            page.debugger.off('message', handler); resolve(params);
          };
          page.debugger.on('message', handler);
        });
        await click('[data-pick-avatar]');
        const selection = await Promise.race([chooser, wait(5000).then(() => null)]);
        assert.ok(selection?.backendNodeId, '选图片应打开系统文件选择器');
        await page.debugger.sendCommand('DOM.setFileInputFiles', { files:[file], backendNodeId:selection.backendNodeId });
        await until('!!document.querySelector("[data-clear-avatar]")', '头像图片已保存');
      } finally { page.debugger.detach(); }
      await click('[data-nav=close]');
      assert.match((await read(avatars))[1].image, /data:image/);
      await shot('r2-21-image');
      await click('[data-open=settings]'); await click('[data-page=me]'); await click('[data-clear-avatar]');
      await click('[data-nav=close]');
      assert.equal((await read(avatars))[1].text, '"我"');
    }, { needsChat:true });

    let worker;
    const herNow = 'document.querySelector(".her-now.on")?.textContent.trim() || ""';
    const hoverHead = async () => {
      const head = await read('window.mikuCheck.head()');
      if (!head) return '';
      move(head); await wait(120);
      return read(herNow);
    };
    await item('18-worker', async () => {
      await chat(); await send('R2-DELEGATE');
      worker = await until(async () => {
        const s = await snap();
        return s.tasks.find(t => t.title === 'R2 worker' && s.runs.some(r => r.id === t.runId && r.status === 'running'));
      }, '真实委托 worker 开始');
      let initial, elapsed;
      const start = Date.now();
      // Point as soon as the task is running, even if the phone camera has not retreated yet.
      const line = await until(async () => {
        const value = await hoverHead();
        initial ??= await read(scene + '.camera.target');
        if (!value) return false;
        elapsed = Date.now() - start;
        return value;
      }, 'worker 跑着时头顶可悬停', 13_000);
      assert.doesNotMatch(line, /worker|R2|\.md/i);
      await wait(230);
      await shot('r2-18-work-hover');
      await until(scene + '.ready && ' + scene + '.camera.arrived && ' + scene + '.action==="typing"', '打字循环稳定');
      const head = await read('window.mikuCheck.head()');
      const point = {x:Math.round(head.x), y:Math.round(head.y)};
      const before = (await main()).length;
      clickAt(point);
      await until(scene + '.touching', '轻触开始');
      assert.ok(await expanded(), '轻触保留聊天');
      assert.ok(await read('!!document.querySelector(".touch-sparkle svg")'));
      await shot('touch-feedback');
      await until('!' + scene + '.touching', '轻触结束');
      clickAt(point); await wait(150);
      assert.equal(await read(scene + '.touching'), false, '冷却期内不重播');
      assert.equal(await expanded(), false, '冷却期内正常收起聊天');
      assert.equal((await main()).length, before, '没有产生新的聊天');
      assert.ok(await read(herNow), '冷却时仍能悬停');
      console.log('18 worker', js({ elapsed, initial, line }));
    }, { needsChat:true });

    await item('24', async () => {
      assert.ok(worker, 'fixture worker required');
      const ring = '[data-open=tasks] .ring', red = '[data-open=tasks] .dot.red';
      await pos(ring);
      assert.notEqual(await read('getComputedStyle(document.querySelector(' + js(ring) + ')).animationName'), 'none');
      const ringStyle = 'getComputedStyle(document.querySelector(' + js(ring) + ')).transform';
      const before = await read(ringStyle); await wait(180);
      assert.notEqual(await read(ringStyle), before, '外圈确实旋转');
      await shot('r2-24-running');
      await until(() => !!pending.worker, 'worker 已运行到步骤');
      pending.worker();
      await until(async () => (await snap()).runs.some(r => r.id === worker.runId && r.status === 'returned'), 'worker 已完成');
      await until('!!document.querySelector(' + js(red) + ') && !document.querySelector(' + js(ring) + ')', '完成未看时有红点无旋转');
      await shot('r2-24-unread');
      await click('[data-open=tasks]');
      // sendInputEvent queues native mouse events. Observe the opened list before checking its unread state.
      await until('!!document.querySelector(' + js('[data-task="' + worker.id + '"]') + ')?.checkVisibility()', '任务列表已打开');
      assert.equal(await read('!!document.querySelector(' + js(red) + ')'), false);
      await shot('r2-24-read');
      await click('[data-nav=close]');
    }, { needsChat:true });
    pending.worker?.();

    await item('18-own', async () => {
      await until(idle, '模型和 worker 报告结束');
      if (await expanded()) awayFromChat();
      // Let the real desktop heartbeat accrue five minutes without changing persisted state.
      await http('/own-time', { level:'normal' });
      await click('.focus-start');
      await until(async () => (await http('/pomodoro')).group?.workedMs >= 2000, '专注已计时');
      assert.equal((await snap()).activity.running, false, '专注刚开始时不触发自主活动');
      await until(async () => { const a=(await snap()).activity; return a.running && a.step; }, '自主活动进入写文件步骤', 345_000);
      const worked = (await http('/pomodoro')).group.workedMs;
      console.log('自主活动开始时本组累计专注', worked, 'ms');
      assert.ok(worked >= 300_000);
      await until(scene + '.action === "typing"', '自主活动期间在敲键盘');
      assert.equal(await read(scene + '.monitor'), 'replay');
      const line = await until(hoverHead, '自主活动头顶悬停');
      assert.match(line, /^在(记点东西|做一个小东西)$/);
      await wait(230);
      await shot('r2-18-own-hover');
      pending.own?.();
      await until(async () => !(await snap()).activity.running, '自主活动结束');
      if (await read('document.querySelector(".focus-panel").hidden')) await click('.focus-dial');
      await click('[data-focus=end]'); key('Escape');
      await until(idle, '专注结束话已返回');
      await until(async () => {
        const idleLine = await hoverHead();
        return idleLine && idleLine !== line;
      }, '空闲时切换到生活状态');
      await shot('r2-18-idle');
    }, { needsChat:true });
    pending.own?.();

    await item('22', async () => {
      if (await expanded()) awayFromChat();
      const monitor = await until('window.r2Obs.saver && ' + scene + '.monitor==="saver" && window.r2Obs.saver', '显示器进入屏保状态');
      assert.match(monitor.shader, /plum[\s\S]*ember/);
      assert.doesNotMatch(monitor.shader, /clock|text|sampler2D|loud|beat/i);
      await shot('r2-22-saver-a');
      await wait(3200);
      const later = await read('window.r2Obs.saver');
      assert.ok(later.time > monitor.time, '屏保时间 uniform 应持续移动');
      await shot('r2-22-saver-b');
    });

    await item('23', async () => {
      // Read the actual loud value at the real caller through a non-pausing conditional probe.
      // The click still comes from sendInputEvent; the app's AudioContext and sprites run normally.
      page.debugger.attach();
      try {
        await page.debugger.sendCommand('Debugger.enable');
        const lineNumber = readFileSync(join(root, 'web','app','main.js'), 'utf8').split('\n').findIndex(l => l.includes('stage.speaker(loud, beat)'));
        assert.ok(lineNumber >= 0);
        const source = readFileSync(join(root, 'web','app','main.js'), 'utf8').split('\n')[lineNumber];
        await page.debugger.sendCommand('Debugger.setBreakpointByUrl', { urlRegex:'/app/main\\.js$', lineNumber,
          columnNumber:source.indexOf('stage.speaker'), condition:'(globalThis.r2Obs.loud = loud, false)' });
        const playing = 'document.querySelector("[data-m=pp]")?.getAttribute("aria-label") === "暂停"';
        await pos('[data-m=pp]');
        if (!await read(playing)) await click('[data-m=pp]');
        await until('window.r2Obs.loud > 0', 'music.level() 支持实际播放');
        const count = await read('window.r2Obs.notes');
        await until('window.r2Obs.notes > ' + count, '播放时有新音符被绘制', 20_000);
        await shot('r2-23-playing-notes');
        console.log('23 loud while playing:', await read('window.r2Obs.loud'));
        await click('[data-m=pp]');
        await until('window.r2Obs.loud===0', '暂停后响度归零');
        await wait(3500);
        const paused = await read('window.r2Obs.notes');
        await wait(2300);
        assert.equal(await read('window.r2Obs.notes'), paused, '暂停后不出新音符');
      } finally { page.debugger.detach(); }
    });

    await item('attach-10', async () => {
      // The chat box takes at most ten attachments; extra picks are left out with a plain notice.
      const folder = join(data, 'attach-check');
      mkdirSync(folder, { recursive: true });
      const files = Array.from({ length: 12 }, (_, i) => { const file = join(folder, `a${i + 1}.txt`); writeFileSync(file, 'x'); return file; });
      const original = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
      try {
        await chat();
        await click('#attach-btn');
        // Check the rendered anchor and hit target, independent of CSS positioning tokens.
        const file = await until(`(() => {
          const menu = document.querySelector('#attach-menu:popover-open');
          if (!menu || menu.getBoundingClientRect().bottom > document.querySelector('#comp').getBoundingClientRect().top) return;
          const button = menu.querySelector('[data-pick="file"]');
          const r = button.getBoundingClientRect();
          const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2);
          if (button.contains(document.elementFromPoint(x, y))) return { x, y };
        })()`, '文件菜单定位且可点击');
        clickAt(file);
        await until(has('#stream .sys', '一次最多 10 个附件，多出的 2 个没有加上'), '超出 10 个的提示');
        const names = await read("[...document.querySelectorAll('#ctx .attachment-copy b')].map(b=>b.textContent)");
        assert.deepEqual(names, Array.from({length:10}, (_,i)=>'a'+(i+1)+'.txt'));
        await shot('attach-10-full');
        await read("document.querySelector('#ctx [data-remove-attachment]').click()");
        assert.equal(await read("document.querySelector('#ctx .attachment-copy b').textContent"),'a2.txt');
        for (let i=0; i<9; i++) await read("document.querySelector('#ctx [data-remove-attachment]').click()");
        await until('!document.querySelector("#ctx .attachment-slot")', '附件已清空');
      } finally { dialog.showOpenDialog = original; }
    });

    await item('stickers', async () => {
      await chat();
      await send('R2-PICKER');
      const probe = async () => (await main()).find(r => r.input === 'R2-PICKER');
      await until(async () => (await probe())?.status === 'queued', '选表情前的消息入队');
      await click('#sticker-btn');
      await until(`(() => {
        const picker = document.querySelector('#sticker-pick:popover-open');
        if (!picker) return false;
        const rect = picker.getBoundingClientRect();
        return rect.width > 0 && rect.bottom <= document.querySelector('#comp').getBoundingClientRect().top;
      })()`, '表情面板定位');
      await wait(2300);
      assert.equal((await probe()).status, 'queued', '选表情时不应在两秒启动');
      let flipped;
      for (const number of [1, 2]) {
        if (number === 2) {
          flipped = Date.now();
          await click('.sticker-pages > button:last-child');
        }
        await until(`document.querySelector('.sticker-dots button:nth-child(${number})')?.getAttribute('aria-pressed') === 'true'`, '表情翻页');
        const ids = await read(`(async () => {
          const images = [...document.querySelectorAll('[data-sticker]:not([hidden]) img')];
          await Promise.all(images.map(img => img.decode()));
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return images.map(img => img.alt && img.alt === img.parentElement.title && img.checkVisibility() && img.parentElement.dataset.sticker);
        })()`);
        assert.deepEqual(ids, Array.from({length:10}, (_, i) => String((number - 1) * 10 + i + 1).padStart(2, '0')));
        await shot('sticker-picker-' + number);
      }
      await wait(1800);
      await click('.sticker-dots button:last-child');
      await until(async () => (await probe()).status === 'returned', '翻页五秒后正常回复');
      const delay = Date.parse((await probe()).startedAt) - flipped;
      console.log('翻页到启动', delay, 'ms');
      assert.ok(delay >= 5000 && delay < 6500, '点当前页不能续时，到期不能再加两秒');
      await click('.sticker-dots button:first-child');
      await click('[data-sticker="02"] img');
      await until(`document.querySelector('#stream .me img[src$="/02.jpg"]')?.naturalWidth`, '发送的表情');
      await until(`document.querySelector('#stream .her img[src$="/17.jpg"]')?.naturalWidth`, '收到的表情');
      assert.ok((await main()).some(r => r.input === '[表情:02]' && r.result === '[表情:17]'));
      await wait(400);
    }, { needsChat:true });

    await item('diary-phone',async()=>{
      await until(scene + '.action==="phone-reading" && '+scene+'.camera.target==="phone" && '+scene+'.camera.arrived','手机近景到位');
      await click('[data-open=diary]');
      await until(`(() => {
        const {target,arrived}=mikuCheck.scene().camera, x=mikuCheck.head().x/innerWidth;
        return target==='portrait' && !arrived && x>.44 && x<.59 && Number(getComputedStyle(document.querySelector('#ws')).opacity)<.5;
      })()`, '面板遮住她之前看得到手机近景到面板的移动');
      await until(scene + '.camera.target==="portrait" && '+scene+'.camera.arrived','手机动作期间打开日记');
      assert.equal(await read(scene + '.action'), 'phone-reading');
      const pos = await read('({ x:mikuCheck.head().x/innerWidth, y:mikuCheck.head().y/innerHeight })');
      console.log('日记手机机位',pos);
      assert.ok(pos.x>.27 && pos.x<.49 && pos.y>.18 && pos.y<.65);
      await shot('diary-phone');
      await click('#ws [data-nav=close]');
      await until(scene + '.camera.target==="phone" && '+scene+'.camera.arrived','关闭日记恢复手机镜头');
    },{needsChat:true});
    await item('attachment-result',async () => {
      await chat();
      const file = join(data, '表情说明.txt'), original = dialog.showOpenDialog;
      writeFileSync(file, '这是附件里的文字');
      dialog.showOpenDialog = async () => ({canceled:false,filePaths:[file]});
      try {
        await click('#attach-btn'); await click('[data-pick=file]');
        await until(has('#ctx .attachment-copy','表情说明.txt'),'文档草稿');
      } finally { dialog.showOpenDialog = original; }
      // Exercise the paste event without reading or altering the system clipboard.
      await read(`(async () => {
        const data = new DataTransfer(), image = await (await fetch('./media/stickers/02.jpg')).blob();
        data.items.add(new File([image], 'test.jpg', {type:'image/jpeg'}));
        document.querySelector('#input').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true}));
      })()`);
      await until('document.querySelector("#ctx .photo img")?.naturalWidth','粘贴预览');
      await click('#ctx .photo');
      await until('document.querySelector("#ws .page-img")?.naturalWidth','在成果面板检查草稿');
      await click('#ws .image-zoom');
      await until('!!document.querySelector("#ws .image-scroll.zoomed")','在面板内放大');
      await click('#ws [data-nav=close]');
      await until('!document.body.classList.contains("panel-open")','关闭附件');
      // Closing the result widens the chat and moves the send button.
      await read('Promise.all(document.querySelector("#chat").getAnimations().map(a=>a.finished.catch(()=>{}))).then(()=>true)');
      await send('R2-ATTACHMENTS');
      const row = await until(async () => (await main()).find(r=>r.input==='R2-ATTACHMENTS' && r.status==='returned'),'混合附件回执');
      assert.equal(row.attachments.length,2);
      assert.equal(row.attachments[0],file);
      assert.equal(dirname(row.attachments[1]),join(data,'attachments'));
      assert.ok(existsSync(row.attachments[1]));
      await until('document.querySelector("#stream .with-attachments .photo img")?.naturalWidth','气泡缩略图');
      await click('#stream .with-attachments .photo');
      await until('document.querySelector("#ws .page-img")?.naturalWidth','打开已发送的图片');
      await click('#ws [data-tab="0"]');
      await until(has('#ws .plain-text','这是附件里的文字'),'在原面板切到同一条消息的文档');
      await click('#ws [data-nav=close]');
      await until('!document.body.classList.contains("panel-open")','返回聊天');
      const photos = [1,2,3,4,5].map(n => join(root,'web/media/stickers/0'+n+'.jpg'));
      const copy = join(data,'gallery-refresh.jpg');
      writeFileSync(copy,readFileSync(photos[4]));
      photos[4] = copy;
      dialog.showOpenDialog = async () => ({canceled:false,filePaths:photos});
      try {
        await click('#attach-btn'); await click('[data-pick=file]');
        await until('document.querySelectorAll("#ctx .photo img").length===5','五张图片草稿');
      } finally { dialog.showOpenDialog = original; }
      await send('R2-GALLERY');
      const more = '#stream .me .attachment-extra:not(:last-child)';
      await until(has(more,'+1'),'独立的剩余图片按钮');
      await read('document.querySelector('+js(more)+').scrollIntoView({block:"center"})');
      await click(more);
      const selected = n => until(`document.querySelector('.gallery-count')?.textContent === "${n} / 5" &&
        document.querySelector('.gallery-strip [aria-current=true]')?.dataset.photo === "${n-1}" &&
        document.querySelector('#ws .page-img')?.naturalWidth`, '显示第 '+n+' 张图片');
      await selected(5);
      const thumb = "document.querySelector('.gallery-strip [aria-current=true] img')";
      await until(thumb+"?.naturalWidth",'第五张缩略图');
      const originalThumb = await read(thumb+'.src');
      writeFileSync(copy,readFileSync(photos[0]));
      await until(thumb+"?.naturalWidth && "+thumb+".src !== "+js(originalThumb),'文件变化同步当前缩略图');
      writeFileSync(copy,readFileSync(join(root,'web/media/stickers/05.jpg')));
      await click('#ws [data-retry-file]');
      await selected(5);
      await until(thumb+"?.src === "+js(originalThumb),'手动刷新还原当前缩略图');
      await read('Promise.all(document.querySelector("#ws").getAnimations().map(a=>a.finished.catch(()=>{})))');
      assert.ok(await read(`(() => {
        const box = selector => document.querySelector('#ws ' + selector).getBoundingClientRect();
        const prev = box('.gallery-nav [data-photo-step="-1"]'), next = box('.gallery-nav [data-photo-step="1"]');
        const strip = box('.gallery-strip'), image = box('.image-result'), action = box('.file-tools [data-retry-file]');
        return prev.top >= image.bottom && next.top >= image.bottom && prev.right <= strip.left && next.left >= strip.right &&
          prev.height === action.height && next.height === action.height;
      })()`), '切图按钮与文件操作按钮同高，位于图像下方、缩略图两侧');
      await click('#ws [data-photo-step="-1"]'); await selected(4);
      key('Right'); await selected(5);
      // Both events occur before the decoder can swap the picture. The path
      // stays on the visible image, while rapid steps advance from the request.
      assert.equal(await read(`(() => {
        const step = document.querySelector('#ws [data-photo-step="1"]');
        step.click(); step.click();
        return document.querySelector('.gallery-count').textContent;
      })()`),'5 / 5');
      await selected(2);
      await click('#ws [data-photo="0"]'); await selected(1);
      await click('#ws [data-nav=close]');
    },{needsChat:true});
    assert.deepEqual({ failed, blocked }, { failed: [], blocked: [] });
  } finally {
    for (const release of Object.values(pending)) release();
    topic.unsubscribe(listener);
    relay.closeAllConnections();
    await new Promise(resolve => relay.close(resolve));
  }
}
