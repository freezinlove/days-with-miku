import { join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { ModelUsage } from './harness/index.js';
import { localDay } from './local-date.js';
import type { Pomodoro } from './pomodoro.js';
import type { ActivityYear, DiaryPage } from './protocol.js';
import type { WorkService } from './work/index.js';

export class Activity {
  private readonly db: DatabaseSync;
  private readonly insertUsage: StatementSync;

  constructor(dir: string, private readonly focus: Pomodoro,
    private readonly work: Pick<WorkService, 'companionTime'>, private readonly now = Date.now) {
    this.db = new DatabaseSync(join(dir, 'focus.sqlite'));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS token_coverage (
        id INTEGER PRIMARY KEY CHECK (id = 1), day TEXT NOT NULL,
        started_at INTEGER NOT NULL, history_read INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS token_response (id TEXT PRIMARY KEY, day TEXT NOT NULL, tokens INTEGER);
      CREATE INDEX IF NOT EXISTS token_by_day ON token_response(day);
    `);
    this.insertUsage = this.db.prepare('INSERT OR IGNORE INTO token_response (id, day, tokens) VALUES (?, ?, ?)');
    const startedAt = this.now();
    this.db.prepare('INSERT OR IGNORE INTO token_coverage (id, day, started_at) VALUES (1, ?, ?)').run(localDay(startedAt), startedAt);
  }

  record({ id, completedAt, tokens }: ModelUsage) {
    if (!Number.isFinite(completedAt)) return;
    this.insertUsage.run(id, localDay(completedAt), tokens ?? null);
  }

  recordBatch(records: readonly ModelUsage[]) {
    // Never hold a write transaction while reading files or waiting for the next batch.
    this.db.exec('BEGIN');
    try {
      for (const usage of records) this.record(usage);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  historyBefore() {
    // Version 1 did not count tool results. Stable entry IDs make a rescan safe.
    const row = this.db.prepare('SELECT started_at FROM token_coverage WHERE history_read < 2').get();
    return row ? Number(row.started_at) : undefined;
  }

  finishHistory() { this.db.prepare('UPDATE token_coverage SET history_read = 2').run(); }

  year(year: number): ActivityYear {
    const today = localDay(this.now());
    if (!Number.isInteger(year) || year < 1 || year > Number(today.slice(0, 4))) throw Error('统计年份无效');
    const prefix = String(year).padStart(4, '0'), from = prefix + '-01-01', through = prefix + '-12-31';
    const coverage = this.db.prepare('SELECT day, (SELECT min(day) FROM token_response) AS first FROM token_coverage').get()!;
    const tokenSince = String(coverage.day);
    const days: ActivityYear['days'] = {};
    for (const row of this.focus.focusByDay(from, through)) days[row.day] = { focusMs: row.ms };
    for (const row of this.db.prepare(`
      SELECT day, SUM(tokens) AS tokens, COUNT(tokens) < COUNT(*) AS incomplete
      FROM token_response WHERE day BETWEEN ? AND ? GROUP BY day
    `).all(from, through)) {
      const value = days[String(row.day)] ??= {};
      if (row.tokens !== null) value.tokens = Number(row.tokens);
      if (row.incomplete || String(row.day) < tokenSince) value.incomplete = true;
    }
    const together = this.work.companionTime(from, through);
    for (const [day, ms] of Object.entries(together.days)) (days[day] ??= {}).togetherMs = ms;
    return { year, today, days, focusSince: this.focus.focusSince(), tokenSince,
      firstTokenDay: coverage.first ? String(coverage.first) : undefined,
      togetherSince: together.since, togetherTotalMs: together.totalMs };
  }

  diary(page: DiaryPage): DiaryPage {
    if (page.diary !== 'user' || page.date >= localDay(this.now())) return page;
    const ms = this.focus.focusByDay(page.date, page.date)[0]?.ms;
    return ms !== undefined || page.date >= this.focus.focusSince() ? { ...page, focusMs: ms ?? 0 } : page;
  }

  close() { this.db.close(); }
}
