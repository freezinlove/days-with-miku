import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout } from 'node:timers/promises';
import type { ExecutionFactory, ExecutionSession, RunResult } from '../src/harness/index.js';

// Pi also discovers user-level resources such as ~/.agents/skills. Tests never see the real home.
process.env.HOME = mkdtempSync(join(tmpdir(), 'miku-test-home-'));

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
    tick(work: { backgroundTick(): void }, ms = 3000) { time += ms; work.backgroundTick(); },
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
        if (environment !== undefined) {
          this.environments.push({ id: options.id, text: environment });
          options.onEvent({type:'environment-saved'});
        }
        this.inputs.push({ id: options.id, text });
        if (options.workUpdate) return Promise.resolve({ text: '收到更新' });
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
