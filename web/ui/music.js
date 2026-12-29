// The active element and one online lookahead share a single analyser and sound graph.
// Song choice happens on the CRT; this module only reports state to whoever draws it, and
// tells the backend what is playing so she knows (memory only there).
import { musicBuffer } from './music-buffer.js';
import { icon } from './panel.js';

export const services = {netease:'网易云音乐', qq:'QQ 音乐', kugou:'酷狗音乐'};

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
  const buffer = musicBuffer(desktop.music, bindPlayer);
  let slow = false, delay, startup, retried = false, resumeAt = 0, timing;
  const loginRequired = '请在设置的「歌单」中重新登录';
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
  const applyVolume = () => { buffer.player.volume = volume * (playingPreviews.size ? .15 : 1); };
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
  // play() clears paused before the stream has any playable data.
  const isPlaying = () => !pending && !buffer.player.paused;
  const state = () => ({ tracks, playlists, index, playbackError, pending, playbackMode:mode, online, expired, playing: isPlaying(), progress: buffer.player.duration ? buffer.player.currentTime / buffer.player.duration : 0, folder, unavailable });
  let reported = '', coverKey = '', artwork, source;
  const platformName = () => services[source];
  const separateAuthorization = () => source === 'netease' || source === 'kugou';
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
        image.src = '/' + source + '/cover/' + encodeURIComponent(key);
      }
    }
    onChange({ ...state(), artwork });
  }
  function report() {
    const track = tracks[index];
    const body = track ? { file: track.file, title: track.title, artist: track.artist || undefined, playing: isPlaying() }
      : { file: '', title: '', playing: false };
    const key = JSON.stringify(body);
    if (key === reported) return;
    reported = key;
    api('/listening', body).catch(() => { reported = ''; });
  }

  // Keep the controls mounted across song changes so focus and release motion survive.
  row.innerHTML = `<span class="tt"><b></b></span>
    <span class="ctl">
      <button data-m="prev" aria-label="上一首">${icon('prev')}</button>
      <button class="pp" data-m="pp">${icon('play')}</button>
      <button data-m="next" aria-label="下一首">${icon('next')}</button>
    </span>
    <span class="bar"><i></i></span>`;
  const title = row.querySelector('.tt b');
  const toggleButton = row.querySelector('.pp'), bar = row.querySelector('.bar i');
  function render() {
    const track = tracks[index];
    row.classList.toggle('connecting', pending && slow);
    row.hidden = !track;
    if (!track) return;
    if (playbackError) {
      title.textContent = title.title = playbackError;
      bar.style.width = '0%';
      toggleButton.setAttribute('aria-label', '重试播放');
      toggleButton.querySelector('use').setAttribute('href', '#play');
      return;
    }
    title.textContent = title.title = track.title;
    const paused = buffer.player.paused && !pending;
    toggleButton.setAttribute('aria-label', pending ? '取消加载' : paused ? '播放' : '暂停');
    toggleButton.querySelector('use').setAttribute('href', paused ? '#play' : '#pause');
    bar.style.width = (state().progress * 100).toFixed(2) + '%';
  }
  function update() {
    render(); publish(); report();
  }
  function watchPlayback() {
    clearTimeout(startup);
    startup = setTimeout(() => {
      ++selection;
      resumeAt = buffer.player.currentTime || resumeAt;
      fail(platformName()+'加载超时，点击重试');
    }, 20000);
  }
  function setPending(value, newTrack = false) {
    if (!value || newTrack) timing = undefined;
    if (pending === value && !newTrack) return;
    clearTimeout(delay);
    clearTimeout(startup);
    slow = false;
    pending = value;
    if (pending) delay = setTimeout(() => { slow = true; render(); }, 450);
    // These providers bound authorization independently of audio startup.
    if (pending && online && !(separateAuthorization() && newTrack)) watchPlayback();
  }
  const randomStep = () => 1 + Math.floor(Math.random() * (tracks.length - 1));
  function prepareNext() {
    if (!online || pending || buffer.nextFile || tracks.length < 2 || buffer.player.paused ||
        buffer.player.currentTime < 1.5 || mode === 'repeat' || expired || playbackError) return;
    const i = (index + (mode === 'shuffle' ? randomStep() : 1)) % tracks.length;
    if (!tracks[i].blocked) void buffer.preload(folder,tracks[i].file);
  }
  function fail(message) {
    setPending(false);
    playbackError = message;
    buffer.reset();
    update();
  }
  async function problem(reason, ticket) {
    if (ticket !== selection || !tracks[index]) return;
    if (reason === 'changed') {
      setPending(false);
      return update();
    }
    if (reason === 'trial' || reason === 'paid' || reason === 'unavailable') {
      tracks[index].reason = reason === 'trial' ? '试听' : reason === 'paid' ? '需付费' : '不可用';
      if (tracks.length === 1) {
        return fail(reason === 'trial' ? '这首歌仅可试听' : reason === 'paid' ? '这首歌需要付费权限' : '这首歌暂不可用，点击重试');
      }
      return skipFailed();
    }
    resumeAt = buffer.player.currentTime || resumeAt;
    if (reason === 'expired' || expired) return fail(loginRequired);
    if (reason === 'timeout') return fail(platformName()+'加载超时，点击重试');
    if (reason === 'denied') return fail(platformName()+'拒绝了播放请求，点击重试');
    if (reason === 'transfer') return fail(platformName()+'连接失败，点击重试');
    if (reason === 'invalid') return fail(platformName()+'返回异常，点击重试');
    if (reason === 'limited') return fail(platformName()+'暂时限制了请求，请稍后再试');
    if (retried || !wantsPlayback) return fail(platformName()+'连接失败，点击重试');
    retried = true;
    setPending(true);
    update();
    await new Promise(done => setTimeout(done, 350));
    if (ticket === selection && wantsPlayback) void select(index, true);
  }
  async function select(i, retry = false) {
    const ticket = ++selection;
    if (!retry) { retried = false; resumeAt = 0; }
    index = i;
    const track = tracks[index];
    setPending(!!track && online && wantsPlayback, !retry || separateAuthorization());
    if (!track) return buffer.reset();
    void desktop.prefs.set({ track:track.file });
    if (online) {
      if (!wantsPlayback) return buffer.reset();
      const start = performance.now();
      const result = track.blocked ? { error:'unavailable' } : await buffer.take(folder,track.file);
      if (ticket !== selection) return;
      if (result.error) return problem(result.error, ticket);
      if (separateAuthorization()) watchPlayback();
      delete tracks[index].reason;
      timing = { start, prepared:performance.now(), preloaded:!!result.buffered };
      if (result.buffered && buffer.player.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) timing.data = timing.prepared;
      if (!result.buffered) buffer.player.src = result.src;
      applyVolume();
      if (resumeAt) buffer.player.currentTime = resumeAt;
    } else {
      buffer.discard();
      buffer.player.src = '/music/' + encodeURIComponent(track.file);
    }
    const player = buffer.player;
    if (wantsPlayback) await player.play().catch(error => {
      // Media errors are handled by the element once, including decoder failures.
      if (ticket === selection && online && !player.error && error.name !== 'AbortError')
        fail(platformName()+'播放失败，点击重试');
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
      buffer.player.currentTime = 0;
      return buffer.player.play().catch(() => {});
    }
    if (mode !== 'shuffle' || tracks.length < 2) return play(index + (back ? -1 : 1));
    if (back && history.length) return play(history.pop());
    history.push(index);
    if (history.length > tracks.length) history.shift();
    const planned = buffer.nextFile && tracks.findIndex(t => t.file === buffer.nextFile);
    return play(planned >= 0 ? planned : index + randomStep());
  }
  function toggle() {
    if (index < 0) return;
    if (pending) {
      ++selection;
      wantsPlayback = false;
      setPending(false);
      // Cancel a cold start, but keep the position when pausing mid-song buffering.
      if (buffer.player.currentTime && !buffer.player.error) buffer.player.pause();
      else buffer.reset();
      return update();
    }
    if (online && playbackError && resumeAt) {
      retried = playbackError = false;
      wantsPlayback = true;
      void select(index,true);
      return update();
    }
    if (playbackError || (online && !buffer.player.hasAttribute('src'))) return play(index);
    wantsPlayback = buffer.player.paused;
    if (wantsPlayback) void buffer.player.play().catch(() => {}); else buffer.player.pause();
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
    const restored = expired && !listing.expired;
    const changed = revision !== listing.updated || expired !== listing.expired;
    revision = listing.updated;
    expired = listing.expired;
    source = listing.source;
    online = Object.hasOwn(services,source);
    const playlistChanged = nextFiles && (changed || !sameFolder || nextFiles.length !== previous.length || nextFiles.some((file, i) => file !== previous[i].file));
    if (folder === listing.folder && unavailable === !!listing.unavailable && !playlistChanged &&
        JSON.stringify(playlists) === JSON.stringify(listing.playlists)) return;
    playlists = listing.playlists;
    folder = listing.folder;
    unavailable = !!listing.unavailable;
    if (unavailable && !sameFolder) {
      tracks = [];
      playableFolder = '';
      select(-1);
    }
    if (playlistChanged) {
      playableFolder = folder;
      tracks = listing.tracks ?? nextFiles.map(file => trackFrom(file));
      const names = new Map(nextFiles.map((file, i) => [file, i]));
      const current = previous[previousIndex]?.file;
      const surviving = sameFolder && (online || !playbackError) ? names.get(current) : undefined;
      if (!sameFolder || nextFiles.length !== previous.length || nextFiles.some((file,i) => previous[i]?.file !== file)) history = [];
      if (surviving !== undefined) {
        index = surviving;
        const queued = names.get(buffer.nextFile);
        if (expired || queued === undefined || tracks[queued].blocked ||
            (mode !== 'shuffle' && queued !== (index + 1) % tracks.length)) buffer.discard();
        if (restored && playbackError === loginRequired) {
          playbackError = retried = false;
          if (wantsPlayback) void select(index,true);
        }
      } else {
        playbackError = false;
        failed.clear();
        buffer.discard();
        if (!tracks.length) select(-1);
        else {
          const successors = sameFolder && current ? [...previous.slice(previousIndex + 1), ...previous.slice(0, previousIndex)] : [];
          const next = successors.map(track => names.get(track.file)).find(i => i !== undefined);
          select(next ?? (!current ? names.get(remembered) : undefined) ?? 0);
        }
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
    if (m === 'prev') void (buffer.player.currentTime > 3 ? play(index) : advance(true));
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
    player.addEventListener('error', async () => {
      if (buffer.player !== player || !player.error || !tracks[index]) return;
      if (!online) return skipFailed();
      const ticket = selection;
      let reason = 'network';
      if (player.error.code === MediaError.MEDIA_ERR_DECODE) reason = 'unavailable';
      else {
        const networkError = player.error.code === MediaError.MEDIA_ERR_NETWORK;
        reason = await desktop.music.problem(player.getAttribute('src')).catch(() => 'network');
        if (networkError && reason === 'unavailable') reason = 'network';
      }
      void problem(reason, ticket);
    });
    player.addEventListener('ended', () => {
      if (buffer.player === player && player.ended) void advance(false, true);
    });
    player.addEventListener('pause', () => { if (buffer.player === player) update(); });
    player.addEventListener('waiting', () => {
      if (buffer.player !== player || !online || !wantsPlayback || pending || player.paused || player.ended) return;
      setPending(true);
      update();
    });
    player.addEventListener('loadeddata', () => {
      if (timing && buffer.player === player) timing.data = performance.now();
    });
    player.addEventListener('playing', () => {
      if (buffer.player !== player || !pending || player.paused || player.error) return;
      // Keep one anonymous startup sample per service in the local Performance timeline.
      if (timing) {
        const {start,prepared,data,preloaded} = timing;
        const name = 'music:'+source;
        performance.clearMeasures(name);
        performance.measure(name,{start,detail:{preloaded,prepareMs:prepared-start,
          firstDataMs:data == null ? null : data-prepared}});
      }
      setPending(false);
      update();
    });
    player.addEventListener('play', () => {
      if (buffer.player !== player) return;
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
      if (buffer.player !== player) return;
      prepareNext();
      bar.style.width = (state().progress * 100).toFixed(2) + '%';
      if (Date.now() - tick > 2000) { tick = Date.now(); publish(); }
    });
  }
  /** The speaker and CRT share one sample. The frequency bins are reused on the next tick. */
  function level() {
    if (!analyser || !isPlaying()) return { loud: 0, beat: 0 };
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
    return { loud: Math.min(1, all / peak), beat, bins, elapsed: buffer.player.currentTime };
  }
  return {
    reload, play, toggle, state, level, chime,
    async setMode(value) {
      if (!modes.includes(value)) return;
      await desktop.prefs.set({ musicMode:value });
      buffer.discard();
      mode = value;
      history = [];
    },
    async selectPlaylist(key) {
      await desktop.music.edit('select',key);
      await reload();
      if (folder === key && index >= 0 && buffer.player.paused && !pending) void play(index);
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
