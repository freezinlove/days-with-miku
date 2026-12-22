const workGap = 5 * 60_000;
const gestures = {
  'recline-and-yawn': 'life-yawn', 'headphone-listen': 'life-music', 'chin-rest': 'life-chin',
};
// A focus line is a face overlay. Ordinary body motion, including a touch,
// is compatible. Only authored mouth / sleep intervals need a frame cue.
function focusPose(scene, take) {
  const lead = take.startFrame - 1;
  switch (scene.action) {
    case 'fall-asleep':
    case 'sleep-breathing': return 'sleep';
    case 'sleep-message': return scene.destination === 'phone-reading' ? 'sleep' : 276 - lead;
    case 'wake-to-phone': return 31 - lead;
    case 'wake-up': return 252 - lead;
    case 'recline-and-yawn':
      return scene.frame + take.frames >= 131 && scene.frame < 202 ? 202 : 0;
    case 'startup-greeting': return 271;
    case 'seated-greeting': return 90;
    default: return 0;
  }
}

// Only an audible start advances the per-launch choice. Persistent records track task/group limits.
export function chooseTake(event, lastId, random = Math.random) {
  const [a,b] = event.takes;
  return lastId ? (lastId === a.id ? b : a) : (random() < .5 ? a : b);
}

function onEntry(action, facts, out) {
  if (action === 'startup-greeting') {
    if (facts.introduction) return;
    const h = facts.hour;
    return h < 5 || h >= 23 ? 'daily-night' : h < 11 ? 'daily-morning' : h < 17 ? 'daily-noon' : 'daily-evening';
  }
  if (action === 'seated-greeting') return out.greet || !facts.opening ? 'daily-return' : 'daily-again';
  if (action === 'handheld-pickup') return 'life-play';
  if (action === 'handheld-dock' && out.herPlay) return 'life-dock';
  if (action === 'wake-up' && out.naturalWake) return 'life-wake';
  if (!facts.focusing) return gestures[action];
}

// A live event can coincide with either side of its normal transition.
// These are compatible poses only. Never command a different action.
const alternatives = {
  'work-accept': ['phone-reading','phone-putdown','idle-to-typing','phone-to-typing'],
  'work-continue': ['phone-reading','phone-putdown','idle-to-typing','phone-to-typing'],
  'work-success': ['typing','seated-idle','typing-to-idle'],
};

function userTask(task, state) {
  if (!task || task.scheduleId || (task.parentSessionId && task.parentSessionId !== state.companionId)) return false;
  const session = state.sessions.get(task.sessionId);
  return !session?.scheduledWorker && !session?.skillReview && !session?.ownTime;
}

function liveTasks(state) {
  const live = [];
  for (const task of state.tasks.values()) {
    const run = state.runs.get(task.runId);
    if (userTask(task, state) && (run?.status === 'running' || run?.status === 'queued')) live.push(run);
  }
  return live;
}

export class VoiceDirector {
  constructor(player, { history = {}, save = () => {}, random = Math.random, trace = undefined } = {}) {
    this.player = player;
    this.trace = trace;
    this.history = history;
    this.save = save;
    this.random = random;
    this.lastHead = -Infinity;
    this.lastTake = new Map();
    this.seenGestures = new Set();
    this.lastEnd = -Infinity;
    const now = Date.now();
    // Keep the small per-line history, never a log of event or task IDs.
    for (const [key, item] of Object.entries(history)) {
      const takes = player.events.get(key)?.takes;
      if (!Number.isFinite(item?.at) || !(takes?.some(t => t.id === item.id) || key === 'daily-intro')) {
        delete history[key];
      } else {
        if (Number.isFinite(item.end) && item.at <= now && item.end - item.at <= 5000)
          this.lastEnd = Math.max(this.lastEnd, item.end);
      }
    }
  }

  skip(key, reason) {
    this.trace?.('voice', key, reason);
    return false;
  }

