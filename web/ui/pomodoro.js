// Focus together: the desk clock. The clock runs in the desktop main process; this only shows and
// asks. Its edge shows how far the current phase has gone.
import { icon } from './panel.js';

const phaseNames = { work: '专注', rest: '短休息', longRest: '长休息' };
const durations = ['work', 'rounds', 'rest', 'longEvery', 'longRest'];
const toggles = ['longEnabled', 'sound', 'notifications'];
const number = (name, label, max) => `<label><span>${label}</span><input name="${name}" type="number" min="1" max="${max}" required></label>`;
const check = (name, label) => `<label><input name="${name}" type="checkbox">${label}</label>`;
const padded = n => String(n).padStart(2, '0');
const shortDuration = minutes => {
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return [hours && hours + ' 小时', rest && rest + ' 分'].filter(Boolean).join(' ') || '0 分';
};
export const clock = ms => {
  const seconds = Math.ceil(ms / 1000);
  return padded(Math.floor(seconds / 60)) + ':' + padded(seconds % 60);
};

export function createPomodoro({ desktop, closePanels, onState }) {
  const root = document.getElementById('pomodoro');
  root.innerHTML = `
    <button class="rb focus-toggle" type="button" aria-label="番茄钟" aria-controls="focus-clock" aria-expanded="false">
      ${icon('clock')}<span class="tip" aria-hidden="true">番茄钟</span>
    </button>
    <form id="focus-clock" class="focus-shell" hidden>
      <div class="focus-face">
        <svg class="focus-ring" viewBox="0 0 300 200" role="meter" aria-label="本阶段进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
          <path id="focus-track" pathLength="100" d="M150 11H266A23 23 0 0 1 289 34V166A23 23 0 0 1 266 189H34A23 23 0 0 1 11 166V34A23 23 0 0 1 34 11Z" />
          <use href="#focus-track" class="focus-progress" />
        </svg>
        <div class="focus-setup">
          <div class="focus-clock-fields">${number('work', '专注 · 分', 99)}${number('rest', '休息 · 分', 99)}</div>
          <div class="focus-rounds"><label><input name="rounds" type="number" min="1" max="24" required aria-label="轮数"> 轮</label>
            <button type="submit" class="focus-primary">开始</button></div>
          <button type="button" class="focus-more" aria-controls="focus-panel" aria-expanded="false">更多设置</button>
          <button type="button" class="focus-fold" aria-label="收纳番茄钟" title="收纳">${icon('x')}</button>
        </div>
        <button class="focus-dial" type="button" aria-controls="focus-panel" aria-expanded="false" aria-label="打开番茄钟" hidden><span>25:00</span></button>
      </div>
      <section class="focus-panel" id="focus-panel" aria-labelledby="focus-title" hidden>
        <header><h2 id="focus-title">番茄钟</h2><button type="button" class="focus-panel-close" aria-label="关闭操作">${icon('x')}</button></header>
        <div class="focus-running" hidden>
          <p class="focus-stage"></p>
          <div class="focus-actions">
            <button type="button" class="focus-primary" data-focus="pause">暂停</button>
            <button type="button" class="focus-secondary" data-focus="skip">跳过</button>
            <button type="button" class="focus-secondary" data-focus="end">结束</button>
            <button type="button" class="focus-secondary" data-focus="fold">收纳</button>
          </div>
        </div>
        <p class="focus-total"></p>
        <details>
          <summary>计时与提醒</summary>
          <div class="focus-options">
            <div class="focus-long">${check('longEnabled', '启用长休息')}
              <div class="focus-fields long-fields">${number('longEvery', '每隔 · 轮', 24)}${number('longRest', '长休息 · 分', 99)}</div>
            </div>
            <div class="focus-reminders">${check('sound', '阶段提示音')}${check('notifications', '最小化时通知')}</div>
          </div>
        </details>
        <footer><span class="focus-today"></span></footer>
      </section>
      <div class="focus-error" role="status" hidden></div>
    </form>`;
  const $ = selector => root.querySelector(selector);
  const toggle = $('.focus-toggle'), dial = $('.focus-dial'), panel = $('.focus-panel'), form = $('form');
  const ring = $('.focus-ring'), more = $('.focus-more');
  const field = name => form.elements.namedItem(name);
  let state, stowed = true, busy = false, initialized = false;

  function values() {
    return Object.fromEntries([...durations.map(k => [k, field(k).valueAsNumber]), ...toggles.map(k => [k, field(k).checked])]);
  }
  function summary() {
    $('.long-fields').hidden = !field('longEnabled').checked;
    $('.focus-total').textContent = state && form.checkValidity()
      ? state.settings.rounds + ' 轮，共 ' + shortDuration(state.totalMinutes) : '';
  }
  function place(hidden, focus = true) {
    stowed = hidden;
    toggle.hidden = !hidden; form.hidden = hidden;
    toggle.setAttribute('aria-expanded', String(!hidden));
    if (hidden) showControls(false, false);
    if (focus) (hidden ? toggle : state?.phase ? dial : field('work')).focus({ preventScroll: true });
  }
  function showControls(open, focus = true) {
    panel.hidden = !open;
    for (const button of [dial, more]) button.setAttribute('aria-expanded', String(open));
    if (focus) (open ? $('.focus-panel-close') : state?.phase ? dial : more).focus({ preventScroll: true });
  }
  function openControls() {
    if (!panel.hidden) return showControls(false);
    closePanels();
    showControls(true);
  }
  function error(message) {
    $('.focus-error').hidden = !message;
    $('.focus-error').textContent = message || '';
  }
  function receive(update) {
    error(update.error);
    if (!update.state) return;
    const previous = state?.phase;
    state = update.state;
    const current = state.phase;
    if (!initialized) {
      for (const key of durations) field(key).value = key === 'work' || key === 'rest' ? padded(state.settings[key]) : state.settings[key];
      for (const key of toggles) field(key).checked = state.settings[key];
      initialized = true;
    }
    $('.focus-setup').hidden = !!current;
    dial.hidden = !current;
    form.classList.toggle('running', !!current);
    for (const key of durations) field(key).disabled = !!current;
    field('longEnabled').disabled = !!current;
    $('.focus-long').hidden = !!current;
    $('.focus-running').hidden = !current;
    if (!previous && current) place(false, false);
    if (previous && !current) place(true, root.contains(document.activeElement));
    if (current) {
      const time = clock(current.remainingMs);
      if (dial.firstElementChild.textContent !== time) dial.firstElementChild.textContent = time;
      dial.setAttribute('aria-label', '打开番茄钟，' + (current.paused ? '已暂停，' : '') + phaseNames[current.kind] + '，' + time);
      $('.focus-stage').textContent = phaseNames[current.kind] + ' · 第 ' + current.round + ' / ' + state.settings.rounds + ' 轮' + (current.paused ? ' · 已暂停' : '');
      const pause = $('.focus-running .focus-primary');
      pause.dataset.focus = current.paused ? 'resume' : 'pause';
      pause.textContent = current.paused ? '继续' : '暂停';
    }
    const done = current ? Math.min(100, Math.max(0, 100 * (1 - current.remainingMs / current.durationMs))) : 0;
    ring.style.setProperty('--xp', done.toFixed(2));
    ring.setAttribute('aria-valuenow', String(Math.round(done)));
    $('.focus-today').textContent = '今日专注 ' + (state.todayMs >= 60_000 ? shortDuration(Math.floor(state.todayMs / 60_000)) : Math.floor(state.todayMs / 1000) + ' 秒');
    summary();
    onState?.(state);
  }
  async function command(action, settings) {
    if (busy || !state) return;
    busy = true; form.inert = true;
    try {
      receive(await desktop.command(action, { settings, phaseId: state.phase?.id }));
      if (action === 'start' && state.phase) showControls(false, false);
    } catch (problem) { error(problem.message); }
    finally {
      busy = false; form.inert = false;
      if (action === 'start' && state.phase) dial.focus({ preventScroll: true });
      if (action === 'end' && stowed) toggle.focus({ preventScroll: true });
    }
  }
  toggle.onclick = () => { closePanels(); place(false); };
  dial.onclick = more.onclick = openControls;
  $('.focus-fold').onclick = () => place(true);
  $('.focus-panel-close').onclick = () => showControls(false);
  form.onsubmit = event => { event.preventDefault(); if (form.reportValidity()) void command('start', values()); };
  form.oninput = summary;
  form.onchange = event => {
    if (['work', 'rest'].includes(event.target.name) && event.target.validity.valid) event.target.value = padded(event.target.valueAsNumber);
    if (initialized && form.checkValidity()) {
      void desktop.command('settings', { settings: values() }).then(receive, problem => error(problem.message));
    }
  };
  form.onclick = event => {
    const action = event.target.closest('[data-focus]')?.dataset.focus;
    if (action === 'fold') place(true);
    else if (action) void command(action);
  };
  desktop.onState(receive);
  void desktop.command('status').then(receive, problem => error(problem.message));
  return {
    collapse(focus = false) {
      if (!panel.hidden) {
        showControls(false, focus);
        if (focus || state?.phase) return true;
      }
      if (stowed || state?.phase) return false;
      place(true, focus);
      return true;
    },
  };
}
