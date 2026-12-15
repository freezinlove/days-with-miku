// Director: turns product facts into scene commands. Pure logic, no DOM or Three.js.
// Each step compares where she should be with where the performer is, and picks one
// legal exit when the performer is ready. Single commands are never queued.

const MIN = 60_000;
/** @type {{touchCooldown:number, quietChat:number, afterOwn:number, afterFocusStart:number, afterDelegation:number, idleBeforeActivity:[number, number], handheld:[number, number], sleep:[number, number], gesture:[number, number]}} */
export const timing = {
  touchCooldown: 10_000,
  // Phone: how long she holds it after her last bubble shows (a chat with the user, a turn she started, the focus start)
  quietChat: 18_000, afterOwn: 5_000, afterFocusStart: 2_000, afterDelegation: 2_000,
  // Idle life
  idleBeforeActivity: [4 * MIN, 10 * MIN], handheld: [6 * MIN, 15 * MIN], sleep: [10 * MIN, 30 * MIN],
  // Typing gestures
  gesture: [40_000, 120_000],
};
const touchLoops = new Set(['typing', 'seated-idle', 'phone-reading', 'handheld-play']);
const gestures = ['chin-rest/typing', 'headphone-listen/typing', 'recline-and-yawn/typing'];
const toPhone = { typing: 'phone-pickup/phone-reading', 'seated-idle': 'idle-message/phone-reading',
  'handheld-play': 'handheld-message/phone-reading', 'sleep-breathing': 'sleep-message/phone-reading' };

// Describe the clip actually on screen, not the director's next destination.
const roomActions = {
  'seated-idle':'idle', 'idle-message':'idle', 'idle-to-phone':'idle',
  typing:'busy', 'idle-to-typing':'busy', 'typing-to-idle':'busy', 'phone-to-typing':'busy',
  'handheld-pickup':'handheld', 'handheld-play':'handheld', 'handheld-message':'handheld',
  'fall-asleep':'dozing', 'sleep-breathing':'dozing',
  'wake-up':'waking', 'sleep-message':'waking', 'wake-to-phone':'waking',
  'phone-pickup':'phone', 'phone-reading':'phone', 'phone-reply':'phone',
  'chin-rest':'thinking', 'headphone-listen':'listening', 'recline-and-yawn':'yawning',
};
export const roomAction = clip => roomActions[clip] ?? null;

/** Sleep is likelier late at night and rare in the day. */
export function sleepChance(hour) {
  if (hour >= 23 || hour < 5) return .75;
  if (hour >= 21 || hour < 8) return .45;
  return .15;
}

export function openingForDay(lastDay, date = new Date()) {
  const local = new Date(date.getTime());
  if (local.getHours() < 5) local.setDate(local.getDate() - 1);
  const day = [local.getFullYear(), local.getMonth()+1, local.getDate()].join('-');
  return {day, action: lastDay === day ? 'seated-greeting' : 'startup-greeting'};
}

// The existing 'true' marker means the introduction has already run.
export function startupGreeting(stage, random = Math.random) {
  if (!stage) return { startupVoice: 'startup', next: 'true' };
  if (stage === 'true') return { startupVoice: 'welcome', next: 'random' };
  return { startupVoice: random() < .5 ? 'startup' : 'welcome', next: null };
}

export class Director {
  constructor({ random = Math.random, startupVoice = 'startup' } = {}) {
    this.random = random;
    this.startupVoice = startupVoice;
    this.phone = null;            // {user, since, last, delegated, trigger?}
    this.nextTouch = 0;
    this.returnGreeting = false;
    this.prev = {};               // previous facts, for edge detection
    this.idleSince = null; this.activity = null; this.nextGesture = null;
    this.playedThrough = false;   // the handheld ran its full time, uninterrupted
  }
  between([a, b]) { return a + (b - a) * this.random(); }

  canTouch(scene, now) {
    return now >= this.nextTouch && scene.ready && !scene.pending && !scene.scheduled && !scene.touching &&
      touchLoops.has(scene.action) && scene.camera.arrived && ['main', 'phone'].includes(scene.camera.target) &&
      !this.prev.panelOpen && !this.prev.choosingMusic && !this.prev.returnToRoom;
  }

  touch(stage, now) {
    const scene = stage.state();
    if (!this.canTouch(scene, now)) return false;
    if (!stage.touch(this.prev.focusing && scene.action === 'typing' ? .72 : 1)) return false;
    this.nextTouch = Infinity;
    return true;
  }

  // Use the same decisions offscreen, advancing by deadlines in steady loops.
  // Re-evaluate brief transitions at the normal director cadence. No old
  // sounds, score submissions or UI events are delivered while catching up.
  elapse(stage, until) {
    const facts = this.prev;
    if (facts.now == null || until <= facts.now) return;
    let now = facts.now;
    while (now < until) {
      const scene = stage.state();
      const deadline = scene.touching || !scene.ready || !scene.camera.arrived ? now + 100 :
        this.phone ? this.phoneUntil : this.activity?.until ?? this.nextGesture ?? until;
      const next = Math.min(until, deadline > now ? deadline : now + 100);
      stage.elapse(next - now);
      now = next;
      this.direct(stage, { ...facts, now, hour: new Date(now).getHours() });
    }
  }

