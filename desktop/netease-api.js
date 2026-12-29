// Keep the community client's startup cost and diagnostic output (which can contain
// cookies) out of the Electron main process. No HTTP server or general-purpose IPC.
import { Worker, parentPort } from 'node:worker_threads';

if (parentPort) {
  // Only load the SDK's request builder on the playback path. Login and
  // playlist calls still use the complete, pinned client in this worker.
  const { default: songUrl } = await import('NeteaseCloudMusicApi/module/song_url_v1.js');
  const { default: crypto } = await import('NeteaseCloudMusicApi/util/crypto.js');
  parentPort.on('message', async ({ id, method, args }) => {
    try {
      if (method === 'warmup') return parentPort.postMessage({id});
      if (method === 'song_url_v1') {
        const csrf = /(?:^|;\s*)__csrf=([^;]*)/.exec(args.cookie)?.[1] || '';
        const form = songUrl(args, (_, data) => crypto.weapi({...data, e_r:false, csrf_token:csrf}));
        return parentPort.postMessage({id, form:new URLSearchParams(form).toString()});
      }
      const { default: api } = await import('NeteaseCloudMusicApi');
      const { body, cookie } = await api[method](args);
      parentPort.postMessage({ id, body, cookie: method === 'login_qr_check' ? cookie : undefined });
    } catch (error) {
      parentPort.postMessage({ id, body: { code: Number(error?.body?.code) || 502 } });
    }
  });
}

export function neteaseApi(request) {
  const pending = new Map();
  let worker, next = 0;
  function stop() {
    const old = worker;
    worker = undefined;
    if (old) void old.terminate();
    for (const done of pending.values()) done({ body: { code: 502 } });
    pending.clear();
  }
  function dispatch(method, args) {
    if (!worker) {
      const thread = worker = new Worker(new URL(import.meta.url), { stdout: true, stderr: true });
      thread.stdout.resume();
      thread.stderr.resume();
      thread.on('message', reply => pending.get(reply.id)?.(reply));
      thread.on('error', () => { if (worker === thread) stop(); });
      thread.on('exit', () => { if (worker === thread) stop(); });
    }
    const id = ++next;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        pending.get(id)?.({ body:{ code:504 } });
        if (!pending.size) stop();
      }, 25000);
      pending.set(id, result => { clearTimeout(timer); pending.delete(id); resolve(result); });
      worker.postMessage({ id, method, args });
    });
  }
  // The SDK normally creates a fresh HTTPS agent per call. Keep the form
  // generation isolated, but reuse Chromium connections and proxy selection.
  async function call(method, args = {}, signal) {
    signal?.throwIfAborted();
    const reply = await dispatch(method,args);
    if (!reply.form) return reply;
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(15000);
    try {
      const response = await request('https://music.163.com/weapi/song/enhance/player/url/v1', {
        method:'POST', credentials:'omit', redirect:'error', cache:'no-store',
        headers:{Cookie:args.cookie, Referer:'https://music.163.com/',
          'Content-Type':'application/x-www-form-urlencoded'},
        body:reply.form, signal:signal ? AbortSignal.any([timeout,signal]) : timeout,
      });
      if (response.ok) {
        const body = await response.json();
        // The SDK normalizes the top-level status before its callers inspect it.
        if (typeof body?.code === 'string' && /^-?\d+$/.test(body.code)) body.code = Number(body.code);
        return Number.isSafeInteger(body?.code) ? {body} : {body:{code:502}};
      }
      await response.body?.cancel();
      return {body:{code:response.status}};
    } catch {
      signal?.throwIfAborted();
      return {body:{code:timeout.aborted ? 504 : 502}};
    }
  }
  return { call, stop, warmup:() => dispatch('warmup') };
}
