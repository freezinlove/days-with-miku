// Keep the pinned SDK and its diagnostic output (which can contain cookies)
// in a dedicated worker. No HTTP server or general-purpose IPC.
import { Worker, parentPort } from 'node:worker_threads';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Agent, request } from 'node:https';
import { networkKind } from './music-stream.js';
import { createRequire } from 'node:module';

export function playbackStatus(value) {
  if (typeof value === 'string' && /^-?\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) ? value : 502;
}

if (parentPort) {
  const {default:api} = await import('NeteaseCloudMusicApi');
  // Keep the SDK's full web session, headers and network route. Its default
  // transport creates an agent per request. Keep playlist detail connections
  // separate from playback so a large import never queues a song request.
  const axios = createRequire(import.meta.resolve('NeteaseCloudMusicApi'))('axios').default;
  const agent = new Agent({keepAlive:true});
  const details = new Agent({keepAlive:true,maxSockets:2});
  const requests = new AsyncLocalStorage();
  const running = new Map();
  axios.interceptors.request.use(config => {
    const job = requests.getStore();
    if (!job) return config;
    config.signal = job.controller.signal;
    config.httpsAgent = job.playback ? agent : details;
    if (job.playback) {
      config.maxRedirects = 0;
      config.validateStatus = () => true;
    }
    return config;
  });
  axios.interceptors.response.use(response => {
    if (requests.getStore()?.playback) {
      // Only the SDK's JSON 301/302 means an expired account. An HTTP
      // redirect must neither carry our cookies elsewhere nor sign us out.
      const code = response.status === 200 ? playbackStatus(response.data?.code) :
        [401,403,429,504].includes(response.status) ? response.status : 502;
      if (code !== 200) response.data = {code};
    }
    return response;
  },error=>{
    const job=requests.getStore();
    if (job) job.kind=networkKind(error);
    throw error;
  });
  parentPort.on('message', async ({ id, method, args }) => {
    if (method === 'cancel') return running.get(id)?.controller.abort();
    if (method === 'preconnect') {
      // A header-only request warms the SDK's own pool without cookies.
      // After a network change retire idle sockets only, leaving active requests alone.
      const idle = Object.values(agent.freeSockets).flat();
      if (args?.recovered) {
        for (const socket of [...idle,...Object.values(details.freeSockets).flat()]) socket.destroy();
      }
      if (![...running.values()].some(job=>job.playback) && !idle.some(socket=>!socket.destroyed)) {
        const probe=request('https://music.163.com/robots.txt',{method:'HEAD',agent,signal:AbortSignal.timeout(8000)},r=>r.resume());
        probe.on('error',()=>{});
        probe.end();
      }
      return parentPort.postMessage({id});
    }
    if (method === 'warmup') return parentPort.postMessage({id});
    try {
      if (['song_url_v1','playlist_detail','song_detail'].includes(method)) {
        const job = {controller:new AbortController(),playback:method==='song_url_v1'};
        running.set(id,job);
        const {body} = await requests.run(job,()=>api[method](args));
        parentPort.postMessage({id,body});
      } else {
        const {body,cookie} = await api[method](args);
        parentPort.postMessage({id,body,cookie:method === 'login_qr_check' ? cookie : undefined});
      }
    } catch (error) {
      parentPort.postMessage({ id, body: { code: Number(error?.body?.code) || 502, kind:running.get(id)?.kind } });
    } finally { running.delete(id); }
  });
}

export function neteaseApi() {
  const pending = new Map();
  let worker, next = 0;
  function stop() {
    const old = worker;
    worker = undefined;
    if (old) void old.terminate();
    for (const done of pending.values()) done({ body: { code: 502 } });
    pending.clear();
  }
  function call(method, args, signal) {
    signal?.throwIfAborted();
    if (!worker) {
      const thread = worker = new Worker(new URL(import.meta.url), { stdout: true, stderr: true });
      thread.stdout.resume();
      thread.stderr.resume();
      thread.on('message', reply => pending.get(reply.id)?.(reply));
      thread.on('error', () => { if (worker === thread) stop(); });
      thread.on('exit', () => { if (worker === thread) stop(); });
    }
    const id = ++next;
    return new Promise((resolve,reject) => {
      function finish(result) {
        clearTimeout(timer);
        signal?.removeEventListener('abort',abort);
        pending.delete(id);
        if (signal?.aborted) reject(signal.reason);
        else resolve(result);
      }
      function abort() {
        worker?.postMessage({id,method:'cancel'});
        finish({body:{code:504}});
      }
      const timer = setTimeout(() => {
        abort();
        if (!pending.size) stop();
      }, 25000);
      pending.set(id, finish);
      signal?.addEventListener('abort',abort,{once:true});
      worker.postMessage({ id, method, args });
    });
  }
  return { call, stop, warmup:()=>call('warmup'), preconnect:recovered=>call('preconnect',{recovered}) };
}
