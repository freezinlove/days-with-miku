import { execFile } from 'node:child_process';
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
  if (process.platform !== 'win32' || !process.env.SystemRoot) return [];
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
