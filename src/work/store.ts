import { DatabaseSync } from 'node:sqlite';
import type { RunRecord, ScheduleRecord, SessionRecord, TaskRecord, WorkSnapshot } from './types.js';

// One local writer. Pi owns transcripts; these tables only hold product metadata.
export class WorkStore {
  private readonly db: DatabaseSync;
  readonly legacyReviewsEnabled: boolean;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;');
    for (const table of ['sessions', 'runs', 'tasks', 'schedules']) {
      this.db.exec(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, body TEXT NOT NULL)`);
    }
    this.db.exec('CREATE TABLE IF NOT EXISTS life (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS pending_items (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
    // Respect the old global opt-out when loading existing ordinary sessions.
    const legacy = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='attention'").get();
    this.legacyReviewsEnabled = !legacy || this.db.prepare("SELECT json_extract(body,'$.enabled') AS enabled FROM attention WHERE id='ordinary-sessions'").get()?.enabled !== 0;
    this.db.exec("CREATE INDEX IF NOT EXISTS runs_by_session ON runs(json_extract(body,'$.sessionId')); CREATE INDEX IF NOT EXISTS reviews_by_source ON sessions(json_extract(body,'$.skillReview.sourceId'))");
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private save<T extends { id: string }>(table: 'sessions' | 'runs' | 'tasks' | 'schedules' | 'life' | 'pending_items', value: T): void {
    this.db.prepare(`INSERT INTO ${table} (id,body) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body`)
      .run(value.id, JSON.stringify(value));
  }

  private list<T>(table: 'sessions' | 'runs' | 'tasks' | 'schedules' | 'life' | 'pending_items'): T[] {
    return this.db.prepare(`SELECT body FROM ${table} ORDER BY rowid`).all().map(row => JSON.parse(String(row.body)) as T);
  }

  private record<T>(table: 'sessions' | 'runs', id: string): T {
    const row = this.db.prepare(`SELECT body FROM ${table} WHERE id=?`).get(id);
    if (!row) throw new Error(table === 'sessions' ? '找不到 session' : '找不到运行');
    return JSON.parse(String(row.body)) as T;
  }
  session(id: string) { return this.record<SessionRecord>('sessions', id); }
  run(id: string) { return this.record<RunRecord>('runs', id); }

  saveSession(value: SessionRecord): void { this.save('sessions', value); }
  saveRun(value: RunRecord): void { this.save('runs', value); }
  life<T>(id: string): T | undefined {
    const row = this.db.prepare('SELECT body FROM life WHERE id=?').get(id);
    try { return row && (JSON.parse(String(row.body)) as { value?: T }).value; } catch { return undefined; }
  }
  saveLife(id: string, value: unknown) { this.save('life', { id, value }); }
  pendingItems<T>() { return this.list<T>('pending_items'); }
  pendingItem<T>(id: string): T | undefined {
    const row = this.db.prepare('SELECT body FROM pending_items WHERE id=?').get(id);
    return row && JSON.parse(String(row.body)) as T;
  }
  savePendingItem<T extends { id: string }>(value: T) { this.save('pending_items', value); }
  deletePendingItem(id: string) { this.db.prepare('DELETE FROM pending_items WHERE id=?').run(id); }
  tellPendingItem(id: string) {
    this.db.prepare("UPDATE pending_items SET body=json_set(body,'$.told',json('true')) WHERE id=?").run(id);
  }
  prunePendingItems(cutoff: number) {
    this.db.prepare("DELETE FROM pending_items WHERE json_extract(body,'$.at')<=?").run(cutoff);
  }
  ownTimeRuns(through?: string, limit = -1): RunRecord[] {
    const rows = this.db.prepare(`SELECT runs.body FROM runs JOIN sessions
      ON sessions.id=json_extract(runs.body,'$.sessionId')
      WHERE json_extract(sessions.body,'$.ownTime')=1 AND json_extract(runs.body,'$.status')='returned'
      AND runs.rowid>coalesce((SELECT rowid FROM runs WHERE id=?),0)
      ORDER BY runs.rowid DESC LIMIT ?`).all(through ?? null, limit);
    return rows.reverse().map(row => JSON.parse(String(row.body)) as RunRecord);
  }
  hasQueuedCompanion(id: string) {
    return !!this.db.prepare("SELECT 1 FROM runs WHERE json_extract(body,'$.sessionId')=? AND json_extract(body,'$.status')='queued' LIMIT 1").get(id);
  }
  hasWorkerWork() {
    return !!this.db.prepare(`SELECT 1 FROM runs JOIN sessions ON sessions.id=json_extract(runs.body,'$.sessionId')
      WHERE json_extract(runs.body,'$.status') IN ('queued','running') AND json_extract(sessions.body,'$.role') IN ('worker','user')
      AND json_extract(sessions.body,'$.ownTime') IS NULL AND json_extract(sessions.body,'$.skillReview') IS NULL LIMIT 1`).get();
  }
  memoryRuns(sessionId: string, through?: string) {
    // The companion executes its queue in arrival order. A steered message lives inside its receiving run.
    return this.db.prepare(`SELECT body FROM runs WHERE json_extract(body,'$.sessionId')=?
      AND json_extract(body,'$.startedAt')<>'' AND json_extract(body,'$.status') IN ('returned','failed','stopped','interrupted')
      AND rowid>coalesce((SELECT rowid FROM runs WHERE id=?),0)
      ORDER BY rowid`).all(sessionId,through ?? null)
      .map(row => JSON.parse(String(row.body)) as RunRecord);
  }
  hasPendingNotice() {
    return !!this.db.prepare("SELECT 1 FROM tasks WHERE json_extract(body,'$.noticePending')=1 LIMIT 1").get();
  }
  lastRun(sessionId: string) {
    const row = this.db.prepare("SELECT body FROM runs WHERE json_extract(body,'$.sessionId')=? ORDER BY rowid DESC LIMIT 1").get(sessionId);
    return row && JSON.parse(String(row.body)) as RunRecord;
  }
  saveTask(value: TaskRecord): void { this.save('tasks', value); }
  sessions(): SessionRecord[] { return this.list('sessions'); }
  runs(): RunRecord[] { return this.list('runs'); }
  skillCuratorIdle(cutoff: string): boolean {
    // Across every session, including companion, scheduled workers and reviews.
    // Cancelling a message that never started is not a completed execution.
    return !this.db.prepare(`SELECT 1 FROM runs
      WHERE json_extract(body,'$.status') IN ('queued','running')
        OR (json_extract(body,'$.startedAt')<>'' AND json_extract(body,'$.endedAt')>?)
      ORDER BY rowid DESC LIMIT 1`).get(cutoff);
  }
  reviewRecords(sourceId: string) {
    const sessions = this.db.prepare("SELECT body FROM sessions WHERE json_extract(body,'$.skillReview.sourceId')=? ORDER BY rowid")
      .all(sourceId).map(row => JSON.parse(String(row.body)) as SessionRecord);
    const runs = this.db.prepare(`SELECT body FROM runs WHERE json_extract(body,'$.sessionId')=? OR json_extract(body,'$.sessionId') IN
      (SELECT id FROM sessions WHERE json_extract(body,'$.skillReview.sourceId')=?) ORDER BY rowid`)
      .all(sourceId, sourceId).map(row => JSON.parse(String(row.body)) as RunRecord);
    return { sessions, runs };
  }
  conversationRuns(sessionId: string, before?: string): RunRecord[] {
    // Row IDs survive run updates. New messages don't shift an older page.
    return this.db.prepare(`SELECT body FROM runs WHERE json_extract(body, '$.sessionId') = ?
      AND json_extract(body, '$.startedAt') <> '' AND json_extract(body, '$.status') <> 'steered'
      AND (? IS NULL OR rowid < (SELECT rowid FROM runs WHERE id = ? AND json_extract(body, '$.sessionId') = ?))
      ORDER BY rowid DESC LIMIT 4`).all(sessionId, before ?? null, before ?? null, sessionId)
      .map(row => JSON.parse(String(row.body)) as RunRecord);
  }
  tasks(): TaskRecord[] { return this.list('tasks'); }
  schedules(): ScheduleRecord[] { return this.list('schedules'); }
  saveSchedule(value: ScheduleRecord): void { this.save('schedules', value); }
  deleteSchedule(id: string): void { this.db.prepare('DELETE FROM schedules WHERE id=?').run(id); }
  snapshot(): WorkSnapshot { return { sessions: this.sessions(), runs: this.runs(), tasks: this.tasks() }; }
  close(): void { this.db.close(); }
}
