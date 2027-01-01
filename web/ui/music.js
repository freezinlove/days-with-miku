// The selected row can change before the audible song does. Report the latter
// to the companion and hand off only after the candidate has usable audio.
import { musicBuffer } from './music-buffer.js';
import { musicArtwork } from './music-artwork.js';
import { icon } from './panel.js';

export const services = {netease:'网易云音乐', qq:'QQ 音乐', kugou:'酷狗音乐'};

// A separate gain keeps transport fades independent of volume, voice ducking
// and the crossfade between tracks. A quick resume cancels the pending pause.
function musicFader(context, output) {
  const input=context.createGain();
  input.connect(output);
  const gain=input.gain;
  gain.value=0;
  let open=false, timer, onSilent;
  function ramp(target, seconds) {
    const now=context.currentTime;
    gain.cancelAndHoldAtTime(now);
    gain.setValueAtTime(gain.value,now);
    gain.linearRampToValueAtTime(target,now+seconds);
  }
  return {
    input,
    fadeIn() {
      if (open) return;
      clearTimeout(timer);
      timer=onSilent=undefined;
      open=true;
      ramp(1,.22);
    },
    fadeOut(after) {
      // A save/exit may replace a pause while the same fade is underway.
      if (timer!=null) { onSilent=after; return; }
      if (!open) return after();
      open=false;
      ramp(0,.16);
      onSilent=after;
      timer=setTimeout(()=>{
        const done=onSilent;
        timer=onSilent=undefined;
        done();
      },170);
    },
    dispose() { clearTimeout(timer); input.disconnect(); },
  };
}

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
  const covers = musicArtwork(() => onChange(state()));
  let startup, deadline, retried = false, resumeAt = 0, timing, loadingFolder, switching=0;
  let outgoing, fade, ratio=1, lastSave=0, reconnectPending=false;
  const positions=new Map();
  const loginRequired = '请在设置的「歌单」中重新登录';
  let volume = .5, savedVolume = .5, playlists = [];
  const output = sounds.output, context = output.context;
  const ducking = context.createGain();
  ducking.connect(sounds.musicOutput);
  const radio=musicFader(context,ducking);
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
  function applyVolume() {
    const gain=volume*(playingPreviews.size ? .15 : 1);
    if (buffer.active) buffer.active.player.volume=gain*ratio;
    if (outgoing) outgoing.volume=gain*(1-ratio);
  }
  function finishFade() {
    clearInterval(fade);
    ratio=1;
    const old=outgoing;
    outgoing=undefined;
    old?.pause();
    applyVolume();
  }
  function crossfade(old) {
    if (!old || old.paused || !wantsPlayback) return finishFade();
    outgoing=old;
    const start=performance.now();
    function step() {
      ratio=Math.min(1,(performance.now()-start)/180);
      applyVolume();
      if (ratio===1) finishFade();
    }
    fade=setInterval(step,16);
    step();
  }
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
  let gameActive = false, awayPaused = false, deferredSelection = false;
  const held = () => gameActive || awayPaused;
  const shouldPlay = () => wantsPlayback && !held();
  const listeners = new Set(), failed = new Set();
  let playbackError = false, pending = false, selection = 0, online = false, revision, expired;
  let mode = 'order', history = [];
  const modes = ['order', 'shuffle', 'repeat'];
  const isPlaying = () => shouldPlay() && !!buffer.active && !buffer.active.player.paused && !buffer.active.player.ended && !buffer.active.player.error;
  const sameTrack = () => buffer.active?.folder===folder && buffer.active.file===tracks[index]?.file;
  const state = () => {
    const active=buffer.active, player=active?.player;
    return {tracks,playlists,index,artwork:covers.image,playbackError,pending:pending || !!loadingFolder,playbackMode:mode,online,expired,
      playing:isPlaying(),progress:player?.duration ? player.currentTime/player.duration : 0,folder,unavailable,
      activeFolder:active?.folder,activeFile:active?.file,activeTitle:active?.track?.title,
      loadingFolder:loadingFolder || (pending ? folder : undefined)};
  };
  function remember(force=false) {
    const active=buffer.active;
    if (!active || (!force && Date.now()-lastSave<10000)) return;
    const player=active.player;
    const seconds=player.ended || player.duration-player.currentTime<1 ? 0 : player.currentTime || 0;
    const last=positions.get(active.folder);
    positions.set(active.folder,{file:active.file,seconds});
    lastSave=Date.now();
    if (last?.file===active.file && Math.floor(last.seconds)===Math.floor(seconds)) return;
    void desktop.music.remember(active.folder,active.file,seconds).catch(()=>{});
  }
  let reported = '', source;
  const platformName = () => services[source] || '音乐';
  const separateAuthorization = () => source === 'netease' || source === 'kugou';
  const startDeadline = () => performance.now()+(source==='netease'?45000:source==='kugou'?40000:20000);
  function publish() {
    covers.sync(source,folder,revision,tracks[index],buffer.queued.map(p=>p.track));
    onChange(state());
  }
  function report() {
    const track = buffer.active?.track ?? tracks[index];
    const body = track ? { file: track.file, title: track.title, artist: track.artist || undefined, playing: isPlaying() }
      : { file: '', title: '', playing: false };
    const key = JSON.stringify(body);
    if (key === reported) return;
    reported = key;
    api('/listening', body).catch(() => { reported = ''; });
  }

  // Keep the controls mounted across song changes so focus and release motion survive.
  row.innerHTML = `<span class="tt"><b aria-live="polite"></b></span>
    <span class="ctl">
      <button data-m="prev" aria-label="上一首">${icon('prev')}</button>
      <button class="pp" data-m="pp">${icon('play')}</button>
      <button data-m="next" aria-label="下一首">${icon('next')}</button>
    </span>
    <span class="bar"><i></i></span>`;
  const title = row.querySelector('.tt b');
  const toggleButton = row.querySelector('.pp'), bar = row.querySelector('.bar i');
  function render() {
    const track=tracks[index];
    const loading=!!loadingFolder || pending;
    const prior=buffer.active && (loadingFolder || !sameTrack());
    row.classList.toggle('connecting',loading);
    row.hidden=!track && !loading && !buffer.active;
    const name=playlists.find(p=>p.folder===loadingFolder)?.name || track?.title || buffer.active?.track?.title || '';
    title.title=title.textContent=playbackError || (loading ? '正在加载 '+name : name);
    const retry=!!playbackError && !!prior;
    if (retry) {
      title.setAttribute('role','button');
      title.tabIndex=0;
    } else { title.removeAttribute('role'); title.removeAttribute('tabindex'); }
    const playing=isPlaying();
    const cancel=!held() && wantsPlayback && loading && !prior;
    const canPause=held() || (loading && prior) ? wantsPlayback : playing;
    const label=cancel ? '取消加载' : playbackError && !prior ? '重试播放' : canPause ? '暂停' : '播放';
    toggleButton.setAttribute('aria-label',gameActive && !playbackError ?
      (canPause ? '返回后保持电台暂停' : '返回后播放电台') : label);
    toggleButton.querySelector('use').setAttribute('href',canPause || cancel ? '#pause' : '#play');
    bar.style.width=(state().progress*100).toFixed(2)+'%';
  }
  function update() {
    render(); publish(); report();
    for (const listener of listeners) listener(state());
  }
  function watchPlayback(authorization=false) {
    clearTimeout(startup);
    const remaining=deadline-performance.now();
    startup=setTimeout(()=>void problem('timeout',selection),Math.max(1,authorization ? remaining : Math.min(20000,remaining)));
  }
  function setPending(value, newTrack=false) {
    if (!value || newTrack) timing=undefined;
    if (pending===value && !newTrack) return;
    clearTimeout(startup);
    pending=value;
    if (pending) watchPlayback(separateAuthorization() && newTrack);
  }
  const randomStep = () => 1 + Math.floor(Math.random() * (tracks.length - 1));
  function healthy(el) {
    if (el.readyState<HTMLMediaElement.HAVE_FUTURE_DATA || el.seeking) return false;
    for (let i=0;i<el.buffered.length;i++) {
      if (el.buffered.start(i)<=el.currentTime && el.buffered.end(i)-el.currentTime>=Math.min(4,el.duration-el.currentTime)-.1) return true;
    }
    return false;
  }
  const trackReasons={trial:'仅试听',vip:'需会员',purchase:'需购买',paid:'需付费',restricted:'权限受限',unavailable:'暂不可用'};
  let preloadSkips=0;
  function nextInOrder(available) {
    for (let step=1;step<tracks.length;step++) {
      const i=(index+step)%tracks.length;
      if (available(i)) return i;
    }
  }
  const playable=i=>!tracks[i].blocked && !tracks[i].reason;
  async function prepareNext() {
    const queue=buffer.queued;
    if (!online || pending || loadingFolder || queue.length>=2 || preloadSkips>=2 || tracks.length<2 || !sameTrack() ||
        !isPlaying() || buffer.player.currentTime<1.5 || mode==='repeat' || expired || playbackError ||
        !healthy(buffer.player) || queue.some(p=>p.loading || !healthy(p.player))) return;
    const available=i=>i!==index && playable(i) && !queue.some(p=>p.file===tracks[i].file);
    let next;
    if (mode==='shuffle') {
      const options=tracks.map((_,i)=>i).filter(available);
      next=options[Math.floor(Math.random()*options.length)];
    } else next=nextInOrder(available);
    if (next==null) return;
    const track=tracks[next];
    const result=await buffer.preload(folder,track.file);
    if (tracks[next]!==track) return;
    const plan=queue.find(p=>p.file===track.file);
    if (!plan) return; // Cancelled or taken over by foreground playback.
    if (result?.src) {
      plan.track=track;
      publish();
      return;
    }
    const reason=trackReasons[result?.error];
    // Only a definite track refusal frees a slot. Stop after two skips per
    // playing track instead of probing a whole restricted playlist.
    if (!reason) return;
    buffer.forget(p=>p===plan);
    track.reason=reason;
    preloadSkips++;
    update();
  }
  function fail(message) {
    ++selection;
    setPending(false);
    playbackError=message;
    buffer.cancel();
    buffer.discard();
    if (sameTrack() && (buffer.player.error || buffer.player.readyState<HTMLMediaElement.HAVE_FUTURE_DATA)) buffer.reset();
    update();
  }
  async function problem(reason,ticket) {
    if (ticket!==selection || !tracks[index]) return;
    if (reason==='changed') {
      setPending(false);
      buffer.cancel();
      return update();
    }
    const label=trackReasons[reason];
    if (label) {
      tracks[index].reason=label;
      if (tracks.length===1) return fail(reason==='trial' ? '这首歌仅可试听' : '这首歌'+label+'，点击重试');
      return skipFailed();
    }
    if (sameTrack()) resumeAt=buffer.player.currentTime || resumeAt;
    if (reason==='expired' || expired) return fail(loginRequired);
    if (reason==='invalid') return fail(platformName()+'返回异常，点击重试');
    if (reason==='limited') return fail(platformName()+'暂时限制了请求，点击重试');
    const disconnected=navigator.onLine===false;
    const canRetry=['network','offline','stale'].includes(reason) || (resumeAt>0 && ['transfer','timeout'].includes(reason));
    if (disconnected && wantsPlayback) {
      remember(true);
      reconnectPending=true;
      return fail('网络已断开，恢复后继续播放');
    }
    if (!canRetry || retried || !wantsPlayback || performance.now()+350>=deadline) {
      const text=reason==='timeout' ? '加载超时' : reason==='denied' ? '拒绝了播放请求' : '连接失败';
      return fail(platformName()+text+'，点击重试');
    }
    retried=true;
    const retry=++selection;
    buffer.cancel();
    buffer.discard();
    setPending(true);
    update();
    await new Promise(done=>setTimeout(done,350));
    // Pausing the outgoing song during backoff still lets the new one load
    // paused. Cancellation or switching has already changed the selection.
    if (retry===selection) void select(index,true);
  }

  function commit(player) {
    if (held() || !pending || player!==buffer.incoming || !timing || timing.ticket!==selection) return;
    if (wantsPlayback && player.paused) return;
    // During a pause fade the outgoing player still owns its clock. Moving
    // it to the recent slot now would leave it running behind the new track.
    if (!wantsPlayback && buffer.active && !buffer.active.player.paused) return;
    if (online && wantsPlayback) {
      const {start,prepared,data,preloaded}=timing;
      const name='music:'+source;
      performance.clearMeasures(name);
      performance.measure(name,{start,detail:{preloaded,prepareMs:prepared-start,firstDataMs:data==null?null:data-prepared}});
      const src=player.getAttribute('src'), end=performance.now();
      void desktop.music.timing(src).then(metrics=>{
        if (!metrics || name!=='music:'+source || player.getAttribute('src')!==src || buffer.active?.player!==player) return;
        const key=name+':network';
        performance.clearMeasures(key);
        performance.measure(key,{start,end,detail:metrics});
      }).catch(()=>{});
    }
    remember(true);
    const old=buffer.commit();
    preloadSkips=0;
    buffer.active.track=tracks[index];
    setPending(false);
    playbackError=false;
    resumeAt=0;
    reconnectPending=false;
    if (!wantsPlayback) player.pause();
    crossfade(old);
    remember(true);
    update();
  }
  async function select(i,retry=false,position=0,defer=false) {
    const ticket=++selection;
    finishFade();
    if (!retry) {
      retried=false;
      resumeAt=position;
      reconnectPending=false;
      deadline=startDeadline();
    }
    index=i;
    const track=tracks[index];
    // When a paused file disappears, only select its successor. Preparing
    // it now would turn a quick press of Play into "cancel loading".
    deferredSelection=!!track && (held() || defer);
    if (deferredSelection) {
      setPending(false);
      buffer.cancel();
      return update();
    }
    if (!track) {
      setPending(false);
      buffer.cancel();
      buffer.discard();
      if (buffer.active) playbackError=unavailable?'歌单暂时不可用':'歌单里还没有歌';
      return update();
    }
    if (!retry && sameTrack() && !buffer.player.error && !buffer.player.ended && !playbackError) {
      buffer.cancel();
      setPending(false);
      if (wantsPlayback) resumePlayer(buffer.player);
      return update();
    }
    if (online && expired) return fail(loginRequired);
    setPending(true,true);
    const start=performance.now();
    const loading=track.blocked ? {error:'unavailable'} : buffer.take(folder,track.file);
    update();
    const result=await loading;
    if (ticket!==selection) return;
    if (result.error) return problem(result.error,ticket);
    delete track.reason;
    if (separateAuthorization()) watchPlayback();
    const player=buffer.incoming;
    const prepared=performance.now();
    timing={ticket,start,prepared,preloaded:!!result.buffered};
    player.volume=buffer.active ? 0 : volume*(playingPreviews.size ? .15 : 1);
    if (!result.buffered) {
      player.preload='auto';
      player.src=result.src;
    }
    // A quick return already has the exact playhead. Seeking a second time
    // can discard buffered data, especially for streams without range support.
    if (!(result.returning && resumeAt>0) && (resumeAt || player.currentTime)) player.currentTime=resumeAt;
    if (player.readyState>=HTMLMediaElement.HAVE_CURRENT_DATA) timing.data=prepared;
    if (!wantsPlayback) {
      if (player.readyState>=HTMLMediaElement.HAVE_FUTURE_DATA) commit(player);
      return;
    }
    await player.play().catch(error=>{
      if (ticket===selection && !player.error && error.name!=='AbortError')
        fail(platformName()+'播放失败，点击重试');
    });
  }
  function play(i,position=0) {
    failed.clear();
    playbackError=false;
    if (!tracks.length) return;
    wantsPlayback=true;
    return select((i+tracks.length)%tracks.length,false,position);
  }
  function advance(back = false, ended = false) {
    if (mode === 'repeat' && ended) {
      buffer.player.currentTime = 0;
      return buffer.player.play().catch(() => {});
    }
    if (mode==='order' && !back && !pending && sameTrack()) {
      // Also skip denied items if the next preload has not started yet.
      const next=nextInOrder(playable);
      if (next!=null) return play(next);
    }
    if (mode !== 'shuffle' || tracks.length < 2) return play(index + (back ? -1 : 1));
    if (back && history.length) return play(history.pop());
    history.push(index);
    // While paused for a game, take() hasn't consumed the selected preload.
    const queue=buffer.queued;
    const cursor=deferredSelection ? queue.findIndex(p=>p.file===tracks[index]?.file && p.folder===folder) : -1;
    const plan=queue[cursor+1];
    const planned=plan && tracks.findIndex(t=>t.file===plan.file);
    if (history.length > tracks.length) history.shift();
    return play(planned >= 0 ? planned : index + randomStep());
  }
  function retryPlayback() {
    if (!playbackError) return;
    playbackError=reconnectPending=false;
    failed.clear();
    return select(index,false,resumeAt);
  }
  function pausePlayer() {
    const player=buffer.active?.player;
    radio.fadeOut(()=>{
      if (buffer.active?.player!==player) return;
      finishFade();
      player?.pause();
      remember(true);
      if (!wantsPlayback && buffer.incoming?.readyState>=HTMLMediaElement.HAVE_FUTURE_DATA)
        commit(buffer.incoming);
    });
  }
  function resumePlayer(player) {
    if (!player.paused) radio.fadeIn();
    else void player.play().catch(()=>{});
  }
  function toggle() {
    const active=buffer.active?.player;
    if (index<0 && !active) return;
    if (held()) {
      if (playbackError && (!active || sameTrack())) {
        wantsPlayback=true;
        return retryPlayback();
      }
      wantsPlayback=!wantsPlayback;
      return update();
    }
    if (deferredSelection && !loadingFolder) return play(index,resumeAt);
    if ((pending || loadingFolder) && (!active || (!loadingFolder && sameTrack()))) {
      if (!wantsPlayback) {
        wantsPlayback=true;
        if (buffer.incoming?.hasAttribute('src')) resumePlayer(buffer.incoming);
        return update();
      }
      ++selection;
      wantsPlayback=false;
      setPending(false);
      buffer.cancel();
      pausePlayer();
      return update();
    }
    if (playbackError && (!active || sameTrack())) {
      wantsPlayback=true;
      return retryPlayback();
    }
    if (!active) return play(index);
    if (active.error) return play(index,sameTrack() ? active.currentTime : 0);
    wantsPlayback=pending || loadingFolder ? !wantsPlayback : !isPlaying();
    if (wantsPlayback) {
      if (!active.ended || !pending) resumePlayer(active);
      if (buffer.incoming?.hasAttribute('src')) void buffer.incoming.play().catch(()=>{});
    } else {
      pausePlayer();
      buffer.incoming?.pause();
      if (buffer.incoming?.readyState>=HTMLMediaElement.HAVE_FUTURE_DATA) commit(buffer.incoming);
    }
    update();
  }
  // Only the room player is paused. The game's soundtrack uses the same
  // output gain, and the queued and recent slots can stay buffered.
  function setHold(game, away) {
    const wasHeld=held();
    gameActive=game;
    awayPaused=away;
    if (held()===wasHeld) return;
    const player=buffer.active?.player;
    if (held()) {
      deferredSelection ||= pending;
      ++selection;
      setPending(false);
      remember(true);
      buffer.cancel();
      pausePlayer();
    } else if (!loadingFolder && tracks[index] && !playbackError &&
               (deferredSelection || (sameTrack() && player.error))) {
      // A paused or failed stream may need a new URL. A different song
      // must never inherit the outgoing player's playhead.
      if (sameTrack() && player.error) resumeAt=player.currentTime || resumeAt;
      if (wantsPlayback) {
        void select(index,false,resumeAt);
        return;
      }
      deferredSelection=true;
    } else if (wantsPlayback && player && !player.error) {
      if (player.ended && !loadingFolder && !playbackError) void advance(false,true);
      else if (!player.ended) resumePlayer(player);
    }
    update();
  }
  async function reload() {
    const ticket=++request;
    initialized ??= desktop.prefs.get().then(prefs=>{
      if (modes.includes(prefs.musicMode)) mode=prefs.musicMode;
      savedVolume=prefs.volume ?? .5;
      setVolume(savedVolume);
      return prefs.track;
    });
    const [listing,remembered]=await Promise.all([desktop.music.list(),initialized]);
    if (ticket!==request || (loadingFolder && listing.folder!==loadingFolder)) return;
    const previous=tracks, previousIndex=index, sameFolder=playableFolder===listing.folder;
    const nextFiles=listing.files ?? listing.tracks?.map(t=>t.file);
    const restored=expired && !listing.expired;
    const changed=revision!==listing.updated || expired!==listing.expired;
    revision=listing.updated;
    expired=listing.expired;
    source=listing.source;
    online=Object.hasOwn(services,source);
    const switchingTo=loadingFolder;
    loadingFolder=undefined;
    const playlistChanged=nextFiles && (changed || !sameFolder || nextFiles.length!==previous.length ||
      nextFiles.some((file,i)=>file!==previous[i].file));
    if (!switchingTo && folder===listing.folder && unavailable===!!listing.unavailable && !playlistChanged &&
        JSON.stringify(playlists)===JSON.stringify(listing.playlists)) return;
    playlists=listing.playlists;
    const valid=new Set(playlists.map(p=>p.folder));
    buffer.forget(plan=>!valid.has(plan.folder));
    for (const key of positions.keys()) if (!valid.has(key)) positions.delete(key);
    folder=listing.folder;
    unavailable=!!listing.unavailable;
    if (unavailable && !sameFolder) {
      tracks=[];
      playableFolder='';
      select(-1);
    }
    if (playlistChanged || (switchingTo && nextFiles)) {
      playableFolder=folder;
      tracks=listing.tracks ?? nextFiles.map(file=>trackFrom(file));
      const names=new Map(nextFiles.map((file,i)=>[file,i]));
      const current=previous[previousIndex]?.file;
      const surviving=sameFolder && !switchingTo && (online || !playbackError) ? names.get(current) : undefined;
      const reordered=!sameFolder || nextFiles.length!==previous.length || nextFiles.some((file,i)=>previous[i]?.file!==file);
      if (reordered) history=[];
      if (surviving!==undefined) {
        index=surviving;
        if (sameTrack()) buffer.active.track=tracks[index];
        if (expired || reordered || buffer.queued.some(p=>tracks[names.get(p.file)]?.blocked)) buffer.discard();
        if (restored && playbackError===loginRequired) void retryPlayback();
      } else {
        if (buffer.active?.folder===folder && !names.has(buffer.active.file)) buffer.reset();
        playbackError=false;
        failed.clear();
        buffer.discard();
        const position=positions.get(folder) ?? listing.position;
        const saved=names.get(position?.file);
        const successors=sameFolder && current ? [...previous.slice(previousIndex+1),...previous.slice(0,previousIndex)] : [];
        const next=successors.map(t=>names.get(t.file)).find(i=>i!==undefined);
        const target=next ?? saved ?? (!current ? names.get(remembered) : undefined) ?? 0;
        const removedWhilePaused=!wantsPlayback && !switchingTo && sameFolder && current!=null &&
          !names.has(current) && !buffer.active;
        void select(tracks.length ? target : -1,false,saved===target ? position.seconds : 0,removedWhilePaused);
      }
    }
    update();
    if (!online && nextFiles?.length) void desktop.music.tags(folder).then(tags=>{
      if (ticket!==request || !tags.length) return;
      const tagged=new Map(tags.map(item=>[item.file,item]));
      tracks=nextFiles.map(file=>trackFrom(file,tagged.get(file)));
      if (sameTrack()) buffer.active.track=tracks[index];
      update();
    }).catch(()=>{});
  }
  async function selectPlaylist(key) {
    if (key===folder && !loadingFolder) {
      if (playbackError) return retryPlayback();
      if ((buffer.active || deferredSelection) && (held() ? !wantsPlayback : !isPlaying()) && !pending) toggle();
      return;
    }
    const token=++switching;
    ++selection;
    remember(true);
    finishFade();
    buffer.cancel();
    buffer.discard();
    loadingFolder=key;
    playbackError=false;
    setPending(false);
    update();
    try {
      await desktop.music.edit('select',key);
      if (token===switching && loadingFolder===key) await reload();
    } catch (error) {
      if (token===switching) {loadingFolder=undefined;update();}
      throw error;
    }
  }
  desktop.music.onChanged(()=>void reload().catch(()=>{}));
  desktop.music.onAccount(info=>{
    if (!info.switched && info.signedIn) return;
    if (info.switched) covers.clear(info.source);
    buffer.forget(p=>p.folder.startsWith(info.source+':') && (info.switched || p!==buffer.active));
    if (info.switched) for (const key of positions.keys()) if (key.startsWith(info.source+':')) positions.delete(key);
    if (source===info.source && pending) fail(loginRequired);
  });
  window.addEventListener('offline',()=>buffer.discard());
  window.addEventListener('online',()=>{
    void desktop.music.warm(true);
    if (reconnectPending && wantsPlayback) void retryPlayback();
  });
  window.addEventListener('pagehide',()=>{remember(true);covers.clear();});
  title.onclick=()=>void retryPlayback();
  title.onkeydown=e=>{
    if (e.key==='Enter' || e.key===' ') {e.preventDefault();e.stopPropagation();void retryPlayback();}
  };
  row.addEventListener('click',event=>{
    const m=event.target.closest('[data-m]')?.dataset.m;
    if (m==='pp') toggle();
    if (m==='next') void advance();
    if (m==='prev') {
      if (!pending && sameTrack() && buffer.player.currentTime>3) {
        buffer.player.currentTime=0;
        if (!wantsPlayback || (!held() && buffer.player.paused)) toggle();
      } else void advance(true);
    }
  });
  function skipFailed() {
    failed.add(tracks[index].file);
    for (let step=1;step<tracks.length;step++) {
      const next=(index+step)%tracks.length;
      if (!tracks[next].blocked && !failed.has(tracks[next].file)) {void select(next);return;}
    }
    fail('歌单中没有可播放的歌曲');
  }
  let tick=0, analyser, bins, peak=.05, bassAverage=0, lastBeat=0;
  function bindPlayer(player) {
    let connected=false;
    player.addEventListener('error',async()=>{
      if (held() || !player.error || !tracks[index]) return;
      const incoming=buffer.incoming===player;
      // A paused stream can expire. Keep its position until explicit play.
      if (!incoming && !wantsPlayback) return;
      if (!incoming && (buffer.active?.player!==player || pending || loadingFolder || !sameTrack())) return;
      if (!incoming) deadline=startDeadline();
      const ticket=selection;
      if (!online || player.error.code===MediaError.MEDIA_ERR_DECODE) return problem('unavailable',ticket);
      const network=player.error.code===MediaError.MEDIA_ERR_NETWORK;
      let reason=await desktop.music.problem(player.getAttribute('src')).catch(()=>'network');
      if (network && reason==='unavailable') reason='network';
      if (reason==='denied' && (timing?.preloaded || !incoming)) reason='stale';
      void problem(reason,ticket);
    });
    player.addEventListener('ended',()=>{
      if (!shouldPlay() || buffer.active?.player!==player || !player.ended) return;
      if (pending || loadingFolder || playbackError) return update();
      void advance(false,true);
    });
    player.addEventListener('pause',()=>{
      if (buffer.active?.player===player) update();
    });
    player.addEventListener('waiting',()=>{
      if (!shouldPlay() || buffer.active?.player!==player || !online || pending || player.paused || player.ended || !sameTrack()) return;
      buffer.discard();
      deadline=startDeadline();
      if (navigator.onLine===false) return void problem('offline',selection);
      setPending(true);
      update();
    });
    player.addEventListener('loadeddata',()=>{
      if (timing && buffer.incoming===player) timing.data=performance.now();
    });
    player.addEventListener('canplay',()=>{
      if (!wantsPlayback) commit(player);
    });
    player.addEventListener('playing',()=>{
      if (!shouldPlay()) return player.pause();
      if (player.paused || player.error) return;
      if (buffer.incoming===player || buffer.active?.player===player) radio.fadeIn();
      if (buffer.incoming===player) return commit(player);
      if (buffer.active?.player!==player) return;
      if (pending && !buffer.incoming && sameTrack()) setPending(false);
      update();
    });
    player.addEventListener('play',()=>{
      if (!shouldPlay()) return player.pause();
      if (buffer.incoming!==player && buffer.active?.player!==player) return;
      if (!connected) {
        try {
          if (!analyser) {
            analyser = context.createAnalyser();
            analyser.fftSize = 1024; analyser.smoothingTimeConstant = .5;
            analyser.connect(radio.input);
            bins = new Uint8Array(analyser.frequencyBinCount);
          }
          context.createMediaElementSource(player).connect(analyser);
          connected = true;
        } catch { /* Keep ordinary playback available if analysis fails. */ }
      }
      void context.resume();
      if (buffer.active?.player===player) update();
    });
    player.addEventListener('timeupdate',()=>{
      if (buffer.active?.player!==player) return;
      prepareNext();
      remember();
      bar.style.width=(state().progress*100).toFixed(2)+'%';
      if (Date.now()-tick>2000) {tick=Date.now();publish();}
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
    transport() {
      const player=buffer.active?.player;
      return {gain:radio.input.gain.value, paused:player?.paused, position:player?.currentTime};
    },
    setAwayPaused: value => setHold(gameActive,value),
    gameMusic: {
      output:ducking, holdRadio: value => setHold(value,awayPaused),
      createFader: () => musicFader(context,ducking),
    },
    async setMode(value) {
      if (!modes.includes(value)) return;
      await desktop.prefs.set({ musicMode:value });
      buffer.discard();
      mode = value;
      history = [];
    },
    selectPlaylist,
    switchPlaylist(step) {
      const i=playlists.findIndex(p=>p.folder===(loadingFolder || folder));
      const next=playlists[(i+step+playlists.length)%playlists.length];
      if (next) return selectPlaylist(next.folder);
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
