import { randomUUID } from 'node:crypto';
import { saveSkillWriteApproval } from '../config.js';
import { isAbsolute, relative, sep } from 'node:path';
import type { ExecutionFactory, SkillResource } from '../harness/index.js';
import { Candidates, SkillReview, skillReviewDelegationNote, skillReviewFocus, skillReviewPrompt, skillReviewToolNotice } from '../skills/index.js';
import type { WorkStore } from './store.js';
import type { RunRecord, SessionRecord } from './types.js';

function deliveredWork(run: RunRecord) {
  return run.status === 'returned' && ['user','delegation','resume'].includes(run.source)
    && !/^\/(?:compact|fork|reload)(?:\s|$)/.test(run.input);
}

// A source session spans follow-ups on the same task. An automatic pass is
// considered only after delivery; an interrupted review is retried on request
// or when new work arrives, never solely because the backend restarted.
function reviewBatch(session: SessionRecord, sessions: SessionRecord[], runs: RunRecord[], manual: boolean, interval: number) {
  const sourceRuns = runs.filter(run => run.sessionId === session.id);
  const source = sourceRuns.filter(deliveredWork);
  const reviews = sessions.filter(review => review.skillReview?.sourceId === session.id);
  const covered = new Set<string>();
  let active: RunRecord | undefined;
  for (const session of reviews) {
    const run = runs.find(item => item.sessionId === session.id);
    if (run && (run.status === 'returned' || !manual)) for (const id of session.skillReview!.runIds) covered.add(id);
    if (run?.status === 'queued' || run?.status === 'running') active = run;
  }
  const batch = manual ? source : source.filter(run => !covered.has(run.id) && run.evidence);
  const iterations = batch.reduce((sum, run) => (run.evidence?.skillManaged ? 0 : sum) +
    (run.evidence?.modelIterations ?? run.evidence?.toolIterations ?? 0), 0);
  const feedback = session.role === 'worker' && !batch.at(-1)?.evidence?.skillManaged
    && batch.some(run => run !== sourceRuns[0] || run.directives.length > 0);
  const threshold = !session.scheduledWorker && interval > 0 && iterations >= interval;
  return { active, ids: manual || feedback || threshold ? batch.map(run => run.id) : [] };
}

export class WorkSkillReviews {
  // Manual changes refresh live sessions. Automatic reviews are picked up on normal resource loads.
  revision = 0;
  readonly candidates: Candidates;
  private approvalRequired: boolean;
  constructor(private options: { dataDir: string; factory: ExecutionFactory; automaticSkillReviews?: boolean; skillInterval?: number; skillKeyEnv?: string; skillWriteApproval?: boolean; now?: () => number },
    private store: WorkStore, private queue: { ready(): boolean; busy(id: string): RunRecord | undefined; pump(): void; changed(): void }) {
    this.candidates = new Candidates(options.dataDir, [options.skillKeyEnv ?? 'MIKU_API_KEY'], manualChange => {
      if (manualChange) this.revision++;
      queue.changed();
    }, options.now);
    this.approvalRequired = options.skillWriteApproval ?? false;
  }

  get writeApproval() { return this.approvalRequired; }
  get library() { return this.candidates.library; }
  setWriteApproval(value: boolean) {
    if (value === this.approvalRequired) return;
    saveSkillWriteApproval(this.options.dataDir, value);
    this.approvalRequired = value;
    this.queue.changed();
  }

