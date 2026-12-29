import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Arcade } from '../src/arcade.js';
import { arcadeStanding } from '../src/companion/life.js';
import { temporary } from './helpers.js';

const game = 'note-fighter' as const;
const round = { game, roundId: 'run-1', difficulty: 5, room: 1, outcome: 'settle', score: 285 } as const;

test('fighter migration preserves prior scores, rank ties and round receipts across restart', () => {
  const tmp = temporary();
  const previous = new DatabaseSync(join(tmp.root, 'arcade.sqlite'));
  previous.exec(`CREATE TABLE scores(id INTEGER PRIMARY KEY, game TEXT NOT NULL, who TEXT NOT NULL, score INTEGER NOT NULL,
    at TEXT NOT NULL, round_id TEXT, floor INTEGER, pending TEXT);
    INSERT INTO scores VALUES(1,'echo-rush','user',610,'2026-12-01T01:00:00.000Z','old',2,NULL);
    INSERT INTO scores VALUES(2,'note-runner','user',420,'2026-12-02T01:00:00.000Z','runner',NULL,NULL)`);
  previous.close();
  const leads: string[] = [];
  const open = () => new Arcade(tmp.root, (_, id) => leads.push(id), () => 1000);
  let arcade = open();
  try {
    assert.deepEqual(arcade.board().games[2]!.you, [{ score: 610, at: '2026-12-01T01:00:00.000Z', floor: 2 }]);
    assert.deepEqual(arcade.board().games[3]!.you, [{ score: 420, at: '2026-12-02T01:00:00.000Z' }]);
    arcade.play({ game: 'echo-rush', score: 610, floor: 2, roundId: 'old' });
    arcade.play(round);
    for (const [index, score] of [70800, 70800, 70000, 64000, 60000, 0].entries()) {
      arcade.play({ game, score, difficulty: index + 2, room: index === 5 ? 3 : 20,
        outcome: index === 5 ? 'defeat' : 'win', roundId: 'campaign-' + index });
    }
    const board = arcade.board();
    assert.deepEqual(board.games.at(-1)!.you.map(s => [s.score, s.difficulty]),
      [[70800, 2], [70800, 3], [70000, 4], [64000, 5], [60000, 6]]);
    assert.deepEqual(leads, ['campaign-0']);
    arcade.close();
    arcade = open();
    assert.deepEqual(arcade.board(), board);
    assert.equal(arcade.board(round.roundId).settledGame, game);
    assert.deepEqual(arcade.play(round).board, board, 'an off-board score still has an exact receipt');
    for (const change of [{ difficulty: 4 }, { room: 2 }, { outcome: 'defeat' }, { score: 100 }]) {
      assert.throws(() => arcade.play({ ...round, ...change }), /同一对局/);
    }
    const standing = arcade.summaries().find(s => s.game === game)!;
    assert.deepEqual(standing.lastYou, { score: 0, difficulty: 7, room: 3, outcome: 'defeat', at: new Date(1000).toISOString() });
    assert.match(arcadeStanding(standing), /最近一局 0 分（难度 7，第 1 章第 3 关，战败）/);
    assert.deepEqual(leads, ['campaign-0']);
  } finally { arcade.close(); tmp.cleanup(); }
});

test('only complete fighter results are scoreable and handheld progress is independent', async () => {
  const tmp = temporary();
  const arcade = new Arcade(tmp.root, () => {}, () => 1000, () => .9);
  try {
    for (const bad of [
      { difficulty: 0 }, { difficulty: 9 }, { difficulty: '3' }, { difficulty: 2.5 }, { difficulty: undefined },
      { room: 0 }, { room: 21 }, { room: '9' }, { room: 1.5 }, { room: undefined }, { floor: 1 },
      { outcome: undefined }, { outcome: 'save' }, { outcome: 'win', room: 19 },
      { outcome: 'win', room: 20, score: 0 }, { practice: true }, { practice: 'true' }, { herPlay: true }, { game: 'leek-loop' },
    ]) assert.throws(() => arcade.play({ ...round, ...bad }), /成绩|进度|层数/);
    assert.equal(arcade.summaries().length, 0);
    const played = arcade.play(round).board.games.at(-1)!;
    assert.equal(played.you[0]!.score, 285, 'the browser already applied the difficulty multiplier');
    assert.equal(played.her[0]!.score, 1500);
    const session = { herPlay: true, roundId: 'handheld' };
    const result = await arcade.play(session);
    assert.equal(result.her!.game, game);
    assert.deepEqual(await arcade.play(session), result);
    const standing = arcade.summaries()[0]!;
    assert.equal(standing.lastHer?.difficulty, 1);
    assert.ok(standing.lastHer?.room && standing.lastHer.room <= 20);
    assert.equal(standing.lastHer?.score, result.her!.score);
    assert.equal(standing.lastHer?.at, new Date(1000).toISOString());
    assert.match(arcadeStanding(standing), /我最近一局 \d+ 分（掌机模拟）/);
    assert.doesNotMatch(arcadeStanding(standing), /我最近一局.*(通关|难度|第 .* 章)/);
  } finally { arcade.close(); tmp.cleanup(); }
});
