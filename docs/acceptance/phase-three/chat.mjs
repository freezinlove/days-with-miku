// Electron, after build. Use --full on e98fae5 to measure the previous full desktop snapshot.
import { checkWindow } from '../phase-two/window.mjs';

async function measure(root, total, full) {
  const { createChat } = await import(root + 'web/ui/chat.js');
  const { createStore } = await import(root + 'web/app/store.js');
  const { updateRunPreview } = await import(root + 'dist/preview.js');
  const store = createStore(updateRunPreview);
  const size = full ? total : 50;
  localStorage.clear();
  document.querySelector('#loading').hidden = true;
  let sounds = 0;
  const stream = document.querySelector('#stream');
  const runs = Array.from({length:size}, (_, i) => {
    const n = total - size + i;
    const time = new Date(1700000000000 + n * 60000).toISOString();
    return { id:'r'+n, sessionId:'main', source:'user', status:'returned', directives:[],
      startedAt:time, endedAt:time, input:'今天的任务进展 ' + n, result:'检查完了。\n\n- **文件**已保存。' };
  });
  const snap = {type:'snapshot', seq:1, sessions:[{id:'main'}], companionId:'main', tasks:[], runs,
    before:full ? undefined : runs[0].id};
  const start = performance.now();
  store.apply(snap);
  await Promise.resolve();
  createChat({ store, api: async () => {}, desktop: {}, onHer() { sounds++; } });
  const ready = performance.now();
  const nodes = stream.childElementCount;
  document.querySelector('#chat-open').click();
  const height = stream.scrollHeight;
  const opened = performance.now();
  if (!height || !stream.textContent.includes('进展 '+(total-1)) || sounds || nodes > size*3+1) throw Error('initial history');
  const sample = () => Math.round(performance.now() * 10) / 10;
  const first = sample();
  const run = {id:'live',sessionId:'main',source:'user',status:'running',input:'new',directives:[],startedAt:new Date().toISOString()};
  store.apply({type:'run',sessionId:'main',runId:'live',seq:2,run});
  await Promise.resolve();
  const addedMs = sample() - first;
  return JSON.stringify({total,size,nodes,readyMs:Math.round(ready-start),openMs:Math.round(opened-ready),addMs:Math.round(addedMs*10)/10,sounds});
}

const n = Number(process.argv.find(arg => /^\d+$/.test(arg)) || 10000);
checkWindow(measure, n, process.argv.includes('--full'));
