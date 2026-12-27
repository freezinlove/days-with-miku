import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const interval = 6 * 60 * 60 * 1000;
const downloadIdleMs = 30_000;
const stable = /^\d+\.\d+\.\d+$/;
const newer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0;
const filename = version => 'Days-with-Miku-Setup-' + version + '-x64.exe';
export const mirrorUrl = 'https://cnb.cool/freezinlove/days-with-miku/-/releases/download/stable/';

// Each probe owns its NSIS client. A timed-out feed can finish late without
// replacing the manifest used by a different check or an in-flight download.
async function probe(source, current) {
  let timer;
  try {
    const client = source();
    client.autoDownload = false;
    client.autoInstallOnAppQuit = false;
    client.disableWebInstaller = true;
    client.allowPrerelease = false;
    client.allowDowngrade = false;
    client.logger = null;
    const timeout = new Promise(resolve => { timer = setTimeout(resolve, 5000); });
    const result = await Promise.race([client.checkForUpdates(), timeout]);
    if (!result) return;
    const { version, files, packages } = result.updateInfo;
    if (typeof version !== 'string' || !stable.test(version) || packages || files?.length !== 1 ||
        files[0].url !== filename(version) || !/^[A-Za-z0-9+/]{86}==$/.test(files[0].sha512)) return;
    if (!result.isUpdateAvailable) return { version, source };
    if (!newer(version, current)) return;
    return { source, client, version, hash: files[0].sha512, token: result.cancellationToken };
  } catch { return; }
  finally { clearTimeout(timer); }
}

function networkFailure(error) {
  if (/^(ECONNRESET|ECONNREFUSED|ECONNABORTED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|EHOSTUNREACH|ENETUNREACH|ENETDOWN|HTTP_ERROR_\d+)$/.test(error?.code)) return true;
  const message = error?.message ?? '';
  return /net::ERR_(?:EMPTY_RESPONSE|CONNECTION_|NETWORK_|INTERNET_|NAME_|TIMED_OUT|HTTP|PROXY_|ADDRESS_|TUNNEL_|CONTENT_LENGTH_MISMATCH|INCOMPLETE_CHUNKED_ENCODING|DNS_|QUIC_)/i.test(message) ||
    /^(?:Cannot download .*status \d+|Request timed out|(?:request|response) has been aborted by the server)/i.test(message);
}

// Electron's updater has a per-client executor. Its socket timeout doesn't fire
// on Electron net requests, and stalled range requests don't poll the token.
// Watch only actual requests, never time spent copying local blocks or hashing.
function watchDownload(client, token) {
  const executor = client.httpExecutor;
  const original = executor.addErrorAndTimeoutHandlers;
  let timedOut = false, clearRequest;
  executor.addErrorAndTimeoutHandlers = function (request, reject, timeout) {
    original.call(this, request, reject, timeout);
    clearRequest?.();
    let lastActivity = Date.now();
    let timer = setTimeout(checkIdle, downloadIdleMs);
    function checkIdle() {
      const idle = Math.max(0, Date.now() - lastActivity);
      if (idle < downloadIdleMs) {
        timer = setTimeout(checkIdle, downloadIdleMs - idle);
        return;
      }
      timedOut = true;
      token.cancel();
    }
    function done() {
      clearTimeout(timer);
      token.off('cancel', abort);
    }
    function abort() {
      done();
      request.abort();
      reject(Error('cancelled'));
    }
    // Electron may emit request "close" when the request body finishes,
    // before the first response byte. Only the response end finishes a read.
    clearRequest = done;
    request.once('error', done);
    request.once('abort', done);
    request.on('response', response => {
      lastActivity = Date.now();
      response.on('data', () => { lastActivity = Date.now(); });
      response.once('end', done);
    });
    token.onCancel(abort);
  };
  return () => {
    clearRequest?.();
    executor.addErrorAndTimeoutHandlers = original;
    return timedOut;
  };
}

async function matches(file, expected) {
  try {
    if (!(await lstat(file)).isFile()) return false;
    const hash = createHash('sha512');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest('base64') === expected;
  } catch { return false; }
}

