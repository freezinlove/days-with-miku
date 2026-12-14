// Desktop entry: wires the live room, backend facts, the director and the interface together.
import { updateRunPreview } from '../../dist/preview.js';
import { Director, roomAction, startupGreeting } from '../director/director.js';
import { createStore } from './store.js';
import { chatFilePath, createChat } from '../ui/chat.js';
import { modelSettings } from '../ui/models.js';
import { createPanel, icon } from '../ui/panel.js';
import { tasksPanel, taskPanel, localFilePanel } from '../ui/tasks.js';
import { skillsPanel, skillPanel } from '../ui/skills.js';
import { settingsPanel } from '../ui/settings.js';
import { resourceAddPanel, resourcePanel } from '../ui/resources.js';
import { openTaskResult } from '../ui/result-tabs.js';
import { createAnnotator } from '../ui/annotate.js';
import { createMusic } from '../ui/music.js';
import { createSounds } from '../ui/sound.js';
import { diaryPanel } from '../ui/diary.js';
import { createPomodoro } from '../ui/pomodoro.js';
import { createHerNow } from '../ui/her-now.js';
import { games } from '../games/index.js';
import { applyAvatar } from '../ui/avatar.js';

const desktop = window.miku;
const api = (path, body) => desktop.request(path, body);
const $ = id => document.getElementById(id);
const store = createStore(updateRunPreview);
applyAvatar();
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

  let stage, crt, music;
  const currentAction = (scene = stage?.state()) => document.hidden ? null : roomAction(scene?.action);
  const { startupVoice, next: nextGreeting } = startupGreeting(localStorage.getItem('miku-introduced'));
  const sounds = createSounds({ startupVoice, volume: () => music?.volume() ?? 0 });
  const chat = createChat({
    store, api, desktop, currentAction,
    onOpenTask: params => openTaskResult(nav,params),
    onSent: () => { userSendAt = Date.now(); sounds.play('send'); },
    onHer: () => sounds.play('receive'),
    onLink: href => {
      // Her internal links open our own panels; they never reach the system.
      const inner = /^miku:(skill\/(.+)|settings\/(resources|model))$/.exec(href);
      if (inner) return inner[2] ? openSkill(decodeURIComponent(inner[2])) : nav.open('settings', { page: inner[3] === 'model' ? 'model' : 'ext' }, { replace: true });
      if (href.startsWith('miku:')) return;
      const file = chatFilePath(href);
      if (file) {
        nav.open('localFile',{file},{replace:nav.current()?.kind === 'localFile'});
      } else desktop.shell.open(href).catch(error => chat.system(error.message));
    },
  });
  const models = modelSettings({ store, api, onAvailability: ready => chat.setEnabled(ready, '先在设置里选好 Miku 用的模型') });
  chat.setEnabled(false, '正在读取模型设置…');
  music = createMusic({ desktop, api, onVolume: sounds.syncVolume, onChange: state => crt?.update(state) });
  // The desk speaker in the room follows the music.
  setInterval(() => { if (!stage) return; const { loud, beat } = music.level(); stage.speaker(loud, beat); }, 50);
  const annotate = createAnnotator({ chat, desktop });
  let focus = null;
  const pomodoro = createPomodoro({ desktop: desktop.pomodoro, onState: state => {
    const phase = state?.phase;
    focus = phase ? { kind: phase.kind, round: phase.round, rounds: state.settings.rounds, remainingMs: phase.remainingMs, durationMs: phase.durationMs, paused: phase.paused } : null;
    crt?.update({ focus });
  } });
  let panelShown = false;
  const nav = createPanel({
    // Sample once. Reclining with the handheld puts her much farther to the right.
    enterLead: () => (stage?.head()?.x > innerWidth * .78 ? 650 : 320),
    panels: {
      diary: diaryPanel({ api, store }),
      tasks: tasksPanel({ store }), task: taskPanel({ store, api, desktop, chat, annotate, onPlayback: music.duck }),
      localFile: localFilePanel({desktop,chat,onPlayback:music.duck}),
      skills: skillsPanel({ api, store }), skill: skillPanel({ api, store, onChanged: refreshSkills, onOpenTask: openSourceTask }),
      settings: settingsPanel({ api, desktop, music, models, store }), resource: resourcePanel({ api, desktop, store }), resourceAdd: resourceAddPanel({ api, desktop }),
    },
    onChange: top => {
      document.body.classList.toggle('panel-open', !!top);
      if (!!top !== panelShown) { panelShown = !!top; sounds.play(top ? 'open' : 'close'); }
      if (top) { choosingMusic = false; pomodoro.collapse(); }
      if (top?.kind === 'skills' || top?.kind === 'skill') { localStorage.setItem('skills-seen-at', String(Date.now())); skillDot(); }
      if (top?.kind === 'tasks' || top?.kind === 'task') localStorage.setItem('tasks-seen-at', String(Date.now()));
      renderRail();
      direct();
    },
  });

  // ---- right rail ----
  // 任务: a red dot for a task that started or finished since the list was last opened; a turning ring while any runs.
  if (!localStorage.getItem('tasks-seen-at')) localStorage.setItem('tasks-seen-at', String(Date.now()));
  function taskSignals() {
    const seenAt = Number(localStorage.getItem('tasks-seen-at'));
    return { busy: store.activeWorkers() > 0, fresh: store.latestTaskAt() > seenAt };
  }
  // Keep controls mounted across navigation so focus, hover and the running ring are continuous.
  const railButton = (name, glyph, label, dim = false) =>
    `<button class="rb${dim ? ' dim' : ''}" data-open="${name}">${icon(glyph)}<span class="tip">${label}</span></button>`;
  $('rail-actions').innerHTML = railButton('tasks','list','任务') + railButton('skills','book','做法') + railButton('diary','diary','日记');
  $('rail-low').innerHTML = railButton('hide','eye','只看她',true) + railButton('settings','gear','设置',true);
  const rail = name => document.querySelector(`.rb[data-open="${name}"]`);
  function mark(button, visible, ...classes) {
    const current = button.querySelector('.' + classes[0]);
    if (!visible) current?.remove();
    else if (!current) button.append(Object.assign(document.createElement('span'), { className: classes.join(' ') }));
  }
  let railKey = '';
  function renderRail() {
    const kind = nav.current()?.kind, tasksOpen = kind === 'tasks' || kind === 'task';
    if (tasksOpen) localStorage.setItem('tasks-seen-at', String(Date.now()));
    const { busy, fresh } = taskSignals();
    railKey = [kind, busy, fresh && !tasksOpen, pendingSkills].join('|');
    rail('tasks').classList.toggle('on',tasksOpen);
    rail('skills').classList.toggle('on',kind === 'skills' || kind === 'skill');
    rail('diary').classList.toggle('on',kind === 'diary');
    rail('settings').classList.toggle('on',['settings','resource','resourceAdd'].includes(kind));
    mark(rail('tasks'), busy, 'ring');
    mark(rail('tasks'), fresh && !tasksOpen, 'dot', 'red');
    mark(rail('skills'), pendingSkills, 'dot');
  }
  // The 做法 dot: candidates waiting for the user, or ones applied on their own since the panel was last opened.
  if (!localStorage.getItem('skills-seen-at')) localStorage.setItem('skills-seen-at', String(Date.now()));
  let candidates = [];
  function skillDot() {
    const seenAt = Number(localStorage.getItem('skills-seen-at'));
    pendingSkills = candidates.some(c => c.status === 'pending' || c.status === 'applied' && c.auto && Date.parse(c.createdAt) > seenAt);
    renderRail();
  }
  async function refreshSkills() {
    ({ candidates } = await api('/skills').catch(() => ({ candidates: [] })));
    if (nav.current()?.kind === 'skills' || nav.current()?.kind === 'skill') localStorage.setItem('skills-seen-at', String(Date.now()));
    skillDot();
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
    const same = open === kind || (kind === 'tasks' && open === 'task') || (kind === 'skills' && open === 'skill') || (kind === 'settings' && (open === 'resource' || open === 'resourceAdd'));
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
    choosingMusic = true;
    nav.close();
    crt.show(tab, gameId);
    direct();
    if (tab === 'games') void refreshBoard();
  }
  function leaveCrt() { choosingMusic = false; direct(); }
  $('back-scene').onclick = leaveCrt;
  // The CRT shows its list once the camera has arrived; leaving switches it back at once.
  let crtMode = 'now';
  function syncShot() {
    const camera = stage.state().camera;
    stage.setMaxFps(camera.target === 'portrait' && camera.arrived ? 30 : 60);
    const mode = camera.target === 'crt' && camera.arrived ? 'list' : 'now';
    if (mode !== crtMode) { crtMode = mode; crt.update({ mode }); }
    if (camera.target === shot) return;
    if (camera.target === 'crt' || shot === 'crt') sounds.play(camera.target === 'crt' ? 'open' : 'close');
    shot = camera.target;
    document.body.dataset.shot = shot;
    hint.hidden = true;
    $('back-scene').hidden = shot !== 'crt';
  }

  // ---- pointer on the room: the CRT opens radio and games; in the CRT shot tabs, songs and games ----
  const canvas = $('stage'), hint = $('hint');
  const actionable = target => target && !target.glass;
  canvas.addEventListener('pointermove', event => {
    herNow.pointer(shot === 'main' ? { x: event.clientX, y: event.clientY } : null);
    const target = crt?.hit(event.clientX, event.clientY) ?? null;
    canvas.style.cursor = shot === 'main' ? (target ? 'pointer' : 'default') : actionable(target) ? 'pointer' : 'default';
    if (shot === 'crt') crt.hover(target);
    hint.hidden = !(shot === 'main' && target);
    if (!hint.hidden) { hint.textContent = '电台 · 游戏'; hint.style.left = event.clientX + 'px'; hint.style.top = event.clientY + 'px'; }
  });
  canvas.addEventListener('pointerleave', () => { hint.hidden = true; herNow.pointer(null); });
  canvas.addEventListener('click', event => {
    const target = crt?.hit(event.clientX, event.clientY) ?? null;
    if (!target) return;
    if (shot === 'main') return openCrt();
    if (shot !== 'crt') return;
    if (actionable(target)) sounds.play('click');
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

  // ---- interface sounds: buttons click, switches flip; panels, the CRT and messages sound above ----
  document.addEventListener('click', event => {
    // Native buttons can disable themselves during this click (e.g. the final page).
    // Text and stickers get their own feedback on receipt.
    if (event.target.closest('button:not(#send-btn, [data-sticker]), [role=button], a[href], a[data-href]')) sounds.play('click');
  });
  document.addEventListener('change', event => {
    if (event.target.matches('input[type=checkbox]')) sounds.play(event.target.checked ? 'on' : 'off');
  });

  // ---- hide interface ----
  function hideUi(on) { document.body.classList.toggle('ui-hidden', on); $('ui').inert = on; hint.hidden = true; }
  document.addEventListener('pointerdown', event => {
    if (document.body.classList.contains('ui-hidden')) { event.preventDefault(); hideUi(false); }
  }, true);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (document.body.classList.contains('ui-hidden')) return hideUi(false);
    if (document.querySelector('.cm.open, :popover-open')) return;
    if (pomodoro.collapse(true)) return;
    if (nav.current()) return ['task', 'skill', 'resource', 'resourceAdd'].includes(nav.current().kind) ? nav.back() : nav.close();
    if (shot === 'crt') return leaveCrt();
  });

  // ---- the line over her head: what is running, while the pointer rests on her head ----
  const herNow = createHerNow({ store, parent: $('ui') });

  // ---- director: product facts → performer and camera ----
  const director = new Director({ startupVoice });
  // Only changes go over the bridge. Keep one report in flight and resync on a new snapshot.
  let reportedAction = null, reportingAction = false;
  function reportAction(action) {
    if (!store.state.connected || reportingAction || action === reportedAction) return;
    reportedAction = action;
    reportingAction = true;
    const send = () => api('/room-action', { action }).catch(() => null);
    void send().then(result => {
      if (!result && store.state.connected && reportedAction === action && currentAction() === action) return send();
    }).finally(() => { reportingAction = false; });
  }
  document.addEventListener('visibilitychange', () => reportAction(currentAction()));
  function direct() {
    if (!stage) return;
    const run = store.companionRun();
    const scene = stage.state();
    reportAction(currentAction(scene));
    const out = director.step({
      now: Date.now(), workers: store.activeWorkers(),
      companionRunning: !!run, companionStreaming: !!run && !!store.preview(run.id)?.text,
      companionRunId: run?.id, companionSource: run?.source, companionTrigger: run?.trigger, outreach: run?.source === 'review',
      revealing: chat.revealing(), choosingMusic, userSendAt, inputBusy: chat.busy(), chatOpen: chat.expanded(),
      panelOpen: !!nav.current(), hour: new Date().getHours(),
      ownTime: !!store.state.activity?.running, focusing: focus?.kind === 'work' && !focus.paused, pomodoro: !!focus,
    }, scene);
    if (out.voice) sounds.play(out.voice);
    stage.followPhone(out.follow);
    stage.reply(out.reply);
    if (out.shot) stage.shot(out.shot);
    if (out.perform) stage.perform(out.perform, false, !!out.quiet);
    chat.holdReply(out.holdReply);
    herNow.update(shot === 'main' && !document.body.classList.contains('ui-hidden') ? stage.head() : null);
    if (out.herPlay) void api('/arcade', { herPlay: true }).then(result => receiveBoard(result.board), () => {});
    syncShot();
  }
  setInterval(direct, 100);

  // Handles for the desktop check script (scripts/check-desktop-companion.mjs) only.
  window.mikuCheck = {
    openCrt, leaveCrt, playGame: id => crt?.play(games.find(game => game.id === id)), playing: () => !!crt?.playing(),
    scene: () => stage?.state(), shot: () => shot, head: () => stage?.head(),
  };

  // ---- connection and first use ----
  store.subscribe((state, events = []) => {
    document.body.classList.toggle('offline', !state.connected);
    if (events.some(event => event.type === 'snapshot')) {
      music.reconnect();
      reportedAction = null;
      reportAction(currentAction());
    }
    const kind = nav.current()?.kind, { busy, fresh } = taskSignals();
    if ([kind, busy, fresh && kind !== 'tasks' && kind !== 'task', pendingSkills].join('|') !== railKey) renderRail();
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
      stage = await createStage(canvas, { assets: '/assets/', fit: 'cover', onCameraCue: direct });
      crt = createCrtScreen(stage, { onScore: submitScore });
      crt.update({ ...music.state(), focus, games: boardRows() });
      void refreshBoard();
      direct();
      loading.hidden = true;
      if (nextGreeting) localStorage.setItem('miku-introduced', nextGreeting);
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
