import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { defaultDataDir, loadConfig, registerDataDir } from '../src/config.js';
import { transferData } from '../src/data-transfer.js';
import { request } from '../src/client.js';
import { startServer } from '../src/server.js';
import { WorkStore } from '../src/work/store.js';
import { Pomodoro } from '../src/pomodoro.js';
import { releaseUpdates } from '../desktop/updates.js';
import { ControlledFactory, temporary, until } from './helpers.js';

test('maintenance refuses outstanding work and incorrect owners, then releases the lock when idle', async () => {
  const tmp = temporary(), dir = tmp.dir('state'), factory = new ControlledFactory();
  const service = await startServer(loadConfig(dir), factory);
  const stop = (pid = process.pid) => request(dir, '/maintenance', { pid });
  try {
    const health = await request<{ protocol: number; pid: number; version: string }>(dir, '/health');
    assert.equal(health.protocol, 1);
    assert.equal(health.pid, process.pid);
    assert.match(health.version, /^\d+\.\d+\.\d+$/);
    await assert.rejects(stop(-1), /后台已变化/);
    const session = service.work.createSession('user', 'test', tmp.dir('work'));
    await service.work.send(session.id, 'first');
    await service.work.send(session.id, 'second');
    await until(() => factory.pending.has(session.id));
    await assert.rejects(stop(), /暂缓/);
    factory.finish(session.id);
    await until(() => factory.inputs.length >= 2);
    await assert.rejects(stop(), /暂缓/);
    factory.finish(session.id);
    await service.work.wait(session.id);
    assert.deepEqual(await stop(), { accepted: true });
    await until(() => !existsSync(join(dir, 'server.lock')));
    assert.equal(existsSync(join(dir, 'server.json')), false);
  } finally { await service.close(); tmp.cleanup(); }
});

test('desktop exit asks before interrupting work and closes both active and queued runs on confirmation', async () => {
  const tmp = temporary(), dir = tmp.dir('state'), factory = new ControlledFactory();
  const service = await startServer(loadConfig(dir), factory);
  const exit = (confirmed = false) => request(dir, '/maintenance', {
    pid: process.pid, action: 'desktop-exit', owner: 'desktop', confirmed,
  });
  try {
    const session = service.work.createSession('user', 'test', tmp.dir('work'));
    await service.work.send(session.id, 'first');
    await service.work.send(session.id, 'second');
    await until(() => factory.pending.has(session.id));
    assert.deepEqual(await exit(), { accepted: false, busy: true });
    assert.ok(factory.pending.has(session.id));
    assert.deepEqual(await exit(true), { accepted: true });
    await until(() => !existsSync(join(dir, 'server.lock')));
    assert.equal(factory.pending.size, 0);
    assert.equal(factory.inputs.length, 1);
    const db = new WorkStore(join(dir, 'work.sqlite'));
    try { assert.equal(db.unfinished().length, 0); } finally { db.close(); }
  } finally { await service.close(); tmp.cleanup(); }
});

test('the update exit path settles a running timer without changing backup protection', async () => {
  const tmp = temporary(), dir = tmp.dir('state');
  let now = Date.now();
  const service = await startServer(loadConfig(dir), new ControlledFactory(), () => now);
  const owner = 'update-test';
  try {
    await request(dir, '/pomodoro', { action:'attach', owner });
    await request(dir, '/pomodoro', { action:'start', owner, settings:{} });
    now += 3000;
    await assert.rejects(request(dir, '/maintenance', { pid:process.pid }), /番茄钟/);
    assert.deepEqual(await request(dir, '/maintenance', { action:'desktop-exit', pid:process.pid, owner, at:now }), {accepted:true});
    await until(() => !existsSync(join(dir, 'server.lock')));
    const timer = new Pomodoro(dir, () => now);
    try {
      assert.equal(timer.snapshot().phase, undefined);
      assert.equal(timer.snapshot().todayMs, 3000);
    } finally { timer.close(); }
  } finally { await service.close(); tmp.cleanup(); }
});