// Before the feed is known, keep complete newer installers for verification.
// After checking, keep only the verified file (or null to discard the download).
async function cleanPending(dir, current, keep, mirrorVersion) {
  for (const folder of [dirname(dir), dir]) {
    const info = await lstat(folder).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (info && !info.isDirectory()) throw Error('更新缓存目录不可用。');
  }
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files = entries.filter(entry => entry.isFile()).map(entry => entry.name);
  // On relaunch the in-memory target is gone. An older mirror cannot invalidate
  // a newer installer. Its name protects it from deletion, never authorizes installation.
  if (mirrorVersion && files.some(name => {
    const v = /^Days-with-Miku-Setup-(\d+\.\d+\.\d+)-x64\.exe$/.exec(name)?.[1];
    return v && newer(v, current) && newer(v, mirrorVersion);
  })) return false;
  let retained = false, discarded = false;
  for (const name of files) {
    const match = /^((?:\d+-)?temp-)?Days-with-Miku-Setup-(\d+\.\d+\.\d+)-x64\.exe$/.exec(name);
    if (!match) continue;
    const uninstalled = !match[1] && newer(match[2], current);
    if (name === keep || (keep === undefined && uninstalled)) {
      retained = true;
      continue;
    }
    discarded ||= uninstalled;
    await unlink(join(dir, name)).catch(() => {});
  }
  // electron-updater promotes the new blockmap at download time, but NSIS
  // replaces installer.exe only at install time. Re-fetch the map if they diverge.
  const missing = !retained && files.includes('update-info.json') && !files.includes(filename(current));
  if (discarded || missing) await unlink(join(dirname(dir), 'current.blockmap')).catch(() => {});
  if (!retained) {
    for (const name of ['update-info.json', 'current.blockmap']) {
      if (files.includes(name)) await unlink(join(dir, name)).catch(() => {});
    }
  }
  return true;
}

