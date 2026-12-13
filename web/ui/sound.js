// Decode bundled samples once. Nothing is scheduled while waiting for a file.
const ui = { click: .37, open: 1, close: .44, on: .45, off: 2, send: 1.7, receive: .50 };
const voice = { startup: 1, welcome: .81, notice: .76, think: .8, win: .68, turn: .76, sleepy: .81, wake: .81 };

export function createSounds({ volume }) {
  const ctx = new AudioContext();
  const master = ctx.createGain();
  master.connect(ctx.destination);
  const samples = new Map();
  for (const [group, levels] of [['ui', ui], ['voice', voice]]) {
    for (const [name, gain] of Object.entries(levels)) {
      const url = new URL('../media/' + group + '/' + name + '.wav', import.meta.url);
      void fetch(url).then(r => {
        if (!r.ok) throw Error(String(r.status));
        return r.arrayBuffer();
      }).then(data => ctx.decodeAudioData(data)).then(buffer => {
        const level = ctx.createGain();
        level.gain.value = group === 'voice' ? gain * .75 : gain;
        level.connect(master);
        samples.set(name, { buffer, level });
      }).catch(error => console.warn('音频加载失败', name, error));
    }
  }

  // A message arriving just after a button click still needs its own cue.
  const last = { control: -Infinity, send: -Infinity, receive: -Infinity };
  let speaking;
  function syncVolume() {
    master.gain.value = document.hidden ? 0 : Math.min(1, volume() * 1.6);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) speaking?.stop();
    syncVolume();
  });
  return {
    syncVolume,
    play(name) {
      const sample = samples.get(name);
      if (!sample || document.hidden || !volume()) return;
      const isVoice = Object.hasOwn(voice, name);
      if (isVoice) {
        if (speaking) return;
      } else {
        const now = performance.now();
        const key = name === 'send' || name === 'receive' ? name : 'control';
        if (now - last[key] < 40) return;
        last[key] = now;
      }
      syncVolume();
      if (ctx.state === 'suspended') void ctx.resume();
      const source = ctx.createBufferSource();
      source.buffer = sample.buffer;
      source.connect(sample.level);
      if (isVoice) {
        speaking = source;
        source.onended = () => { speaking = undefined; };
      }
      source.start();
    },
  };
}
