import { isAbsolute, resolve } from 'node:path';
import type { PendingItem } from '../companion/index.js';
import type { WorkStore } from './store.js';

const minute = 60_000;
const expiry = 3 * 24 * 60 * minute;
type StoredItem = OmitDate<PendingItem> & { id: string; offered?: boolean; mentioned?: boolean };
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

function fileKey(link: string) {
  const path = link.replace(/[\\/]/g, '/');
  if (!isAbsolute(path)) return;
  const key = resolve(path).replaceAll('\\', '/');
  return process.platform === 'win32' ? key.toLowerCase() : key;
}

function targets(text: string) {
  const links = new Set<string>();
  for (const match of text.matchAll(/\]\(\s*(?:<([^>\r\n]+)>|((?:\\[()]|[^\s()]|\([^()\s]*\))+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g)) {
    const url = (match[1] ?? match[2]!).replace(/\\([()])/g, '$1');
    let decoded = url;
    try { decoded = decodeURIComponent(url); } catch { /* literal percent in a file name */ }
    links.add(fileKey(decoded) ?? decoded);
    const literalPath = fileKey(url);
    if (literalPath) links.add(literalPath);
  }
  return links;
}

/** The one outreach opportunity implied by persisted messages, pending items and the clock. */
export class Outreach {
  private timing: Timing;
  constructor(private store: WorkStore, now: number, private random: () => number, history?: { proactiveAt?: number; reportAt?: number; awaitingAt?: number }) {
    const gapAt = Math.max(history?.proactiveAt ?? -Infinity, history?.reportAt ?? -Infinity);
    this.timing = store.life<Timing>('outreach') ?? {
      proactiveAt: history?.proactiveAt ?? now, musing: this.draw(45, 90),
      gapAt: Number.isFinite(gapAt) ? gapAt : now, gap: Number.isFinite(gapAt) ? this.draw(20, 30) : 0,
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
    const delay = (ms: number) => Math.min(ms * 2 ** Math.min(4, this.prospectiveUnanswered), 240 * minute);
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
    this.timing.gap = this.draw(20, 30);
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
    this.store.savePendingItem({ ...item, id, at: item.at.getTime() } satisfies StoredItem);
  }
  private pending(now: number) {
    this.store.prunePendingItems(now - expiry);
    return this.store.pendingItems<StoredItem>().filter(item => !item.mentioned);
  }
  items(now: number): PendingItem[] {
    return this.pending(now).map(item => ({ ...item, at: new Date(item.at) }));
  }
  hasNew(now: number, candidates: readonly { id: string }[]) {
    return this.pending(now).some(item => !item.offered) || candidates.some(({ id }) => !this.store.life('offered-skill:' + id));
  }
  offer(now: number, candidates: readonly { id: string }[]) {
    for (const item of this.pending(now)) if (!item.offered) this.store.savePendingItem({ ...item, offered: true });
    for (const { id } of candidates) this.store.saveLife('offered-skill:' + id, true);
  }
  mention(now: number, reply: string) {
    const links = targets(reply);
    if (!links.size) return;
    for (const item of this.pending(now)) {
      if (item.kind === 'arcade' ? links.has(item.link) : item.links.some(path => links.has(fileKey(path) ?? path))) {
        this.store.savePendingItem({ ...item, mentioned: true });
      }
    }
  }
}
