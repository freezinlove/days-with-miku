// Opt-in, private fixtures on stdin. See replay.md. Never execute any recorded work.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { loadConfig, readApiKey, redactError } from '../../../dist/config.js';
import { WorkStore } from '../../../dist/work/store.js';
import { WorkMemory } from '../../../dist/work/personal-memory.js';
import { reflectionPrompt } from '../../../dist/companion/index.js';
import { reviewRequest } from '../../../dist/companion/review.js';

assert.equal(process.argv[2], '--real');
const source = loadConfig();
assert.ok(source.model.provider && source.model.model && readApiKey(source), 'Configure the test model first');
const persona = readFileSync(source.personaPath,'utf8');
const baseline = path => import(pathToFileURL(resolve(process.argv[3] ?? 'dist',path)).href);
const { WorkMemory: Original } = await baseline('work/personal-memory.js');
const { reflectionPrompt: originalPrompt } = await baseline('companion/index.js');
const cases = JSON.parse(readFileSync(0,'utf8'));
const rounds = process.argv[3] ? ['ABCD','BDAC','DCBA'] : ['D'];
const root = mkdtempSync(join(tmpdir(),'miku-replay-'));
process.env.HOME = process.env.USERPROFILE = join(root,'home');
process.env.APPDATA = join(root,'roaming');
process.env.LOCALAPPDATA = join(root,'local');
process.env.MIKU_HOME = join(root,'isolated');
const { PiFactory } = await import('../../../dist/harness/index.js');

async function trial(scene, group, repeat) {
  const prompt = 'AC'.includes(group) ? originalPrompt : reflectionPrompt.replace(
    /<example topic="([^"]+)">[\s\S]*?<\/example>\s*/g,
    (block,topic) => scene.omit.includes(topic) ? '' : block);
  for (const topic of scene.omit) {
    assert.ok(reflectionPrompt.includes(`topic="${topic}"`) && !prompt.includes(`topic="${topic}"`));
  }
  const dir = mkdtempSync(join(root,'trial-'));
  const config = loadConfig(dir);
  config.model = {...source.model};
  if (config.model.apiKeyFile) config.model.apiKeyFile = resolve(source.dataDir,config.model.apiKeyFile);
  const store = new WorkStore(':memory:'), factory = new PiFactory(config);
  const now = Date.parse(scene.at), notes = join(dir,'memory');
  const result = { scene:scene.name, group, repeat, model:config.model.model, thinking:scene.thinking,
    tools:[], calls:0, inputTokens:0 };
  const Memory = 'AB'.includes(group) ? Original : WorkMemory;
  let error;
  const memory = new Memory(dir, store, 'main', {
    now:()=>now, busy:()=>true, warn:e=>{ error=e; },
    openReview:async (cwd,text,tools) => {
      const session = await factory.open({
        id:randomUUID(), cwd, thinking:scene.thinking, memoryReview:true, projectContext:false,
        appendPrompt:[persona,prompt].join('\n\n'), tools,
        aboutYou:{text, save:(next,expected)=>assert.ok(memory.writeAboutYou(next,expected))},
        onEvent:e=>{
          if (e.type==='tool-start') result.tools.push(e.name);
          if (e.type==='review-usage') { result.calls=e.iterations; result.inputTokens=e.inputTokens; }
        },
      });
      return {...session, run:async material=>{
        // The closing writing request belongs to the prompt, independently of formatting.
        if ('CD'.includes(group)) assert.ok(material.endsWith(reviewRequest));
        if (group==='B') material += '\n\n' + reviewRequest;
        if (group==='C') material = material.slice(0,-reviewRequest.length) + '请按回顾指引处理以上新增材料。';
        result.chars = Array.from(material).length;
        const answer = await session.run(material);
        assert.equal(answer.evidence?.model?.id,config.model.model);
        return answer;
      }};
    },
  });
  try {
    for (const [name,text] of Object.entries(scene.files)) {
      const path = resolve(dir,name);
      assert.ok(path.startsWith(notes+sep) || path.startsWith(join(dir,'companion-workspace','studio')+sep));
      mkdirSync(dirname(path),{recursive:true});
      writeFileSync(path,text,{flag:'wx'});
    }
    for (const id of ['main','own']) {
      store.saveSession({id, role:id==='main'?'companion':'worker', ownTime:id==='own', cwd:dir, title:id, createdAt:scene.at});
    }
    for (const run of scene.runs) store.saveRun(run);
    const start = Date.now();
    memory.tick();
    while (memory.reviewing) await wait(25);
    if (error) throw error;
    assert.ok(store.session('main').memoryProgress, 'No review triggered');
    result.ms = Date.now()-start;
    result.changes = {};
    for (const file of readdirSync(notes,{recursive:true,withFileTypes:true})) {
      if (!file.isFile()) continue;
      const path = join(file.parentPath,file.name), name = path.slice(dir.length+1).replaceAll('\\','/');
      const after = readFileSync(path,'utf8'), before = scene.files[name] ?? '';
      if (after!==before) result.changes[name] = after.startsWith(before) ? after.slice(before.length) : after;
    }
    console.log(JSON.stringify(result));
  } finally {
    await memory.close(); await factory.close(); store.close();
  }
}

try {
  for (const [index,groups] of rounds.entries()) {
    for (const group of groups) {
      if (process.argv.includes('--prompts-only') && 'AC'.includes(group)) continue;
      const done = await Promise.allSettled(cases.map(scene=>trial(scene,group,index+1)));
      for (const test of done) if (test.status==='rejected') throw test.reason;
    }
  }
} catch (e) {
  console.error(redactError(e,source));
  process.exitCode=1;
} finally { rmSync(root,{recursive:true,force:true}); }
