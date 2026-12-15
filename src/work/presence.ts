import type { PresenceState } from '../protocol.js';
import type { WorkStore } from './store.js';

const hour = 3_600_000;
interface SavedPresence { state: PresenceState; lastHereAt?: number; changedAt: number; lastHereDay?: number; togetherMs?: number; shareAfter?: number }
export function localDay(at: number) {
  const date = new Date(at);
  if (date.getHours() < 5) date.setDate(date.getDate() - 1);
  return date.setHours(5, 0, 0, 0);
}

export class Presence {
  here = false;
  private saved: SavedPresence;
  private lastSaved?: SavedPresence;
  constructor(private store: WorkStore, private startedAt: number, private random = Math.random) {
    this.saved = store.life<SavedPresence>('presence') ?? { state: 'away', changedAt: startedAt };
    if (this.saved.state !== 'away') this.saved = { ...this.saved, state: 'away', changedAt: startedAt };
    this.save();
  }

  togetherMs(now: number) { return this.saved.lastHereDay === localDay(now) ? this.saved.togetherMs ?? 0 : 0; }
  canShare(now: number) { return this.here && now >= (this.saved.shareAfter ?? 0); }
  get lastHereAt() { return this.saved.lastHereAt; }
  awayMs(now: number) { return this.here ? 0 : Math.max(0, now - (this.saved.lastHereAt ?? this.startedAt)); }

  private save() {
    this.store.saveLife('presence', this.saved);
    this.lastSaved = { ...this.saved };
  }

  tick(now: number, flush = false) {
    if (!this.here) return;
    const day = localDay(now);
    const start = Math.max(this.saved.lastHereAt ?? now, day);
    const elapsed = Math.max(0, now - start);
    this.saved.togetherMs = (this.saved.lastHereDay === day ? this.saved.togetherMs ?? 0 : 0) + elapsed;
    this.saved.lastHereAt = Math.max(now, start);
    this.saved.lastHereDay = day;
    // While here, the last-seen time is only needed after a crash: once a minute is enough.
    if (flush || now - (this.lastSaved?.lastHereAt ?? -Infinity) >= 60_000) this.save();
  }

  report(state: PresenceState, now: number, restored = false) {
    if (this.here === (state === 'here')) { this.tick(now); return; }
    if (this.here) this.tick(now);
    const awayMs = this.awayMs(now);
    const firstToday = localDay(now) !== this.saved.lastHereDay;
    if (state === 'here') {
      if (firstToday) this.saved.togetherMs = 0;
      if (!restored || this.saved.shareAfter === undefined) this.saved.shareAfter = now + (5 + 5 * this.random()) * 60_000;
    }
    this.saved.changedAt = now;
    this.saved.state = state;
    this.here = state === 'here';
    this.saved.lastHereAt = now;
    this.saved.lastHereDay = localDay(now);
    this.save();
    if (this.here && (firstToday || awayMs >= 3 * hour)) return { awayMs, firstToday };
  }
}
