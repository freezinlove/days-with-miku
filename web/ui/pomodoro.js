import { icon } from './panel.js';

const phaseNames = { work: '专注', rest: '短休息', longRest: '长休息' };
const durations = ['work', 'rounds', 'rest', 'longEvery', 'longRest'];
const toggles = ['longEnabled', 'sound', 'notifications'];
const number = (name, label, max, unit) => `<label>${label}<span><input name="${name}" type="number" min="1" max="${max}" required>${unit}</span></label>`;
const check = (name, label) => `<label><input name="${name}" type="checkbox">${label}</label>`;
const shortDuration = minutes => {
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return [hours && hours + ' 小时', rest && rest + ' 分'].filter(Boolean).join(' ') || '0 分';
};
const clock = ms => {
  const seconds = Math.ceil(ms / 1000);
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
};

export function createPomodoro({ desktop, closePanels }) {
  const root = document.getElementById('pomodoro');
  root.innerHTML = `
    <button class="rb focus-toggle" type="button" aria-label="番茄钟" aria-controls="focus-panel" aria-expanded="false">
      ${icon('clock')}<span class="tip" aria-hidden="true">番茄钟</span>
    </button>
    <button class="focus-dial" type="button" aria-controls="focus-panel" aria-label="打开番茄钟" hidden><span>25:00</span></button>
    <section class="focus-panel" id="focus-panel" aria-labelledby="focus-title" hidden>
      <header><h2 id="focus-title">番茄钟</h2><button type="button" class="focus-fold" aria-label="收纳番茄钟" title="收纳">${icon('x')}</button></header>
      <form>
        <div class="focus-setup">
          <div class="focus-fields">${number('work', '工作时长', 99, '分')}${number('rounds', '轮数', 24, '轮')}${number('rest', '休息时长', 99, '分')}</div>
          <p class="focus-total"></p>
          <button type="submit" class="focus-primary">开始</button>
        </div>
        <div class="focus-running" hidden>
          <p class="focus-stage"></p><p class="focus-time"></p>
          <div class="focus-actions">
            <button type="button" class="focus-primary" data-focus="pause">暂停</button>
            <button type="button" class="focus-secondary" data-focus="skip">跳过</button>
            <button type="button" class="focus-secondary" data-focus="end">结束</button>
            <button type="button" class="focus-secondary" data-focus="fold">收纳</button>
          </div>
        </div>
        <details>
          <summary>更多设置</summary>
          <div class="focus-options">
            <div class="focus-long">${check('longEnabled', '启用长休息')}
              <div class="focus-fields long-fields">${number('longEvery', '每隔', 24, '轮')}${number('longRest', '长休息', 99, '分')}</div>
            </div>
            <div class="focus-reminders">${check('sound', '阶段提示音')}${check('notifications', '最小化时通知')}</div>
          </div>
        </details>
      </form>
      <div class="focus-error" role="status" hidden></div>
      <footer><span class="focus-today"></span><span class="focus-level"></span><label><progress max="100"></progress><span class="focus-xp"></span></label></footer>
    </section>`;
  const $ = selector => root.querySelector(selector);
  const toggle = $('.focus-toggle'), dial = $('.focus-dial'), panel = $('.focus-panel'), form = $('form');
  const field = name => form.elements.namedItem(name);
  let state, mode = 'stowed', busy = false, initialized = false;

  function values() {
    return Object.fromEntries([...durations.map(k => [k, field(k).valueAsNumber]), ...toggles.map(k => [k, field(k).checked])]);
  }
  function summary() {
    $('.long-fields').hidden = !field('longEnabled').checked;
    $('.focus-total').textContent = state && form.checkValidity()
      ? state.settings.rounds + ' 轮，共 ' + shortDuration(state.totalMinutes) : '';
  }
  function show(next, focus = false) {
    mode = next;
    toggle.hidden = next === 'dial'; dial.hidden = next !== 'dial'; panel.hidden = next !== 'panel';
    toggle.classList.toggle('on', next === 'panel'); toggle.setAttribute('aria-expanded', String(next === 'panel'));
    if (focus) (next === 'panel' ? $('.focus-fold') : next === 'dial' ? dial : toggle).focus({ preventScroll: true });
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
      for (const key of durations) field(key).value = state.settings[key];
      for (const key of toggles) field(key).checked = state.settings[key];
      initialized = true;
      if (current && mode !== 'panel') show('dial');
    }
    if (previous && !current) {
      const focused = root.contains(document.activeElement);
      show('stowed', focused);
    }
    form.inert = busy;
    $('.focus-setup').hidden = !!current;
    for (const key of durations) field(key).disabled = !!current;
    field('longEnabled').disabled = !!current;
    $('.focus-long').hidden = !!current;
    $('.focus-running').hidden = !current;
    if (current) {
      const time = clock(current.remainingMs);
      if (dial.firstElementChild.textContent !== time) dial.firstElementChild.textContent = time;
      dial.dataset.kind = current.kind;
      dial.style.setProperty('--remaining', current.remainingMs / current.durationMs * 100 + '%');
      dial.setAttribute('aria-label', '打开番茄钟，' + (current.paused ? '已暂停，' : '') + phaseNames[current.kind] + '，' + time);
      $('.focus-stage').textContent = phaseNames[current.kind] + ' · 第 ' + current.round + ' / ' + state.settings.rounds + ' 轮' + (current.paused ? ' · 已暂停' : '');
      $('.focus-time').textContent = time;
      const pause = $('.focus-running .focus-primary');
      pause.dataset.focus = current.paused ? 'resume' : 'pause';
      pause.textContent = current.paused ? '继续' : '暂停';
    }
    $('.focus-today').textContent = '今日专注 ' + (state.todayMs >= 60_000 ? shortDuration(Math.floor(state.todayMs / 60_000)) : Math.floor(state.todayMs / 1000) + ' 秒');
    $('.focus-level').textContent = '陪伴 Lv.' + state.level;
    $('progress').value = state.xp;
    $('.focus-xp').textContent = state.xp + '/100 XP';
    summary();
  }
  async function command(action, settings) {
    if (busy || !state) return;
    busy = true; form.inert = true;
    const phaseId = state.phase?.id;
    try {
      receive(await desktop.command(action, { settings, phaseId }));
      if (action === 'start' && state.phase) show('dial', true);
    } catch (problem) { error(problem.message); }
    finally { busy = false; form.inert = false; }
  }
  const open = () => { closePanels(); show('panel', true); };
  toggle.onclick = () => mode === 'panel' ? show('stowed', true) : open();
  dial.onclick = open;
  $('.focus-fold').onclick = () => show('stowed', true);
  form.onsubmit = event => { event.preventDefault(); if (form.reportValidity()) void command('start', values()); };
  form.oninput = summary;
  form.onchange = () => {
    if (initialized && form.checkValidity()) {
      void desktop.command('settings', { settings: values() }).then(receive, problem => error(problem.message));
    }
  };
  form.onclick = event => {
    const action = event.target.closest('[data-focus]')?.dataset.focus;
    if (action === 'fold') show('stowed', true);
    else if (action) void command(action);
  };
  desktop.onState(receive);
  void desktop.command('status').then(receive, problem => error(problem.message));
  return {
    collapse(focus = false) {
      if (mode !== 'panel') return false;
      show(state?.phase ? 'dial' : 'stowed', focus);
      return true;
    },
  };
}
