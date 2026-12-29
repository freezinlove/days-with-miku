import { existsSync } from 'node:fs';
import { parentPort, Worker, workerData } from 'node:worker_threads';
import type { ArcadeGame, FighterProgress } from './protocol.js';

export interface HandheldRound {
  game: ArcadeGame;
  seed: number;
  rounds: number;
  completed: number;
}

type Result = { score: number; floor?: number } & Partial<FighterProgress>;

// A short-lived thread per finished handheld session. No SDK, user profile,
// network client, window, sound device or database connection in this thread.
if (parentPort && workerData?.handheld) {
  const round: HandheldRound = workerData.handheld;
  const games = new URL('../web/games/', import.meta.url);
  const { play } = await import(new URL('handheld/play.js', games).href);
  // Durations of the six local recordings used by the runner's beat maps.
  const tracks = round.game === 'note-runner' ? [147.158,247.440,205.226,256.387,255.071,178.235]
    .map((seconds,i) => existsSync(new URL('music/note-runner/0'+(i+1)+'.mp3', games)) ? seconds : 0) : [];
  parentPort.postMessage(await play({ ...round, tracks }));
}

export class Handheld {
  private current?: Worker;

  run(handheld: HandheldRound): Promise<Result> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { handheld }, env: {}, execArgv: [] });
      this.current = worker;
      // A stuck game must not keep the desktop's score outbox blocked.
      const timeout = setTimeout(() => void worker.terminate(), 10_000);
      let result: Result | undefined;
      worker.once('message', message => { result = message; });
      worker.once('error', reject);
      worker.once('exit', code => {
        clearTimeout(timeout);
        if (this.current === worker) this.current = undefined;
        if (code === 0 && result) resolve(result);
        else reject(new Error('掌机对局未完成'));
      });
    });
  }

  close() { void this.current?.terminate(); }
}
