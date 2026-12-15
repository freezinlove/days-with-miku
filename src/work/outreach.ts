import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { ItemProject, PendingItem } from '../companion/index.js';
import type { Arcade } from '../arcade.js';
import type { WorkStore } from './store.js';

const minute = 60_000;
const expiry = 3 * 24 * 60 * minute;
const leadWait = 15_000;
const leadWindow = leadWait + minute;
type StoredProject = Pick<ItemProject, 'name' | 'created'>;
type ItemInput = Exclude<PendingItem, { kind: 'own-time' }> |
  (Omit<Extract<PendingItem, { kind: 'own-time' }>, 'projects'> & { projects?: StoredProject[] });
type OmitDate<T> = T extends { at: Date } ? Omit<T, 'at'> & { at: number } : never;
type StoredItem = OmitDate<ItemInput> & { id: string; told?: boolean; attempted?: boolean; handled?: string[] };
type Note = Extract<StoredItem, { kind: 'own-time' }>;
export interface Share {
  id: string;
  ids: string[];
  project?: string;
  item: Extract<PendingItem, { kind: 'own-time' }>;
}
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
      unanswered: saved?.unanswered ?? Number(history?.awaitingAt !== undefined),
      awaitingAt: saved ? saved.awaitingAt : history?.awaitingAt,
    };
    if (this.timing.outreachAt !== undefined) this.timing.outreachGap ??= this.draw(25, 35);
    this.arcadeUntil = Math.max(0, ...this.store.pendingItems<StoredItem>().filter(isPendingScore)
      .filter(item => item.who !== item.beaten.holder).map(item => item.at + leadWindow));
    this.save();
  }

  private draw(lo: number, hi: number) { return (lo + (hi - lo) * this.random()) * minute; }
  private save() { this.store.saveLife('outreach', this.timing); }

  // Save alongside the run. Publish the new timing only after the caller commits.
  saveUserMessage(now?: number) {
    const at = this.timing.awaitingAt;
    if (at === undefined && !this.timing.unanswered) return;
    const next = { ...this.timing, unanswered: 0, awaitingAt: undefined };
    this.store.saveLife('outreach', next);
    return () => {
      this.timing = next;
      if (now !== undefined && at !== undefined && now - at >= 10 * minute) return now - at;
    };
  }

  eligible(now: number, hasNew: boolean) {
    const delay = (ms: number) => Math.min(ms * 2 ** this.timing.unanswered, 240 * minute);
    if (hasNew) return this.timing.outreachAt === undefined || now >= this.timing.outreachAt + delay(this.timing.outreachGap!);
    return this.timing.unanswered < 2 && now >= this.timing.proactiveAt + delay(this.timing.musing);
  }

  unanswered(now: number) {
    const count = this.timing.unanswered;
    if (count && this.timing.awaitingAt !== undefined) return { count, sinceMs: now - this.timing.awaitingAt };
  }

  resetUnanswered() {
    this.saveUserMessage()?.();
  }

  finished(now: number, awaitingReply: boolean, outreach: boolean) {
    if (outreach) {
      this.timing.outreachAt = now;
      this.timing.outreachGap = this.draw(25, 35);
    }
    this.timing.proactiveAt = now;
    this.timing.musing = this.draw(45, 90);
    if (awaitingReply && outreach) {
      this.timing.unanswered++;
      this.timing.awaitingAt = now;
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

  // Group only the selected project's pending notes. A single night can cover two
  // projects, and another note can arrive while the model is already speaking.
  next(now: number): Share | undefined {
    const notes: Note[] = [];
    for (const entry of this.store.pendingItems<StoredItem>()) {
      if (isPendingScore(entry)) continue;
      if (entry.at <= now - expiry) this.store.deletePendingItem(entry.id);
      else if (entry.kind === 'own-time' && !entry.told) notes.push(entry);
    }
    notes.sort((a, b) => a.at - b.at);
    const first = notes[0];
    if (!first) return;
    const project = first.projects?.find(p => !first.handled?.includes(p.name));
    const group = project ? notes.filter(n => !n.handled?.includes(project.name) &&
      n.projects?.some(p => p.name === project.name)) : [first];
    const last = group.at(-1)!;
    const previous = group.slice(0, -1).map(n => ({ at: new Date(n.at), summary: n.summary }));
    const mentioned = project && this.toldProjects()[project.name];
    return { id: first.id, ids: group.map(n => n.id), project: project?.name, item: {
      kind: 'own-time', at: new Date(last.at), summary: last.summary, previous,
      projects: project ? [{ ...project, ...(mentioned !== undefined && { lastMention: new Date(mentioned) }) }] : [],
    } };
  }

  private consume(note: Note, names: Set<string>) {
    if (!note.projects) return;
    const shown = note.projects.filter(p => names.has(p.name) && !note.handled?.includes(p.name));
    if (!shown.length) return;
    const handled = [...(note.handled ?? []), ...shown.map(p => p.name)];
    if (note.projects.every(p => handled.includes(p.name))) this.store.tellPendingItem(note.id);
    else this.store.savePendingItem({ ...note, handled });
  }

  // A silent turn retires this opportunity without claiming the user saw a project.
  finishShare(share: Share) {
    if (!share.project) return this.store.tellPendingItem(share.id);
    const names = new Set([share.project]);
    for (const id of share.ids) {
      const note = this.store.pendingItem<Note>(id);
      if (note && !note.told) this.consume(note, names);
    }
  }

  // Only explicit local links and delivered files are evidence of showing a project.
  shown(studio: string, text: string, files: string[], startedAt: number, now: number) {
    const names = new Set<string>();
    const add = (file: string) => {
      const path = relative(studio, resolve(studio, '..', file));
      const [name, ...rest] = path.split(sep);
      if (!isAbsolute(path) && name && rest.length && !['..', 'reading', 'log'].includes(name)) names.add(name);
    };
    for (const match of text.matchAll(/\[[^\]\n]*\]\((?:<([^>\n]+)>|([^()\n]+))\)/g)) {
      const path = (match[1] ?? match[2]!).trim();
      if (isAbsolute(path) || /^(?:\.\/)?studio\//.test(path)) add(path);
    }
    for (const file of files) add(file);
    if (!names.size) return;
    const told = this.toldProjects();
    for (const name of names) told[name] = now;
    this.store.saveLife(toldProjectsKey, told);
    for (const note of this.store.pendingItems<StoredItem>()) {
      if (note.kind === 'own-time' && !note.told && note.at <= startedAt) this.consume(note, names);
    }
  }

  private toldProjects(): Record<string, number> {
    return Object.assign(Object.create(null), this.store.life(toldProjectsKey));
  }
}
