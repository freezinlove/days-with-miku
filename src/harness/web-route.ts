import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export type Route = { kind:'direct' } | { kind:'proxy'; url:string } | { kind:'unknown' };
const unknown: Route = {kind:'unknown'};

// One explicit answer per origin. An empty reply, unsupported proxy or process
// failure must never become an implicit permission to connect directly.
export function parseRoute(value: string): Route {
  if (value === 'DIRECT') return {kind:'direct'};
  if (!/^https?:\/\/[^\s/@?#\\]+\/?$/i.test(value)) return unknown;
  const proxy = URL.parse(value);
  return proxy ? {kind:'proxy', url:proxy.origin} : unknown;
}

// The backend can outlive Electron. Only origins travel on stdin; neither a
// URL nor a proxy credential is part of a shell command or diagnostic.
const query = String.raw`
$ErrorActionPreference = 'Stop'
$policy = [Net.WebRequest]::GetSystemWebProxy()
while ($line = [Console]::ReadLine()) {
  try {
    $u = [Uri]$line
    $p = $policy.GetProxy($u)
    if ($p -eq $u) { [Console]::WriteLine('DIRECT') }
    elseif ($p -and !$p.UserInfo) { [Console]::WriteLine($p.AbsoluteUri) }
    else { [Console]::WriteLine('UNKNOWN') }
  } catch { [Console]::WriteLine('UNKNOWN') }
}
`;

async function windowsRoutes(origins: string[], signal: AbortSignal): Promise<Route[]> {
  if (process.platform !== 'win32') return origins.map(()=>({kind:'direct'}));
  if (!process.env.SystemRoot) return [];
  const exe = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  return new Promise(resolve => {
    const child = execFile(exe, ['-NoLogo','-NoProfile','-NonInteractive','-Command',query],
      {windowsHide:true, timeout:4000, signal}, (error, out) => {
        const lines = out.trimEnd().split(/\r?\n/);
        resolve(error || lines.length !== origins.length ? [] : lines.map(parseRoute));
      });
    child.stdin?.on('error', () => {}).end(origins.join('\n') + '\n');
  });
}

// Batch simultaneous sites in one Windows query. No completed routes are
// cached. One cancelled caller leaves immediately without cancelling peers.
export function createRouteLookup(resolve = windowsRoutes) {
  type Batch = { controller:AbortController; consumers:number; replies:Map<string,(route:Route)=>void> };
  const pending = new Map<string,{batch:Batch; reply:Promise<Route>}>();
  let next: Batch | undefined;
  async function flush(batch: Batch) {
    if (next === batch) next = undefined;
    const origins = [...batch.replies.keys()];
    const {signal} = batch.controller;
    let routes: Route[] = [];
    try {
      if (!signal.aborted) routes = await resolve(origins,signal);
    } catch { /* An unavailable system policy is not a DIRECT answer. */ }
    origins.forEach((origin,index) => {
      if (pending.get(origin)?.batch === batch) pending.delete(origin);
      batch.replies.get(origin)!(routes.length === origins.length ? routes[index]! : unknown);
    });
  }
  return async ({origin}: URL, signal?: AbortSignal): Promise<Route> => {
    signal?.throwIfAborted();
    let lookup = pending.get(origin);
    if (!lookup || lookup.batch.controller.signal.aborted) {
      if (!next || next.controller.signal.aborted) {
        next = {controller:new AbortController(), consumers:0, replies:new Map()};
        setImmediate(flush,next);
      }
      const batch = next;
      const reply = new Promise<Route>(done => batch.replies.set(origin,done));
      lookup = {batch,reply};
      pending.set(origin,lookup);
    }
    const {batch,reply} = lookup;
    batch.consumers++;
    try {
      return await cancellable(reply,signal);
    } finally {
      if (--batch.consumers === 0 && pending.get(origin)?.batch === batch) batch.controller.abort();
    }
  };
}

export function cancellable<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve,reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort',abort,{once:true});
    work.then(resolve,reject).finally(() => signal.removeEventListener('abort',abort));
  });
}

type SiteLookup = ReturnType<typeof createRouteLookup>;
export type WebConfig = {
  proxy?:string; lockProxy?:boolean; ssrf?:unknown; fetchRouting?:unknown; customFetchProviders?:unknown;
  fetchContent?:unknown; fetch?:{defaultMode?:string; allowedModes?:string[]}; image?:{enabled?:boolean};
  toolNames?:Record<string,string>; searchRouting?:{providers?:string[];useCurrentModel?:boolean};
  webSearch?:{allowedProviders?:string[]};
  provider?:string|string[]; searchProvider?:string|string[]; exaApiKey?:unknown; exaBaseUrl?:string; searxngBaseUrl?:string;
  customSearchProviders?:Record<string,{url?:string}>;
};

export function webConfig(directory:string):WebConfig {
  try {
    const value=JSON.parse(readFileSync(join(directory,'web-search.json'),'utf8'));
    if (!value || Array.isArray(value) || typeof value!=='object') throw Error('联网配置无效');
    return value;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code==='ENOENT') return {};
    throw Error('联网配置无效');
  }
}

