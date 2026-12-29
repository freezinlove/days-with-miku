import assert from 'node:assert/strict';
import test from 'node:test';
import { createController, fighterProgress } from '../web/games/note-fighter/controller.js';
import { noteFighter } from '../web/games/note-fighter.js';
import { arcadeSync } from '../web/app/arcade.js';

function memory(): globalThis.Storage {
  const entries = new Map<string,string>();
  return {
    get length(){return entries.size;},
    key:(i:number)=>[...entries.keys()][i] ?? null,
    clear:()=>entries.clear(),
    getItem: (k:string) => entries.get(k) ?? null,
    setItem: (k:string,v:string) => entries.set(k,v),
    removeItem: (k:string) => entries.delete(k),
  };
}
type Storage = ReturnType<typeof memory>;
const copy = (v:unknown) => JSON.parse(JSON.stringify(v));
const game = 'note-fighter';
function client(storage: Storage, id='one', post: (round:Record<string,unknown>)=>void = ()=>{}) {
  const progress = fighterProgress(id,storage);
  const result = createController({progress,audio:undefined,onResume:undefined,random:()=>0.4,
    onScore:(score:number,floor:undefined,meta:Record<string,unknown>)=>{
      assert.equal(floor,undefined);
      post({score,...meta});
    },
  });
  const tap=(code:string)=>{result.key(code,true);result.key(code,false);};
  return {...result, progress, tap};
}

test('fighter: only sequential formal wins light keys, isolated by companion and difficulty',()=>{
  const storage=memory(), scores:Record<string,unknown>[]=[];
  storage.setItem('note-fighter.octave.v1',JSON.stringify({completed:8}));
  storage.setItem('note-fighter.octave.open.v1',JSON.stringify({completed:8}));
  for(let d=1;d<=8;d++) {
    const r=client(storage,'one',s=>scores.push(s));
    assert.equal(r.progress.available(),d);
    if(d>1) r.tap('ArrowRight');
    assert.equal(r.snapshot().difficulty,d);
    if(d<8) {
      r.tap('ArrowRight'); r.tap('Enter');
      assert.equal(r.mode(),'home');
      assert.ok(r.back());
      assert.equal(r.snapshot().difficulty,d);
    }
    r.tap('Enter');
    r.tap('KeyF');
    r.update(1/60);
    assert.equal(r.ui.run!.p.energy,0);
    // Drive the engine's terminal callback without a lengthy combat simulation.
    const run=r.ui.run!;
    for(const room of [4,8,12,16]) {
      run.start(room);run.finishRoom();
      assert.equal(client(storage).ui.unlocked,1+room/4);
    }
    run.start(20);run.untouched=false;run.baseScore=1000;run.p.hp=4;run.finishRoom();
    r.update(1/60);
    const expected=Math.round(1400*[1,1.2,1.4,1.6,1.9,2.2,2.6,3][d-1]!);
    assert.equal(r.ui.justCleared,true);
    assert.equal(run.encore,d===8);
    assert.equal(r.settleNow(),false);
    r.update(.2);r.back();
    assert.equal(scores.length,d);
    assert.deepEqual(scores[d-1],{score:expected,room:20,difficulty:d,outcome:'win'});
    assert.equal(client(storage).ui.top,expected);
    assert.equal(client(storage,'other').ui.completed,0);
  }
  const complete=client(storage);
  assert.equal(complete.ui.completed,8);
  complete.tap('KeyA');complete.tap('Enter');
  assert.equal(complete.ui.run!.encore,true);
  assert.equal(complete.ui.run!.p.hp,6);
  assert.deepEqual(complete.ui.run!.levels,{basic:0,spin:0,summon:0});
});

test('fighter: practice unlocks chapters only; resume keeps mode and never posts to the board',()=>{
  const storage=memory();
  const c=client(storage,'one',()=>assert.fail('practice posted'));
  c.tap('ArrowDown');c.tap('Enter');c.tap('Tap7');
  assert.equal(c.mode(),'select');
  c.tap('Tap3');c.tap('KeyF');c.update(1/60);
  assert.equal(c.ui.run!.p.energy,39);
  const saved=copy(c.checkpoint());
  const r=client(storage,'one',()=>assert.fail('practice posted'));
  assert.ok(r.restoreCheckpoint(saved));
  assert.equal(r.mode(),'saved');
  r.tap('Enter');
  assert.equal(r.mode(),'paused');
  assert.ok(r.ui.run!.practice);
  assert.equal(r.ui.run!.p.energy,39);
  r.tap('KeyP');
  for(const room of [4,8,12,16,20]) {
    r.ui.run!.start(room); r.ui.run!.finishRoom();
  }
  r.update(1/60);
  const next=client(storage);
  assert.equal(next.ui.unlocked,5);
  assert.equal(next.ui.completed,0);
  assert.equal(next.ui.top,0);
  next.tap('KeyS');next.tap('Enter');next.tap('Enter');
  assert.equal(next.ui.run!.room,17);
  assert.ok(next.settleNow());
  assert.equal(next.ui.top,0);
});

