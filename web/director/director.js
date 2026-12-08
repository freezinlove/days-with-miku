// Director: turns product facts into scene commands. Pure logic, no DOM or Three.js.
// Each step compares where she should be with where the performer is, and picks one
// legal exit when the performer is ready. Single commands are never queued.

const MIN = 60_000;
/** @type {{quietChat:number, afterDelegation:number, idleBeforeActivity:[number, number], handheld:[number, number], sleep:[number, number], gesture:[number, number]}} */
export const timing = {
  // Phone
  quietChat: 40_000, afterDelegation: 2_000,
  // Idle life
  idleBeforeActivity: [4 * MIN, 10 * MIN], handheld: [6 * MIN, 15 * MIN], sleep: [10 * MIN, 30 * MIN],
  // Typing gestures
  gesture: [40_000, 120_000],
};
const gestures = ['chin-rest/typing', 'headphone-listen/typing', 'recline-and-yawn/typing'];
const toPhone = { typing: 'phone-pickup/phone-reading', 'seated-idle': 'idle-message/phone-reading',
  'handheld-play': 'handheld-message/phone-reading', 'sleep-breathing': 'sleep-message/phone-reading' };

/** Sleep is likelier late at night and rare in the day. */
export function sleepChance(hour) {
  if (hour >= 23 || hour < 5) return .75;
  if (hour >= 21 || hour < 8) return .45;
  return .15;
}

export class Director {
  constructor({ random = Math.random } = {}) {
    this.random = random;
    this.phone = null;            // {user, since, last, delegated, endAt}
    this.prev = {};               // previous facts, for edge detection
    this.idleSince = null; this.activity = null; this.nextGesture = null;
    this.playedThrough = false;   // the handheld ran its full time, uninterrupted
  }
  between([a, b]) { return a + (b - a) * this.random(); }

  /**
   * @param {{now:number, workers:number, companionRunning:boolean, companionStreaming:boolean,
   *   companionRunId?:string, companionSource?:string, outreach?:boolean, userSendAt?:number,
   *   choosingMusic?:boolean, inputBusy:boolean, panelOpen:boolean, hour:number,
   *   ownTime?:boolean, focusing?:boolean}} f product facts
   *   (ownTime: her own time is running; focusing: a focus phase is counting, not paused)
   * @param {{action:string, ready:boolean, camera:{target:string}}} scene performer state
   * @returns {{perform?:string, quiet?:boolean, reply:boolean, follow:boolean, shot?:'main'|'phone'|'crt',
   *   holdReply:boolean, herPlay?:boolean}} quiet: she picks up the phone herself, without the message bubble
   */
  step(f, scene) {
    const p = this.prev, now = f.now;
    // A message from the user: she picks up the phone only when no worker is running.
    if (f.userSendAt && f.userSendAt !== p.userSendAt) {
      if (this.phone) { this.phone.user = true; this.phone.last = now; this.phone.endAt = null; }
      else if (f.workers === 0) this.phone = { user: true, since: now, last: now, delegated: false, endAt: null };
    }
    // She reports the last finished work, or reaches out on her own: phone, without the close-up.
    if (f.companionRunning && f.companionRunId !== p.companionRunId && !this.phone && f.workers === 0
      && (f.companionSource === 'notification' || f.outreach)) {
      this.phone = { user: false, since: now, last: now, delegated: false, endAt: null };
    }
    if (this.phone) {
      if (f.companionRunning) { this.phone.last = now; this.phone.endAt = null; this.phone.workersAtRun ??= f.workers; }
      if (p.companionRunning && !f.companionRunning) {
        this.phone.last = now;
        // This turn handed work to a worker: put the phone down and go type.
        if (f.workers > (this.phone.workersAtRun ?? 0)) this.phone.endAt = now + timing.afterDelegation;
        this.phone.workersAtRun = undefined;
      }
      if (f.inputBusy) this.phone.last = now;
      const end = this.phone.endAt ?? (f.companionRunning ? Infinity : this.phone.last + timing.quietChat);
      if (now >= end) this.phone = null;
    }
    this.prev = f;

    // Where she should be. She types while a worker or her own time runs, and through a focus phase.
    const working = f.workers > 0 || !!f.ownTime || !!f.focusing;
    let want;
    if (this.phone) want = 'phone-reading';
    else if (working) want = 'typing';
    else want = this.idleLife(now, f.hour, scene.action, !!f.focusing);
    if (want !== 'seated-idle' && want !== 'handheld-play' && want !== 'sleep-breathing') { this.idleSince = null; this.activity = null; this.playedThrough = false; }

    const close = !!this.phone?.user && !f.panelOpen && !f.choosingMusic;
    const out = {
      reply: want === 'phone-reading' && f.companionStreaming, follow: close,
      // Her new reply waits until she is actually reading the phone.
      holdReply: !!this.phone && scene.action !== 'phone-reading',
    };
    if (f.panelOpen && scene.camera.target === 'phone') out.shot = 'main';
    else if (close && scene.action === 'phone-reading' && scene.ready && scene.camera.target === 'main') out.shot = 'phone';
    // Off the phone, the close-up never lingers: the camera pulls back as the phone goes down.
    if (!this.phone && scene.camera.target === 'phone' && !/^(phone|idle-to-phone|handheld-to-phone|wake-to-phone)/.test(scene.action)) out.shot = 'main';
    if (f.choosingMusic) out.shot = scene.camera.target === 'crt' ? undefined : 'crt';
    else if (scene.camera.target === 'crt') out.shot = 'main';
    if (!scene.ready) return out;
    out.perform = this.exit(scene.action, want, now);
    // Only the user's message arrives as a bubble; when she reaches out or reports, she just picks it up.
    if (want === 'phone-reading' && out.perform && !this.phone.user) out.quiet = true;
    if (out.perform === 'handheld-dock/seated-idle' && this.playedThrough) out.herPlay = true;
    if (out.perform?.startsWith('handheld-')) this.playedThrough = false;
    if (!f.choosingMusic && out.perform?.startsWith('phone-putdown') && scene.camera.target === 'phone') out.shot = 'main';
    return out;
  }

  // Seated idle, then now and then the handheld or a nap; each lasts a random while.
  // While the user focuses she stays with them: no handheld, no nap.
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
    if (action === 'startup-greeting') return undefined;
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
