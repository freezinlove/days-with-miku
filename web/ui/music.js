// Music: the user's folder through the desktop, one audio element, the top-right row.
// Song choice happens on the CRT; this module only reports state to whoever draws it, and
// tells the backend what is playing so she knows (memory only there).
import { icon } from './panel.js';

export function trackFrom(file) {
  const name = file.replace(/\.[^.]+$/, '');
  const cut = name.indexOf(' - ');
  return cut > 0 ? { file, artist: name.slice(0, cut).trim(), title: name.slice(cut + 3).trim() } : { file, artist: '', title: name };
}

export function createMusic({ desktop, api, onChange, onVolume }) {
  const row = document.getElementById('music');
  const audio = new Audio();
  let volume = .3;
  const playingPreviews = new Set();
  const applyVolume = () => { audio.volume = volume * (playingPreviews.size ? .15 : 1); };
  let tracks = [], index = -1, folder = '';
  const state = () => ({ tracks, index, playing: !audio.paused, progress: audio.duration ? audio.currentTime / audio.duration : 0, folder });
  let reported = '';
  function report() {
    const track = tracks[index];
    const body = track ? { file: track.file, title: track.title, artist: track.artist || undefined, playing: !audio.paused }
      : { file: '', title: '', playing: false };
    const key = JSON.stringify(body);
    if (key === reported) return;
    reported = key;
    api('/listening', body).catch(() => { reported = ''; });
  }

  // Keep the controls mounted across song changes so focus and release motion survive.
  row.innerHTML = `<span class="tt"><b></b><span></span></span>
    <span class="ctl">
      <button data-m="prev" title="上一首" aria-label="上一首">${icon('prev')}</button>
      <button class="pp" data-m="pp">${icon('play')}</button>
      <button data-m="next" title="下一首" aria-label="下一首">${icon('next')}</button>
    </span>
    <span class="bar"><i></i></span>`;
  const title = row.querySelector('.tt b'), artist = row.querySelector('.tt span');
  const toggle = row.querySelector('.pp'), bar = row.querySelector('.bar i');
  function render() {
    const track = tracks[index];
    row.hidden = !track;
    if (!track) return;
    title.textContent = title.title = track.title;
    artist.textContent = artist.title = track.artist;
    artist.hidden = !track.artist;
    toggle.title = audio.paused ? '播放' : '暂停';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.querySelector('use').setAttribute('href', audio.paused ? '#play' : '#pause');
    bar.style.width = (state().progress * 100).toFixed(2) + '%';
  }
  async function play(i) {
    if (!tracks.length) return;
    index = (i + tracks.length) % tracks.length;
    audio.src = '/music/' + encodeURIComponent(tracks[index].file);
    await audio.play().catch(() => {});
    void desktop.prefs.set({ track: tracks[index].file });
    render(); onChange(state()); report();
  }
  async function reload() {
    const listing = await desktop.music.list();
    folder = listing.folder;
    tracks = listing.files.map(trackFrom);
    const prefs = await desktop.prefs.get();
    volume = prefs.volume ?? .3; applyVolume();
    const remembered = tracks.findIndex(t => t.file === prefs.track);
    index = tracks.length ? Math.max(0, remembered) : -1;
    if (index >= 0) {
      audio.src = '/music/' + encodeURIComponent(tracks[index].file);
      // Music is on whenever the room opens; only the last song is remembered.
      await audio.play().catch(() => {});
    }
    render(); onChange(state()); report();
  }
  row.addEventListener('click', event => {
    const m = event.target.closest('[data-m]')?.dataset.m;
    if (m === 'pp') audio.paused ? audio.play().catch(() => {}) : audio.pause();
    if (m === 'next') void play(index + 1);
    if (m === 'prev') void play(audio.currentTime > 3 ? index : index - 1);
  });
  audio.addEventListener('ended', () => void play(index + 1));
  audio.addEventListener('play', () => { render(); onChange(state()); report(); });
  audio.addEventListener('pause', () => { render(); onChange(state()); report(); });
  let tick = 0;
  // Loudness for the desk speaker in the room: an analyser on the same element. Once connected, the
  // element plays through this graph, so it is made on the first play (the window allows autoplay).
  let analyser, bins, peak = .05, bassAverage = 0, lastBeat = 0;
  audio.addEventListener('play', () => {
    if (!analyser) {
      try {
        const context = new AudioContext();
        analyser = context.createAnalyser();
        analyser.fftSize = 1024; analyser.smoothingTimeConstant = .5;
        context.createMediaElementSource(audio).connect(analyser);
        analyser.connect(context.destination);
        bins = new Uint8Array(analyser.frequencyBinCount);
        audio.addEventListener('play', () => void context.resume());
      } catch { analyser = null; }
    }
  }, { once: true });
  /** {loud, beat}, each 0..1; loudness follows the track's own peak so quiet songs still move. */
  function level() {
    if (!analyser || audio.paused) return { loud: 0, beat: 0 };
    analyser.getByteFrequencyData(bins);
    const mean = (from, to) => { let sum = 0; for (let i = from; i < to; i++) sum += bins[i]; return sum / (to - from) / 255; };
    const all = mean(1, 200), bass = mean(1, 8);
    peak = Math.max(all, peak * .998, .05);
    let beat = 0;
    const now = performance.now();
    if (bassAverage && bass > bassAverage * 1.25 && bass > .2 && now - lastBeat > 180) {
      beat = Math.min(1, (bass / bassAverage - 1) * 2.5); lastBeat = now;
    }
    bassAverage = bassAverage ? bassAverage * .88 + bass * .12 : bass;
    return { loud: Math.min(1, all / peak), beat };
  }
  audio.addEventListener('timeupdate', () => {
    bar.style.width = (state().progress * 100).toFixed(2) + '%';
    if (Date.now() - tick > 2000) { tick = Date.now(); onChange(state()); }
  });
  return {
    reload, play, state, level,
    reconnect() { reported = ''; report(); },
    volume: () => volume,
    duck(playing, source = 'panel') {
      if (playing) playingPreviews.add(source); else playingPreviews.delete(source);
      applyVolume();
    },
    setVolume(value) { volume = value; applyVolume(); onVolume?.(); void desktop.prefs.set({ volume: value }); },
  };
}
