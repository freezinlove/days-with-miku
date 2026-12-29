import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Arcade } from '../src/arcade.js';
import { request } from '../src/client.js';
import { loadConfig } from '../src/config.js';
import { Handheld, type HandheldRound } from '../src/handheld.js';
import type { ArcadeGame, ArcadeResult } from '../src/protocol.js';
import { startServer } from '../src/server.js';
import { ControlledFactory, temporary } from './helpers.js';
import { arcadeSync } from '../web/app/arcade.js';

const games: ArcadeGame[] = ['leek-loop','beat-wing','echo-rush','note-runner','note-fighter'];

test('each local score replays from its own inputs, independent of the user record', async () => {
  const tmp = temporary();
  let selected = 0;
  const arcade = new Arcade(tmp.root, () => {}, Date.now, () => (selected+.1)/games.length);
  const db = new DatabaseSync(join(tmp.root,'arcade.sqlite'),{readOnly:true});
  try {
    for (const [i,game] of games.entries()) {
      selected = i;
      arcade.play({game,score:999999,...(game==='note-fighter' && {difficulty:8,room:20,outcome:'win'})});
      const roundId = 'real-'+i;
      const {her,board} = await arcade.play({herPlay:true, roundId});
      assert.equal(her?.game, game);
      const {seed} = db.prepare('SELECT handheld_seed AS seed FROM scores WHERE round_id=?').get(roundId)!;
      assert.ok(Number(seed)>0);
      const replay = await new Handheld().run({game,seed:Number(seed),rounds:0,completed:0});
      const {at,...saved} = board.games[i]!.her[0]!;
      assert.ok(Date.parse(at)>0);
      assert.deepEqual(saved,replay);
      assert.equal(her?.score,replay.score);
      if (game==='echo-rush') assert.ok(replay.floor && replay.floor>=1);
      if (game==='note-fighter') assert.equal(replay.difficulty,1);
    }
  } finally { db.close(); arcade.close(); tmp.cleanup(); }
});

test('no model configured: simultaneous HTTP reports play once, persist and survive restart', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), factory = new ControlledFactory();
  let app = await startServer(config,factory);
  const session = {herPlay:true,roundId:'one-play'};
  const send = () => request<ArcadeResult>(config.dataDir,'/arcade',session);
  try {
    const [a,b] = await Promise.all([send(),send()]);
    assert.ok(a.her);
    assert.deepEqual(a,b);
    assert.deepEqual(a.board.games.flatMap(g=>g.you),[]);
    await app.close();
    app = await startServer(config,factory);
    assert.deepEqual(await send(),a);
    const db = new DatabaseSync(join(config.dataDir,'arcade.sqlite'),{readOnly:true});
    try {
      assert.equal(db.prepare('SELECT count(*) AS n FROM scores WHERE handheld_seed IS NOT NULL').get()?.n,1);
    } finally { db.close(); }
    assert.equal(factory.opened.length,0);
    assert.equal(factory.inputs.length,0);
  } finally { await app.close(); tmp.cleanup(); }
});

test('a failed handheld turn cannot hold user scores in the desktop outbox or award practice', async t => {
  const tmp = temporary();
  const arcade = new Arcade(tmp.root, () => {}, Date.now, () => 0);
  const calls: number[] = [];
  t.mock.method(Handheld.prototype, 'run', async ({rounds}:HandheldRound) => {
    calls.push(rounds);
    if (calls.length===1) throw Error('worker failed');
    return {score:calls.length === 2 ? NaN : 360};
  });
  try {
    const pending = new Map<string,string>();
    const storage = {
      get length() { return pending.size; },
      key: (i:number) => [...pending.keys()][i] ?? null,
      clear: () => pending.clear(),
      getItem: (k:string) => pending.get(k) ?? null,
      setItem: (k:string,v:string) => { pending.set(k,v); },
      removeItem: (k:string) => { pending.delete(k); },
    };
    const desktop = arcadeSync({storage,companionId:'local',receive:()=>{},
      warn:(text:string)=>assert.fail(text),
      api:async (_:string,input:Record<string,unknown>)=>arcade.play(input),
    });
    const before = arcade.board();
    await desktop.submit({herPlay:true});
    assert.deepEqual(arcade.board(),before);
    await Promise.all([desktop.submit({herPlay:true}),desktop.submit({game:'leek-loop',score:212})]);
    assert.equal(pending.size,0);
    assert.equal(arcade.board().games[0]!.you[0]!.score,212);
    const next = await arcade.play({herPlay:true});
    assert.equal(next.her?.score,360);
    assert.deepEqual(calls,[0,0,0]);
  } finally { arcade.close(); tmp.cleanup(); }
});

test('only local wins open the next fighter tier, with per-game experience and no extra runs on retry', async t => {
  const tmp = temporary();
  let index = 4;
  const create = () => new Arcade(tmp.root,()=>{},Date.now,()=> (index+.2)/games.length);
  let arcade = create();
  const history: [string,number,number][] = [];
  t.mock.method(Handheld.prototype,'run', async ({game,rounds,completed}:HandheldRound) => {
    history.push([game,rounds,completed]);
    if (game!=='note-fighter') return {score:700, floor:3};
    const outcome = rounds===0?'defeat':rounds===1?'settle':'win';
    return {score:32000,difficulty:Math.min(8,completed+1),room:20,outcome};
  });
  const db = new DatabaseSync(join(tmp.root,'arcade.sqlite'));
  const play = (roundId:string) => arcade.play({herPlay:true,roundId});
  try {
    db.prepare("INSERT INTO scores(game,who,score,at) VALUES('note-fighter','her',90000,'2025-01-01')").run();
    arcade.play({game:'note-fighter',score:180000,difficulty:8,room:20,outcome:'win'});
    assert.throws(()=>arcade.play({herPlay:true,score:58000}),/对局编号/);
    await Promise.all([play('a'),play('a'),play('b')]);
    await play('c');
    arcade.close(); arcade=create();
    await play('c');
    index=2;
    const echo = await play('d');
    assert.equal(echo.her?.floor,3);
    index=4;
    for (let i=0;i<9;i++) await play('tier-'+i);
    assert.deepEqual(history.filter(([game])=>game==='echo-rush'),[['echo-rush',0,0]]);
    assert.deepEqual(history.filter(([game])=>game==='note-fighter').map(([,n,d])=>[n,d]),
      Array.from({length:12},(_,i)=>[i,Math.min(8,Math.max(0,i-2))]));
    assert.equal(arcade.board().games[4]!.her[0]!.score,90000);
    assert.equal(arcade.board().games[4]!.you.length,1);
  } finally { db.close(); arcade.close(); tmp.cleanup(); }
});
