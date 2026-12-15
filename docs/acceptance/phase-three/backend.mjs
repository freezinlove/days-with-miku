// node --import tsx docs/acceptance/phase-three/backend.mjs
// On e98fae5 append --baseline (the old service ignores the desktop argument).
// Temporary SQLite, no model, memory review or GUI. Run three times on the same machine.
// Desktop first page <=50 settled companion runs. Full diagnostic snapshot unchanged.
// With 500 finished workers / 1,000 runs: idle tick <5ms, shutdown <500ms.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { WorkService } from '../../../src/work/index.ts';
import { WorkStore } from '../../../src/work/store.ts';
import { ControlledFactory, temporary } from '../../../tests/helpers.ts';

const elapsed = start => +(performance.now() - start).toFixed(2);
function median(fn, n = 5) {
  fn();
  const samples = Array.from({ length: n }, () => {
    const start = performance.now();
    fn();
    return elapsed(start);
  });
  return samples.sort((a, b) => a - b)[Math.floor(n / 2)];
}

for (const [turns, workers] of [[500, 500], [10000, 0], [50000, 0]]) {
  const tmp = temporary(), dataDir = tmp.dir('state'), cwd = tmp.dir('project');
  const options = { dataDir, factory: new ControlledFactory(), companionPrompt: '', automaticSkillReviews: false };
  let work = new WorkService(options);
  const parentSessionId = work.companionId;
  try {
    await work.close();
    const db = new WorkStore(join(dataDir, 'work.sqlite'));
    try {
      db.transaction(() => {
        for (let i = 0; i < turns; i++) {
          const at = new Date(1700000000000 + i * 1000).toISOString();
          const base = { input: 'x'.repeat(256), result: 'y'.repeat(1024), status: 'returned', startedAt: at, endedAt: at, directives: [] };
          db.saveRun({ ...base, id: 'chat-' + i, sessionId: parentSessionId, source: 'user' });
          if (i >= workers) continue;
          const sessionId = 'worker-' + i, runId = 'run-' + i;
          db.saveSession({ id: sessionId, role: 'worker', title: sessionId, cwd, createdAt: at });
          db.saveRun({ ...base, id: runId, sessionId, source: 'delegation' });
          db.saveTask({ id: 'task-' + i, sessionId, parentSessionId, runId, title: sessionId, goal: base.input, noticePending: false });
        }
      });
    } finally { db.close(); }
    const start = performance.now();
    work = new WorkService(options);
    const openMs = elapsed(start);
    const tickMs = median(() => work.backgroundTick(), 11);
    const snapshotMs = median(() => JSON.stringify(work.snapshot(true)));
    const desktop = work.snapshot(true);
    const bytes = Buffer.byteLength(JSON.stringify(desktop));
    let olderMs;
    if (process.argv.includes('--baseline')) assert.equal(desktop.runs.length, workers + turns);
    else {
      assert.equal(desktop.runs.length, workers + 50);
      assert.equal(desktop.before, 'chat-' + (turns - 50));
      olderMs = median(() => JSON.stringify(work.conversationPage(desktop.before)));
      // Check the entire history, not just the first page.
      let cursor = desktop.before, next = turns - 50;
      while (cursor) {
        const page = work.conversationPage(cursor);
        assert.ok(page.runs.length > 0 && page.runs.length <= 50);
        for (const row of page.runs.reverse()) assert.equal(row.id, 'chat-' + --next);
        cursor = page.before;
      }
      assert.equal(next, 0);
    }
    assert.equal(work.snapshot().runs.length, workers + turns);
    work.typing({ draft:true });
    const send = performance.now();
    await work.send(parentSessionId, 'queued');
    const sendMs = elapsed(send);
    await work.stop(parentSessionId);
    const close = performance.now();
    await work.close();
    console.log({ turns, workers, openMs, tickMs, snapshotMs, bytes, olderMs, sendMs, closeMs: elapsed(close) });
  } finally {
    await work.close();
    tmp.cleanup();
  }
}
