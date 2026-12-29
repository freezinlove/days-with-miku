import { existsSync, renameSync } from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Handheld } from './handheld.js';
import type { ArcadeBoard, ArcadeGame, ArcadeResult, ArcadeScore, FighterProgress } from './protocol.js';
import type { PendingItem } from './companion/index.js';

// Display-only placeholders until her first round.
const games = {
  'leek-loop': { name: '葱葱蛇', starter: 50 },
  'beat-wing': { name: '音浪飞行', starter: 50 },
  'echo-rush': { name: '回声突围', starter: 390 },
  'note-runner': { name: '滑音快线', starter: 390 },
  'note-fighter': { name: '音符战士', starter: 1500 },
} satisfies Record<ArcadeGame, { name: string; starter: number }>;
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
    // Existing rows, including those for retired games, stay untouched.
    const columns = new Set(db.prepare('PRAGMA table_info(scores)').all().map(row => row.name));
    if (!columns.has('round_id')) db.exec('ALTER TABLE scores ADD COLUMN round_id TEXT');
    if (!columns.has('floor')) db.exec('ALTER TABLE scores ADD COLUMN floor INTEGER');
    if (!columns.has('pending')) db.exec('ALTER TABLE scores ADD COLUMN pending TEXT');
    if (!columns.has('difficulty')) db.exec('ALTER TABLE scores ADD COLUMN difficulty INTEGER');
    if (!columns.has('room')) db.exec('ALTER TABLE scores ADD COLUMN room INTEGER');
    if (!columns.has('outcome')) db.exec('ALTER TABLE scores ADD COLUMN outcome TEXT');
    // NULL on legacy draws and user scores. Only played rounds count as practice.
    if (!columns.has('handheld_seed')) db.exec('ALTER TABLE scores ADD COLUMN handheld_seed INTEGER');
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS scores_round ON scores(round_id);
      CREATE INDEX IF NOT EXISTS scores_recent ON scores(game, who, id);
      CREATE INDEX IF NOT EXISTS scores_pending ON scores(id) WHERE pending IS NOT NULL`);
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

export interface ArcadeStanding {
  game: ArcadeGame;
  gameName: string;
  you?: ArcadeScore;
  her: ArcadeScore;
  lastYou?: ArcadeScore;
  lastHer?: ArcadeScore;
  version: string;
}

function fighterProgress({ difficulty, room, outcome }: Record<string, unknown>): FighterProgress | undefined {
  if (typeof difficulty !== 'number' || !Number.isInteger(difficulty) || difficulty < 1 || difficulty > 8 ||
      typeof room !== 'number' || !Number.isInteger(room) || room < 1 || room > 20 ||
      (outcome !== 'win' && outcome !== 'defeat' && outcome !== 'settle') ||
      (outcome === 'win' && room !== 20)) return;
  return { difficulty, room, outcome };
}

function scoreOf(row: Record<string, unknown>): ArcadeScore {
  return { score: Number(row.score), at: String(row.at), ...(row.floor != null && { floor: Number(row.floor) }),
    ...fighterProgress(row) };
}

export class Arcade {
  private db: DatabaseSync;
  constructor(dir: string, private changed: (item: ArcadeChange, roundId: string) => void, private now = Date.now, private random = Math.random) {
    this.db = open(join(dir, 'arcade.sqlite'));
    try { this.deliver(); } catch (error) { this.db.close(); throw error; }
  }

  private scores(game: ArcadeGame, who: Player, limit: number): ArcadeScore[] {
    const scores = this.db.prepare('SELECT score, at, floor, difficulty, room, outcome FROM scores WHERE game=? AND who=? ORDER BY score DESC, at, id LIMIT ?')
      .all(game, who, limit).map(scoreOf);
    return scores.length || who === 'user' ? scores : [{ score: games[game].starter, at: new Date(0).toISOString() }];
  }
  board(roundId?: string): ArcadeBoard {
    const games = ids.map(id => ({ id, you: this.scores(id, 'user', 5), her: this.scores(id, 'her', 5) }));
    if (!roundId) return { games };
    const saved = this.db.prepare("SELECT game, pending FROM scores WHERE round_id=? AND who='user'").get(roundId);
    const settledGame = ids.find(id => id === saved?.game);
    return settledGame ? { games, settledGame, ...(saved?.pending != null && { deliveryPending: true }) } : { games };
  }

  private summary(game: ArcadeGame): ArcadeStanding | undefined {
    const latest = this.db.prepare('SELECT id, round_id, score, at, floor, difficulty, room, outcome FROM scores WHERE game=? AND who=? ORDER BY id DESC LIMIT 1');
    const user = latest.get(game, 'user'), her = latest.get(game, 'her');
    const last = Number(user?.id ?? 0) > Number(her?.id ?? 0) ? user : her;
    if (!last) return;
    return {
      game, gameName: games[game].name, version: String(last.round_id ?? 'legacy:' + last.id),
      you: this.scores(game, 'user', 1)[0], her: this.scores(game, 'her', 1)[0]!,
      lastYou: user && scoreOf(user), lastHer: her && scoreOf(her),
    };
  }
  summaries() { return ids.map(game => this.summary(game)).filter(row => row !== undefined); }

  // A pending lead dates the event. Both records may have changed in the meantime.
  standings(item: ArcadeChange) {
    const game = ids.find(id => item.game ? id === item.game : games[id].name === item.gameName);
    const current = game && this.summary(game);
    if (!current || (item.who === 'user' ? !current.you || current.you.score < item.score : current.her.score < item.score)) return;
    return { ...item, ...current };
  }

  private readonly handheld = new Handheld();
  private queue = Promise.resolve();
  private closed = false;

  private async playHandheld(roundId: string): Promise<ArcadeResult> {
    if (this.closed) throw new Error('掌机已关闭');
    // Concurrent retries wait for the previous insert, including its receipt.
    const saved = this.receipt(roundId, 'her');
    if (saved) return saved;
    const game = ids[Math.floor(this.random() * ids.length)]!;
    const history = this.db.prepare(`SELECT count(*) AS rounds,
      max(CASE WHEN outcome='win' AND room=20 THEN difficulty END) AS cleared
      FROM scores WHERE who='her' AND game=? AND handheld_seed IS NOT NULL`).get(game)!;
    const completed = Number(history.cleared ?? 0);
    const seed = randomInt(1, 0x100000000);
    // A failed game is not a failed database write. Acknowledge it without a
    // score so it cannot strand a user's result behind it in the shared outbox.
    const played = await this.handheld.run({game, seed, rounds:Number(history.rounds), completed}).catch(() => undefined);
    if (this.closed) throw new Error('掌机已关闭');
    const fighter = played && game === 'note-fighter' ? fighterProgress(played) : undefined;
    if (!played || !Number.isSafeInteger(played.score) || played.score < 0 || played.score > 10_000_000 ||
        (game === 'echo-rush' && (!Number.isSafeInteger(played.floor) || Number(played.floor) < 1)) ||
        (game === 'note-fighter' && fighter?.difficulty !== Math.min(8, completed + 1))) {
      return { board: this.board() };
    }
    // The user's best may have changed during play. Compare only now.
    return this.save('her', roundId, game, played.score, played.floor, fighter, seed);
  }

  // Save the event in the same INSERT as its score. If work.sqlite fails or the
  // process stops between writes, retry with the same ID before the next round.
  private deliver() {
    for (const row of this.db.prepare('SELECT id, round_id, pending FROM scores WHERE pending IS NOT NULL ORDER BY id').all()) {
      const event = JSON.parse(String(row.pending));
      this.changed({ ...event, at: new Date(event.at) }, String(row.round_id));
      this.db.prepare('UPDATE scores SET pending=NULL WHERE id=?').run(row.id!);
    }
  }

  play(input: { game: string; [key: string]: unknown }): ArcadeResult;
  play(input: Record<string, unknown>): ArcadeResult | Promise<ArcadeResult>;
  play(input: Record<string, unknown>): ArcadeResult | Promise<ArcadeResult> {
    const who: Player = input.herPlay === true ? 'her' : 'user';
    const roundId = input.roundId === undefined ? randomUUID() : input.roundId;
    if (typeof roundId !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(roundId)) throw new Error('无效的对局编号');
    let fighter: FighterProgress | undefined;
    if (input.game === 'note-fighter') {
      fighter = fighterProgress(input);
      if (!fighter || who !== 'user' || (input.practice !== undefined && input.practice !== false) ||
          (fighter.outcome === 'win' && input.score === 0)) {
        throw new Error('无效的音符战士正式成绩');
      }
    } else if (input.difficulty !== undefined || input.room !== undefined || input.outcome !== undefined) {
      throw new Error('其他游戏不能提交音符战士进度');
    }
    if (who === 'user') {
      if (typeof input.game !== 'string' || !Object.hasOwn(games, input.game)) throw new Error('无效的小游戏');
      if (typeof input.score !== 'number' || !Number.isInteger(input.score) || input.score < 0 || input.score > 10_000_000) throw new Error('无效的游戏分数');
      if (input.floor !== undefined && (input.game !== 'echo-rush' || !Number.isSafeInteger(input.floor) || Number(input.floor) < 1)) throw new Error('无效的游戏层数');
    }

    const receipt = this.receipt(roundId, who, input, fighter);
    if (receipt) return receipt;
    if (who === 'her') {
      if (input.game !== undefined || input.score !== undefined || input.floor !== undefined || input.practice !== undefined)
        throw new Error('掌机只能提交对局编号');
      const result = this.queue.then(() => this.playHandheld(roundId));
      this.queue = result.then(() => {}, () => {});
      return result;
    }
    return this.save(who, roundId, input.game as ArcadeGame, Number(input.score), input.floor as number | undefined, fighter);
  }

  private receipt(roundId: string, who: Player, input?: Record<string, unknown>, fighter?: FighterProgress) {
    this.deliver();
    const saved = this.db.prepare('SELECT game, who, score, floor, difficulty, room, outcome FROM scores WHERE round_id=?').get(roundId);
    if (saved) {
      if (saved.who !== who || (who === 'user' && (saved.game !== input?.game || saved.score !== input?.score ||
          saved.floor !== (input?.floor ?? null) || saved.difficulty !== (fighter?.difficulty ?? null) ||
          saved.room !== (fighter?.room ?? null) || saved.outcome !== (fighter?.outcome ?? null)))) {
        throw new Error('同一对局不能重复提交不同的成绩');
      }
      return this.result(who, saved.game as ArcadeGame, Number(saved.score), saved.floor == null ? undefined : Number(saved.floor));
    }
  }

  private save(who: Player, roundId: string, game: ArcadeGame, score: number, floor?: number,
               fighter?: FighterProgress, seed?: number): ArcadeResult {
    const other = who === 'user' ? 'her' : 'user';
    const previous = this.scores(game, who, 1)[0]?.score;
    const otherBest = this.scores(game, other, 1)[0]?.score;
    const at = new Date(this.now());
    let event: ArcadeChange | undefined;
    if (previous === undefined || score > previous) {
      const record = { kind: 'arcade', at, game, gameName: games[game].name, who, score } as const;
      if (otherBest !== undefined && score > otherBest && (previous === undefined || previous <= otherBest)) {
        event = { ...record, beaten: { holder: other, score: otherBest } };
      } else if (who === 'her' && previous !== undefined && score !== otherBest) {
        event = { ...record, beaten: { holder: who, score: previous } };
      }
    }
    this.db.prepare(`INSERT INTO scores(round_id, game, who, score, at, floor, pending, difficulty, room, outcome, handheld_seed)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(roundId, game, who, score, at.toISOString(), floor ?? null, event ? JSON.stringify(event) : null,
        fighter?.difficulty ?? null, fighter?.room ?? null, fighter?.outcome ?? null, seed ?? null);
    if (event) this.deliver();
    return this.result(who, game, score, floor);
  }
  private result(who: Player, game: ArcadeGame, score: number, floor?: number): ArcadeResult {
    return { board: this.board(), ...(who === 'her' && { her: { game, score, ...(floor && { floor }) } }) };
  }
  close() { this.closed = true; this.handheld.close(); this.db.close(); }
}
