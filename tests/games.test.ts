import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { games } from '../web/games/index.js';
import { arcadeSync } from '../web/app/arcade.js';
import { Arcade } from '../src/arcade.js';
import type { PendingItem } from '../src/companion/index.js';
import { temporary } from './helpers.js';

const none = () => ({ down: new Set<string>(), pressed: new Set<string>() });
const press = (...codes: string[]) => ({ down: new Set(codes), pressed: new Set(codes) });
const seeded = (seed = 7) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// The fighter has an ordered input stream, a lazy title and a resume prompt.
// Its complete desktop contract is tested in note-fighter.test.ts.
const classic = games.filter(g => g.id !== 'note-fighter');
test('the five CRT ids match the arcade and all classic titles can finish', () => {
  assert.deepEqual(games.map(g => g.id), ['leek-loop', 'beat-wing', 'echo-rush', 'note-runner','note-fighter']);
  for (const def of classic) {
    const reported: number[] = [];
    const game = def.create(seeded(), {onScore: (value: number) => reported.push(value)});
    assert.equal(game.snapshot().mode, 'home');
    assert.equal(game.click(84, 170), 'Enter');
    game.update(1 / 60, press('Enter'));
    const mode = game.snapshot().mode;
    game.update(1 / 60, press('KeyP'));
    assert.equal(game.snapshot().mode, 'paused');
    const frozen = JSON.stringify(game.snapshot());
    for (let i = 0; i < 120; i++) game.update(1 / 60, none());
    assert.equal(JSON.stringify(game.snapshot()), frozen);
    game.update(1 / 60, press('KeyP'));
    assert.equal(game.snapshot().mode, mode);
    if (def.id === 'beat-wing') game.update(1 / 60, press('Space'));
    for (let i = 0; i < 60 * 200 && !game.done; i++) game.update(1 / 60, i % 15 ? none() : press('Digit1'));
    assert.equal(game.done, true, def.id);
    assert(Number.isInteger(game.score) && game.score >= 0, def.id);
    game.dispose();
    assert.deepEqual(reported, [game.score], 'each natural ending reports exactly once, including zero');
  }
});

test('every leaderboard starts with a beatable score and crossing it creates one pending item', async () => {
  const tmp = temporary();
  const items: Extract<PendingItem, { kind: 'arcade' }>[] = [];
  let draw = 0;
  const arcade = new Arcade(tmp.root, item => items.push(item), () => 1000, () => draw);
  const disk = new DatabaseSync(join(tmp.root, 'arcade.sqlite'), { readOnly: true });
  try {
    const board = arcade.board();
    assert.deepEqual(board.games.map(game => [game.id, game.her.map(score => score.score)]),
      [['leek-loop', [50]], ['beat-wing', [50]], ['echo-rush', [390]], ['note-runner', [390]], ['note-fighter', [1500]]]);
    assert.equal(disk.prepare('SELECT count(*) AS n FROM scores').get()?.n, 0, 'board reads never persist starter scores');
    for (const game of board.games) {
      const score = game.her[0]!.score;
      const result = (score:number) => arcade.play({game:game.id, score,
        ...(game.id==='note-fighter' && {difficulty:1, room:1, outcome:'settle'})});
      result(score - 1);
      result(score);
      assert.equal(items.filter(item => item.game === game.id).length, 0);
      result(score + 1);
      result(score + 2);
      assert.deepEqual(items.filter(item => item.game === game.id).map(item =>
        [item.kind, item.who, item.score, item.beaten]),
        [['arcade', 'user', score + 1, { holder: 'her', score }]]);
    }
    for (const [i, game] of board.games.entries()) {
      draw = (i + 0.25) / board.games.length;
      const real = await arcade.play({ herPlay: true });
      assert.equal(real.her?.game, game.id);
      assert.deepEqual(real.board.games[i]!.her.map(score => score.score), [real.her?.score]);
    }
    assert.equal(disk.prepare("SELECT count(*) AS n FROM scores WHERE who = 'her'").get()?.n, board.games.length);
  } finally { disk.close(); arcade.close(); tmp.cleanup(); }
});

test('leek-loop eats the first leek, rejects reversal and can turn at the next cell', () => {
  const snake = games[0]!.create(seeded());
  snake.update(0, press('Enter'));
  for (let i = 0; i < 137; i++) snake.update(1 / 60, none());
  assert.equal(snake.score, 10);
  assert.equal(snake.snapshot().body.length, 4);
  snake.update(1 / 60, press('ArrowLeft'));
  snake.update(1 / 60, press('KeyW'));
  for (let i = 0; i < 14; i++) snake.update(1 / 60, none());
  assert.deepEqual(snake.snapshot().player, {x: 11, y: 4});
});

test('beat-wing waits for the first flap, then thrust counters gravity', () => {
  const wing = games[1]!.create(seeded());
  wing.update(0, press('Space'));
  for (let i = 0; i < 120; i++) wing.update(1 / 60, none());
  const y = wing.snapshot().player.y;
  assert.equal(wing.snapshot().mode, 'ready');
  assert.equal(wing.click(150, 80), 'Space');
  wing.update(1 / 60, press('KeyW'));
  assert.ok(wing.snapshot().player.y < y);
  for (let i = 0; i < 28; i++) wing.update(1 / 60, none());
  assert.ok(wing.snapshot().player.vy > 0);
  wing.update(1 / 60, press('ArrowUp'));
  assert.ok(wing.snapshot().player.vy < 0);
});