  returned(awayMs) {
    this.returnGreeting = awayMs >= 30 * MIN;
    if (this.returnGreeting) this.activity = null;
  }

  direct(stage, facts) {
    const out = this.step(facts, stage.state());
    stage.followPhone(out.follow);
    stage.reply(out.reply);
    if (out.shot) stage.shot(out.shot);
    if (out.greet && stage.greet()) this.returnGreeting = false;
    if (out.perform) stage.perform(out.perform, false, !!out.quiet);
    return out;
  }

  /**
   * @param {{now:number, workers:number, companionRunning:boolean, companionStreaming:boolean,
   *   companionRunId?:string, companionSource?:string, companionTrigger?:string, outreach?:boolean, userSendAt?:number,
   *   revealing?:boolean, choosingMusic?:boolean, chatOpen?:boolean, returnToRoom?:boolean, inputBusy:boolean, panelOpen:boolean, hour:number,
   *   ownTime?:boolean, focusing?:boolean, pomodoro?:boolean}} f product facts
   *   (revealing: her reply still has bubbles to show; ownTime: her own time is running;
   *   focusing: a focus phase is counting, not paused; pomodoro: a focus set is on, rests included)
   * @param {{action:string, frame?:number, pending?:string|null, ready:boolean, touching?:boolean, phonePushInMs?:number, camera:{target:string}}} scene performer state
   * @returns {{perform?:string, quiet?:boolean, reply:boolean, follow:boolean, shot?:'main'|'phone'|'crt'|'portrait',
   *   holdReply:boolean, greet?:boolean, herPlay?:boolean, voice?:'startup'|'welcome'}} quiet: she picks up the phone herself, without the message bubble
   */
  step(f, scene) {
    const p = this.prev, now = f.now;
    if (this.nextTouch === Infinity && !scene.touching) this.nextTouch = now + timing.touchCooldown;
    const target = scene.camera.target;
    // She types while a worker or her own time runs, and through a focus phase.
    const working = f.workers > 0 || !!f.ownTime || !!f.focusing;
    // A message from the user: she picks up the phone only when she is not at the keyboard.
    if (f.userSendAt && f.userSendAt !== p.userSendAt && !working) {
      if (this.phone) { this.phone.user = true; this.phone.last = now; this.phone.delegated = false; }
      else this.phone = { user: true, since: now, last: now, delegated: false };
      this.phone.dismissed = false;
    }
    // She reports the last finished work, or reaches out on her own: phone, without the close-up.
    if (f.companionRunId && f.companionRunId !== p.companionRunId && !this.phone && f.workers === 0
      && (f.outreach || (f.companionRunning && f.companionSource === 'notification'))) {
      this.phone = { user: false, since: now, last: now, delegated: false, trigger: f.companionTrigger };
    }
    let remaining = 0;
    if (this.phone) {
      // The hold counts from her last bubble on screen, not from the end of the turn.
      const speaking = f.companionRunning || !!f.revealing;
      if (speaking) this.phone.last = now;
      if (f.companionRunning) this.phone.workersAtRun ??= f.workers;
      if (p.companionRunning && !f.companionRunning) {
        this.phone.last = now;
        // This turn handed work to a worker: put the phone down soon and go type.
        if (f.workers > (this.phone.workersAtRun ?? 0)) this.phone.delegated = true;
        this.phone.workersAtRun = undefined;
      }
      if (f.inputBusy && !this.phone.delegated) this.phone.last = now;
      const hold = this.phone.delegated ? timing.afterDelegation : this.phone.user ? timing.quietChat
        : this.phone.trigger === 'focus-start' ? timing.afterFocusStart : timing.afterOwn;
      remaining = speaking ? Infinity : this.phone.last + hold - now;
      this.phoneUntil = now + remaining;
      if (remaining <= 0) this.phone = null;
    }
    this.prev = f;
    if (f.inputBusy || f.choosingMusic || f.panelOpen || this.phone) this.returnGreeting = false;
    let want;
    if (this.returnGreeting) want = 'seated-idle';
    else if (this.phone) want = 'phone-reading';
    else if (working) want = 'typing';
    else want = this.idleLife(now, f.hour, scene.action, !!(f.focusing || f.pomodoro));
    if (want !== 'seated-idle' && want !== 'handheld-play' && want !== 'sleep-breathing') { this.idleSince = null; this.activity = null; this.playedThrough = false; }

    // Skip a short visit for this exchange, including the rest of the CRT return via main.
    const travel = target === 'portrait' ? 750 : target === 'crt' ? 4200 : 2400;
    const free = !f.panelOpen && !f.choosingMusic;
    if (this.phone && target !== 'phone' && (f.chatOpen === false || (free && remaining < travel + 1500))) {
      this.phone.dismissed = true;
    }
    const close = !!this.phone?.user && free && !f.returnToRoom &&
      (target === 'phone' || (!working && !this.phone.dismissed && !this.phone.delegated));
    // Don't send a closing panel back through main if pickup reaches its cue during the move.
    const near = close && (target === 'phone' || scene.action === 'phone-reading' ||
      scene.phonePushInMs <= (target === 'portrait' ? 950 : 0));
    const shot = f.choosingMusic ? 'crt' : f.panelOpen ? 'portrait' : near ? 'phone' : 'main';
    // Her own messages can already be complete at pickup. Use the same
    // thumb track while the text waits for the grip and between bubbles.
    const writing = !!this.phone && !this.phone.user && !!f.revealing;
    const out = {
      reply: want === 'phone-reading' && (f.companionStreaming || writing), follow: close,
      shot: shot === target ? undefined : shot,
      // Her new reply waits until she is actually reading the phone.
      holdReply: !!this.phone && (scene.action !== 'phone-reading' || (!this.phone.user && !scene.ready)),
    };
    // Centre the shorter welcome inside the same speaking gesture (frames 238–265).
    const cue = this.startupVoice === 'welcome' ? 238 : 234;
    if (this.startupVoice && scene.action === 'startup-greeting' && scene.frame >= cue) {
      if (scene.frame <= cue + 6 && !scene.pending) out.voice = this.startupVoice;
      this.startupVoice = undefined;
    }
    if (!scene.ready) return out;
    if (this.returnGreeting && scene.action === 'seated-idle') return { ...out, greet: true };
    out.perform = this.exit(scene.action, want, now);
    // Only the user's message arrives as a bubble; when she reaches out or reports, she just picks it up.
    if (want === 'phone-reading' && out.perform && !this.phone.user) out.quiet = true;
    if (out.perform === 'handheld-dock/seated-idle' && this.playedThrough) out.herPlay = true;
    if (out.perform?.startsWith('handheld-')) this.playedThrough = false;
    return out;
  }

