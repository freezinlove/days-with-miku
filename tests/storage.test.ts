import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { temporary, ControlledFactory, workClock, until } from './helpers.js';
import { defaultDataDir, loadConfig, registerDataDir } from '../src/config.js';
import { cacheLimit, configureCache, manageCache, openCache, selectCache, temporaryDirectory, releaseTemporary, updateBase } from '../src/cache.js';
import { webAccessExtension } from '../src/harness/native.js';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { identity } from '../src/storage-files.js';
import { logLimit, openLog, rotateLog } from '../src/log.js';
import { transferData } from '../src/data-transfer.js';
import { startServer } from '../src/server.js';
import { WorkService } from '../src/work/index.js';
import { originalReply, savePictures, WebImages, type Saved } from '../src/harness/web-images.js';

function fixture(t:TestContext) {
  const tmp=temporary();
  t.after(tmp.cleanup);
  const root=tmp.dir('fixed'), data=tmp.dir('data');
  registerDataDir(data,root);
  return {tmp,root,data};
}

test('the real Pi plugin retires contaminated or replaced caches before its startup sweep',async t=>{
  const {tmp,data}=fixture(t);
  const cache=configureCache(data);
  assert.ok(cache && cache.root===data);
  for (const name of ['PI_CODING_AGENT_DIR','PI_WEB_ACCESS_CACHE_ROOT']) {
    const previous=process.env[name];
    t.after(()=>{if(previous===undefined) delete process.env[name];else process.env[name]=previous;});
  }
  process.env.PI_CODING_AGENT_DIR=tmp.dir('pi');
  process.env.PI_WEB_ACCESS_CACHE_ROOT=join(cache.path,'web');
  const hooks: [string,Function][]=[];
  const tools=new Map();
  await webAccessExtension.factory({
    registerTool(tool:{name:string}){tools.set(tool.name,tool);},
    registerCommand(){},registerShortcut(){},getAllTools:()=>[...tools.values()],
    getActiveTools:()=>[...tools.keys()],setActiveTools(){},appendEntry(){},
    on(event:string,handler:Function){hooks.push([event,handler]);return ()=>{};},
  } as unknown as ExtensionAPI);
  const ctx={hasUI:false,cwd:data,sessionManager:{getBranch:()=>[],getCwd:()=>data}};
  const event=async(type:string)=>{
    for (const [name,hook] of hooks) if(name===type) await hook({type},ctx);
  };
  for (const replace of [false,true]) {
    const bucket=process.env.PI_WEB_ACCESS_CACHE_ROOT;
    assert.ok(bucket.startsWith(join(cache.path,'web','pi-')));
    const dir=join(bucket,'web-search-cache');
    if (replace) {
      renameSync(dir,dir+'-previous');
      mkdirSync(dir);
    }
    const file=join(dir,'notes.json');
    writeFileSync(file,'{"private":true}');
    utimesSync(file,new Date(0),new Date(0));
    await event('session_start');
    assert.notEqual(process.env.PI_WEB_ACCESS_CACHE_ROOT,bucket);
    await event('session_shutdown');
    await manageCache(cache,'clear');
    assert.equal(readFileSync(file,'utf8'),'{"private":true}');
  }
});
function fetchFile(dir:string,id:string) {
  const p=join(dir,'web','web-search-cache');
  mkdirSync(p,{recursive:true});
  const path=join(p,id+'.json');
  writeFileSync(path,JSON.stringify({id,type:'fetch',timestamp:Date.now(),urls:[]}));
  return path;
}

test('cache paths are dedicated, reversible, isolated and fail closed on replacement or redirection',async t=>{
  const {tmp,data,root}=fixture(t);
  const original=openCache(data,root);
  assert.equal(original.path,join(root,'Cache'));
  const parent=tmp.dir('chosen');
  const other=selectCache(original,parent);
  assert.equal(openCache(data,root).path,join(parent,'Days with Miku','Cache'));
  assert.throws(()=>selectCache(other,data));
  const link=join(tmp.root,'link');
  symlinkSync(parent,link,'junction');
  assert.throws(()=>selectCache(other,link));
  const away=join(tmp.root,'away');
  renameSync(parent,away);
  const fallback=openCache(data,root);
  assert.equal(fallback.fallback,true);
  assert.equal(fallback.preferred,other.path);
  renameSync(away,parent);
  assert.equal(openCache(data,root).path,other.path);
  const saved=join(tmp.root,'old-cache');
  renameSync(other.path,saved);
  symlinkSync(saved,other.path,'junction');
  const file=fetchFile(saved,'original');
  await assert.rejects(manageCache(other,'clear'));
  assert.ok(existsSync(file));
  assert.equal(selectCache(openCache(data,root)).path,original.path);
  const foreign=join(tmp.root,'other/Days with Miku/Cache');
  mkdirSync(foreign,{recursive:true});
  writeFileSync(join(foreign,'notes.txt'),'not managed');
  assert.throws(()=>selectCache(original,join(tmp.root,'other')));
  assert.ok(existsSync(join(foreign,'notes.txt')));
});

