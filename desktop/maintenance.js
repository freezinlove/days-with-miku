import { app, dialog } from 'electron';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { loadConfig, MissingDataDirectory } from '../dist/config.js';
import { connection, request } from '../dist/client.js';

function transfer(action, source, destination) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [fileURLToPath(new URL('../dist/data-transfer.js', import.meta.url)), action, source, destination],
      { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
      (error, stdout) => error ? reject(Error(stdout || '数据操作失败，原文件未删除。')) : resolve());
  });
}

export async function startupConfig() {
  for (;;) {
    try {
      const config = loadConfig();
      if (process.env.MIKU_HOME === undefined && existsSync(join(config.dataDir,'work.sqlite'))) {
        try { await transfer('verify',config.dataDir,''); }
        catch (error) { throw new MissingDataDirectory(error.message); }
      }
      return config;
    }
    catch (error) {
      if (!(error instanceof MissingDataDirectory)) throw error;
      const { response } = await dialog.showMessageBox({ type: 'warning', message: '找不到 Miku 的私人目录',
        detail: error.message + '\n如目录曾手动移动，将在旁边创建恢复副本并校正路径，不修改原件。', buttons: ['重新检查', '选择已有数据目录', '退出'], cancelId: 2 });
      if (response === 2) return;
      if (response === 1) {
        const choice = await dialog.showOpenDialog({ properties: ['openDirectory'] });
        if (!choice.canceled) {
          const confirm = await dialog.showMessageBox({type:'question',message:'确认使用这个私人目录？',
            detail:choice.filePaths[0]+'\n如果这里属于另一个身份，确认后将切换到该身份。原目录会保留。',
            buttons:['取消','确认使用'],defaultId:0,cancelId:0});
          if (confirm.response !== 1) continue;
          try { await transfer('locate', '', choice.filePaths[0]); }
          catch (problem) { dialog.showErrorBox('未切换数据目录', problem.message); }
        }
      }
    }
  }
}

export async function stopWhenIdle(dataDir) {
  const { pid, protocol } = await request(dataDir, '/health');
  if (protocol !== 1 || !Number.isSafeInteger(pid) || pid <= 0) throw Error('旧后台不支持安全退出。请在任务结束后从原版本关闭后台。');
  const reply = await request(dataDir, '/maintenance', { pid });
  if (!reply.accepted) throw Error('后台尚未确认退出。');
  await waitForExit(dataDir, pid);
}

async function waitForExit(dataDir, pid, desktopOnly = false) {
  for (let attempt = 0; attempt < 150; attempt++) {
    await wait(100);
    if (existsSync(join(dataDir, 'server.lock'))) continue;
    try { process.kill(pid, 0); }
    catch (error) { if (error.code === 'ESRCH') return; }
  }
  // Once the server accepts desktop-exit, it refuses further work. Keeping
  // the disconnected room open cannot cancel that shutdown. Install and
  // maintenance operations still require a released lock and a dead process.
  if (desktopOnly) return;
  throw Error('未能确认旧后台退出，操作已取消。请核对任务和后台状态后重试。');
}

export async function replaceLegacyBackend(dataDir) {
  const { pid, token } = connection(dataDir);
  if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('无法确认旧后台身份。');
  const answer = await dialog.showMessageBox({ type: 'warning', message: '切换到新版后台？',
    detail: '旧版后台仍在使用同一个私人目录，无法安全检查所有任务。切换会停止旧后台及其任务，并断开共用的终端。请先确认工作已保存。',
    buttons: ['取消', '停止旧后台并继续'], defaultId: 0, cancelId: 0 });
  if (answer.response !== 1) return false;
  const current = connection(dataDir);
  if (current.pid !== pid || current.token !== token) throw Error('后台已变化，请重新打开应用。');
  if (!(await request(dataDir, '/shutdown', {})).accepted) throw Error('旧后台尚未确认退出。');
  await waitForExit(dataDir, pid);
  return true;
}

// An interrupted shutdown can leave either marker. No lock removal or
// termination here: the next backend launch owns stale-lock recovery.
function backendGone(dir) {
  try {
    const pids = new Set();
    const lock = join(dir, 'server.lock');
    if (existsSync(lock)) pids.add(Number(readFileSync(lock, 'utf8')));
    if (existsSync(join(dir, 'server.json'))) pids.add(connection(dir).pid);
    for (const pid of pids) {
      if (!Number.isSafeInteger(pid) || pid <= 0) return false;
      try { process.kill(pid, 0); return false; }
      catch (error) { if (error.code !== 'ESRCH') return false; }
    }
    return true;
  } catch { return false; }
}

