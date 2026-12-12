import assert from 'node:assert/strict';
import test from 'node:test';
import { appendFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { PiFactory, type CompanionInputBatch } from '../src/harness/index.js';
import { readSession } from '../src/harness/history.js';
import { WorkService } from '../src/work/index.js';
import { temporary, workClock } from './helpers.js';
import { fixture } from './model-fixture.js';
import { loadConfig } from '../src/config.js';

test('large histories share only the in-flight SDK read and retain the branch and step boundaries', async () => {
  const tmp = temporary(), cwd = tmp.dir('project'), ref = join(tmp.root,'sample.jsonl');
  const factory = new PiFactory(loadConfig(tmp.dir('state')));
  const timestamp = new Date().toISOString();
  const item = (id: string, parentId: string, path: string) => ({ id, parentId, timestamp, type:'message',
    message: { role:'assistant', content:[{type:'toolCall',name:'read',id,arguments:{path:join(cwd,path)}}] } });
  const header = { type:'session', id:'sample', version:3, cwd, timestamp };
  const user = { type:'message', id:'user', timestamp, parentId:null, message:{role:'user',content:'原话 🐾'} };
  const records = [header, user, item('old','user','previous.txt'),
    { type:'compaction', id:'summary', timestamp, parentId:'old', summary:'摘要', firstKeptEntryId:'old', tokensBefore:30 },
    item('branch','user','branch.txt'), item('step','summary','latest.txt')];
  const write = (path: string, content: object[]) => {
    writeFileSync(path, content.map(entry => JSON.stringify(entry)).join('\r\n') + '\r\n');
    for (let i = 0; i < 9; ++i) appendFileSync(path, JSON.stringify({type:'custom',id:'pad'+i,timestamp,
      parentId:i ? 'pad'+(i-1) : 'step', customType:'padding', data:'A'.repeat(1024 ** 2)}) + '\n');
  };
  try {
    write(ref, records);
    const native = SessionManager.open(ref), before = statSync(ref);
    const [first, second, previous, latest, chat] = await Promise.all([
      readSession(ref), readSession(ref),
      factory.readSteps(ref,{ range:{ start:'user',end:'old',toolIterations:1 } }),
      factory.readSteps(ref,{ range:{ start:'summary',end:'step',toolIterations:1 } }),
      factory.readChat(ref),
    ]);
    assert.equal(first,second);
    assert.equal(first.getCwd(),native.getCwd());
    assert.deepEqual(first.getHeader(),native.getHeader());
    assert.deepEqual(first.getBranch().map(e => e.id),native.getBranch().map(e => e.id));
    assert.deepEqual(first.getEntries().map(e => e.id),native.getEntries().map(e => e.id));
    assert.deepEqual(previous.steps.map(s => s.detail),[join(cwd,'previous.txt')]);
    assert.deepEqual(latest.steps.map(s => s.detail),[join(cwd,'latest.txt')]);
    assert.equal(chat[0]?.text,'原话 🐾');
    await assert.rejects(factory.readSteps(ref,{ range:{start:'branch',end:'step',toolIterations:1} }),/边界/);
    assert.equal(statSync(ref).mtimeMs,before.mtimeMs);
    appendFileSync(ref, JSON.stringify({ ...user,id:'last',parentId:'pad8' }) + '\n{"type":');
    const size = statSync(ref).size;
    assert.equal((await readSession(ref)).getLeafId(),'last');
    assert.equal(statSync(ref).size,size);
    renameSync(ref,ref+'.previous');
    write(ref,[user]);
    await assert.rejects(readSession(ref), /session/);
    write(ref,[{ ...header,id:'replacement' },...records.slice(1)]);
    assert.equal((await readSession(ref)).getSessionId(),'replacement');
  } finally { await factory.close(); tmp.cleanup(); }
});

test('only completed inputs advance the label cursor, and a new Pi process rebuilds from work', async () => {
  const f = await fixture(), clock = workClock();
  const batches: CompanionInputBatch[] = [];
  class Observed extends PiFactory {
    override open(options: Parameters<PiFactory['open']>[0]) {
      const read = options.companionInputs;
      return super.open({ ...options, companionInputs: read && (async through => {
        const batch = await read(through);
        batches.push(batch);
        return batch;
      }) });
    }
  }
  const open = () => new WorkService({dataDir:f.config.dataDir, factory:new Observed(f.config),
    companionPrompt:'test',notifyCompanion:false,now:clock.now});
  let work = open();
  const id = work.companionId;
  async function send(text: string, attachments?: string[]) {
    const receipt = await work.send(id,text,'followUp','user',attachments);
    clock.tick(work); await work.wait(id);
    const run = work.getRun(receipt.runId);
    assert.equal(run.status,'returned',run.error);
    return run.id;
  }
  try {
    const file = join(f.cwd,'quote.txt');
    writeFileSync(file,'material');
    const one = await send('repeat',[file]);
    const two = await send('repeat');
    await send('third');
    assert.deepEqual(batches.map(b => b.through),[undefined,one,two]);
    assert.deepEqual(batches.map(b => b.completed.length),[0,1,1]);
    assert.deepEqual(batches[1]!.completed[0]?.attachments,[file]);
    assert.deepEqual(batches[2]!.active.map(i => i.prompt),['third']);
    await work.close();
    work = open();
    await send('after reopen');
    assert.deepEqual(batches.at(-1)!.completed.map(i => i.prompt),['repeat','repeat','third']);
    const users = f.requests.at(-1)!.messages.filter((m: {role:string}) => m.role === 'user' && JSON.stringify(m).includes('repeat'));
    assert.equal(users.length,2);
    assert.match(JSON.stringify(users[0]),/附件：quote.txt/);
    assert.doesNotMatch(JSON.stringify(users[1]),/附件：/);
    assert.equal(f.requests.length,4);
  } finally { await work.close(); await f.close(); }
});