test('echo-rush offers upgrades and maps each card to a number key', () => {
  const echo = games[2]!.create(seeded());
  echo.update(0, press('Enter'));
  for (let i = 0; i < 60 * 45 && echo.snapshot().mode !== 'pick'; i++) echo.update(1 / 60, none());
  assert.equal(echo.snapshot().choices.length, 3);
  for (let i = 0; i < 16; i++) echo.update(1 / 60, none());
  for (let i = 0; i < 3; i++) assert.equal(echo.click(60 + 100*i, 110), 'Digit' + (i+1));
  echo.update(1 / 60, press('Digit2'));
  assert.equal(echo.snapshot().mode, 'run');
  assert.ok(Object.values(echo.snapshot().perks).includes(1));
});

test('replacing games preserves retired scores without exposing them on the new boards', () => {
  const tmp = temporary();
  const arcade = new Arcade(tmp.root, () => {});
  const disk = new DatabaseSync(join(tmp.root, 'arcade.sqlite'));
  try {
    for (const id of ['beat', 'solder', 'tape-run']) {
      disk.prepare("INSERT INTO scores(game, who, score, at) VALUES(?, 'user', 1234, ?)").run(id, new Date(0).toISOString());
      assert.throws(() => arcade.play({ game: id, score: 10 }), /小游戏/);
    }
    assert.deepEqual(arcade.board().games.map(g => g.you), games.map(() => []));
    assert.equal(disk.prepare('SELECT count(*) AS n FROM scores').get()?.n, 3);
  } finally { disk.close(); arcade.close(); tmp.cleanup(); }
});

test('beat-wing accelerates with actual flight time, excluding the title, ready and pause', () => {
  const wing = games[1]!.create(seeded(1));
  wing.update(0, press('Enter'));
  for (let i = 0; i < 600; i++) wing.update(1 / 60, none());
  assert.equal(wing.snapshot().flightTime, 0);
  assert.equal(wing.snapshot().speed, 56);
  for (let i = 0; i < 720; i++) {
    const s = wing.snapshot();
    const next = s.gates.find((gate: {x: number}) => gate.x > 62);
    const flap = !i || (s.player.y > next.center + 6 && s.player.vy > 0);
    wing.update(1 / 60, flap ? press('Space') : none());
  }
  const flying = wing.snapshot();
  assert.equal(flying.mode, 'running');
  assert.equal(flying.level, 3);
  assert.ok(Math.abs(flying.speed - 82.5) < .01);
  wing.update(0, press('KeyP'));
  for (let i = 0; i < 120; i++) wing.update(1 / 60, none());
  assert.equal(wing.snapshot().flightTime, flying.flightTime);
  wing.dispose();
});

test('echo-rush carries its score across the boss and settles once into the persistent arcade', () => {
  const tmp = temporary();
  const events: PendingItem[] = [];
  const backend = () => new Arcade(tmp.root, event => events.push(event));
  let arcade = backend();
  const def = games[2]!;
  const onScore = (score: number, floor: number) => arcade.play({ game: def.id, score, floor });
  const random = seeded(3);
  const create = () => def.create(random, {onScore, bestScore: 30, herScore: 390});
  let echo = create();
  const prefer = ['多重和声','高音爆发','加快节拍','穿透音阶','电音连锁','护盾','活力应援','环绕唱片','低音震荡'];
  try {
    assert.equal(echo.snapshot().best, 30);
    assert.equal(echo.snapshot().rival, 390);
    echo.update(0, press('Enter'));
    const goals = new Map<number,number|null>();
    let bossScore = 0, boosted = false;
    for (let frame = 0; frame < 60 * 140 && !echo.done; frame++) {
      const s = echo.snapshot(false);
      if (s.floor === 2 && s.mode === 'run') break;
      if (s.floor === 1) goals.set(s.wave, s.goal);
      if (s.wave === 4 && !bossScore) {
        bossScore = s.score;
        const checkpoint = JSON.parse(JSON.stringify(echo.checkpoint()));
        echo.dispose();
        echo = create();
        assert.ok(echo.restoreCheckpoint(checkpoint));
        assert.equal(echo.mode(), 'paused');
        echo.update(0, press('KeyP'));
        assert.equal(echo.mode(), 'run');
      }
      if (s.encoreLeft > 0) boosted = true;
      let input = none();
      if (s.mode === 'pick' && frame % 16 === 0) {
        const names: string[] = s.choices.map((choice: {name: string}) => choice.name);
        const pick = prefer.find(name => names.includes(name)) ?? names[0]!;
        input = press('Digit' + (names.indexOf(pick) + 1));
      }
      echo.update(1 / 60, input);
    }
    assert.deepEqual([...goals.values()], [45,105,220,null]);
    assert.equal(boosted, true);
    assert.equal(echo.snapshot().floor, 2);
    assert.ok(echo.score >= bossScore + 1500);
    assert.equal(arcade.board().games[2]!.you.length, 0, 'no intermediate high scores');
    echo.update(0, press('KeyP'));
    const score = echo.score;
    assert.equal(echo.click(227,125), 'Enter');
    assert.equal(echo.click(101,125), 'KeyP');
    echo.update(0, press('Enter'));
    assert.equal(echo.mode(), 'ending');
    assert.equal(arcade.board().games[2]!.you[0]!.score, score, 'record before the animation ends');
    echo.update(0, press('Enter'));
    for (let i = 0; i < 60; i++) echo.update(1 / 60, none());
    assert.equal(echo.done, true);
    assert.equal(events.length, 1);
    assert.ok(events[0]?.kind === 'arcade' && events[0].game === def.id && events[0].who === 'user');
    const abandoned = def.create(seeded(), {onScore});
    abandoned.update(0, press('Enter'));
    abandoned.update(0, press('KeyP'));
    abandoned.dispose();
    arcade.close();
    arcade = backend();
    assert.deepEqual(arcade.board().games[2]!.you.map(entry => [entry.score, entry.floor]), [[score, 2]]);
  } finally {
    echo.dispose(); arcade.close(); tmp.cleanup();
  }
});

