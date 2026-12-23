import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const interval = 6 * 60 * 60 * 1000;
const stable = /^\d+\.\d+\.\d+$/;
const newer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0;
const filename = version => 'Days-with-Miku-Setup-' + version + '-x64.exe';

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
async function cleanPending(dir, current, keep) {
  for (const folder of [dirname(dir), dir]) {
    const info = await lstat(folder).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (info && !info.isDirectory()) throw Error('更新缓存目录不可用。');
  }
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files = entries.filter(entry => entry.isFile()).map(entry => entry.name);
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
}

// quitAndInstall announces quit before the asynchronous Windows spawn can fail.
// Use the same per-user NSIS flags but wait for actual process creation.
function launchInstaller(file) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, ['--updated', '/S', '--force-run'], {
      cwd: dirname(file), detached: true, stdio: 'ignore', windowsHide: true,
    });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

export function releaseUpdates(updater, prefs, savePrefs, changed, { cacheDir, launch = launchInstaller }) {
  const current = updater.currentVersion.version;
  const dir = join(cacheDir, 'pending');
  /** @type {{phase:string, version?:string, percent?:number, error?:string}} */
  let state = { phase: 'idle' };
  let target, busy = false, token, checking;
  const publish = next => { state = next; changed(state); return state; };
  const pending = prefs().pendingUpdate;
  if (typeof pending === 'string' && stable.test(pending) && newer(pending, current)) {
    state = { phase: 'error', version: pending, error: '上次更新没有完成，可以重试或手动下载。' };
  } else if (pending) {
    try { savePrefs({ pendingUpdate: null }); } catch { /* Never block startup on a preference write. */ }
  }

  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.disableWebInstaller = true;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.logger = null;
  // checkForUpdates and downloadUpdate also reject their promise.
  updater.on('error', () => {});
  updater.on('download-progress', ({ percent }) => {
    const value = Math.min(100, Math.max(0, Math.round(percent)));
    if (state.phase === 'downloading' && Number.isFinite(value) && state.percent !== value) {
      publish({ ...state, percent: value });
    }
  });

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
      const result = await updater.checkForUpdates();
      if (!result) throw Error();
      if (!result.isUpdateAvailable) {
        target = undefined;
        await cleanPending(dir, current, null);
        return publish({ phase: 'current' });
      }
      const { version, files } = result.updateInfo;
      if (typeof version !== 'string' || !stable.test(version) || !newer(version, current) || files?.length !== 1 ||
          files[0].url !== filename(version) || !/^[A-Za-z0-9+/]{86}==$/.test(files[0].sha512)) throw Error();
      const file = join(dir, filename(version)), hash = files[0].sha512;
      const cached = await matches(file, hash);
      await cleanPending(dir, current, cached ? filename(version) : null);
      target = { version, file, hash };
      token = result.cancellationToken;
      const error = prefs().pendingUpdate === version ? '上次更新没有完成，可以重试或手动下载。' : undefined;
      return publish({ phase: cached ? 'ready' : 'available', version, error });
    } catch {
      if (first) setTimeout(() => void check(false), 5 * 60_000).unref();
      if (state.phase !== 'checking') return state;
      return publish({ ...(previous.version ? previous : { phase: 'error' }),
        error: '暂时无法连接更新服务，请稍后重试。' });
    }
  }

  async function download(version) {
    if (checking) await checking;
    if (busy || !target || target.version !== version || state.phase !== 'available') return state;
    if (token?.cancelled) {
      await check(true);
      if (busy || token?.cancelled || state.phase !== 'available' || target?.version !== version) return state;
    }
    busy = true;
    publish({ phase: 'downloading', version, percent: 0 });
    try {
      const [file] = await updater.downloadUpdate(token);
      if (resolve(file) !== target.file || !await matches(target.file, target.hash)) throw Error('checksum');
      if (token?.cancelled) throw Error();
      return publish({ phase: 'ready', version });
    } catch (e) {
      await cleanPending(dir, current, null).catch(() => {});
      const error = token?.cancelled ? undefined : e?.code === 'ENOSPC' ? '磁盘空间不足，请释放空间后重试。'
        : e?.code === 'ERR_CHECKSUM_MISMATCH' || e?.message === 'checksum' ? '安装包校验失败，请重新下载。'
        : '更新下载中断，请重新下载。';
      return publish({ phase: 'available', version, error });
    } finally { busy = false; }
  }

  return {
    get: () => state,
    start() {
      setTimeout(() => void check(false, true), 10_000).unref();
      setInterval(() => void check(false), interval).unref();
    },
    async action(action, version) {
      if (action === 'check') return check(true);
      if (action === 'download') return download(version);
      if (action === 'cancel') {
        if (state.phase === 'downloading' && version === state.version) token.cancel();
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