test('a replacement web cache folder cannot authorize cleanup, even with a plausible fetch payload',async t=>{
  const {root,data,tmp}=fixture(t);
  const cache=openCache(data,root);
  const dir=join(cache.path,'web','web-search-cache');
  renameSync(dir,join(tmp.root,'original-web'));
  const file=fetchFile(cache.path,'foreign');
  await assert.rejects(manageCache(cache,'clear'));
  assert.throws(()=>openCache(data,root));
  assert.ok(existsSync(file));
});

test('clear and auto sweep ignore foreign JSON, hard links, recently abandoned and live jobs',async t=>{
  const {root,data}=fixture(t);
  const cache=openCache(data,root);
  const old=fetchFile(cache.path,'old'), recent=fetchFile(cache.path,'new');
  const protectedFile=fetchFile(cache.path,'protected');
  linkSync(protectedFile,join(data,'keep'));
  const secret=join(data,'config.json');
  writeFileSync(secret,'{}');
  const unrelated=join(cache.path,'web','web-search-cache','my.json');
  writeFileSync(unrelated,'{"name":"test"}');
  utimesSync(old,new Date(0),new Date(0));
  const name='miku-paste-00000000-0000-0000-0000-000000000000.png';
  const draft=temporaryDirectory('drafts',cache);
  writeFileSync(join(draft,name),'in use');
  const stale=join(cache.path,'temp','drafts-2000000000-abcdef');
  mkdirSync(stale);
  writeFileSync(join(stale,'.miku-cache-owner'),identity(stale,true).id);
  writeFileSync(join(stale,name),'orphan');
  writeFileSync(join(stale,'personal.txt'),'personal');
  const result=await manageCache(cache,'auto');
  assert.ok(result.removed && existsSync(recent) && !existsSync(old));
  assert.ok(existsSync(join(stale,name)));
  await manageCache(cache,'clear',Date.now()+2*86400000);
  for (const path of [secret,protectedFile,unrelated,join(draft,name),join(stale,'personal.txt')]) assert.ok(existsSync(path),path);
  assert.ok(!existsSync(join(stale,name)) && !existsSync(recent));
  writeFileSync(join(draft,'foreign'),'keep');
  releaseTemporary(draft);
  assert.ok(existsSync(join(draft,'foreign')) && !existsSync(join(draft,name)));
});

test('the first cleanup reclaims crashed image jobs only, without awaiting the general 24 hour grace period',async t=>{
  const {root,data}=fixture(t);
  const cache=openCache(data,root);
  const stale=join(cache.path,'temp','pictures-2000000000-abcdef');
  const active=temporaryDirectory('pictures',cache);
  mkdirSync(stale);
  writeFileSync(join(stale,'.miku-cache-owner'),identity(stale,true).id);
  for(const dir of [stale,active]) {
    writeFileSync(join(dir,'original.avif'),'test');
    writeFileSync(join(dir,'family.png'),'private');
  }
  const {removed}=await manageCache(cache,'auto');
  assert.equal(removed,4);
  assert.ok(!existsSync(join(stale,'original.avif')) && existsSync(join(active,'original.avif')));
  releaseTemporary(active);
  for(const dir of [stale,active])assert.equal(readFileSync(join(dir,'family.png'),'utf8'),'private');
});

test('a temporary reader lease does not grant deletion of unrelated files or nested directories',async t=>{
  const {root,data}=fixture(t);
  const cache=openCache(data,root);
  const dir=temporaryDirectory('reader',cache);
  writeFileSync(join(dir,'Local State'),'browser');
  mkdirSync(join(dir,'personal'));
  writeFileSync(join(dir,'personal','Preferences'),'mine');
  mkdirSync(join(dir,'empty'));
  releaseTemporary(dir);
  assert.ok(!existsSync(join(dir,'Local State')));
  assert.equal(readFileSync(join(dir,'personal','Preferences'),'utf8'),'mine');
  assert.ok(existsSync(join(dir,'empty')));
});

test('cache budget is one GiB and trims oldest eligible entries with headroom',async t=>{
  const {root,data}=fixture(t);
  const cache=openCache(data,root);
  assert.equal(cacheLimit,1024**3);
  const a=fetchFile(cache.path,'first'), b=fetchFile(cache.path,'second');
  // Logical sizes, no large fixture payloads.
  truncateSync(a,cacheLimit/2);
  truncateSync(b,cacheLimit/2+1);
  utimesSync(a,new Date(),new Date(Date.now()-10000));
  const result=await manageCache(cache,'auto');
  assert.equal(result.bytes,cacheLimit/2+1);
  assert.ok(!existsSync(a) && existsSync(b));
});