test('old score rows migrate in place; duplicate round IDs cannot alter the recorded result', async () => {
  const tmp = temporary();
  const db = new DatabaseSync(join(tmp.root, 'arcade.sqlite'));
  db.exec(`CREATE TABLE scores(id INTEGER PRIMARY KEY,game TEXT NOT NULL,who TEXT NOT NULL,score INTEGER NOT NULL,at TEXT NOT NULL);
    INSERT INTO scores VALUES(1,'echo-rush','user',610,'2026-12-01T01:00:00.000Z')`);
  db.close();
  const arcade = new Arcade(tmp.root, () => {}, () => 1000, seeded());
  try {
    const round = {game:'echo-rush', roundId:'echo-1', score:620, floor:1};
    const first = arcade.play(round);
    assert.deepEqual(arcade.play(round),first);
    assert.deepEqual(first.board.games[2]!.you.map(row=>[row.score,row.floor]), [[620,1],[610,undefined]]);
    assert.throws(()=>arcade.play({game:'note-runner',score:120,floor:1}), /层数/);
    for (const override of [{score:300},{game:'beat-wing',floor:undefined},{floor:2},{herPlay:true}]) {
      assert.throws(()=>arcade.play({...round,...override}), /同一对局/);
    }
    for (const floor of [0,1.5,'1']) assert.throws(()=>arcade.play({...round,floor}), /层数/);
    assert.throws(()=>arcade.play({game:'leek-loop',score:10,roundId:''}), /对局编号/);
    const id = {herPlay:true,roundId:'handheld-1'};
    assert.deepEqual(await arcade.play(id),await arcade.play(id));
  } finally {arcade.close();tmp.cleanup();}
});

function memoryStorage(): Storage {
  const local = new Map<string,string>();
  return {
    get length() { return local.size; },
    clear: () => local.clear(),
    key: index => [...local.keys()][index] ?? null,
    setItem: (key: string, value: string) => local.set(key, value),
    removeItem: (key: string) => local.delete(key),
    getItem: (key: string) => local.get(key) ?? null,
  };
}

test('a failed slot read cannot start a replacement game or overwrite a saved round', async () => {
  const storage=memoryStorage(), key='arcade-save:v1:one:leek-loop';
  const game=classic[0]!.create(seeded());
  game.update(0,press('Enter'));
  const checkpoint=game.checkpoint(), previous=JSON.stringify({...checkpoint,roundId:'previous'});
  game.dispose();
  storage.setItem(key,previous);
  const get=storage.getItem;
  let locked=true;
  storage.getItem=name=>{
    if (locked && name===key) throw Error('busy');
    return get(name);
  };
  const client=arcadeSync({storage,companionId:'one',warn:()=>{},receive:()=>{},api:async()=>({games:[]})});
  assert.equal(client.saves.has('leek-loop'),false);
  assert.equal(await client.prepareSave('leek-loop'),false);
  assert.equal(client.saves.write('leek-loop',checkpoint,'new'),false);
  assert.equal(client.saves.discard('leek-loop',false),false);
  assert.equal(get(key),previous);
  locked=false;
  assert.ok(await client.prepareSave('leek-loop'));
  assert.equal(client.saves.read('leek-loop').roundId,'previous');
});

test('an initially unread checkpoint cannot resume a round already queued offline',async()=>{
  const storage=memoryStorage(), get=storage.getItem;
  const game='leek-loop', key='arcade-save:v1:one:'+game, roundId='queued';
  storage.setItem(key, JSON.stringify({id:game,roundId,game:{score:10}}));
  storage.setItem('arcade-pending:one', JSON.stringify([{game,roundId,score:25}]));
  storage.getItem=k=>{
    if (k===key) throw Error('busy');
    return get(k);
  };
  const client=arcadeSync({storage,companionId:'one',warn:()=>{},receive:()=>{},api:async()=>{throw Error('offline');}});
  storage.getItem=get;
  assert.ok(await client.prepareSave(game));
  assert.equal(client.saves.has(game),false);
  assert.equal(client.pendingBest(game),25);
});

test('an unread queue survives other games, then merges with new offline scores exactly once',async()=>{
  for(const game of ['leek-loop','note-runner','note-fighter']) {
    const storage=memoryStorage(), get=storage.getItem;
    const key=game==='leek-loop'?'arcade-pending:one':'arcade-pending-'+game+':one';
    const meta=game==='note-fighter'?{difficulty:1,room:1,outcome:'settle'}:{};
    const row={game,score:90,roundId:'old',...meta};
    const previous=JSON.stringify([game==='leek-loop'?row:{...row,index:0}]);
    storage.setItem(key,previous);
    let locked=true;
    storage.getItem=k=>{
      if(locked && k===key) throw Error('busy');
      return get(k);
    };
    const posted:string[]=[];
    const client=arcadeSync({storage,companionId:'one',warn:()=>{},receive:()=>{},
      api:async (_path:string,round?:{roundId:string})=>{
        if(locked) throw Error('offline');
        if(round) posted.push(round.roundId);
        return {board:{games:[]}};
      }});
    await client.submit({game:game==='leek-loop'?'note-runner':'beat-wing',score:20,roundId:'other'});
    await client.submit({...row,score:100,roundId:'new'});
    assert.equal(get(key),previous);
    locked=false;
    await client.refresh();
    assert.deepEqual(posted,['old','other','new']);
    assert.equal(storage.length,0);
  }
});

