// Desktop entry: wires the live room, backend facts, the director and the interface together.
import { updateRunPreview } from '../../dist/preview.js';
import { Director, roomAction, openingForDay, startupGreeting } from '../director/director.js';
import { VoiceDirector } from '../director/voices.js';
import { createVoicePack, loadVoiceMetadata } from '../ui/voice-pack.js';
import { createStore } from './store.js';
import { chatFilePath, createChat } from '../ui/chat.js';
import { modelSettings } from '../ui/models.js';
import { createPanel, icon } from '../ui/panel.js';
import { tasksPanel, taskPanel, localFilePanel, cardPanel } from '../ui/tasks.js';
import { skillsPanel, skillPanel } from '../ui/skills.js';
import { settingsPanel } from '../ui/settings.js';
import { updateNotice } from '../ui/updates.js';
import { resourceAddPanel, resourcePanel } from '../ui/resources.js';
import { openTaskResult } from '../ui/result-tabs.js';
import { createAnnotator } from '../ui/annotate.js';
import { createMusic } from '../ui/music.js';
import { createSounds } from '../ui/sound.js';
import { diaryPanel } from '../ui/diary.js';
import { createPomodoro } from '../ui/pomodoro.js';
import { installTooltips } from '../ui/tooltips.js';
import { roomPointer } from '../ui/room-pointer.js';
import { createHerNow } from '../ui/her-now.js';
import { games } from '../games/index.js';
import { arcadeSync } from './arcade.js';
import { applyAvatar } from '../ui/avatar.js';
import { createCurtain } from '../ui/curtain.js';
import { createAttention } from './attention.js';
import { createTours } from '../ui/tour.js';
import { connectModel } from '../ui/connections.js';
import { focusIdle } from '../ui/focus-idle.js';

const desktop = window.miku;
const api = (path, body) => desktop.request(path, body);
const $ = id => document.getElementById(id);
const store = createStore(updateRunPreview);
desktop.app.onMaintenance(active => {
  const overlay = $('maintenance');
  if (active && !overlay.open) overlay.showModal();
  if (!active) overlay.close();
});
applyAvatar();
installTooltips();
let userSendAt = 0, pendingSkills = false;
let audioState = { muteAway: false, background: !document.hasFocus() }, audioChanged;
desktop.app.onAudio(state => { audioState = state; audioChanged?.(state); });
let visibility = { mode: 'visible', long: false }, roomChanged;
desktop.onRoomVisibility(next => {
  visibility = next;
  document.body.classList.toggle('away', next.mode !== 'visible');
  roomChanged?.(next);
});

