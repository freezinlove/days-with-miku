import { spawn } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { BlockList, isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cancellable } from './web-route.js';
import { network, verifyTunnel, webTarget } from './web-network.js';

export type Picture = {url:string; label?:string; context?:string; width?:number; height?:number};
export type Region = {x:number;y:number;width:number;height:number};
export type Visual = {view:'images'|'screenshot'; region?:Region; assets?:string[]};
export type Rendered = { title:string; text:string; links:string; truncated:boolean; status:number; images?:Picture[]; screenshot?:string } |
  {error:string; status?:number};

const reserved = new BlockList();
for (const range of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
  '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16',
  '198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3','2001::/23','2001:db8::/32','2002::/16']) {
  const [address,bits] = range.split('/');
  reserved.addSubnet(address!,Number(bits),range.includes(':')?'ipv6':'ipv4');
}

// The initial HTTP check must already have accepted this hostname. Check
// fresh DNS as well, then pin the direct browser connection for the whole read.
export function renderAddress(answers:string[], verified?:string) {
  if (verified) return answers.length===1 && answers[0]===verified && /^198\.(18|19)\./.test(verified) &&
    isIP(verified)===4 ? verified : undefined;
  for (const address of answers) {
    const version = isIP(address);
    if (!version || (version===6 && !/^[23]/.test(address)) || reserved.check(address,version===6?'ipv6':'ipv4')) return;
  }
  return answers.find(a=>isIP(a)===4) ?? answers[0];
}

const entry = fileURLToPath(new URL('../../desktop/entry.js',import.meta.url));

// Permit only passive resources declared in the page, on a verified address
// and the same system route. External scripts and API calls stay blocked.
async function pin(url:URL,signal:AbortSignal,verified?:string) {
  const answers = await cancellable(lookup(url.hostname,{all:true}),signal);
  if (!verified && answers.length===1)
    verified = await cancellable(verifyTunnel(url,answers[0]!.address),signal);
  const address = renderAddress(answers.map(a=>a.address),verified);
  if (address) return 'MAP '+url.hostname+' '+(isIP(address)===6 ? '['+address+']' : address);
}

export async function renderPage(url:URL, proxy?:string, verified?:string, signal?:AbortSignal, visual?:Visual, routeFor=network.route):Promise<Rendered> {
  signal?.throwIfAborted();
  if (!webTarget(url.href)) return {error:'blocked'};
  const stop = AbortSignal.timeout(20000);
  const active = signal ? AbortSignal.any([stop,signal]) : stop;
  const main = await pin(url,active,verified);
  if (!main) return {error:'blocked'};
  const rules = [main], origins:string[]=[];
  if (visual?.view==='screenshot') await Promise.all((visual.assets??[]).slice(0,12).map(async origin=>{
    const asset = webTarget(origin);
    if (!asset || asset.origin===url.origin) return;
    const route = await routeFor(asset,active);
    if (route.kind==='unknown' || (route.kind==='proxy'?route.url:undefined)!==proxy) return;
    const rule = await pin(asset,active).catch(()=>undefined);
    if (rule) { rules.push(rule); origins.push(asset.origin); }
  }));
  // Installed backends are already running the app binary in Node mode.
  // A source checkout can also start the same reader without an open desktop.
  let executable:string;
  try { executable = process.versions.electron ? process.execPath : createRequire(import.meta.url)('electron'); }
  catch { return {error:'unavailable'}; }
  const home = await mkdtemp(join(tmpdir(),'miku-reader-'));
  try {
    active.throwIfAborted();
    const env:NodeJS.ProcessEnv = {MIKU_WEB_READER:home, HOME:home};
    for (const name of ['SystemRoot','windir','TEMP','TMP','Path','LOCALAPPDATA','APPDATA','USERPROFILE']) {
      if (process.env[name]) env[name] = process.env[name];
    }
    const args = ['--miku-web-reader','--user-data-dir='+home,'--host-resolver-rules='+rules.join(',')];
    // Electron patches fork() to force Node mode. Spawn the GUI runtime
    // explicitly, with a private IPC channel and no inherited Node flags.
    const child = spawn(executable,[entry,...args],{env,cwd:home,windowsHide:true,
      stdio:['ignore','ignore','ignore','ipc']});
    let result:Rendered = {error:'unavailable'};
    const exited = new Promise<void>(done=>{
      child.once('error',()=>done());
      child.once('exit',()=>done());
    });
    child.once('message',(reply:Rendered)=>{result=reply;});
    try {
      child.send({url:url.href,proxy,view:visual?.view,region:visual?.region,origins});
      await cancellable(exited,active);
      return result;
    } finally {
      if (child.exitCode===null && child.signalCode===null) child.kill();
      await exited;
    }
  } finally {
    await rm(home,{recursive:true,force:true,maxRetries:4}).catch(()=>{});
  }
}