  stop(hiddenAction) {
    if (this.cue) this.skip(this.cue.event.key, 'hidden');
    if (hiddenAction && hiddenAction !== 'seated-greeting') this.action = hiddenAction;
    this.cue = this.starting = null;
    this.player.stop();
  }

  cancel(kind) {
    if (this.cue?.event.key.startsWith(kind)) {
      this.skip(this.cue.event.key, 'expired');
      this.cue = null;
    }
    if (this.starting?.event.key.startsWith(kind)) {
      this.player.cancelBeforeStart();
      this.starting = null;
    }
  }

  disconnected() {
    this.cancel('focus-');
    this.cancel('work-');
    this.phase = this.batch = null;
  }

  remember(key, id, now, end) {
    const item = {at:now, end, id};
    this.lastTake.set(key, id);
    if (key.startsWith('focus-')) {
      item.group = this.group;
      item.round = this.phase?.round;
    }
    this.history[key] = item;
    this.lastEnd = end;
    this.save(this.history);
  }

  free(now) {
    return !this.player.active && now - this.lastEnd >= 1000;
  }

  // Only a cue tied to the current action can span ticks. Busy arrivals
  // are discarded at the source, including during the silent lead-in.
  offer(key, now, valid = () => true, wakeByMessage = false) {
    const event = this.player.events.get(key);
    if (!event) return this.skip(key,'unavailable');
    if (!this.free(now)) return this.skip(key,this.player.active ? 'busy' : 'cooldown');
    if (!valid()) return this.skip(key,'expired');
    // A gesture waiting for its reference frame is silent. Don't let it swallow a manual timer event.
    if (this.cue) {
      if (!key.startsWith('focus-') || !this.cue.event.key.startsWith('life-')) return this.skip(key,'reserved');
      this.skip(this.cue.event.key,'superseded');
    }
    if (key.startsWith('work-')) {
      const keys = key === 'work-success' ? [key] : ['work-accept','work-continue'];
      if (keys.some(k => this.history[k]?.at <= now && now - this.history[k].at < workGap)) return this.skip(key,'work-gap');
    }
    const take = wakeByMessage ? event.takes[1] : chooseTake(event, this.lastTake.get(key), this.random);
    this.trace?.('voice',key,take.id);
    this.cue = {event, take, valid, wakeByMessage};
    return true;
  }

  play(now, late = 0) {
    const cue = this.cue;
    this.cue = null;
    const {event, take} = cue;
    const key = event.key;
    if (!this.free(now)) return false;
    this.starting = cue;
    const started = this.player.play(take.id, late, duration => {
      this.starting = null;
      this.trace?.('voice',take.id,'started');
      if (cue.shortRest) this.lastRest = key;
      if (key === 'touch-again') this.replied = true;
      this.remember(key, take.id, now, now + duration);
    }, end => {
      this.trace?.('voice',take.id,'finished');
      this.lastEnd = this.history[key].end = end;
      this.save(this.history);
    });
    if (!started) { this.starting = null; this.skip(key,'unavailable'); }
    return started;
  }

  touch(action, now) {
    if (action === 'handheld-play') return this.offer('touch-gaming', now) && this.play(now);
    const gap = now - this.lastHead;
    this.lastHead = now;
    if (gap >= 4000) {
      this.headCount = 1;
      this.replied = false;
      return this.offer('touch-head', now) && this.play(now);
    }
    if (gap > 3000) { this.headCount = 1; return false; }
    this.headCount++;
    if (this.replied || this.headCount > 3) return this.skip('touch-again','already-played');
    if (this.headCount === 2 && this.random() >= .5) return this.skip('touch-again','probability');
    return this.offer('touch-again', now) && this.play(now);
  }

