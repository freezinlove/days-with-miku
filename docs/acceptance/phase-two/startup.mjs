// npm run build, then node --import tsx docs/acceptance/phase-two/startup.mjs
// Compare fresh Pi children with and without a speculative local read. No pre-execution.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fixture, answer } from '../../../tests/model-fixture.ts';
import { until } from '../../../tests/helpers.ts';
import { startServer } from '../../../dist/server.js';
import { request } from '../../../dist/client.js';

const cold = [], prefetched = [], warm = [];
for (const preload of [false, true, true, false, true, false, false, true]) {
  const arrivals = [];
  const f = await fixture({ retry: { enabled: false } }, (_input, res) => {
    arrivals.push(Date.now());
    answer(res, 'ok');
  });
  const app = await startServer(f.config);
  try {
    app.work.setOwnTimeLevel('off');
    for (const message of ['first', 'second']) {
      const receipt = await request(f.config.dataDir, '/messages', { text: message });
      if (message === 'first' && preload) {
        await Promise.all(['worker-entry', 'pi', 'native'].map(name =>
          readFile(new URL('../../../dist/harness/' + name + '.js', import.meta.url))));
        assert.equal(arrivals.length, 0);
      }
      await until(() => app.work.getRun(receipt.runId).status === 'returned', 20000);
      const run = app.work.getRun(receipt.runId);
      assert.ok(Date.parse(run.startedAt) - Date.parse(run.queuedAt) >= 2000);
      const group = message === 'second' ? warm : preload ? prefetched : cold;
      group.push(arrivals.at(-1) - Date.parse(run.startedAt));
    }
    assert.equal(arrivals.length, 2);
  } finally { await app.close(); await f.close(); }
}
console.log('Start to local model request, ms', { cold, prefetched, warm });
