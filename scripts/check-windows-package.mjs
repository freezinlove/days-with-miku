import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import ts from 'typescript';
import { request } from '../dist/client.js';
import { packageInputs, verifyPackageFiles } from './release-source.mjs';

const root = resolve(process.argv[2] ?? 'release/win-unpacked');
const executable = join(root, 'Days with Miku.exe'), app = join(root, 'resources/app');
verifyPackageFiles(app,packageInputs({development:true}).inputs);
const python = join(root, 'resources/python/python.exe');
const state = mkdtempSync(join(realpathSync.native(tmpdir()), 'miku-发布验收 '));
const data = join(state, '私人目录'), backup = join(state, '备份'), project = join(state, '示例 工程');
mkdirSync(project);
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(SystemRoot|windir|comspec|PATHEXT|TEMP|TMP|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i.test(name)));
Object.assign(env, { HOME: state, USERPROFILE: state, APPDATA: state, LOCALAPPDATA: state,
  Path: [env.SystemRoot, join(env.SystemRoot, 'System32'), join(env.SystemRoot, 'System32/WindowsPowerShell/v1.0')].join(';'),
  ELECTRON_RUN_AS_NODE: '1', MIKU_PYTHON: python });
const run = { cwd: state, env, windowsHide: true };
const lock = JSON.parse(readFileSync(join(app, 'scene-assets.lock.json'), 'utf8'));
const mediaFiles = execFileSync('git', ['ls-files', '-z', '--', 'music', 'web/games/music/note-runner', 'web/media/voice', 'web/media/ui',
  'scene/voice/*.json', 'scene/voice-layer.js', 'web/ui/voice-pack.js', 'web/director/voices.js'],
  { encoding: 'utf8' }).split('\0').filter(Boolean);
for (const name of mediaFiles) {
  assert.ok(readFileSync(join(app, name)).equals(readFileSync(name)), '音乐或语音文件缺失或内容不一致：' + name);
}
for (const dir of ['scene/voice/clips', 'web/media/voice/ja/audio']) {
  const files = readdirSync(join(app, dir), {recursive:true, withFileTypes:true});
  assert.equal(files.filter(file => file.isFile()).length, 54, dir);
}
assert.deepEqual(readdirSync(join(app, 'scene-assets')), [lock.bundle]);
for (const name of Object.keys(lock.files)) assert.ok(existsSync(join(app, 'scene-assets', lock.bundle, name)), name);
for (const module of ['three/examples/jsm/loaders/GLTFLoader.js', 'three/examples/jsm/utils/BufferGeometryUtils.js',
  'three/build/three.module.js', 'three/build/three.core.js',
  '@videojs/cdn/video-neutral.js', '@videojs/cdn/audio-neutral.js', '@videojs/cdn/locales/zh-CN.js',
  'katex/dist/katex.mjs','katex/dist/katex.min.css','katex/dist/fonts/KaTeX_Main-Regular.woff2',
  'pdfjs-dist/build/pdf.worker.min.mjs', '@highlightjs/cdn-assets/es/highlight.min.js', 'papaparse/papaparse.min.js'])
  assert.ok(existsSync(join(app, 'node_modules', module)), module);
const modules = join(app, 'node_modules');
for (const file of ['shared/pi-legacy-models.json', 'node_modules/quickjs-wasi/quickjs.wasm',
  'desktop/entry.js','desktop/web-reader.js','desktop/web-document.js','desktop/web-observer.cjs',
  'node_modules/pi-web-access/dist/index.js', 'node_modules/pi-web-access-legacy/dist/index.js'])
  assert.ok(existsSync(join(app, file)), file);
for (const file of ['music-request.js','music-kugou.js','kugou-api.js'])
  assert.ok(existsSync(join(app,'desktop',file)),file);
// Load the actual QR and playback modules without issuing network requests.
for (const file of ['qqmusic-api-enhanced/module/login_qr_create.js','qqmusic-api-enhanced/module/login_qr_check.js']) {
  const entry = pathToFileURL(join(modules,file)).href;
  execFileSync(executable, ['-e', `import(${JSON.stringify(entry)}).catch(e=>{console.error(e);process.exitCode=1})`], run);
}
const netease = pathToFileURL(join(app,'desktop/netease-api.js')).href;
execFileSync(executable,['-e',`import(${JSON.stringify(netease)}).then(async ({neteaseApi})=>{
  const api=neteaseApi();
  try { if ((await api.warmup()).body?.code) throw Error('NetEase SDK startup failed'); }
  finally { api.stop(); }
})`],run);
// Exercise both entry points using only installed files. Keep web traffic off.
for (const name of ['pi-web-access', 'pi-web-access-legacy']) {
  const entry = pathToFileURL(join(modules, name, 'dist/index.js')).href;
  const version = JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf8')).version;
  assert.equal(version, JSON.parse(readFileSync(join('node_modules', name, 'package.json'), 'utf8')).version);
  execFileSync(executable, ['-e', `import(${JSON.stringify(entry)}).then(m => {
    if (typeof m.default !== 'function') throw Error('Missing web extension');
  }).catch(e => { console.error(e); process.exitCode = 1; })`], run);
}
for (const name of ['@fontsource/noto-sans-sc', '@highlightjs/cdn-assets', '@videojs/cdn']) {
  assert.ok(readFileSync(join(modules, name, 'LICENSE')).equals(readFileSync(join('node_modules', name, 'LICENSE'))), name);
}
const fonts = join(modules, '@fontsource/noto-sans-sc');
for (const css of ['400.css', '500.css']) {
  for (const [, file] of readFileSync(join(fonts, css), 'utf8').matchAll(/url\(([^)]+)\)/g)) {
    assert.ok(existsSync(join(fonts, file)), '缺少字体文件：' + file);
  }
}
for (const file of readdirSync(modules, { recursive: true })) {
  assert.doesNotMatch(file, /\.(?:[cm]?js\.map|d\.[cm]?ts(?:\.map)?)$/);
  if (!file.startsWith(join('@videojs', 'cdn') + sep) || !file.endsWith('.js')) continue;
  const code = readFileSync(join(modules, file), 'utf8');
  for (const { fileName } of ts.preProcessFile(code, true, true).importedFiles) {
    assert.ok(existsSync(join(modules, dirname(file), fileName)), file + ' 缺少依赖：' + fileName);
  }
}
for (const name of ['.git', '.miku', 'docs', 'tests', 'src', 'node_modules/electron-builder', 'node_modules/electron',
  'node_modules/@fontsource/noto-sans-sc/700.css', 'node_modules/@videojs/cdn/video-neutral.dev.js',
  'node_modules/@highlightjs/cdn-assets/highlight.js',
  'web/ui/voice-test.js', 'web/ui/voice-test.css'])
  assert.ok(!existsSync(join(app, name)), name);