  // Only the first running worker and final delivery of the current batch
  // can speak. A command receipt or a repeated summary is not a new batch.
  work(event, previous, state, now, eligible) {
    const {task, run} = event;
    if (!run || previous === run.status) return;
    if (run.source === 'notification') {
      if (run.status !== 'returned' || !this.batch?.closed || !this.batch.lastId) return;
      const reports = Object.entries(run.reportedRuns ?? {});
      // An earlier worker's delayed report can arrive after the last worker finishes.
      if (!reports.some(([,id]) => id === this.batch.lastId)) return;
      const batch = this.batch;
      this.batch = null;
      if (!eligible || batch.failed || !batch.delivered) return;
      const valid = () => !state.interactions.size && !liveTasks(state).length &&
        reports.every(([taskId,id]) => state.tasks.get(taskId)?.runId === id &&
          state.runs.get(id)?.status === 'returned' && !state.runs.get(id).stopRequested);
      this.offer('work-success', now, valid);
      return;
    }
    if (!userTask(task, state) || task.runId !== run.id || run.sessionId !== task.sessionId ||
        !['delegation','user','resume'].includes(run.source)) return;
    if (run.status === 'running' && !run.stopRequested && (previous == null || previous === 'queued')) {
      const first = !this.batch || this.batch.closed;
      if (first) this.batch = {delivered:false, failed:false, closed:false};
      if (!first || !eligible || liveTasks(state).some(r => r.id !== run.id && r.status === 'running')) return;
      this.offer(run.source === 'delegation' ? 'work-accept' : 'work-continue', now, () => {
        const current = state.runs.get(run.id);
        return state.tasks.get(task.id)?.runId === run.id && current?.status === 'running' && !current.stopRequested;
      });
    } else if (this.batch && !this.batch.closed && run.status !== 'queued' && run.status !== 'running') {
      if (previous === 'running') {
        this.batch.lastId = run.id;
        if (run.status !== 'returned' || run.stopRequested) this.batch.failed = true;
        else if (run.changedFiles || run.files?.length || run.writtenFiles?.length) this.batch.delivered = true;
      }
      this.batch.closed = !liveTasks(state).length;
    }
  }

  // Consume only actual transitions. The original chime has its own listener.
  timer({state, action, transitioned, completed = true}, now, visible) {
    if (!state) return;
    const {phase, group, settings} = state;
    const previous = this.phase;
    this.phase = phase;
    if (group && group.startedAt !== this.group) {
      this.group = group.startedAt;
      this.lastRest = null;
      this.restMisses = 0;
      this.seenRest = this.seenNext = false;
    }
    if (action === 'settings' && !settings.sound) {
      this.cancel('focus-');
    }
    if (phase?.id === previous?.id && phase?.paused === previous?.paused) return;
    this.cancel('focus-');
    if (!settings.sound || !visible) return this.skip('focus',visible ? 'disabled' : 'hidden');
    const sameGroup = key => this.group != null && this.history[key]?.group === this.group;
    if ((action === 'pause' || action === 'resume') && phase?.kind === 'work') {
      // The backend knows whether this was a manual pause, even across reloads.
      const key = 'focus-' + action;
      if (sameGroup(key)) return this.skip(key, 'already-played');
      this.offer(key, now);
      return;
    }
    if (phase?.paused) return;
    if (action === 'end' && previous && !phase && !transitioned) {
      this.offer('focus-done', now);
      return;
    }
    if (action === 'start' && phase?.round === 1 && phase.kind === 'work') {
      this.offer('focus-start', now);
      return;
    }
    if (action !== 'tick' || !transitioned || !previous || previous.paused) return;
    if (!phase) {
      if (previous.kind === 'work' && previous.round === settings.rounds) {
        this.offer(completed === false ? 'focus-done' : 'focus-complete', now);
      }
    } else if (phase.kind === 'longRest') this.offer('focus-long', now);
    else if (phase.kind === 'rest') {
      if (this.seenRest && this.restMisses < 2 && this.random() >= .5) { this.restMisses++; return this.skip('focus-rest','probability'); }
      this.seenRest = true;
      this.restMisses = 0;
      const done = this.lastRest ? this.lastRest !== 'focus-done' : this.random() < .5;
      if (this.offer(done ? 'focus-done' : 'focus-rest', now)) this.cue.shortRest = true;
    } else if (phase.kind === 'work' && phase.round > 1) {
      if (phase.round === settings.rounds) this.offer('focus-last', now);
      else {
        const consecutive = sameGroup('focus-next') && this.history['focus-next'].round === phase.round - 1;
        if (!this.seenNext || (!consecutive && this.random() < .5)) this.offer('focus-next', now);
        else this.skip('focus-next',consecutive ? 'consecutive' : 'probability');
        this.seenNext = true;
      }
    }
  }

