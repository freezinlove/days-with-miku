import { checkWindow } from './window.mjs';

async function check(root) {
  const { createChat } = await import(root + 'web/ui/chat.js');
  const { createStore } = await import(root + 'web/app/store.js');
  const { updateRunPreview } = await import(root + 'dist/preview.js');
  const { taskPanel, rowHtml } = await import(root + 'web/ui/tasks.js');
  const store = createStore(updateRunPreview);
  const $ = selector => document.querySelector(selector);
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const expect = (ok, name) => { if (!ok) throw Error(name); };
  $('#loading').hidden = true;
  const main = {id:'main',cwd:'C:/fixture'};
  const task = {id:'task',sessionId:'worker',runId:'run',title:'demo'};
  const run = {id:'run',sessionId:'worker',status:'running',source:'delegation',startedAt:new Date().toISOString(),directives:[]};
  let seq = 0, reads = 0, sent;
  const steps = Array.from({length:24}, (_,i) => ({ tool:'bash', detail:'step '+i, output:'output '+i }));
  const api = async (path,body) => {
    if (path === '/messages') sent = body;
    if (path.startsWith('/tasks/')) { reads++; return {steps:steps.slice(),changes:[]}; }
  };
  const chat = createChat({store,api,onSent() {}});
  store.apply({type:'snapshot',seq,companionId:main.id,sessions:[main,{id:'worker',cwd:main.cwd}],tasks:[task],runs:[run]});
  await tick();
  $('#ws').hidden = false;
  const cleanup = taskPanel({store,chat,api}).render($('#ws'),{id:task.id},{});
  await tick();
  const section = $('.steps .st:nth-child(4) .out'), scroller = $('.wb');
  scroller.scrollTop = section.offsetTop - 100;
  const top = scroller.scrollTop;
  function select(source) {
    const range = new Range();
    range.selectNodeContents(source.firstChild);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    source.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}));
  }
  const event = async (type,props={}) => {
    store.apply({type,seq:++seq,sessionId:task.sessionId,runId:run.id,...props});
    await tick();
  };
  select(section);
  await event('text',{text:'update',sessionId:'other',runId:'other'});
  expect(section.isConnected && getSelection().toString() === 'output 3' && $('.pop'), 'lost selection');
  $('.pop button').click();
  const editor = $('.quote textarea');
  editor.value='还在输入'; editor.setSelectionRange(1,3);
  const intact = () => editor.isConnected && document.activeElement === editor && editor.value === '还在输入' &&
    editor.selectionStart === 1 && editor.selectionEnd === 3;
  await event('tool-end',{sessionId:'other',runId:'other'});
  expect(reads === 1 && intact(), 'unrelated worker interrupted quote');
  await event('tool-start',{name:'read',detail:'file'});
  expect($('.st.now')?.textContent.includes('file') && intact(), 'tool start');
  steps.push({tool:'read',detail:'file'});
  await event('tool-end',{name:'read'});
  expect(!$('.st.now') && reads === 2 && intact() && section.isConnected && scroller.scrollTop === top, 'tool end or scroll');
  editor.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}));
  const finished = {...run,status:'returned',result:'finished',endedAt:new Date().toISOString()};
  await event('run',{run:finished});
  expect(intact() && $('[data-result]').textContent.includes('finished') && !chat.context(), 'task end');
  const box = $('.cm.quote').getBoundingClientRect(), ws = $('#ws').getBoundingClientRect();
  expect(box.top >= ws.top && box.bottom <= ws.bottom, 'quote is clipped');
  const next = {...run,id:'next'};
  await event('run',{runId:next.id,run:next,task:{...task,runId:next.id}});
  expect(intact(), 'new turn');
  $('.quote .add').click();
  expect(chat.context().runId === 'run' && chat.context().step === 3 && chat.context().quote === 'output 3', 'quote source changed');
  $('#send-btn').click(); await tick();
  expect(sent?.context.taskId === 'task' && sent.context.step === 3 && sent.text.includes('output 3') && sent.text.includes('还在输入'), 'sent quote');
  select($('.out')); $('.pop button').click(); $('.quote .cancel').click();
  expect(!$('.quote') && !chat.context() && !CSS.highlights.has('miku-quote'), 'cancel');
  for (const [status,label] of Object.entries({queued:'排队中',running:'在想',returned:'已返回',failed:'未能完成',interrupted:'已中断',stopped:'已停止'}))
    expect(rowHtml({...task,run:{...run,status}}).includes(label),status+' label');
  cleanup();
  return 'PASS selection, note focus, IME, scroll, worker events, end and follow-up, quote source, cancel, status';
}

checkWindow(check);
