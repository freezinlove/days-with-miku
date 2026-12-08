import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Arcade } from '../src/arcade.js';
import { companionTools, loadCompanionPrompt } from '../src/companion/index.js';
import { loadConfig } from '../src/config.js';
import type { ExecutionFactory, RunResult } from '../src/harness/index.js';
import { Pomodoro, type PomodoroTransition } from '../src/pomodoro.js';
import type { PomodoroPhase, PresenceState } from '../src/protocol.js';
import { WorkService, type RunRecord } from '../src/work/index.js';
import { temporary } from './helpers.js';

const second = 1_000, minute = 60 * second, hour = 60 * minute;
function local(time: string) {
  const [h, m, s] = time.split(':').map(Number) as [number, number, number?];
  return +new Date(2026, 11, h < 8 ? 9 : 8, h, m, s ?? 0);
}
const start = local('08:00'), midnight = local('00:00');
const kinds = ['user', 'reply', 'musing', 'items', 'greeting', 'focus-start', 'focus-rest', 'focus-end',
  'worker-report', 'own-start', 'own-end', 'here', 'away', 'pomodoro'] as const;
type Kind = typeof kinds[number];
type Entry = { at: number; kind: Kind; detail: string };
type Turn = { run: RunRecord; at: number; presence: PresenceState; phase?: PomodoroPhase; input?: string; role?: string; offered: string[] };
type OwnTurn = { entry: Entry; duringMain: boolean; workers: number; phase?: PomodoroPhase; end?: number; summary?: string };