  step(facts, scene, out) {
    const {now} = facts;
    const entered = this.action !== scene.action;
    if (entered && scene.action === 'sleep-message') this.focusWake = !!facts.focusing;
    else if (entered && scene.action !== 'wake-to-phone') this.focusWake = false;
    this.action = scene.action;
    if (!facts.visible) { this.stop(); return; }

    const allowed = ({event, valid, wakeByMessage}) => {
      if (event.key === 'life-music' && !facts.musicPlaying) return false;
      if (event.key.startsWith('life-') && (scene.pending ||
          scene.action !== (wakeByMessage ? 'wake-to-phone' : event.baseAction))) return false;
      return valid();
    };
    if (this.starting && !allowed(this.starting)) this.cancel(this.starting.event.key);
    if (this.cue && !allowed(this.cue)) { this.skip(this.cue.event.key,'expired'); this.cue = null; }
    if (entered && !scene.pending) {
      const waking = scene.action === 'wake-to-phone' && !this.focusWake;
      const key = waking ? 'life-wake' : onEntry(scene.action, facts, out);
      if (key && (key !== 'life-music' || facts.musicPlaying)) {
        const repeat = this.seenGestures.has(key);
        if (gestures[scene.action]) this.seenGestures.add(key);
        if (!repeat || this.random() < .5) this.offer(key, now, undefined, waking);
        else this.skip(key,'probability');
      }
    }
    if (!this.cue) return;
    const {event, take, wakeByMessage} = this.cue;
    if (event.key.startsWith('focus-')) {
      const cue = this.cue;
      const frame = focusPose(scene, take);
      // Only follow the actual sleep -> wake chain. Never carry a missed
      // mouth cue across a different action or back into a later typing loop.
      const lost = cue.pose && cue.pose !== scene.action &&
        !(cue.frame === 'sleep' && ['sleep-breathing','sleep-message','wake-up','wake-to-phone'].includes(scene.action));
      if (lost || !this.free(now) || (cue.frame > 0 && scene.frame > cue.frame + 5)) {
        this.skip(event.key, lost ? 'interrupted' : !this.free(now) ? 'busy' : 'missed-frame');
        this.cue = null;
        return;
      }
      if (frame === 'sleep' || scene.frame < frame) {
        if (cue.pose !== scene.action) this.trace?.('voice',event.key,scene.action);
        cue.pose = scene.action;
        cue.frame = frame;
        return;
      }
      this.play(now, cue.frame > 0 ? scene.frame - cue.frame : 0);
      return;
    }
    if (scene.pending || scene.touching) { this.skip(event.key,'incompatible'); this.cue = null; return; }
    if (!wakeByMessage && scene.action !== event.baseAction) {
      if (alternatives[event.key]?.includes(scene.action)) this.play(now);
      else { this.skip(event.key,'incompatible'); this.cue = null; }
      return;
    }
    // 13B has eight silent frames. The sleep-eye shape clears at wake-to-phone F31.
    const reference = wakeByMessage ? 23 : take.referenceStartFrame;
    const late = event.sync === 'action' ? scene.frame - reference : 0;
    if (late < 0) return;
    if (late > 5) { this.skip(event.key,'missed-frame'); this.cue = null; }
    else this.play(now, late);
  }
}
