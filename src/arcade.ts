import { existsSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ArcadeBoard, ArcadeGame, ArcadeResult, ArcadeScore } from './protocol.js';
import type { PendingItem } from './companion/index.js';

const games = {
  beat: { name: '节拍', lo: 1500, hi: 4500, step: 60, starter: 40 },
  solder: { name: '焊点', lo: 300, hi: 1400, step: 25, starter: 15 },
  'tape-run': { name: '磁带跑', lo: 120, hi: 600, step: 10, starter: 15 },
} satisfies Record<ArcadeGame, { name: string; lo: number; hi: number; step: number; starter: number }>;
const ids = Object.keys(games) as ArcadeGame[];
type Player = 'user' | 'her';
type ArcadeChange = Extract<PendingItem, { kind: 'arcade' }>;

function open(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  try {
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw Object.assign(new Error('arcade database corrupt'), { errcode: 11 });
    db.exec(`CREATE TABLE IF NOT EXISTS scores (
      id INTEGER PRIMARY KEY, game TEXT NOT NULL, who TEXT NOT NULL, score INTEGER NOT NULL, at TEXT NOT NULL
    ); CREATE INDEX IF NOT EXISTS scores_rank ON scores(game, who, score DESC, at, id)`);
    return db;
  } catch (error) {
    db.close();
    const code = (error as { errcode?: number }).errcode;
    if (code === undefined || ![11, 26].includes(code & 255) || !existsSync(path)) throw error;
    const saved = path + '.corrupt-' + randomUUID();
    for (const suffix of ['', '-wal', '-shm', '-journal']) if (existsSync(path + suffix)) renameSync(path + suffix, saved + suffix);
    return open(path);
  }
}

export class Arcade {
  private db: DatabaseSync;
  constructor(dir: string, private changed: (item: ArcadeChange) => void, private now = Date.now, private random = Math.random) {
    this.db = open(join(dir, 'arcade.sqlite'));
  }
  private scores(game: ArcadeGame, who: Player, limit: number): ArcadeScore[] {
    const scores = this.db.prepare('SELECT score, at FROM scores WHERE game=? AND who=? ORDER BY score DESC, at, id LIMIT ?')
      .all(game, who, limit).map(row => ({ score: Number(row.score), at: String(row.at) }));
    return scores.length || who === 'user' ? scores : [{ score: games[game].starter, at: new Date(0).toISOString() }];
  }
  board(): ArcadeBoard {
    return { games: ids.map(id => ({ id, you: this.scores(id, 'user', 5), her: this.scores(id, 'her', 5) })) };
  }
  // The pending record dates the change of leader. Read both current bests from the leaderboard.
  standings(item: ArcadeChange) {
    const game = ids.find(id => item.game ? id === item.game : games[id].name === item.gameName);
    if (!game) return;
    const you = this.scores(game, 'user', 1)[0], her = this.scores(game, 'her', 1)[0]!;
    if (item.who === 'user' ? !you || you.score < item.score : her.score < item.score) return;
    return { ...item, you, her };
  }
  play(input: Record<string, unknown>): ArcadeResult {
    let game: ArcadeGame, score: number;
    const who: Player = input.herPlay === true ? 'her' : 'user';
    if (who === 'her') {
      game = ids[Math.floor(this.random() * ids.length)]!;
      const { lo, hi, step } = games[game];
      const n = Number(this.db.prepare('SELECT COUNT(*) AS n FROM scores WHERE game=? AND who=?').get(game, who)!.n);
      score = lo + step * Math.min(n, 60) + Math.floor(this.random() * (hi - lo + 1));
    } else {
      if (typeof input.game !== 'string' || !Object.hasOwn(games, input.game)) throw new Error('无效的小游戏');
      if (typeof input.score !== 'number' || !Number.isInteger(input.score) || input.score < 0 || input.score > 10_000_000) throw new Error('无效的游戏分数');
      game = input.game as ArcadeGame; score = input.score;
    }
    const other = who === 'user' ? 'her' : 'user';
    const previous = this.scores(game, who, 1)[0]?.score;
    const otherBest = this.scores(game, other, 1)[0]?.score;
    const at = new Date(this.now());
    this.db.prepare('INSERT INTO scores(game, who, score, at) VALUES(?, ?, ?, ?)').run(game, who, score, at.toISOString());
    if (previous === undefined || score > previous) {
      const record = { kind: 'arcade', at, game, gameName: games[game].name, who, score } as const;
      if (otherBest !== undefined && score > otherBest && (previous === undefined || previous <= otherBest)) {
        this.changed({ ...record, beaten: { holder: other, score: otherBest } });
      } else if (who === 'her' && previous !== undefined && score !== otherBest) {
        this.changed({ ...record, beaten: { holder: who, score: previous } });
      }
    }
    return { board: this.board(), ...(who === 'her' && { her: { game, score } }) };
  }
  close() { this.db.close(); }
}