async function start() {
  const loading = $('loading'), retry = $('retry-room');
  const opening = openingForDay(localStorage.getItem('miku-opening-day'));
  loading.dataset.opening = opening.action;
  let stage, crt, music, tour, pointer, voices, openingRun, paused = false, background = false, heard = false;
  const firstSnapshot = new Promise(resolve => desktop.onEvent(event => {
    // An entire proactive turn can arrive between director ticks. Arm the
    // normal phone hold before the store's batched chat render, never on history.
    const fresh = event.type === 'run' && event.seq > store.state.seq;
    const previous = fresh && event.run && store.state.runs.get(event.run.id)?.status;
    const incoming = store.apply(event);
    if (fresh && voices) {
      voices.work(event, previous, store.state, Date.now(), canSpeak());
    }
    if (incoming?.source === 'review' && stage) direct(incoming);
    if (event.type === 'snapshot') resolve();
  }));
  desktop.onConnection(connected => {
    store.setConnected(connected);
    if (!connected) { openingRun = undefined; voices?.disconnected(); }
    if (!connected && !store.state.companionId) loading.querySelector('span').textContent = '正在重新连接后台…';
  });
  const [, prefs] = await Promise.all([firstSnapshot, desktop.prefs.get()]);

  const curtain = createCurtain($('curtain'), covered => stage?.setCovered(covered));
  const currentAction = (scene = stage?.state()) => visibility.mode !== 'visible' || document.hidden ? null : roomAction(scene?.action);
  const { startupVoice, next: nextGreeting } = opening.action === 'startup-greeting'
    ? startupGreeting(localStorage.getItem('miku-introduced')) : { startupVoice: null, next: null };
  const sounds = createSounds({ startupVoice, prefs, savePrefs: desktop.prefs.set,
    onMusicVolume: () => music.applyVolume() });
  let awayTimer;
  audioChanged = state => {
    clearTimeout(awayTimer);
    const away = state.muteAway && state.background;
    const apply = () => {
      music?.setAwayPaused(away);
      if (away) crt?.releaseKeys();
      sounds.audioState(state);
    };
    // Ignore brief focus transfers, but pause immediately when hidden or
    // when suspending a game would otherwise bring the radio back.
    if (away && !state.hidden && crt && !crt.playing()) awayTimer = setTimeout(apply, 150);
    else apply();
  };
  audioChanged(audioState);
  const attention = createAttention();
  desktop.pet.onSurface(attention.setSurface);
  attention.subscribe(({badge, text}) => desktop.pet.attention(badge, text.slice(0,512)).catch(() => {}));
  const chat = createChat({
    store, api, desktop, currentAction, attention,
    onExpand: (open, manual) => tour?.chat(open, manual),
    onOpenTask: params => openTaskResult(nav,params),
    onOpenAttachments: params => nav.open('localFile', params),
    onOpenCard: card => nav.open('card', card, { replace: true }),
    onSent: () => { userSendAt = Date.now(); sounds.play('send'); },
    onHer: firstBubbleOf => {
      sounds.play('receive');
      if (firstBubbleOf?.trigger === 'introduction') tour?.firstVisit(chat.expanded());
    },
    onLink: (href, opener) => {
      // Her internal links open our own panels; they never reach the system.
      const inner = /^miku:(skill\/(.+)|settings\/(resources|model))$/.exec(href);
      if (inner) return inner[2] ? openSkill(decodeURIComponent(inner[2])) : nav.open('settings', { page: inner[3] === 'model' ? 'model' : 'ext' }, { replace: true });
      if (href.startsWith('miku:')) return;
      const file = chatFilePath(href);
      if (file) {
        nav.open('localFile',{file, opener: opener || nav.current()?.params?.opener});
      } else desktop.shell.open(href).catch(error => chat.system(error.message));
    },
  });
  const models = modelSettings({ store, api, onAvailability: ready => chat.setEnabled(ready, '', !ready) });
  $('connect').onclick = () => connectModel($('connection'), {api, desktop, models});
  chat.setEnabled(false, '正在读取模型设置…');
  music = createMusic({ desktop, api, sounds, prefs, onChange: state => crt?.update(state) });
  audioChanged(audioState);
  // The desk speaker in the room follows the music.
  setInterval(() => {
    if (!stage || paused || background) return;
    const { loud, beat, bins, elapsed } = music.level();
    stage.speaker(loud, beat);
    if (bins && visibility.mode === 'visible') crt?.sample(bins, elapsed);
  }, 50);
  const annotate = createAnnotator({ chat, desktop });
  let focus = null;
  const idle = focusIdle(store), activityListeners = new Set();
  const activityFocus = {
    todayMs: 0,
    active: () => focus?.kind === 'work' && !focus.paused,
    subscribe(listener) { activityListeners.add(listener); return () => activityListeners.delete(listener); },
  };
  let focusPhase, hintUntil = 0;
  function remind(text) {
    const hint = $('focus-hint');
    const box = stage?.crtRect();
    if (!box) return;
    hint.textContent = text;
    const x = box.left + box.width / 2;
    hint.style.left = Math.max(8, Math.min(innerWidth - hint.offsetWidth - 8, x - hint.offsetWidth / 2)) + 'px';
    hint.style.top = Math.max(8, box.top - hint.offsetHeight - 12) + 'px';
    hint.classList.add('on');
    setTimeout(() => hint.classList.remove('on'), 2000);
  }
  function blockDistraction() {
    if (!activityFocus.active()) return false;
    if (Date.now() >= hintUntil) {
      hintUntil = Date.now() + 3000;
      remind('诶，说好一起专注的。');
    }
    return true;
  }
  const pomodoro = createPomodoro({ desktop: desktop.pomodoro, sounds, onState: (state, update) => {
    activityFocus.todayMs = state.todayMs;
    const phase = state?.phase;
    if (update.action === 'start') openingRun = update.opening;
    if (focusPhase && (phase?.id !== focus?.id || phase?.paused && !focus?.paused)) {
      chat.expireOpening(!focus ? 'focus-end' : focus.kind === 'work' ? 'focus-start' : 'focus-rest');
      if (!focus) chat.expireOpening('greeting');
    }
    if (!phase || phase.paused || phase.round !== 1 || phase.kind !== 'work') openingRun = undefined;
    focus = phase ? { id:phase.id, kind: phase.kind, round: phase.round, rounds: state.settings.rounds, remainingMs: phase.remainingMs, durationMs: phase.durationMs, paused: phase.paused } : null;
    idle(activityFocus.active());
    const key = [state?.today, phase?.id, phase?.paused].join(':');
    if (key !== focusPhase) {
      focusPhase = key;
      for (const listener of activityListeners) listener();
    }
    if (activityFocus.active() && choosingMusic) {
      crt.parkGame();
      leaveCrt();
      remind('休息结束啦，我们继续吧。');
    }
    crt?.update({ focus });
    if (paused) direct();
  } });
  desktop.pomodoro.onState(update => voices?.timer(update, Date.now(), canSpeak()));
  let panelShown = false;
  const diary = diaryPanel({ api, store, focus: activityFocus });
  const settings = settingsPanel({ api, desktop, music, sounds, models, store,
    resolution: value => stage?.setResolution(value), focus: activityFocus,
    showTour: async () => { if (await nav.close()) { chat.collapse(); tour?.replay(); } },
    updates: (root, signal) => updates.mount(root, signal),
  });
  const nav = createPanel({
    // Sample once. Reclining with the handheld puts her much farther to the right.
    enterDuration: () => (stage?.head()?.x > innerWidth * .78 ? 520 : 400),
    panels: {
      diary,
      tasks: tasksPanel({ store }), task: taskPanel({ store, api, desktop, chat, annotate, onPlayback: music.duck,
        onPreview: (holder, kind) => tour?.result(holder, kind) }),
      card: cardPanel({desktop,chat}),
      localFile: localFilePanel({desktop,chat,onPlayback:music.duck}),
      skills: skillsPanel({ api, store }), skill: skillPanel({ api, store, onChanged: refreshSkills, onOpenTask: openSourceTask }),
      settings, resource: resourcePanel({ api, desktop, store }), resourceAdd: resourceAddPanel({ api, desktop }),
    },
    onChange: top => {
      document.body.classList.toggle('panel-open', !!top);
      if (!!top !== panelShown) { panelShown = !!top; sounds.play(top ? 'open' : 'close'); }
      if (top) {
        // Park before the camera leaves the CRT. Keep the live round, including
        // an open exit prompt or card selection, separate from manual saves.
        if (choosingMusic) crt?.parkGame();
        choosingMusic = false;
        pomodoro.collapse();
      }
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
    `<button class="rb${dim ? ' dim' : ''}" data-open="${name}" aria-label="${label}">${icon(glyph)}</button>`;
  $('rail-actions').innerHTML = railButton('tasks','list','任务') + railButton('skills','book','做法') + railButton('diary','diary','日记');
  $('rail-low').innerHTML = railButton('hide','eye','只看她',true) + railButton('settings','gear','设置',true);
  const rail = name => document.querySelector(`.rb[data-open="${name}"]`);
  const hideButton = rail('hide');
  const updates = updateNotice(desktop, visible => mark(rail('settings'), visible, 'dot', 'red'),
    () => chat.hasDraft() || diary.hasDraft() || settings.hasDraft() || $('connection').open);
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
  async function openSkill(id) {
    if (nav.current()?.kind !== 'skills' && !await nav.open('skills', {}, { replace: true })) return;
    const item = candidates.find(c => c.id === id);
    nav.open('skill', item?.status === 'applied' && !item.name.includes(', ') ? {name:item.name} : {id});
  }
  function openSourceTask(sessionId) {
    const task = store.tasks().find(item => item.sessionId === sessionId);
    if (task) openTaskResult(nav, { id: task.id });
  }
  document.addEventListener('click', event => {
    const b = event.target.closest('[data-open]');
    if (!b) return;
    const kind = b.dataset.open, open = nav.current()?.kind;
    if (kind === 'hide') {
      if (!b.hidden && !crt?.playing()) {
        gameRequest++;
        hideUi(true);
      }
      return;
    }
    const same = open === kind || (kind === 'tasks' && open === 'task') || (kind === 'skills' && open === 'skill') || (kind === 'settings' && (open === 'resource' || open === 'resourceAdd'));
    same ? nav.close() : nav.open(kind, {}, { replace: true });
  });

  // ---- arcade: the CRT's games and both players' boards ----
  let board = { games: [] };
  const portraits = games.map(def => {
    const image = new Image();
    image.onload = () => crt?.update({ games: boardRows() });
    image.src = new URL('../games/art/' + def.id + '-portrait.png', import.meta.url).href;
    return image;
  });
  const boardRows = () => games.map((def, i) => ({ id: def.id, name: def.name, portrait: portraits[i],
    ...(board.games.find(item => item.id === def.id) ?? { you: [], her: [] }),
    get saved() { return saves.has(def.id); },
    get pending() { return isPending(def.id); },
    // The public board stays authoritative. Pending rounds count for the
    // personal record shown in the next game, even before a reconnect.
    get bestScore() { return Math.max(this.you[0]?.score ?? 0, pendingBest(def.id)); } }));
  function receiveBoard(next) { if (next?.games) board = next; crt?.update({ games: boardRows() }); }
  const { submit, refresh: refreshBoard, saves, pendingBest, isPending, prepareSave } = arcadeSync({
    api, companionId: store.state.companionId, receive: receiveBoard, warn: message => chat.system(message),
  });
  const submitScore = (game, score, floor, roundId, details) => submit({ game, score, floor, roundId, ...details });
  let gameRequest = 0, openingGame;
  async function playGame(def, event) {
    // A double press during lookup has already spent both inputs on the menu.
    if (openingGame?.request === gameRequest && openingGame.def === def) {
      openingGame.event = undefined;
      return;
    }
    const request = ++gameRequest;
    if (!saves.has(def.id) && saves.loaded(def.id)) return crt.play(def);
    const opening = openingGame = { request, def, event };
    try {
      if (!await prepareSave(def.id)) return;
      if (request !== gameRequest || !choosingMusic || crtMode !== 'list' || crt.playing()) return;
      crt.play(def, opening.event);
    } finally {
      if (openingGame === opening) openingGame = undefined;
    }
  }

  // ---- shots ----
  let shot = 'main', choosingMusic = false;
  async function openCrt(tab = 'radio', gameId) {
    if (!crt || tour.blocksCrt() || blockDistraction()) return;
    if (!await nav.close()) return;
    choosingMusic = true;
    crt.show(tab, gameId);
    direct();
    if (tab === 'games') void refreshBoard();
  }
  function leaveCrt() { gameRequest++; choosingMusic = false; direct(); }
  desktop.pet.onChat(() => {
    if (document.body.classList.contains('ui-hidden')) hideUi(false);
    if (choosingMusic) { if (crt?.playing()) crt.parkGame(); leaveCrt(); }
    chat.openLatest();
  });
  desktop.onRoomVisibility(({mode}) => { if (mode==='visible') chat.readVisible(); });
  $('back-scene').onclick = () => {
    if (!crt?.requestExit()) leaveCrt();
  };
  // The CRT shows its list once the camera has arrived; leaving switches it back at once.
  let crtMode = 'now';
  function syncShot() {
    const camera = stage.state().camera;
    if (document.body.dataset.intro === 'returning' && camera.target === 'main' && camera.arrived) tour.roomArrived();
    const mode = camera.target === 'crt' && camera.arrived ? 'list' : 'now';
    if (mode !== crtMode) { gameRequest++; crtMode = mode; crt.update({ mode }); }
    // A parked game can resume as soon as the CRT comes into view.
    const blockHide = crt.playing() || (choosingMusic && mode !== 'list');
    if (hideButton.hidden !== blockHide) hideButton.hidden = blockHide;
    chat.setHidden(camera.target === 'crt');
    if (camera.target === shot) return;
    if (camera.target === 'crt' || shot === 'crt') sounds.play(camera.target === 'crt' ? 'crt' : 'close');
    shot = camera.target;
    document.body.dataset.shot = shot;
    pointer?.clear();
    $('back-scene').hidden = shot !== 'crt';
  }

  // ---- pointer on the room: the CRT opens radio and games; in the CRT shot tabs, songs and games ----
  function select(target, event) {
    if (blockDistraction()) return;
    if (target.game === undefined) gameRequest++;
    if (target.playlist) return void music.switchPlaylist(target.playlist).catch(error => chat.system(error.message));
    if (target.key) { crt.key(target.key, true, event); crt.key(target.key, false); return; }
    sounds.play('click');
    if (target.tab) { crt.show(target.tab); if (target.tab === 'games') void refreshBoard(); }
    else if (target.track !== undefined) {
      if (target.track === music.state().index && !music.state().playbackError) music.toggle();
      else void music.play(target.track);
    } else if (target.action === 'toggle') music.toggle();
    else if (target.action) crt.control(target.action, target.pick);
    else if (target.scroll !== undefined) crt.scrollTo(target.scroll);
    else if (target.game !== undefined) void playGame(games[target.game], event);
  }
  let wheelRows = 0;
  $('stage').addEventListener('wheel', event => {
    if (shot !== 'crt' || crt.playing() || !event.deltaY) return;
    // Keep fractional touchpad motion without moving a whole row per pixel.
    const delta = event.deltaMode === 0 ? event.deltaY / 40 : event.deltaY;
    if (wheelRows * delta < 0) wheelRows = 0;
    wheelRows += delta;
    const rows = Math.trunc(wheelRows);
    wheelRows -= rows;
    if (rows) crt.scroll(rows);
  });
  // The game and its exit prompt own the keyboard until we reach the CRT menu.
  // Windows may deliver the matching keyup to a different window.
  window.addEventListener('blur', () => {
    // Blur can precede the main process notification. Block the radio before
    // suspending the game so it cannot briefly resume in the background.
    if (audioState.muteAway && crt?.playing()) music.setAwayPaused(true);
    crt?.releaseKeys();
  });
  window.addEventListener('focus', () => {
    if (!audioState.background) music.setAwayPaused(false);
  });
  const typingTarget = event => event.target.closest?.('input, textarea, select, [contenteditable]');
  document.addEventListener('keyup', event => crt?.key(event.code, false), true);
  document.addEventListener('keydown', event => {
    if (!crt || activityFocus.active() || shot !== 'crt' || typingTarget(event) || document.querySelector('dialog[open], :popover-open, .cm.open') ||
        nav.current() || document.body.classList.contains('ui-hidden')) return;
    if (!crt.playing()) {
      if (document.querySelector('.focus-panel:not([hidden])') || event.altKey || event.ctrlKey || event.metaKey ||
          (event.target.closest?.('button') && ['Enter','Space'].includes(event.code))) return;
      const target = crt.menuKey(event.code);
      if (!target) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (!event.repeat || event.code.startsWith('Arrow')) select(target, event);
      return;
    }
    event.preventDefault(); event.stopImmediatePropagation();
    if (!event.repeat) crt.key(event.code, true, event);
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
  function hideUi(on) { document.body.classList.toggle('ui-hidden', on); $('ui').inert = on; pointer?.clear(); }
  document.addEventListener('pointerdown', event => {
    if (document.body.classList.contains('ui-hidden')) { event.preventDefault(); hideUi(false); }
  }, true);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || document.querySelector('dialog[open], select:open')) return;
    if (document.body.classList.contains('ui-hidden')) return hideUi(false);
    if (document.querySelector('.cm.open, :popover-open')) return;
    if (pomodoro.collapse(true)) return;
    if (nav.current()) return ['task', 'skill', 'settings', 'resource', 'resourceAdd'].includes(nav.current().kind) ? nav.back() : nav.close();
    if (shot === 'crt') return leaveCrt();
  });

  // ---- the line over her head: what is running, while the pointer rests on her head ----
  const describe = createHerNow(store);
  let caption;

  // ---- director: product facts → performer and camera ----
  const director = new Director({ startupVoice, onTouch(action, now) {
    sounds.play('touch');
    if (voices && canSpeak()) voices.touch(action, now);
  } });
  function canSpeak() {
    return !paused && visibility.mode === 'visible' && sounds.canSpeak();
  }
  async function prepareVoices(room, pack) {
    const key = 'miku-voice-history-v1';
    let history = {};
    try {
      const data = JSON.parse(localStorage.getItem(key) || '{}');
      if (data && typeof data === 'object' && !Array.isArray(data)) history = data;
    } catch { /* Ignore a damaged local preference. */ }
    voices = new VoiceDirector(pack, {history, trace: desktop.focusTrace, save: value => {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Keep in-session history. */ }
    }});
    // Prime the short seated greeting first; decode the other local samples
    // in pairs of takes, without delaying the opening animation.
    const keys = new Set(['daily-again', ...pack.events.keys()]);
    for (const event of keys) {
      if (room !== stage) return;
      await pack.preload(event).catch(error => console.warn('语音预载失败', event, error));
    }
  }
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
  const reportHerPlay = () => void submit({ herPlay: true });
  function direct(incoming, catchUp = true) {
    if (!stage) return;
    const now = Date.now();
    if (catchUp && (paused || background)) director.elapse(stage, now, background && !paused ? reportHerPlay : undefined);
    const run = incoming ?? store.companionRun();
    const opening = openingRun && store.state.runs.get(openingRun);
    if (opening && !store.isLive(opening) && !(opening.status === 'returned' && opening.result)) openingRun = undefined;
    const facts = {
      now, workers: store.activeWorkers(), focusOpening: openingRun, openingPending: !!openingRun && !opening,
      companionRunning: !!run && store.isLive(run), companionStreaming: !!run && !!store.preview(run.id)?.text,
      companionRunId: run?.id, companionSource: run?.source, companionTrigger: run?.trigger, outreach: run?.source === 'review',
      revealing: visibility.mode === 'visible' && chat.revealing(), choosingMusic, userSendAt, inputBusy: chat.busy(), chatOpen: chat.expanded(),
      panelOpen: !!nav.current(), returnToRoom: document.body.dataset.intro === 'returning', hour: new Date().getHours(),
      ownTime: !!store.state.activity?.running, focusing: focus?.kind === 'work' && !focus.paused, pomodoro: !!focus,
    };
    const out = director.direct(stage, facts);
    if (out.perform) desktop.focusTrace?.('director', out.perform, openingRun ? 'focus-phone' : facts.focusing ? 'focus' : 'room');
    if (!paused && out.herPlay) reportHerPlay();
    if (paused || background) return;
    reportAction(currentAction());
    if (out.voice && (!voices || voices.free(now)) && sounds.play(out.voice,
      end => voices?.remember('daily-intro', out.voice, now, end))) heard = out.voice === 'startup';
    voices?.step({ now, hour:facts.hour, focusing:facts.focusing, introduction:startupVoice === 'startup',
      opening:document.body.classList.contains('opening'), visible:canSpeak(),
      musicPlaying: music.state().playing }, stage.state(), out);
    chat.holdReply(out.holdReply);
    syncShot();
    caption = describe(stage.state());
    pointer?.update();
  }
  setInterval(() => {
    if (paused) return;
    direct();
    if (!background && !document.body.classList.contains('opening')) stage?.warmPortrait();
  }, 100);
  setInterval(() => {
    if (stage && !paused && visibility.mode === 'visible') stage.syncLighting().catch(console.error);
  }, 10_000);
  function finishOpening(skipped) {
    if (skipped) voices?.stop();
    const empty = !store.companionRuns().length;
    if (empty) document.body.dataset.intro = 'waiting';
    document.body.classList.remove('opening');
    $('ui').inert = false;
    if (!empty) return;
    void api('/introduction', { heard: heard && !skipped }).then(({introduced}) => {
      if (!introduced) delete document.body.dataset.intro;
    }).catch(error => {
      delete document.body.dataset.intro;
      chat.system(error.message);
    });
  }
  roomChanged = async signal => {
    const {mode, long, awayMs} = signal;
    if (!stage) return;
    if (mode !== 'visible' && curtain.failed()) {
      curtain.park();
      void desktop.roomParked();
      return;
    }
    if (mode !== 'visible') {
      voices?.stop();
      crt.releaseKeys();
      pointer?.clear();
      director.returned(0);
    }
    if (mode === 'background' && !paused) {
      if (!background) {
        background = true;
        stage.setRunHidden(true);
        // The visible stage has already advanced to this handoff; establish
        // the director's hidden-time origin without replaying the last tick.
        direct(undefined, false);
      }
      if (!document.body.classList.contains('opening')) curtain.dismiss();
    }
    if (long && mode === 'visible' && !paused) {
      // The OS may have suspended the process before the minute timer fired.
      paused = true;
      stage.setActive(false);
    }
    if (mode === 'paused' && !paused) {
      direct();
      stage.setActive(false);
      curtain.park();
      paused = true;
      background = false;
      crt.pause(true);
      stage.setRunHidden(false);
      void desktop.roomParked();
    } else if (mode === 'visible' && (paused || background)) {
      await stage.syncLighting().catch(console.error);
      if (signal !== visibility) return;
      const wasPaused = paused;
      const restored = curtain.resume(() => {
        director.elapse(stage, Date.now(), background && !wasPaused ? reportHerPlay : undefined);
        director.returned(awayMs);
        direct();
        voices?.stop(stage.state().action);
        syncShot();
        if (wasPaused) crt.pause(false);
        stage.setRunHidden(false);
        stage.resume();
      }, long, () => roomChanged(visibility), () => {
        background = false;
        paused = true;
        crt.pause(true);
        stage.setActive(false);
      });
      if (!restored) return;
      paused = false;
      background = false;
      if (document.body.classList.contains('opening')) {
        if (stage.state().action === opening.action) curtain.opening(stage, finishOpening);
        else finishOpening(true);
      }
    }
    reportAction(currentAction());
  };

  // Handles for the desktop check script (scripts/check-desktop-companion.mjs) only.
  window.mikuCheck = {
    openCrt, leaveCrt, playGame: id => !activityFocus.active() && crt && playGame(games.find(game => game.id === id)),
    playing: () => !!crt?.playing(), gameState: () => crt?.gameState(), crtHit: (x,y) => crt?.hit(x,y),
    music: music.state,
    radio: music.transport,
    scene: () => stage?.state(), shot: () => shot, head: () => stage?.head(),
    audioGain: () => sounds.output.gain.value,
    musicGain: () => sounds.musicOutput.gain.value,
    frames: () => stage?.renderer.info.render.frame,
    ...(desktop.sceneCheck && {
      stage: () => stage,
      // Drive the normal pickup and putdown without sending a model request.
      chatTurn(active) {
        if (active) { chat.focus(); userSendAt = Date.now(); }
        else { chat.collapse(); if (director.phone) director.phone.last = 0; }
        direct();
      },
    }),
    syncLighting: () => stage.syncLighting(),
    textures: () => stage.renderer.info.memory.textures,
  };

  // ---- connection and first use ----
  store.subscribe((state, events = []) => {
    if ((paused || background) && events.some(e => ['snapshot','run','task','activity'].includes(e.type) ||
      (e.type === 'text' && e.sessionId === state.companionId))) direct();
    document.body.classList.toggle('offline', !state.connected);
    if (events.some(event => event.type === 'snapshot')) {
      // Recovered history does not announce a first bubble.
      if (document.body.dataset.intro === 'waiting' && store.companionRuns().length) delete document.body.dataset.intro;
      music.reconnect();
      void refreshBoard();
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
  async function loadRoom() {
    retry.disabled = true;
    retry.hidden = true;
    document.body.classList.add('opening');
    $('ui').inert = true;
    loading.querySelector('span').textContent = '正在载入房间…';
    try {
      const voiceError = error => console.warn('语音包载入失败', error);
      const metadata = loadVoiceMetadata().catch(voiceError);
      const [{ createStage, warmMessageBubble }, { createCrtScreen }, prefs] = await Promise.all([
        import('../../scene/stage.js'), import('../../scene/crt-screen.js'), desktop.prefs.get(),
      ]);
      const canvas = document.querySelector('#stage canvas').cloneNode(false);
      $('stage').replaceChildren(canvas);
      let pack;
      const sample = warmMessageBubble(canvas);
      stage = await createStage(canvas, {
        assets: '/assets/', fit: 'cover', start: opening.action,
        async prepare(room) {
          room.setResolution(prefs.resolution ?? 'auto');
          const data = await metadata;
          if (data) pack = await createVoicePack(room, sounds.voiceOutput, sounds.duckVoice, data).catch(voiceError);
          crt = createCrtScreen(room, { output: sounds.output, onScore: submitScore, saves,
            volume: sounds.effectsVolume, gameMusic: music.gameMusic,
            fighter: { companionId:store.state.companionId, storage:localStorage,
              warn:message => chat.system(message), isPending } });
          crt.update({ ...music.state(), focus, games: boardRows() });
        },
        // During catch-up the director is already stepping through the past.
        // Apply its enabled cue at that instant without re-entering it at now.
        onCameraCue: shot => paused || background ? stage.shot(shot) : direct(),
      }).finally(() => sample.remove());
      if (pack) void prepareVoices(stage, pack).catch(voiceError);
      tour = createTours(stage, () => !nav.current() && shot === 'main' && !chat.expanded() &&
        !chat.busy() && !store.companionRun() && !chat.revealing() && visibility.mode === 'visible');
      void refreshBoard();
      direct();
      curtain.opening(stage, finishOpening);
      pointer = roomPointer({ stage, crt, director, chat, herNow: () => caption, openCrt, blocksCrt: tour.blocksCrt, select, focusing: activityFocus.active });
      loading.hidden = true;
      void desktop.music.warm();
      roomChanged(visibility);
      localStorage.setItem('miku-opening-day', opening.day);
      if (nextGreeting) localStorage.setItem('miku-introduced', nextGreeting);
    } catch (error) {
      voices?.stop(); voices = undefined;
      crt?.dispose(); stage?.dispose(); stage = crt = undefined;
      curtain.dismiss();
      document.body.classList.remove('opening');
      $('ui').inert = false;
      loading.hidden = false;
      loading.querySelector('span').textContent = '房间加载失败';
      retry.hidden = false; retry.disabled = false;
      console.error(error);
    }
  }
  retry.onclick = loadRoom;
  void loadRoom();
  void music.reload().catch(() => console.warn('暂时无法读取歌单，请在设置中重试。'));
  try { await models.refresh(); }
  catch { chat.system('读取模型配置失败，请在设置中重试。'); chat.setEnabled(false, '读取模型配置失败'); }

}

start().catch(error => {
  $('loading').classList.add('error');
  $('loading').querySelector('span').textContent = '载入失败：' + error.message;
  console.error(error);
});
