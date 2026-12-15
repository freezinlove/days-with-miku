// Build the app, then run this file with Electron. Real UI and preload-shaped fixture replies.
import { checkWindow } from './window.mjs';

async function check(root) {
  const { createChat } = await import(root + 'web/ui/chat.js');
  const { createAnnotator } = await import(root + 'web/ui/annotate.js');
  const { createStore } = await import(root + 'web/app/store.js');
  const { updateRunPreview } = await import(root + 'dist/preview.js');
  const store = createStore(updateRunPreview);
  const $ = selector => document.querySelector(selector);
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const expect = (ok, name) => { if (!ok) throw Error(name); };
  $('#loading').hidden = true;
  const sent = [], typing = [], signals = [];
  let hold, waitForTyping, file, sounds = 0, failures = 0;
  const api = async (path, body) => {
    if (path === '/typing') {
      typing.push(body.draft); signals.push(body);
      if (failures) { failures--; throw Error('typing unavailable'); }
      return waitForTyping?.promise;
    }
    if (path !== '/messages') throw Error('Unexpected route ' + path);
    sent.push(body);
    return hold?.promise;
  };
  const desktop = { files: { pick: async () => [file] } };
  let action = 'dozing';
  const chat = createChat({ store, api, desktop, currentAction:() => action, onSent() {}, onHer() { sounds++; } });
  store.setConnected(true);
  $('#chat-open').click();
  const input = $('#input');
  const write = text => { input.value = text; input.dispatchEvent(new Event('input')); };
  const enter = (isComposing = false) => input.dispatchEvent(new KeyboardEvent('keydown', { key:'Enter', isComposing }));
  const send = () => $('#send-btn').click();
  const add = async path => { file = path; $('#attach-btn').click(); $('[data-pick=file]').click(); await tick(); };
  const main = {id:'main',cwd:'C:/fixture'};
  const worker = {id:'worker',cwd:'C:/fixture'};
  const task = {id:'task',sessionId:worker.id,runId:'run',title:'fixture'};
  const run = {id:'run',sessionId:worker.id,status:'running',source:'delegation',startedAt:new Date().toISOString(),directives:[]};
  let seq = 0;
  const connect = () => store.apply({type:'snapshot',seq:++seq,companionId:main.id,sessions:[main,worker],tasks:[task],runs:[run]});

  waitForTyping = Promise.withResolvers();
  write('x'); write(''); write('y'); write('');
  await tick();
  expect(typing.join() === 'true', 'overlapping typing POST');
  waitForTyping.resolve(); waitForTyping = null;
  await tick();
  expect(typing.join() === 'true,false', 'typing final state');
  const settle = () => new Promise(resolve => setTimeout(resolve, 600));
  write('typing'); await tick();
  failures = 1; write(''); await settle();
  expect(typing.slice(-3).join() === 'true,false,false', 'missed clear was not resynchronized');
  expect(signals.at(-1).clearedAt > 0 && signals.at(-1).clearedAt === signals.at(-2).clearedAt, 'clear retry changed time');
  const before = typing.length;
  failures = 1; write('typing'); await tick(); write(''); await settle();
  expect(typing.slice(before).join() === 'true,false', 'outdated retry after input changed');
  failures = 2; write('typing'); await settle();
  expect(typing.length === before + 4 && !sent.length, 'retry loop or repeated message');
  write(''); await tick();
  expect($('#attach-btn').nextElementSibling === $('#sticker-btn') && $('#sticker-btn').nextElementSibling === input, 'composer order');
  $('#sticker-btn').click(); await tick();
  const opened = signals.at(-1).pickerAt;
  expect(opened && !signals.at(-1).draft && $('.sticker-pages > button').disabled, 'opening picker');
  const reports = signals.length;
  $('.sticker-dots button').click();
  $('[data-sticker]').dispatchEvent(new MouseEvent('mousemove', {bubbles:true}));
  expect(signals.length === reports, 'hover or current page extended wait');
  $('.sticker-pages > button:last-child').click(); await tick();
  const paged = signals.at(-1).pickerAt;
  expect(paged > opened && !$('[data-sticker="20"]').hidden && !sent.length, 'arrow did not renew wait');
  connect(); await tick();
  expect(signals.at(-1).pickerAt === paged, 'reconnect changed picker time');
  $('.sticker-dots button').click(); await tick();
  expect(signals.at(-1).pickerAt > paged && !$('[data-sticker="01"]').hidden, 'dot did not renew wait');
  $('#sticker-pick').hidePopover(); await tick();
  const dismissed = signals.at(-1).clearedAt;
  expect(!signals.at(-1).pickerAt && dismissed >= paged, 'dismiss did not restart normal wait');
  write('first');
  connect(); await tick();
  expect(typing.slice(-2).join() === 'true,true', 'resync live draft');
  chat.reference({taskId:'task',step:0});
  await add('one.txt');
  // Inspect the real overlay at capture time, before any HTTP receipt.
  const annotate = createAnnotator({ chat, desktop });
  const viewport = document.createElement('div'), canvas = document.createElement('div');
  canvas.style.cssText = 'width:640px;height:480px;position:fixed;left:0;top:0';
  viewport.append(canvas); document.body.append(viewport);
  const close = annotate(canvas,task,'demo.html',viewport);
  const draft = annotate.draftFor(task.id,'demo.html');
  const marks = () => [...canvas.querySelectorAll('.cm.saved')].map(el => el.textContent).join();
  const shots = [];
  desktop.files.capture = async () => { shots.push(marks()); return 'shot-' + shots.length + '.png'; };
  viewport.querySelector('[data-annotate]').click();
  const ink = canvas.querySelector('.ink');
  ink.setPointerCapture = () => {}; // Synthetic pointer events have no native capture.
  function note(text) {
    for (const [type,x] of [['pointerdown',50],['pointermove',230],['pointerup',230]]) {
      ink.dispatchEvent(new PointerEvent(type,{clientX:x,clientY:50,pointerId:1}));
    }
    canvas.querySelector('textarea').value = text;
    canvas.querySelector('.cm.open .add').click();
    return draft.shot;
  }
  const first = note('note one');
  chat.setEnabled(false, 'no model');
  send(); $('[data-sticker]').click(); enter(); await tick();
  expect(!sent.length && input.value === 'first' && chat.context().step === 0 && $('[data-clear-files]').checkVisibility(), 'disabled');
  chat.setEnabled(true);
  enter(true); await tick();
  expect(!sent.length, 'IME');
  hold = Promise.withResolvers();
  enter(); enter(); send(); action = 'waking'; await first; await tick();
  expect(sent.length === 1 && !input.value && typing.at(-1) && $('#send-btn').ariaBusy === 'true', 'duplicate or early release');
  write('second'); await add('two.txt');
  const second = note('note two');
  send(); action = 'phone'; write('third'); enter(); write('still editing');
  await second; await tick();
  expect(shots.join() === '1note one,1note two' && !marks(), 'mixed marks or numbering in capture');
  expect(sent.length === 1, 'ordered send');
  hold.resolve(); hold = null; await tick();
  expect(sent.map(m => m.text).join() === 'first,second,third' && input.value === 'still editing', 'lost text');
  expect(signals.at(-1).clearedAt === dismissed, 'sending counted as manual clear');
  expect(sent.map(m => m.roomAction).join() === 'dozing,waking,phone', 'actions sampled after screenshot or receipt');
  expect(sent[0].attachments.join() === 'one.txt,shot-1.png' && sent[1].attachments.join() === 'two.txt,shot-2.png' &&
    !sent[2].attachments && !sent[2].context, 'crossed attachments');
  expect(sent[0].context.notes.join() === 'demo.html：note one' && sent[1].context.notes.join() === 'demo.html：note two' &&
    !draft.notes.length, 'overlapping annotations');
  chat.reference({taskId:task.id,file:'data.csv'});
  await add('three.txt');
  $('#sticker-btn').click(); await tick();
  expect(signals.at(-1).draft && signals.at(-1).pickerAt, 'picker lost text draft');
  $('[data-sticker="01"] img').click(); await tick();
  expect(signals.at(-1).draft && !signals.at(-1).pickerAt && signals.at(-1).clearedAt === dismissed, 'selection counted as dismissal');
  expect(sent.length === 4 && sent[3].text === '[表情:01]' && !sent[3].context && !sent[3].attachments &&
    chat.context().file === 'data.csv' && input.value === 'still editing', 'sticker content');
  hold = Promise.withResolvers();
  await note('recover first'); send();
  write('next'); chat.reference({taskId:task.id,quote:'an excerpt'});
  await note('recover second'); send();
  await tick();
  hold.reject(Error('发送结果待确认')); hold = null; await tick();
  expect(sent.length === 5 && marks() === '1recover first' && input.value === 'still editing' && chat.context().file === 'data.csv' &&
    $('#ctx').textContent.includes('three.txt') && $('#stream').textContent.includes('发送结果待确认'), 'failed draft');
  connect(); await tick();
  $('[data-restore-draft]').click();
  expect(marks() === '1recover second' && input.value === 'next' && chat.context().quote === 'an excerpt' &&
    !$('#ctx').textContent.includes('three.txt'), 'restore later click');
  $('[data-restore-draft]').click();
  expect(marks() === '1recover first' && input.value === 'still editing' && chat.context().file === 'data.csv' && sent.length === 5, 'no automatic retry');
  $('[data-dismiss-draft]').click(); send(); await tick();
  expect(sent.length === 6 && sent.at(-1).attachments.join() === 'three.txt,shot-3.png' && !input.value &&
    !typing.at(-1) && !$('#send-btn').ariaBusy, 'explicit retry');
  desktop.files.capture = async () => null;
  const missing = note('keep this mark');
  send(); await missing; await tick();
  expect(sent.length === 6 && marks() === '1keep this mark' && chat.context()?.taskId === task.id, 'failed capture lost annotation');
  desktop.files.capture = async () => 'reopened.png';
  close(); canvas.replaceChildren(document.createElement('img'));
  const dispose = annotate(canvas,task,'demo.html',viewport);
  canvas.querySelector('img').dispatchEvent(new Event('load'));
  await draft.shot;
  send(); await tick();
  expect(sent.length === 7 && sent.at(-1).attachments.join() === 'reopened.png' && !draft.notes.length, 'retry capture');
  dispose(); viewport.remove();
  hold = Promise.withResolvers();
  write('pending'); send(); $('[data-sticker]').click(); write('keep typing'); await add('later.txt');
  chat.reference({taskId:task.id,step:1});
  hold.reject(Error('未接收')); hold = null; await tick();
  expect(sent.length === 8 && document.querySelectorAll('[data-restore-draft]').length === 2, 'failed to pause sticker');
  const retrySticker = () => [...document.querySelectorAll('[data-restore-draft]')].find(b => b.textContent.includes('重发表情'));
  expect(retrySticker()?.querySelector('img')?.src.endsWith('/01.jpg'), 'wrong unsent sticker');
  chat.setEnabled(false, 'unavailable'); retrySticker()?.click(); await tick();
  expect(sent.length === 8 && retrySticker(), 'disabled retry');
  chat.setEnabled(true); retrySticker().click(); await tick();
  expect(sent.length === 9 && sent.at(-1).text === sent[3].text && !sent.at(-1).context && !sent.at(-1).attachments &&
    input.value === 'keep typing' && chat.context().step === 1 && $('#ctx').textContent.includes('later.txt'), 'retried sticker disturbed draft');
  $('[data-restore-draft]').click();
  expect(input.value === 'pending' && !chat.context() && !$('#ctx').textContent.includes('later.txt'), 'recover older draft');
  $('[data-restore-draft]').click();
  expect(input.value === 'keep typing' && chat.context().step === 1 && $('#ctx').textContent.includes('later.txt'), 'recover current draft');

  // Exercise both visibility states in the same isolated renderer.
  let hidden = false;
  Object.defineProperty(document, 'hidden', { configurable:true, get:() => hidden });
  chat.holdReply(true);
  const reply = async (id, source, status = 'returned', extra = {}) => {
    const at = new Date().toISOString();
    store.apply({ type:'run', sessionId:main.id, runId:id, seq:++seq,
      run:{id, sessionId:main.id, source, input:'question', result:id, status, directives:[], startedAt:at, endedAt:at, ...extra} });
    await tick();
  };
  const shows = text => $('#stream').textContent.includes(text);
  const earlierReplies = [{ after:0, text:'BEFORE_TOOL' }];
  await reply('DIRECT_ANSWER', 'user', 'running', { earlierReplies });
  expect(!shows('BEFORE_TOOL') && !sounds, 'premature tool preamble');
  await reply('DIRECT_ANSWER', 'user', 'returned', { earlierReplies });
  expect(!shows('BEFORE_TOOL') && !shows('DIRECT_ANSWER') && !sounds, 'open chat bypassed phone timing');
  chat.holdReply(false);
  expect(shows('BEFORE_TOOL') && shows('DIRECT_ANSWER') && sounds === 2, 'missing replies or sound');
  await reply('DIRECT_ANSWER', 'user', 'returned', { earlierReplies });
  expect(sounds === 2, 'repeated reply sound');
  const runId = 'STREAM';
  await reply(runId, 'user', 'running');
  store.apply({type:'text', runId, seq:++seq, text:'ALREADY_VISIBLE'});
  store.apply({type:'text-end', runId, seq:++seq});
  await tick();
  expect(shows('ALREADY_VISIBLE') && sounds === 3, 'missing live preamble');
  store.apply({type:'next-reply', runId, seq:++seq, run:{...store.state.runs.get(runId),
    earlierReplies:[{after:0, text:'ALREADY_VISIBLE'}]}});
  await tick();
  expect(shows('ALREADY_VISIBLE') && sounds === 3, 'repeated sound at tool boundary');
  chat.holdReply(true);
  $('#stage').dispatchEvent(new PointerEvent('pointerdown', { bubbles:true }));
  await reply('WORK_ANSWER', 'notification');
  expect(shows('DIRECT_ANSWER') && !shows('WORK_ANSWER'), 'lost displayed answer or skipped peek timing');
  $('#chat-open').click();
  expect(!shows('WORK_ANSWER'), 'opening chat bypassed phone timing');
  await reply('STOPPED_REPLY', 'user', 'stopped');
  expect(shows('已停止'), 'stopping waited for phone');
  hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  expect(shows('WORK_ANSWER'), 'hidden scene held a reply');
  delete document.hidden;
  const past = { sessionId:main.id, source:'user', status:'returned', startedAt:'2026-01-01T00:00:00Z', directives:[] };
  store.prependHistory({ runs:[
    { ...past, id:'old', input:'[表情:困]', result:'[表情:收到]' },
    { ...past, id:'new', input:'[表情:19]', result:'[表情:20]' },
  ] });
  await tick();
  expect($('#stream .me span.sticker')?.textContent === '😪' && $('#stream .her span.sticker')?.textContent === '👌', 'named history');
  expect($('#stream .me img.sticker')?.src.endsWith('/19.jpg') && $('#stream .her img.sticker')?.src.endsWith('/20.jpg'), 'numbered history');
  return 'PASS typing, disabled, IME, ordered clicks, materials, uncertain receipt, retry, reply timing, sticker history';
}

checkWindow(check);
