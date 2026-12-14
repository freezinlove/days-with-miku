import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { games } from '../web/games/index.js';
import { Arcade, type ArcadeChange } from '../src/arcade.js';
import { temporary } from './helpers.js';

const none = () => ({ down: new Set<string>(), pressed: new Set<string>() });
const press = (...codes: string[]) => ({ down: new Set(codes), pressed: new Set(codes) });
const seeded = (seed = 7) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

test('the CRT games match the arcade ids and each one ends', () => {
  assert.deepEqual(games.map(g => g.id), ['beat', 'solder', 'tape-run']);
  for (const def of games) {
    const game = def.create(seeded());
    for (let i = 0; i < 60 * 200 && !game.done; i++) game.update(1 / 60, i % 7 ? none() : press('Space'));
    assert.equal(game.done, true, def.id);
    assert(Number.isInteger(game.score) && game.score >= 0, def.id);
  }
});

test('every leaderboard starts with a beatable score and crossing it creates one pending item', () => {
  const tmp = temporary();
  const items: ArcadeChange[] = [];
  let draw = 0;
  const arcade = new Arcade(tmp.root, item => items.push(item), () => 1000, () => draw);
  const disk = new DatabaseSync(join(tmp.root, 'arcade.sqlite'), { readOnly: true });
  try {
    const board = arcade.board();
    assert.deepEqual(board.games.map(game => [game.id, game.her.map(score => score.score)]),
      [['beat', [40]], ['solder', [15]], ['tape-run', [15]]]);
    assert.equal(disk.prepare('SELECT count(*) AS n FROM scores').get()?.n, 0, 'board reads never persist starter scores');
    for (const game of board.games) {
      const score = game.her[0]!.score;
      arcade.play({ game: game.id, score: score - 1 });
      arcade.play({ game: game.id, score });
      assert.equal(items.filter(item => item.game === game.id).length, 0);
      arcade.play({ game: game.id, score: score + 1 });
      arcade.play({ game: game.id, score: score + 2 });
      assert.deepEqual(items.filter(item => item.game === game.id).map(item =>
        [item.kind, item.who, item.score, item.kind === 'arcade' ? item.beaten : undefined]),
        [['arcade', 'user', score + 1, { holder: 'her', score }], ['higher-score', 'user', score + 2, undefined]]);
    }
    for (const [i, game] of board.games.entries()) {
      draw = (i + 0.25) / board.games.length;
      const real = arcade.play({ herPlay: true });
      assert.equal(real.her?.game, game.id);
      assert.deepEqual(real.board.games[i]!.her.map(score => score.score), [real.her?.score]);
    }
    assert.equal(disk.prepare("SELECT count(*) AS n FROM scores WHERE who = 'her'").get()?.n, 3);
  } finally { disk.close(); arcade.close(); tmp.cleanup(); }
});

test('beat lasts one minute and pays for notes hit on the line', () => {
  const game = games[0]!.create(seeded());
  let t = 0;
  while (!game.done) { game.update(1 / 120, none()); t += 1 / 120; }
  assert(Math.abs(t - 60) < .05);
  assert.equal(game.score, 0, 'Nothing pressed, nothing scored');
  const played = games[0]!.create(seeded());
  const keys = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
  for (let i = 0; i < 120 * 60 && !played.done; i++) played.update(1 / 120, i % 30 === 0 ? press(...keys) : none());
  assert(played.score > 0);
});

test('solder waits for the player and ends after three cold joints; tape-run ends on a hit', () => {
  const solder = games[1]!.create(() => .99);
  for (let i = 0; i < 6000; i++) solder.update(1 / 60, none());
  assert.equal(solder.done, false, 'It waits for the player');
  const cold = games[1]!.create(() => .99);
  // The iron starts at the left edge; the pad sits far to the right.
  for (let i = 0; i < 3; i++) cold.update(1 / 60, press('Space'));
  assert.deepEqual([cold.done, cold.score], [true, 0]);
  const run = games[2]!.create(seeded());
  let frames = 0;
  while (!run.done && frames < 60 * 60) { run.update(1 / 60, none()); frames++; }
  assert.equal(run.done, true);
  assert(run.score > 0);
});
