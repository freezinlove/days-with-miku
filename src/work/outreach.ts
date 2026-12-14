import type { ItemProject, PendingItem } from '../companion/index.js';
import type { Arcade } from '../arcade.js';
import type { WorkStore } from './store.js';

const minute = 60_000;
const expiry = 3 * 24 * 60 * minute;
const leadWait = 15_000;
const leadWindow = leadWait + minute;
type StoredProject = Omit<ItemProject, 'told'>;
type ItemInput = Exclude<PendingItem, { kind: 'own-time' }> |
  (Omit<Extract<PendingItem, { kind: 'own-time' }>, 'projects'> & { projects?: StoredProject[] });
type OmitDate<T> = T extends { at: Date } ? Omit<T, 'at'> & { at: number } : never;
type StoredItem = OmitDate<ItemInput> & { id: string; told?: boolean; attempted?: boolean };
const toldProjectsKey = 'told-projects';

function isPendingScore(item: StoredItem): item is Extract<StoredItem, { kind: 'arcade' }> & { told?: false } {
  return !item.told && item.kind === 'arcade';
}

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
  // Avoid looking up scores on every background tick when no lead could still be timely.
  private arcadeUntil: number;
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
    this.arcadeUntil = Math.max(0, ...this.store.pendingItems<StoredItem>().filter(isPendingScore)
      .filter(item => item.who !== item.beaten.holder).map(item => item.at + leadWindow));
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
        if (old.told || old.kind !== 'arcade' ||
            (old.game === undefined ? old.gameName !== item.gameName : old.game !== item.game)) continue;
        // A personal best updates the live board without restarting an earlier lead.
        if (old.who !== old.beaten.holder && item.who === item.beaten.holder) return;
        this.store.deletePendingItem(old.id);
      }
    }
    const at = item.at.getTime();
    if (item.kind === 'arcade' && item.who !== item.beaten.holder) this.arcadeUntil = at + leadWindow;
    this.store.savePendingItem((item.kind === 'own-time'
      ? { ...item, projects: item.projects?.map(({ name, created }) => ({ name, created })), id, at }
      : { ...item, id, at }) satisfies StoredItem);
  }

  scores(arcade: Arcade) {
    return this.store.pendingItems<StoredItem>().filter(isPendingScore).flatMap(record => {
      const item = arcade.standings({ ...record, at: new Date(record.at) });
      return item ? [{ id: record.id, attempted: record.attempted, item }] : [];
    });
  }

  // Reserve the first 15s for the user. After the following minute only user chat sees the score.
  arcade(now: number, arcade: Arcade, openingId?: string) {
    if (now >= this.arcadeUntil) return;
    const lead = this.scores(arcade).find(({id, item, attempted}) => (openingId ? id === openingId : !attempted) && item.who !== item.beaten.holder &&
      now < item.at.getTime() + leadWindow && item.you &&
      (item.who === 'user' ? item.you.score > item.her.score : item.her.score > item.you.score));
    if (lead) return { ...lead, ready: now >= lead.item.at.getTime() + leadWait };
  }

  // Save with the start of the turn. A stop or failure must not start another attempt next tick.
  attemptArcade(id: string) {
    const item = this.store.pendingItem<StoredItem>(id);
    if (item) this.store.savePendingItem({ ...item, attempted: true });
  }

  next(now: number) {
    let item: Extract<StoredItem, {kind: 'own-time'}> | undefined;
    for (const entry of this.store.pendingItems<StoredItem>()) {
      if (isPendingScore(entry)) continue;
      if (entry.at <= now - expiry) this.store.deletePendingItem(entry.id);
      else if (entry.kind === 'own-time' && !entry.told && (!item || entry.at < item.at)) item = entry;
    }
    if (!item) return;
    const at = new Date(item.at);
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
