// From the application root: node --import tsx docs/acceptance/project-audit/probe.mjs
// Diagnostic observations, not assertions that the observed behavior is correct.
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WorkService } from '../../../src/work/index.ts';
import { companionTools } from '../../../src/companion/index.ts';
import { WorkStore } from '../../../src/work/store.ts';
import { ControlledFactory, temporary, until } from '../../../tests/helpers.ts';

async function fixture(run) {
  const tmp = temporary();
  const dataDir = tmp.dir('state'), cwd = tmp.dir('project');
  const factory = new ControlledFactory();
  const options = { dataDir, factory, companionPrompt: '', automaticSkillReviews: false };
  let work = new WorkService({ ...options, notifyCompanion: false });
  const path = join(dataDir, 'work.sqlite');
  const reopen = async () => {
    await work.close();
    work = new WorkService(options);
    return work;
  };
  try { await run({ work, factory, cwd, path, reopen }); }
  finally { await work.close(); tmp.cleanup(); }
}

await fixture(async ({ work, factory, cwd, path }) => {
  const a = work.delegate('A', 'initial A', cwd);
  await until(() => factory.pending.has(a.sessionId));
  factory.finish(a.sessionId);
  await work.wait(a.sessionId);
  const db = new DatabaseSync(path);
  let refused = false;
  try {
    db.exec("CREATE TRIGGER audit_failure BEFORE UPDATE ON sessions BEGIN SELECT RAISE(ABORT,'audit fixture'); END");
    try { await work.send(a.sessionId, 'followup A', 'followUp', 'delegation'); }
    catch (error) { if (!String(error).includes('audit fixture')) throw error; refused = true; }
    db.exec('DROP TRIGGER audit_failure');
  } finally { db.close(); }
  const paused = !!work.snapshot().storageError;
  if (!paused) {
    const b = work.delegate('B', 'initial B', cwd);
    await until(() => factory.pending.has(b.sessionId));
  }
  console.log({ refused, paused, executedAfterRefusal: factory.inputs.some(x => x.text === 'followup A') });
});

await fixture(async ({ work, factory, cwd, path, reopen }) => {
  const task = work.delegate('old', 'initial', cwd);
  await until(() => factory.pending.has(task.sessionId));
  factory.finish(task.sessionId, 'fixture-marker');
  await work.wait(task.sessionId);
  const session = work.getSession(task.sessionId);
  await work.close();
  const db = new WorkStore(path);
  try { db.saveSession({ ...session, companionVisible: false }); } finally { db.close(); }
  const next = await reopen();
  next.startBackground();
  await next.wait(next.companionId);
  console.log({ listed: next.companionTasks().length,
    notified: factory.inputs.some(x => x.id === next.companionId && x.text.includes('fixture-marker')) });
});

await fixture(async ({ work, factory, cwd, reopen }) => {
  const a = work.delegate('Alpha', 'first', cwd);
  const b = work.delegate('Beta', 'second', cwd);
  for (const task of [a, b]) {
    await until(() => factory.pending.has(task.sessionId));
    factory.finish(task.sessionId, task === a ? 'alpha result' : 'b'.repeat(200) + 'TARGETB');
    await work.wait(task.sessionId);
  }
  const next = await reopen();
  next.startBackground();
  await next.wait(next.companionId);
  const notices = factory.inputs.filter(x => x.id === next.companionId);
  factory.readChat = async () => notices.map(({ text }, i) => ({
    id: 'n-' + i, role: 'notification', at: new Date().toISOString(), text,
  }));
  const search = companionTools(next).find(t => t.name === 'chat_search');
  const match = await search.execute({ query: 'TARGETB' });
  console.log({ notices: notices.length, found: match.includes('TARGETB'),
    includesAlphaId: match.includes(a.id), includesBetaId: match.includes(b.id) });
});

for (const count of [50, 200, 500]) await fixture(async ({ work, cwd, path, reopen }) => {
  const parentSessionId = work.companionId;
  await work.close();
  const db = new WorkStore(path);
  const input = 'x'.repeat(256), result = 'y'.repeat(1024);
  try {
    db.transaction(() => {
      for (let i = 0; i < count; i++) {
        const at = new Date(1700000000000 + i * 1000).toISOString();
        const sessionId = 'worker-' + i, runId = 'run-' + i;
        const common = { input, result, status: 'returned', startedAt: at, endedAt: at, directives: [] };
        db.saveSession({ id: sessionId, role: 'worker', title: sessionId, cwd, createdAt: at });
        db.saveRun({ ...common, id: 'chat-' + i, sessionId: parentSessionId, source: 'user' });
        db.saveRun({ ...common, id: runId, sessionId, source: 'delegation' });
        db.saveTask({ id: 'task-' + i, sessionId, parentSessionId, runId, title: sessionId, goal: input, noticePending: false });
      }
    });
  } finally { db.close(); }
  const next = await reopen();
  const median = fn => {
    fn();
    return Array.from({ length: 11 }, () => {
      const start = performance.now();
      fn();
      return performance.now() - start;
    }).sort((a,b) => a - b)[5].toFixed(2);
  };
  const tickMs = median(() => next.backgroundTick());
  const snapshotMs = median(() => JSON.stringify(next.snapshot()));
  const bytes = Buffer.byteLength(JSON.stringify(next.snapshot()));
  const start = performance.now();
  await next.close();
  console.log({ workers: count, runs: count * 2, tickMs, snapshotMs, bytes, closeMs: (performance.now() - start).toFixed(2) });
});
