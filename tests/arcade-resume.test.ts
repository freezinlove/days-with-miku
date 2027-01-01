import assert from 'node:assert/strict';
import test from 'node:test';
import { games } from '../web/games/index.js';
import { drawOverlay } from '../web/games/overlay.js';

type Round = ReturnType<(typeof games)[number]['create']>;
const input = (...keys: string[]) => ({ pressed: new Set(keys), down: new Set(keys) });
const seed = (n = 1) => () => (n = n * 16807 % 2147483647) / 2147483647;

function scoreNext(round: Round) {
  const start = round.score;
  for (let frame = 0; frame < 600 && round.score === start && !round.done; frame++) {
    const s = round.snapshot();
    const flap = s.id === 'beat-wing' && (s.mode === 'ready' ||
      (s.player.vy > 0 && s.player.y > s.gates.find((g: { x: number }) => g.x > 62).center + 6));
    round.update(1 / 60, flap ? input('Space') : input());
  }
  assert.ok(round.score > start, 'reached the next scoring event');
}

const notices = {
  'leek-loop': ['notice', 'noteTime', '樱桃出现 · 限时 6 秒'],
  'beat-wing': ['news', 'notice', '飞行加速'],
  'echo-rush': ['message', 'messageTime', '本波清空'],
} as const;

for (const [id, [field, timer, label]] of Object.entries(notices)) {
  test(`${id} resumes against the current board and only drops obsolete lead notices`, () => {
    const def = games.find(game => game.id === id)!;
    // Select the free cell directly ahead of the snake after its first leek.
    const random = def.id === 'leek-loop' ? () => 108.5 / 196 : seed();
    const first = def.create(random, { herScore: 0 });
    first.update(0, input('Enter'));
    scoreNext(first);
    const lead = first.snapshot().notice;
    assert.match(lead, /超过 Miku/);
    const data = JSON.stringify(first.checkpoint()), score = first.score;
    first.dispose();

    for (const rival of [score + 1000, score, score - 1]) {
      const game = def.create(seed(), { herScore: rival, bestScore: 500 });
      assert.ok(game.restoreCheckpoint(JSON.parse(data)));
      const s = game.snapshot();
      assert.equal(s.rival, rival);
      assert.equal(s.best, 500);
      assert.equal(game.checkpoint().game.best, 500);
      assert.equal(s.notice, score > rival ? lead : '');
      game.update(0, input('KeyP'));
      scoreNext(game);
      if (score === rival) assert.equal(game.snapshot().notice, lead);
      if (score < rival) assert.doesNotMatch(game.snapshot().notice, /超过 Miku/);
      game.updateScores(510, 8000);
      assert.equal(game.snapshot().rival, 8000);
      assert.equal(game.snapshot().best, 510);
      assert.doesNotMatch(game.snapshot().notice, /超过 Miku/);
      assert.equal(game.checkpoint().game[id === 'echo-rush' ? 'rival' : 'target'], 8000);
      if (id === 'leek-loop') assert.equal(game.checkpoint().game.passed, false);
      game.dispose();
    }

    // The initial refresh may fail before a saved game opens.
    for (const pending of [0, 400]) {
      const offline = def.create(seed(), { bestScore: pending });
      const prior = JSON.parse(data);
      prior.game.best = 300;
      prior.game[id === 'echo-rush' ? 'rival' : 'target'] = 210;
      assert.ok(offline.restoreCheckpoint(prior));
      offline.updateScores(0, undefined);
      assert.equal(offline.snapshot().rival, 210);
      assert.equal(offline.snapshot().best, Math.max(300, pending));
      offline.updateScores(500, 700);
      assert.equal(offline.snapshot().rival, 700);
      assert.equal(offline.snapshot().best, 500);
      offline.dispose();
    }

    const saved = JSON.parse(data);
    saved.game[field] = label;
    saved.game[timer] = 1;
    const game = def.create(seed(), { herScore: score + 1000 });
    assert.ok(game.restoreCheckpoint(saved));
    assert.equal(game.snapshot().notice, label);
    game.dispose();
  });
}

