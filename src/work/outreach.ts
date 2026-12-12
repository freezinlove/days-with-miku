import type { ItemProject, PendingItem } from '../companion/index.js';
import type { WorkStore } from './store.js';

const minute = 60_000;
const expiry = 3 * 24 * 60 * minute;
type StoredProject = Omit<ItemProject, 'told'>;
type ItemInput = Exclude<PendingItem, { kind: 'own-time' }> |
  (Omit<Extract<PendingItem, { kind: 'own-time' }>, 'projects'> & { projects?: StoredProject[] });
type OmitDate<T> = T extends { at: Date } ? Omit<T, 'at'> & { at: number } : never;
type StoredItem = OmitDate<ItemInput> & { id: string; told?: boolean };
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

  // Save alongside the run. Publish the new timing only after the caller commits.
  saveUserMessage(now: number) {
    const at = this.timing.awaitingAt;
    if (at === undefined && !this.timing.unanswered) return;
    const next = { ...this.timing, unanswered: 0, awaitingAt: undefined, counted: undefined };
    this.store.saveLife('outreach', next);
    return () => {
      this.timing = next;
      if (at !== undefined && now - at >= 10 * minute) return now - at;
    };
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
        if (!old.told && old.kind === 'arcade' &&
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
    const item = this.store.pendingItems<StoredItem>().sort((a, b) => a.at - b.at).find(item => !item.told);
    if (!item) return;
    const at = new Date(item.at);
    if (item.kind === 'arcade') return { id: item.id, item: { ...item, at } };
    const told = this.toldProjects();
    return { id: item.id, item: { ...item, at, projects: item.projects?.map(project => ({ ...project, told: Object.hasOwn(told, project.name) })) } };
  }

  // The caller saves the outreach run, the item mark and the project names in one transaction.
  tell(id: string, at: number) {
    const item = this.store.pendingItem<StoredItem>(id);
    if (!item || item.told) return;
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
}
