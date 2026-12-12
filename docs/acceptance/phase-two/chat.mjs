// Build the app, then run this file with Electron. Real UI and preload-shaped fixture replies.
import { checkWindow } from './window.mjs';

async function check(root) {
  const { createChat } = await import(root + 'web/ui/chat.js');
  const { createStore } = await import(root + 'web/app/store.js');
  const { updateRunPreview } = await import(root + 'dist/preview.js');
  const store = createStore(updateRunPreview);
  const $ = selector => document.querySelector(selector);
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const expect = (ok, name) => { if (!ok) throw Error(name); };
  $('#loading').hidden = true;
  const sent = [], typing = [];
  let hold, waitForTyping, file;
  const api = async (path, body) => {
    if (path === '/typing') { typing.push(body.draft); return waitForTyping?.promise; }
    if (path !== '/messages') throw Error('Unexpected route ' + path);
    sent.push(body);
    return hold?.promise;
  };
  const chat = createChat({ store, api, desktop: { files: { pick: async () => [file] } }, onSent() {} });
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
  write('first');
  connect(); await tick();
  expect(typing.slice(-2).join() === 'true,true', 'resync live draft');
  chat.reference({taskId:'task',step:0});
  await add('one.txt');
  const draft = {file:'demo.html',notes:[{text:'note one'}],shot:Promise.resolve('first.png'),
    consume(sent) { this.notes = this.notes.filter(note => !sent.includes(note)); }};
  chat.updateAnnotation(task.id,draft);
  chat.setEnabled(false, 'no model');
  send(); $('[data-sticker]').click(); enter(); await tick();
  expect(!sent.length && input.value === 'first' && chat.context().step === 0 && $('[data-clear-files]').checkVisibility(), 'disabled');
  chat.setEnabled(true);
  enter(true); await tick();
  expect(!sent.length, 'IME');
  hold = Promise.withResolvers();
  enter(); enter(); send(); await tick();
  expect(sent.length === 1 && !input.value && typing.at(-1) && $('#send-btn').ariaBusy === 'true', 'duplicate or early release');
  write('second'); await add('two.txt');
  draft.notes.push({text:'note two'}); draft.shot = Promise.resolve('second.png');
  chat.updateAnnotation(task.id,draft);
  send(); write('third'); enter(); write('still editing');
  await tick();
  expect(sent.length === 1, 'ordered send');
  hold.resolve(); hold = null; await tick();
  expect(sent.map(m => m.text).join() === 'first,second,third' && input.value === 'still editing', 'lost text');
  expect(sent[0].attachments.join() === 'one.txt,first.png' && sent[1].attachments.join() === 'two.txt,second.png' &&
    !sent[2].attachments && !sent[2].context, 'crossed attachments');
  expect(sent[0].context.notes.join() === 'demo.html：note one' && sent[1].context.notes.join() === 'demo.html：note two' &&
    !draft.notes.length, 'overlapping annotations');
  chat.reference({taskId:task.id,file:'data.csv'});
  await add('three.txt');
  $('[data-sticker]').click(); await tick();
  expect(sent.length === 4 && sent[3].text.startsWith('[表情:') && !sent[3].context && !sent[3].attachments &&
    chat.context().file === 'data.csv' && input.value === 'still editing', 'sticker content');
  hold = Promise.withResolvers();
  send(); write('next'); chat.reference({taskId:task.id,quote:'an excerpt'}); send();
  await tick();
  hold.reject(Error('发送结果待确认')); hold = null; await tick();
  expect(sent.length === 5 && input.value === 'still editing' && chat.context().file === 'data.csv' &&
    $('#ctx').textContent.includes('three.txt') && $('#stream').textContent.includes('发送结果待确认'), 'failed draft');
  connect(); await tick();
  $('[data-restore-draft]').click();
  expect(input.value === 'next' && chat.context().quote === 'an excerpt' && !$('#ctx').textContent.includes('three.txt'), 'restore later click');
  $('[data-restore-draft]').click();
  expect(input.value === 'still editing' && chat.context().file === 'data.csv' && sent.length === 5, 'no automatic retry');
  $('[data-dismiss-draft]').click(); send(); await tick();
  expect(sent.length === 6 && sent.at(-1).attachments.join() === 'three.txt' && !input.value &&
    !typing.at(-1) && !$('#send-btn').ariaBusy, 'explicit retry');
  draft.notes.push({text:'keep this mark'});
  draft.shot = Promise.resolve(null);
  chat.updateAnnotation(task.id,draft); send(); await tick();
  expect(sent.length === 6 && draft.notes.length && chat.context()?.taskId === task.id, 'failed capture lost annotation');
  // Reopening an annotated result refreshes the screenshot on its draft without editing the marks.
  draft.shot = Promise.resolve('reopened.png');
  send(); await tick();
  expect(sent.length === 7 && sent.at(-1).attachments.join() === 'reopened.png' && !draft.notes.length, 'retry capture');
  hold = Promise.withResolvers();
  write('pending'); send(); $('[data-sticker]').click(); write('keep typing'); await add('later.txt');
  chat.reference({taskId:task.id,step:1});
  hold.reject(Error('未接收')); hold = null; await tick();
  expect(sent.length === 8 && document.querySelectorAll('[data-restore-draft]').length === 2, 'failed to pause sticker');
  const retrySticker = () => [...document.querySelectorAll('[data-restore-draft]')].find(b => b.textContent.includes('重发表情'));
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
  const reply = async (id, source, status = 'returned') => {
    const at = new Date().toISOString();
    store.apply({ type:'run', sessionId:main.id, runId:id, seq:++seq,
      run:{id, sessionId:main.id, source, input:'question', result:id, status, directives:[], startedAt:at, endedAt:at} });
    await tick();
  };
  const shows = text => $('#stream').textContent.includes(text);
  await reply('DIRECT_ANSWER', 'user');
  expect(shows('DIRECT_ANSWER'), 'open chat waited for phone');
  $('#stage').dispatchEvent(new PointerEvent('pointerdown', { bubbles:true }));
  await reply('WORK_ANSWER', 'notification');
  expect(shows('DIRECT_ANSWER') && !shows('WORK_ANSWER'), 'lost displayed answer or skipped peek timing');
  await reply('STOPPED_REPLY', 'user', 'stopped');
  expect(shows('已停止'), 'stopping waited for phone');
  hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  expect(shows('WORK_ANSWER'), 'hidden scene held a reply');
  delete document.hidden;
  return 'PASS typing, disabled, IME, ordered clicks, materials, uncertain receipt, retry, reply timing';
}

checkWindow(check);
