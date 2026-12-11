// Interface sounds: short soft tones synthesized on the spot (the B set of docs/design/sound-trial.html).
// Their loudness follows the music volume, so turning the music down quiets them too.
export function createSounds({ volume }) {
  let ctx, master;
  function tone({ f, to = f, at = 0, dur = .06, gain = .3, attack = .002 }) {
    const t = ctx.currentTime + at, o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + attack); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    o.connect(g).connect(master); o.start(t); o.stop(t + dur + .02);
  }
  const sounds = {
    click: () => tone({ f: 1100, to: 900, dur: .07, gain: .22, attack: .004 }),
    open: () => { tone({ f: 660, dur: .09, gain: .18, attack: .006 }); tone({ f: 990, at: .06, dur: .12, gain: .16, attack: .006 }); },
    close: () => { tone({ f: 990, dur: .08, gain: .16, attack: .006 }); tone({ f: 660, at: .055, dur: .12, gain: .14, attack: .006 }); },
    on: () => tone({ f: 700, to: 1250, dur: .1, gain: .2, attack: .005 }),
    off: () => tone({ f: 1100, to: 650, dur: .1, gain: .18, attack: .005 }),
    send: () => { tone({ f: 500, to: 1400, dur: .12, gain: .18, attack: .008 }); tone({ f: 1760, at: .09, dur: .08, gain: .08 }); },
    receive: () => { tone({ f: 880, dur: .1, gain: .12, attack: .008 }); tone({ f: 1320, at: .08, dur: .16, gain: .1, attack: .008 }); },
  };
  let last = 0;
  return {
    play(name) {
      const level = volume();
      // Panel and switch sounds often follow the click that caused them; one sound per gesture.
      const now = performance.now();
      if (!level || document.visibilityState !== 'visible' || now - last < 40) return;
      last = now;
      ctx ??= new AudioContext();
      if (!master) { master = ctx.createGain(); master.connect(ctx.destination); }
      master.gain.value = Math.min(1, level * 1.6);
      if (ctx.state === 'suspended') void ctx.resume();
      sounds[name]();
    },
  };
}
