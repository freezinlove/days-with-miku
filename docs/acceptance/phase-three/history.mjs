// node --import tsx docs/acceptance/phase-three/history.mjs
// Real Pi session reads. The HTTP stop controls an unrelated test worker on the same Node loop.
import assert from 'node:assert/strict';
import { appendFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { PiFactory } from '../../../src/harness/index.ts';
import { request } from '../../../src/client.ts';
import { startServer } from '../../../src/server.ts';
import { WorkStore } from '../../../src/work/store.ts';
import { WorkService } from '../../../src/work/index.ts';
import { ControlledFactory, until } from '../../../tests/helpers.ts';
import { fixture } from '../../../tests/model-fixture.ts';

const f = await fixture({ defaultProjectTrust: 'always' });
const factory = new PiFactory(f.config);
const elapsed = start => +(performance.now() - start).toFixed(2);
const ref = join(f.tmp.root, 'image-history.jsonl');
const { dataDir } = f.config;
try {
  const timestamp = new Date().toISOString();
  const line = entry => appendFileSync(ref, JSON.stringify({ timestamp, ...entry }) + '\n');
  line({ type:'session', version:3, id:'sample', cwd:f.cwd });
  const image = { type:'image', data:'A'.repeat(1024 ** 2), mimeType:'image/png' };
  for (let i = 1; i <= 100; i++) line({
    id:String(i), parentId:i === 1 ? null : String(i-1), type:'message',
    message:{ role:'user', content:[{type:'text', text:'question ' + i},image], timestamp:Date.now() },
  });
  line({ id:'101', parentId:'100', type:'message',
    message:{ role:'assistant', content:[{type:'toolCall',name:'read',id:'check',arguments:{path:'sample.md'}}] } });
  console.log({ bytes:statSync(ref).size });
  const controller = new ControlledFactory();
  const app = await startServer(f.config,controller);
  try {
    app.work.setOwnTimeLevel('off');
    for (const method of ['readChat','readSteps']) {
      for (const count of [1,1,1,1,3]) {
        const task = app.work.delegate('stop check','wait',f.cwd);
        await until(() => controller.pending.has(task.sessionId));
        const start = performance.now();
        const pending = Array.from({length:count},() => factory[method](ref));
        const syncMs = elapsed(start);
        const done = Promise.all(pending).then(results => {
          for (const value of results) {
            if (method === 'readChat') assert.equal(value[99]?.text, 'question 100');
            else assert.equal(value.steps[0]?.detail, 'sample.md');
          }
          return elapsed(start);
        });
        const receipt = await request(dataDir,'/sessions/' + task.sessionId + '/stop', {});
        const stopMs = elapsed(start);
        assert.ok(receipt.accepted);
        await app.work.wait(task.sessionId);
        assert.equal(app.work.getRun(task.runId).status,'stopped');
        console.log({ method, count, syncMs, stopMs, totalMs:await done });
      }
    }
  } finally { await app.close(); }
  // Same live Pi process on each open. Exercise the production quote assembly + IPC path,
  // independently of model/network/initialization and unrelated queue scans.
  const project = f.tmp.dir('long-work');
  const work = new WorkService({ dataDir:project, factory, companionPrompt:'', automaticSkillReviews:false });
  const db = new WorkStore(join(project,'work.sqlite'));
  const session = work.getSession(work.companionId);
  try {
    await work.openSession(session);
    let id = 0;
    for (const size of [1000,10000,50000]) {
      db.transaction(() => {
        while (id < size) db.saveRun({ id:'chat-' + ++id, sessionId:session.id, status:'returned', source:'user',
          input:'q'.repeat(250) + id, directives:[], result:'r'.repeat(1024), startedAt:timestamp, endedAt:timestamp });
      });
      const start = performance.now();
      await work.openSession(session);
      const firstMs = elapsed(start);
      const times = [];
      for (let i = 0; i < 3; ++i) {
        const at = performance.now();
        await work.openSession(session);
        times.push(elapsed(at));
      }
      console.log({ size, firstMs, warmMs:times });
    }
  } finally { db.close(); await work.close(); }
  assert.equal(f.requests.length,0);
} finally { await factory.close(); await f.close(); }
