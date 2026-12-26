// The active element and one online lookahead share a single analyser and sound graph.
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
  const primary = new Audio();
  let audio = primary, spare, next, slow = false, delay;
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
  let wantsPlayback = true, request = 0, initialized;
  const listeners = new Set(), failed = new Set();
  let playbackError = false, pending = false, selection = 0, online = false, revision, expired;
  let mode = 'order', history = [];
  const modes = ['order', 'shuffle', 'repeat'];
  const state = () => ({ tracks, playlists, index, playbackError, pending, playbackMode:mode, online, expired, playing: !audio.paused, progress: audio.duration ? audio.currentTime / audio.duration : 0, folder, unavailable });
  let reported = '', coverKey = '', artwork;
  function publish() {
    const track = tracks[index];
    const key = track?.cover ? track.file : '';
    if (key !== coverKey) {
      coverKey = key;
      artwork = undefined;
      if (key) {
        const image = new Image();
        image.onload = () => {
          if (coverKey === key) { artwork = image; publish(); }
        };
        image.src = '/netease/cover/' + encodeURIComponent(key);
      }
    }
    onChange({ ...state(), artwork });
  }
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
      title.textContent = title.title = playbackError;
      artist.hidden = true;
      toggleButton.setAttribute('aria-label', '重试播放');
      toggleButton.querySelector('use').setAttribute('href', '#play');
      return;
    }
    title.textContent = title.title = track.title;
    artist.textContent = artist.title = pending && slow ? '正在连接…' : track.artist;
    artist.hidden = !artist.textContent;
    const paused = audio.paused && !pending;
    toggleButton.setAttribute('aria-label', paused ? '播放' : '暂停');
    toggleButton.querySelector('use').setAttribute('href', paused ? '#play' : '#pause');
    bar.style.width = (state().progress * 100).toFixed(2) + '%';
  }
  function update() {
    render(); publish(); report();
  }
  function clearAudio(player = audio) {
    player.pause();
    player.removeAttribute('src');
    player.load();
  }
  function cancelNext() {
    if (next && spare) clearAudio(spare);
    next = undefined;
  }
  const randomStep = () => 1 + Math.floor(Math.random() * (tracks.length - 1));
  const prepare = (track, player) => desktop.music.prepare(folder, track.file, player === primary ? 0 : 1)
    .catch(() => ({ error:'network' }));
  // Wait for actual listening before touching the next song. A quick skip should
  // never fan out into requests for the rest of a playlist.
  function prepareNext() {
    if (!online || pending || next || tracks.length < 2 || audio.paused || audio.currentTime < 1.5 ||
        mode === 'repeat' || expired || playbackError) return;
    const i = (index + (mode === 'shuffle' ? randomStep() : 1)) % tracks.length;
    const track = tracks[i];
    if (track.blocked) return;
    if (!spare) {
      spare = new Audio();
      bindPlayer(spare);
    }
    const plan = next = { i, track };
    plan.ready = prepare(track, spare).then(result => {
      if (next === plan && result.src) {
        spare.preload = 'auto';
        spare.src = result.src;
      }
      return result;
    });
  }
  function fail(message) {
    cancelNext();
    pending = false;
    playbackError = message;
    clearAudio();
    update();
  }
  async function select(i) {
    const ticket = ++selection;
    clearTimeout(delay);
    index = i;
    pending = slow = false;
    const track = tracks[index];
    const plan = next && track === next.track ? next : null;
    if (!plan) cancelNext();
    if (!track) return clearAudio();
    void desktop.prefs.set({ track:track.file });
    if (online) {
      clearAudio();
      if (!wantsPlayback) return;
      pending = true;
      delay = setTimeout(() => {
        if (ticket === selection && pending) { slow = true; render(); }
      }, 450);
      let result = track.blocked ? { error:'unavailable' } : await (plan?.ready ?? prepare(track, audio));
      if (ticket !== selection) return;
      if (plan && (spare.error || result.error === 'network')) {
        cancelNext();
        result = await prepare(track, audio);
        if (ticket !== selection) return;
      }
      pending = false;
      if (result.error === 'expired') return fail('请在设置的「歌单」中重新登录');
      if (result.error === 'limited') return fail('网易云音乐暂时限制了请求，请稍后再试');
      if (result.error === 'changed') return update();
      if (['trial','unavailable'].includes(result.error)) {
        track.reason = result.error === 'trial' ? '试听' : '不可用';
        return skipFailed();
      }
      if (!result.src) return fail('网易云音乐连接失败，点击重试');
      delete track.reason;
      if (plan && next === plan) {
        next = undefined;
        [audio, spare] = [spare, audio];
        applyVolume();
      } else audio.src = result.src;
    } else audio.src = '/music/' + encodeURIComponent(track.file);
    if (wantsPlayback) await audio.play().catch(error => {
      if (ticket === selection && online && error.name !== 'AbortError') fail('网易云音乐播放失败，点击重试');
    });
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
  function advance(back = false, ended = false) {
    if (mode === 'repeat' && ended) {
      audio.currentTime = 0;
      return audio.play().catch(() => {});
    }
    if (mode !== 'shuffle' || tracks.length < 2) return play(index + (back ? -1 : 1));
    if (back && history.length) return play(history.pop());
    history.push(index);
    if (history.length > tracks.length) history.shift();
    return play(next?.i ?? index + randomStep());
  }
  function toggle() {
    if (index < 0) return;
    if (pending) {
      ++selection;
      pending = wantsPlayback = false;
      return update();
    }
    if (playbackError || (online && !audio.hasAttribute('src'))) return play(index);
    wantsPlayback = audio.paused;
    if (wantsPlayback) void audio.play().catch(() => {}); else audio.pause();
  }
  async function reload() {
    const ticket = ++request;
    initialized ??= desktop.prefs.get().then(prefs => {
      if (modes.includes(prefs.musicMode)) mode = prefs.musicMode;
      savedVolume = prefs.volume ?? .5;
      setVolume(savedVolume);
      return prefs.track;
    });
    const [listing, remembered] = await Promise.all([desktop.music.list(), initialized]);
    if (ticket !== request) return;
    const previous = tracks, previousIndex = index, sameFolder = playableFolder === listing.folder;
    const nextFiles = listing.files ?? listing.tracks?.map(t => t.file);
    const changed = revision !== listing.updated || expired !== listing.expired;
    revision = listing.updated;
    expired = listing.expired;
    online = !!listing.tracks;
    const playlistChanged = nextFiles && (changed || !sameFolder || nextFiles.length !== previous.length || nextFiles.some((file, i) => file !== previous[i].file));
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
      cancelNext();
      const retry = playbackError;
      playbackError = false;
      failed.clear();
      playableFolder = folder;
      history = [];
      tracks = listing.tracks ?? nextFiles.map(file => trackFrom(file));
      const names = new Map(nextFiles.map((file, i) => [file, i]));
      const current = previous[previousIndex]?.file;
      const surviving = sameFolder && !retry ? names.get(current) : undefined;
      if (surviving !== undefined) {
        index = surviving;
        if (expired) { ++selection; fail('请在设置的「歌单」中重新登录'); }
      }
      else if (!tracks.length) select(-1);
      else {
        const successors = sameFolder && current ? [...previous.slice(previousIndex + 1), ...previous.slice(0, previousIndex)] : [];
        const next = successors.map(track => names.get(track.file)).find(i => i !== undefined);
        select(next ?? (!current ? names.get(remembered) : undefined) ?? 0);
      }
    }
    update();
    for (const listener of listeners) listener(state());
    if (!online && nextFiles?.length) void desktop.music.tags(folder).then(tags => {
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
    if (m === 'next') void advance();
    if (m === 'prev') void (audio.currentTime > 3 ? play(index) : advance(true));
  });
  // Only finishing a track or retrying explicitly resets the skip cycle.
  // A decoder may emit 'playing' before it discovers a corrupt frame.
  function skipFailed() {
    failed.add(tracks[index].file);
    for (let step = 1; step < tracks.length; step++) {
      const next = (index + step) % tracks.length;
      if (!tracks[next].blocked && !failed.has(tracks[next].file)) { void select(next); update(); return; }
    }
    fail('歌单中没有可播放的歌曲');
  }
  let tick = 0, analyser, bins, peak = .05, bassAverage = 0, lastBeat = 0;
  function bindPlayer(player) {
    let connected = false;
    player.addEventListener('error', () => {
      if (audio !== player || !player.error || !tracks[index]) return;
      if (online) return fail('网易云音乐播放失败，点击重试');
      skipFailed();
    });
    player.addEventListener('ended', () => {
      if (audio === player && player.ended) void advance(false, true);
    });
    player.addEventListener('pause', () => { if (audio === player) update(); });
    player.addEventListener('play', () => {
      if (audio !== player) return;
      if (!connected) {
        try {
          if (!analyser) {
            analyser = context.createAnalyser();
            analyser.fftSize = 1024; analyser.smoothingTimeConstant = .5;
            analyser.connect(ducking);
            bins = new Uint8Array(analyser.frequencyBinCount);
          }
          context.createMediaElementSource(player).connect(analyser);
          connected = true;
        } catch { /* Keep ordinary playback available if analysis fails. */ }
      }
      void context.resume();
      update();
    });
    player.addEventListener('timeupdate', () => {
      if (audio !== player) return;
      prepareNext();
      bar.style.width = (state().progress * 100).toFixed(2) + '%';
      if (Date.now() - tick > 2000) { tick = Date.now(); publish(); }
    });
  }
  bindPlayer(primary);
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
  return {
    reload, play, toggle, state, level, chime,
    async setMode(value) {
      if (!modes.includes(value)) return;
      await desktop.prefs.set({ musicMode:value });
      if (!pending) cancelNext();
      mode = value;
      history = [];
    },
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
