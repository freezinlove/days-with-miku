// Music: the user's folder through the desktop, one audio element, the top-right row.
// Song choice happens on the CRT; this module only reports state to whoever draws it, and
// tells the backend what is playing so she knows (memory only there).
import { escapeHtml as esc } from './markdown.js';

const icon = (id, cls = 'i') => `<svg class="${cls}"><use href="#${id}"/></svg>`;
export function trackFrom(file) {
  const name = file.replace(/\.[^.]+$/, '');
  const cut = name.indexOf(' - ');
  return cut > 0 ? { file, artist: name.slice(0, cut).trim(), title: name.slice(cut + 3).trim() } : { file, artist: '', title: name };
}

export function createMusic({ desktop, api, onChange, onOpenCrt }) {
  const row = document.getElementById('music');
  const audio = new Audio();
  let volume = .6;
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

  function render() {
    const track = tracks[index];
    row.hidden = !track;
    if (!track) return;
    row.innerHTML = `<span class="tt" data-crt title="在 CRT 上选歌"><b>${esc(track.title)}</b><span>${esc(track.artist)}</span></span>
      <span class="ctl"><button data-m="prev" title="上一首">${icon('prev')}</button><button class="pp" data-m="pp" title="${audio.paused ? '播放' : '暂停'}">${icon(audio.paused ? 'play' : 'pause', '')}</button><button data-m="next" title="下一首">${icon('next')}</button></span>
      <span class="bar"><i style="width:${(state().progress * 100).toFixed(2)}%"></i></span>`;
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
    volume = prefs.volume ?? .6; applyVolume();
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
    if (event.target.closest('[data-crt]')) return onOpenCrt();
    const m = event.target.closest('[data-m]')?.dataset.m;
    if (m === 'pp') audio.paused ? audio.play().catch(() => {}) : audio.pause();
    if (m === 'next') void play(index + 1);
    if (m === 'prev') void play(audio.currentTime > 3 ? index : index - 1);
  });
  audio.addEventListener('ended', () => void play(index + 1));
  audio.addEventListener('play', () => { render(); onChange(state()); report(); });
  audio.addEventListener('pause', () => { render(); onChange(state()); report(); });
  let tick = 0;
  audio.addEventListener('timeupdate', () => {
    const bar = row.querySelector('.bar i');
    if (bar) bar.style.width = (state().progress * 100).toFixed(2) + '%';
    if (Date.now() - tick > 2000) { tick = Date.now(); onChange(state()); }
  });
  return {
    reload, play, state,
    /** Her miku:music/<file> link: plays only when the user clicks it. */
    async playFile(file) {
      const i = tracks.findIndex(track => track.file === file);
      if (i < 0) throw new Error('音乐文件夹里没有 ' + file);
      await play(i);
    },
    duck(playing, source = 'panel') {
      if (playing) playingPreviews.add(source); else playingPreviews.delete(source);
      applyVolume();
    },
    setVolume(value) { volume = value; applyVolume(); void desktop.prefs.set({ volume: value }); },
  };
}