test('a recovered queue keeps interleaved rounds in order even after another offline save',async()=>{
  for (const missing of ['arcade-pending:one','arcade-pending-note-runner:one','arcade-pending-note-fighter:one']) {
    const storage=memoryStorage(), get=storage.getItem;
    storage.setItem('arcade-pending:one',JSON.stringify([{game:'beat-wing',roundId:'last',score:10}]));
    storage.setItem('arcade-pending-note-runner:one',JSON.stringify([{game:'note-runner',roundId:'first',score:40,index:0}]));
    storage.setItem('arcade-pending-note-fighter:one',JSON.stringify([
      {game:'note-fighter',roundId:'second',score:50,index:1,difficulty:1,room:2,outcome:'settle'},
    ]));
    let locked=true;
    storage.getItem=k=>{
      if (locked && k===missing) throw Error('busy');
      return get(k);
    };
    const sent:string[]=[];
    const client=arcadeSync({storage,companionId:'one',warn:()=>{},receive:()=>{},
      api:async (_path:string,round?:{roundId:string})=>{
        if(locked) throw Error('offline');
        if(round) {
          assert.ok(!Object.hasOwn(round,'index'));
          sent.push(round.roundId);
        }
        return {board:{games:[]}};
      }});
    await client.submit({game:'leek-loop',roundId:'new',score:70});
    locked=false;
    await client.refresh();
    assert.deepEqual(sent,['first','second','last','new'],missing);
  }
});

test('a new game saved before the legacy queue is readable still follows it after restart',async()=>{
  const storage=memoryStorage(), get=storage.getItem, sent:string[]=[];
  storage.setItem('arcade-pending:one',JSON.stringify([{game:'beat-wing',roundId:'old',score:10}]));
  let locked=true;
  storage.getItem=k=>{
    if (locked && k==='arcade-pending:one') throw Error('busy');
    return get(k);
  };
  const start=()=>arcadeSync({storage,companionId:'one',warn:()=>{},receive:()=>{},
    async api(_path:string,round:{roundId:string}) {
      if (locked) throw Error('offline');
      sent.push(round.roundId);
      return {board:{games:[]}};
    }});
  const client=start();
  await client.submit({game:'note-fighter',difficulty:1,room:1,outcome:'settle',score:90,roundId:'new1'});
  await client.submit({game:'note-runner',score:100,roundId:'new2'});
  locked=false;
  await start().refresh();
  assert.deepEqual(sent,['old','new1','new2']);
});

test('a malformed outbox is backed up without locking out a healthy checkpoint and future scores',async()=>{
  const storage=memoryStorage(), key='arcade-pending:one', game='leek-loop';
  storage.setItem(key,'[broken');
  storage.setItem('arcade-save:v1:one:'+game,JSON.stringify({id:game,roundId:'good',game:{score:10}}));
  const client=arcadeSync({storage,companionId:'one',warn:()=>{},receive:()=>{},api:async()=>{throw Error('offline');}});
  assert.ok(await client.prepareSave(game));
  assert.equal(client.saves.read(game).roundId,'good');
  await client.submit({game:'beat-wing',score:20,roundId:'new'});
  assert.equal(storage.getItem(key+':damaged'),'[broken');
  assert.equal(JSON.parse(storage.getItem(key)!)[0].roundId,'new');
});

test('lost desktop acknowledgements retry in order after reconnect without rerolling Miku', async () => {
  const tmp = temporary();
  const arcade = new Arcade(tmp.root, () => {}, () => 1000, seeded());
  const storage = memoryStorage();
  const ids: string[] = [];
  const retried: string[] = [];
  const warnings: string[] = [];
  let online = false;
  function desktop() {
    return arcadeSync({
      storage, companionId:'test', receive:()=>{}, warn:(warning: string)=>warnings.push(warning),
      async api(path: string, body?: {roundId:string; game?:string}) {
        assert.equal(path,'/arcade');
        if (!body) return arcade.board();
        ids.push(body.roundId);
        if (online) retried.push(body.game ?? 'her');
        const result = await arcade.play(body);
        if (!online) throw Error('response dropped after commit');
        return result;
      },
    });
  }
  try {
    const client = desktop();
    await client.submit({herPlay:true});
    await client.submit({game:'note-runner',score:1190});
    await client.submit({game:'leek-loop',score:130});
    await client.submit({game:'note-runner',score:1720});
    assert.equal(storage.length,2);
    assert.equal(warnings.length,1);
    const before=arcade.board().games[0]!.her;
    const failedRequests=ids.length;
    online=true;
    await desktop().refresh();
    assert.deepEqual(retried,['her','note-runner','leek-loop','note-runner']);
    assert.equal(storage.length,0);
    assert.deepEqual(arcade.board().games[0]!.her,before);
    assert.equal(before.length,1);
    assert.deepEqual(arcade.board().games[0]!.you.map(item=>item.score),[130]);
    assert.deepEqual(arcade.board().games[3]!.you.map(item=>item.score),[1720,1190]);
    assert.equal(new Set(ids).size,4);
    assert.equal(ids[0],ids[failedRequests]);
  } finally {arcade.close();tmp.cleanup();}
});

