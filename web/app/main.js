// Desktop entry: wires the live room, backend facts, the director and the interface together.
import { updateRunPreview } from '../../dist/preview.js';
import { Director } from '../director/director.js';
import { createStore } from './store.js';
import { createChat } from '../ui/chat.js';
import { modelSettings } from '../ui/models.js';
import { createPanel, icon } from '../ui/panel.js';
import { tasksPanel, taskPanel, localFilePanel } from '../ui/tasks.js';
import { skillsPanel, skillPanel } from '../ui/skills.js';
import { settingsPanel } from '../ui/settings.js';
import { resourcePanel } from '../ui/resources.js';
import { openTaskResult } from '../ui/result-tabs.js';
import { createAnnotator } from '../ui/annotate.js';
import { createMusic } from '../ui/music.js';
import { createPomodoro } from '../ui/pomodoro.js';
import { games } from '../games/index.js';

const desktop = window.miku;
const api = (path, body) => desktop.request(path, body);
const $ = id => document.getElementById(id);
const store = createStore(updateRunPreview);
let userSendAt = 0, pendingSkills = false;

async function start() {
  const firstSnapshot = new Promise(resolve => desktop.onEvent(event => {
    store.apply(event);
    if (event.type === 'snapshot') resolve();
  }));
  desktop.onConnection(connected => {
    store.setConnected(connected);
    if (!connected && !store.state.companionId) $('loading').querySelector('span').textContent = '正在重新连接后台…';
  });
  await firstSnapshot;

  let stage, crt;
  const chat = createChat({
    store, api, desktop,
    onOpenTask: params => openTaskResult(nav,params),
    onSent: () => { userSendAt = Date.now(); },
    onLink: href => {
      // Her internal links open our own panels; they never reach the system.
      const inner = /^miku:(skill\/(.+)|settings\/(resources|model))$/.exec(href);
      if (inner) return inner[2] ? openSkill(decodeURIComponent(inner[2])) : nav.open('settings', { page: inner[3] === 'model' ? 'model' : 'ext' }, { replace: true });
      const arcade = /^miku:arcade\/(.+)$/.exec(href);
      if (arcade) return openCrt('games', decodeURIComponent(arcade[1]));
      const song = /^miku:music\/(.+)$/.exec(href);
      if (song) return void music.playFile(decodeURIComponent(song[1])).catch(error => chat.system(error.message));
      if (href.startsWith('miku:')) return;
      if (/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(href)) {
        let file = href;
        try { file = decodeURIComponent(href); } catch { /* Literal filename. */ }
        nav.open('localFile',{file},{replace:nav.current()?.kind === 'localFile'});
      } else desktop.shell.open(href).catch(error => chat.system(error.message));
    },
  });
  const models = modelSettings({ store, api, onAvailability: ready => chat.setEnabled(ready, '先在设置里选好 Miku 用的模型') });
  chat.setEnabled(false, '正在读取模型设置…');
  const music = createMusic({ desktop, api, onChange: state => crt?.update(state), onOpenCrt: () => openCrt('radio') });
  const annotate = createAnnotator({ chat, desktop });
  let focus = null;
  const pomodoro = createPomodoro({ desktop: desktop.pomodoro, onState: state => {
    const phase = state?.phase;
    focus = phase ? { kind: phase.kind, round: phase.round, rounds: state.settings.rounds, remainingMs: phase.remainingMs, durationMs: phase.durationMs, paused: phase.paused } : null;
    crt?.update({ focus });
  } });
  const nav = createPanel({
    panels: {
      tasks: tasksPanel({ store }), task: taskPanel({ store, api, desktop, chat, annotate, onPlayback: music.duck }),
      localFile: localFilePanel({desktop,chat,onPlayback:music.duck}),
      skills: skillsPanel({ api, store }), skill: skillPanel({ api, store, onChanged: refreshSkills, onOpenTask: openSourceTask }),
      settings: settingsPanel({ api, desktop, music, models, store }), resource: resourcePanel({ api, desktop, store }),
      focus: pomodoro.panel,
    },
    onChange: top => { if (top) choosingMusic = false; pomodoro.setOpen(top?.kind === 'focus'); renderRail(); stage?.setMaxFps(top ? 30 : 60); },
  });

  // ---- right rail ----
  function renderRail() {
    const kind = nav.current()?.kind;
    $('rail-actions').innerHTML = `
      <button class="rb ${kind === 'tasks' || kind === 'task' ? 'on' : ''}" data-open="tasks">${icon('list')}<span class="tip">任务</span></button>
      <button class="rb ${kind === 'skills' || kind === 'skill' ? 'on' : ''}" data-open="skills">${icon('book')}${pendingSkills ? '<span class="dot"></span>' : ''}<span class="tip">做法</span></button>`;
    $('rail-low').innerHTML = `
      <button class="rb dim" data-open="hide">${icon('eye')}<span class="tip">只看她</span></button>
      <button class="rb dim ${kind === 'settings' || kind === 'resource' ? 'on' : ''}" data-open="settings">${icon('gear')}<span class="tip">设置</span></button>`;
  }
  async function refreshSkills() {
    const { candidates } = await api('/skills').catch(() => ({ candidates: [] }));
    pendingSkills = candidates.some(c => c.status === 'pending');
    renderRail();
  }
  // From her link: open the list, then the candidate, so back lands on the list.
  function openSkill(id) {
    if (nav.current()?.kind !== 'skills') nav.open('skills', {}, { replace: true });
    nav.open('skill', { id });
  }
  function openSourceTask(sessionId) {
    const task = store.tasks().find(item => item.sessionId === sessionId);
    if (task) openTaskResult(nav, { id: task.id });
  }
  document.addEventListener('click', event => {
    const b = event.target.closest('[data-open]');
    if (!b) return;
    const kind = b.dataset.open, open = nav.current()?.kind;
    if (kind === 'hide') return hideUi(true);
    const same = open === kind || (kind === 'tasks' && open === 'task') || (kind === 'skills' && open === 'skill') || (kind === 'settings' && open === 'resource');
    same ? nav.close() : nav.open(kind, {}, { replace: true });
  });

  // ---- arcade: the CRT's games and both players' boards ----
  let board = { games: [] };
  const boardRows = () => games.map(def => ({ id: def.id, name: def.name, help: def.help,
    ...(board.games.find(item => item.id === def.id) ?? { you: [], her: [] }) }));
  function receiveBoard(next) { if (next?.games) board = next; crt?.update({ games: boardRows() }); }
  const refreshBoard = () => api('/arcade').then(receiveBoard, () => {});
  const submitScore = (game, score) => api('/arcade', { game, score }).then(result => receiveBoard(result.board), error => chat.system(error.message));

  // ---- shots ----
  let shot = 'main', choosingMusic = false;
  function openCrt(tab = 'radio', gameId) {
    if (!crt) return;
    nav.close(); choosingMusic = true;
    crt.show(tab, gameId);
    if (tab === 'games') void refreshBoard();
  }
  function leaveCrt() { choosingMusic = false; }
  $('back-scene').onclick = leaveCrt;
  function syncShot() {
    const target = stage.state().camera.target;
    if (target === shot) return;
    shot = target;
    document.body.dataset.shot = shot;
    hint.hidden = true;
    $('back-scene').hidden = shot !== 'crt';
    crt.update({ mode: shot === 'crt' ? 'list' : 'now' });
  }

  // ---- pointer on the room: the CRT opens radio and games; in the CRT shot tabs, songs and games ----
  const canvas = $('stage'), hint = $('hint');
  const actionable = target => target && !target.glass;
  canvas.addEventListener('pointermove', event => {
    const target = crt?.hit(event.clientX, event.clientY) ?? null;
    canvas.style.cursor = shot === 'main' ? (target ? 'pointer' : 'default') : actionable(target) ? 'pointer' : 'default';
    if (shot === 'crt') crt.hover(target);
    hint.hidden = !(shot === 'main' && target);
    if (!hint.hidden) { hint.textContent = '电台 · 游戏'; hint.style.left = event.clientX + 'px'; hint.style.top = event.clientY + 'px'; }
  });
  canvas.addEventListener('pointerleave', () => { hint.hidden = true; });
  canvas.addEventListener('click', event => {
    const target = crt?.hit(event.clientX, event.clientY) ?? null;
    if (!target) return;
    if (shot === 'main') return openCrt();
    if (shot !== 'crt') return;
    if (target.tab) { crt.show(target.tab); if (target.tab === 'games') void refreshBoard(); }
    else if (target.track !== undefined) void music.play(target.track);
    else if (target.game !== undefined) crt.play(games[target.game]);
  });
  canvas.addEventListener('wheel', event => { if (shot === 'crt') crt.scroll(Math.sign(event.deltaY)); });
  // A game on the CRT takes the keyboard while it runs; Escape ends it without a score.
  const typingTarget = event => event.target.closest?.('input, textarea, select, [contenteditable]');
  for (const type of ['keydown', 'keyup']) document.addEventListener(type, event => {
    if (!crt?.playing() || shot !== 'crt' || typingTarget(event)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.code === 'Escape') { if (type === 'keydown') crt.quit(); return; }
    crt.key(event.code, type === 'keydown');
  }, true);

  // ---- hide interface ----
  function hideUi(on) { document.body.classList.toggle('ui-hidden', on); $('ui').inert = on; hint.hidden = true; }
  document.addEventListener('pointerdown', event => {
    if (document.body.classList.contains('ui-hidden')) { event.preventDefault(); hideUi(false); }
  }, true);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (document.body.classList.contains('ui-hidden')) return hideUi(false);
    if (document.querySelector('.cm.open, :popover-open')) return;
    if (nav.current()) return ['task', 'skill', 'resource'].includes(nav.current().kind) ? nav.back() : nav.close();
    if (shot === 'crt') return leaveCrt();
  });

  // ---- her monitor: worker steps and her own time's steps, in arrival order ----
  let steps = [], stepCount = 0;
  function addStep(text) { steps = [...steps, { key: String(++stepCount), text: text.trim() }].slice(-12); }
  store.subscribe((state, events = []) => {
    const taskRuns = new Set([...state.tasks.values()].map(task => task.runId));
    for (const event of events) {
      if (event.type === 'tool-start' && taskRuns.has(event.runId)) addStep(`${event.name} ${event.detail || ''}`);
      if (event.type === 'activity' && event.activity?.step) addStep(`${event.activity.step.tool} ${event.activity.step.detail || ''}`);
    }
    chat.setActivity(state.activity);
  });

  // ---- director: product facts → performer and camera ----
  const director = new Director();
  setInterval(() => {
    if (!stage) return;
    const run = store.companionRun();
    const scene = stage.state();
    const out = director.step({
      now: Date.now(), workers: store.activeWorkers(),
      companionRunning: !!run, companionStreaming: !!run && !!store.preview(run.id)?.text,
      companionRunId: run?.id, companionSource: run?.source, outreach: run?.source === 'review',
      choosingMusic, userSendAt, inputBusy: chat.busy(), panelOpen: !!nav.current(), hour: new Date().getHours(),
      ownTime: !!store.state.activity?.running, focusing: focus?.kind === 'work' && !focus.paused, steps,
    }, scene);
    stage.followPhone(out.follow);
    stage.reply(out.reply);
    if (out.shot) stage.shot(out.shot);
    if (out.perform) stage.perform(out.perform);
    chat.holdReply(out.holdReply);
    stage.screen(out.screen);
    if (out.herPlay) void api('/arcade', { herPlay: true }).then(result => receiveBoard(result.board), () => {});
    syncShot();
  }, 100);

  // Handles for the desktop check script (scripts/check-desktop-companion.mjs) only.
  window.mikuCheck = {
    openCrt, leaveCrt, playGame: id => crt?.play(games.find(game => game.id === id)), playing: () => !!crt?.playing(),
    scene: () => stage?.state(), shot: () => shot,
  };

  // ---- connection and first use ----
  store.subscribe((state, events = []) => {
    document.body.classList.toggle('offline', !state.connected);
    // The backend announces candidate changes; a fresh snapshot (reconnect) may hide one.
    if (events.some(event => event.type === 'skills' || event.type === 'snapshot')) void refreshSkills();
  });
  renderRail();
  void refreshSkills();
  const loading = $('loading'), retry = $('retry-room');
  async function loadRoom() {
    retry.disabled = true;
    loading.querySelector('span').textContent = '正在载入房间…';
    try {
      const [{ createStage }, { createCrtScreen }] = await Promise.all([import('../../scene/stage.js'), import('../../scene/crt-screen.js')]);
      const canvas = document.querySelector('#stage canvas').cloneNode(false);
      $('stage').replaceChildren(canvas);
      stage = await createStage(canvas, { assets: '/assets/', fit: 'cover' });
      crt = createCrtScreen(stage, { onScore: submitScore });
      crt.update({ ...music.state(), focus, games: boardRows() });
      void refreshBoard();
      stage.setMaxFps(nav.current() ? 30 : 60);
      loading.hidden = true;
    } catch (error) {
      stage?.dispose(); stage = crt = undefined;
      loading.querySelector('span').textContent = '房间加载失败';
      retry.hidden = false; retry.disabled = false;
      console.error(error);
    }
  }
  loading.classList.add('room-status');
  retry.onclick = loadRoom;
  void loadRoom();
  await music.reload();
  if (await models.refresh().catch(() => false)) chat.setEnabled(true);
  else {
    chat.setEnabled(false, '先在设置里接上模型');
    nav.open('settings', { page: 'model' });
  }

}

start().catch(error => {
  $('loading').querySelector('span').textContent = '载入失败：' + error.message;
  console.error(error);
});
