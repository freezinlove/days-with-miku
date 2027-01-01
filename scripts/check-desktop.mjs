import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { app, dialog, nativeImage, Tray } from 'electron';
import { request } from '../dist/client.js';
import { checkDiary } from './check-desktop-diary.mjs';
import { checkPomodoroFlow } from './check-desktop-pomodoro.mjs';
import { checkArcade } from './check-desktop-arcade.mjs';
import { checkCompanionFlow } from './check-desktop-companion.mjs';
import { checkDesktopWrite } from './check-desktop-write.mjs';
import { checkWelcome, checkResume } from './check-desktop-welcome.mjs';
import { checkResourcesFlow, prepareResourcesFixture } from './check-desktop-resources.mjs';
import { checkProviderFlow, prepareProviderFixture } from './check-desktop-providers.mjs';
import { checkSettings, prepareSettingsMusic } from './check-desktop-settings.mjs';

// Drive the menu installed on the real tray without relying on Explorer icon placement.
let trayMenu, tray;
if (process.argv.includes('--exit') || process.argv.includes('--pet')) {
  const install = Tray.prototype.setContextMenu;
  Tray.prototype.setContextMenu = function(menu) {
    tray = this;
    trayMenu = menu;
    return install.call(this, menu);
  };
}
const profile = mkdtempSync(join(tmpdir(), 'miku-desktop-check-'));
const storage = process.argv.includes('--storage') && await import('./check-desktop-storage.mjs');
const desktopProfile = storage ? join(profile,'desktop') : profile;
if (storage) mkdirSync(desktopProfile);
const perf = process.argv.includes('--perf');
const launched = performance.now();
app.setPath('userData', desktopProfile);
if (!perf) app.commandLine.appendSwitch('enable-unsafe-swiftshader');
// Never opt automated checks into real global input.
writeFileSync(join(desktopProfile, 'desktop.json'), JSON.stringify({ petInput:false, petEnabled:process.argv.includes('--pet'), trayHint:perf }));
// Other windows on the desktop must not hide the check window from the page's visibility.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
process.env.MIKU_HOME = join(profile, 'state');
if (storage) storage.prepareStorage(profile);

