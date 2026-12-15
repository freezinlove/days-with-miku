// Run with Electron after build. No live backend, user files or installed Skills.
import { checkWindow } from './phase-two/window.mjs';

async function check(root) {
  const { createPanel } = await import(root+'web/ui/panel.js');
  const { createStore } = await import(root+'web/app/store.js');
  const { createChat } = await import(root+'web/ui/chat.js');
  const { tasksPanel, taskPanel } = await import(root+'web/ui/tasks.js');
  const { skillPanel } = await import(root+'web/ui/skills.js');
  const { updateRunPreview } = await import(root+'dist/preview.js');
  const store = createStore(updateRunPreview), $ = s => document.querySelector(s);
  const tick = () => new Promise(resolve => setTimeout(resolve, 15));
  const expect = (ok, label) => { if (!ok) throw Error(label); };
  $('#loading').hidden = true;
  const now = new Date(), day = (hour, offset = 0) =>
    new Date(now.getFullYear(),now.getMonth(),now.getDate()+offset,hour,15).toISOString();
  const older = new Date(now.getFullYear()-1,10,5,20,47).toISOString();
  const tasks = ['调研报告','整理文档','排队任务','更新网页'].map((title,i) => ({title,id:'t'+i,sessionId:'w'+i,runId:'r'+i}));
  const runs = tasks.map(({runId,sessionId}) => ({id:runId,sessionId,status:'returned',startedAt:day(8,-1),endedAt:older}));
  Object.assign(runs[0], {startedAt:older, files:['report.md','brief.txt']});
  runs[1].endedAt = day(18);
  Object.assign(runs[2], {startedAt:'',endedAt:undefined,queuedAt:day(11),status:'queued'});
  Object.assign(runs[3], {startedAt:day(12),endedAt:undefined,status:'running'});
  const snapshot = n => store.apply({type:'snapshot',seq:1,companionId:'main',sessions:[{id:'main'}],
    tasks:tasks.slice(0,n),runs:runs.slice(0,n)});
  snapshot(0); await tick();
  const steps = Promise.withResolvers(), urls = [];
  const desktop = {preview:{open() { const next = Promise.withResolvers(); urls.push(next); return next.promise; },
    close:url => URL.revokeObjectURL(url)}};
  const api = async path => path.startsWith('/tasks/') ? steps.promise : undefined;
  const chat = createChat({store,api,desktop});
  const annotate = Object.assign(()=>{}, {draftFor:()=>undefined});
  const ws = $('#ws'), height = () => Math.round(ws.getBoundingClientRect().height);
  const nav = createPanel({panels:{tasks:tasksPanel({store}),task:taskPanel({store,chat,api,desktop,annotate})},onChange(){}});
  nav.open('tasks');
  expect($('.empty') && !$('.gh'), 'empty list');
  snapshot(1); await tick();
  expect($('.gh').textContent === '以前' && !$('.more') && !$('.tb span') && $('[data-task=t0]'), 'only older tasks');
  snapshot(4); await tick();
  expect([...ws.querySelectorAll('.gh')].map(e=>e.textContent).join() === '今天,以前', 'sections');
  expect([...ws.querySelectorAll('[data-task]')].map(e=>e.dataset.task).join() === 't3,t2,t1,t0', 'task order');
  const times = [...ws.querySelectorAll('time')].map(e=>e.textContent);
  expect(times[3] === now.getFullYear()-1+'/11/05 20:47' && times[0].endsWith('12:15') &&
    times[1].endsWith('11:15') && times[2].endsWith('18:15'), 'timestamps');
  const heights = [height()];
  $('[data-task=t0]').click(); heights.push(height());
  steps.resolve({steps:[],changes:[]}); await tick(); heights.push(height());
  const show = async (index,text) => {
    urls[index].resolve(URL.createObjectURL(new Blob([text])));
    for (let i = 0; i < 100 && !$('[data-result] .doc'); i++) await tick();
    expect($('[data-result] .doc') && !$('[data-result][aria-busy]'), 'file did not load');
  };
  await show(0, '一段正文。\n\n'.repeat(80)); heights.push(height());
  expect(heights.every(h=>h>300 && Math.abs(h-heights[0])<2), 'panel collapsed '+heights);
  expect(!chat.context() && $('[data-reference] use').getAttribute('href') === '#reply', 'unexpected reference');
  $('[data-reference]').click();
  expect(chat.context()?.file === 'report.md' && document.activeElement === $('#input') &&
    $('[data-reference]').ariaPressed === 'true', 'reference and focus');
  nav.current().params.openDelivery({file:'brief.txt',runId:'r0'});
  expect(height() === heights[0], 'tab collapsed');
  await show(1,'短文'); const compact = height();
  $('[data-tab="0"]').click();
  expect(compact < heights[0] && Math.abs(height()-compact)<2, 'short tab jumped');
  urls[2].reject(Error('无法打开')); await tick();
  expect($('[data-retry-file]') && !$('[data-result][aria-busy]'), 'missing retry');
  nav.close();
  expect(ws.inert && !nav.current(), 'closing panel still interactive');
  // A headless check window may never present a frame. Drive the real transition to its end.
  for (const effect of ws.getAnimations()) effect.finish();
  await tick();
  expect(ws.hidden && !ws.childElementCount, 'closing panel not cleared');

  const calls = [];
  let allow = false, fail = true, confirmations = 0;
  window.confirm = () => { confirmations++; return allow; };
  async function skill(created,status='applied') {
    const diff = '--- '+(created ? '/dev/null' : 'SKILL.md')+'\n+++ SKILL.md\n@@ -0,0 +1 @@\n+# 交付检查';
    const api = async path => {
      if (path.endsWith('/diff')) return {name:'check-output',diff,status,rationale:'交付前检查结果。'};
      if (path === '/skills') return {};
      calls.push(path);
      if (fail) throw Error('保存失败');
    };
    const close = skillPanel({api,store,onChanged(){}}).render(ws,{id:'demo'},{back(){}});
    ws.inert = false; ws.hidden = false; await tick(); return close;
  }
  let close = await skill(true);
  const undo = () => $('.wh [data-do=undo]');
  expect(undo().querySelector('use').getAttribute('href') === '#trash' && !$('.wf'), 'delete placement');
  undo().click(); expect(!calls.length && confirmations === 1, 'delete on cancel');
  allow = true; undo().click(); await tick();
  expect(!$('[data-note]').hidden && $('[data-note]').textContent === '保存失败' && !undo().disabled, 'lost failure');
  fail = false; undo().click(); undo().click(); await tick(); close();
  close = await skill(false);
  expect(undo().querySelector('use').getAttribute('href') === '#undo', 'undo icon');
  undo().click(); await tick(); close();
  expect(confirmations === 3 && calls.length === 3 && calls.every(path=>path === '/skills/demo/undo'), 'wrong action');
  close = await skill(true,'pending');
  expect(!undo() && $('.wf [data-do=approve]') && $('.wf [data-do=reject]'), 'pending actions');
  close();
  return JSON.stringify({heights,compact,times,confirmations});
}

checkWindow(check);