  prepare(session: SessionRecord, catalog: () => SkillResource[] | Promise<SkillResource[]>, active: () => boolean) {
    const source = session.skillReview;
    if (source) return this.toolsFor(source.sourceId, source.runIds, catalog, active, session.id);
  }
  toolsFor(id: string, runIds: string[], catalog: () => SkillResource[] | Promise<SkillResource[]>, active: () => boolean, reviewId?: string) {
    return new SkillReview(this.candidates.directory, catalog,
      () => active() && this.allowed(id), this.candidates, {sessionId: id, title: this.store.session(id).title, runIds}, reviewId, this.store.session(id).cwd, this.writeApproval);
  }
  list(forCompanion = false) {
    return this.candidates.list().filter(item => !forCompanion || item.sources.every(s => this.allowed(s.sessionId)));
  }
  diff(id: string, forCompanion = false) {
    const details = this.candidates.details(id);
    if (forCompanion && !details.sources.every(s => this.allowed(s.sessionId))) throw new Error('这项候选的来源不支持复盘');
    return details;
  }
  restore(name: string) {
    const skill = this.library.restore(name);
    this.revision++;
    return skill;
  }
  decide(id: string, action: 'approve' | 'reject' | 'undo', forCompanion = false) {
    return this.candidates.decide(id, action, () => {
      if (forCompanion) this.diff(id, true);
      if (action !== 'approve') return;
      const item = this.list().find(candidate => candidate.id === id);
      if (item && (item.status === 'pending' || item.status === 'applying') && item.files.some(path => {
        const rel = relative(this.candidates.directory, path);
        return !rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel);
      })) throw new Error('这个旧候选涉及用户的 Skill，不能启用，请新建一个 Skill。');
    });
  }

  allowed(id: string) {
    const session = this.store.session(id);
    return !session.skillReview && !session.ownTime && (session.role === 'worker' || session.role === 'user');
  }

  sources() {
    const recorded = new Set(this.store.runs().filter(r => deliveredWork(r) || r.status === 'queued').map(run => run.sessionId));
    return this.store.sessions().filter(s => this.allowed(s.id) && (recorded.has(s.id) || this.queue.busy(s.id)))
      .map(({id, title, cwd}) => ({id, title, cwd}));
  }

  status() {
    const runs = this.store.runs();
    return this.store.sessions().filter(s => s.skillReview && this.allowed(s.skillReview.sourceId)).reverse().map(s => {
      const run = runs.find(item => item.sessionId === s.id);
      return { id: s.id, sourceId: s.skillReview!.sourceId, title: this.store.session(s.skillReview!.sourceId).title,
        status: run?.status, result: run?.result, error: run?.error, notices: run?.notices, usage: run?.reviewUsage };
    });
  }

  request(id: string, manual = true, focus = '') {
    if (!this.queue.ready()) throw new Error('后台未就绪');
    if (!this.allowed(id)) {
      if (manual) throw new Error('请选择允许复盘的普通会话或 worker');
      return;
    }
    const busy = manual && (this.queue.busy(id) ?? this.store.reviewRecords(id).runs.find(r => r.sessionId === id && r.status === 'queued'));
    if (busy) {
      busy.requestedSkillReview = focus;
      this.store.saveRun(busy);
      return { sourceRunId: busy.id, status: 'after-turn' };
    }
    if (!manual && this.options.automaticSkillReviews === false) return;
    const source = this.store.session(id);
    const {sessions, runs} = this.store.reviewRecords(id);
    const { active, ids } = reviewBatch(source, sessions, runs, manual, this.options.skillInterval ?? 15);
    if (active) {
      const queued = this.store.session(active.sessionId);
      const coversRequest = queued.skillReview!.runIds.length === ids.length && queued.skillReview!.runIds.every((runId,i) => runId === ids[i]);
      if (manual && (!coversRequest || (focus && focus !== active.input))) {
        if (active.status !== 'queued' || (queued.ref && !coversRequest)) {
          const latest = runs.findLast(r => r.sessionId === id && r.status === 'returned');
          if (latest) this.store.saveRun({ ...latest, requestedSkillReview: focus });
          return { reviewId: active.sessionId, status: 'after-turn' };
        }
        this.store.transaction(() => {
          this.store.saveRun({ ...active, input: focus || active.input });
          this.store.saveSession({ ...queued, skillReview: { sourceId: id, runIds: ids } });
        });
        this.queue.changed();
      }
      return { reviewId: active.sessionId, status: active.status };
    }
    if (!ids.length) {
      if (manual) throw new Error('此会话还没有已完成的工作');
      return;
    }
    const interrupted = manual && !focus ? sessions.findLast(s => s.skillReview?.sourceId === id
      && s.skillReview.runIds.length === ids.length && s.skillReview.runIds.every((runId, i) => runId === ids[i])
      && runs.some(r => r.sessionId === s.id && ['failed','interrupted'].includes(r.status))) : undefined;
    const session: SessionRecord = { id: randomUUID(), role: 'worker', title: 'Skill 复盘', cwd: source.cwd, createdAt: new Date().toISOString(),
      model: source.model, thinking: source.thinking, ...(interrupted ?? {}), skillReview: interrupted?.skillReview ?? { sourceId: id, runIds: ids } };
    session.model ??= this.store.run(ids[ids.length - 1]!).evidence?.model;
    const previousRun = interrupted && runs.findLast(r => r.sessionId === interrupted.id);
    const run: RunRecord = { id: previousRun ? previousRun.id : randomUUID(), sessionId: session.id, input: focus.trim() || previousRun?.input || '', reviewUsage: previousRun?.reviewUsage,
      status: 'queued', source: 'review', startedAt: '', directives: [] };
    this.store.transaction(() => {
      this.store.saveSession(session); this.store.saveRun(run);
      for (const runId of session.skillReview!.runIds) {
        const reviewed = this.store.run(runId);
        if (reviewed.requestedSkillReview !== undefined) {
          delete reviewed.requestedSkillReview;
          this.store.saveRun(reviewed);
        }
      }
    });
    this.queue.changed();
    this.queue.pump();
    return { reviewId: session.id, status: this.store.run(run.id).status };
  }

  afterDelivery(id: string, automatic = true) {
    if (!this.allowed(id)) return;
    const {sessions, runs} = this.store.reviewRecords(id);
    const requested = runs.findLast(r => r.sessionId === id && r.status === 'returned' && r.requestedSkillReview !== undefined);
    if (requested && !this.queue.busy(id)) {
      // Another review may still be finishing. Its completion will reconsider this request.
      const { active, ids } = reviewBatch(this.store.session(id), sessions, runs, true, this.options.skillInterval ?? 15);
      if (!active && ids.length) this.request(id, true, requested.requestedSkillReview);
    } else if (automatic) this.request(id, false);
  }

  input(session: SessionRecord, focus: string) {
    const { sourceId, runIds } = session.skillReview!;
    const { ref, role } = this.store.session(sourceId);
    const end = this.store.run(runIds.at(-1)!).evidence?.end;
    if (!ref || !end) return { text: () => this.reviewFromRuns(session) };
    return { reviewSource: { ref, end }, text: () => [skillReviewPrompt, skillReviewToolNotice,
      role === 'worker' && skillReviewDelegationNote,
      focus && skillReviewFocus + '\n' + focus].filter(Boolean).join('\n\n') };
  }

  // A manual review can include turns without a Pi branch point.
  private async reviewFromRuns(session: SessionRecord) {
    const { sourceId, runIds } = session.skillReview!;
    const source = this.store.session(sourceId);
    const materials = [];
    for (const id of runIds) {
      const run = this.store.run(id);
      const range = run.evidence ?? (run.endedAt && { startedAt: run.startedAt, endedAt: run.endedAt });
      const trace = source.ref && range && this.options.factory.readEvidence
        ? await this.options.factory.readEvidence(source.ref, range) : undefined;
      materials.push(trace?.length ? { trace } : { input: run.input, corrections: run.directives, finalReply: run.result });
    }
    return JSON.stringify({ work: materials });
  }

}
