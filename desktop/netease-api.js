// Keep the community client's startup cost and diagnostic output (which can contain
// cookies) out of the Electron main process. No HTTP server or general-purpose IPC.
import { Worker, parentPort } from 'node:worker_threads';

if (parentPort) {
  const { default: api } = await import('NeteaseCloudMusicApi');
  parentPort.on('message', async ({ id, method, args }) => {
    try {
      const { body, cookie } = await api[method](args);
      parentPort.postMessage({ id, body, cookie: method === 'login_qr_check' ? cookie : undefined });
    } catch (error) {
      parentPort.postMessage({ id, body: { code: Number(error?.body?.code) || 502 } });
    }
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
  function call(method, args = {}) {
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
  return { call, stop };
}
