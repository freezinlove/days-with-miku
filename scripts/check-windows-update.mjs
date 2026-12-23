import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app } from 'electron';
import updater from 'electron-updater';
import { releaseUpdates } from '../desktop/updates.js';

const profile = mkdtempSync(join(tmpdir(), 'miku-update-'));
app.setPath('userData', profile);
process.env.LOCALAPPDATA = profile;
app.whenReady().then(async () => {
  const version = '99.0.0', name = 'Days-with-Miku-Setup-' + version + '-x64.exe';
  const bytes = Buffer.from('local update fixture, not executable');
  const sha512 = createHash('sha512').update(bytes).digest('base64');
  let downloads = 0;
  let started;
  const first = new Promise(resolve => { started = resolve; });
  const server = createServer((request, response) => {
    if (request.url.startsWith('/latest.yml')) response.end(JSON.stringify({ version, path: name, sha512,
      files: [{ url: name, sha512, size: bytes.length }] }));
    else if (request.url === '/' + name) {
      downloads++;
      response.writeHead(200, { 'Content-Length': bytes.length });
      if (downloads === 1) {
        response.write(bytes.subarray(0, 1));
        started();
        setTimeout(() => response.end(bytes.subarray(1)), 1000).unref();
      } else response.end(bytes);
    }
    else response.writeHead(404).end();
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const config = join(profile, 'dev-app-update.yml');
    writeFileSync(config, 'provider: generic\nurl: http://127.0.0.1:' + server.address().port + '/\nupdaterCacheDirName: cache\n');
    const cacheDir = join(profile, 'cache');
    function start() {
      const client = new updater.NsisUpdater();
      client.forceDevUpdateConfig = true;
      client.disableDifferentialDownload = true;
      client.updateConfigPath = config;
      return releaseUpdates(client, () => ({}), () => {}, () => {}, {
        cacheDir, launch: () => assert.fail('Must not execute a fixture'),
      });
    }
    const updates = start();
    assert.equal((await updates.action('check')).phase, 'available');
    const interrupted = updates.action('download', version);
    await Promise.race([first, interrupted]);
    await updates.action('cancel', version);
    assert.equal((await interrupted).phase, 'available');
    assert.equal((await updates.action('download', version)).phase, 'ready');
    assert.equal(await updates.install(version, async () => false), false);
    assert.equal(updates.get().phase, 'ready');
    writeFileSync(join(cacheDir, 'pending', name), 'damaged');
    await updates.install(version, () => assert.fail('corrupt file must not stop the backend'));
    assert.equal(updates.get().phase, 'available');
    assert.equal((await updates.action('download', version)).phase, 'ready');
    assert.equal(downloads, 3, 'corrupt in-session cached installer must be downloaded again');
    assert.equal((await start().action('check')).phase, 'ready');
    assert.equal(downloads, 3, 'reuse a validated installer on relaunch');
    console.log('NSIS 更新器通过：取消及重试、忙时推迟、校验、损坏重下、跨启动复用。');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  } finally { server.close(); }
});
