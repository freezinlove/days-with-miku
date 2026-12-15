// Real chat, fake slow transport. Run with Electron after build.
import { checkWindow } from '../phase-two/window.mjs';

async function check(root) {
  const { createChat } = await import(root + 'web/ui/chat.js');
  const { createStore } = await import(root + 'web/app/store.js');
  const { updateRunPreview } = await import(root + 'dist/preview.js');
  const store = createStore(updateRunPreview);
  const $ = s => document.querySelector(s);
  const stream = $('#stream');
  const tick = () => new Promise(resolve => setTimeout(resolve, 25));
  const expect = (ok, name) => { if (!ok) throw Error(name); };
  const turn = n => {
    const time = new Date(1700000000000 + 60000 * n).toISOString();
    return { id:'r'+n, sessionId:'main', status:'returned', source:'user', startedAt:time,
      endedAt:time, directives:[], input:'question '+n, result:'answer '+n+'\n\nsecond bubble '+n };
  };
  const range = (start, count) => Array.from({length:count}, (_, i) => turn(start+i));
  let sounds = 0, opened, seq = 0;
  const requests = [];
  const worker = { ...turn(0), sessionId:'w', source:'delegation', files:['out.txt'] };
  const recent = range(101,50);
  // Question 101 queued while turn 100 was still running.
  recent[0].queuedAt = new Date(Date.parse(recent[0].startedAt) - 56000).toISOString();
  const connect = () => store.apply({ type:'snapshot', seq:++seq, companionId:'main', before:'r101',
    sessions:[{id:'main'}, {id:'w',cwd:'C:/fixture'}],
    tasks:[{id:'task',runId:'r0',sessionId:'w'}], runs:[worker,...recent] });
  const api = async path => {
    if (path === '/typing') return;
    const request = Promise.withResolvers();
    requests.push({path, ...request});
    return request.promise;
  };
  $('#loading').hidden = true;
  connect(); await tick();
  const chat = createChat({store, api, desktop:{}, onHer() { sounds++; }, onOpenTask(task) { opened = task; }});
  $('#chat-open').click();
  const top = () => {
    stream.scrollTop = 5;
    stream.dispatchEvent(new Event('scroll'));
  };
  const users = () => [...stream.querySelectorAll('.m.me')].map(el => el.textContent);
  const position = () => [...stream.querySelectorAll('.m')].find(el =>
    el.getBoundingClientRect().top >= stream.getBoundingClientRect().top + 60);
  await tick();
  expect(users().length === 50 && !requests.length && !sounds, 'not a quiet first page');
  document.body.dataset.shot = 'crt';
  store.setConnected(true);
  await tick();
  expect(!stream.clientHeight && !requests.length, 'hidden CRT fetched history');
  document.body.dataset.shot = 'main';
  await tick();
  chat.holdReply(true);
  top(); top(); await tick();
  expect(requests.length === 1 && requests[0].path === '/conversation?before=r101', 'duplicate or wrong cursor');
  // Move past that question while the previous page is in flight.
  stream.scrollTop = 165;
  stream.dispatchEvent(new Event('scroll'));
  const anchor = position(), y = anchor.getBoundingClientRect().top;
  const page = range(51,50);
  page[49].endedAt = new Date(Date.parse(recent[0].startedAt) - 1500).toISOString();
  page[49].result = 'Late response with several lines. '.repeat(11);
  let parsed = 0;
  const saved = page[1].result;
  Object.defineProperty(page[1], 'result', {get() { parsed++; return saved; }});
  page[0] = {...page[0],taskIds:['task'],reportedRuns:{task:'r0'}};
  requests[0].resolve({runs:[...page,recent[0]], before:'r51'});
  await tick();
  const delta = () => Math.abs(anchor.getBoundingClientRect().top - y);
  const crossed = delta();
  expect(stream.textContent.indexOf('question 101') < stream.textContent.indexOf('Late response') &&
    stream.textContent.indexOf('Late response') < stream.textContent.indexOf('answer 101'), 'queue order changed');
  expect(anchor.isConnected && delta() <= 2 && users().length === 100, 'lost reading position '+delta());
  expect(!sounds && !chat.revealing() && stream.textContent.includes('second bubble 51'), 'old bubble held or replayed');
  expect(parsed > 0, 'old turn not rendered');
  parsed = 0;
  $('.delivery').click();
  expect(opened?.runId === 'r0' && opened.file === 'out.txt', 'lost original delivery');
  top(); await tick();
  connect(); await tick();
  requests[1].resolve({runs:[turn(1)]});
  await tick();
  expect(users().length === 100 && store.state.before === 'r51', 'late page after reconnect');
  expect(requests.length === 3, 'top of chat stalled after reconnect');
  requests[2].reject(Error('offline')); await tick();
  expect($('[data-retry-history]') && users().length === 100, 'lost history after failure');
  $('[data-retry-history]').click();
  expect(requests[3].path === '/conversation?before=r51', 'wrong retry');
  store.apply({type:'run',seq:++seq,sessionId:'main',runId:'r151',run:{...turn(151),result:'new reply'}});
  await tick();
  expect(!sounds && !stream.textContent.includes('new reply'), 'skipped phone');
  chat.holdReply(false);
  expect(sounds === 1 && stream.textContent.includes('new reply') && !$('#chat-latest').hidden, 'new reply stole scroll');
  const reading = position(), before = reading.getBoundingClientRect().top;
  requests[3].resolve({runs:range(1,50)});
  await tick();
  const moved = Math.abs(reading.getBoundingClientRect().top - before);
  expect(moved <= 2 && !store.state.before && !$('#stream [data-retry-history]'), 'jumped on retry '+moved);
  expect(users().length === 151 && users().every((v,i) => v === 'question '+(i+1)), 'gaps, duplicates or reordering');
  top(); await tick();
  expect(requests.length === 4 && sounds === 1, 'fetched beyond oldest or repeated sound');
  $('#chat-latest').click();
  expect(stream.scrollHeight - stream.scrollTop - stream.clientHeight <= 4, 'return to newest');
  // Nothing in a pure worker preview batch touches the timeline, even after scrolling through it.
  let reads = 0;
  const turns = store.companionRuns;
  store.companionRuns = () => { reads++; return turns(); };
  const progress = () => store.apply({type:'text',sessionId:'w',runId:'r0',seq:++seq,text:'work'});
  for (let i = 0; i < 20; i++) { progress(); await Promise.resolve(); }
  expect(!reads && store.preview('r0').text.length === 80, 'worker stream touched chat or lost preview');
  progress();
  store.apply({type:'interaction',sessionId:'w',seq:++seq,interaction:{id:'a',kind:'confirm',title:'Action required'}});
  store.apply({type:'notice',sessionId:'w',seq:++seq,id:'notice',text:'Problem'});
  await tick();
  expect(stream.textContent.includes('Action required') && stream.textContent.includes('Problem'), 'missed action or notice '+stream.textContent.slice(-90));
  expect(parsed === 0, 'reprocessed a settled reply');
  // A completed response flushes pending chunks even if its animation frame has not run.
  Object.defineProperty(document, 'hidden', {configurable:true, get:() => false});
  const live = { ...turn(152), status:'running', result:undefined };
  const emit = event => store.apply({sessionId:'main',runId:live.id,seq:++seq,...event});
  emit({type:'run',run:live}); await tick();
  reads = 0;
  for (let i = 0; i < 20; i++) { emit({type:'text', text:'chunk'}); await Promise.resolve(); }
  expect(reads === 0, 'rendered each chunk');
  emit({type:'run',run:{...live,status:'returned',result:'FINAL'}});
  await Promise.resolve();
  expect(stream.textContent.includes('FINAL') && parsed === 0, 'delayed completion or reprocessed history');
  const answer = (n,result) => store.apply({type:'run',seq:++seq,sessionId:'main',runId:'r'+n,run:{...turn(n),result}});
  const heard = sounds;
  answer(153, 'FIRST\n\nLAST'); await Promise.resolve();
  answer(154, 'NEXT'); await Promise.resolve();
  expect(!stream.textContent.includes('NEXT') && sounds === heard+1, 'quick answer overtook a paced bubble');
  await new Promise(resolve => setTimeout(resolve, 1000));
  const text = [...stream.querySelectorAll('.m.her .say')].slice(-3).map(el => el.textContent);
  expect(text.join() === 'FIRST,LAST,NEXT' && sounds === heard+3, 'paced reply order or sound');
  delete document.hidden;
  return 'PASS pagination, original delivery, mixed events, quiet history, reconnect, retry, latest, queued shift '+crossed+'px, retry shift '+moved+'px';
}

checkWindow(check);
