// Decode bundled samples once. Nothing is scheduled while waiting for a file.
const ui = { click: .74, open: 1.4, close: .62, on: .63, off: 2.8, send: 2.4, receive: .70, touch: .68, crt: 1.15 };
const alerts = { SeDeviceFound_Dtt: 4.75, SeDialogOpen_Accent: 2.8 };
const voice = { startup: .94, welcome: .76 };

const defaults = { volume: .5, musicVolume: 1, voiceVolume: 1, effectsVolume: 1, chimeVolume: 1 };

export function createSounds({ startupVoice, prefs, savePrefs, onMusicVolume }) {
  const levels = { ...defaults };
  for (const key of Object.keys(levels)) {
    if (Number.isFinite(prefs[key])) levels[key] = Math.max(0, Math.min(1, prefs[key]));
  }
  const saved = { ...levels };
  const ctx = new AudioContext();
  function bus(parent, value) {
    const node = ctx.createGain();
    node.gain.value = value;
    node.connect(parent);
    return node;
  }
  function ramp(node, value, seconds = .02) {
    const now = ctx.currentTime;
    node.gain.cancelAndHoldAtTime(now);
    node.gain.setValueAtTime(node.gain.value, now);
    node.gain.linearRampToValueAtTime(value, now + seconds);
  }
  // The room, music and games share a fade. Timer alerts bypass automatic muting.
  const output = bus(ctx.destination, 1);
  const chimeOutput = bus(ctx.destination, levels.chimeVolume);
  // Keep the old sample calibration and ceiling *before* applying the user's mix.
  const sampleGain = () => Math.min(1, levels.volume * 1.6);
  const effects = bus(output, sampleGain() * levels.effectsVolume);
  const voices = bus(output, sampleGain() * levels.voiceVolume);
  const voiceOutput = bus(voices, .94);
  const effectsVolume = () => levels.volume * levels.effectsVolume;
  const musicVolume = () => levels.volume * levels.musicVolume;
  // The playlist connects here before analysis. Game soundtracks share the
  // ducking below, but use the game's own effects volume instead.
  const radioLevel = ctx.createGain();
  radioLevel.gain.value = musicVolume();
  // Voice and timer releases must not cancel each other.
  const chimeDucking = bus(output, 1);
  const musicOutput = bus(chimeDucking, .45);
  let voicing = false, ducked = false;
  function duckVoice(active) {
    voicing = active;
    const next = active && levels.voiceVolume > 0 && levels.volume > 0;
    if (next === ducked) return;
    ducked = next;
    ramp(musicOutput, ducked ? .45 * .45 : .45, ducked ? .1 : .6);
  }
  function setVolume(key, value) {
    if (levels[key] === value) return;
    levels[key] = value;
    if (key === 'volume' || key === 'effectsVolume') ramp(effects, sampleGain() * levels.effectsVolume);
    if (key === 'volume' || key === 'voiceVolume') {
      ramp(voices, sampleGain() * levels.voiceVolume);
      duckVoice(voicing);
    }
    if (key === 'volume' || key === 'musicVolume') {
      ramp(radioLevel, musicVolume());
      onMusicVolume();
    }
    if (key === 'chimeVolume') {
      ramp(chimeOutput, value);
      if (!value && ringing) {
        ringing.stop(ctx.currentTime + .02);
        ringing = undefined;
        ramp(chimeDucking, 1, .1);
      }
    }
  }
  async function saveVolume(key) {
    const value = levels[key];
    try {
      await savePrefs({ [key]: value });
      saved[key] = value;
    } catch (error) {
      if (levels[key] !== value) return;
      setVolume(key, saved[key]);
      throw error;
    }
  }
  let timer, fadingTo;
  function audioState({ muteAway, background }) {
    const silent = muteAway && background;
    if (fadingTo === silent) return;
    fadingTo = silent;
    clearTimeout(timer);
    const apply = () => ramp(output, silent ? 0 : 1, silent ? .45 : .65);
    if (silent) timer = setTimeout(apply, 150);
    else apply();
  }
  let ringing;
  function chime(kind) {
    // Moving the slider already adjusts a playing sample. A real phase
    // change takes priority over a preview, even when the room is hidden.
    if (kind === 'preview' && (ringing || hidden())) return false;
    const sample = samples.get(kind === 'work' ? 'SeDialogOpen_Accent' : 'SeDeviceFound_Dtt');
    if (!sample || !levels.chimeVolume) return false;
    void ctx.resume();
    ringing?.stop();
    const source = ctx.createBufferSource();
    ringing = source;
    source.onended = () => { if (ringing === source) ringing = undefined; };
    source.buffer = sample.buffer;
    source.connect(sample.level);
    const now = ctx.currentTime;
    source.start(now + .12);
    ramp(chimeDucking, .25, .12);
    chimeDucking.gain.setValueAtTime(.25, now + .95);
    chimeDucking.gain.linearRampToValueAtTime(1, now + 1.60);
    return true;
  }
  const samples = new Map();
  for (const [group, clips, target] of [['ui', ui, effects], ['voice', voice, voices], ['ui', alerts, chimeOutput]]) {
    for (const [name, gain] of Object.entries(clips)) {
      if (group === 'voice' && name !== startupVoice) continue;
      const url = new URL('../media/' + group + '/' + name + '.wav', import.meta.url);
      void fetch(url).then(r => {
        if (!r.ok) throw Error(String(r.status));
        return r.arrayBuffer();
      }).then(data => ctx.decodeAudioData(data)).then(buffer => {
        samples.set(name, { buffer, level: bus(target, gain) });
      }).catch(error => console.warn('音频加载失败', name, error));
    }
  }

  // A message arriving just after a button click still needs its own cue.
  const last = { control: -Infinity, send: -Infinity, receive: -Infinity };
  let speaking;
  const hidden = () => document.hidden || document.body.classList.contains('away');
  return {
    volume: key => levels[key], setVolume, saveVolume, effectsVolume, musicVolume, radioLevel,
    output, chime, voiceOutput, musicOutput, duckVoice,
    canSpeak: () => !speaking && !hidden(),
    audioState,
    play(name, onVoiceEnd) {
      const sample = samples.get(name);
      const isVoice = Object.hasOwn(voice, name);
      if (!sample || hidden() || (!isVoice && !effectsVolume())) return;
      if (isVoice) {
        if (speaking) return;
      } else {
        const now = performance.now();
        const key = name === 'send' || name === 'receive' ? name : 'control';
        if (now - last[key] < 40) return;
        last[key] = now;
      }
      if (ctx.state === 'suspended') void ctx.resume();
      const source = ctx.createBufferSource();
      source.buffer = sample.buffer;
      source.connect(sample.level);
      if (isVoice) {
        speaking = source;
        duckVoice(true);
        source.onended = () => { speaking = undefined; duckVoice(false); onVoiceEnd?.(Date.now()); };
      }
      source.start();
      return true;
    },
  };
}
