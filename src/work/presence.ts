import { forEachLocalDay, localDay as calendarDay } from '../local-date.js';
import type { PresenceState } from '../protocol.js';
import type { WorkStore } from './store.js';

const hour = 3_600_000;
interface SavedPresence {
  state: PresenceState;
  changedAt: number;
  lastHereAt?: number;
  lastHereDay?: number;
  lastTogetherAt?: number;
  togetherMs?: number;
  petAwayMs?: number;
  shareAfter?: number;
}

// Miku's daily activity opportunities still reset at 05:00.
export function localDay(at: number) {
  const date = new Date(at);
  if (date.getHours() < 5) date.setDate(date.getDate() - 1);
  return date.setHours(5, 0, 0, 0);
}

export class Presence {
  private saved: SavedPresence;
  private checkpoint?: number;

  constructor(private store: WorkStore, private startedAt: number, private random = Math.random) {
    const saved = this.saved = store.life<SavedPresence>('presence') ?? { state: 'away', changedAt: startedAt };
    if (saved.state !== 'away') { saved.state = 'away'; saved.changedAt = startedAt; }
    store.startCompanionTime(calendarDay(startedAt));
    this.save();
  }

  get here() { return this.saved.state === 'here'; }
  get petVisible() { return this.saved.state === 'pet'; }
  private get together() { return this.saved.state !== 'away'; }
  togetherMs(now: number) {
    const last = this.saved.lastTogetherAt;
    return last !== undefined && localDay(last) === localDay(now) ? this.saved.togetherMs ?? 0 : 0;
  }
  canShare(now: number) { return this.together && now >= (this.saved.shareAfter ?? 0); }
  get lastHereAt() { return this.saved.lastHereAt; }
  awayMs(now: number) { return this.together ? 0 : Math.max(0, now - (this.saved.lastTogetherAt ?? this.startedAt)); }

  // Include the live fraction of a minute without writing or advancing the clock on a read.
  history(from: string, through: string, now: number) {
    const result = this.store.companionTime(from, through);
    if (this.checkpoint !== undefined) forEachLocalDay(this.checkpoint, now, (day, ms) => {
      result.totalMs += ms;
      if (day >= from && day <= through) result.days[day] = (result.days[day] ?? 0) + ms;
    });
    return result;
  }

  private save() {
    const start = this.checkpoint, end = this.saved.lastTogetherAt;
    this.store.transaction(() => {
      if (start !== undefined && end !== undefined)
        forEachLocalDay(start, end, (day, ms) => this.store.addCompanionTime(day, ms));
      this.store.saveLife('presence', this.saved);
    });
    this.checkpoint = this.together ? end : undefined;
  }

  tick(now: number, flush = false) {
    if (!this.together) return;
    const start = this.saved.lastTogetherAt ?? now;
    const end = Math.max(now, start);
    this.saved.togetherMs = this.togetherMs(end) + end - Math.max(start, localDay(end));
    this.saved.lastTogetherAt = end;
    if (this.here) {
      this.saved.lastHereAt = end;
      this.saved.lastHereDay = localDay(end);
    } else {
      this.saved.petAwayMs = (this.saved.petAwayMs ?? 0) + (end - start);
    }
    if (flush || end - (this.checkpoint ?? start) >= 60_000) this.save();
  }

  report(state: PresenceState, now: number, restored = false) {
    this.tick(now);
    if (state === this.saved.state) return;
    const room = state === 'here';
    if (!this.together) {
      this.saved.togetherMs = this.togetherMs(now);
      this.saved.lastTogetherAt = now;
    }
    let greeting;
    if (this.here !== room) {
      const firstToday = localDay(now) !== this.saved.lastHereDay;
      const awayMs = Math.max(0, now - (this.saved.lastHereAt ?? this.startedAt));
      if (room && (firstToday || awayMs >= 3 * hour))
        greeting = { awayMs, firstToday, petMs: this.saved.petAwayMs ?? 0 };
      if (room && (!restored || this.saved.shareAfter === undefined))
        this.saved.shareAfter = now + (5 + 5 * this.random()) * 60_000;
      this.saved.lastHereAt = now;
      this.saved.lastHereDay = localDay(now);
      this.saved.petAwayMs = 0;
    }
    this.saved.state = state;
    this.saved.changedAt = now;
    this.save();
    return greeting;
  }
}