// Both tray exit and an update settle the timer and let the backend decide if confirmation is needed.
async function requestDesktopStop(dataDir, pomodoro, pid, confirmed) {
  const reply = await request(dataDir, '/maintenance', {
    action: 'desktop-exit', pid, confirmed, ...pomodoro.exitState(),
  });
  if (reply.busy) return false;
  if (!reply.accepted) throw Error('后台尚未确认退出。');
  return true;
}

export async function stopDesktop(dataDir, pomodoro, pid, confirmed) {
  if (!await requestDesktopStop(dataDir, pomodoro, pid, confirmed)) return false;
  await waitForExit(dataDir, pid);
  return true;
}

export async function closeDesktop(window, dataDir, pomodoro, presence) {
  let health;
  while (!health) {
    if (backendGone(dataDir)) return true;
    try {
      health = await request(dataDir, '/health', undefined, 3000);
      if (!health?.desktopExit || !Number.isSafeInteger(health.pid) || health.pid <= 0) throw Error();
    } catch {
      health = undefined;
      if (backendGone(dataDir)) return true;
      const { response } = await dialog.showMessageBox(window.isVisible() && !window.isMinimized() ? window : null, {
        type: 'warning', message: '无法确认后台状态',
        detail: '仅退出桌面不会终止后台进程。仍在运行的任务可能继续执行。',
        buttons: ['取消', '重试', '仅退出桌面'], defaultId: 0, cancelId: 0,
      });
      if (response !== 1) return response === 2;
    }
  }
  const { pid } = health;
  if (!await requestDesktopStop(dataDir, pomodoro, pid, false)) {
    const answer = await dialog.showMessageBox(window.isVisible() && !window.isMinimized() ? window : null, { type: 'warning', message: '还有任务或后台操作正在进行',
      detail: '退出将中断正在运行的任务，排队消息不会自动执行，共用此后台的终端也会断开。要继续工作，请选择继续后台运行。',
      buttons: ['继续后台运行', '停止全部并退出'], defaultId: 0, cancelId: 0 });
    if (answer.response !== 1) return false;
    if (!await requestDesktopStop(dataDir, pomodoro, pid, true)) return false;
  }
  pomodoro.close();
  presence.close();
  window.webContents.setAudioMuted(true);
  window.hide();
  await waitForExit(dataDir, pid, true);
  return true;
}

export async function maintain(window, action, dataDir, restart, prepareExit, pause) {
  if (!['move', 'backup'].includes(action)) throw Error('无效操作');
  if (action === 'move' && process.env.MIKU_HOME !== undefined) throw Error('当前由 MIKU_HOME 指定数据位置，不能直接迁移。');
  const move = action === 'move', backup = action === 'backup';
  const choice = await dialog.showOpenDialog(window, { title: '选择存放新文件夹的位置', properties: ['openDirectory', 'createDirectory'] });
  if (choice.canceled) return;
  const target = join(choice.filePaths[0], move ? 'Miku-Home' : 'Miku-Backup-' + Date.now());
  const label = move ? '迁移并重启' : '备份数据';
  const detail = '将创建 ' + target + '。副本包含个人记录和凭据，请勿分享。原目录会保留。';
  const answer = await dialog.showMessageBox(window, { type: 'question', message: label + '？',
    detail: detail + '\n操作需要停止本机后台。' + (backup ? '完成后会重新启动后台。' : '请先保存草稿。'),
    buttons: ['取消', label], defaultId: 0, cancelId: 0 });
  if (answer.response !== 1) return;
  let stopped = false, copied = false;
  try {
    await pause();
    await stopWhenIdle(dataDir);
    stopped = true;
    await transfer(action, dataDir, target);
    copied = true;
    if (backup) return '已备份到 ' + target;
    await dialog.showMessageBox(window, { message: '数据已迁移，即将重启', detail: '新目录：' + target + '\n原目录仍保留在 ' + dataDir + '，请确认数据完整后再自行清理。' });
    app.relaunch();
    prepareExit();
    stopped = false;
    app.quit();
  } finally {
    if (stopped) {
      try {
        if (!await restart()) throw Error();
      } catch {
        throw Error((backup && copied ? '已备份到 ' + target + '。' : '数据操作未完成。') + '后台未能恢复，请重新启动应用。');
      }
    }
  }
}