test('offline move preserves identity, rebases owned paths only, keeps backup separate and refuses unsafe destinations', async () => {
  const tmp = temporary(), fixed = tmp.dir('profile'), external = tmp.dir('external');
  const source = tmp.dir('旧数据'), moved = join(tmp.root, '新目录'), copy = join(tmp.root, 'backup');
  registerDataDir(source, fixed);
  const app = await startServer(loadConfig(source), new ControlledFactory());
  const originalId = app.work.companionId;
  const session = app.work.createSession('user', source, external);
  try {
    await assert.rejects(transferData('move', source, moved, fixed), /占用/);
    await app.close();
    const ref = join(tmp.dir('旧数据/sessions'), 'old.jsonl');
    writeFileSync(ref, '{"message":"unchanged"}');
    const db = new WorkStore(join(source, 'work.sqlite'));
    db.saveSession({ ...session, ref });
    db.close();
    writeFileSync(join(source, 'server.json'), '{}');
    writeFileSync(join(source, 'config.json'), JSON.stringify({ model: { apiKeyFile: join(source, 'api-key') } }));
    await assert.rejects(transferData('move', source, join(source, 'recursive'), fixed), /重叠/);
    await assert.rejects(transferData('move', source, external, fixed), /存在/);
    await assert.rejects(transferData('locate', '', external, fixed), /缺少/);
    await transferData('backup', source, copy, fixed);
    assert.equal(defaultDataDir(fixed), source);
    assert.equal(existsSync(join(copy, 'server.json')), false);
    assert.equal(existsSync(join(copy, 'server.lock')), false);
    await transferData('move', source, moved, fixed);
    assert.equal(defaultDataDir(fixed), moved);
    assert.ok(existsSync(ref));
    assert.equal(loadConfig(moved).model.apiKeyFile, join(moved, 'api-key'));
    const next = new WorkStore(join(moved, 'work.sqlite'));
    try {
      assert.equal(next.session(originalId)?.cwd, join(moved, 'companion-workspace'));
      assert.equal(next.session(session.id)?.ref, join(moved, 'sessions', 'old.jsonl'));
      assert.equal(next.session(session.id)?.cwd, external);
      assert.equal(next.session(session.id)?.title, source);
    } finally { next.close(); }
    await transferData('locate', '', copy, fixed);
    assert.equal(defaultDataDir(fixed), copy);
    const renamed = join(tmp.root, '用户手动搬走的目录');
    renameSync(copy, renamed);
    assert.throws(() => defaultDataDir(fixed), /不可用/);
    await transferData('locate', '', renamed, fixed);
    const recovered = defaultDataDir(fixed);
    assert.notEqual(renamed, recovered);
    const restored = new WorkStore(join(recovered, 'work.sqlite'));
    try { assert.equal(restored.session(session.id)?.ref, join(recovered, 'sessions', 'old.jsonl')); }
    finally { restored.close(); }
    const bad = mkdtempSync(join(tmp.root, 'invalid-'));
    writeFileSync(join(bad, 'work.sqlite'), 'not a database');
    await assert.rejects(transferData('locate', '', bad, fixed));
    assert.equal(defaultDataDir(fixed), recovered);
    assert.ok(readFileSync(join(renamed, 'sessions/old.jsonl'), 'utf8').includes('unchanged'));
  } finally { await app.close(); tmp.cleanup(); }
});

function fixtureUpdate() {
  const tmp = temporary(), cacheDir = tmp.dir('cache'), pending = tmp.dir('cache/pending');
  const prefs: Record<string,unknown> = { skippedVersion:'0.2.0', remindAfter:Number.MAX_SAFE_INTEGER };
  const sha512 = createHash('sha512').update('fixture').digest('base64');
  const info = (version:string) => ({ version, files:[{url:'Days-with-Miku-Setup-'+version+'-x64.exe', sha512}] });
  const calls:string[] = [];
  const client = Object.assign(new EventEmitter(), {
    currentVersion:{version:'0.1.0'}, latest:info('0.2.0'), offline:false,
    autoDownload:true, autoInstallOnAppQuit:true,
    async checkForUpdates() {
      calls.push('check');
      if (this.offline) throw Error('offline');
      return {isUpdateAvailable:this.currentVersion.version !== this.latest.version, updateInfo:this.latest,
        cancellationToken:{cancelled:false,cancel(){this.cancelled=true;}}};
    },
    async downloadUpdate(token:{cancelled:boolean}) {
      calls.push('download');
      await new Promise(resolve=>setImmediate(resolve));
      if (token.cancelled) throw Error('cancelled');
      const path = join(pending,this.latest.files[0]!.url);
      writeFileSync(path,'fixture');
      return [path];
    },
  });
  const start = (fail = false) => releaseUpdates(client,()=>prefs,(value:object)=>Object.assign(prefs,value),()=>{},
    {cacheDir,launch:async (file:string)=>{
      assert.equal(readFileSync(file,'utf8'),'fixture');
      assert.equal(prefs.pendingUpdate,client.latest.version);
      calls.push('launch');
      if(fail) throw Error('fixture denied');
    }});
  return {tmp,cacheDir,pending,prefs,calls,client,start,info};
}