test('a runner retry only yields to older games after the server confirms a three-game board', async () => {
  const storage = memoryStorage();
  const key = 'arcade-pending:test';
  const rounds = [
    {game:'note-runner', score:420, roundId:'run1'},
    {game:'leek-loop', score:90, roundId:'snake'},
    {game:'note-runner', score:810, roundId:'run2'},
    {herPlay:true, roundId:'her'},
    {game:'echo-rush', score:610, floor:2, roundId:'echo'},
  ];
  storage.setItem(key, JSON.stringify(rounds));
  const calls: string[] = [];
  let server = 'offline';
  const desktop = () => arcadeSync({
    storage, companionId:'test', receive:()=>{}, warn:()=>{},
    async api(_path: string, round?: {roundId:string}) {
      const board = {games:games.slice(0, server==='legacy' ? 3 : 4)};
      if (!round) {
        calls.push('GET');
        if (server==='offline') throw Error('offline');
        return board;
      }
      calls.push(round.roundId);
      assert.ok(!('index' in round));
      if (server!=='online' && round.roundId.startsWith('run')) throw Error('no acknowledgement');
      return {board};
    },
  });
  await desktop().refresh();
  assert.deepEqual(calls.splice(0), ['run1','GET']);
  assert.deepEqual(JSON.parse(storage.getItem(key)!), [rounds[1],rounds[3],rounds[4]], 'a downgrade can retry its own rounds');
  server = 'lost-ack';
  await desktop().refresh();
  assert.deepEqual(calls.splice(0), ['run1','GET']);
  server = 'legacy';
  const client = desktop();
  await client.refresh();
  assert.deepEqual(calls.splice(0), ['run1','GET','snake','her','echo']);
  assert.equal(storage.getItem(key), null);
  server = 'online';
  await client.refresh();
  assert.deepEqual(calls, ['run1','run2']);
  assert.equal(storage.length,0);
});

test('runner and legacy slots only retire after their own results are durable', async () => {
  for (const blocked of ['arcade-pending:', 'arcade-pending-note-runner:']) {
    const storage = memoryStorage(), write = storage.setItem;
    const rounds = [
      {game:'note-runner',score:430,roundId:'runner-save'},
      {game:'leek-loop',score:20,roundId:'snake-save'},
    ];
    const client = () => arcadeSync({
      companionId:'one',storage,receive:()=>{},warn:()=>{},api:async()=>{throw Error('offline')},
    });
    const first = client();
    for (const {game,score,roundId} of rounds) {
      assert.ok(first.saves.write(game,{id:game,game:{score}},roundId));
    }
    storage.setItem = (k,v) => {
      if (k===blocked+'one') throw Error('quota');
      write(k,v);
    };
    for (const round of rounds) await first.submit(round);
    const restarted = client();
    const unsynced = blocked==='arcade-pending:' ? rounds[1]! : rounds[0]!;
    for (const round of rounds) {
      const expected = round === unsynced;
      assert.equal(restarted.saves.has(round.game),expected);
      assert.equal(restarted.pendingBest(round.game),expected ? 0 : round.score);
    }
  }
});

// A fresh game factory stands in for closing the whole desktop application.
test('saved CRT rounds restore independently, remain frozen and settle only once', async () => {
  const storage = memoryStorage();
  const scores: {game:string; score:number; floor?:number}[] = [];
  const client = (companionId='one') => arcadeSync({
    companionId,storage,receive:()=>{},warn:assert.fail,
    api: async (_:string, value:typeof scores[number]) => { scores.push(value); return {board:{}}; },
  });
  let desktop = client();
  const saved = classic.map(def => {
    const round = def.create(seeded());
    assert.equal(round.canExit(),false);
    round.update(0,press('Enter'));
    if (def.id === 'beat-wing') round.update(0,press('Space'));
    for (let i=0;i<(def.id === 'beat-wing' ? 15 : def.id === 'note-runner' ? 45 : 150);i++) round.update(1/60,none());
    const state = round.snapshot();
    assert.equal(desktop.saves.write(def.id,round.checkpoint()),true);
    assert.equal(client('two').saves.has(def.id),false);
    round.dispose();
    return state;
  });
  assert.equal(scores.length,0);
  desktop = client();
  for (const [i,def] of classic.entries()) {
    const game = def.create(seeded(2), {onScore:(score:number,floor?:number)=>desktop.submit({game:def.id,score,floor})});
    assert.equal(game.restoreCheckpoint(desktop.saves.read(def.id)),true);
    assert.equal(game.mode(),'paused');
    game.update(10,none());
    assert.deepEqual(game.snapshot(),{...saved[i],mode:'paused'});
    assert.equal(game.settleNow(),true);
    assert.equal(game.settleNow(),false);
    assert.equal(game.done,true);
    assert.equal(game.canExit(),false);
    assert.equal(game.checkpoint(),null);
    assert.equal(client().saves.has(def.id),false);
    assert.equal(scores[i]?.score,saved[i].score);
    assert.equal(scores[i]?.floor,def.id==='echo-rush'?saved[i].floor:undefined);
    await new Promise(resolve=>setImmediate(resolve));
    game.dispose();
  }
  assert.equal(scores.length,classic.length);
  assert.equal(storage.length,0);
});

test('an Echo Rush upgrade is not rerolled by saving and restoring', () => {
  const def=games[2]!, first=def.create(seeded());
  first.update(0,press('Enter'));
  for(let i=0; i<60*55 && first.mode()!=='pick'; i++) first.update(1/60,none());
  assert.equal(first.mode(),'pick');
  const data=JSON.stringify(first.checkpoint()),second=def.create(seeded(999));
  assert.equal(second.restoreCheckpoint(JSON.parse(data)),true);
  assert.deepEqual(second.snapshot(),first.snapshot());
  second.update(0,press('Digit2'));
  assert.equal(second.mode(),'run');
  assert.equal(Object.values(second.snapshot().perks).filter(Boolean).length,1);
  assert.equal(games[0]!.create().restoreCheckpoint(JSON.parse(data)),false);
  assert.equal(def.create().restoreCheckpoint({id:def.id,mode:'pick',game:{score:50}}),false);
  first.dispose();second.dispose();
});

