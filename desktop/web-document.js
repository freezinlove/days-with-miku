import { BrowserWindow, session } from 'electron';
import { fileURLToPath } from 'node:url';
import { imageMime, maxWebImageBytes } from '../dist/images.js';

const preload = fileURLToPath(new URL('./web-observer.cjs',import.meta.url));
const types = new Set(['mainFrame','script','stylesheet','xhr']);
const assets = new Set(['image','font','stylesheet']);

// The web plugin only exposes a resized thumbnail. Read explicit image URLs
// once in the same isolated session, before any decoding or JPEG conversion.
async function originalImage(profile,url) {
  const response=await profile.fetch(url,{credentials:'omit',cache:'no-store'});
  const mimeType=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase().replace(/^image\/jpg$/,'image/jpeg');
  const tooLarge=Number(response.headers.get('content-length'))>maxWebImageBytes;
  if (!response.ok || !response.body || !imageMime.test(mimeType) || tooLarge) {
    await response.body?.cancel();
    return {error:!response.ok?'http':tooLarge?'image-size':'image',status:response.ok?undefined:response.status};
  }
  const parts=[];
  let total=0;
  for await (const part of response.body) {
    if ((total+=part.length)>maxWebImageBytes) return {error:'image-size'};
    parts.push(part);
  }
  return {title:'',text:'',links:'',truncated:false,status:response.status,
    original:{type:'image',mimeType,data:Buffer.concat(parts,total).toString('base64')}};
}

export async function readDocument({url,proxy,view='text',region,origins=[]}) {
  const site = new URL(url);
  const visual = view==='screenshot';
  const allowed = (target,type)=>{
    const u = URL.parse(target);
    if (!u || u.protocol!=='https:' || u.port || u.username || u.password) return false;
    if (view==='original') return u.origin===site.origin;
    if (visual && assets.has(type) && origins.includes(u.origin)) return true;
    return u.origin===site.origin && (!type || types.has(type) || (visual && assets.has(type)));
  };
  if (!allowed(url)) return {error:'blocked'};
  const profile = session.fromPartition('miku-web-reader',{cache:false});
  await profile.setProxy(proxy ? {mode:'fixed_servers',proxyRules:proxy} : {mode:'direct'});
  profile.setPermissionRequestHandler((_wc,_permission,respond)=>respond(false));
  profile.setPermissionCheckHandler(()=>false);
  profile.on('will-download',event=>event.preventDefault());
  profile.webRequest.onBeforeRequest((request,done)=>{
    done({cancel:request.method!=='GET' || !allowed(request.url,request.resourceType)});
  });
  if (view==='original') return originalImage(profile,url);
  const cdn=visual ? origins.join(' ') : '';
  const policy = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' "+cdn+"; " +
    "connect-src 'self'; base-uri 'self'; form-action 'none'; worker-src 'none'; frame-src 'none'"+
    (visual ? "; img-src 'self' data: "+cdn+"; font-src 'self' data: "+cdn : '');
  profile.webRequest.onHeadersReceived((request,done)=>{
    if (request.resourceType !== 'mainFrame') return done({});
    const headers = request.responseHeaders || {};
    const csp = Object.keys(headers).find(k=>k.toLowerCase()==='content-security-policy') || 'Content-Security-Policy';
    headers[csp] = [...(headers[csp] || []),policy];
    done({responseHeaders:headers});
  });
  const win = new BrowserWindow({show:false,width:1280,height:800,useContentSize:true,webPreferences:{
    session:profile, sandbox:true, contextIsolation:true, nodeIntegration:false,preload,
    additionalArguments:['--miku-view='+view], webSecurity:true, backgroundThrottling:false, images:visual, webgl:false,
  }});
  const page = win.webContents;
  page.setAudioMuted(true);
  page.setWindowOpenHandler(()=>({action:'deny'}));
  let status = 0;
  try {
    // executeJavaScript waits for did-stop-loading. The isolated preload can
    // instead observe usable content while unrelated resources are pending.
    const snapshot=await new Promise((resolve,reject)=>{
      page.on('did-navigate',(_event,_url,code)=>{
        status=code;
        if (status<200 || status>=300) resolve({error:'http',status});
      });
      for (const event of ['will-navigate','will-redirect']) page.on(event,e=>{
        if (!allowed(e.url)) { e.preventDefault(); resolve({error:'blocked'}); }
      });
      page.on('render-process-gone',()=>resolve({error:'render'}));
      page.on('preload-error',()=>resolve({error:'render'}));
      page.ipc.on('reader:snapshot',(event,doc)=>{
        if (event.senderFrame===page.mainFrame && allowed(page.getURL()) && status>=200 && status<300)
          resolve({...doc,status});
      });
      page.loadURL(url).catch(reject);
    });
    if (snapshot.error || !visual) return snapshot;
    const frame=page.mainFrame;
    const capture=await page.capturePage(region,{stayHidden:true});
    if (frame!==page.mainFrame || !allowed(page.getURL()) || capture.isEmpty()) return {error:'render'};
    const size=capture.getSize();
    const image=size.width>1600 ? capture.resize({width:1600}) : capture;
    return {title:snapshot.title,status,text:'',links:'',truncated:false,screenshot:image.toPNG().toString('base64')};
  } finally {
    win.destroy();
  }
}
