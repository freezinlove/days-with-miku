import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout } from 'node:timers/promises';
import type { ExecutionFactory, ExecutionSession, RunResult } from '../src/harness/index.js';
import { Snapshots } from '../src/workspace/snapshots.js';
import { WorkspaceStore, type WorkspaceRecord } from '../src/workspace/store.js';

// Pi also discovers user-level resources such as ~/.agents/skills. Tests never see the real home.
process.env.HOME = mkdtempSync(join(tmpdir(), 'miku-test-home-'));

// Seed the old on-disk format directly. Production no longer creates copies.
export async function legacyWorkspace(dataDir: string, source: string, title = 'legacy'): Promise<WorkspaceRecord> {
  const id = randomUUID(), baselineId = randomUUID(), createdAt = new Date().toISOString();
  const cwd = join(dataDir, 'workspaces', id);
  mkdirSync(cwd, { recursive: true });
  const files = await new Snapshots(dataDir).capture(source);
  for (const name of Object.keys(files)) {
    mkdirSync(dirname(join(cwd, name)), { recursive: true });
    copyFileSync(join(source, name), join(cwd, name));
  }
  const workspace: WorkspaceRecord = { id, title, source, cwd, kind: 'copy', status: 'ready', baselineId, createdAt };
  const store = new WorkspaceStore(join(dataDir, 'work.sqlite'));
  try { store.saveRevision({ id: baselineId, workspaceId: id, createdAt, files }); store.saveWorkspace(workspace); }
  finally { store.close(); }
  return workspace;
}

export function temporary() {
  // Windows runners can supply TEMP as an 8.3 alias. Use the same path as fs.promises.realpath.
  const parent = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(parent, 'miku-test-'));
  const dir = (name: string) => { const path = join(root, name); mkdirSync(path, { recursive: true }); return path; };
  return { root, dir, cleanup: () => {
    assert.equal(dirname(realpathSync.native(root)), parent);
    assert.ok(basename(root).startsWith('miku-test-'));
    // Windows releases a child process's file handles a moment after it exits.
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } };
}

export async function until(predicate: () => boolean, timeout = 5000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('等待检查条件超时');
    await setTimeout(5);
  }
}

export function workClock() {
  let time = Date.now();
  return {
    now: () => time,
    tick(work: { backgroundTick(): void }, ms = 2000) { time += ms; work.backgroundTick(); },
  };
}

export class ControlledFactory implements ExecutionFactory {
  readSteps?: ExecutionFactory['readSteps'];
  close(): void {}
  readonly opened: Parameters<ExecutionFactory['open']>[0][] = [];
  readonly inputs: { id: string; text: string }[] = [];
  readonly environments: { id: string; text: string }[] = [];
  readonly steering: { id: string; text: string }[] = [];
  readonly pending = new Map<string, { resolve: (value: RunResult) => void; reject: (error: Error) => void }>();

  async open(options: Parameters<ExecutionFactory['open']>[0]): Promise<ExecutionSession> {
    this.opened.push(options);
    return {
      ref: options.ref ?? `controlled:${options.id}`,
      run: (text, _attachments, environment) => {
        if (environment !== undefined) this.environments.push({ id: options.id, text: environment });
        this.inputs.push({ id: options.id, text });
        if (text.startsWith('工作有更新：')) return Promise.resolve({ text: '收到更新' });
        return new Promise<RunResult>((resolve, reject) => this.pending.set(options.id, { resolve, reject }));
      },
      steer: async text => { if (!this.pending.has(options.id)) return false; this.steering.push({ id: options.id, text }); return true; },
      abort: async () => { this.pending.get(options.id)?.reject(new Error('aborted')); this.pending.delete(options.id); },
      dispose: () => {},
    };
  }

  finish(id: string, text = 'controlled result'): void {
    assert.ok(this.pending.has(id));
    this.pending.get(id)!.resolve({ text }); this.pending.delete(id);
  }

  async readHistory(ref: string): Promise<string> { return `controlled history ${ref}`; }
}