assert.ok(JSON.parse(execFileSync(python, ['-I', '-B', '-S', join(app, 'vendor/hermes-skills/bridge.py')],
  { ...run, input: '{"action":"scan","groups":[]}' })).value);
for (const name of ['desktop/pet.js', 'desktop/pet-preload.cjs', 'web/app/attention.js', 'web/director/pet.js',
  'web/pet/index.html', 'web/pet/pet.css', 'web/pet/pet.js', 'web/pet/sample.js', 'web/pet/player.js',
  'web/pet/keyboard.js', 'web/pet/desk.js', 'web/pet/portrait.js','web/pet/stars.js','web/pet/letter.js'])
  assert.ok(existsSync(join(app,name)), name);
execFileSync(python, ['-I','-B','-S',join(app,'desktop/pet-input.py'),'--check'], run);

let sequence = 0, delegated = false;
const relay = createServer(async (incoming, response) => {
  const chunks = [];
  for await (const chunk of incoming) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  const last = body.messages.at(-1);
  const user = last.role === 'user' && JSON.stringify(last.content).includes('release-check.txt');
  const tools = body.tools?.map(entry => entry.function.name) ?? [];
  const tool = user && !delegated && tools.includes('task_start') ? { name: 'task_start', args: { title: '验收', brief: '写入 release-check.txt', cwd: project } }
    : user && !tools.includes('task_start') && tools.includes('write') ? { name: 'write', args: { path: 'release-check.txt', content: 'ok' } } : null;
  if (tool?.name === 'task_start') delegated = true;
  const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'tool-' + sequence, type: 'function',
    function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] } : { role: 'assistant', content: 'ok' };
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const [part, reason] of [[delta, null], [{}, tool ? 'tool_calls' : 'stop']]) {
    response.write('data: ' + JSON.stringify({ id: 'release-' + sequence, model: 'fixture', choices: [{ index: 0, delta: part, finish_reason: reason }] }) + '\n\n');
  }
  sequence++;
  response.end('data: [DONE]\n\n');
});
relay.listen(0, '127.0.0.1');
await once(relay, 'listening');
async function until(check, label) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await wait(150);
  }
  throw Error('Timeout: ' + label);
}

async function exercise(directory, previous) {
  const backend = spawn(executable, [join(app, 'dist/server.js')], { ...run, env: { ...env, MIKU_HOME: directory }, stdio: 'inherit' });
  const exited = once(backend, 'exit');
  const api = (path, body) => request(directory, path, body, 40000);
  try {
    const health = await until(() => {
      assert.equal(backend.exitCode, null);
      return api('/health').catch(() => null);
    }, 'packaged server');
    assert.equal(health.pid, backend.pid);
    if (previous) {
      assert.equal(health.companionId, previous);
      assert.equal((await api('/desktop-models')).companion.model.id, 'fixture');
    } else {
      const { id } = await api('/connections/test-and-save', { api: 'openai-completions', name: '本地验收', catalog: [],
        baseUrl: 'http://127.0.0.1:' + relay.address().port + '/v1', apiKey: 'fixture', models: ['fixture'], testModel: 'fixture' });
      await api('/desktop-model', { role: 'companion', provider: id, id: 'fixture' });
    }
    const receipt = await api('/messages', { text: previous ? '继续对话' : '请委托任务写入 release-check.txt' });
    await assert.rejects(api('/maintenance', { pid: backend.pid }), /暂缓/);
    const result = await until(async () => {
      const record = await api('/runs/' + receipt.runId);
      if (record.status === 'failed') throw Error(record.error);
      return record.status === 'returned' && record;
    }, 'chat');
    assert.match(result.result, /ok/);
    await until(() => api('/maintenance', { pid: backend.pid }).catch(error => {
      if (!error.message.includes('暂缓')) throw error;
    }), 'idle');
    await until(() => backend.exitCode !== null, 'backend exit');
    assert.equal(backend.exitCode, 0);
    // An existing file can still be empty between create and write. Check after the worker settles.
    if (!previous) assert.equal(readFileSync(join(project, 'release-check.txt'), 'utf8'), 'ok');
    return health.companionId;
  } finally {
    if (backend.exitCode === null) {
      await api('/shutdown', {}).catch(() => {});
      await Promise.race([exited, wait(3000)]);
      if (backend.exitCode === null) backend.kill();
    }
  }
}

try {
  const id = await exercise(data);
  execFileSync(executable, [join(app, 'dist/data-transfer.js'), 'backup', data, backup], run);
  await exercise(backup, id);
  console.log('安装树通过：内置 Python、模拟模型、Pi 会话、worker 写入、忙时保护、备份恢复和会话续接。');
} finally {
  relay.closeAllConnections();
  relay.close();
}