test('update base excludes foreign installers and rechecks pending files and replacements after confirmation',t=>{
  const {tmp}=fixture(t);
  const dir=tmp.dir('updater'), exe=join(dir,'installer.exe'), map=join(dir,'current.blockmap');
  writeFileSync(exe,'personal');
  assert.equal(updateBase(dir),undefined);
  const sample=Buffer.concat([Buffer.from('MZ NullsoftInst'),Buffer.from('Days with Miku','utf16le')]);
  writeFileSync(exe,sample);
  writeFileSync(map,gzipSync(JSON.stringify({files:[{sizes:[sample.length]}]})));
  const plan=updateBase(dir)!;
  const waiting=join(tmp.dir('updater/pending'),'new.exe');
  writeFileSync(waiting,'pending');
  assert.throws(()=>plan.clear());
  renameSync(waiting,join(tmp.root,'outside'));
  writeFileSync(exe,'replaced');
  assert.throws(()=>plan.clear());
  writeFileSync(exe,sample);
  assert.ok(updateBase(dir)!.clear()>sample.length);
  assert.ok(!existsSync(exe) && !existsSync(map));
});

test('log rotation keeps the current file and two previous archives without touching unrelated files',t=>{
  const {data}=fixture(t);
  const file=join(data,'server.log');
  for(let n=1;n<=4;n++) {
    closeSync(openLog(data));
    writeFileSync(file,String(n));
    truncateSync(file,logLimit);
    rotateLog(data);
  }
  assert.equal(statSync(file).size,0);
  assert.equal(readFileSync(file+'.1')[0],52);
  assert.equal(readFileSync(file+'.2')[0],51);
  assert.ok(!existsSync(file+'.3'));
  writeFileSync(file+'.2','belongs to the user now');
  truncateSync(file,logLimit);
  rotateLog(data);
  assert.equal(readFileSync(file+'.2','utf8'),'belongs to the user now');
  assert.equal(statSync(file).size,logLimit);
});

test('published originals and image references survive cache cleanup, backup and relocation',async t=>{
  const {root,data,tmp}=fixture(t);
  const factory=new ControlledFactory(), clock=workClock();
  const open=(dataDir:string)=>new WorkService({dataDir,companionPrompt:'',now:clock.now,factory,
    defaultModel:()=>({provider:'fixture',id:'fixture'}),automaticSkillReviews:false});
  const cache=configureCache(data)!;
  const items=new Set<Saved>();
  const images=new WebImages({stage:selected=>selected.forEach(p=>items.add(p))});
  const bytes=readFileSync(new URL('./fixtures/opaque-screenshot.png',import.meta.url));
  const raw={type:'image' as const,mimeType:'image/png',data:bytes.toString('base64')};
  const work=open(data);
  let messageId:string;
  try {
    const reply=await originalReply('https://example.org/a.png',raw,images,true);
    await images.share([(reply.details as {pictureId:string}).pictureId]);
    const saved=await savePictures(join(data,'attachments'),items,new AbortController().signal);
    const sent=await work.send(work.companionId,'photo');
    messageId=sent.runId+':reply';
    clock.tick(work);
    await until(()=>factory.pending.has(work.companionId));
    factory.pending.get(work.companionId)!.resolve({text:'photo attached',sharedPictures:saved});
    await work.wait(work.companionId);
  } finally {
    for (const p of items) p.release?.();
    images.clear();
    await work.close();
  }
  await manageCache(cache,'clear');
  const backup=join(tmp.root,'backup'), moved=join(tmp.root,'moved');
  await transferData('backup',data,backup,root);
  await transferData('move',data,moved,root);
  for (const directory of [data,backup,moved]) {
    const reopened=open(directory);
    try {
      const saved=reopened.chatImageFiles({messageId,imageIndex:1});
      assert.ok(Array.isArray(saved));
      const file=saved[0]!.file;
      assert.ok(file.startsWith(join(directory,'attachments')));
      assert.ok(readFileSync(file).equals(bytes));
    } finally {await reopened.close();}
  }
});

test('moving switches the registered home and keeps original records after the new backend starts',async t=>{
  const {root,data,tmp}=fixture(t);
  const app=await startServer(loadConfig(data),new ControlledFactory());
  const id=app.work.companionId;
  await app.close();
  const target=join(tmp.root,'move');
  const note=join('memory','self.md');
  mkdirSync(join(data,'memory'),{recursive:true});
  writeFileSync(join(data,note),'test memory');
  writeFileSync(join(data,'my-private-file.txt'),'personal');
  const backup=join(tmp.root,'copy');
  await transferData('backup',data,backup,root);
  await transferData('move',data,target,root);
  assert.equal(defaultDataDir(root),target);
  const next=await startServer(loadConfig(target),new ControlledFactory());
  try {
    assert.equal(next.work.companionId,id);
    for (const dir of [data,target,backup]) {
      assert.ok(existsSync(join(dir,'work.sqlite')));
      assert.ok(existsSync(join(dir,'focus.sqlite')));
      assert.equal(readFileSync(join(dir,note),'utf8'),'test memory');
      assert.equal(readFileSync(join(dir,'my-private-file.txt'),'utf8'),'personal');
    }
    writeFileSync(join(target,note),'edited in new home');
    assert.equal(readFileSync(join(data,note),'utf8'),'test memory');
  } finally {await next.close();}
  const previous=await startServer(loadConfig(data),new ControlledFactory());
  try { assert.equal(previous.work.companionId,id); }
  finally { await previous.close(); }
});
