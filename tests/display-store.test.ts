import assert from 'node:assert/strict';
import test from 'node:test';
import { createStore } from '../web/app/store.js';
import { updateRunPreview } from '../src/preview.js';

const turn = (n: number, status = 'returned') => ({
  id: 'm' + n, sessionId: 'main', status,
  startedAt: status === 'queued' ? '' : new Date(n * 1000).toISOString(),
});
const snapshot = { type: 'snapshot', seq: 0, companionId: 'main', sessions: [], tasks: [] };

test('first live appearance of a proactive turn reaches the director once, never on snapshot or replay', () => {
  const store = createStore(updateRunPreview);
  const hello = { ...turn(1), source:'review', trigger:'introduction' };
  store.apply({ ...snapshot, runs:[] });
  assert.equal(store.apply({ type:'run', seq:1, run:hello }), hello);
  assert.equal(store.companionRun(), undefined, 'a preset never pretends to run a model');
  assert.equal(store.apply({ type:'run', seq:2, run:hello }), undefined);
  assert.equal(store.apply({ ...snapshot, seq:3, runs:[hello] }), undefined);
  const greeting = { ...turn(2,'running'), source:'review', trigger:'greeting' };
  assert.equal(store.apply({ type:'run', seq:2, run:greeting }), undefined);
  assert.equal(store.apply({ type:'run', seq:4, run:greeting }), greeting);
  assert.equal(store.apply({ type:'run', seq:5, run:{...greeting,status:'returned'} }), undefined);
});

test('director reads use the current task and run after queue transitions and snapshots', () => {
  const store = createStore(updateRunPreview);
  const task = { id:'t', runId:'r', sessionId:'worker' };
  const run = { ...turn(1,'queued'), id:task.runId, sessionId:task.sessionId };
  store.apply({ ...snapshot, tasks:[task], runs:[turn(2,'running'),turn(3,'queued'),run] });
  assert.equal(store.companionRun().id, 'm2');
  assert.equal(store.activeWorkers(), 1);
  assert.equal(store.latestTaskAt(), 0);
  store.apply({ type:'run', seq:1, run:turn(2) });
  assert.equal(store.companionRun().id, 'm3');
  store.apply({ type:'run', seq:2, run:{...run, status:'running', startedAt:turn(5).startedAt} });
  assert.equal(store.latestTaskAt(), 5000);
  const tasks = store.tasks(), turns = store.companionRuns();
  store.apply({ type:'text', seq:3, runId:run.id, text:'progress' });
  assert.equal(store.tasks(), tasks);
  assert.equal(store.companionRuns(), turns);
  store.apply({ type:'run', seq:4, run:{...run, status:'returned', endedAt:turn(6).startedAt} });
  assert.equal(store.activeWorkers(), 0);
  assert.equal(store.latestTaskAt(), 6000);
  store.apply({ type:'task', seq:5, task:{...task,runId:'next'} });
  store.apply({ type:'run', seq:6, run:{...run,id:'next'} });
  assert.equal(store.activeTasks()[0].runId, 'next');
  store.apply({ ...snapshot, runs:[] });
  assert.equal(store.activeWorkers(), 0);
  assert.equal(store.latestTaskAt(), 0);
  assert.equal(store.companionRun(), undefined);
});

test('older pages preserve live records and survive overlapping reconnects only', async () => {
  const store = createStore(updateRunPreview);
  const recent = turn(4, 'running');
  store.apply({ ...snapshot, runs:[turn(3),recent], before:'m3' });
  let added: unknown;
  store.subscribe((_: unknown, events: Array<{type:string; runs?:unknown[]}>) => {
    added = events.find(e => e.type === 'history')?.runs;
  });
  store.prependHistory({ runs:[turn(2),turn(2),turn(4)], before:'m2' });
  await Promise.resolve();
  assert.deepEqual(added, [turn(2)]);
  assert.deepEqual(store.companionRuns(), [turn(2),turn(3),recent]);
  store.apply({ ...snapshot, runs:[turn(4),turn(5)], before:'m4' });
  assert.deepEqual(store.companionRuns(), [turn(2),turn(3),turn(4),turn(5)]);
  assert.equal(store.state.before, 'm2');
  store.prependHistory({ runs:[turn(1)] });
  store.apply({ ...snapshot, runs:[turn(5),turn(6)], before:'m5' });
  assert.equal(store.companionRuns().length, 6);
  assert.equal(store.state.before, undefined);
  store.apply({ ...snapshot, runs:[turn(10),turn(11)], before:'m10' });
  assert.deepEqual(store.companionRuns(), [turn(10),turn(11)]);
  assert.equal(store.state.before, 'm10');
});
