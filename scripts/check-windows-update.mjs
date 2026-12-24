import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, unlinkSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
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
  const ranges = [];
  let downloads = 0, mirrorDownloads = 0, failGitHub = false, offline = false;
  let started;
  const first = new Promise(resolve => { started = resolve; });
  const server = createServer((request, response) => {
    if (request.url.startsWith('/github/')) {
      request.url = request.url.slice('/github'.length);
      if (offline || (failGitHub && request.url === '/' + name)) return response.writeHead(503).end();
    } else if (request.url.startsWith('/stable/')) {
      const asset = request.url.slice('/stable'.length);
      if (asset === '/' + name) mirrorDownloads++;
      return response.writeHead(302, { Location: 'http://127.0.0.1:' + server.address().port + asset }).end();
    }
    if (request.url.endsWith('.blockmap')) {
      const last = request.url === '/' + name + '.blockmap' ? 'new' : 'old';
      response.end(gzipSync(JSON.stringify({ version: '2', files: [
        { name: 'file', offset: 0, checksums: ['same', last], sizes: [6, bytes.length - 6] },
      ] })));
    }
    else if (request.url.startsWith('/latest.yml')) response.end(JSON.stringify({ version, path: name, sha512,
      files: [{ url: name, sha512, size: bytes.length }] }));
    else if (request.url === '/' + name) {
      if (request.headers.range) {
        ranges.push(request.headers.range);
        response.writeHead(206, { 'Content-Range': 'bytes 6-' + (bytes.length - 1) + '/' + bytes.length,
          'Content-Length': bytes.length - 6 });
        return response.end(bytes.subarray(6));
      }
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
    writeFileSync(config, 'provider: generic\nurl: http://127.0.0.1:' + server.address().port + '/github/\nupdaterCacheDirName: cache\n');
    const cacheDir = join(profile, 'cache');
    function clientFor(mirror) {
      const client = new updater.NsisUpdater();
      client.forceDevUpdateConfig = true;
      client.disableDifferentialDownload = false;
      client.updateConfigPath = config;
      if (mirror) client.setFeedURL({ provider: 'generic', url: 'http://127.0.0.1:' + server.address().port + '/stable/',
        useMultipleRangeRequest: false });
      return client;
    }
    function start() {
      return releaseUpdates(app.getVersion(), () => ({}), () => {}, () => {}, {
        cacheDir, github: () => clientFor(false), mirror: () => clientFor(true),
        launch: () => assert.fail('Must not execute a fixture'),
      });
    }
    const updates = start();
    assert.equal((await updates.action('check')).phase, 'available');
    const interrupted = updates.action('download', version);
    await Promise.race([first, interrupted]);
    await updates.action('cancel', version);
    assert.equal((await interrupted).phase, 'available');
    assert.equal(downloads, 1, 'cancellation must not switch sources');
    assert.equal(mirrorDownloads, 0);
    assert.equal((await updates.action('download', version)).phase, 'ready');
    assert.equal(mirrorDownloads, 0);
    assert.equal(await updates.install(version, async () => false), false);
    assert.equal(updates.get().phase, 'ready');
    writeFileSync(join(cacheDir, 'pending', name), 'damaged');
    await updates.install(version, () => assert.fail('corrupt file must not stop the backend'));
    assert.equal(updates.get().phase, 'available');
    failGitHub = true;
    assert.equal((await updates.action('download', version)).phase, 'ready');
    assert.equal(mirrorDownloads, 1, 'only the failed GitHub transfer needs the mirror');
    assert.equal(downloads, 3, 'corrupt in-session cached installer must be downloaded again');
    assert.equal((await start().action('check')).phase, 'ready');
    assert.equal(downloads, 3, 'reuse a validated installer on relaunch');
    // No old map in this cache. Recover it from the stable release and
    // reconstruct the new file from a local prefix and one redirected range.
    offline = true;
    unlinkSync(join(cacheDir, 'pending', name));
    writeFileSync(join(cacheDir, 'installer.exe'), Buffer.concat([bytes.subarray(0, 6), Buffer.alloc(bytes.length - 6)]));
    const delta = start();
    assert.equal((await delta.action('check')).phase, 'available');
    assert.equal(delta.get().mirror, true);
    assert.equal((await delta.action('download', version)).phase, 'ready');
    assert.deepEqual(ranges, ['bytes=6-' + (bytes.length - 1)]);
    assert.equal(downloads, 3, 'delta must not fall back to a full download');
    console.log('NSIS 更新器通过。覆盖镜像跳转、单区间差分、网络故障换源、取消重试、忙时推迟、校验、损坏重下和跨启动复用。');
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  } finally { server.close(); }
});