test('a failed save leaves the last good round intact and committed crashes cannot be saved', () => {
  const storage = memoryStorage();
  const {saves} = arcadeSync({storage, companionId:'one', warn:assert.fail, receive:()=>{}, api:assert.fail});
  const {id,create} = games[0]!;
  const scores: number[] = [];
  const snake = create(seeded(),{onScore:(score:number)=>scores.push(score)});
  snake.update(0,press('Enter'));
  assert.ok(saves.write(id,snake.checkpoint()));
  const original = saves.read(id);
  assert.equal(original.mode,'ready');
  storage.setItem=()=>{throw Error('quota');};
  for(let i=0;i<150;i++) snake.update(1/60,none());
  assert.equal(snake.score,10);
  assert.equal(saves.write(id,snake.checkpoint()),false);
  assert.deepEqual(saves.read(id),original);
  for(let i=0;i<300&&snake.mode()==='running';i++) snake.update(1/60,none());
  assert.equal(snake.mode(),'crash');
  assert.equal(snake.checkpoint(),null);
  assert.equal(snake.settleNow(),false);
  assert.equal(scores.length,1);
  snake.dispose();
});

test('offline settlement preserves the last durable save and never clears a newer round', async () => {
  for (const overwrite of [false,true]) {
    const storage = memoryStorage();
    const write = storage.setItem;
    let online = false;
    storage.setItem = (key,value) => {
      if (key.startsWith('arcade-pending:')) throw Error('quota');
      write(key,value);
    };
    const client = () => arcadeSync({storage, companionId:'test', warn:()=>{}, receive:()=>{},
      async api() {
        if (!online) throw Error('offline');
        return {board:{}};
      },
    });
    const desktop = client(), {id,create} = games[0]!, game = create(seeded());
    game.update(0,press('Enter'));
    assert.ok(desktop.saves.write(id,game.checkpoint()));
    await desktop.submit({game:id, score:10});
    assert.equal(desktop.saves.has(id),false);
    assert.equal(client().saves.read(id).mode,'ready', 'old save remains on disk if both writes fail');
    if (overwrite) {
      for (let i=0;i<150;i++) game.update(1/60,none());
      assert.ok(desktop.saves.write(id,game.checkpoint()));
    }
    online = true;
    await desktop.refresh();
    assert.equal(client().saves.has(id),overwrite);
    if (overwrite) assert.equal(client().saves.read(id).game.score,10);
    game.dispose();
  }
});

test('a saved round keeps its ID across a quota failure, lost reply and reboot, even below the top five', async () => {
  const tmp = temporary();
  const arcade = new Arcade(tmp.root, () => {}, () => 1000, seeded());
  const storage = memoryStorage(), set = storage.setItem;
  const id = 'leek-loop';
  let offline = false, quota = true;
  storage.setItem = (key, value) => {
    if (quota && key.startsWith('arcade-pending:')) throw Error('quota');
    set(key, value);
  };
  const client = () => arcadeSync({
    storage, companionId:'one', warn:()=>{}, receive:()=>{},
    async api(path:string, input?:Record<string,unknown>) {
      if (offline) throw Error('offline');
      if (!input) return arcade.board(new URL(path,'http://localhost').searchParams.get('roundId') ?? undefined);
      const result = arcade.play(input);
      if (quota) { offline = true; throw Error('reply lost'); }
      return result;
    },
  });
  const disk = new DatabaseSync(join(tmp.root, 'arcade.sqlite'), {readOnly:true});
  try {
    for (let i=0; i<5; i++) arcade.play({game:id,score:100+i});
    const round = games[0]!.create(seeded());
    round.update(0,press('Enter'));
    for (let i=0;i<150;i++) round.update(1/60,none());
    assert.equal(round.score,10);
    const first = client();
    assert.ok(first.saves.write(id,round.checkpoint(),'persisted'));
    await first.submit({game:id,score:10,roundId:'persisted'});
    assert.equal(storage.getItem('arcade-pending:one'), null);
    assert.equal(arcade.board().games[0]!.you.length,5);
    assert.equal(arcade.board().games[0]!.you.some(s=>s.score===10),false);
    const restarted = client();
    assert.equal(restarted.saves.read(id).roundId,'persisted');
    offline = false; quota = false;
    assert.ok(await restarted.prepareSave(id));
    assert.equal(restarted.saves.has(id), false);
    assert.equal(client().saves.has(id), false);
    assert.equal(disk.prepare('SELECT COUNT(*) AS n FROM scores').get()!.n,6);
    round.dispose();
  } finally { disk.close(); arcade.close(); tmp.cleanup(); }
});

test('an offline replay with a changed result cannot replace an accepted score or block the next game', async () => {
  const tmp = temporary(), storage = memoryStorage();
  const arcade = new Arcade(tmp.root, () => {}, () => 1000, seeded());
  let offline = true;
  const client = () => arcadeSync({
    storage, companionId:'one', warn:()=>{}, receive:()=>{},
    async api(path:string, input?:Record<string,unknown>) {
      if (offline) throw Error('offline');
      return input ? arcade.play(input) : arcade.board(new URL(path,'http://localhost').searchParams.get('roundId') ?? undefined);
    },
  });
  try {
    const game = 'leek-loop';
    const first = client();
    assert.ok(first.saves.write(game,{id:game,game:{score:10}},'old'));
    arcade.play({game,roundId:'old',score:10});
    const retry = client();
    assert.ok(await retry.prepareSave(game));
    const {roundId} = retry.saves.read(game);
    await retry.submit({game,roundId,score:30});
    await retry.submit({game:'beat-wing',score:20});
    assert.ok(retry.saves.write(game,{id:game,game:{score:40}},'new'));
    offline = false;
    await client().refresh();
    assert.deepEqual(arcade.board().games.map(g=>g.you.map(r=>r.score)),[[10],[20],[],[],[]]);
    assert.equal(client().saves.read(game).roundId,'new');
    assert.equal(storage.getItem('arcade-pending:one'),null);
  } finally { arcade.close(); tmp.cleanup(); }
});

