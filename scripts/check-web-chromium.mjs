// Separate, disposable browser profile. The normal desktop and its IPC bridge
// are never started. Only fixed public pages may be opened by this check.
import { app, BrowserWindow, session } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sites, contentIssue } from './web-check-sites.mjs';

const home = process.env.MIKU_WEB_CHECK_HOME;
app.setPath('userData',home);
app.disableHardwareAcceleration();
app.on('window-all-closed',()=>{});
app.on('login',event=>event.preventDefault());

async function visit([host,marker]) {
  const partition = 'web-check-' + host;
  const profile = session.fromPartition(partition,{cache:false});
  profile.setPermissionRequestHandler((_wc,_permission,respond)=>respond(false));
  profile.setPermissionCheckHandler(()=>false);
  profile.on('will-download',event=>event.preventDefault());
  const win = new BrowserWindow({show:false,webPreferences:{
    partition, sandbox:true, contextIsolation:true, nodeIntegration:false, backgroundThrottling:false,
  }});
  const page = win.webContents;
  page.setWindowOpenHandler(()=>({action:'deny'}));
  page.setAudioMuted(true);
  const result = {host,status:null,dom:false,loaded:false,assetErrors:0,error:null};
  page.on('did-navigate',(_event,_url,status)=>{ if (status>0) result.status=status; });
  page.once('dom-ready',()=>{result.dom=true;});
  // Count broken scripts and styles separately from main-document failures.
  function assetFailed({resourceType}) {
    if (resourceType === 'stylesheet' || resourceType === 'script') result.assetErrors++;
  }
  profile.webRequest.onErrorOccurred(details=>{
    if (details.error !== 'net::ERR_ABORTED') assetFailed(details);
  });
  profile.webRequest.onCompleted(details=>{ if (details.statusCode>=400) assetFailed(details); });
  const started = performance.now();
  let timer;
  try {
    const limit = new Promise((_,reject)=>{
      timer = setTimeout(()=>reject(Object.assign(new Error(),{code:'ERR_TIMED_OUT'})),35000);
    });
    await Promise.race([page.loadURL('https://'+host+'/'),limit]);
    result.loaded = true;
    const {title,text} = await Promise.race([page.executeJavaScriptInIsolatedWorld(1,[{
      code:'({title:document.title,text:(document.body?.innerText||"").slice(0,8192)})',
    }]),limit]);
    result.error = result.status >= 400 ? 'HTTP ' + result.status :
      contentIssue(marker,title+'\n'+text,title);
    if (!result.error && new URL(page.getURL()).hostname !== host) result.error='页面发生跨站跳转';
  } catch (error) {
    result.error = /^ERR_[A-Z0-9_]{1,48}$/.test(error.code) ? error.code : '浏览器加载失败';
  } finally {
    clearTimeout(timer);
    result.ms = Math.round(performance.now()-started);
    win.destroy();
  }
  return result;
}

app.whenReady().then(async()=>{
  const results = await Promise.all(sites.map(visit));
  writeFileSync(join(home,'chromium.json'),JSON.stringify(results),{flag:'wx'});
  app.exit(0);
}).catch(()=>app.exit(1));