test('fighter: a transient profile read failure never replaces earned tiers or best scores',()=>{
  const key='arcade-progress:v1:one:note-fighter';
  const prior={difficulty:7,completed:6,unlocked:[5,5,5,5,5,5,2,1],best:[32100,48102,78100,0,0,0,37130,0]};
  for (const score of [100,41200]) {
    const storage=memory(),original=JSON.stringify(prior);
    storage.setItem(key,original);
    const read=storage.getItem;
    storage.getItem=()=>{throw Error('storage unavailable');};
    const c=client(storage);
    c.tap('Enter');
    assert.equal(c.ui.run!.difficulty,1);
    c.ui.run!.baseScore=score;
    assert.ok(c.settleNow());
    c.dispose();
    assert.equal(read(key),original);
    storage.getItem=read;
    c.progress.retry();
    const best=prior.best.slice();
    best[0]=Math.max(best[0]!,score);
    assert.deepEqual(client(storage).progress.data,{...prior,best});
  }
});

test('fighter: a failed first read is retried before a valid high-tier slot is checked',()=>{
  const storage=memory();
  const first=client(storage);
  first.progress.data.completed=6;
  first.tap('Tap8');
  first.tap('Enter');
  const slot=copy(first.checkpoint());
  const read=storage.getItem;
  storage.getItem=()=>{storage.getItem=read;throw Error('temporary read failure');};
  const restored=client(storage);
  assert.ok(restored.restoreCheckpoint(slot));
  restored.tap('Enter');
  assert.equal(restored.ui.run!.difficulty,7);
});

test('saving a later room retries a temporary failure to persist a chapter unlock',()=>{
  const storage=memory();
  const active=client(storage);
  active.tap('Enter');
  const set=storage.setItem;
  storage.setItem=()=>{throw Error('storage busy');};
  active.ui.run!.start(4);
  active.ui.run!.finishRoom();
  assert.equal(active.ui.unlocked,2);
  storage.setItem=set;
  assert.equal(client(storage).ui.unlocked,1);
  active.ui.run!.start(5);
  const saved=copy(active.checkpoint());
  const restarted=client(storage);
  assert.equal(restarted.ui.unlocked,2);
  assert.ok(restarted.restoreCheckpoint(saved));
  restarted.tap('Enter');
  assert.equal(restarted.ui.run!.room,5);
});

test('fighter: edges arriving between CRT draws preserve W+J, air dash and flight attack',()=>{
  const a=client(memory());
  a.tap('Enter');
  a.key('KeyW',true,2); a.key('KeyJ',true,8);
  a.key('KeyW',false,9); a.key('KeyJ',false,10);
  a.update(.016,16);
  assert.equal(a.snapshot().hero?.action,'launch');
  a.update(.35,366);
  a.key('KeyD',true,367);a.key('KeyD',false,370);a.key('KeyD',true,374);
  a.update(.016,382);
  assert.ok(a.snapshot().air?.dashUsed);
  a.tap('KeyJ');a.update(.016,398);
  assert.equal(a.snapshot().hero?.action,'orbit');
  const state=copy(a.snapshot());
  a.exitMenu(true);a.update(10);a.exitMenu(false);
  assert.deepEqual(copy(a.snapshot()),state);
  a.suspend();a.update(1);
  assert.equal(a.mode(),'paused');
  a.tap('KeyR');
  assert.equal(a.mode(),'paused');
});

test('fighter: saved upgrade, cursor and random stream survive reload; no repeated grade',()=>{
  const storage=memory(),a=client(storage);
  a.progress.data.completed=1; a.tap('KeyD'); a.tap('KeyS'); a.tap('Enter');a.tap('Tap1');
  const r=a.ui.run!;
  r.wave=r.config!.waves.length;
  r.spawnWait=-1;
  r.finishRoom();
  assert.equal(a.mode(),'pick');
  a.tap('KeyD');
  const slot=copy(a.checkpoint()),b=client(storage);
  assert.ok(b.restoreCheckpoint(slot));
  b.tap('Enter');
  assert.equal(b.mode(),'pick');
  assert.equal(b.ui.choice,1);
  assert.deepEqual(b.ui.run!.options,r.options);
  for(const c of [a,b]){
    c.tap('KeyJ');
    assert.equal(c.ui.run!.rewards,1);
    assert.equal(c.mode(),'running');
  }
  assert.deepEqual(b.ui.run!.levels,r.levels);
  assert.equal(b.ui.run!.random(),r.random());
});

