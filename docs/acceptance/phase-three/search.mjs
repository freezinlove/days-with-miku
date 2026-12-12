// node --import tsx docs/acceptance/phase-three/search.mjs
// Issue the stop from outside the server's event loop, so a stall cannot delay the measuring clock.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { request } from '../../../src/client.ts';

if (process.argv.includes('--stop-client')) {
  process.on('message', async ({dataDir,sessionId,target}) => {
    await wait(Math.max(0, target - Date.now()));
    const start = Date.now();
    const receipt = await request(dataDir, '/sessions/'+sessionId+'/stop', {});
    process.send({ start, stopMs:Date.now()-start, accepted:receipt.accepted });
  });
  process.send('ready');
} else {
  const { ControlledFactory, until } = await import('../../../tests/helpers.ts');
  const { fixture } = await import('../../../tests/model-fixture.ts');
  const { PiFactory } = await import('../../../src/harness/index.ts');
  const { startServer } = await import('../../../src/server.ts');
  const { WorkStore } = await import('../../../src/work/store.ts');
  const f = await fixture(), factory = new PiFactory(f.config);
  const {dataDir} = f.config, ref = join(f.tmp.root,'example.jsonl');
  const controls = new ControlledFactory();
  controls.readChat = path => factory.readChat(path);
  const app = await startServer(f.config, controls), {work} = app;
  const db = new WorkStore(join(dataDir,'work.sqlite')), sessionId = work.companionId;
  const client = fork(import.meta.filename, ['--stop-client'], {windowsHide:true});
  const timestamp = '2026-12-11T10:00:00Z';
  try {
    work.setOwnTimeLevel('off');
    await once(client, 'message');
    writeFileSync(ref, JSON.stringify({type:'session',version:3,id:'audit',cwd:f.cwd,timestamp})+'\n');
    let i = 0;
    for (const total of [10000,50000]) {
      db.transaction(() => {
        let lines = '';
        while (i < total) {
          const id = String(++i), input = 'q'.repeat(250)+id;
          db.saveRun({id:'r'+id,sessionId,source:'user',input,result:'r'.repeat(1024),
            startedAt:timestamp,endedAt:timestamp,directives:[],status:'returned'});
          lines += JSON.stringify({type:'message',id,parentId:i>1?String(i-1):null,timestamp,
            message:{role:'user',content:[{type:'text',text:input}],timestamp:Date.parse(timestamp)}})+'\n';
          if (i % 500 === 0) { appendFileSync(ref,lines); lines = ''; }
        }
        if (lines) appendFileSync(ref,lines);
        db.saveSession({...db.session(sessionId),ref,memoryProgress:{through:'r'+total}});
      });
      for (const searching of [false,false,true,true]) {
        const task = work.delegate('stop check','wait',f.cwd);
        await until(() => controls.pending.has(task.sessionId));
        const begin = Date.now(), reply = once(client, 'message');
        client.send({dataDir,sessionId:task.sessionId,target:begin+(total===10000 ? 30 : 220)});
        if (searching) assert.equal(await work.searchCompanionChat({query:'not-found'}),'没找到。');
        const end = Date.now(), [result] = await reply;
        await work.wait(task.sessionId);
        assert.ok(result.accepted && work.getRun(task.runId).status === 'stopped');
        if (searching) assert.ok(result.start < end, 'stop did not overlap search');
        console.log({total,searching,searchMs:end-begin,stopAt:result.start-begin,stopMs:result.stopMs});
      }
    }
    assert.equal(f.requests.length,0);
  } finally {
    client.kill();
    db.close(); await app.close(); await factory.close(); await f.close();
  }
}
