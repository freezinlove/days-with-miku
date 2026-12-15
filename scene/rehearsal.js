// Action rehearsal: buttons over the scene engine, for checking transitions by hand.
import {actionRoutes, actionTitles} from './performance.js';
import {createStage} from './stage.js';

const status = document.querySelector('[role=status]');
const field = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const presets = new Map([
  ['night-cel',{label:'夜晚 · 窗畔灯影',assets:'/night-assets/'}],
  ['daylight',{label:'白天',assets:'/day-assets/'}],
  ['dusk',{label:'黄昏',assets:'/dusk-assets/'}],
]);
const lighting = query.get('lighting');
const preset = presets.get(lighting);
const capture = query.has('capture');
const requestedLook = query.get('character');
const characterLook = lighting === 'daylight' &&
  ['midtone','bands','clear','cel','d2'].includes(requestedLook) ? requestedLook : undefined;

async function start() {
  const canvas = document.querySelector('canvas');
  if (preset) {
    const lookLabel = {
      midtone:' · A 提亮中间调', bands:' · B 强化三档分色',
      clear:' · C 清透动画', cel:' · D 鲜艳赛璐璐', d2:' · D2 窗光赛璐璐',
    }[characterLook] || '';
    document.title = preset.label + lookLabel + '试演 · Days with Miku';
    canvas.setAttribute('aria-label','Miku ' + preset.label + '房间实时试演');
  }
  if (capture) document.body.dataset.capture = '';
  const stage = await createStage(canvas, preset ? {
    assets:preset.assets, lighting:lighting==='night-cel' ? 'night' : lighting, characterLook,
  } : {});
  if (capture) {
    stage.setPlaying(false);
    stage.followPhone(true);
    window.daylightReview={stage,canvas};
    status.hidden=true;
    return;
  }
  const selector = field('lighting');
  for (const [key, {label}] of presets) selector.add(new Option(label, key));
  selector.value = preset ? lighting : '';
  selector.onchange = () => {
    const url = new URL(location.href);
    if (selector.value) url.searchParams.set('lighting', selector.value);
    else url.searchParams.delete('lighting');
    location.assign(url.href);
  };
  const options = field('actor-options'), library = field('clip-library');
  const timing = field('exit-timing'), timingByLoop = new Map();
  const phase = field('phase'), lastExit = field('last-exit'), reply = field('reply');
  let playing = true, replying = false;
  timing.onchange = () => timingByLoop.set(stage.state().action, timing.value);
  for (const [source, choices] of Object.entries(actionRoutes)) {
    const name = document.createElement('dt'), outgoing = document.createElement('dd'), list = document.createElement('ul');
    name.textContent = actionTitles[source] + '循环';
    for (const edge of choices) { const item = document.createElement('li'); item.textContent = edge.label; list.append(item); }
    outgoing.append(list); field('route-map').append(name, outgoing);
  }
  for (const b of library.querySelectorAll('[data-clip]')) b.onclick = () => {
    const key = b.dataset.clip;
    if (key === 'fufu-idle') stage.restartFufu();
    else if (key === 'message-bubble') stage.popBubble();
    else stage.replayCamera(key);
    library.open = false; library.querySelector('summary').focus();
    stage.redraw();
  };
  for (const b of document.querySelectorAll('[data-camera]')) b.onclick = () => { stage.shot(b.dataset.camera); stage.redraw(); };
  options.onclick = e => {
    const b = e.target.closest('button[data-edge]');
    if (b && stage.perform(b.dataset.edge, timing.value === 'random')) stage.redraw();
  };
  field('cancel-exit').onclick = () => { stage.cancel(); stage.redraw(); };
  reply.onclick = () => { replying = !replying; stage.reply(replying); };
  field('follow').onchange = e => stage.followPhone(e.target.checked);
  field('play').onclick = e => {
    playing = !playing; stage.setPlaying(playing);
    e.target.textContent = playing ? '暂停' : '继续';
  };

  let lastStatus = '', lastPhase = '';
  function refresh() {
    const s = stage.state(), cameraTarget = s.camera.target;
    if (s.action !== 'phone-reading' && replying) { replying = false; stage.reply(false); }
    const frame = Math.floor(s.frame + 1e-7);
    const phaseText = s.period ? '第 ' + Math.min(frame, s.period) + ' / ' + s.period + ' 帧' : '第 ' + frame + ' 帧';
    if (phaseText !== lastPhase) { phase.textContent = phaseText; lastPhase = phaseText; }
    const key = [s.action, s.ready, s.reply, s.destination, s.pending, s.scheduled?.edge, s.scheduled?.frame,
      s.lastExit?.edge, s.lastExit?.frame, s.lastExit?.responseFrame, cameraTarget].join('|');
    if (lastStatus === key) return;
    lastStatus = key;
    const label = actionTitles[s.action] + (s.period ? '循环' : '');
    field('action-state').textContent = s.pending ? '来信 · 等待人物反应' : s.action !== s.destination ?
      label + ' → ' + actionTitles[s.destination] : label;
    const choices = actionRoutes[s.action] || [];
    if (options.dataset.source !== s.action) {
      options.dataset.source = s.action;
      timing.value = timingByLoop.get(s.action) || 'now';
      options.replaceChildren(...choices.map(edge => {
        const b = document.createElement('button'); b.dataset.edge = edge.id; b.textContent = edge.label; return b;
      }));
    }
    for (const b of options.children) { b.disabled = !s.ready; b.setAttribute('aria-pressed', String(b.dataset.edge === s.scheduled?.edge)); }
    reply.hidden = s.action !== 'phone-reading'; reply.disabled = !s.ready; reply.setAttribute('aria-pressed', String(s.reply));
    field('timing-row').hidden = !choices.length;
    field('scheduled').textContent = s.scheduled ? '已约第 ' + s.scheduled.frame + ' 帧 · ' + s.scheduled.label : '';
    field('cancel-exit').hidden = !s.scheduled;
    lastExit.hidden = !s.lastExit;
    if (s.lastExit) {
      const exit = s.lastExit, show = f => Math.floor((f + 1e-7) * 10) / 10;
      lastExit.textContent = '上次出口 · ' + actionTitles[exit.source] + ' 第 ' + show(exit.frame) + ' / ' + exit.period +
        ' 帧 → ' + exit.label + (exit.responseFrame ? '（人物反应第 ' + show(exit.responseFrame) + ' 帧）' : '');
    }
    for (const b of document.querySelectorAll('[data-camera]')) b.setAttribute('aria-pressed', String(b.dataset.camera === cameraTarget));
  }
  setInterval(refresh, 100);
  refresh();
  window.render_game_to_text = () => JSON.stringify({...stage.state(), drawCalls:stage.renderer.info.render.calls});
  window.advanceTime = ms => stage.advance(ms);
  document.querySelector('footer').hidden = false;
  status.hidden = true;
}
start().catch(error => {
  if (capture) window.daylightReviewError = error.message;
  status.hidden = false; status.textContent = '载入失败 · ' + error.message; console.error(error);
});
