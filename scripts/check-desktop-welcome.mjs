import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { powerMonitor } from 'electron';
import { request } from '../dist/client.js';

export async function checkResume(window, capture) {
  const read = code => window.webContents.executeJavaScript(code);
  const frames = () => read('mikuCheck.frames()');
  const covered = () => read('document.getElementById("curtain").open');
  const measure = () => read('performance.getEntriesByName("resume-room").at(-1)?.duration');
  await wait(800);
  // Counting renderer.render alone misses a frozen Chromium surface.
  await read(`window.hiddenFrames = 0;
    window.frameProbe = requestAnimationFrame(function count() {
      if (document.body.classList.contains('away')) window.hiddenFrames++;
      window.frameProbe = requestAnimationFrame(count);
    })`);
  const before = await frames();
  const poseBefore = await read('mikuCheck.scene()');
  await read(`(() => {
    document.querySelector('#attach-menu').showPopover();
    const curtain = document.querySelector('#curtain');
    window.shortCover = new MutationObserver(() => { window.shortCovered = true; });
    shortCover.observe(curtain, {attributes:true, attributeFilter:['open']});
  })()`);
  window.minimize();
  await wait(3000);
  const short = await frames();
  const poseAfter = await read('mikuCheck.scene()');
  const callbacks = await read('cancelAnimationFrame(window.frameProbe); window.hiddenFrames');
  assert.ok(short <= before + 3, '短时最小化应停止不可见的 3D 绘制');
  assert.ok(poseBefore.action !== poseAfter.action || Math.abs(poseAfter.frame-poseBefore.frame)>25, '短时隐藏仍应推进动作时间');
  assert.equal(await covered(), false);
  window.restore();
  await wait(450);
  assert.equal(await covered(),false);
  assert.ok(await frames() > short, '短时恢复应提交新场景');
  assert.equal(await read('shortCover.disconnect(); !!window.shortCovered'), false, '短时恢复不应抢占焦点');
  assert.ok(await read("document.querySelector('#attach-menu').matches(':popover-open')"), '短时恢复保留已打开的菜单');
  await read("document.querySelector('#attach-menu').hidePopover()");
  for (let i=0;i<10;i++) {
    window.minimize(); await wait(200);
    const hidden = await frames();
    window.restore(); await wait(250);
    assert.ok(await frames() > hidden,'快速恢复应提交新场景');
    assert.equal(await covered(),false,'快速恢复不应播放长时彩带');
  }
  const beforeLong = await frames();
  await read("performance.clearMeasures('resume-room')");
  window.minimize();
  await wait(59000);
  const last = await frames();
  assert.ok(last <= beforeLong + 3, '宽限期内仅推进动作，3D 绘制应停止');
  assert.equal(await covered(),false);
  await wait(2200);
  assert.ok(await covered(), '长时间隐藏时应停绘并覆盖房间：'+ JSON.stringify({
    minimized: window.isMinimized(), visible: window.isVisible(), frames: await frames(),
    away: await read("document.body.classList.contains('away')"),
  }));
  const parked = await frames();
  await wait(2000);
  assert.equal(await frames(),parked);
  const now = Date.now();
  window.restore();
  const first = await window.webContents.capturePage();
  assert.ok(!first.isEmpty(), '应能读到恢复画面');
  const pixels = first.toBitmap();
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels.readUInt32LE(i) !== 0xff0d172b) assert.fail('恢复首帧应全屏为 #0D172B');
  }
  console.log('短时最小化动画帧回调', callbacks, '恢复首帧为纯深夜蓝', first.getSize());
  while (await measure() == null && Date.now()-now < 5000) await wait(10);
  const ms = await measure();
  assert.ok(Number.isFinite(ms));
  console.log('最小化 3 秒绘制',short-before,'帧，停绘计数',parked,'恢复至提交',ms,'ms，含首帧检查',Date.now()-now,'ms');
  assert.ok(await covered());
  await capture('resume-cover');
  await wait(700);
  await capture('resume-ribbons');
  await wait(1400);
  assert.equal(await covered(),false);
  assert.ok(await frames() > parked);

  // Fail the first real draw on unlock. Only the retry button can uncover the room.
  powerMonitor.emit('lock-screen');
  await wait(400);
  assert.ok(await covered());
  await read(`(() => {
    const gl = document.querySelector('#stage canvas').getContext('webgl2');
    const clear = gl.clear;
    gl.clear = function () { gl.clear = clear; throw Error('fixture: room draw failed'); };
  })()`);
  powerMonitor.emit('unlock-screen');
  const retry = 'document.querySelector("#curtain .resume-error button")';
  await wait(500);
  assert.ok(await read(retry + '.checkVisibility()'));
  await read('document.querySelector("#curtain").click()');
  assert.ok(await covered(), '点击遮罩不能露出旧画面');
  window.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});
  window.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});
  await wait(200);
  assert.ok(await covered(), '恢复失败时 Esc 不能关闭遮罩');
  assert.equal(await read('getComputedStyle(document.querySelector("#curtain")).backgroundColor'), 'rgb(13, 23, 43)');
  await capture('resume-error');
  const stopped = await frames();
  await read(retry + '.click()');
  await wait(500);
  assert.equal(await covered(),false);
  assert.ok(await frames() > stopped);
  await capture('resume-retried');
  const roomPixels = async () => (await window.webContents.capturePage()).resize({width:160}).toBitmap();
  const resting = await roomPixels();

  const waitFor = async (expression, label) => {
    const deadline = Date.now() + 30000;
    while (!await read(expression)) {
      if (Date.now() > deadline) throw Error(label);
      await wait(80);
    }
  };
  const visibility = (mode, awayMs) => window.webContents.send('room:visibility', { mode, long: true, awayMs });
  const wave = "mikuCheck.scene()?.action === 'seated-greeting'";
  visibility('paused', 60000);
  await waitFor('document.getElementById("curtain").open', '模拟离开前未停绘');
  visibility('visible', 15 * 60000);
  await waitFor(wave, '长时间离开后未通过现有出口进入坐姿问候');
  await waitFor(wave+" && mikuCheck.scene().frame >= 69", '坐姿问候未实际播放到挥手');
  console.log('后台回来挥手', await read('mikuCheck.scene().frame'));
  await capture('return-wave');
  const waving = await roomPixels();
  let changed = 0;
  for (let offset = 0; offset < waving.length; offset += 4) {
    if (Math.abs(waving[offset+1] - resting[offset+1]) > 24) changed++;
  }
  assert.ok(changed > waving.length / 400, '恢复后的画布必须真的画出新姿势，不能只推进动作时钟');
  await waitFor("mikuCheck.scene()?.action === 'seated-idle'", '坐姿问候未接回闲坐');
  const voice = await read("localStorage.getItem('miku-introduced')");
  const loaded = new Promise(resolve => window.webContents.once('did-finish-load', resolve));
  window.reload();
  await loaded;
  await waitFor('!!window.mikuCheck && '+wave, '同日重开未出现坐姿问候');
  assert.equal(await read("localStorage.getItem('miku-introduced')"),voice);
  assert.ok(await covered());
  await wait(900);
  await capture('repeat-ribbons');
  await waitFor("!document.body.classList.contains('opening')", '重开问候未交给桌面');
  assert.equal(await covered(),false);
  console.log('15 分钟隐藏事件及同日重开：坐姿问候、色带与配音记录通过');
  await waitFor('mikuCheck.scene().ready', '同日重开未进入稳定循环');
  const checks = await read(`(async () => {
    const original = Date.prototype.getHours;
    const rows = [];
    let frame, last, peak = 0;
    function sample(now) {
      if (last) peak = Math.max(peak, now - last);
      last = now;
      frame = requestAnimationFrame(sample);
    }
    const periods = ['daylight','dusk','night-cel'];
    const current = periods.indexOf(mikuCheck.scene().lighting);
    const initial = mikuCheck.scene();
    frame = requestAnimationFrame(sample);
    try {
      for (let step = 1; step <= 3; step++) {
        const index = (current + step) % 3;
        const boundary = [6,16,19][index];
        Date.prototype.getHours = function () { return boundary - (this.getTime() > Date.now()+30000 ? 0 : 1); };
        const from = mikuCheck.scene().lighting;
        await mikuCheck.syncLighting();
        const prepared = mikuCheck.scene().lighting;
        Date.prototype.getHours = () => boundary;
        await mikuCheck.syncLighting();
        await new Promise(resolve => requestAnimationFrame(resolve));
        const after = mikuCheck.scene();
        rows.push({from, prepared, expected: periods[index], actual: after.lighting, peak,
          textures: mikuCheck.textures(), continuous: after.action === initial.action && after.camera.target === initial.camera.target});
        peak = 0;
      }
    } finally {
      Date.prototype.getHours = original;
      cancelAnimationFrame(frame);
    }
    return rows;
  })()`);
  console.table(checks);
  for (const row of checks) {
    assert.equal(row.prepared,row.from,'预热不能提前换景');
    assert.equal(row.actual,row.expected);
    assert.ok(row.continuous,'换景不能重置动作或机位');
    assert.equal(row.textures,checks[0].textures,'换景不能累积纹理');
    assert.ok(row.peak>0 && row.peak<1000,'换景不应造成秒级停顿');
  }
  const original = checks.at(-1).actual;
  const boundary = { 'night-cel': 6, daylight: 16, dusk: 19 }[original];
  await read(`{
    const hours = Date.prototype.getHours, fetchRoom = window.fetch;
    window.restoreLightingTest = () => {
      Date.prototype.getHours = hours;
      window.fetch = fetchRoom;
      delete window.restoreLightingTest;
    };
    window.fetch = (url, ...args) => String(url).endsWith('/room.json')
      ? Promise.resolve(new Response('', {status:404})) : fetchRoom(url, ...args);
    void 0;
  }`);
  try {
    for (const before of [true, false]) {
      visibility('paused', 61000);
      await waitFor('document.getElementById("curtain").open', '模拟换景前未停绘');
      const parked = await frames();
      await read(`Date.prototype.getHours = function () {
        return ${boundary} - (${before} && this.getTime() < Date.now()+30000 ? 1 : 0);
      }; void 0`);
      visibility('visible', 62000);
      await waitFor(`!document.getElementById("curtain").open || ${retry}.checkVisibility()`, '光照异常时恢复超时');
      assert.equal(await covered(), false, '下一时段不可用时应保留当前房间');
      assert.equal(await read('mikuCheck.scene().lighting'), original);
      assert.ok(await frames() > parked);
    }
  } finally {
    await read('window.restoreLightingTest()');
  }
}

