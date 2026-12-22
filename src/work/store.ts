import { DatabaseSync } from 'node:sqlite';
import type { RunRecord, ScheduleRecord, SessionRecord, TaskRecord, WorkSnapshot } from './types.js';

// One local writer. Pi owns transcripts; these tables only hold product metadata.
export class WorkStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;');
    for (const table of ['sessions', 'runs', 'tasks', 'schedules']) {
      this.db.exec(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, body TEXT NOT NULL)`);
    }
    this.db.exec('CREATE TABLE IF NOT EXISTS life (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS pending_items (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
    this.db.exec("CREATE INDEX IF NOT EXISTS runs_by_session ON runs(json_extract(body,'$.sessionId')); CREATE INDEX IF NOT EXISTS reviews_by_source ON sessions(json_extract(body,'$.skillReview.sourceId'))");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS companion_time (day TEXT PRIMARY KEY, ms INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS runs_by_status ON runs(json_extract(body,'$.status'),json_extract(body,'$.sessionId'));
      CREATE INDEX IF NOT EXISTS runs_by_source ON runs(json_extract(body,'$.sessionId'),json_extract(body,'$.source'));
      CREATE INDEX IF NOT EXISTS tasks_by_session ON tasks(json_extract(body,'$.sessionId'));
    `);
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
  startCompanionTime(day: string) {
    this.db.prepare('INSERT INTO companion_time SELECT ?, 0 WHERE NOT EXISTS (SELECT 1 FROM companion_time)').run(day);
  }
  addCompanionTime(day: string, ms: number) {
    this.db.prepare('INSERT INTO companion_time VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET ms = ms + excluded.ms').run(day, ms);
  }
  companionTime(from: string, through: string) {
    const summary = this.db.prepare('SELECT MIN(day) AS since, SUM(ms) AS total FROM companion_time').get()!;
    const days: Record<string, number> = {};
    for (const row of this.db.prepare('SELECT day, ms FROM companion_time WHERE day BETWEEN ? AND ?').all(from, through))
      days[String(row.day)] = Number(row.ms);
    return { since: String(summary.since), totalMs: Number(summary.total), days };
  }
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
  // Include failed and interrupted starts. A restart never refunds an activity.
  recentOwnTimeStarts() {
    return this.db.prepare(`SELECT json_extract(r.body,'$.startedAt') AS start, json_extract(r.body,'$.endedAt') AS end
      FROM sessions s JOIN runs r ON json_extract(r.body,'$.sessionId')=s.id
      WHERE json_extract(s.body,'$.ownTime')=1 ORDER BY r.rowid DESC LIMIT 3`).all()
      .map(row => ({ start: Date.parse(String(row.start)), end: Date.parse(String(row.end)) }));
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
  memoryRuns(sessionId: string, through?: string, limit = -1) {
    // The companion executes its queue in arrival order. A steered message lives inside its receiving run.
    return this.db.prepare(`SELECT body FROM runs WHERE json_extract(body,'$.sessionId')=?
      AND json_extract(body,'$.startedAt')<>'' AND json_extract(body,'$.status') IN ('returned','failed','stopped','interrupted')
      AND rowid>coalesce((SELECT rowid FROM runs WHERE id=?),0)
      ORDER BY rowid LIMIT ?`).all(sessionId,through ?? null,limit)
      .map(row => JSON.parse(String(row.body)) as RunRecord);
  }
  // On startup read backwards only until the last relevant timestamps have been found.
  *recentRuns(sessionId: string, source?: RunRecord['source']) {
    const rows = this.db.prepare(`SELECT rowid,body FROM runs WHERE json_extract(body,'$.sessionId')=?
      ${source ? "AND json_extract(body,'$.source')=?" : ''} ORDER BY rowid DESC`).iterate(sessionId, ...(source ? [source] : []));
    for (const row of rows) yield { run: JSON.parse(String(row.body)) as RunRecord, position: Number(row.rowid) };
  }
  hasPendingNotice() {
    return !!this.db.prepare("SELECT 1 FROM tasks WHERE json_extract(body,'$.noticePending')=1 LIMIT 1").get();
  }
  wasReported(sessionId: string, taskId: string, runId: string) {
    // Only a completed notification consumes a result, including a silent NO_REPLY.
    return !!this.db.prepare(`SELECT 1 FROM runs, json_each(runs.body,'$.reportedRuns') AS report
      WHERE runs.rowid > (SELECT rowid FROM runs WHERE id=?) AND json_extract(runs.body,'$.sessionId')=?
      AND json_extract(runs.body,'$.source')='notification' AND json_extract(runs.body,'$.status')='returned'
      AND report.key=? AND report.value=? LIMIT 1`).get(runId, sessionId, taskId, runId);
  }
  lastRun(sessionId: string, source?: RunRecord['source']) {
    for (const { run } of this.recentRuns(sessionId, source)) return run;
  }
  saveTask(value: TaskRecord): void { this.save('tasks', value); }
  task(id: string) {
    const row = this.db.prepare('SELECT body FROM tasks WHERE id=?').get(id);
    return row && JSON.parse(String(row.body)) as TaskRecord;
  }
  taskForSession(sessionId: string) {
    const row = this.db.prepare("SELECT body FROM tasks WHERE json_extract(body,'$.sessionId')=? LIMIT 1").get(sessionId);
    return row && JSON.parse(String(row.body)) as TaskRecord;
  }
  pendingTasks(): TaskRecord[] {
    return this.db.prepare("SELECT body FROM tasks WHERE json_extract(body,'$.noticePending')=1 ORDER BY rowid")
      .all().map(row => JSON.parse(String(row.body)) as TaskRecord);
  }
  sessions(): SessionRecord[] { return this.list('sessions'); }
  runs(sessionId?: string): RunRecord[] {
    if (sessionId === undefined) return this.list('runs');
    return this.db.prepare("SELECT body FROM runs WHERE json_extract(body,'$.sessionId')=? ORDER BY rowid")
      .all(sessionId).map(row => JSON.parse(String(row.body)) as RunRecord);
  }
  unfinished(sessionId?: string): RunRecord[] {
    // With a long main chat, using runs_by_session for ORDER BY rowid would scan all past turns.
    return this.db.prepare(`SELECT body FROM runs INDEXED BY runs_by_status WHERE json_extract(body,'$.status') IN ('queued','running')
      ${sessionId === undefined ? '' : "AND json_extract(body,'$.sessionId')=?"} ORDER BY rowid`).all(...(sessionId === undefined ? [] : [sessionId]))
      .map(row => JSON.parse(String(row.body)) as RunRecord);
  }
  queued(sessionId?: string) { return this.unfinished(sessionId).filter(run => run.status === 'queued'); }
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
  conversationRuns(sessionId: string, before?: string, count = 3, desktop = false): RunRecord[] {
    // Bound by rowid rather than a shifting offset. Live desktop turns arrive separately.
    const visible = desktop ? `json_extract(body,'$.status') NOT IN ('steered','queued','running')
      AND (json_extract(body,'$.source')='user'
        OR (json_extract(body,'$.source')<>'review' AND json_extract(body,'$.status')<>'returned')
        OR trim(json_extract(body,'$.result'),char(9,10,13,32)) NOT IN ('','NO_REPLY')
        OR json_array_length(body,'$.directives') OR json_array_length(body,'$.earlierReplies')
        OR json_array_length(body,'$.notices'))`
      : "json_extract(body,'$.startedAt')<>'' AND json_extract(body,'$.status')<>'steered'";
    return this.db.prepare(`SELECT body FROM runs WHERE json_extract(body, '$.sessionId') = ?
      AND ${visible}
      ${before === undefined ? '' : "AND rowid < (SELECT rowid FROM runs WHERE id=? AND json_extract(body,'$.sessionId')=?)"}
      ORDER BY rowid DESC LIMIT ?`).all(sessionId, ...(before === undefined ? [] : [before, sessionId]), count + 1)
      .map(row => JSON.parse(String(row.body)) as RunRecord);
  }
  tasks(): TaskRecord[] { return this.list('tasks'); }
  schedules(): ScheduleRecord[] { return this.list('schedules'); }
  saveSchedule(value: ScheduleRecord): void { this.save('schedules', value); }
  deleteSchedule(id: string): void { this.db.prepare('DELETE FROM schedules WHERE id=?').run(id); }
  snapshot(pagedSession?: string): WorkSnapshot {
    // Unary + removes TEXT affinity so SQLite can seek runs_by_session for each other session.
    const runs = pagedSession === undefined ? this.runs() : this.db.prepare(`SELECT body FROM runs
      WHERE json_extract(body,'$.sessionId') IN (SELECT +id FROM sessions WHERE id<>?) ORDER BY rowid`)
      .all(pagedSession).map(row => JSON.parse(String(row.body)) as RunRecord);
    return { sessions: this.sessions(), runs, tasks: this.tasks() };
  }
  close(): void { this.db.close(); }
}
