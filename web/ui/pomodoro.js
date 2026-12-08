// Focus together: the rail button (phase progress ring, one-line tip) and a small popover beside
// it. Long rest and reminders live in settings. The clock runs in the desktop main process; this
// only shows and asks.
import { icon } from './panel.js';

const phaseNames = { work: '专注', rest: '休息', longRest: '长休息' };
const durations = ['work', 'rest', 'rounds'];
const padded = n => String(n).padStart(2, '0');
const number = (name, label, max) => `<label class="focus-num"><input name="${name}" type="number" min="1" max="${max}" required><span>${label}</span></label>`;
const minutesText = minutes => {
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return [hours && hours + ' 小时', rest && rest + ' 分钟'].filter(Boolean).join(' ') || '0 分钟';
};
export const clock = ms => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return padded(Math.floor(seconds / 60)) + ':' + padded(seconds % 60);
};
/** "专注 · 第 2/4 轮 · 24:59", the button tip and the popover's status line. */
function line(state) {
  const phase = state?.phase;
  if (!phase) return '番茄钟';
  return [phaseNames[phase.kind], `第 ${phase.round}/${state.settings.rounds} 轮`, clock(phase.remainingMs), phase.paused && '已暂停'].filter(Boolean).join(' · ');
}
const todayText = ms => '今日专注 ' + (ms >= 60_000 ? minutesText(Math.floor(ms / 60_000)) : Math.floor(ms / 1000) + ' 秒');

export function createPomodoro({ desktop, onState }) {
  const root = document.getElementById('pomodoro');
  root.innerHTML = `<button class="rb focus-btn" popovertarget="focus-pop" aria-label="番茄钟">
    <svg class="focus-ring" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="17" pathLength="100"/></svg>
    ${icon('clock')}<span class="tip" aria-hidden="true">番茄钟</span></button>
    <div class="focus-pop" id="focus-pop" popover><form class="focus-form" novalidate>
      <div class="focus-fields">${number('work', '分钟专注', 99)}${number('rest', '分钟休息', 99)}${number('rounds', '轮', 24)}</div>
      <p class="focus-now"></p>
      <div class="focus-actions">
        <button type="submit" class="b1" data-focus="start">开始</button>
        <button type="button" class="b1" data-focus="pause">暂停</button>
        <button type="button" class="b2" data-focus="skip">跳过</button>
        <button type="button" class="b2" data-focus="end">结束</button>
      </div>
      <p class="bad focus-error" role="status" hidden></p>
      <p class="focus-today"></p>
    </form></div>`;
  const button = root.querySelector('.focus-btn'), ring = button.querySelector('circle'), tip = button.querySelector('.tip');
  const pop = root.querySelector('.focus-pop'), form = pop.querySelector('form'), $ = selector => form.querySelector(selector);
  const field = name => form.elements.namedItem(name);
  let state, error = '', filled = false, busy = false;
  const listeners = new Set();

  function receive(update) {
    error = update.error || '';
    if (update.state) state = update.state;
    const phase = state?.phase;
    const text = line(state);
    if (tip.textContent !== text) { tip.textContent = text; button.setAttribute('aria-label', text); }
    button.classList.toggle('timing', !!phase);
    button.dataset.kind = phase?.kind || '';
    button.classList.toggle('paused', !!phase?.paused);
    const done = phase ? Math.min(100, Math.max(0, 100 * (1 - phase.remainingMs / phase.durationMs))) : 0;
    ring.style.strokeDasharray = `${done.toFixed(2)} 100`;
    draw();
    onState?.(state);
    for (const fn of listeners) fn();
  }

  // Before starting: minutes and rounds. While running: pause, skip, end and today's total.
  function draw() {
    if (!state) return;
    if (!filled) { for (const key of durations) field(key).value = state.settings[key]; filled = true; }
    const phase = state.phase;
    $('.focus-fields').hidden = !!phase;
    $('.focus-now').textContent = phase ? line(state) : form.checkValidity() ? `${state.settings.rounds} 轮，共 ${minutesText(state.totalMinutes)}` : '';
    $('[data-focus=start]').hidden = !!phase;
    const pause = $('[data-focus=pause]');
    pause.hidden = !phase;
    pause.textContent = phase?.paused ? '继续' : '暂停';
    $('[data-focus=skip]').hidden = $('[data-focus=end]').hidden = !phase;
    $('.focus-today').textContent = todayText(state.todayMs);
    $('.focus-error').hidden = !error;
    $('.focus-error').textContent = error;
  }
  const values = () => Object.fromEntries(durations.map(key => [key, field(key).valueAsNumber]));
  async function command(action, settings) {
    if (busy || !state) return;
    busy = true; form.inert = true;
    try { receive(await desktop.command(action, { settings, phaseId: state.phase?.id })); }
    catch (problem) { receive({ error: problem.message }); }
    finally { busy = false; form.inert = false; }
  }
  form.onsubmit = event => {
    event.preventDefault();
    if (form.reportValidity()) void command('start', values());
  };
  form.onclick = event => {
    const action = event.target.closest('button[type=button][data-focus]')?.dataset.focus;
    if (action === 'pause' && state?.phase?.paused) void command('resume');
    else if (action) void command(action);
  };
  form.onchange = () => {
    draw();
    if (!state?.phase && form.checkValidity()) {
      void desktop.command('settings', { settings: values() }).then(receive, problem => receive({ error: problem.message }));
    }
  };
  // The popover opens to the left of the button, top-aligned with it.
  pop.addEventListener('toggle', event => {
    button.classList.toggle('on', event.newState === 'open');
    if (event.newState !== 'open') return;
    const box = button.getBoundingClientRect();
    pop.style.right = innerWidth - box.left + 12 + 'px';
    pop.style.top = box.top + 'px';
  });
  desktop.onState(receive);
  void desktop.command('status').then(receive, problem => receive({ error: problem.message }));

  return {
    state: () => state,
    /** For the settings page: long rest and reminders. */
    command: (action, values) => desktop.command(action, values).then(update => { receive(update); return update; }),
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
