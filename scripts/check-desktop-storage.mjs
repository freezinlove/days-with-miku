import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { app, dialog, session } from 'electron';
import { desktopCache } from '../desktop/cache.js';
import { request } from '../dist/client.js';

// Build a real pre-restart copy under an isolated Windows profile. Never
// register a test directory in the user's installation, even on failure.
export function prepareStorage(profile) {
  assert.equal(process.platform,'win32');
  assert.equal(app.getPath('userData'),join(profile,'desktop'));
  process.env.LOCALAPPDATA=join(profile,'local');
  process.env.APPDATA=join(profile,'roaming');
  delete process.env.MIKU_HOME;
  delete process.env.PI_WEB_ACCESS_CACHE_ROOT;
  const script = `
    import {join} from 'node:path';
    import {writeFileSync} from 'node:fs';
    import {userDataDir,loadConfig} from './dist/config.js';
    import {transferData} from './dist/data-transfer.js';
    import {startServer} from './dist/server.js';
    const profile = process.argv[1];
    if(userDataDir()!==join(profile,'local','Days with Miku')) throw Error('Unexpected profile');
    const config=loadConfig();
    const app=await startServer(config);
    await app.close();
    writeFileSync(join(config.dataDir,'personal.txt'),'keep');
    writeFileSync(join(config.dataDir,'persona.md'),'fixture');
    await transferData('move',config.dataDir,join(profile,'state'));
  `;
  execFileSync(process.execPath,['--input-type=module','-e',script,profile],{windowsHide:true,
    env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});
}

export async function checkStorage(window,profile,capture) {
  const data=join(profile,'state'), fixed=join(profile,'local','Days with Miku');
  const original=join(fixed,'Data'), page=window.webContents;
  const read=code=>page.executeJavaScript(code,true);
  const click=selector=>read('document.querySelector('+JSON.stringify(selector)+').click()');
  const until=async check=>{
    for(let i=0;i<280;i++){
      if (await check()) return;
      await wait(100);
    }
    throw Error('等待存储操作超时 '+check.toString()+' '+await read("document.querySelector('.cache-settings [data-note]')?.textContent"));
  };
  assert.equal(readFileSync(join(fixed,'data-directory'),'utf8').trim(),data);
  assert.ok(existsSync(join(original,'work.sqlite')) && existsSync(join(original,'focus.sqlite')));
  assert.equal(readFileSync(join(original,'personal.txt'),'utf8'),'keep');
  assert.equal(readFileSync(join(data,'persona.md'),'utf8'),'fixture');
  assert.equal(readFileSync(join(original,'persona.md'),'utf8'),'fixture');
  const connected = await request(data,'/health');
  const draft = await read(`(async()=>{
    const canvas=document.createElement('canvas');
    return miku.files.paste(Uint8Array.from(atob(canvas.toDataURL().split(',')[1]),c=>c.charCodeAt(0)));
  })()`);
  assert.ok(existsSync(draft));
  const cache=join(fixed,'Cache'), dir=join(cache,'web','web-search-cache');
  mkdirSync(dir,{recursive:true});
  const sample=join(dir,'sample.json'), keep=join(dir,'keep.txt');
  const payload=JSON.stringify({id:'sample',type:'fetch',timestamp:Date.now(),urls:[]});
  writeFileSync(sample,payload);
  writeFileSync(keep,'keep');
  const cookie={url:'https://storage.invalid',name:'preserve',value:'yes'};
  await session.defaultSession.cookies.set(cookie);
  await read("localStorage.setItem('storage-fixture','keep')");
  await click('[data-open=settings]');
  await until(()=>read("!!document.querySelector('[data-page=data]')"));
  await click('[data-page=data]');
  await until(()=>read("document.querySelector('[data-cache=clear]')?.disabled===false"));
  await wait(350);
  await capture('storage-before');
  await click('[data-cache=clear]');
  await until(()=>read("document.querySelector('.cache-settings [data-note]').textContent.includes('释放')"));
  assert.ok(!existsSync(sample) && existsSync(keep) && existsSync(draft));
  const updaterDir=join(profile,'mock-updater');
  mkdirSync(updaterDir);
  const base=join(updaterDir,'installer.exe');
  const sampleExe=Buffer.concat([Buffer.from('MZ NullsoftInst'),Buffer.from('Days with Miku','utf16le')]);
  writeFileSync(base,sampleExe);
  let idle=true;
  const controller=desktopCache(data,{cacheDir:updaterDir,canClearCache:()=>idle},()=>window);
  const ask=dialog.showMessageBox;
  try {
    dialog.showMessageBox=async()=>({response:0});
    await controller.action('update');
    assert.ok(existsSync(base));
    dialog.showMessageBox=async()=>{idle=false;return {response:1};};
    await assert.rejects(controller.action('update'),/正在更新/);
    assert.ok(existsSync(base));
    idle=true;
    dialog.showMessageBox=async()=>({response:1});
    assert.equal((await controller.action('update')).released,sampleExe.length);
    assert.ok(!existsSync(base));
  } finally {dialog.showMessageBox=ask;}
  assert.equal(await read("localStorage.getItem('storage-fixture')"),'keep');
  assert.equal((await session.defaultSession.cookies.get({name:'preserve'}))[0]?.value,'yes');
  const parent=join(profile,'other');
  mkdirSync(parent);
  writeFileSync(sample,payload);
  const picker=dialog.showOpenDialog;
  const path=()=>read("document.querySelector('#cache-folder')?.value");
  try {
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[parent]});
    await click('[data-cache=choose]');
    await until(async()=>await path()===join(parent,'Days with Miku','Cache'));
    assert.ok(!existsSync(sample) && existsSync(keep));
    assert.equal((await request(data,'/health')).companionId,connected.companionId);
    assert.ok(existsSync(draft));
    await capture('storage-custom');
    window.setContentSize(960,600);
    page.setZoomFactor(1.25);
    await wait(500);
    await read("document.querySelector('.cache-settings').scrollIntoView({block:'end'})");
    assert.ok(await read("['.set .pg','.cache-settings','.settings-path'].every(s=>{const el=document.querySelector(s);return el.scrollWidth<=el.clientWidth+1})"));
    await capture('storage-narrow');
    await click('[data-cache=reset]');
    await until(async()=>await path()===cache);
    assert.equal((await request(data,'/health')).companionId,connected.companionId);
    assert.equal(readFileSync(join(data,'persona.md'),'utf8'),'fixture');
    assert.ok(existsSync(join(original,'work.sqlite')) && existsSync(join(original,'focus.sqlite')));
    assert.equal(readFileSync(join(original,'persona.md'),'utf8'),'fixture');
    console.log('存储验收通过，迁移和重启保留原件，缓存清理、个人文件、登录、偏好、换盘与恢复、窄屏缩放均正常');
  } finally {dialog.showOpenDialog=picker;}
}
