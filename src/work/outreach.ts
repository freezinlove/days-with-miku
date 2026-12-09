import { isAbsolute, relative, sep } from 'node:path';
import type { ItemProject, PendingItem } from '../companion/index.js';
import { isStudioProject } from './own-time.js';
import type { RunRecord } from './types.js';
import type { WorkStore } from './store.js';

const minute = 60_000;
const expiry = 3 * 24 * 60 * minute;
// Already-mentioned items from older releases are also told.
type StoredProject = Omit<ItemProject, 'told'>;
type ItemInput = Exclude<PendingItem, { kind: 'own-time' }> |
  (Omit<Extract<PendingItem, { kind: 'own-time' }>, 'projects'> & { projects?: StoredProject[] });
type OmitDate<T> = T extends { at: Date } ? Omit<T, 'at'> & { at: number } : never;
type StoredItem = OmitDate<ItemInput> & { id: string; told?: boolean; mentioned?: boolean };
const toldProjectsKey = 'told-projects';

interface Timing {
  proactiveAt: number;
  musing: number;
  outreachAt?: number;
  outreachGap?: number;
  unanswered: number;
  awaitingAt?: number;
  counted?: boolean;
}

/** The one outreach opportunity implied by persisted messages, pending items and the clock. */
export class Outreach {
  private timing: Timing;
  constructor(private store: WorkStore, now: number, private random: () => number, history?: { proactiveAt?: number; outreachAt?: number; awaitingAt?: number }) {
    const saved = store.life<Timing>('outreach');
    this.timing = {
      proactiveAt: saved?.proactiveAt ?? history?.proactiveAt ?? now,
      musing: saved?.musing ?? this.draw(45, 90),
      outreachAt: saved?.outreachAt ?? history?.outreachAt,
      outreachGap: saved?.outreachGap,
      unanswered: saved?.unanswered ?? 0,
      awaitingAt: saved ? saved.awaitingAt : history?.awaitingAt,
      counted: saved?.counted,
    };
    if (this.timing.outreachAt !== undefined) this.timing.outreachGap ??= this.draw(25, 35);
    this.save();
  }

  private draw(lo: number, hi: number) { return (lo + (hi - lo) * this.random()) * minute; }
  private save() { this.store.saveLife('outreach', this.timing); }
  private get prospectiveUnanswered() {
    return this.timing.unanswered + Number(this.timing.awaitingAt !== undefined && !this.timing.counted);
  }

  userMessage(now: number) {
    const at = this.timing.awaitingAt;
    if (at === undefined && !this.timing.unanswered) return;
    this.timing.unanswered = 0;
    delete this.timing.awaitingAt;
    delete this.timing.counted;
    this.save();
    if (at !== undefined && now - at >= 10 * minute) return now - at;
  }

  eligible(now: number, hasNew: boolean) {
    const delay = (ms: number) => Math.min(ms * 2 ** this.prospectiveUnanswered, 240 * minute);
    if (hasNew) return this.timing.outreachAt === undefined || now >= this.timing.outreachAt + delay(this.timing.outreachGap!);
    return now >= this.timing.proactiveAt + delay(this.timing.musing);
  }

  unanswered(now: number) {
    const count = this.prospectiveUnanswered;
    if (count && this.timing.awaitingAt !== undefined) return { count, sinceMs: now - this.timing.awaitingAt };
  }

  attempt() {
    if (this.timing.awaitingAt === undefined || this.timing.counted) return;
    this.timing.unanswered++;
    this.timing.counted = true;
    this.save();
  }

  finished(now: number, awaitingReply: boolean, outreach: boolean) {
    if (outreach) {
      this.timing.outreachAt = now;
      this.timing.outreachGap = this.draw(25, 35);
    }
    this.timing.proactiveAt = now;
    this.timing.musing = this.draw(45, 90);
    if (awaitingReply) {
      this.timing.awaitingAt = now;
      this.timing.counted = false;
    }
    this.save();
  }

  add(id: string, item: ItemInput) {
    if (item.kind === 'arcade') {
      for (const old of this.store.pendingItems<StoredItem>()) {
        if (!old.told && !old.mentioned && old.kind === 'arcade' &&
            (old.game === undefined ? old.gameName === item.gameName : old.game === item.game)) this.store.deletePendingItem(old.id);
      }
    }
    const at = item.at.getTime();
    this.store.savePendingItem((item.kind === 'own-time'
      ? { ...item, projects: item.projects?.map(({ name, created }) => ({ name, created })), id, at }
      : { ...item, id, at }) satisfies StoredItem);
  }
  next(now: number): { id: string; item: PendingItem } | undefined {
    this.store.prunePendingItems(now - expiry);
    const item = this.store.pendingItems<StoredItem>().sort((a, b) => a.at - b.at).find(item => !item.told && !item.mentioned);
    if (!item) return;
    const at = new Date(item.at);
    if (item.kind === 'arcade') return { id: item.id, item: { ...item, at } };
    const told = this.toldProjects();
    return { id: item.id, item: { ...item, at, projects: item.projects?.map(project => ({ ...project, told: Object.hasOwn(told, project.name) })) } };
  }

  // The caller saves the outreach run, the item mark and the project names in one transaction.
  tell(id: string, at: number) {
    const item = this.store.pendingItem<StoredItem>(id);
    if (!item || item.told || item.mentioned) return;
    this.store.tellPendingItem(id);
    if (item.kind === 'own-time' && item.projects?.length) {
      const told = this.toldProjects();
      for (const { name } of item.projects) told[name] ??= at;
      this.store.saveLife(toldProjectsKey, told);
    }
  }

  private toldProjects(): Record<string, number> {
    return Object.assign(Object.create(null), this.store.life(toldProjectsKey));
  }

  backfillProjects(studio: string, history: RunRecord[]) {
    if (this.store.life('told-projects-backfilled')) return;
    const items = this.store.pendingItems<StoredItem>().filter(item => item.kind === 'own-time' && (item.told || item.mentioned));
    const files = new Map(items.length ? this.store.ownTimeRuns().map(run => [run.id, run.files]) : []);
    const toldAt = new Map<string, number>();
    for (const run of history) if (run.status === 'returned' && run.pendingItemId && run.endedAt) {
      const at = Date.parse(run.endedAt);
      if (Number.isFinite(at) && !toldAt.has(run.pendingItemId)) toldAt.set(run.pendingItemId, at);
    }
    const told = this.toldProjects();
    for (const item of items) {
      const at = toldAt.get(item.id) ?? item.at;
      for (const file of files.get(item.id) ?? []) {
        if (!isAbsolute(file)) continue;
        const path = relative(studio, file);
        const [name, ...rest] = path.split(sep);
        if (isAbsolute(path) || !name || name === '..' || !rest.length || !isStudioProject(name)) continue;
        told[name] = Math.min(told[name] ?? at, at);
      }
    }
    this.store.transaction(() => {
      this.store.saveLife(toldProjectsKey, told);
      this.store.saveLife('told-projects-backfilled', true);
    });
  }
}
