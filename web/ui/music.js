// Music: the user's folder through the desktop, one audio element, the top-right row.
// Song choice happens on the CRT; this module only reports state to whoever draws it, and
// tells the backend what is playing so she knows (memory only there).
import { icon } from './panel.js';

export function trackFrom(file, tags) {
  const raw = file.replace(/\.[^.]+$/, '');
  const name = raw.replace(/^\d{1,3}(?:\.\s+|\s+-\s+|\s*_\s*)/, '') || raw;
  const cut = name.indexOf(' - ');
  if (cut <= 0) return { file, artist: tags?.artist?.trim() || '', title: tags?.title?.trim() || name };
  const artist = name.slice(0, cut).trim(), title = name.slice(cut + 3).trim();
  // Keep the real filename for playback. Hide the album credit repeated in the title.
  const short = /(?:^|,)STUDY WITH MIKU$/.test(artist) ? title.replace(/ - STUDY WITH MIKU ver\. -$/, '') : title;
  return { file, artist: tags?.artist?.trim() || (tags?.title?.trim() === artist ? '' : artist),
    title: tags?.title?.trim() || short || title || name };
}

export function createMusic({ desktop, api, onChange, onVolume, sounds }) {
  const row = document.getElementById('music');
  const audio = new Audio();
  let volume = .5, savedVolume = .5, playlists = [];
  const output = sounds.output, context = output.context;
  const ducking = context.createGain();
  ducking.connect(sounds.musicOutput);
  function chime(kind) {
    if (!sounds.chime(kind)) return;
    const gain = ducking.gain, now = context.currentTime;
    gain.cancelAndHoldAtTime(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(.25, now + .12);
    gain.setValueAtTime(.25, now + .95);
    gain.linearRampToValueAtTime(1, now + 1.60);
  }
  desktop.pomodoro.onChime(chime);
  const playingPreviews = new Set();
  const applyVolume = () => { audio.volume = volume * (playingPreviews.size ? .15 : 1); };
  function setVolume(value) {
    volume = value;
    applyVolume();
    onVolume?.();
  }
  async function saveVolume() {
    const next = volume;
    try {
      await desktop.prefs.set({ volume:next });
      savedVolume = next;
    } catch (error) {
      if (volume !== next) return;
      setVolume(savedVolume);
      throw error;
    }
  }
  let tracks = [], index = -1, folder = '', playableFolder = '', unavailable = false;
  let wantsPlayback = true, gameActive = false, request = 0, initialized;
  const listeners = new Set(), failed = new Set();
  let playbackError = false;
  const state = () => ({ tracks, playlists, index, playbackError, playing: !audio.paused, progress: audio.duration ? audio.currentTime / audio.duration : 0, folder, unavailable });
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
      <button data-m="prev" aria-label="上一首">${icon('prev')}</button>
      <button class="pp" data-m="pp">${icon('play')}</button>
      <button data-m="next" aria-label="下一首">${icon('next')}</button>
    </span>
    <span class="bar"><i></i></span>`;
  const title = row.querySelector('.tt b'), artist = row.querySelector('.tt span');
  const toggleButton = row.querySelector('.pp'), bar = row.querySelector('.bar i');
  function render() {
    const track = tracks[index];
    row.hidden = !track;
    if (!track) return;
    if (playbackError) {
      title.textContent = title.title = '歌单中没有可播放的歌曲';
      artist.hidden = true;
      toggleButton.setAttribute('aria-label', '重试播放');
      toggleButton.querySelector('use').setAttribute('href', '#play');
      return;
    }
    title.textContent = title.title = track.title;
    artist.textContent = artist.title = track.artist;
    artist.hidden = !track.artist;
    const paused = gameActive ? !wantsPlayback : audio.paused;
    toggleButton.setAttribute('aria-label', gameActive ? (paused ? '返回后播放电台' : '返回后保持电台暂停') : (paused ? '播放' : '暂停'));
    toggleButton.querySelector('use').setAttribute('href', paused ? '#play' : '#pause');
    bar.style.width = (state().progress * 100).toFixed(2) + '%';
  }
  function update() {
    render(); onChange(state()); report();
  }
  function select(i) {
    index = i;
    const track = tracks[index];
    if (track) {
      audio.src = '/music/' + encodeURIComponent(track.file);
      void desktop.prefs.set({ track: track.file });
      if (wantsPlayback && !gameActive) return audio.play().catch(() => {});
    } else {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
  }
  function play(i) {
    failed.clear();
    playbackError = false;
    if (!tracks.length) return;
    wantsPlayback = true;
    const playing = select((i + tracks.length) % tracks.length);
    update();
    return playing;
  }
  function toggle() {
    if (index < 0) return;
    if (playbackError) return play(index);
    if (gameActive) {
      wantsPlayback = !wantsPlayback;
      return render();
    }
    wantsPlayback = audio.paused;
    if (wantsPlayback) void audio.play().catch(() => {}); else audio.pause();
  }
  // Temporarily lend the music bus to the game. Keep the radio element, its
  // playhead and the user's most recent play/pause choice across the round.
  function holdRadio(active) {
    if (gameActive === active) return;
    gameActive = active;
    if (active) {
      audio.pause();
    } else if (wantsPlayback && tracks[index] && !playbackError) {
      void audio.play().catch(() => {});
    }
    render();
  }
  async function reload() {
    const ticket = ++request;
    initialized ??= desktop.prefs.get().then(prefs => {
      savedVolume = prefs.volume ?? .5;
      setVolume(savedVolume);
      return prefs.track;
    });
    const [listing, remembered] = await Promise.all([desktop.music.list(), initialized]);
    if (ticket !== request) return;
    const previous = tracks, previousIndex = index, sameFolder = playableFolder === listing.folder;
    const nextFiles = listing.files;
    const playlistChanged = nextFiles && (!sameFolder || nextFiles.length !== previous.length || nextFiles.some((file, i) => file !== previous[i].file));
    if (folder === listing.folder && unavailable === !!listing.unavailable && !playlistChanged &&
        JSON.stringify(playlists) === JSON.stringify(listing.playlists)) return;
    playlists = listing.playlists;
    folder = listing.folder;
    unavailable = !!listing.unavailable;
    if (unavailable && !sameFolder) {
      tracks = [];
      select(-1);
    }
    if (playlistChanged) {
      const retry = playbackError;
      playbackError = false;
      failed.clear();
      playableFolder = folder;
      tracks = nextFiles.map(file => trackFrom(file));
      const names = new Map(nextFiles.map((file, i) => [file, i]));
      const current = previous[previousIndex]?.file;
      const surviving = sameFolder && !retry ? names.get(current) : undefined;
      if (surviving !== undefined) index = surviving;
      else if (!tracks.length) select(-1);
      else {
        const successors = sameFolder && current ? [...previous.slice(previousIndex + 1), ...previous.slice(0, previousIndex)] : [];
        const next = successors.map(track => names.get(track.file)).find(i => i !== undefined);
        select(next ?? (!current ? names.get(remembered) : undefined) ?? 0);
      }
    }
    update();
    for (const listener of listeners) listener(state());
    if (nextFiles?.length) void desktop.music.tags(folder).then(tags => {
      if (ticket !== request || !tags.length) return;
      const tagged = new Map(tags.map(item => [item.file, item]));
      tracks = nextFiles.map(file => trackFrom(file, tagged.get(file)));
      update();
    }).catch(() => {}); // Tag lookup must never hold up playback or model selection.
  }
  desktop.music.onChanged(() => void reload().catch(() => {}));
  row.addEventListener('click', event => {
    const m = event.target.closest('[data-m]')?.dataset.m;
    if (m === 'pp') toggle();
    if (m === 'next') void play(index + 1);
    if (m === 'prev') void play(audio.currentTime > 3 ? index : index - 1);
  });
  // Only finishing a track or retrying explicitly resets the skip cycle.
  // A decoder may emit 'playing' before it discovers a corrupt frame.
  audio.addEventListener('error', () => {
    if (!audio.error || !tracks[index]) return;
    failed.add(tracks[index].file);
    for (let step = 1; step < tracks.length; step++) {
      const next = (index + step) % tracks.length;
      if (!failed.has(tracks[next].file)) { select(next); update(); return; }
    }
    playbackError = true;
    audio.pause();
    update();
  });
  audio.addEventListener('ended', () => {
    if (!gameActive || wantsPlayback) void play(index + 1);
  });
  audio.addEventListener('play', update);
  audio.addEventListener('pause', update);
  let tick = 0;
  // Loudness for the desk speaker in the room: an analyser on the same element. Once connected, the
  // element plays through this graph, so it is made on the first play (the window allows autoplay).
  let analyser, bins, peak = .05, bassAverage = 0, lastBeat = 0;
  audio.addEventListener('play', () => {
    if (!analyser) {
      try {
        analyser = context.createAnalyser();
        analyser.fftSize = 1024; analyser.smoothingTimeConstant = .5;
        context.createMediaElementSource(audio).connect(analyser);
        analyser.connect(ducking);
        bins = new Uint8Array(analyser.frequencyBinCount);
        audio.addEventListener('play', () => void context.resume());
      } catch { analyser = null; }
    }
  }, { once: true });
  /** The speaker and CRT share one sample. The frequency bins are reused on the next tick. */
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
    return { loud: Math.min(1, all / peak), beat, bins, elapsed: audio.currentTime };
  }
  audio.addEventListener('timeupdate', () => {
    bar.style.width = (state().progress * 100).toFixed(2) + '%';
    if (Date.now() - tick > 2000) { tick = Date.now(); onChange(state()); }
  });
  return {
    reload, play, toggle, state, level, chime,
    gameMusic: { output: ducking, holdRadio },
    switchPlaylist(step) {
      const i = playlists.findIndex(p => p.folder === folder);
      const next = playlists[(i + step + playlists.length) % playlists.length];
      if (next) return desktop.music.edit('select', next.folder);
    },
    subscribe(listener) { listeners.add(listener); listener(state()); return () => listeners.delete(listener); },
    reconnect() { reported = ''; report(); },
    volume: () => volume,
    duck(playing, source = 'panel') {
      if (playing) playingPreviews.add(source); else playingPreviews.delete(source);
      applyVolume();
    },
    setVolume, saveVolume,
  };
}
