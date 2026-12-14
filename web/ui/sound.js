// Decode bundled samples once. Nothing is scheduled while waiting for a file.
const ui = { click: .37, open: 1, close: .44, on: .45, off: 2, send: 1.7, receive: .50 };
const voice = { startup: .6, welcome: .6 * .81 };

export function createSounds({ volume, startupVoice }) {
  const ctx = new AudioContext();
  const master = ctx.createGain();
  master.connect(ctx.destination);
  const samples = new Map();
  for (const [group, levels] of [['ui', ui], ['voice', voice]]) {
    for (const [name, gain] of Object.entries(levels)) {
      if (group === 'voice' && name !== startupVoice) continue;
      const url = new URL('../media/' + group + '/' + name + '.wav', import.meta.url);
      void fetch(url).then(r => {
        if (!r.ok) throw Error(String(r.status));
        return r.arrayBuffer();
      }).then(data => ctx.decodeAudioData(data)).then(buffer => {
        const level = ctx.createGain();
        level.gain.value = gain;
        level.connect(master);
        samples.set(name, { buffer, level });
      }).catch(error => console.warn('音频加载失败', name, error));
    }
  }

  // A message arriving just after a button click still needs its own cue.
  const last = { control: -Infinity, send: -Infinity, receive: -Infinity };
  let speaking;
  const hidden = () => document.hidden || document.body.classList.contains('away');
  function syncVolume() {
    if (hidden()) speaking?.stop();
    master.gain.value = hidden() ? 0 : Math.min(1, volume() * 1.6);
  }
  document.addEventListener('visibilitychange', syncVolume);
  return {
    syncVolume,
    play(name) {
      const sample = samples.get(name);
      if (!sample || hidden() || !volume()) return;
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
      return true;
    },
  };
}