export async function checkWelcome(window, capture) {
  const read = code => window.webContents.executeJavaScript(code);
  const click = selector => read(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const until = async code => {
    const end = Date.now() + 25000;
    while (!await read(code)) {
      if (Date.now() > end) throw Error('等待超时 ' + code);
      await wait(80);
    }
  };
  const snapshot = () => request(process.env.MIKU_HOME, '/snapshot');
  const formMetrics = () => read(`['[data-secret]', '.connection-actions .b1'].map(selector => {
    const el = document.querySelector('.connection-form ' + selector);
    return [getComputedStyle(el).fontSize, el.offsetHeight];
  })`);
  const arrival = await read('window.firstMessagePose');
  const checkAvatar = async highlighted => {
    assert.deepEqual(await read(`(() => {
      const hit = selector => {
        const el = document.querySelector(selector), box = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.x + box.width/2, box.y + box.height/2));
      };
      return [hit('#chat-open'), hit('#chat-peek'), hit('#stage'), document.querySelector('#chat-open .spot').checkVisibility()];
    })()`), [true, false, false, highlighted]);
  };
  assert.equal(arrival.prematureUI, false, '第一条消息前应只显示房间');
  const roomControls = 'Array.from(document.querySelectorAll("#music,#pomodoro,#rail-top,#rail-low")).filter(el => el.checkVisibility({visibilityProperty:true})).length';
  assert.equal(await read(roomControls), 0);
  assert.ok(await read('document.querySelector("#chat-open").checkVisibility({visibilityProperty:true})'));
  console.log('问候交接附近最长绘制间隔', arrival.handoffGap.toFixed(1), 'ms');
  assert.ok(arrival.pickup && arrival.typing, '主动问候应先取机并用拇指打字');
  assert.equal(arrival.bubble, false, '主动问候不播放收到用户来信的气泡');
  assert.equal(arrival.action, 'phone-reading');
  assert.equal(arrival.ready, true);
  assert.equal(arrival.camera.target, 'main');
  console.log('初见消息显示时', arrival.action, '第', Math.round(arrival.frame), '帧');
  await capture('first-phone');
  await checkAvatar(false);
  if (process.argv.includes('--early-chat')) {
    await click('#chat-open');
    await until('document.querySelectorAll("#stream .say").length === 3');
    await wait(700);
    assert.ok(await read('document.body.matches(".chat-full") && document.querySelector("#tour-hint").hidden'));
    await read('document.querySelector("#stage").dispatchEvent(new PointerEvent("pointerdown"))');
    await until('!!document.querySelector("#tour[open] [data-go]")');
    await click('#tour [data-go]');
    await click('#tour [data-exit]');
    await read('mikuCheck.openCrt()');
    await until('mikuCheck.shot() === "crt"');
    return;
  }
  // Leave chat closed through the entire exchange, including putting the phone away.
  const bubbles = 'document.querySelectorAll("#stream .say").length';
  for (const n of [2, 3]) {
    await until(bubbles + '>=' + n);
    if (n === 2) assert.ok(await read('document.querySelector("#tour-hint").hidden'));
    assert.equal(await read('document.querySelector("#chat-open .badge").textContent'), String(n));
    assert.equal(await read('mikuCheck.scene().action'), 'phone-reading');
  }
  const last = Date.now();
  assert.equal(await read('document.querySelector("#chat-open").getAttribute("aria-expanded")'), 'false');
  assert.equal(await read('document.querySelector("#chat-peek").textContent'), await read('document.querySelectorAll("#stream .say")[2].textContent.trim()'));
  await until('!document.querySelector("#tour-hint").hidden');
  await wait(300);
  await checkAvatar(true);
  assert.equal(await read('document.querySelector("#ws").hidden'), true);
  assert.equal(await read(roomControls), 0);
  await capture('hello');
  await until('mikuCheck.scene().action.startsWith("phone-putdown")');
  const held = Date.now() - last;
  assert.ok(held >= 4500, '放下手机应从最后一个气泡计时');
  console.log('未展开聊天时已收到三条，最后一条后', held, 'ms 开始放下手机');
  await until('mikuCheck.scene().action === "seated-idle"');
  const originalSize = window.getContentSize();
  window.setContentSize(960,540);
  await wait(350);
  await checkAvatar(true);
  await capture('hello-small');
  assert.equal(await read('document.querySelector("#chat-open").focus(); document.activeElement.id'), 'chat-open');
  for (const type of ['keyDown','char','keyUp']) window.webContents.sendInputEvent({type,keyCode:'Enter'});
  await until('document.body.matches(".chat-full")');
  window.setContentSize(...originalSize);
  assert.equal(await read(roomControls), 0);
  assert.ok(await read('document.querySelector("#tour-hint").hidden'));
  assert.equal(await read(bubbles), 3);
  assert.ok(await read('document.querySelector("#chat-open .badge").hidden'));
  await wait(300); await capture('chat');
  // An old login may only cancel itself. An old connection test must not disable a reopened wizard.
  const lifecycle = await read(`(async () => {
    const {connectModel,connectionForm} = await import('./ui/connections.js');
    const old = document.createElement('div');
    await connectionForm(old, { api:async()=>({native:[],relays:[]}), signal:new AbortController().signal });
    if (!old.textContent.includes('重启后台') || old.querySelector('form')) throw Error('旧后台必须提示升级并阻止误保存');
    const dialog = document.getElementById('connection'), actions = [];
    const models = { ready:()=>false, refresh:async()=>{}, choose:async()=>actions.push('chosen'), find:()=>undefined,
      get:()=>({companion:{},worker:{model:{provider:'fixture',id:'worker'}},groups:[{provider:'fixture',models:[{available:true,id:'model'}]}]}) };
    let resolve, saved;
    const api = async (path,body) => {
      if (path === '/desktop-providers') return {supportsModelDirectory:true,native:[{id:'fixture',name:'fixture',methods:['oauth'],
        configured:true,selected:['model','worker'],models:[{id:'model'},{id:'worker'}]}]};
      if (path === '/connections/test-and-save') saved = body;
      if (path === '/auth/cancel') return actions.push(body.flowId);
      return new Promise(done=>{resolve=done});
    };
    const open = async()=>{connectModel(dialog,{api,models}); await new Promise(requestAnimationFrame);};
    const close = async()=>{const closed = new Promise(done=>dialog.addEventListener('close',done,{once:true}));
      dialog.querySelector('[data-close]').click(); await closed;};
    await open(); dialog.querySelector('[data-native]').click(); dialog.querySelector('[data-oauth]').click();
    await close(); resolve({flowId:'own-flow'}); await open();
    dialog.querySelector('[type=submit]').click(); await close(); await open();
    const blocked = !!dialog.querySelector('[data-native]').closest('[inert]');
    resolve({ok:true}); await new Promise(requestAnimationFrame);
    dialog.querySelector('[data-native]').click();
    const warning = dialog.querySelector('[data-model-impact]').textContent;
    dialog.querySelector('[type=submit]').click();
    await close();
    resolve({ok:true});
    return {actions,blocked,warning,append:saved?.appendModels,testModel:saved?.testModel};
  })()`);
  assert.deepEqual(lifecycle,{actions:['own-flow'],blocked:false,warning:'',append:true,testModel:'model'});
  // Switching between account-only and API key credentials must also change what the editor offers.
  const access = await read(`(async () => {
    const {connectionForm} = await import('./ui/connections.js');
    const dialog = document.getElementById('connection'), pg = dialog.querySelector('.pg');
    const ctrl = new AbortController(), pick = selector => pg.querySelector(selector);
    const provider = {id:'openrouter',name:'OpenRouter',methods:['api_key','oauth'],canAddModel:true,
      canDiscover:true,models:[{id:'model'}],overrides:[]};
    const models = {refresh:async()=>{},get:()=>({companion:{},worker:{},groups:[]})};
    const api = async path => {
      if (path === '/desktop-providers') return {supportsModelDirectory:true,native:[{...provider}]};
      if (path === '/auth/login') return {flowId:'test'};
      if (path === '/auth') {
        provider.sharedAuth='oauth';
        return {flowId:'test',status:'done',messages:[]};
      }
      throw Error(path);
    };
    dialog.showModal();
    try {
      await connectionForm(pg,{dialog,models,api,signal:ctrl.signal});
      pick('[data-native]').click();
      const input = pick('[data-model]'), key = pick('[data-secret]');
      input.value='custom-model'; input.dispatchEvent(new Event('input'));
      const state = () => [pick('[data-add-model]').hidden,pick('[data-directory-fetch]').hidden];
      const before=state();
      pick('[data-auth-method=oauth]').click();
      await pick('[data-oauth]').onclick();
      const account=state();
      pick('[data-auth-method=api_key]').click();
      key.value='fixture'; key.dispatchEvent(new Event('input',{bubbles:true}));
      const keyed=state();
      pick('[data-auth-method=oauth]').click();
      return [before,account,keyed,state()];
    } finally { ctrl.abort(); dialog.close(); pg.replaceChildren(); }
  })()`);
  assert.deepEqual(access,[[false,false],[true,true],[false,false],[true,true]]);
  await click('#connect');
  const chooser = 'document.querySelector("#connection[open] .provider-chooser")';
  await until('!!' + chooser);
  assert.deepEqual(await read(`[...${chooser}.querySelectorAll('[data-native]')].filter(button => button.checkVisibility()).map(button => button.dataset.native)`),
    ['openai-codex','deepseek','moonshotai-cn','qwen-token-plan-individual-cn','zai-coding-cn','minimax-cn','anthropic','google']);
  assert.equal(await read(chooser + '.querySelectorAll("[data-relay]").length'), 2);
  assert.ok(await read('document.querySelector("#connection [data-back]").hidden'));
  const searchFor = value => read(`(() => {
    const field = document.querySelector('#connection [data-provider-search]');
    field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event('input'));
    return [...document.querySelectorAll('#connection [data-native]')].filter(b=>b.checkVisibility()).map(b=>b.dataset.native);
  })()`);
  assert.deepEqual(await searchFor('openrouter'), ['openrouter']);
  assert.deepEqual(await searchFor('Z.AI'), ['zai-coding-cn','zai']);
  assert.deepEqual(await searchFor('Moonshot'), ['moonshotai-cn','moonshotai']);
  assert.equal((await searchFor('')).length, 8);
  await wait(300); await capture('connection');
  await click('#connection [data-native=openai-codex]');
  assert.ok(await read('!!document.querySelector("#connection [data-oauth]") && !document.querySelector("#connection [data-secret]")'));
  await capture('codex-login');
  await click('#connection [data-back]');
  await click('#connection [data-native=deepseek]');
  await click('#connection .model-directory-row');
  assert.ok(await read('document.querySelector("#connection .model-picker").hidden && document.querySelector("#connection [data-picked]").textContent.includes("deepseek")'));
  await wait(200);
  await capture('deepseek-selected');
  await click('#connection [data-back]');
  await click('#connection summary');
  assert.ok(await read(chooser + '.querySelector("details[open] [data-native=openai]").checkVisibility()'));
  await click('#connection [data-native=openai]');
  assert.ok(await read('document.querySelector("#connection .model-directory-row")'));
  assert.equal(await read('document.querySelectorAll("#connection [role=option][aria-selected=true]").length'), 0);
  assert.equal(await read('document.querySelector("#connection-title").textContent'), 'OpenAI');
  const size = window.getContentSize();
  const initialForm = await formMetrics();
  assert.deepEqual(initialForm[0], initialForm[1], '首次连接的输入框和主操作应对齐');
  assert.ok(await read('document.querySelector("#connection [data-auth-method=api_key]").getAttribute("aria-pressed")==="true"'));
  await wait(300); await capture('preset');
  await click('#connection [data-auth-method=oauth]');
  await wait(300); await capture('preset-account');
  assert.ok(await read('!document.querySelector("#connection [data-secret]").checkVisibility() && document.querySelector("#connection [data-oauth]").checkVisibility()'));
  await click('#connection [data-back]');
  await click('#connection [data-relay=anthropic-messages]');
  assert.ok(await read('!!document.querySelector("#connection [data-endpoint]")'));
  await click('#connection [data-close]');
  await until('!document.querySelector("#connection .pg").childElementCount');
  await click('#connect');
  await until('!!' + chooser);
  assert.equal(await read('document.querySelector("#connection-title").textContent'), '选择模型服务商');
  assert.ok(await read('document.querySelector("#connection [data-back]").hidden'));
  window.setContentSize(960,540);
  await wait(300); await capture('connection-small');
  assert.ok(await read('parseFloat(getComputedStyle(' + chooser + '.querySelector("[data-native]")).borderRadius) > 0'), '服务商选项应保留圆角');
  assert.ok(await read(chooser + '.parentElement.scrollWidth <= ' + chooser + '.parentElement.clientWidth + 1'));
  assert.ok(await read(chooser + '.parentElement.scrollHeight <= ' + chooser + '.parentElement.clientHeight + 1'));
  await click('#connection [data-relay=openai-completions]');
  await wait(400); await capture('endpoint');
  let sent = 0, probes = 0, cancelled = false, otherHits = 0;
  const other = createServer((req,res) => { otherHits++; req.resume(); res.end('{"data":[]}'); });
  await new Promise(resolve => other.listen(0,'127.0.0.1',resolve));
  const relay = createServer(async (req,res) => {
    req.resume();
    if (req.method === 'GET') {
      probes++;
      if (req.headers.authorization === 'Bearer slow-fixture') {
        res.once('close', () => { cancelled = !res.writableEnded; });
        return;
      }
      return res.end('{"data":[]}');
    }
    if (++sent === 1) {
      res.writeHead(401, { 'Content-Type':'application/json' });
      return res.end('{"error":{"message":"Invalid key"}}');
    }
    res.writeHead(200, { 'Content-Type':'text/event-stream' });
    res.end('data: {"id":"1","model":"hello","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve => relay.listen(0,'127.0.0.1',resolve));
  try {
    const endpoint = 'http://127.0.0.1:' + relay.address().port + '/v1';
    const typeField = (field,value,event='input') => read(`(() => {
      const el=document.querySelector('[data-'+${JSON.stringify(field)}+']');
      el.value=${JSON.stringify(value)}; el.dispatchEvent(new Event(${JSON.stringify(event)},{bubbles:true}));
    })()`);
    await typeField('secret','slow-fixture');
    await typeField('endpoint',endpoint);
    await wait(650);
    assert.equal(probes,0,'编辑地址时不能发出请求');
    await typeField('endpoint',endpoint,'change');
    for (let n=0;n<40&&!probes;n++) await wait(100);
    assert.equal(probes,1);
    const changed = 'http://127.0.0.1:' + other.address().port + '/v1';
    await typeField('endpoint',changed);
    await typeField('endpoint',changed,'change');
    await wait(750);
    assert.equal(otherHits,0,'换主机不能携带旧凭据');
    assert.equal(await read("document.querySelector('[data-secret]').value"),'');
    assert.ok(cancelled,'地址编辑应终止旧请求');
    await read(`document.querySelector('[data-endpoint]').value=${JSON.stringify(endpoint)};
      document.querySelector('[data-secret]').value='fixture';
      document.querySelector('[data-secret]').dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('[data-model]').value='hello';
      document.querySelector('[data-model]').dispatchEvent(new Event('input',{bubbles:true}))`);
    await until('document.querySelector("[data-directory-status]").textContent.includes("目录为空")');
    assert.equal(sent,0,'自动发现不能发起推理');
    await read(`document.querySelector('[data-model]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))`);
    await click('#connection [type=submit]');
    await until('document.querySelector("#connection [data-note]")?.textContent.includes("连接未完成")');
    assert.equal(await read('document.querySelector("#connection [role=option][aria-selected=true] .model-directory-id").textContent'), 'hello');
    assert.equal((await request(process.env.MIKU_HOME, '/connections')).length, 0);
    await click('#connection [type=submit]');
    await until('!document.querySelector("#connection").open && !document.querySelector("#input").disabled');
    assert.equal((await request(process.env.MIKU_HOME, '/connections')).length, 1);
    assert.equal(sent, 2, 'each press makes one test request');
    await wait(1000);
    assert.equal(await read(roomControls), 0);
    assert.ok(await read('!document.querySelector("#tour").open && document.body.classList.contains("chat-full")'));
    // The check window may be inactive. Exercise :focus without taking OS focus.
    const inspector = window.webContents.debugger;
    inspector.attach();
    try {
      await inspector.sendCommand('Emulation.setFocusEmulationEnabled', { enabled:true });
      await read('document.querySelector("#input").focus()');
      await wait(200);
      await capture('chat-ready');
      assert.ok(await read(`(() => {
        const box = id => document.getElementById(id).getBoundingClientRect();
        const row = box('comp'), add = box('attach-btn'), sticker = box('sticker-btn'), send = box('send-btn');
        return Math.abs((add.left - row.left) - (row.right - send.right)) < 1 &&
          add.right <= sticker.left && sticker.right <= box('input').left;
      })()`), '输入栏两端留白一致，附件和表情按钮不挤占输入区');
      assert.ok(await read('document.querySelector("#input").scrollHeight <= document.querySelector("#input").clientHeight + 1'), '连接完成后应显示完整的一行输入提示');
      assert.ok(await read(`matchMedia('(forced-colors: active)').matches ||
        (getComputedStyle(document.querySelector('#input')).outlineStyle === 'none' &&
         getComputedStyle(document.querySelector('#comp')).boxShadow !== 'none')`), '聊天焦点应标在整条输入栏上');
    } finally { inspector.detach(); }
    await read('document.querySelector("#stage").dispatchEvent(new PointerEvent("pointerdown"))');
    await until(roomControls + ' === 4');
    await read('mikuCheck.openCrt()');
    assert.ok(await read('mikuCheck.scene().camera.arrived && mikuCheck.shot() === "main"'));
    await wait(400);
    assert.equal(await read('document.querySelector("#tour").open'), false);
    await capture('room');
    await until('!!document.querySelector("#tour[open] [data-go]")');
    await wait(350); await capture('invite');
    await click('#tour [data-go]');
    await read('mikuCheck.openCrt()');
    assert.equal(await read('mikuCheck.scene().camera.target'), 'main');
    const current = 'Array.from(document.querySelectorAll("#tour .tour-dots button")).findIndex(b => b.hasAttribute("aria-current")) + 1';
    assert.ok(await read(`document.querySelector('#tour').hasAttribute('data-hand') &&
      getComputedStyle(document.querySelector('#tour .tour-line p')).fontFamily === getComputedStyle(document.body).fontFamily`),
      '本地手写标题已就绪，说明文字沿用界面字体');
    assert.equal(await read('document.querySelectorAll("#tour .tour-dots button").length'), 8);
    assert.equal(await read('document.querySelector("#tour nav").innerText.trim()'), '');
    await click('#tour .tour-dots button:nth-child(4)');
    assert.equal(await read(current), 4);
    await click('#tour [data-prev]');
    assert.equal(await read(current), 3);
    window.webContents.sendInputEvent({type:'keyDown',keyCode:'Left'});
    await until(current + ' === 2');
    window.webContents.sendInputEvent({type:'keyDown',keyCode:'Right'});
    await until(current + ' === 3');
    await click('#tour .tour-dots button:first-child');
    let anchor;
    for (let i = 1; i <= 8; i++) {
      await wait(520);
      assert.equal(await read(current), i);
      const {x,y,detail} = await read(`(() => {
        const {x,y} = document.querySelector('#tour [data-next]').getBoundingClientRect();
        return {x,y,detail:document.querySelector('#tour .tour-line p').innerText};
      })()`);
      assert.ok(detail.trim(), '导览每步都应说明怎么用');
      anchor ??= {x,y};
      assert.ok(Math.hypot(x-anchor.x, y-anchor.y) < 1, '翻页时箭头位置不应改变');
      await capture('guide-'+i);
      await click('#tour [data-next]');
    }
    await click('#tour [data-go]');
    await read('mikuCheck.openCrt()');
    await until('mikuCheck.shot() === "crt"');
    await read('mikuCheck.leaveCrt()');
    await until('mikuCheck.shot() === "main" && mikuCheck.scene().camera.arrived');
    // The two entry points use the same control sizes at the same viewport.
    window.setContentSize(...size);
    await click('[data-open=settings]');
    await click('[data-page=model]');
    await until('!!document.querySelector("#ws [data-add-provider]")');
    await click('#ws [data-add-provider]');
    await click('#ws .more-providers summary');
    await click('#ws [data-native=openai]');
    await until('!!document.querySelector("#ws [data-secret]")');
    assert.deepEqual(await formMetrics(), initialForm, '设置与首次连接的字号和控件高度应一致');
    const {runs} = await snapshot();
    assert.deepEqual(runs.map(r=>r.trigger),['introduction']);
    assert.equal(sent,2);
    console.log('初见、对话、连接失败和重试、房间引导通过');
  } finally { other.closeAllConnections(); other.close(); relay.closeAllConnections(); relay.close(); }
}
