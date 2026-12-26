import { randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { isIPv4, isIP } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { cancellable, createRouteLookup } from './web-route.js';

const synthetic = (address: string) => isIPv4(address) && /^198\.(18|19)\./.test(address);

// Only ordinary hostnames qualify. Plain HTTP follows system routing but
// never receives a synthetic-address exception.
export function webTarget(raw: unknown, allowHttp = false): URL | undefined {
  if (typeof raw !== 'string') return;
  const url = URL.parse(raw);
  if (!url || (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) || url.port || url.username || url.password) return;
  const host = url.hostname;
  if (isIP(host) || host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(host) ||
      /\.(?:localhost|local|localdomain|internal|lan|home|arpa|corp|invalid|test|onion)$/.test(host)) return;
  return url;
}

async function addresses(host: string) {
  return (await lookup(host, {all:true})).map(entry => entry.address);
}

// UDP connect asks the OS which interface it would route through. No
// datagram is sent. An adapter merely being present is not sufficient.
async function tunnelRoute(address: string) {
  const socket = createSocket('udp4');
  try {
    const source = await new Promise<string>((resolve, reject) => {
      socket.once('error', reject);
      socket.connect(443, address, () => resolve(socket.address().address));
    });
    if (source !== address && synthetic(source) && Object.values(networkInterfaces()).some(entries =>
      entries?.some(entry => !entry.internal && entry.address === source))) return source;
  } finally { socket.close(); }
}

export function blockedAddress(url: URL, error: unknown) {
  const prefix = 'Blocked internal address for ' + url.hostname + ': ';
  if (typeof error !== 'string' || !error.startsWith(prefix)) return;
  const candidate = error.slice(prefix.length).split('. ')[0]!;
  if (synthetic(candidate)) return candidate;
}

// A name resolving to a benchmark IP alone proves nothing. Verify synthetic
// DNS independently, and require both addresses on the same TUN route.
export async function tunnelAddress(url: URL, error: unknown, resolve = addresses, routed = tunnelRoute) {
  const candidate = blockedAddress(url,error);
  if (candidate) return verifyTunnel(url,candidate,resolve,routed);
}

export async function verifyTunnel(url:URL, candidate:string, resolve=addresses, routed=tunnelRoute) {
  if (!synthetic(candidate) || !webTarget(url.href)) return;
  try {
    const source = await routed(candidate);
    if (!source) return;
    const [target, probe] = await Promise.all([resolve(url.hostname), resolve(randomUUID() + '.invalid')]);
    if (target.length !== 1 || target[0] !== candidate || probe.length !== 1 ||
        !synthetic(probe[0]!) || probe[0] === candidate || await routed(probe[0]!) !== source) return;
    return candidate;
  } catch { return; }
}

export type Result = Awaited<ReturnType<ToolDefinition['execute']>>;
type Read = {url:URL; address:string; proxy?:string; params:Record<string,unknown>} | {entry:unknown; params:unknown};
export type Reply = {result: Result; saved?: unknown};

// The plug-in reads SSRF options from one file for its whole lifetime. A
// short-lived thread keeps a single verified address out of all other calls.
async function isolatedRead(directory: string, job: Read, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), 'miku-web-'));
  let thread: Worker | undefined;
  try {
    const policy = 'url' in job ? {
      fetchRouting:{providers:['http']}, fetchContent:{redirects:'same-origin', domainPolicy:{allow:[job.url.hostname]}},
      ssrf:{allowRanges:[job.address + '/32']}, proxy:job.proxy, lockProxy:!!job.proxy,
    } : {};
    await writeFile(join(dir, 'web-search.json'), JSON.stringify({toolActivation:'eager', ...policy}), {flag:'wx', mode:0o600});
    signal?.throwIfAborted();
    const entry = import.meta.url.endsWith('.ts') ? './web-reader.ts' : './web-reader.js';
    const env: Record<string,string> = {PI_CODING_AGENT_DIR:dir, PI_WEB_ACCESS_CACHE_ROOT:process.env.PI_WEB_ACCESS_CACHE_ROOT || directory};
    for (const name of ['SystemRoot','TEMP','TMP','Path','NO_PROXY','NODE_EXTRA_CA_CERTS']) {
      if (process.env[name]) env[name] = process.env[name];
    }
    const worker = thread = new Worker(new URL(entry, import.meta.url), {
      workerData:'url' in job ? {params:job.params} : job, env, execArgv:[],
    });
    return await cancellable(new Promise<Reply>((resolve,reject) => {
      worker.once('message',resolve);
      worker.once('error',reject);
      worker.once('exit',() => reject(new Error('网页读取已结束')));
    }),signal);
  } finally {
    await thread?.terminate();
    await rm(dir,{recursive:true,force:true}).catch(() => {});
  }
}

export const network = { route:createRouteLookup(), tunnel:tunnelAddress, read:isolatedRead };
