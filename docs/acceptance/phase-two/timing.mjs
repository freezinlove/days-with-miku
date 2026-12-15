// node --import tsx docs/acceptance/phase-two/timing.mjs
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { WorkService } from '../../../src/work/index.ts';
import { ControlledFactory, temporary, until } from '../../../tests/helpers.ts';

// Vary the send offset across the one-second background clock. Use independent
// temporary databases so the measurements do not coalesce into one user turn.
async function sample(index) {
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: tmp.dir('state'), factory, companionPrompt: '', notifyCompanion: false });
  const id = work.companionId;
  try {
    work.startBackground();
    await wait(20 + index * 48);
    const receipt = await work.send(id, 'timing');
    await until(() => factory.pending.has(id));
    const run = work.getRun(receipt.runId);
    factory.finish(id);
    await work.wait(id);
    assert.equal(factory.inputs.length, 1);
    return Date.parse(run.startedAt) - Date.parse(run.queuedAt);
  } finally { await work.close(); tmp.cleanup(); }
}
const times = (await Promise.all(Array.from({ length: 20 }, (_, i) => sample(i)))).sort((a,b) => a - b);
console.log('queue ms', { n: times.length, min: times[0], p50: times[9], p95: times[18], max: times.at(-1) });
assert.ok(times[0] >= 2000 && times[18] <= 2050);