// A passing check leaves nothing behind; a failing one keeps its profile for inspection.
// Electron holds the profile until it exits, so a detached helper removes it afterwards.
function removeAfterExit(dir) {
  const script = `const {rmSync}=require('node:fs');const t=setInterval(()=>{try{process.kill(${process.pid},0)}catch{clearInterval(t);rmSync(${JSON.stringify(dir)},{recursive:true,force:true,maxRetries:20,retryDelay:500})}},300)`;
  spawn(process.execPath, ['-e', script], { detached: true, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).unref();
}

const deadline = Date.now() + 90000;
let stage = 'startup';
const timeout = setTimeout(() => { console.error('Desktop check timed out during ' + stage); app.exit(1); }, perf || process.argv.includes('--companion') ? 900000 : 300000);
const methods = process.argv.includes('--methods') && await import('./check-desktop-methods.mjs');
if (methods) await methods.prepareMethods(process.env.MIKU_HOME);
const netease = process.argv.includes('--netease') && await import('./check-desktop-netease.mjs');
if (netease) netease.installFixture();
const settings = process.argv.includes('--settings');
const providerFixture = settings || process.argv.includes('--providers') ? await prepareProviderFixture(process.env.MIKU_HOME) : undefined;
const settingsMusic = settings ? await prepareSettingsMusic(profile) : undefined;
const petCheck = process.argv.includes('--pet') && await import('./check-desktop-pet.mjs');
const advancePetClock = petCheck && await petCheck.preparePet();
app.once('browser-window-created', async (_event, window) => {
  let code = 1;
  try {
    const capturePolicy = perf && process.argv.find(arg=>arg.startsWith('--capture='))?.split('=')[1];
    if (capturePolicy) {
      const page = window.webContents, capture = page.capturePage.bind(page), send = page.send.bind(page);
      let mode, last = -Infinity;
      page.send = (channel,...args) => {
        if (channel === 'room:visibility') { mode = args[0].mode; last = -Infinity; }
        return send(channel,...args);
      };
      page.capturePage = (rect, options) => {
        if (mode === 'background' && rect?.width === 1 && rect?.height === 1 && options?.stayHidden) {
          const now = performance.now();
          const interval = capturePolicy === '10hz' ? 100 : capturePolicy === '2hz' ? 500 : Infinity;
          if (capturePolicy === 'none' || now-last < interval) return Promise.resolve(nativeImage.createEmpty());
          last = now;
        }
        return capture(rect,options);
      };
    }
    await new Promise(resolve => window.webContents.once('did-finish-load', resolve));
    const page = window.webContents;
    const welcome = process.argv.includes('--welcome');
    if (welcome) {
      assert.ok(await page.executeJavaScript(`(() => {
        const stars = document.querySelector('#loading .loading-stars');
        const box = stars.getBoundingClientRect();
        const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
        return stars.checkVisibility() && Math.abs(box.x + box.width / 2 - innerWidth / 2) < 1 &&
          Math.abs(box.y + box.height / 2 - innerHeight / 2) < 1 &&
          stars.getAnimations({subtree:true}).length === (reduced ? 0 : 3);
      })()`), '启动时星光应居中，并遵守减少动态效果设置');
    }
    if (perf) await page.executeJavaScript(`(()=>{
      const data={raf:[],observedDraws:[],marks:{}};let last,frame;
      function tick(now){data.raf.push(now);const count=window.mikuCheck?.frames();
        if(count!==undefined && count!==last){data.observedDraws.push(now);last=count}
        frame=requestAnimationFrame(tick)}
      frame=requestAnimationFrame(tick);
      window.markSceneStartup=name=>{data.marks[name]=performance.now()};
      window.stopSceneStartup=()=>{cancelAnimationFrame(frame);return data};
    })()`);
    while (!await page.executeJavaScript("document.querySelector('#loading').hidden && !!document.querySelector('[data-open=tasks]')")) {
      if (Date.now() > deadline) throw Error('Room or task controls did not load');
      await wait(200);
    }
    const roomLoadedMs = performance.now() - launched;
    if(perf) await page.executeJavaScript('window.markSceneStartup("room")');
    const shots = process.env.MIKU_CHECK_SHOTS;
    if (shots) mkdirSync(shots,{recursive:true});
    const capture = async name => {
      if (!shots) return;
      const image = await page.capturePage();
      writeFileSync(join(shots, name + '.png'), settings || /^(activity-|focus-controls-|diary-focus-footer)/.test(name) ? image.toPNG() : image.resize({ width: 1152 }).toPNG());
    };
    if (!perf) assert.equal(await page.executeJavaScript("typeof window.mikuCheck?.stage"), 'undefined');
    stage = '初见与无模型启动';
    if (await page.executeJavaScript("!document.querySelector('#ws').hidden")) throw Error('启动时不应打开设置');
    if (!window.isVisible()) window.showInactive();
    if (process.argv.includes('--updates')) {
      stage = '开场更新通知、下载和重启确认';
      const { checkUpdateNotice } = await import('./check-desktop-updates.mjs');
      await checkUpdateNotice(window, capture);
      code = 0;
      return;
    }
    if (!welcome) await page.executeJavaScript("localStorage.setItem('room-tour','done');document.querySelector('#curtain[open]')?.click()");
    else {
      assert.equal(await page.executeJavaScript("document.querySelector('#loading').getAnimations({subtree:true}).length"), 0);
      await page.executeJavaScript(`(() => {
        let pickup = false, typing = false, bubble = false, prematureUI = false;
        let lastDraw, lastTime, handoffGap = 0;
        function sample() {
          const pose = mikuCheck.scene();
          const frame = mikuCheck.frames();
          if (frame !== lastDraw) {
            const now = performance.now();
            if (!document.querySelector('#stream .say')) {
              prematureUI ||= getComputedStyle(document.querySelector('#ui')).visibility !== 'hidden' ||
                getComputedStyle(document.querySelector('#vig'), '::after').opacity !== '0';
            }
            if (lastTime && ((pose.action === 'startup-greeting' && pose.frame >= 302) ||
              pose.action === 'seated-idle' || (pose.action === 'idle-to-phone' && pose.frame < 30)))
              handoffGap = Math.max(handoffGap, now-lastTime);
            lastDraw = frame;
            lastTime = now;
          }
          pickup ||= pose.action === 'idle-to-phone';
          bubble ||= pose.bubble || !!document.querySelector('#stage .message-bubble');
          if (!document.getElementById('chat-peek').hidden || document.querySelector('#stream .say')) {
            window.firstMessagePose = { ...pose, pickup, typing, bubble, prematureUI, handoffGap };
            return;
          }
          typing ||= pose.action === 'phone-reading' && pose.reply;
          requestAnimationFrame(sample);
        }
        sample();
      })()`);
      await wait(1000);
      await capture('opening');
    }
    while (!await page.executeJavaScript("!document.body.classList.contains('opening') && !document.querySelector('#connect').hidden && document.querySelector('#stream').textContent.includes('你好呀')")) {
      if (Date.now() > deadline) throw Error('初见消息或连接入口未出现');
      await wait(100);
    }
    if (welcome) await page.executeJavaScript('new Promise(resolve => requestAnimationFrame(resolve))');
    if (perf) {
      stage = '本地场景性能';
      await page.executeJavaScript('window.markSceneStartup("interactive")');
      const { checkScenePerformance } = await import('./check-scene-performance.mjs');
      await checkScenePerformance(window, {roomLoadedMs, interactiveMs: performance.now()-launched});
    } else if (methods) {
      stage = '做法去重、正文、配套文件、归档和恢复';
      await methods.checkMethods(window, capture);
    } else if (process.argv.includes('--voice-playback')) {
      stage = '54 条语音与 Three.js 面部叠加';
      const { checkVoicePlayback } = await import('./check-desktop-voice-playback.mjs');
      await checkVoicePlayback(window);
    } else if (process.argv.includes('--voices')) {
      stage = '问候、触碰、番茄钟与语音冷却';
      const { checkVoices } = await import('./check-desktop-voices.mjs');
      await checkVoices(window, capture);
    } else if (petCheck) {
      stage = 'fufu、按键与来信';
      await petCheck.checkPet(window, capture, advancePetClock, () => trayMenu);
    } else if (process.argv.includes('--room')) {
      stage = '轻触、聊天、画质、静音、托盘和备份';
      const { checkRoom } = await import('./check-desktop-room.mjs');
      await checkRoom(window, profile, capture);
    } else if (process.argv.includes('--exit')) {
      stage = '关窗退出和任务中断确认';
      const home = process.env.MIKU_HOME;
      const { pid } = await request(home, '/health');
      const busy = process.argv.includes('--busy');
      let prompts = 0, error, relay;
      app.on('before-quit', event => event.preventDefault());
      dialog.showErrorBox = (_title, text) => { error = text; };
      dialog.showMessageBox = async (_parent, options) => {
        assert.equal(options.cancelId, 0);
        assert.equal(options.buttons[1], '停止全部并退出');
        return { response: prompts++ };
      };
      const until = async predicate => {
        while (!await predicate()) {
          if (error || Date.now() > deadline) throw Error(error || '等待关闭超时');
          await wait(100);
        }
      };
      try {
        assert.ok(tray && trayMenu);
        if (process.argv.includes('--slow-exit')) {
          // Simulate an acknowledged shutdown whose process and lock outlive
          // the desktop deadline. An installer must still refuse to continue.
          const {closeDesktop,stopDesktop}=await import('../desktop/maintenance.js');
          const delayed=join(profile,'slow-exit');
          mkdirSync(delayed);
          const backend=createServer((req,res)=>{
            res.writeHead(200,{'Content-Type':'application/json'});
            res.end(JSON.stringify(req.url==='/health' ? {pid:process.pid,desktopExit:true} : {accepted:true}));
          });
          await new Promise(resolve=>backend.listen(0,'127.0.0.1',resolve));
          try {
            writeFileSync(join(delayed,'server.lock'),String(process.pid));
            writeFileSync(join(delayed,'server.json'),JSON.stringify({pid:process.pid,port:backend.address().port,token:'fixture'}));
            let hidden=false, muted=false;
            const room={hide(){hidden=true},webContents:{setAudioMuted(value){muted=value}}};
            const timer={exitState:()=>({}),close(){}};
            await Promise.all([
              closeDesktop(room,delayed,timer,{close(){}}).then(ok=>assert.ok(ok && hidden && muted)),
              assert.rejects(stopDesktop(delayed,timer,process.pid,false),/未能确认旧后台退出/),
            ]);
            assert.ok(existsSync(join(delayed,'server.lock')));
            console.log('慢退出通过 · 桌面关闭，升级暂停，保留仍在使用的后台锁');
          } finally {backend.closeAllConnections();backend.close();}
        }
        const quit = trayMenu.items.find(item => item.label === '退出');
        if (process.argv.includes('--no-tray')) {
          tray.destroy();
          window.close();
          await until(() => window.isDestroyed());
          assert.equal(existsSync(join(home, 'server.lock')), false);
          code = 0;
          return;
        }
        window.close();
        assert.ok(!window.isDestroyed() && !window.isVisible());
        if (process.argv.includes('--crash')) {
          const gone = new Promise(resolve => page.once('render-process-gone', resolve));
          page.forcefullyCrashRenderer();
          await gone;
          const loaded = new Promise(resolve => page.once('did-finish-load', resolve));
          tray.emit('click');
          await loaded;
          while (!await page.executeJavaScript("!!window.mikuCheck?.scene()?.ready")) {
            if (Date.now() > deadline) throw Error('托盘无法恢复渲染进程');
            await wait(100);
          }
          assert.equal((await request(home, '/health')).pid, pid);
        }
        tray.emit('click');
        assert.ok(window.isVisible());
        const read = js => page.executeJavaScript(js);
        const mute = trayMenu.getMenuItemById('mute-away');
        assert.equal(mute.label, '失去焦点时暂停音乐');
        assert.equal(mute.checked, false);
        await read("document.querySelector('[data-open=settings]').click(); document.querySelector('[data-page=general]').click()");
        const control = "document.querySelector('[data-mute-away]')";
        await until(() => read('!!'+control));
        window.close();
        mute.click(undefined, window);
        await until(() => read(control+'.checked && mikuCheck.audioGain()===0'));
        assert.equal(await read('miku.prefs.get().then(p=>p.muteAway)'), true);
        tray.emit('click');
        await until(() => read('document.hasFocus() && mikuCheck.audioGain()===1'));
        assert.ok(mute.checked, '前台恢复音量但保留失焦暂停设置');
        await read(control+'.click()');
        await until(() => !mute.checked);
        assert.equal(await read('miku.prefs.get().then(p=>p.muteAway)'), false);
        await read("document.querySelector('#ws [data-nav=close]').click()");
        if (busy) {
          let holding = false;
          relay = createServer((req, res) => {
            req.resume();
            if (holding) return;
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            res.end('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
          });
          await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
          const { id } = await request(home, '/connections/test-and-save', { api: 'openai-completions', name: '退出验收', catalog: [],
            baseUrl: 'http://127.0.0.1:' + relay.address().port + '/v1', apiKey: 'fixture', models: ['fixture'], testModel: 'fixture' });
          await request(home, '/desktop-model', { role: 'companion', provider: id, id: 'fixture' });
          holding = true;
          await request(home, '/messages', { text: '等待关闭' });
          window.close();
          assert.equal(prompts, 0);
          assert.equal(window.isVisible(), false);
          app.quit();
          app.quit();
          await until(() => prompts === 1);
          assert.equal(window.isDestroyed(), false);
          assert.equal((await request(home, '/health')).pid, pid);
        }
        await wait(100);
        quit.click(undefined, window);
        await until(() => window.isDestroyed());
        assert.equal(prompts, busy ? 2 : 0);
        assert.equal(existsSync(join(home, 'server.lock')), false);
        assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      } finally { relay?.closeAllConnections(); relay?.close(); }
    } else if (process.argv.includes('--window')) {
      stage = '原生窗口和全屏';
      const toggle = async (active, fromSettings = false) => {
        if (fromSettings) await page.executeJavaScript(`document.querySelector('[data-screen=${active ? 'full' : 'window'}]').click()`);
        else {
          page.sendInputEvent({ type: 'keyDown', keyCode: 'F11' });
          page.sendInputEvent({ type: 'keyUp', keyCode: 'F11' });
        }
        const end = Date.now() + 5000;
        while (window.isFullScreen() !== active) {
          if (Date.now() > end) throw Error('全屏切换失败');
          await wait(50);
        }
        await wait(400);
      };
      window.show();
      window.focus();
      page.focus();
      window.setContentSize(960, 540);
      await wait(450);
      const positions = () => page.executeJavaScript(`['#pomodoro','#music'].map(selector => document.querySelector(selector).getBoundingClientRect().top)`);
      const before = await positions();
      await capture('window-960');
      await toggle(true);
      await capture('window-fullscreen');
      await toggle(false);
      assert.deepEqual(window.getContentSize(), [960, 540]);
      assert.deepEqual(await positions(), before);
      await page.executeJavaScript("document.querySelector('[data-open=settings]').click();document.querySelector('[data-page=general]').click()");
      await wait(1000);
      const selected = () => page.executeJavaScript("document.querySelector('[data-screen][aria-pressed=true]')?.dataset.screen");
      assert.equal(await selected(), 'window');
      await capture('window-settings');
      await toggle(true, true);
      assert.equal(await selected(), 'full');
      await toggle(false);
      assert.equal(await selected(), 'window');
      await toggle(true);
      assert.equal(await selected(), 'full');
      await toggle(false, true);
      assert.equal(await selected(), 'window');
    } else if (process.argv.includes('--resume')) {
      stage = '后台一分钟与恢复首帧';
      await checkResume(window,capture);
    } else if (welcome) {
      stage = '初见、模型连接向导和参观';
      await checkWelcome(window,capture);
    } else if (process.argv.includes('--diary')) {
      stage = '日记';
      await checkDiary(window,capture);
    } else if (process.argv.includes('--pomodoro')) {
      stage = '番茄钟';
      await checkPomodoroFlow(window,capture);
    } else if (process.argv.includes('--resources')) {
      stage = '工具与扩展：添加、开关、详情和移除';
      await checkResourcesFlow(window, profile, shots ? async name => writeFileSync(join(shots, name + '.png'), (await page.capturePage()).toPNG()) : undefined);
    } else if (netease) {
      stage = '网易云音乐与播放';
      await netease.checkNetease(window, capture);
    } else if (storage) {
      stage = '迁移后验证、缓存清理、更改与恢复默认目录';
      await storage.checkStorage(window,profile,capture);
    } else if (settings) {
      stage = '设置按钮、说明和音乐实时同步';
      await checkSettings(window, profile, settingsMusic, providerFixture, capture);
    } else if (providerFixture) {
      stage = '模型服务商检测、错误提示和删除';
      await checkProviderFlow(window, process.env.MIKU_HOME, providerFixture,
        shots ? async name => writeFileSync(join(shots, name + '.png'), (await page.capturePage()).toPNG()) : undefined);
    } else if (process.argv.includes('--arcade')) {
      stage = 'CRT 游戏、键盘与排行榜';
      await checkArcade(window, capture);
    } else if (process.argv.includes('--companion')) {
      stage = '陪伴：专注、在场、CRT 游戏、自主活动、回复等待';
      await checkCompanionFlow(window, process.env.MIKU_CHECK_SHOTS || join(tmpdir(), 'miku-check-shots'));
    } else {
      stage = '选择模型、委托和继续修改文件';
      await checkDesktopWrite(window, profile, capture);
    }
    code = 0;
  } catch (error) { console.error(stage, error); console.error('检查目录保留在 ' + profile); }
  finally {
    await request(storage ? join(profile,'state') : process.env.MIKU_HOME, '/shutdown', {}).catch(() => {});
    providerFixture?.close();
    clearTimeout(timeout);
    if (code === 0) removeAfterExit(profile);
    app.exit(code);
  }
});
if (process.argv.includes('--resources')) prepareResourcesFixture(profile);
if (process.argv.includes('--unpacked') || process.argv.includes('--preview')) {
  const output = process.argv.includes('--preview') ? '.build-cache/windows-preview' : 'release';
  const resources = join(process.cwd(), output, 'win-unpacked', 'resources');
  process.env.MIKU_PYTHON = join(resources, 'python', 'python.exe');
  await import(pathToFileURL(join(resources, 'app/desktop/main.js')).href);
} else await import('../desktop/entry.js');
