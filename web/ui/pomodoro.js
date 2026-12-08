// Focus together: the rail button (phase progress ring, one-line tip) and its panel on the
// paper surface. The clock itself runs in the desktop main process; this only shows and asks.
import { header, icon } from './panel.js';

const phaseNames = { work: '专注', rest: '休息', longRest: '长休息' };
const durations = ['work', 'rounds', 'rest', 'longEvery', 'longRest'];
const toggles = ['longEnabled', 'sound', 'notifications'];
const padded = n => String(n).padStart(2, '0');
const number = (name, label, max) => `<label class="focus-num"><input name="${name}" type="number" min="1" max="${max}" required><span>${label}</span></label>`;
const check = (name, label) => `<label><input name="${name}" type="checkbox">${label}</label>`;
const minutesText = minutes => {
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return [hours && hours + ' 小时', rest && rest + ' 分钟'].filter(Boolean).join(' ') || '0 分钟';
};
export const clock = ms => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return padded(Math.floor(seconds / 60)) + ':' + padded(seconds % 60);
};
/** "专注 · 第 2/4 轮 · 24:59", the button tip and the panel subtitle. */
function line(state) {
  const phase = state?.phase;
  if (!phase) return '番茄钟';
  return [phaseNames[phase.kind], `第 ${phase.round}/${state.settings.rounds} 轮`, clock(phase.remainingMs), phase.paused && '已暂停'].filter(Boolean).join(' · ');
}
const todayText = ms => '今日专注 ' + (ms >= 60_000 ? minutesText(Math.floor(ms / 60_000)) : Math.floor(ms / 1000) + ' 秒');

export function createPomodoro({ desktop, onState }) {
  const root = document.getElementById('pomodoro');
  root.innerHTML = `<button class="rb focus-btn" data-open="focus" aria-label="番茄钟">
    <svg class="focus-ring" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="17" pathLength="100"/></svg>
    ${icon('clock')}<span class="tip" aria-hidden="true">番茄钟</span></button>`;
  const button = root.firstElementChild, ring = button.querySelector('circle'), tip = button.querySelector('.tip');
  let state, error = '';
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
    onState?.(state);
    for (const fn of listeners) fn();
  }
  desktop.onState(receive);
  void desktop.command('status').then(receive, problem => receive({ error: problem.message }));

  const panel = {
    render(el, _params, nav) {
      el.innerHTML = header({ title: '番茄钟', sub: '和她一起专注' }) + `<form class="wb pad focus-form" novalidate>
        <div class="focus-now" hidden><b class="focus-clock"></b><span class="focus-stage"></span></div>
        <div class="focus-fields">${number('work', '分钟专注', 99)}${number('rest', '分钟休息', 99)}${number('rounds', '轮', 24)}</div>
        <p class="focus-total"></p>
        <div class="focus-actions">
          <button type="submit" class="b1" data-focus="start">开始</button>
          <button type="button" class="b1" data-focus="pause">暂停</button>
          <button type="button" class="b2" data-focus="skip">跳过</button>
          <button type="button" class="b2" data-focus="end">结束</button>
        </div>
        <details class="focus-more"><summary>长休息与提醒</summary>
          <div class="focus-options">${check('longEnabled', '启用长休息')}
            <div class="focus-long">${number('longEvery', '轮一次', 24)}${number('longRest', '分钟长休息', 99)}</div>
            ${check('sound', '阶段提示音')}${check('notifications', '最小化时通知')}</div>
        </details>
        <p class="bad focus-error" role="status" hidden></p>
        <p class="focus-today"></p>
      </form>`;
      const form = el.querySelector('form'), $ = selector => el.querySelector(selector);
      const field = name => form.elements.namedItem(name);
      let filled = false, busy = false;
      const values = () => Object.fromEntries([...durations.map(k => [k, field(k).valueAsNumber]), ...toggles.map(k => [k, field(k).checked])]);
      function draw() {
        if (!state) return;
        if (!filled) {
          for (const key of durations) field(key).value = state.settings[key];
          for (const key of toggles) field(key).checked = state.settings[key];
          filled = true;
        }
        const phase = state.phase;
        el.querySelector('.wh .tb span').textContent = phase ? line(state) : '和她一起专注';
        $('.focus-now').hidden = !phase;
        if (phase) {
          $('.focus-now').dataset.kind = phase.kind;
          $('.focus-clock').textContent = clock(phase.remainingMs);
          $('.focus-stage').textContent = `${phaseNames[phase.kind]} · 第 ${phase.round} / ${state.settings.rounds} 轮${phase.paused ? ' · 已暂停' : ''}`;
        }
        for (const key of [...durations, 'longEnabled']) field(key).disabled = !!phase;
        $('.focus-long').hidden = !field('longEnabled').checked;
        $('[data-focus=start]').hidden = !!phase;
        const pause = $('[data-focus=pause]');
        pause.hidden = !phase;
        pause.textContent = phase?.paused ? '继续' : '暂停';
        $('[data-focus=skip]').hidden = $('[data-focus=end]').hidden = !phase;
        $('.focus-total').textContent = phase || !form.checkValidity() ? '' : `${state.settings.rounds} 轮，共 ${minutesText(state.totalMinutes)}`;
        $('.focus-today').textContent = todayText(state.todayMs);
        $('.focus-error').hidden = !error;
        $('.focus-error').textContent = error;
      }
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
      listeners.add(draw);
      draw();
      return () => { listeners.delete(draw); };
    },
  };

  return {
    panel,
    state: () => state,
    setOpen(open) { button.classList.toggle('on', open); },
  };
}