test('old v1 saves receive a durable round ID, and only a matching queued result hides the slot', async () => {
  const storage = memoryStorage(), id = 'leek-loop';
  const client = () => arcadeSync({storage,companionId:'one',warn:()=>{},receive:()=>{},api:async()=>{throw Error('offline')}});
  const original = JSON.stringify({id,mode:'ready',game:{score:0}});
  const saveKey = 'arcade-save:v1:one:' + id;
  storage.setItem(saveKey, original);
  const set = storage.setItem;
  storage.setItem = () => { throw Error('quota'); };
  assert.equal(await client().prepareSave(id), false);
  assert.equal(storage.getItem(saveKey), original);
  storage.setItem = set;
  assert.ok(await client().prepareSave(id));
  const restored = client().saves.read(id);
  assert.ok(restored.roundId);
  assert.deepEqual(restored.game, {score:0});
  assert.ok(await client().prepareSave(id));
  assert.equal(client().saves.read(id).roundId,restored.roundId);
  storage.setItem('arcade-pending:one',JSON.stringify([{roundId:'prior',game:id,score:0}]));
  assert.equal(client().saves.read(id).roundId,restored.roundId);
  storage.setItem('arcade-pending:one',JSON.stringify([{roundId:restored.roundId,game:id,score:0}]));
  assert.equal(client().saves.has(id),false);
  assert.equal(storage.getItem(saveKey),null);
});

test('pending local records survive restart and ties without changing the confirmed board or her results', async () => {
  const storage = memoryStorage(), id = 'leek-loop';
  const client = (companionId='one') => arcadeSync({storage,companionId,warn:()=>{},receive:assert.fail,api:async()=>{throw Error('offline')}});
  let desktop = client();
  for (const best of [0,10]) {
    let delivered:Promise<void> | undefined;
    const game = games[0]!.create(seeded(),{bestScore:desktop.pendingBest(id),onScore:(score:number)=>{
      delivered=desktop.submit({game:id,score});
    }});
    game.update(0,press('Enter'));
    for(let i=0;i<360&&!game.done;i++) game.update(1/60,none());
    await delivered;
    assert.ok(game.done);
    assert.equal(game.snapshot().best,best);
    assert.equal(game.score,10);
    assert.equal(game.score>game.snapshot().best,best===0);
    game.dispose();
    desktop=client();
  }
  await desktop.submit({game:id,score:0});
  await desktop.submit({game:'beat-wing',score:90});
  await desktop.submit({herPlay:true});
  assert.equal(desktop.pendingBest(id),10);
  assert.equal(desktop.pendingBest('beat-wing'),90);
  assert.equal(client('two').pendingBest(id),0);
});