test('updates reuse valid bytes, evict damaged bytes before stopping and persist the handoff',async()=>{
  const {tmp,cacheDir,pending,prefs,calls,client,start}=fixtureUpdate();
  try {
    const v=client.latest.version, path=join(pending,client.latest.files[0]!.url);
    writeFileSync(join(cacheDir,'installer.exe'),'delta base');
    writeFileSync(join(pending,'unrelated.txt'),'leave alone');
    const a=start();
    assert.equal(client.autoInstallOnAppQuit,false);
    assert.equal(client.autoDownload,false);
    assert.equal((await a.action('check')).phase,'available');
    assert.equal((await a.action('download',v)).phase,'ready');
    const b=start(true);
    assert.equal((await b.action('check')).phase,'ready');
    assert.equal(calls.filter(s=>s==='download').length,1);
    assert.equal(await b.install(v,async()=>false),false);
    assert.equal(b.get().phase,'ready');
    assert.equal(prefs.pendingUpdate,undefined);
    writeFileSync(path,'tampered');
    const stop=async()=>{calls.push('stop');return true;};
    assert.equal(await b.install(v,stop),false);
    assert.equal(existsSync(path),false);
    assert.equal(calls.includes('stop'),false);
    assert.equal((await b.action('download',v)).phase,'ready');
    await assert.rejects(b.install(v,stop),/denied/);
    const retry=start();
    assert.equal(retry.get().phase,'error');
    assert.equal((await retry.action('check')).phase,'ready');
    assert.ok(await retry.install(v,stop));
    assert.deepEqual(calls.filter(k=>k==='launch'||k==='stop'),['stop','launch','stop','launch']);
    client.currentVersion.version=v;
    assert.equal((await start().action('check')).phase,'current');
    assert.equal(prefs.pendingUpdate,null);
    assert.equal(existsSync(path),false);
    assert.equal(readFileSync(join(cacheDir,'installer.exe'),'utf8'),'delta base');
    assert.ok(existsSync(join(pending,'unrelated.txt')));
  }finally{tmp.cleanup();}
});

test('checks at 10 seconds, retries once after 5 minutes, rechecks available and ready updates',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const {tmp,client,calls,start,info,pending}=fixtureUpdate();
  try {
    const updates=start();
    client.offline=true;
    const installed=join(pending,info('0.1.0').files[0]!.url);
    writeFileSync(installed,'in use on launch');
    updates.start();
    t.mock.timers.tick(9999);assert.equal(calls.length,0);
    assert.ok(existsSync(installed));
    t.mock.timers.tick(1);await until(()=>calls.length===1);
    assert.ok(!existsSync(installed),'remove the installed copy even offline');
    assert.equal(calls.length,1);
    assert.equal(updates.get().phase,'idle');
    client.offline=false;
    t.mock.timers.tick(300000);
    await until(()=>updates.get().phase==='available');
    assert.equal(calls.length,2);
    client.latest=info('0.2.1');
    t.mock.timers.tick(6*3600000);
    await until(()=>updates.get().version==='0.2.1');
    await updates.action('download','0.2.1');
    assert.equal(updates.get().phase,'ready');
    client.latest=info('0.3.0');
    t.mock.timers.tick(6*3600000);
    await until(()=>updates.get().version==='0.3.0');
    assert.equal(updates.get().phase,'available');
    await assert.rejects(updates.install('0.2.1',async()=>true));
    assert.equal(calls.filter(s=>s==='download').length,1);
  }finally{t.mock.timers.reset();tmp.cleanup();}
});