test('fighter reconnect while checking a four-game board still submits once on the upgraded backend',async()=>{
  const storage=memory();
  const posts:string[]=[];
  let complete!:(result:object)=>void;
  const stale=new Promise<object>(resolve=>{complete=resolve;});
  const client = arcadeSync({
    storage,companionId:'upgrade',warn:assert.fail,receive:()=>{},
    async api(_:string,round?:{roundId:string}) {
      if (!round) return stale;
      posts.push(round.roundId);
      if(posts.length===1)throw Error('backend upgrade');
      return {board:{games:[{id:game}]}};
    },
  });
  const submitted=client.submit({game,roundId:'early',difficulty:5,room:1,outcome:'settle',score:285});
  await new Promise(resolve=>setImmediate(resolve));
  const refresh=client.refresh();
  complete({games:[{id:'leek-loop'},{id:'beat-wing'},{id:'echo-rush'},{id:'note-runner'}]});
  await Promise.all([submitted,refresh]);
  assert.deepEqual(posts,['early','early']);
  assert.equal(client.isPending(game),false);
  assert.equal(storage.length,0);
});

test('other queues survive a corrupt fighter result with bogus practice metadata',async()=>{
  const storage=memory();
  const record={game,roundId:'same',score:285,difficulty:5,room:1,outcome:'settle',practice:0};
  storage.setItem('arcade-save:v1:one:'+game,JSON.stringify({id:game,roundId:'same',game:{score:285}}));
  storage.setItem('arcade-pending-note-fighter:one',JSON.stringify([record]));
  const posted:string[]=[];
  const sync=arcadeSync({storage,companionId:'one',warn:()=>{},receive:()=>{},
    async api(_:string,input:{game:string}){posted.push(input.game);return {board:{games:[]}};}});
  assert.ok(sync.saves.has(game));
  await sync.submit({game:'beat-wing',score:100});
  assert.deepEqual(posted,['beat-wing']);
  assert.ok(sync.saves.has(game));
});

test('fighter: explicit discard, corrupted save backup, score once, old and new queues are independent',async()=>{
  const storage=memory(),posted:Record<string,unknown>[]=[];
  let server=4;
  const connect=()=>arcadeSync({
    storage,companionId:'one',warn:()=>{},receive:()=>{},
    async api(_path:string,round?:Record<string,unknown>){
      const board={games:['leek-loop','beat-wing','echo-rush','note-runner','note-fighter'].slice(0,server).map(id=>({id}))};
      if(!round)return board;
      if(round.game===game && server===4)throw Error('old backend');
      posted.push(round);
      return {board};
    },
  });
  const sync=connect();
  const first=client(storage);
  first.tap('Enter');first.update(.12);
  sync.saves.write(game,first.checkpoint(),'one-round');
  let resumed=false;
  const open=async()=>{
    const g=noteFighter.create(()=>.4,{companionId:'one',storage,
      discard:(bad:boolean)=>sync.saves.discard(game,bad),
      onResume:()=>{resumed=true;},
      onScore:(score:number,_floor:undefined,meta:object)=>sync.submit({game,score,roundId:'one-round',...meta}),
    });
    const save=sync.saves.read(game);
    if(save)g.restoreCheckpoint(save);
    await g.ready;
    const tap=(k:string)=>{g.key(k,true);g.key(k,false);};
    return {g,tap};
  };
  const {g,tap}=await open();
  assert.equal(g.mode(),'saved');
  tap('KeyD');tap('Enter');
  assert.equal(g.mode(),'discard');
  g.back();assert.ok(sync.saves.has(game));tap('Enter');
  assert.equal(resumed,true);
  assert.equal(g.mode(),'paused');
  assert.ok(g.settleNow());
  assert.equal(g.settleNow(),false);
  assert.equal(sync.saves.has(game),false);
  g.dispose();
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(sync.isPending(game,'one-round'));
  await sync.submit({game:'note-runner',score:100});
  await sync.submit({game:'beat-wing',score:80});
  assert.deepEqual(posted.map(p=>p.game),['note-runner','beat-wing']);
  server=5;
  await connect().refresh();
  assert.deepEqual(posted[2],{game,score:0,difficulty:1,room:1,outcome:'settle',roundId:'one-round'});
  assert.equal(storage.getItem('arcade-pending-note-fighter:one'),null);

  const broken=copy(first.checkpoint());
  broken.game.version=999;
  sync.saves.write(game,broken,'damaged');
  const bad=await open();
  assert.equal(bad.g.mode(),'corrupt');
  assert.ok(sync.saves.has(game));
  bad.tap('KeyD'); bad.tap('Enter');
  assert.equal(bad.g.mode(),'home');
  assert.ok(storage.getItem('arcade-save:v1:one:note-fighter:damaged'));
  assert.equal(sync.saves.has(game),false);
  bad.g.dispose();
});
