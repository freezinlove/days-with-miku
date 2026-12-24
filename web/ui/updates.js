const releases = 'https://github.com/freezinlove/days-with-miku/releases/latest';
const mirror = 'https://cnb.cool/freezinlove/days-with-miku/-/releases/tag/stable';

export function updateNotice(desktop, mark, hasDraft) {
  const notice = document.getElementById('update-notice');
  const confirmation = document.getElementById('update-confirm');
  const label = notice.querySelector('b'), detail = notice.querySelector('small');
  const progress = notice.querySelector('progress'), primary = notice.querySelector('.b1');
  const manual = notice.querySelector('[data-manual]');
  let state, settings, restart, problem = '';
  let dismissed = sessionStorage.getItem('update-dismissed');

  function render() {
    if (!state) return;
    const { phase, version, percent, error } = state;
    const loading = phase === 'downloading', ready = phase === 'ready';
    const pending = !!version && (ready || loading || phase === 'available' || phase === 'error');
    mark(pending && !loading);
    const title = {
      idle: '', checking: '正在检查更新…', current: '已是最新版本', available: '发现新版本 ' + version,
      downloading: '正在下载更新 · ' + percent + '%', ready: '新版本已就绪 ' + version,
      installing: '正在准备更新…', error: '更新未完成',
    }[phase];
    const text = problem || error || (ready ? '已下载，重启后生效' : '下载完成后会自动重启');
    const waiting = phase === 'available' && restart === version;
    const action = loading ? '取消下载' : ready ? '重启并更新' : waiting ? '正在检查…' : phase === 'available' ? '立即更新' : '重新检查';
    notice.hidden = !pending || dismissed === version;
    label.textContent = title;
    detail.textContent = text;
    progress.hidden = !loading;
    detail.hidden = loading;
    progress.value = percent ?? 0;
    primary.textContent = action;
    primary.disabled = waiting;
    manual.hidden = !(error || problem);
    if (settings) {
      settings.querySelector('small').textContent = [title, problem || error].filter(Boolean).join(' · ');
      const check = settings.querySelector('[data-check]'), button = settings.querySelector('[data-action]');
      check.hidden = loading || phase === 'installing';
      check.disabled = phase === 'checking';
      button.hidden = !pending || phase === 'error';
      button.disabled = waiting;
      button.textContent = action;
    }
  }
  function update(next) {
    if (next?.phase !== state?.phase || next?.version !== state?.version) problem = '';
    state = next;
    render();
  }
  desktop.app.onUpdate(update);
  void desktop.app.info().then(info => { if (!state) update(info.update); }).catch(() => {});

  async function run(action) {
    const { version } = state;
    try {
      if (action === 'cancel') restart = undefined;
      if (action === 'check' || action === 'cancel') {
        await desktop.app.update(action, version);
        return;
      }
      dismissed = null;
      sessionStorage.removeItem('update-dismissed');
      if (action === 'download') {
        restart = version;
        render();
        const result = await desktop.app.update('download', version);
        if (result.phase !== 'ready' || result.version !== version || restart !== version) return;
      }
      if (hasDraft()) {
        problem = '请先保存或清空未提交的草稿，再重启更新。';
        return;
      }
      const result = await desktop.app.maintain('install', version, action === 'confirm');
      if (result?.busy && !confirmation.open) {
        confirmation.returnValue = '';
        confirmation.onclose = () => {
          if (confirmation.returnValue === 'stop' && state.phase === 'ready' && state.version === version) void run('confirm');
        };
        confirmation.showModal();
      }
    } catch (error) {
      problem = error.message.replace(/^Error invoking remote method '[^']+': Error:\s*/, '');
    } finally {
      if (action === 'download' && restart === version) restart = undefined;
      render();
    }
  }
  const perform = () => void run({ available: 'download', downloading: 'cancel', ready: 'install', error: 'check' }[state.phase]);
  primary.onclick = perform;
  manual.onclick = () => void desktop.shell.open(state?.mirror ? mirror : releases);
  notice.querySelector('[data-dismiss]').onclick = () => {
    restart = undefined;
    dismissed = state.version;
    sessionStorage.setItem('update-dismissed', dismissed);
    render();
  };
  notice.onclick = event => event.stopPropagation();

  return {
    mount(root, signal) {
      settings = root;
      root.innerHTML = '<small role="status"></small><div class="settings-actions"><button class="b2" data-check>检查更新</button><button class="b1" data-action></button></div>';
      root.querySelector('[data-check]').onclick = () => void run('check');
      root.querySelector('[data-action]').onclick = perform;
      signal.addEventListener('abort', () => { if (settings === root) settings = undefined; }, { once:true });
      render();
    },
  };
}