function deferred<T>() {
  let resolve!: (value:T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return {promise,resolve};
}

test('a refresh during the last acknowledgement recovers a previously unread queue',async()=>{
  const storage=memoryStorage(), get=storage.getItem, sent:string[]=[];
  const key='arcade-pending-note-runner:one', release=deferred<void>();
  storage.setItem(key,JSON.stringify([{game:'note-runner',roundId:'runner',score:150,index:0}]));
  storage.getItem=k=>{
    if(k===key) throw Error('busy');
    return get(k);
  };
  const client=arcadeSync({storage,companionId:'one',warn:()=>{},receive:()=>{},
    async api(_path:string,round:{roundId:string}) {
      sent.push(round.roundId);
      if (round.roundId==='active') await release.promise;
      return {board:{games:[]}};
    }});
  const first=client.submit({game:'beat-wing',roundId:'active',score:20});
  storage.getItem=get;
  await client.refresh();
  release.resolve();
  await first;
  assert.deepEqual(sent,['active','runner']);
  assert.equal(storage.length,0);
});

test('a reconnect during a classic score revisits earlier unsupported games in the same flush', async () => {
  for (const signal of ['refresh','new board','still legacy']) {
    const storage = memoryStorage(), posted:string[] = [];
    const sending = deferred<void>(), release = deferred<void>();
    const legacy = { games:games.slice(0,3) };
    const pending = [
      {roundId:'runner',game:'note-runner',score:420},
      {roundId:'fighter',game:'note-fighter',score:500,difficulty:1,room:1,outcome:'settle'},
      {roundId:'classic',game:'leek-loop',score:130},
    ];
    storage.setItem('arcade-pending:one',JSON.stringify(pending));
    let upgraded = false;
    const desktop = arcadeSync({
      storage,companionId:'one',warn:()=>{},receive:()=>{},
      async api(_:string, round?:{roundId:string}) {
        if (!round) return legacy;
        posted.push(round.roundId);
        if (round.roundId === 'classic') {
          sending.resolve();
          await release.promise;
          return {board:signal==='new board' ? {games} : legacy};
        }
        if (!upgraded) throw Error('old backend');
        return {board:{games}};
      },
    });
    const first = desktop.refresh();
    await sending.promise;
    upgraded = signal !== 'still legacy';
    if (signal === 'refresh') await desktop.refresh();
    release.resolve();
    await first;
    assert.deepEqual(posted, ['runner','fighter','classic',...(upgraded?['runner','fighter']:[])]);
    assert.equal(desktop.isPending('note-runner'), !upgraded);
    assert.equal(desktop.isPending('note-fighter'), !upgraded);
    assert.equal(desktop.isPending('leek-loop'), false);
    if (upgraded) assert.equal(storage.length,0);
  }
});

test('a reconnect during a lost acknowledgement lookup retries once, without changing the round ID', async () => {
  const storage = memoryStorage(), posted:string[] = [], boards:number[] = [];
  const checking = deferred<void>(), release = deferred<void>();
  const desktop = arcadeSync({
    companionId:'one',storage,warn:assert.fail,
    receive:(board:{games:{you:number[]}[]})=>boards.push(board.games[0]!.you[0] ?? 0),
    async api(path:string, input?:{roundId:string}) {
      if (input) {
        posted.push(input.roundId);
        if (posted.length===1) throw Error('disconnected');
        return {board:{games:[{you:[80]}]}};
      }
      assert.equal(path,'/arcade?roundId='+posted[0]);
      checking.resolve();
      await release.promise;
      return {games:[{you:[]}]};
    },
  });
  const flush = desktop.submit({game:'beat-wing',score:80});
  await checking.promise;
  const refreshes = [desktop.refresh(), desktop.refresh()];
  release.resolve();
  await Promise.all([flush,...refreshes]);
  assert.deepEqual(posted,[posted[0],posted[0]]);
  assert.deepEqual(boards,[0,80]);
  assert.equal(desktop.pendingBest('beat-wing'),0);
  assert.equal(storage.length,0);
});

test('a failed resume lookup does not cancel a good board; older responses cannot roll back a new board', async () => {
  for (const newer of ['failed','received','settled']) {
    const storage = memoryStorage(), received:number[] = [], older = deferred<unknown>();
    const game = 'leek-loop';
    const board = (score:number) => ({games:[{id:game,you:[{score}]}]});
    const client = arcadeSync({
      storage,companionId:'one',warn:assert.fail,
      receive:(data:{games:{you:{score:number}[]}[]})=>received.push(data.games[0]!.you[0]!.score),
      async api(path:string, input?:unknown) {
        if (input) return {board:board(900)};
        if (path==='/arcade') return older.promise;
        if (newer==='failed') throw Error('unavailable');
        return board(800);
      },
    });
    const reading = client.refresh();
    if (newer==='settled') await client.submit({game,score:900});
    else {
      assert.ok(client.saves.write(game,{id:game,game:{score:10}},'saved'));
      assert.ok(await client.prepareSave(game));
    }
    older.resolve(board(500));
    await reading;
    assert.deepEqual(received,[newer==='failed'?500:newer==='received'?800:900]);
  }
});

test('bad queued rows neither delete the matching save nor block the next valid score', async () => {
  const storage = memoryStorage(), warnings:string[] = [], sent:string[] = [];
  const game = 'leek-loop', roundId = 'preserve';
  storage.setItem('arcade-save:v1:one:'+game,JSON.stringify({id:game,roundId,game:{score:10}}));
  storage.setItem('arcade-pending:one',JSON.stringify([
    {game,roundId},{game,roundId,score:-1},{game,roundId,score:10,floor:2},
    {game,roundId,herPlay:true},{game:'unknown',score:100,roundId:'bad'},
    {game,roundId,score:20,room:1},{herPlay:true,roundId:'bad-simulation',difficulty:1},
    {herPlay:true,roundId:'bad-handheld-score',score:125},
    {herPlay:true,roundId:'bad-handheld-floor',floor:1},
    {herPlay:true,roundId:'bad-handheld-practice',practice:false},
    {game:'note-fighter',roundId:'bad-practice',score:200,room:1,difficulty:1,outcome:'settle',practice:0},
    {game:'beat-wing',score:100,roundId:'valid'},
  ]));
  const client = arcadeSync({
    storage,companionId:'one',warn:(m:string)=>warnings.push(m),receive:()=>{},
    async api(_:string, row:{roundId:string}) { sent.push(row.roundId);return {board:{games:[]}}; },
  });
  await client.refresh();
  assert.deepEqual(sent,['valid']);
  assert.equal(warnings.length,1);
  assert.equal(client.saves.read(game).roundId,roundId);
  assert.equal(storage.getItem('arcade-pending:one'),null);
});

test('committed lead without a delivered notification is retried on reconnect, without a second score', async () => {
  const tmp = temporary(), storage = memoryStorage();
  let failing = true;
  const events:string[]=[];
  const arcade = new Arcade(tmp.root, (_,roundId) => {
    if (failing) throw Error('event delivery failed');
    events.push(roundId);
  });
  const connect = () => arcadeSync({
    storage,companionId:'one',warn:()=>{},receive:()=>{},
    async api(path:string, input?:Record<string,unknown>) {
      if (input) return arcade.play(input);
      return arcade.board(new URL(path,'http://localhost').searchParams.get('roundId') ?? undefined);
    },
  });
  try {
    await connect().submit({roundId:'lead',game:'leek-loop',score:120});
    assert.equal(arcade.board('lead').deliveryPending,true);
    assert.equal(arcade.board().games[0]!.you.length,1);
    assert.equal(storage.length,1);
    failing=false;
    await connect().refresh();
    assert.equal(storage.length,0);
    assert.equal(arcade.board('lead').deliveryPending,undefined);
    assert.equal(arcade.board().games[0]!.you.length,1);
    assert.deepEqual(events,['lead']);
  } finally {arcade.close();tmp.cleanup();}
});

test('damaged nested fields cannot break the next frame after loading a checkpoint', () => {
  for (const def of classic) {
    const original = def.create(seeded()), restored = def.create(seeded());
    original.update(0,press('Enter'));
    const saved = JSON.parse(JSON.stringify(original.checkpoint()));
    if (def.id === 'leek-loop') saved.game.dir = 'length';
    if (def.id === 'beat-wing') saved.game.trail = [null];
    if (def.id === 'echo-rush') saved.game.enemies = [null];
    if (def.id === 'note-runner') saved.game.blocks = [null];
    assert.equal(restored.restoreCheckpoint(saved),false);
    assert.equal(restored.mode(),'home');
    restored.update(0,press('Enter'));
    assert.ok(restored.canExit());
    original.dispose();
    restored.dispose();
  }
});
