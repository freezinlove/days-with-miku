// After build, run with Electron. Measure the reads used at each 100 ms director tick.
import { checkWindow } from '../phase-two/window.mjs';

async function check(root) {
  const { createStore } = await import(root + 'web/app/store.js');
  const { createHerNow } = await import(root + 'web/ui/her-now.js');
  const { updateRunPreview } = await import(root + 'dist/preview.js');
  const store = createStore(updateRunPreview);
  const runs = Array.from({length:5000}, (_,i) => ({
    id:'chat' + i, sessionId:'main', status:'returned', startedAt:new Date(1000*i).toISOString(),
  }));
  const tasks = Array.from({length:500}, (_,i) => {
    const id = 'worker' + i;
    runs.push({id, sessionId:id, status:'returned', startedAt:new Date(1000*i).toISOString()});
    return {id, runId:id, sessionId:id, title:id};
  });
  const hint = createHerNow(store);
  const snapshot = {type:'snapshot',seq:0,runs,tasks,companionId:'main',sessions:[]};
  store.apply(snapshot);
  await Promise.resolve();
  const tick = () => {
    store.companionRun();
    store.activeWorkers();
    return hint();
  };
  tick();
  let reads = 0;
  for (const map of [store.state.tasks,store.state.runs]) {
    map.values = () => { ++reads; return Map.prototype.values.call(map); };
  }
  const start = performance.now();
  for (let i=0;i<100;i++) tick();
  const ms = performance.now()-start, idle = reads;
  for (let i=0;i<100;i++) {
    store.apply({type:'text', runId:'worker0', sessionId:'worker0', text:'x', seq:i+1});
    await Promise.resolve();
    tick();
  }
  const measurements = {msPer100Ticks:+ms.toFixed(2),idleReads:idle,streamReads:reads-idle};
  if (reads) throw Error(JSON.stringify(measurements));
  const run = {...runs.at(-1), status:'running'};
  store.apply({type:'run',seq:101,run});
  store.apply({type:'tool-start',seq:102,runId:run.id,name:'read',detail:'demo.md'});
  await Promise.resolve();
  if (tick() !== '在帮你翻资料') throw Error('missing or unsafe activity hint');
  store.apply({type:'run',seq:103,run:{...run,status:'returned'}});
  await Promise.resolve();
  if (tick()) throw Error('stale tool hint');
  return JSON.stringify(measurements);
}

checkWindow(check);
