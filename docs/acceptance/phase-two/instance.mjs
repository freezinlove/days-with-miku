// npm run build, then node --import tsx docs/acceptance/phase-two/instance.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import electron from 'electron';

const file = fileURLToPath(import.meta.url);
const launch = (exe, args, env) => once(spawn(exe, [file, ...args], { env, stdio: 'inherit', windowsHide: true }), 'exit')
  .then(([code]) => assert.equal(code, 0));

if (!process.versions.electron) {
  const { ControlledFactory, temporary, until } = await import('../../../tests/helpers.ts');
  const { loadConfig } = await import('../../../dist/config.js');
  const { startServer } = await import('../../../dist/server.js');
  const tmp = temporary(), config = loadConfig(tmp.dir('data')), factory = new ControlledFactory();
  const app = await startServer(config, factory);
  try {
    const task = app.work.delegate('test', 'hold', tmp.dir('project'));
    await until(() => factory.pending.has(task.sessionId));
    await launch(electron, [], { ...process.env, MIKU_CHECK_PROFILE: tmp.dir('profile'), MIKU_HOME: config.dataDir });
    assert.equal(app.work.taskResult(task.id).run.status, 'running');
    assert.equal(factory.inputs.filter(i => i.id === task.sessionId).length, 1);
    factory.finish(task.sessionId);
    await app.work.wait(task.sessionId);
    console.log('PASS original worker stayed live through relaunches and window close');
  } finally { await app.close(); tmp.cleanup(); }
} else {
  const { app, BrowserWindow } = electron;
  assert.ok(process.env.MIKU_CHECK_PROFILE);
  app.setPath('userData', process.env.MIKU_CHECK_PROFILE);
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
  setTimeout(() => app.exit(1), 90000).unref();
  if (process.argv.includes('--again')) {
    app.once('browser-window-created', () => app.exit(2));
    await import('../../../desktop/main.js');
  } else {
    let count = 0;
    app.on('second-instance', () => count++);
    const created = once(app, 'browser-window-created');
    await import('../../../desktop/main.js');
    const again = () => launch(process.execPath, ['--again'], process.env);
    const concurrent = Promise.all([again(), again(), again()]);
    void check().catch(error => { console.error(error); app.exit(1); });
    async function check() {
      const [,window] = await created;
      await Promise.all([concurrent, once(window.webContents, 'did-finish-load')]);
      const read = code => window.webContents.executeJavaScript(code);
      while (!await read("!!window.mikuCheck?.scene() && document.querySelector('#loading').hidden")) await wait(150);
      await read("document.querySelector('#input').value='DRAFT'");
      window.minimize();
      while (!window.isMinimized()) await wait(50);
      await again();
      while (window.isMinimized()) await wait(50);
      for (let i = 0; i < 5; i++) await again();
      assert.equal(count, 9);
      assert.equal(BrowserWindow.getAllWindows().length, 1);
      assert.ok(window.isVisible());
      assert.equal(await read("document.querySelector('#input').value"), 'DRAFT');
      console.log('PASS ten launches, one window, restored from minimized, original input');
      window.close();
    }
  }
}
