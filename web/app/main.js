// Desktop entry: wires the live room, backend facts, the director and the interface together.
import { updateRunPreview } from '../../dist/preview.js';
import { Director } from '../director/director.js';
import { createStore } from './store.js';
import { createChat } from '../ui/chat.js';
import { modelPicker } from '../ui/model-picker.js';
import { createPanel, icon } from '../ui/panel.js';
import { tasksPanel, taskPanel, localFilePanel } from '../ui/tasks.js';
import { skillsPanel, skillPanel } from '../ui/skills.js';
import { settingsPanel } from '../ui/settings.js';
import { resourcePanel } from '../ui/resources.js';
import { openTaskResult } from '../ui/result-tabs.js';
import { createAnnotator } from '../ui/annotate.js';
import { createMusic } from '../ui/music.js';
import { createPomodoro } from '../ui/pomodoro.js';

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
      const inner = /^miku:(skill\/(.+)|settings\/resources)$/.exec(href);
      if (inner) return inner[2] ? openSkill(decodeURIComponent(inner[2])) : nav.open('settings', { page: 'ext' }, { replace: true });
      if (href.startsWith('miku:')) return;
      if (/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(href)) {
        let file = href;
        try { file = decodeURIComponent(href); } catch { /* Literal filename. */ }
        nav.open('localFile',{file},{replace:nav.current()?.kind === 'localFile'});
      } else desktop.shell.open(href).catch(error => chat.system(error.message));
    },
  });
  const picker = modelPicker({ store, api, onAvailability: ready => chat.setEnabled(ready, '请在设置里选择已启用的模型'),
    onEdit: edit => nav.open('settings', { page: 'model', edit }, { replace: true }) });
  chat.setEnabled(false, '正在读取模型设置…');
  const music = createMusic({ desktop, onChange: state => crt?.update(state), onOpenCrt: () => openCrt() });
  const annotate = createAnnotator({ chat, desktop });
  const nav = createPanel({
    panels: {
      tasks: tasksPanel({ store }), task: taskPanel({ store, api, desktop, chat, annotate, onPlayback: music.duck }),
      localFile: localFilePanel({desktop,chat,onPlayback:music.duck}),
      skills: skillsPanel({ api, store }), skill: skillPanel({ api, store, onChanged: refreshSkills, onOpenTask: openSourceTask }),
      settings: settingsPanel({ api, desktop, music, picker, store }), resource: resourcePanel({ api, desktop, store }),
    },
    onChange: top => { if (top) { choosingMusic = false; pomodoro.collapse(); } renderRail(); stage?.setMaxFps(top ? 30 : 60); },
  });
  const pomodoro = createPomodoro({ desktop: desktop.pomodoro, closePanels: () => nav.close() });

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

  // ---- shots ----
  let shot = 'main', choosingMusic = false;
  function openCrt() { if (crt) { nav.close(); choosingMusic = true; } }
  function leaveCrt() { choosingMusic = false; }
  $('back-scene').onclick = leaveCrt;
  function syncShot() {
    const target = stage.state().camera.target;
    if (target === shot) return;
    shot = target;
    document.body.dataset.shot = shot;
    $('back-scene').hidden = shot !== 'crt';
    crt.update({ mode: shot === 'crt' ? 'list' : 'now' });
  }

  // ---- pointer on the room: the CRT opens song choice; in the CRT shot rows pick songs ----
  const canvas = $('stage'), hint = $('hint');
  canvas.addEventListener('pointermove', event => {
    const row = crt?.hit(event.clientX, event.clientY) ?? null;
    canvas.style.cursor = row !== null ? 'pointer' : 'default';
    if (shot === 'crt') crt.hover(row);
    hint.hidden = !(shot === 'main' && row !== null);
    if (!hint.hidden) { hint.textContent = '选歌'; hint.style.left = event.clientX + 'px'; hint.style.top = event.clientY + 'px'; }
  });
  canvas.addEventListener('pointerleave', () => { hint.hidden = true; });
  canvas.addEventListener('click', event => {
    const row = crt?.hit(event.clientX, event.clientY) ?? null;
    if (row === null) return;
    if (shot === 'main') openCrt();
    else if (shot === 'crt' && row >= 0) void music.play(row);
  });
  canvas.addEventListener('wheel', event => { if (shot === 'crt') crt.scroll(Math.sign(event.deltaY)); });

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
    pomodoro.collapse(true);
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
    }, scene);
    stage.followPhone(out.follow);
    stage.reply(out.reply);
    if (out.shot) stage.shot(out.shot);
    if (out.perform) stage.perform(out.perform);
    syncShot();
  }, 100);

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
      crt = createCrtScreen(stage);
      crt.update(music.state());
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
  if (await picker.refresh()) chat.setEnabled(true);
  else {
    chat.setEnabled(false, '先在设置里接上模型');
    nav.open('settings', { page: 'model' });
  }

}

start().catch(error => {
  $('loading').querySelector('span').textContent = '载入失败：' + error.message;
  console.error(error);
});
