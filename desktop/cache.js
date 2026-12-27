import { app, dialog, session, shell } from 'electron';
import { join } from 'node:path';
import { manageCache, openCache, selectCache, restoreCache, updateBase } from '../dist/cache.js';
import { overlaps } from '../dist/storage-files.js';
import { request } from '../dist/client.js';
import { stopWhenIdle } from './maintenance.js';

// All filesystem choices and destructive operations stay in the main process.
// The page can request an action, never pass a pathname to be cleared.
export function desktopCache(data, updater, getWindow, pause, restart) {
  let active;
  try { active = openCache(data); } catch { /* optional cache, never block the room */ }
  const httpSize = () => session.defaultSession.getCacheSize().then(n=>Math.max(0,n)).catch(()=>0);
  async function info(message = '') {
    const size = active && await manageCache(active,'size').catch(()=>null);
    const base = updater && updateBase(updater.cacheDir);
    const updateBytes = updater ? base?.bytes ?? 0 : undefined;
    const blocked = updater && (!updater.canClearCache() || base?.blocked);
    return {path:active?.path,custom:active?.custom,fallback:active?.fallback,preferred:active?.preferred,
      bytes:(size?.bytes ?? 0)+await httpSize(),updateBytes,blocked,
      message:message || (!size ? '应用缓存目录不可用，个人数据不受影响。' : '')};
  }

  async function change(reset) {
    const previous = active;
    if (!previous) throw Error('缓存目录不可用，请检查权限。');
    let parent;
    if (!reset) {
      const choice = await dialog.showOpenDialog(getWindow(),{title:'选择缓存存放位置',properties:['openDirectory','createDirectory']});
      if (choice.canceled) return info();
      parent = choice.filePaths[0];
      const target = join(parent,'Days with Miku','Cache');
      if (overlaps(target,app.getPath('userData')) || overlaps(target,app.getPath('sessionData')))
        throw Error('请选择桌面配置目录之外的位置。');
      if (target === active.path && !active.fallback) return info();
    }
    await pause();
    await stopWhenIdle(data);
    try {
      active = selectCache(previous,parent);
      if (!await restart()) throw Error('无法从新缓存位置启动后台。');
    } catch (error) {
      if (active !== previous) {
        restoreCache(active,previous);
        active = previous;
      }
      if (!await restart()) throw Error('后台未恢复，请重新打开应用。');
      throw error;
    }
    if (previous.path !== active.path) {
      const result = await manageCache(previous,'clear').catch(()=>null);
      if (!result || result.failed) return info('缓存位置已更改，部分旧缓存未能清理。');
    }
    return info(reset ? '已恢复默认缓存位置。' : '缓存位置已更改。');
  }

  async function action(type) {
    if (type === 'info') return info();
    if (type === 'open') {
      if (!active) throw Error('缓存目录不可用。');
      const error = await shell.openPath(active.path);
      if (error) throw Error('无法打开缓存目录。');
      return;
    }
    if (type === 'choose' || type === 'reset') return change(type === 'reset');
    if (type === 'update' && updater) {
      const base = updateBase(updater.cacheDir);
      if (!base || base.blocked || !updater.canClearCache()) throw Error('有更新待处理或没有可安全清理的更新包。');
      const choice = await dialog.showMessageBox(getWindow(),{type:'question',message:'清理更新缓存？',
        detail:'下次更新可能需要重新下载完整安装包。',buttons:['取消','清理'],cancelId:0,defaultId:0});
      if (choice.response !== 1) return info();
      if (!updater.canClearCache()) throw Error('正在更新，无法清理。');
      const released = base.clear();
      return {...await info(),released};
    }
    if (type !== 'clear') throw Error('无效的缓存操作。');
    const {idle} = await request(data,'/cache/idle');
    if (!idle) throw Error('还有任务正在使用缓存，请在工作结束后重试。');
    const before = await httpSize();
    const cleared = active && await manageCache(active,'clear');
    let failed = !!cleared?.failed;
    if (before) await session.defaultSession.clearCache().catch(()=>{ failed = true; });
    return {...await info(failed ? '部分缓存正在使用或无法清理，已保留。' : ''),
      released:(cleared?.removed ?? 0)+Math.max(0,before-await httpSize())};
  }
  return {action,current:()=>active};
}
