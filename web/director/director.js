// Director: turns product facts into scene commands. Pure logic, no DOM or Three.js.
// Each step compares where she should be with where the performer is, and picks one
// legal exit when the performer is ready. Single commands are never queued.

import { VoiceCues } from './voice.js';

const MIN = 60_000;
/** @type {{quietChat:number, afterOwn:number, afterFocusStart:number, afterDelegation:number, idleBeforeActivity:[number, number], handheld:[number, number], sleep:[number, number], gesture:[number, number]}} */
export const timing = {
  // Phone: how long she holds it after her last bubble shows (a chat with the user, a turn she started, the focus start)
  quietChat: 18_000, afterOwn: 5_000, afterFocusStart: 2_000, afterDelegation: 2_000,
  // Idle life
  idleBeforeActivity: [4 * MIN, 10 * MIN], handheld: [6 * MIN, 15 * MIN], sleep: [10 * MIN, 30 * MIN],
  // Typing gestures
  gesture: [40_000, 120_000],
};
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

export class Director {
  constructor({ random = Math.random } = {}) {
    this.random = random;
    this.voice = new VoiceCues();
    this.phone = null;            // {user, since, last, delegated, trigger?}
    this.prev = {};               // previous facts, for edge detection
    this.idleSince = null; this.activity = null; this.nextGesture = null;
    this.playedThrough = false;   // the handheld ran its full time, uninterrupted
  }
  between([a, b]) { return a + (b - a) * this.random(); }

  /**
   * @param {{now:number, workers:number, companionRunning:boolean, companionStreaming:boolean,
   *   companionRunId?:string, companionSource?:string, companionTrigger?:string, outreach?:boolean, userSendAt?:number,
   *   revealing?:boolean, choosingMusic?:boolean, inputBusy:boolean, panelOpen:boolean, hour:number,
   *   ownTime?:boolean, focusing?:boolean, pomodoro?:boolean}} f product facts
   *   (revealing: her reply still has bubbles to show; ownTime: her own time is running;
   *   focusing: a focus phase is counting, not paused; pomodoro: a focus set is on, rests included)
   * @param {{action:string, frame?:number, pending?:string|null, ready:boolean, camera:{target:string}}} scene performer state
   * @returns {{perform?:string, quiet?:boolean, reply:boolean, follow:boolean, shot?:'main'|'phone'|'crt'|'portrait',
   *   holdReply:boolean, herPlay?:boolean, voice?:string}} quiet: she picks up the phone herself, without the message bubble
   */
  step(f, scene) {
    const p = this.prev, now = f.now;
    // She types while a worker or her own time runs, and through a focus phase.
    const working = f.workers > 0 || !!f.ownTime || !!f.focusing;
    // A message from the user: she picks up the phone only when she is not at the keyboard.
    if (f.userSendAt && f.userSendAt !== p.userSendAt && !working) {
      if (this.phone) { this.phone.user = true; this.phone.last = now; this.phone.delegated = false; }
      else this.phone = { user: true, since: now, last: now, delegated: false };
    }
    // She reports the last finished work, or reaches out on her own: phone, without the close-up.
    if (f.companionRunning && f.companionRunId !== p.companionRunId && !this.phone && f.workers === 0
      && (f.companionSource === 'notification' || f.outreach)) {
      this.phone = { user: false, since: now, last: now, delegated: false, trigger: f.companionTrigger };
    }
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
      const end = speaking ? Infinity : this.phone.last + hold;
      if (now >= end) this.phone = null;
    }
    this.prev = f;
    let want;
    if (this.phone) want = 'phone-reading';
    else if (working) want = 'typing';
    else want = this.idleLife(now, f.hour, scene.action, !!(f.focusing || f.pomodoro));
    if (want !== 'seated-idle' && want !== 'handheld-play' && want !== 'sleep-breathing') { this.idleSince = null; this.activity = null; this.playedThrough = false; }

    const close = !!this.phone?.user && !f.panelOpen && !f.choosingMusic;
    const out = {
      reply: want === 'phone-reading' && f.companionStreaming, follow: close,
      // Her new reply waits until she is actually reading the phone.
      holdReply: !!this.phone && scene.action !== 'phone-reading',
    };
    const target = scene.camera.target;
    const reading = close && scene.action === 'phone-reading' && scene.ready;
    if (f.choosingMusic) {
      if (target !== 'crt') out.shot = 'crt';
    } else if (f.panelOpen) {
      if (target !== 'portrait') out.shot = 'portrait';
    } else if (target === 'portrait' || target === 'crt') out.shot = reading ? 'phone' : 'main';
    else if (reading && target === 'main') out.shot = 'phone';
    else if (!this.phone && target === 'phone' && !/^(phone|idle-to-phone|handheld-to-phone|wake-to-phone)/.test(scene.action)) out.shot = 'main';
    const voice = this.voice.step(scene, this.phone);
    if (voice) out.voice = voice;
    if (!scene.ready) return out;
    out.perform = this.exit(scene.action, want, now);
    // Only the user's message arrives as a bubble; when she reaches out or reports, she just picks it up.
    if (want === 'phone-reading' && out.perform && !this.phone.user) out.quiet = true;
    if (out.perform === 'handheld-dock/seated-idle' && this.playedThrough) out.herPlay = true;
    if (out.perform?.startsWith('handheld-')) this.playedThrough = false;
    if (!f.choosingMusic && !f.panelOpen && out.perform?.startsWith('phone-putdown') && scene.camera.target === 'phone') out.shot = 'main';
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