  // Seated idle, then now and then the handheld or a nap; each lasts a random while.
  // Through a focus set, rests included, she stays with the user: no handheld, no nap.
  idleLife(now, hour, action, focusing) {
    this.idleSince ??= now;
    if (focusing && this.activity && this.activity.kind !== 'seated-idle') this.activity = null;
    if (!this.activity) {
      this.activity = { kind: 'seated-idle', until: now + this.between(timing.idleBeforeActivity) };
    } else if (now >= this.activity.until && action === this.activity.kind) {
      if (this.activity.kind === 'seated-idle') {
        if (focusing) this.activity.until = now + this.between(timing.idleBeforeActivity);
        else {
          const kind = this.random() < sleepChance(hour) ? 'sleep-breathing' : 'handheld-play';
          this.activity = { kind, until: now + this.between(kind === 'sleep-breathing' ? timing.sleep : timing.handheld) };
        }
      } else {
        if (this.activity.kind === 'handheld-play') this.playedThrough = true;
        this.activity = { kind: 'seated-idle', until: now + this.between(timing.idleBeforeActivity) };
      }
    }
    return this.activity.kind;
  }

  exit(action, want, now) {
    if (action === 'startup-greeting' || action === 'seated-greeting') return undefined;
    // Already in the loop she should be in: stay until its own timer moves her on.
    if (action === want && want !== 'typing') return undefined;
    if (want === 'phone-reading') return toPhone[action];
    if (action === 'phone-reading') return want === 'typing' ? 'phone-putdown/typing' : 'phone-putdown/seated-idle';
    if (want === 'typing') {
      if (action === 'seated-idle') return 'typing';
      if (action === 'handheld-play') return 'handheld-dock/seated-idle';
      if (action === 'sleep-breathing') return 'wake-up/seated-idle';
      if (action === 'typing') {
        this.nextGesture ??= now + this.between(timing.gesture);
        if (now < this.nextGesture) return undefined;
        this.nextGesture = null;
        return gestures[Math.floor(this.random() * gestures.length)];
      }
      return undefined;
    }
    this.nextGesture = null;
    if (action === 'typing') return 'seated-idle';
    if (want === 'seated-idle') {
      if (action === 'handheld-play') return 'handheld-dock/seated-idle';
      if (action === 'sleep-breathing') return 'wake-up/seated-idle';
      return undefined;
    }
    if (action === 'seated-idle') return want === 'handheld-play' ? 'handheld-pickup/handheld-play' : 'fall-asleep/sleep-breathing';
    // Between the handheld and a nap she sits up first.
    if (action === 'handheld-play' || action === 'sleep-breathing') return action === 'handheld-play' ? 'handheld-dock/seated-idle' : 'wake-up/seated-idle';
    return undefined;
  }
}