function stamp(at: number) {
  const d = new Date(at), pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${[d.getHours(), d.getMinutes(), d.getSeconds()].map(pad).join(':')}`;
}

function seededRandom() {
  let seed = 7128;
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

function unanswered(input: string) {
  // The first miss is worded in the singular, not written as a number.
  const count = input.match(/已经连续 (\d+) 次/);
  return count ? Number(count[1]) : Number(input.includes('对方还没回，窗口一直开着'));
}

function day(id: string, random = seededRandom()) {
  const tmp = temporary(), project = tmp.dir('project'), config = loadConfig(tmp.dir('state'));
  const entries: Entry[] = [], faults: string[] = [], own: OwnTurn[] = [], moves: (PomodoroTransition & { at: number })[] = [];
  const turns = new Map<string, Turn>(), workers = new Map<string, RunRecord>(), completedWorkers: RunRecord[] = [];
  const workerReplies = new Map<string, (text: string) => void>();
  let now = start, presence: PresenceState = 'away', phase: PomodoroPhase | undefined;
  let liveMain: Turn | undefined, liveOwn: OwnTurn | undefined;
  function add(kind: Kind, detail: string) {
    const entry = { at: now, kind, detail };
    entries.push(entry);
    return entry;
  }
  const factory: ExecutionFactory = {
    async open(options) {
      return {
        ref: options.ref ?? 'day:' + options.id,
        async run(input) {
          if (options.memoryReview) return { text: '回顾好了' };
          if (options.ownTime) {
            assert.ok(liveOwn, 'own-time model started without a running activity');
            const mood = input.split('\n\n')[1] ?? '';
            liveOwn.entry.detail = mood.includes('逛逛') ? 'surf' : mood.includes('打磨') ? 'polish' : mood.includes('开个新的') ? 'new' : 'unknown';
            const path = `sketches/day-${own.length}.md`, file = join(options.ownTime.studio, path);
            const call = { name: 'write', callId: 'day-write' };
            options.onEvent({ type: 'tool-start', ...call, detail: file });
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, '今天的随身听外壳草图\n', 'utf8');
            utimesSync(file, new Date(now), new Date(now));
            utimesSync(dirname(file), new Date(now), new Date(now));
            options.onEvent({ type: 'tool-end', ...call });
            const text = `写了 studio/${path}。\n${own.length % 2 ? '没什么要说的' : '外壳多了条有意思的线，想给你看'}`;
            liveOwn.summary = text;
            return { text };
          }
          if (options.id !== work.companionId) {
            return new Promise<RunResult>(done => workerReplies.set(options.id, text => done({ text })));
          }
          assert.ok(liveMain, 'main model started without a running turn');
          liveMain.input = input;
          liveMain.role = options.rolePrompt;
          if (options.workUpdate) {
            const results = JSON.parse(input.slice('工作有更新：'.length, -1)) as { result: string }[];
            return { text: results.map(result => result.result).join(' / ') };
          }
          if (!options.speakingFirst) return { text: '嗯，我在听' };

          // Use the first link of each pending item, exactly as offered to the model.
          liveMain.offered = [...input.matchAll(/^  链接：(.+)$/gm)].map(match => match[1]!.split('、')[0]!.replaceAll('\\', '/'));
          const link = liveMain.offered[0];
          const line = liveMain.run.trigger === 'greeting' ? '你回来啦'
            : liveMain.run.trigger === 'focus-start' ? '那我也开始啦'
            : liveMain.run.trigger === 'focus-rest' ? '歇一会儿吧'
            : liveMain.run.trigger === 'focus-end' ? '今天就到这儿'
            : input.includes('可以轻轻问一句还在不在') ? '嘿，你还在嘛？' : '刚想到一点小事';
          return { text: link ? `${line} [小记](<${link}>)` : line };
        },
        async steer() { return false; },
        async abort() {
          workerReplies.get(options.id)?.('模拟结束');
          workerReplies.delete(options.id);
        },
        dispose() {},
      };
    },
    async readHistory() { return ''; },
    close() {},
  };

  // Same services/entry points as server.ts, without a wall-clock setInterval or HTTP.
  const work = new WorkService({ dataDir: config.dataDir, factory, maxWorkers: 1, personalMemory: true,
    persona: readFileSync(config.personaPath, 'utf8'), companionPrompt: loadCompanionPrompt(config.personaPath),
    defaultModel: () => ({ provider: 'fixture', id: 'fixture' }), now: () => now, random });
  work.setCompanionTools(companionTools(work));
  const pomodoro = new Pomodoro(config.dataDir, () => now, undefined, change => {
    work.focusChanged(change.state, change.node);
    phase = change.state.phase;
    if (change.node || change.action === 'pause' || change.action === 'resume') {
      moves.push({ ...change, at: now });
      add('pomodoro', `${change.action} → ${phase ? `${phase.kind} ${phase.round}/${change.state.settings.rounds}${phase.paused ? ' (paused)' : ''}` : 'done'}`);
    }
  });
  work.focusChanged(pomodoro.snapshot());
  const arcade = new Arcade(config.dataDir, item => work.arcadeRecord(item), () => now, () => 0);
  function focus(action: string) {
    return pomodoro.command({ action, owner: 'day-window', phaseId: phase?.id, at: now, ...(action === 'start' ? { settings: {} } : {}) });
  }

  work.subscribe(event => {
    if (event.storageError || event.type === 'notice' && event.level !== 'info' && event.text) {
      faults.push(`${stamp(now)} ${event.storageError ?? event.text}`);
    }
    if (event.type === 'activity' && event.activity) {
      if (event.activity.step) return;
      if (event.activity.running) {
        if (liveOwn) faults.push(`${stamp(now)} own-time started while another own-time was running`);
        own.push(liveOwn = { entry: add('own-start', 'unknown'), duringMain: !!liveMain, workers: workers.size, phase });
      } else if (liveOwn) {
        liveOwn.end = now;
        add('own-end', `${liveOwn.entry.detail} · ${liveOwn.summary ?? event.activity.latest ?? '(no summary)'}`);
        liveOwn = undefined;
      } else faults.push(`${stamp(now)} own-time ended without a start`);
    }
    const run = event.type === 'run' ? event.run : undefined;
    if (!run) return;
    if (event.task) {
      if (run.status === 'queued' || run.status === 'running') workers.set(run.id, run);
      else { workers.delete(run.id); completedWorkers.push(run); }
      return;
    }
    if (event.sessionId !== work.companionId) return;
    if (run.status === 'running') {
      liveMain = { run, at: Date.parse(run.startedAt), presence, phase, offered: [] };
      turns.set(run.id, liveMain);
    } else if (liveMain?.run.id === run.id) {
      const turn = liveMain;
      turn.run = run;
      liveMain = undefined;
      if (run.status !== 'returned' || !run.result) {
        faults.push(`${stamp(now)} ${run.trigger ?? run.source} returned no line: ${run.error ?? run.status}`);
        return;
      }
      const kind = run.trigger === 'outreach' ? (turn.offered.length ? 'items' : 'musing')
        : run.trigger ?? (run.source === 'notification' ? 'worker-report' : 'reply');
      const details = [
        run.result.replace(/<[^<>\n]*\/studio\//g, '<studio/'),
        turn.offered.length ? `offered=${turn.offered.length}` : '',
        run.trigger === 'outreach' ? `unanswered=${unanswered(turn.input ?? '')}` : '',
      ];
      add(kind, details.filter(Boolean).join(' · '));
    }
  });

  async function say(text: string) {
    add('user', text);
    await work.send(work.companionId, text);
  }
  function present(next: PresenceState) {
    presence = next;
    work.reportPresence(next);
    add(next, next === 'here' ? 'window visible' : 'window away');
  }
  function record() {
    arcade.play({ herPlay: true }); // deterministic beat score
    arcade.play({ game: 'beat', score: 5000 });
  }
  const contacts = () => [...turns.values()].filter(turn => turn.run.trigger || turn.run.source === 'notification');
  const outreach = () => contacts().filter(turn => turn.run.trigger === 'outreach');

  async function play(end: string, script: Record<string, () => void | Promise<void>>,
    eachTick?: () => void | Promise<void>) {
    const actions = new Map(Object.entries(script).map(([time, action]) => [local(time), action]));
    for (now = start; now <= local(end); now += second) {
      const action = actions.get(now);
      if (action) await action();
      if (eachTick) await eachTick();
      if (phase) focus('tick'); // the desktop sends this on its own one-second heartbeat
      work.backgroundTick();
      // Let instant model and SQLite continuations settle before advancing the fake clock.
      await setImmediate();
    }
  }

  function check() {
    assert.deepEqual(faults, [], 'the simulated backend must not lose or fail turns');
    assert.equal(liveMain, undefined, 'the companion has an unfinished turn at the end of the simulation');
    assert.ok(contacts().length, 'the scenario did not exercise any companion-initiated speech');
    const mentioned = new Set<string>();
    for (const turn of contacts()) {
      assert.ok(turn.input, `${stamp(turn.at)} did not reach the fake model`);
      if (!turn.run.trigger) continue; // a worker result is a delivery, not an unsolicited social turn
      assert.equal(turn.presence, 'here', `${turn.run.trigger} started while away at ${stamp(turn.at)}`);
      if (turn.phase?.kind === 'work' && !turn.phase.paused) {
        assert.equal(turn.run.trigger, 'focus-start', `unexpected speech during running focus at ${stamp(turn.at)}`);
      }
      for (const link of turn.offered) {
        assert.ok(!mentioned.has(link), `a previously linked item was offered again at ${stamp(turn.at)}: ${link}`);
      }
      const linked = turn.offered[0];
      if (linked) {
        assert.ok(turn.run.result?.includes(`(<${linked}>)`), 'the fake must mention one item in Markdown');
        mentioned.add(linked);
      }
    }
    for (const [i, run] of own.entries()) {
      const at = run.entry.at;
      assert.notEqual(run.entry.detail, 'unknown', `own-time has no recognized mood at ${stamp(at)}`);
      assert.ok(run.end !== undefined && run.summary, `own-time did not finish at ${stamp(at)}`);
      if (i) assert.ok(own[i - 1]!.end! <= at, `two own-time turns overlapped at ${stamp(at)}`);
      assert.ok(!run.duringMain, `own-time started while the main session was busy at ${stamp(at)}`);
      assert.equal(run.workers, 0, `own-time started with running/queued worker work at ${stamp(at)}`);
    }
    assert.equal(entries.filter(e => e.kind === 'reply').length, entries.filter(e => e.kind === 'user').length,
      'each separate scripted user message must receive a reply');
  }

  function writeTimeline(t: TestContext) {
    const dir = resolve(process.env.MIKU_TIMELINE_DIR || join(tmpdir(), 'miku-companion-days'));
    mkdirSync(dir, { recursive: true });
    const path = join(dir, id + '.md');
    const counts = kinds.map(kind => `${kind}=${entries.filter(e => e.kind === kind).length}`).join(', ');
    const speech = entries.filter(e => ['musing', 'items', 'greeting', 'focus-start', 'focus-rest', 'focus-end', 'worker-report'].includes(e.kind));
    const gaps = speech.slice(1).map((e, i) => (e.at - speech[i]!.at) / second);
    const summary = `${id}: ${counts}; shortest gap=${gaps.length ? Math.min(...gaps) + 's' : 'n/a'}`;
    const lines = entries.sort((a, b) => a.at - b.at).map(e =>
      `- ${stamp(e.at)} | ${e.kind} | ${e.detail.replace(/\s+/g, ' ')}`);
    writeFileSync(path, ['# ' + id, '', summary, '', ...lines, ''].join('\n'), 'utf8');
    t.diagnostic(summary);
    t.diagnostic(path);
  }

  return { entries, work, own, moves, workers, completedWorkers, say, present, focus, record, contacts, outreach, play, check, writeTimeline,
    now: () => now,
    startWorker(index: number) {
      return work.delegate(`模拟工作 ${index}`, `整理第 ${index} 份记录`, project);
    },
    async finishWorker(sessionId: string, index: number) {
      const finish = workerReplies.get(sessionId);
      assert.ok(finish, `worker ${index} did not reach the fake model`);
      finish(`第 ${index} 份记录整理好了`);
      workerReplies.delete(sessionId);
      await work.wait(sessionId);
      await work.wait(work.companionId);
    },
    async close() {
      try { await work.close(); }
      finally { pomodoro.close(); arcade.close(); tmp.cleanup(); }
    },
  };
}

type Day = ReturnType<typeof day>;
function scenario(id: string, title: string, run: (d: Day) => Promise<void>, random?: () => number) {
  test(title, async t => {
    const d = day(id, random);
    try { await run(d); d.check(); }
    finally {
      try { d.writeTimeline(t); } finally { await d.close(); }
    }
  });
}

scenario('01-side-by-side', '白天开着干自己的活，偶尔聊几句', async d => {
  const times = ['08:25', '09:50', '11:25', '12:40', '14:10', '15:55', '17:05',
    '18:55', '20:25', '22:10', '23:35', '01:05', '02:35'];
  const script = Object.fromEntries(times.map((time, i) => [time, () => d.say(`忙完一小段，来聊几句（${i + 1}）`)]));
  let seen = 0, replyAt: number | undefined, replied = 0;
  await d.play('03:00', { '08:00': () => d.present('here'), ...script }, async () => {
    const latest = d.entries.at(-1);
    if (latest && (latest.kind === 'items' || latest.kind === 'musing') && latest.at === d.now() - second) {
      if (++seen % 2 === 1) replyAt = latest.at + 90 * second;
    }
    if (d.now() === replyAt) { replied++; await d.say('看到了，晚点细聊'); }
  });
  const gapToUser = (at: number) => d.entries.find(e => e.kind === 'user' && e.at > at)?.at ?? Infinity;
  assert.ok(replied > 0 && d.outreach().some(turn => gapToUser(turn.at) - turn.at > 2 * minute),
    'the day must exercise both quick replies and unanswered outreach');
});

scenario('02-unanswered', '开着但整天不理她', async d => {
  await d.play('03:00', { '08:00': () => d.present('here') });
  assert.ok(!d.entries.some(e => e.kind === 'user'), 'the user must stay silent all day');
  const chain = d.contacts(); // The opening greeting is the first unanswered contact.
  let checks = 0, capSeen = false;
  assert.equal(chain[0]?.run.trigger, 'greeting');
  for (const [i, turn] of chain.entries()) {
    if (!i) continue;
    assert.equal(turn.run.trigger, 'outreach');
    const input = turn.input ?? '';
    assert.equal(unanswered(input), i, `${stamp(turn.at)} must tell the model about ${i} unanswered contacts`);
    if (i >= 2) assert.match(input, /不再问对方在不在/, 'after two misses the model must be told to stop checking');
    if (input.includes('可以轻轻问一句还在不在')) checks++;
    // A fixed midpoint random draw gives a 25-minute minimum and a 67.5-minute musing interval.
    const need = Math.min(4 * hour, (turn.offered.length ? 25 : 67.5) * minute * 2 ** i);
    const gap = turn.at - chain[i - 1]!.at;
    assert.ok(gap >= need, `${stamp(turn.at)}: ${i} unanswered, expected ≥${need / minute}min, got ${gap / minute}min`);
    if (need === 4 * hour && gap <= need + second) capSeen = true;
  }
  assert.ok(capSeen, 'an eligible uninterrupted turn must demonstrate the four-hour cap');
  assert.ok(checks <= 2, 'the backend must not keep inviting “还在嘛” checks');
  assert.ok(chain.filter(turn => turn.run.result?.includes('还在嘛')).length <= 2, 'the scripted replies must not keep asking “还在嘛”');
}, () => 0.5);

scenario('03-away-and-back', '一早打开就离开，晚上才回来', async d => {
  const oldLink = 'miku:arcade/solder';
  d.work.arcadeRecord({ kind: 'arcade', at: new Date(start - 3 * 24 * hour - minute),
    gameName: '焊点', who: 'her', score: 400, beaten: { holder: 'her', score: 300 }, link: oldLink });
  await d.play('03:00', { '08:00': () => d.present('here'), '08:08': d.record, '08:10': () => d.present('away'),
    '20:00': () => d.present('here'), '23:30': () => d.present('away') });
  for (const [away, back] of [['08:10', '20:00'], ['23:30', '03:00']] as const) {
    assert.ok(!d.own.some(({ entry: { at } }) => at >= local(away) + 90 * minute && at < local(back)),
      `starting own-time is forbidden 90 minutes into the ${away} absence`);
  }
  const greeting = d.contacts().find(turn => turn.at >= local('20:00'));
  assert.equal(greeting?.run.trigger, 'greeting', 'returning after over six hours must first get a greeting');
  assert.match(greeting.input ?? '', /离开了 11 小时 50 分钟/);
  assert.ok(greeting.offered.includes('miku:arcade/beat') && greeting.offered.some(link => link.includes('/studio/log/')),
    'the return greeting must get the fresh arcade record and the accumulated own-time summary');
  assert.ok(d.contacts().every(turn => !turn.input?.includes(oldLink)), 'an arcade record older than three days was offered');
});

scenario('04-after-midnight', '熬夜到凌晨三点', async d => {
  const script: Record<string, () => void | Promise<void>> = { '08:00': () => d.present('away'), '18:00': () => d.present('here') };
  for (let at = local('18:15'); at <= local('03:00'); at += 40 * minute) {
    script[stamp(at).slice(11, 16)] = () => d.say('还醒着，聊一句');
  }
  await d.play('03:00', script);
  const lateOutreach = d.outreach().find(turn => turn.at >= midnight);
  assert.ok(lateOutreach, 'ordinary outreach must still happen after midnight');
  assert.match(lateOutreach.input ?? '', /现在 12 月 9 日 0[012]:/, 'late outreach must receive next-day local time');
  // The one-per-night rule is guidance for the model, not a backend counter.
  assert.match(lateOutreach.role ?? '', /还不睡呀[^。]*一晚最多一次/, 'the one-per-night guidance must reach the model');
  assert.ok(d.own.some(run => run.entry.at >= midnight), 'own-time must still happen after midnight');
});

scenario('05-four-focus-rounds', '连续四轮专注，中间乱点跳过和暂停', async d => {
  await d.play('13:00', {
    '08:00': () => { d.present('here'); d.focus('attach'); },
    '10:00': () => { d.focus('start'); },
    '10:08': () => { d.focus('pause'); },
    '10:11': () => { d.focus('resume'); },
    '10:43': () => { d.focus('skip'); },
    '10:58': () => { d.focus('skip'); d.focus('skip'); },
  });
  const lines = d.contacts().filter(turn => turn.run.trigger?.startsWith('focus-'));
  assert.deepEqual(lines.map(turn => [turn.run.trigger, stamp(turn.at).slice(11)]), [
    ['focus-start', '10:00:00'], ['focus-rest', '10:28:00'], ['focus-rest', '10:43:00'], ['focus-end', '11:23:00'],
  ], 'only the initial start, rests that were actually stopped at, and the natural end should get a focus line');
  assert.deepEqual(d.moves.filter(move => move.at === local('10:58')).map(move => [move.action, move.node]),
    [['skip', 'rest'], ['skip', 'work']], 'both quick skips must really transition; the intermediate rest must not speak');
  assert.ok(!lines.some(turn => turn.at >= local('10:08') && turn.at <= local('10:11')), 'pausing/resuming must not trigger speech');
  const opening = lines[0]!;
  assert.ok(d.own.some(run => run.phase?.id === opening.phase?.id && run.entry.at >= Date.parse(opening.run.endedAt!)),
    'the first focus phase must start own-time after the start line has finished');
});

scenario('06-continuous-workers', '白天开着，同时一直有 worker 在跑', async d => {
  const durations = [40, 40, 23, 35, 27, 38, 21, 34, 26, 37];
  let index = 0, due = Infinity, sessionId: string | undefined;
  const startNext = () => d.startWorker(++index).sessionId;
  const windowEnd = local('18:00');
  await d.play('03:00', {
    '08:00': () => d.present('away'),
    '09:00': () => {
      sessionId = startNext(); due = d.now() + durations[0]! * minute; d.present('here');
    },
    '09:01': () => d.say('早，我挂着一起干活'),
    '09:21': () => d.say('看到小记了'),
    '09:55': d.record,
    '18:00': () => d.present('away'),
  }, async () => {
    if (d.now() === due) {
      const finished = index, previous = sessionId!;
      // Queue the replacement before releasing the old run, with one execution slot.
      sessionId = d.now() < windowEnd ? startNext() : undefined;
      await d.finishWorker(previous, finished);
      due = sessionId ? d.now() + durations[(index - 1) % durations.length]! * minute : Infinity;
    }
    if (d.now() >= local('09:00') && d.now() < windowEnd) {
      assert.ok(d.workers.size, `no worker running or queued at ${stamp(d.now())}`);
    }
  });
  assert.equal(d.completedWorkers.length, index, 'every simulated worker must finish');
  const contacts = d.contacts(), reports = contacts.filter(turn => turn.run.source === 'notification');
  assert.equal(reports.length, index, 'the main session must report each worker completion');
  for (const [i, run] of d.completedWorkers.entries()) {
    const elapsed = Date.parse(run.endedAt!) - Date.parse(run.startedAt);
    assert.ok(elapsed >= 20 * minute && elapsed <= 40 * minute, 'a worker ran outside the scripted 20–40 minute duration');
    assert.ok(reports[i]?.run.result?.includes(run.result!), 'the report must deliver the real worker result');
  }
  const mixed = contacts.slice(1).flatMap((turn, i) => {
    const prev = contacts[i]!;
    return !!turn.run.trigger !== !!prev.run.trigger ? [{ prev, turn }] : [];
  });
  assert.ok(mixed.some(({ prev }) => prev.run.source === 'notification') && mixed.some(({ turn }) => turn.run.source === 'notification'),
    'the day must exercise both orders of worker reports and companion-initiated speech');
  for (const { prev, turn } of mixed) {
    assert.ok(turn.at - prev.at >= 20 * minute,
      `${prev.run.trigger ?? 'worker report'} at ${stamp(prev.at)} and ${turn.run.trigger ?? 'worker report'} at ${stamp(turn.at)} are less than 20 minutes apart`);
  }
}, () => 0);
