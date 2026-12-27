import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { confirmDataIdentity, defaultDataDir, loadConfig, registerDataDir } from '../src/config.js';
import { checkRegisteredHome, WorkService } from '../src/work/index.js';
import { WorkStore } from '../src/work/store.js';
import { ControlledFactory, temporary } from './helpers.js';

test('registering legacy data preserves configuration, session identity, cwd and history paths in place', async () => {
  const tmp = temporary(), legacy = tmp.dir('installation/.miku'), fixed = tmp.dir('user-data');
  const project = tmp.dir('project'), factory = new ControlledFactory();
  const originalConfig = JSON.stringify({ workspace: project, model: { provider: 'fixture', model: 'model' } });
  writeFileSync(join(legacy, 'config.json'), originalConfig);
  let work = new WorkService({ dataDir: legacy, companionPrompt: '', factory, notifyCompanion: false });
  const mainId = work.companionId;
  const session = work.createSession('user', 'existing work', project);
  await work.close();
  const historyDir = join(legacy, 'sessions', session.id); mkdirSync(historyDir, { recursive: true });
  const ref = join(historyDir, 'history.jsonl');
  writeFileSync(ref, '{"type":"fixture","text":"existing history"}\n');
  const store = new WorkStore(join(legacy, 'work.sqlite'));
  store.saveSession({ ...session, ref }); store.close();
  try {
    const selected = defaultDataDir(fixed, legacy);
    assert.equal(selected, legacy);
    assert.equal(defaultDataDir(fixed, tmp.dir('another-installation')), legacy);
    const config = loadConfig(selected);
    assert.equal('workspace' in config, false);
    assert.equal(readFileSync(join(legacy, 'config.json'), 'utf8'), originalConfig);
    work = new WorkService({ dataDir: config.dataDir, companionPrompt: '', factory, notifyCompanion: false });
    assert.equal(work.companionId, mainId);
    assert.equal(work.getSession(session.id).cwd, project);
    assert.equal(work.getSession(session.id).ref, ref);
    assert.match(readFileSync(ref, 'utf8'), /existing history/);
    assert.equal(work.getSession(mainId).cwd, join(legacy, 'companion-workspace'));
  } finally { await work.close(); tmp.cleanup(); }
});

test('registered homes reject same-path empty, corrupted and different profiles before creating new history',async t=>{
  const tmp=temporary(), root=tmp.dir('fixed'), data=tmp.dir('external'), other=tmp.dir('another');
  t.after(tmp.cleanup);
  const init=async(dataDir:string)=>{
    const w=new WorkService({dataDir,companionPrompt:'',factory:new ControlledFactory(),notifyCompanion:false});
    await w.close();
    return w.companionId;
  };
  const oldId=await init(data), otherId=await init(other);
  registerDataDir(data,root);
  checkRegisteredHome(data,root);
  confirmDataIdentity(data,oldId,root);
  const original=join(tmp.root,'original');
  renameSync(data,original);
  mkdirSync(data);
  assert.throws(()=>defaultDataDir(root),/空白身份/);
  assert.throws(()=>checkRegisteredHome(data,root),/缺失/);
  assert.ok(!existsSync(join(data,'work.sqlite')));
  writeFileSync(join(data,'work.sqlite'),'corrupt');
  assert.throws(()=>checkRegisteredHome(data,root),/不可读/);
  renameSync(data,join(tmp.root,'broken'));
  renameSync(other,data);
  assert.throws(()=>checkRegisteredHome(data,root),/不一致/);
  assert.equal(readFileSync(join(root,'data-identity'),'utf8').trim(),oldId);
  registerDataDir(data,root,otherId); // explicitly confirmed relocation
  checkRegisteredHome(data,root);
  assert.ok(existsSync(join(original,'work.sqlite')));
});

test('a fresh fixed location stays fixed; an unavailable registered directory never creates a new identity', () => {
  const tmp = temporary();
  try {
    const fixed = tmp.dir('fixed'), legacy = tmp.dir('legacy');
    const fresh = process.platform === 'win32' ? join(fixed, 'Data') : fixed;
    assert.equal(defaultDataDir(fixed, legacy), fresh);
    writeFileSync(join(legacy, 'config.json'), '{}');
    assert.equal(defaultDataDir(fixed, legacy), fresh);
    const missing = join(tmp.root, 'missing-data');
    writeFileSync(join(fixed, 'data-directory'), missing);
    assert.throws(() => defaultDataDir(fixed, legacy), /不会自动创建空白身份/);
    writeFileSync(join(fixed, 'data-directory'), '../relative');
    assert.throws(() => defaultDataDir(fixed, legacy), /不会自动创建空白身份/);
    assert.throws(() => loadConfig('relative-data'), /绝对路径/);
  } finally { tmp.cleanup(); }
});

test('Windows startup from different folders reuses the installed identity; MIKU_HOME remains an explicit override', { skip: process.platform !== 'win32' }, () => {
  const tmp = temporary();
  try {
    // Run the actual config entry in a fixture installation, without touching the
    // user's real profile, configuration or environment variables.
    const installed = tmp.dir('app/src'), legacy = tmp.dir('app/.miku'), localAppData = tmp.dir('profile');
    const entry = join(installed, 'config.ts');
    copyFileSync(new URL('../src/config.ts', import.meta.url), entry);
    writeFileSync(join(legacy, 'config.json'), '{"workspace":"unused","personaPath":"personas/custom.md"}');
    const first = tmp.dir('first'), second = tmp.dir('second');
    writeFileSync(join(tmp.dir('second/.miku'), 'config.json'), '{"model":{"provider":"unrelated"}}');
    const env: NodeJS.ProcessEnv = { ...process.env, LOCALAPPDATA: localAppData }; delete env.MIKU_HOME;
    const script = 'const {loadConfig}=await import(process.argv[1]); const c=loadConfig(); console.log(JSON.stringify({dataDir:c.dataDir,personaPath:c.personaPath,provider:c.model.provider}));';
    const launch = (cwd: string, extra: NodeJS.ProcessEnv = {}) => JSON.parse(execFileSync(process.execPath,
      ['--input-type=module', '-e', script, pathToFileURL(entry).href], { cwd, env: { ...env, ...extra }, encoding: 'utf8' }));
    const a = launch(first), b = launch(second);
    assert.deepEqual(a, b);
    assert.equal(a.dataDir, legacy);
    assert.equal(a.personaPath, join(tmp.root, 'app/personas/custom.md'));
    const override = tmp.dir('explicit-data');
    assert.equal(launch(second, { MIKU_HOME: override }).dataDir, override);
    assert.equal(launch(second).dataDir, legacy);
  } finally { tmp.cleanup(); }
});