// quitAndInstall announces quit before the asynchronous Windows spawn can fail.
// Let NSIS show update progress and restart the app on success.
function launchInstaller(file) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, ['--updated'], {
      cwd: dirname(file), detached: true, stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

export function releaseUpdates(current, prefs, savePrefs, changed, { cacheDir, github, mirror, launch = launchInstaller }) {
  const dir = join(cacheDir, 'pending');
  /** @type {{phase:string, version?:string, percent?:number, error?:string, mirror?:boolean}} */
  let state = { phase: 'idle' };
  let target, busy = false, checking;
  const publish = next => {
    state = target && target.source === mirror ? { ...next, mirror: true } : next;
    changed(state);
    return state;
  };
  const pending = prefs().pendingUpdate;
  if (typeof pending === 'string' && stable.test(pending) && newer(pending, current)) {
    state = { phase: 'error', version: pending, error: '上次更新没有完成，可以重试或手动下载。' };
  } else if (pending) {
    try { savePrefs({ pendingUpdate: null }); } catch { /* Never block startup on a preference write. */ }
  }

  function progress({ percent }) {
    const value = Math.min(100, Math.max(0, Math.round(percent)));
    if (state.phase === 'downloading' && Number.isFinite(value) && state.percent !== value) {
      publish({ ...state, percent: value });
    }
  }

  function check(manual, first = false) {
    if (busy) return state;
    const previous = state;
    if (manual && state.phase !== 'checking') publish({ phase: 'checking' });
    checking ??= refresh(previous, first).finally(() => { checking = undefined; });
    return checking;
  }

  async function refresh(previous, first) {
    try {
      // NSIS can still hold its own EXE when it relaunches us. Give it the
      // startup grace period, then remove installed copies even if offline.
      if (first) await cleanPending(dir, current);
      // A valid GitHub response (including "up to date") is authoritative.
      const result = await probe(github, current) ?? (mirror && await probe(mirror, current));
      if (!result) throw Error();
      // A stale mirror must not discard a previously verified download.
      if (result.source !== github && target && (newer(target.version, result.version) ||
          (result.version === target.version && result.hash !== target.hash))) throw Error();
      const { version, hash } = result;
      const file = join(dir, filename(version));
      const cached = hash && await matches(file, hash);
      if (!await cleanPending(dir, current, cached ? filename(version) : null, result.source === mirror ? version : undefined))
        return publish({ ...(previous.version ? previous : { phase: 'error' }), error: '国内镜像尚未同步已下载的版本，请稍后重新检查。' });
      if (!hash) {
        target = undefined;
        return publish({ phase: 'current' });
      }
      target = { ...result, file };
      const error = prefs().pendingUpdate === version ? '上次更新没有完成，可以重试或手动下载。' : undefined;
      return publish({ phase: cached ? 'ready' : 'available', version, error });
    } catch {
      if (first) setTimeout(() => void check(false), 5 * 60_000).unref();
      if (state.phase !== 'checking') return state;
      return publish({ ...(previous.version ? previous : { phase: 'error' }),
        error: '暂时无法连接更新服务，请稍后重试。' });
    }
  }

  async function transfer() {
    const { client, token, file, hash } = target;
    const finish = watchDownload(client, token);
    client.on('download-progress', progress);
    let downloaded;
    try {
      [downloaded] = await client.downloadUpdate(token);
    } finally {
      client.off('download-progress', progress);
      if (finish()) throw Object.assign(Error('Download timed out'), { code: 'ETIMEDOUT' });
    }
    if (resolve(downloaded) !== file || !await matches(file, hash)) throw Error('checksum');
  }

  async function download(version) {
    if (checking) await checking;
    if (busy || !target || target.version !== version || state.phase !== 'available') return state;
    if (target.retry) {
      const previous = target;
      await check(true);
      if (busy || target === previous || state.phase !== 'available' || target?.version !== version) return state;
    }
    busy = true;
    publish({ phase: 'downloading', version, percent: 0 });
    try {
      try { await transfer(); }
      catch (error) {
        if (!mirror || target.source !== github || target.cancelled || !networkFailure(error)) throw error;
        const retry = await probe(mirror, current);
        if (target.cancelled || retry?.version !== version || retry.hash !== target.hash) throw error;
        target = { ...retry, file: target.file };
        publish({ phase: 'downloading', version, percent: 0 });
        await transfer();
      }
      if (target.cancelled) throw Error('cancelled');
      return publish({ phase: 'ready', version });
    } catch (e) {
      target.retry = true;
      await cleanPending(dir, current, null).catch(() => {});
      const error = target.cancelled ? undefined : e?.code === 'ENOSPC' ? '磁盘空间不足，请释放空间后重试。'
        : e?.code === 'ERR_CHECKSUM_MISMATCH' || e?.message === 'checksum' ? '安装包校验失败，请重新下载。'
        : '更新下载中断，请重新下载。';
      return publish({ phase: 'available', version, error });
    } finally { busy = false; }
  }

  return {
    get: () => state,
    cacheDir,
    canClearCache: () => !busy && !checking && !prefs().pendingUpdate &&
      !['checking','downloading','ready','installing'].includes(state.phase),
    start() {
      setTimeout(() => void check(false, true), 10_000).unref();
      setInterval(() => void check(false), interval).unref();
    },
    async action(action, version) {
      if (action === 'check') return check(true);
      if (action === 'download') return download(version);
      if (action === 'cancel') {
        if (state.phase === 'downloading' && version === state.version) {
          target.cancelled = true;
          if (!target.token.cancelled) target.token.cancel();
        }
        return state;
      }
      throw Error('无效的更新操作');
    },
    async install(version, stop) {
      if (checking) {
        await checking;
        if (target?.version !== version || state.phase !== 'ready') return false;
      }
      if (busy || !target || version !== target.version || state.phase !== 'ready') throw Error('请先下载最新版本。');
      busy = true;
      publish({ phase: 'installing', version });
      try {
        if (!await matches(target.file, target.hash)) {
          await cleanPending(dir, current, null);
          target.retry = true;
          publish({ phase: 'available', version, error: '安装包校验失败，请重新下载。' });
          return false;
        }
        if (!await stop()) {
          publish({ phase: 'ready', version });
          return false;
        }
        savePrefs({ pendingUpdate: version });
        await launch(target.file);
        return true;
      } catch (error) {
        publish({ phase: 'ready', version, error: '未能完成更新，请重试或手动下载。' });
        throw error;
      } finally { busy = false; }
    },
  };
}