// The fighter validates a separate versioned checkpoint format.
for (const def of games.filter(g => g.id !== 'note-fighter')) {
  test(`${def.id} rejects damaged motion and effects but can still resume the original frame`, () => {
    const first = def.create(seed());
    first.update(0, input('Enter'));
    scoreNext(first);
    const data = JSON.stringify(first.checkpoint());
    first.dispose();

    const motion = JSON.parse(data), effect = JSON.parse(data);
    const damaged = [motion, effect];
    if (def.id === 'leek-loop') {
      delete motion.game.beat;
      delete effect.game.particles[0].vx;
    } else if (def.id === 'beat-wing') {
      motion.game.boost = '4';
      effect.game.spark[0].text = 20;
      const missingType = JSON.parse(data);
      const gate = missingType.game.gates.find((g: { power: unknown }) => g.power);
      delete gate.power.type;
      damaged.push(missingType);
    } else if (def.id === 'note-runner') {
      delete motion.game.speed;
      effect.game.coins = [null];
    } else {
      delete motion.game.enemies[0].speed;
      delete effect.game.tones[0].angle;
      for (const key of ['serial', 'spawned']) {
        const missingCounter = JSON.parse(data);
        delete missingCounter.game[key];
        damaged.push(missingCounter);
      }
    }
    const restored = def.create(seed());
    for (const bad of damaged) {
      assert.equal(restored.restoreCheckpoint(bad), false);
      assert.equal(restored.mode(), 'home');
    }
    assert.ok(restored.restoreCheckpoint(JSON.parse(data)));
    assert.deepEqual(restored.checkpoint(), JSON.parse(data));
    restored.update(0, input('KeyP'));
    for (let i = 0; i < 60; i++) restored.update(1 / 60, input());
    assert.ok(restored.canExit());
    restored.dispose();
  });
}

test('Echo Rush keeps a defeated boss until the last minions are cleared', () => {
  const def = games.find(g => g.id === 'echo-rush')!;
  const random = seed(20);
  const first = def.create(random);
  first.update(0, input('Enter'));
  for (let frame = 0; frame < 60 * 140 && first.canExit(); frame++) {
    if (first.checkpoint().game.boss?.hp <= 0) break;
    first.update(1 / 60, frame % 16 ? input() : input('Digit1'));
  }
  const data = JSON.stringify(first.checkpoint());
  first.dispose();
  const missingBoss = JSON.parse(data);
  assert.ok(missingBoss.game.boss.hp <= 0 && missingBoss.game.enemies.length > 0);
  delete missingBoss.game.boss;
  const restored = def.create(random);
  assert.equal(restored.restoreCheckpoint(missingBoss), false);
  assert.ok(restored.restoreCheckpoint(JSON.parse(data)));
  restored.update(0, input('KeyP'));
  for (let i = 0; i < 60 * 20 && restored.snapshot(false).floor === 1; i++) {
    restored.update(1 / 60, i % 16 ? input() : input('Digit1'));
  }
  assert.equal(restored.snapshot(false).floor, 2);
  restored.dispose();
});

test('Echo Rush clears the resume notice after 36 frozen ticks, including a saved game', () => {
  const def = games.find(g => g.id === 'echo-rush')!;
  for (const reload of [false, true]) {
    let round = def.create(seed());
    round.update(0, input('Enter'));
    const opening = round.snapshot().notice;
    round.update(0, input('KeyP'));
    if (reload) {
      const data = JSON.stringify(round.checkpoint());
      round.dispose();
      round = def.create(seed());
      assert.ok(round.restoreCheckpoint(JSON.parse(data)));
    }
    round.update(0, input('KeyP'));
    for (let i = 0; i < 35; i++) round.update(1 / 60, input());
    assert.equal(round.snapshot().notice, '准备继续');
    round.update(1 / 60, input());
    assert.equal(round.snapshot().notice, opening);
    assert.equal(round.checkpoint().game.t, 0);
    for (let i = 0; i < 120; i++) round.update(1 / 60, input());
    assert.equal(round.snapshot().notice, '');
    round.dispose();
  }
});

test('CRT settlement describes its destination as the game list', () => {
  const labels: string[] = [];
  const canvas = {
    beginPath() {}, roundRect() {}, fill() {},
    fillText(text: string) { labels.push(text); },
  };
  drawOverlay(canvas, '', '', { mode: 'finish', score: 100, rival: 50, best: 0 });
  assert.ok(labels.includes('正在返回游戏列表'));
});
