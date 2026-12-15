import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { app } from 'electron';
import { request } from '../dist/client.js';
import { checkDiary } from './check-desktop-diary.mjs';
import { checkPomodoroFlow } from './check-desktop-pomodoro.mjs';
import { checkCompanionFlow } from './check-desktop-companion.mjs';
import { checkDesktopWrite } from './check-desktop-write.mjs';
import { checkWelcome, checkResume } from './check-desktop-welcome.mjs';
import { checkResourcesFlow, prepareResourcesFixture } from './check-desktop-resources.mjs';

const profile = mkdtempSync(join(tmpdir(), 'miku-desktop-check-'));
app.setPath('userData', profile);
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
// Other windows on the desktop must not hide the check window from the page's visibility.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
process.env.MIKU_HOME = join(profile, 'state');

// A passing check leaves nothing behind; a failing one keeps its profile for inspection.
// Electron holds the profile until it exits, so a detached helper removes it afterwards.
function removeAfterExit(dir) {
  const script = `const {rmSync}=require('node:fs');const t=setInterval(()=>{try{process.kill(${process.pid},0)}catch{clearInterval(t);rmSync(${JSON.stringify(dir)},{recursive:true,force:true,maxRetries:20,retryDelay:500})}},300)`;
  spawn(process.execPath, ['-e', script], { detached: true, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).unref();
}

const deadline = Date.now() + 90000;
let stage = 'startup';
const timeout = setTimeout(() => { console.error('Desktop check timed out during ' + stage); app.exit(1); }, process.argv.includes('--companion') ? 900000 : 300000);
app.once('browser-window-created', async (_event, window) => {
  let code = 1;
  try {
    await new Promise(resolve => window.webContents.once('did-finish-load', resolve));
    const page = window.webContents;
    while (!await page.executeJavaScript("document.querySelector('#loading').hidden && !!document.querySelector('[data-open=tasks]')")) {
      if (Date.now() > deadline) throw Error('Room or task controls did not load');
      await wait(200);
    }
    const shots = process.env.MIKU_CHECK_SHOTS;
    if (shots) mkdirSync(shots,{recursive:true});
    const capture = async name => { if (shots) writeFileSync(join(shots,name+'.png'),(await page.capturePage()).resize({width:1152}).toPNG()); };
    stage = '初见与无模型启动';
    if (await page.executeJavaScript("!document.querySelector('#ws').hidden")) throw Error('启动时不应打开设置');
    if (!window.isVisible()) window.showInactive();
    const welcome = process.argv.includes('--welcome');
    if (!welcome) await page.executeJavaScript("localStorage.setItem('room-tour','done');document.querySelector('#curtain[open]')?.click()");
    else {
      await page.executeJavaScript(`(() => {
        let pickup = false, typing = false, bubble = false, prematureUI = false;
        let lastDraw, lastTime, handoffGap = 0;
        function sample() {
          const pose = mikuCheck.scene();
          const frame = mikuCheck.frames();
          if (frame !== lastDraw) {
            const now = performance.now();
            if (!document.querySelector('#stream .say')) {
              prematureUI ||= getComputedStyle(document.querySelector('#ui')).visibility !== 'hidden';
            }
            if (lastTime && ((pose.action === 'startup-greeting' && pose.frame >= 302) ||
              pose.action === 'seated-idle' || (pose.action === 'idle-to-phone' && pose.frame < 30)))
              handoffGap = Math.max(handoffGap, now-lastTime);
            lastDraw = frame;
            lastTime = now;
          }
          pickup ||= pose.action === 'idle-to-phone';
          bubble ||= pose.bubble;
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
    if (process.argv.includes('--resume')) {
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
    } else if (process.argv.includes('--companion')) {
      stage = '陪伴：专注、在场、CRT 游戏、她自己的时间、回复等待';
      await checkCompanionFlow(window, process.env.MIKU_CHECK_SHOTS || join(tmpdir(), 'miku-check-shots'));
    } else {
      stage = '选择模型、委托和继续修改文件';
      await checkDesktopWrite(window, profile, capture);
    }
    code = 0;
  } catch (error) { console.error(stage, error); console.error('检查目录保留在 ' + profile); }
  finally {
    await request(process.env.MIKU_HOME, '/shutdown', {}).catch(() => {});
    clearTimeout(timeout);
    if (code === 0) removeAfterExit(profile);
    app.exit(code);
  }
});
if (process.argv.includes('--resources')) prepareResourcesFixture(profile);
await import('../desktop/main.js');