test('manual check rejects an unexpected URL, cancellation allows a fresh download',async()=>{
  const {tmp,client,start,info}=fixtureUpdate();
  try{
    const updates=start();
    client.latest.files[0]!.url='https://invalid.example/other.exe';
    assert.equal((await updates.action('check')).phase,'error');
    const v='0.2.0';
    client.latest=info(v);
    assert.equal((await updates.action('check')).phase,'available');
    const download=updates.action('download',v);
    await updates.action('cancel',v);
    assert.equal((await download).phase,'available');
    assert.equal((await updates.action('download',v)).phase,'ready');
  }finally{tmp.cleanup();}
});

test('mixed pending cache: sweep partial and installed files offline, invalidate the delta map when skipping a download', async t => {
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const {tmp,cacheDir,pending,client,start,info,calls}=fixtureUpdate();
  try {
    const put = (name:string) => {
      const file=join(pending,name);
      writeFileSync(file,'fixture');
      return file;
    };
    const base=join(cacheDir,'installer.exe'), map=join(cacheDir,'current.blockmap');
    writeFileSync(base,'installed');
    writeFileSync(map,'downloaded');
    const installed=put(info('0.1.0').files[0]!.url);
    const partial=put('temp-'+info('0.3.0').files[0]!.url);
    const numbered=put('0-temp-'+info('0.3.0').files[0]!.url);
    const valid=put(client.latest.files[0]!.url);
    const metadata=put('update-info.json'), unrelated=put('other.exe');
    const updates=start();
    client.offline=true;
    updates.start();
    t.mock.timers.tick(10_000);
    await until(()=>calls.length===1);
    for (const path of [installed,partial,numbered]) assert.ok(!existsSync(path),path);
    for (const path of [valid,metadata,unrelated,base]) assert.ok(existsSync(path),path);
    client.offline=false;
    assert.equal((await updates.action('check')).phase,'ready');
    client.latest=info('0.2.1');
    assert.equal((await updates.action('check')).phase,'available');
    for (const path of [map,valid,metadata]) assert.ok(!existsSync(path),path);
    assert.equal(readFileSync(base,'utf8'),'installed');
    assert.ok(existsSync(unrelated));
    // A disk cleanup can remove the downloaded EXE but leave the promoted map.
    put('update-info.json');
    put('current.blockmap');
    writeFileSync(map,'orphaned map');
    assert.equal((await updates.action('check')).phase,'available');
    assert.ok(!existsSync(map));
    assert.ok(!existsSync(metadata));
    // After a successful install, the promoted blockmap is the right one.
    client.currentVersion.version='0.2.1';
    put(client.latest.files[0]!.url);
    put('update-info.json');
    put('current.blockmap');
    writeFileSync(map,'installed map');
    assert.equal((await start().action('check')).phase,'current');
    assert.equal(readFileSync(map,'utf8'),'installed map');
  } finally { t.mock.timers.reset(); tmp.cleanup(); }
});

test('user actions join a background check and stay bound to the chosen version', async t => {
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const {tmp,client,start,info,calls}=fixtureUpdate();
  try {
    const updates=start(), v=client.latest.version;
    updates.start();
    await updates.action('check');
    const check=client.checkForUpdates.bind(client);
    let resume!:()=>void;
    client.checkForUpdates=async()=>{
      await new Promise<void>(resolve=>{resume=resolve;});
      return check();
    };
    t.mock.timers.tick(10_000);
    await until(()=>!!resume);
    const download=updates.action('download',v);
    const manual=updates.action('check');
    resume();
    assert.equal((await manual).phase,'available');
    assert.equal((await download).phase,'ready');
    assert.deepEqual(calls,['check','check','download']);
    t.mock.timers.tick(6*3600000);
    const install=updates.install(v,async()=>{calls.push('stop');return false;});
    assert.equal(calls.includes('stop'),false);
    resume();
    assert.equal(await install,false);
    assert.equal(calls.at(-1),'stop');
    client.latest=info('0.3.0');
    t.mock.timers.tick(6*3600000);
    const stale=updates.install(v,async()=>assert.fail('must not stop for a different version'));
    resume();
    assert.equal(await stale,false);
    assert.equal(updates.get().version,'0.3.0');
    client.latest=info('0.3.1');
    t.mock.timers.tick(6*3600000);
    const oldDownload=updates.action('download','0.3.0');
    resume();
    assert.equal((await oldDownload).version,'0.3.1');
    assert.equal(calls.filter(k=>k==='download').length,1);
  } finally { t.mock.timers.reset(); tmp.cleanup(); }
});
