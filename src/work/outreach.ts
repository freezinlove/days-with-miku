import type { PendingItem } from '../companion/index.js';
import type { WorkStore } from './store.js';

const minute = 60_000;
const expiry = 3 * 24 * 60 * minute;
// Already-mentioned items from older releases are also told.
type StoredItem = OmitDate<PendingItem> & { id: string; told?: boolean; mentioned?: boolean };
type OmitDate<T> = T extends { at: Date } ? Omit<T, 'at'> & { at: number } : never;

interface Timing {
  proactiveAt: number;
  musing: number;
  gapAt: number;
  gap: number;
  unanswered: number;
  awaitingAt?: number;
  counted?: boolean;
}

/** The one outreach opportunity implied by persisted messages, pending items and the clock. */
export class Outreach {
  private timing: Timing;
  constructor(private store: WorkStore, now: number, private random: () => number, history?: { proactiveAt?: number; reportAt?: number; awaitingAt?: number }) {
    const gapAt = Math.max(history?.proactiveAt ?? -Infinity, history?.reportAt ?? -Infinity);
    this.timing = store.life<Timing>('outreach') ?? {
      proactiveAt: history?.proactiveAt ?? now, musing: this.draw(45, 90),
      gapAt: Number.isFinite(gapAt) ? gapAt : now, gap: Number.isFinite(gapAt) ? this.draw(5, 15) : 0,
      unanswered: 0, awaitingAt: history?.awaitingAt,
    };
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
    return now >= this.timing.gapAt + delay(this.timing.gap)
      && (hasNew || now >= this.timing.proactiveAt + delay(this.timing.musing));
  }

  unanswered(now: number) {
    const count = this.prospectiveUnanswered;
    if (count && this.timing.awaitingAt !== undefined) return { count, sinceMs: now - this.timing.awaitingAt };
  }

  attempt(countUnanswered: boolean) {
    if (!countUnanswered || this.timing.awaitingAt === undefined || this.timing.counted) return;
    this.timing.unanswered++;
    this.timing.counted = true;
    this.save();
  }

  finished(now: number, kind: 'contact' | 'focus' | 'report' | 'silent') {
    this.timing.gapAt = now;
    this.timing.gap = this.draw(5, 15);
    if (kind !== 'report') {
      this.timing.proactiveAt = now;
      this.timing.musing = this.draw(45, 90);
    }
    if (kind === 'contact') {
      this.timing.awaitingAt = now;
      this.timing.counted = false;
    }
    this.save();
  }

  add(id: string, item: PendingItem) {
    if (item.kind === 'arcade') {
      for (const old of this.store.pendingItems<StoredItem>()) {
        if (!old.told && !old.mentioned && old.kind === 'arcade' &&
            (old.game === undefined ? old.gameName === item.gameName : old.game === item.game)) this.store.deletePendingItem(old.id);
      }
    }
    this.store.savePendingItem({ ...item, id, at: item.at.getTime() } satisfies StoredItem);
  }
  next(now: number): { id: string; item: PendingItem } | undefined {
    this.store.prunePendingItems(now - expiry);
    const item = this.store.pendingItems<StoredItem>().sort((a, b) => a.at - b.at).find(item => !item.told && !item.mentioned);
    if (item) return { id: item.id, item: { ...item, at: new Date(item.at) } as PendingItem };
  }
  tell(id: string) { this.store.tellPendingItem(id); }
}
