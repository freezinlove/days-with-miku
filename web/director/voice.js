// Local frames at 30 fps in the shipped performance. Allow the director to step over a cue.
const actions = {
  'startup-greeting': [234, 'startup'], // lead into the i/u/a/o mouth keys at 238–265
  'chin-rest': [47, 'think', .10],
  'handheld-play': [273, 'win'], // smile peaks at 279
  'fall-asleep': [148, 'sleepy', .40],
};
const incoming = {
  'idle-to-phone': [23, 'notice', .20],
  'phone-pickup': [9, 'notice', .20],
  'handheld-message': [19, 'turn', .20],
  'sleep-message': [86, 'wake', .70],
};

export class VoiceCues {
  constructor(random = Math.random) { this.random = random; }

  /** @param {{action:string, frame?:number, pending?:string|null}} scene */
  step({ action, frame, pending }, phone) {
    if (action !== this.action) {
      this.action = action;
      this.cue = actions[action] ?? (phone?.user ? incoming[action] : undefined);
      if (action === 'phone-reading' && phone?.trigger === 'greeting' && !phone.user)
        this.cue = [1, 'welcome'];
    }
    if (!this.cue || !(frame >= this.cue[0])) return;
    const [at, name, chance = 1] = this.cue;
    // Consume even when silent, including the entire handheld loop.
    this.cue = undefined;
    if (frame > at + 6 || pending || (name === 'win' && phone)) return;
    if (name === 'welcome' && (phone?.user || phone?.trigger !== 'greeting')) return;
    if (chance === 1 || this.random() < chance) return name;
  }
}
