// The desktop clock owns timing and persistence. Only the presentation lives here.
import { icon } from './panel.js';
import { bindVolumes, volumeRow } from './volume.js';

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

export function createPomodoro({ desktop, sounds, onState }) {
  const root = document.getElementById('pomodoro');
  root.innerHTML = `
    <form id="focus-clock">
      <div class="focus-strip">
        <button class="focus-dial" type="button" aria-controls="focus-panel" aria-expanded="false">25:00</button>
        <button class="focus-start" type="submit" aria-label="开始专注">${icon('play')}</button>
        <button type="button" data-focus="pause" hidden>${icon('pause')}</button>
        <button type="button" data-focus="end" aria-label="结束" hidden>${icon('stop')}</button>
        <button class="focus-more" type="button" aria-controls="focus-panel" aria-expanded="false" aria-label="番茄钟设置">${icon('sliders')}</button>
      </div>
      <section class="focus-panel" id="focus-panel" aria-label="番茄钟设置" hidden>
        <div class="focus-setup">
          ${number('work','专注',99)}分
          ${number('rest','休息',99)}分
          <label><input name="rounds" type="number" min="1" max="24" required aria-label="轮数">轮</label>
        </div>
        <div class="focus-running" hidden>
          <span class="focus-stage"></span>
          <button type="button" data-focus="skip">跳过本阶段</button>
        </div>
        <details>
          <summary class="ib" aria-label="长休息和提醒">${icon('dots')}</summary>
          <div class="focus-long">${check('longEnabled','长休息')}${number('longEvery','每隔',24)}轮，${number('longRest','休息',99)}分</div>
          <div class="focus-reminders">${check('sound','阶段提示音')}${check('notifications','最小化时通知')}</div>
          ${volumeRow('chimeVolume', '铃声音量')}
          <div data-volume-note role="status"></div>
          <footer><span class="focus-total"></span><span class="focus-today"></span></footer>
        </details>
      </section>
      <div class="focus-error" role="status" hidden></div>
    </form>`;
  const $ = selector => root.querySelector(selector);
  const dial = $('.focus-dial'), panel = $('.focus-panel'), form = $('form');
  const more = $('.focus-more'), pause = $('[data-focus=pause]');
  let state, busy = false, initialized = false;
  const field = name => form.elements.namedItem(name);

  const previewSound = () => sounds.chime('preview');
  desktop.onChime(sounds.chime);
  bindVolumes(panel, sounds, {preview:previewSound});

  function values() {
    const enabled = key => !field(key).disabled;
    return Object.fromEntries([...durations.filter(enabled).map(k => [k, field(k).valueAsNumber]),
      ...toggles.filter(enabled).map(k => [k, field(k).checked])]);
  }
  function summary() {
    for (const key of ['longEvery','longRest']) {
      const disabled = !!state?.phase || !field('longEnabled').checked;
      if (disabled && state && !field(key).validity.valid) field(key).value = state.settings[key];
      field(key).disabled = disabled;
    }
    $('.focus-total').textContent = state && form.checkValidity()
      ? state.settings.rounds + ' 轮，共 ' + shortDuration(state.totalMinutes) : '';
  }
  function showControls(open) {
    panel.hidden = !open;
    for (const button of [dial, more]) button.setAttribute('aria-expanded',String(open));
    if (!open) $('details').open = false;
  }
  function collapse(focus = false) {
    if (panel.hidden) return false;
    if (!form.checkValidity() && state) {
      for (const key of durations) field(key).value = state.settings[key];
      summary();
      if (!state.phase) dial.textContent = clock(state.settings.work * 60000);
    }
    showControls(false);
    if (focus) more.focus({preventScroll:true});
    return true;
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
    $('.focus-start').hidden = !!current;
    pause.hidden = !current;
    $('[data-focus=end]').hidden = !current;
    for (const key of durations) field(key).disabled = !!current;
    field('longEnabled').disabled = !!current;
    $('.focus-long').hidden = !!current;
    $('.focus-running').hidden = !current;
    if (!!previous !== !!current) showControls(false);
    const time = clock(current?.remainingMs ?? (field('work').valueAsNumber || state.settings.work) * 60000);
    if (dial.textContent !== time) dial.textContent = time;
    dial.setAttribute('aria-label','番茄钟，' + (current?.paused ? '已暂停，' : '') + phaseNames[current?.kind ?? 'work'] + '，' + time);
    if (current) {
      $('.focus-stage').textContent = phaseNames[current.kind] + ' · 第 ' + current.round + ' / ' + state.settings.rounds + ' 轮' + (current.paused ? ' · 已暂停' : '');
      const label = current.paused ? '继续' : '暂停';
      if (pause.getAttribute('aria-label') !== label) {
        pause.setAttribute('aria-label',label);
        pause.dataset.focus = current.paused ? 'resume' : 'pause';
        pause.querySelector('use').setAttribute('href', current.paused ? '#play' : '#pause');
      }
    }
    $('.focus-today').textContent = '今日专注 ' + (state.todayMs >= 60_000 ? shortDuration(Math.floor(state.todayMs / 60_000)) : Math.floor(state.todayMs / 1000) + ' 秒');
    summary();
    onState?.(state, update);
  }
  async function command(action, settings) {
    if (busy || !state) return;
    busy = true; form.inert = true;
    try {
      receive(await desktop.command(action, { settings, phaseId: state.phase?.id }));
    } catch (problem) { error(problem.message); }
    finally { busy = false; form.inert = false; }
  }
  dial.onclick = more.onclick = () => panel.hidden ? showControls(true) : collapse();
  document.addEventListener('pointerdown',e=>{ if (!root.contains(e.target)) collapse(); });
  form.onsubmit = event => { event.preventDefault(); if (!state?.phase && form.reportValidity()) void command('start', values()); };
  form.oninput = event => {
    if (event.target.type === 'range') return;
    summary();
    if (!state?.phase && field('work').validity.valid) dial.textContent = clock(field('work').valueAsNumber*60000);
  };
  form.onchange = event => {
    if (event.target.type === 'range') return;
    if (event.target.name === 'sound' && event.target.checked) previewSound();
    if (['work', 'rest'].includes(event.target.name) && event.target.validity.valid) event.target.value = padded(event.target.valueAsNumber);
    summary();
    if (initialized && form.checkValidity()) {
      void desktop.command('settings', { settings: values() }).then(receive, problem => error(problem.message));
    }
  };
  form.onclick = event => {
    const action = event.target.closest('[data-focus]')?.dataset.focus;
    if (action) void command(action);
  };
  desktop.onState(receive);
  void desktop.command('status').then(receive, problem => error(problem.message));
  return { collapse };
}