// Match the plug-in's host/suffix exceptions. It strips port qualifiers,
// so don't send a request if that would broaden a user's exception.
function bypass(url:URL,list:string) {
  let ambiguous=false;
  for (const entry of list.toLowerCase().split(/[,\s]+/)) {
    if (!entry) continue;
    if (entry==='*') return true;
    const [,host,port]=entry.match(/^(.+?)(?::(\d+))?$/) ?? [];
    if (!host) continue;
    const suffix=host.replace(/^\*\./,'.');
    if (url.hostname!==suffix && !url.hostname.endsWith(suffix.startsWith('.')?suffix:'.'+suffix)) continue;
    if (!port || port===(url.port || (url.protocol==='https:'?'443':'80'))) return true;
    ambiguous=true;
  }
  return ambiguous ? undefined : false;
}

// Resolve afresh per tool invocation. Only the application can supply proxy
// arguments to the extension. Credentials in user configuration stay there.
export function routePolicy(config:WebConfig,system:SiteLookup,env=process.env) {
  const explicit=config.proxy!==undefined;
  const fixed=typeof config.proxy==='string' && config.proxy.trim() ? parseRoute(config.proxy.trim()) : undefined;
  const invalid=(config.lockProxy && !fixed) || (explicit && typeof config.proxy!=='string') || fixed?.kind==='direct';
  const nativeOnly=fixed?.kind==='unknown';
  const restricted=invalid || nativeOnly || config.ssrf!==undefined || config.fetchContent!==undefined ||
    config.fetchRouting!==undefined || config.customFetchProviders!==undefined || config.image?.enabled===false ||
    !!config.fetch?.allowedModes && !config.fetch.allowedModes.includes('raw');
  const route:SiteLookup=async(url,signal)=>{
    signal?.throwIfAborted();
    if (invalid) return unknown;
    const except=bypass(url,env.NO_PROXY || env.no_proxy || '');
    if (except===undefined) return unknown;
    if (except) return {kind:'direct'};
    if (explicit) return fixed || {kind:'direct'};
    const http=env.HTTP_PROXY || env.http_proxy;
    const proxy=(url.protocol==='https:' ? env.HTTPS_PROXY || env.https_proxy : undefined)
      || http || env.ALL_PROXY || env.all_proxy;
    if (proxy) {
      const selected=parseRoute(proxy.trim());
      return selected.kind==='proxy' ? selected : unknown;
    }
    return system(url,signal);
  };
  return {route,restricted,nativeOnly,explicit,invalid};
}

// Match the destinations used by the two bundled plugin versions. Custom
// endpoints are resolved from the same user configuration, never the model.
const searchHosts:Record<string,string>={
  'parallel-mcp':'search.parallel.ai', brave:'api.search.brave.com', tavily:'api.tavily.com',
  parallel:'api.parallel.ai', duckduckgo:'html.duckduckgo.com',
  serper:'google.serper.dev', serpapi:'serpapi.com', serply:'api.serply.io', searchapi:'www.searchapi.io',
  serpbase:'api.serpbase.dev', autom:'api.autom.dev', cloro:'api.cloro.dev', xcrawl:'run.xcrawl.com',
  serpdive:'api.serpdive.com', search1api:'api.search1api.com', outcrawl:'api.outcrawl.ai',
  sofya:'sofya.co', specstream:'api.specstream.ai', brightdata:'api.brightdata.com',
};

function searchEndpoint(config:WebConfig,name:string) {
  if (name==='exa') return config.exaApiKey || process.env.EXA_API_KEY ?
    config.exaBaseUrl || process.env.EXA_BASE_URL || 'https://api.exa.ai' : 'https://mcp.exa.ai/mcp';
  if (name==='searxng') return config.searxngBaseUrl || process.env.SEARXNG_BASE_URL;
  if (Object.hasOwn(searchHosts,name)) return 'https://'+searchHosts[name];
  return config.customSearchProviders?.[name]?.url;
}

// A native invocation has just one proxy. Only let the plugin choose among
// providers when they have the same route. Unbounded auto discovery (e.g.
// a config with only UI options) needs one concrete provider before lookup.
export function searchPlan(config:WebConfig,provider:unknown) {
  const request=Array.isArray(provider)?provider.map(String):typeof provider==='string'?provider.trim().toLowerCase():'';
  const selected=request && request!=='auto'?request:config.searchProvider ?? config.provider;
  const chain=selected===undefined ? config.searchRouting : undefined;
  if (chain?.useCurrentModel) return;
  let names=selected && selected!=='auto' ? (Array.isArray(selected)?selected:selected.split(',')) : chain?.providers;
  let pin:string|undefined;
  if (!names?.length) {
    const allowed=config.webSearch?.allowedProviders;
    pin=allowed?.[0] || (searchEndpoint(config,'searxng')?'searxng':'exa');
    names=[pin];
  }
  const targets:URL[]=[];
  for (const value of names) {
    const address=searchEndpoint(config,value.trim().toLowerCase());
    const url=address && URL.parse(address);
    if (!url || !['https:','http:'].includes(url.protocol)) return;
    targets.push(url);
  }
  return {targets,pin,primary:chain ? names[0] : undefined};
}
