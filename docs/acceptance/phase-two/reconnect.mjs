// node --import tsx docs/acceptance/phase-two/reconnect.mjs (after build)
// Real desktop, real backend restarts, instant local execution in place of an external model.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { request } from '../../../dist/client.js';
const history = process.argv.includes('--history');

async function until(test, label, timeout = 30000) {
  const end = Date.now() + timeout;
  while (!await test()) {
    assert.ok(Date.now() < end, label);
    await wait(30);
  }
}

if (!process.versions.electron) {
  const { temporary, ControlledFactory } = await import('../../../tests/helpers.ts');
  const { loadConfig } = await import('../../../dist/config.js');
  const { startServer } = await import('../../../dist/server.js');
  const tmp = temporary(), dir = tmp.dir('state'), config = loadConfig(dir);
  const m = { provider: 'fixture', id: 'instant', name: 'Instant' };
  config.model = { provider: m.provider, model: m.id };
  const factory = new ControlledFactory(), original = factory.open.bind(factory);
  factory.getModels = async () => ({ models: [m], defaultModel: m });
  factory.open = async options => ({ ...await original(options), run: async (input, _, env) => {
    if (!input.startsWith('PROBE')) return { text: 'NO_REPLY' };
    console.log(input, { here: env.includes('对方在，') || env.includes('对方在。'),
      playing: env.includes('对方在放'), paused: env.includes('对方暂停在') });
    factory.environments.push({ id: input, text: env });
    options.onEvent({ type: 'text', text: 'ANSWER-' + input });
    return { text: 'ANSWER-' + input };
  } });
  const open = async () => {
    const server = await startServer(config, factory);
    server.work.setOwnTimeLevel('off');
    return server;
  };
  let app = await open();
  if (history) {
    const { WorkStore } = await import('../../../dist/work/store.js');
    const sessionId = app.work.companionId;
    await app.close();
    const db = new WorkStore(join(dir,'work.sqlite'));
    try {
      db.transaction(() => {
        for (let i = 0; i < 50000; i++) {
          const at = new Date(1700000000000 + i * 60000).toISOString();
          db.saveRun({ id:'r'+i, sessionId, status:'returned', source:'user', startedAt:at, endedAt:at,
            input:'LINE-'+i, result:'A'.repeat(256), directives:[] });
        }
      });
    } finally { db.close(); }
    app = await open();
  }
  const child = spawn(electron, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true,
    env: { ...process.env, MIKU_HOME: dir, MIKU_CHECK_PROFILE: tmp.dir('profile') } });
  const exited = once(child, 'exit');
  try {
    for (let n = 0; n < 2; ++n) {
      await until(() => child.exitCode !== null || !existsSync(join(dir, 'server.json')), 'restart requested', 90000);
      if (child.exitCode !== null) break;
      await app.close();
      app = await open();
    }
    assert.equal((await exited)[0], 0);
    const reports = factory.environments.map(v => v.text);
    assert.equal(reports.length, 3);
    for (const text of reports) assert.ok(text.includes('对方在') && !text.includes('现在不在'));
    assert.ok(reports[1].includes('对方在放') && reports[2].includes('对方暂停在'));
    assert.match(reports[0], /收到这条消息前，我正坐在桌前发呆/);
    for (const text of reports.slice(1)) assert.match(text, /收到这条消息前，我正在看手机/);
    assert.ok(app.work.snapshot().runs.filter(r => r.trigger === 'greeting').length <= 1);
    console.log('PASS idle at first click, phone on follow-ups, stable presence, music, draft and no new greeting');
  } finally {
    if (child.exitCode === null) { child.kill(); await exited; }
    await app.close(); tmp.cleanup();
  }
} else {
  const { app } = electron, dir = process.env.MIKU_HOME;
  assert.ok(dir && process.env.MIKU_CHECK_PROFILE);
  app.setPath('userData', process.env.MIKU_CHECK_PROFILE);
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.once('browser-window-created', (_event, win) => {
    win.webContents.setAudioMuted(true);
    const read = js => win.webContents.executeJavaScript(js);
    let actions = 0;
    channel('undici:request:headers').subscribe(({request,response}) => {
      if (request.path === '/room-action' && response.statusCode === 200) actions++;
    });
    async function check() {
      await once(win.webContents, 'did-finish-load');
      await until(() => read("!!window.mikuCheck?.scene() && document.querySelector('#loading').hidden && !document.querySelector('#input').disabled"), 'room');
      await wait(6500);
      await until(() => read("window.mikuCheck.scene().action === 'seated-idle'"), 'idle before first send');
      await until(() => actions > 0, 'initial action');
      const initial = actions;
      await wait(600);
      assert.equal(actions, initial, 'repeated reports during idle');
      await read("document.querySelector('#chat-open').click()");
      const hasOld = () => read("document.querySelector('#stream').textContent.includes('LINE-49912')");
      if (history) {
        const count = await read("document.querySelectorAll('#stream .m.me').length");
        assert.ok(count >= 49 && count <= 50, 'desktop received a bounded first page');
        assert.ok(!await hasOld());
        await read("document.querySelector('#stream').scrollTop = 0");
        await until(hasOld, 'scroll to previous page via preload');
        await read("document.querySelector('#chat-latest').click()");
        console.log('PASS 50,000 turns, first page', count, 'and real scroll');
      }
      for (let i = 0; i < 3; ++i) {
        const label = 'PROBE' + i;
        if (i) {
          if (i === 2) await read("document.querySelector('[data-m=pp]').click()");
          await read("{ const box = document.querySelector('#input'); box.value='draft'; box.dispatchEvent(new Event('input')); }");
          await wait(250);
          const before = actions;
          await request(dir, '/shutdown', {});
          await until(() => read("document.body.classList.contains('offline')"), 'disconnected');
          await until(() => read("!document.body.classList.contains('offline')"), 'reconnected');
          await until(() => actions > before, 'action resynchronized after restart');
          assert.equal(await read("document.querySelector('#input').value"), 'draft');
          if (history) assert.ok(await hasOld(), 'older page lost on reconnect');
        }
        const timeline = await read(`(async () => {
          const input = document.querySelector('#input'), label = '${label}';
          input.value = label; input.dispatchEvent(new Event('input'));
          const t = { click:Date.now() };
          document.querySelector('#send-btn').click();
          while (Date.now() - t.click < 15000) {
            const s = window.mikuCheck.scene();
            if (s.follow || s.destination === 'phone-reading') t.react ??= Date.now();
            if (s.action === 'phone-reading') t.phone ??= Date.now();
            if (document.querySelector('#stream').textContent.includes('ANSWER-' + label)) t.visible ??= Date.now();
            if (t.visible && (t.phone || label !== 'PROBE0')) return t;
            await new Promise(done => setTimeout(done,16));
          }
        })()`);
        assert.ok(timeline, 'reply reached screen');
        const run = (await request(dir,history ? '/conversation' : '/snapshot')).runs.find(r => r.input === label);
        const start = Date.parse(run.startedAt), first = Date.parse(run.endedAt);
        console.log(label, { reaction:timeline.react - timeline.click, phone:timeline.phone && timeline.phone - timeline.click,
          queue:start - Date.parse(run.queuedAt), response:first - start, toScreen:timeline.visible - first });
        assert.ok(timeline.phone && timeline.visible >= timeline.phone, 'reply appeared before phone-reading');
        assert.ok(timeline.visible - Math.max(timeline.phone, first) < 1000, 'extra delay after both phone and reply were ready');
      }
      console.log('Successful room action reports across three connections', actions);
      win.close();
    }
    void check().catch(error => { console.error(error); app.exit(1); });
  });
  await import('../../../desktop/main.js');
}
