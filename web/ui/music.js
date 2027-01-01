// The selected row can change before the audible song does. Report the latter
// to the companion and hand off only after the candidate has usable audio.
import { musicBuffer } from './music-buffer.js';
import { musicArtwork } from './music-artwork.js';
import { icon } from './panel.js';

export const services = {netease:'网易云音乐', qq:'QQ 音乐', kugou:'酷狗音乐'};
const fadeMs = 300;

// A separate gain keeps transport fades independent of volume, voice ducking
// and the crossfade between tracks. A quick resume cancels the pending pause.
function musicFader(context, output) {
  const input=context.createGain();
  input.connect(output);
  const gain=input.gain;
  gain.value=0;
  let open=false, timer, onSilent;
  function ramp(target) {
    const now=context.currentTime;
    gain.cancelAndHoldAtTime(now);
    gain.setValueAtTime(gain.value,now);
    gain.linearRampToValueAtTime(target,now+fadeMs/1000);
  }
  return {
    input,
    fadeIn() {
      if (open) return;
      clearTimeout(timer);
      timer=onSilent=undefined;
      open=true;
      ramp(1);
    },
    fadeOut(after) {
      // A save/exit may replace a pause while the same fade is underway.
      if (timer!=null) { onSilent=after; return; }
      if (!open) return after();
      open=false;
      ramp(0);
      onSilent=after;
      timer=setTimeout(()=>{
        const done=onSilent;
        timer=onSilent=undefined;
        done();
      },fadeMs);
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

export function createMusic({ desktop, api, onChange, sounds, prefs = {} }) {
  const row = document.getElementById('music');
  const buffer = musicBuffer(desktop.music, bindPlayer);
  const covers = musicArtwork(() => {
    if (sameTrack()) buffer.active.artwork=covers.image;
    onChange(state());
  });
  let startup, deadline, retried = false, resumeAt = 0, timing, loadingFolder, switching=0;
  let outgoing, fade, ratio=1, lastSave=0, reconnectPending=false;
  const positions=new Map();
  const loginRequired = '请在设置的「歌单」中重新登录';
  let playlists = [];
  const context = sounds.output.context;
  const radio = musicFader(context, sounds.musicOutput);
  const playingPreviews = new Set();
  // Routed players share a smoothed gain. Until Web Audio connects (or if it
  // can't), the media element itself must respect the user's volume.
  const routed = new WeakSet();
  function playbackVolume(player) {
    return (routed.has(player) ? 1 : sounds.musicVolume()) * (playingPreviews.size ? .15 : 1);
  }
  function applyVolume() {
    const current = buffer.active?.player;
    if (current) current.volume = playbackVolume(current) * ratio;
    if (outgoing) outgoing.volume = playbackVolume(outgoing) * (1 - ratio);
    if (buffer.incoming) buffer.incoming.volume = current ? 0 : playbackVolume(buffer.incoming);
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
      ratio=Math.min(1,(performance.now()-start)/fadeMs);
      applyVolume();
      if (ratio===1) finishFade();
    }
    fade=setInterval(step,16);
    step();
  }
  let tracks = [], index = -1, folder = '', playableFolder = '', unavailable = false;
  let wantsPlayback = true, request = 0;
  let gameActive = false, awayPaused = false, deferredSelection = false, resumeActive = false;
  const held = () => gameActive || awayPaused;
  const shouldPlay = () => wantsPlayback && !held();
  const listeners = new Set(), failed = new Set();
  let playbackError = false, pending = false, selection = 0, online = false, revision, expired;
  const modes = ['order', 'shuffle', 'repeat'];
  let mode = modes.includes(prefs.musicMode) ? prefs.musicMode : 'order', history = [];
  const isPlaying = () => shouldPlay() && !!buffer.active && !buffer.active.player.paused && !buffer.active.player.ended && !buffer.active.player.error;
  const sameTrack = () => buffer.active?.folder===folder && buffer.active.file===tracks[index]?.file;
  const hasPrior = () => !!buffer.active && (!!loadingFolder || !sameTrack());
  const isLoading = () => pending || (!!loadingFolder && !deferredSelection);
  const canCancel = () => shouldPlay() && isLoading() && (!hasPrior() || !isPlaying());
  const state = () => {
    const active=buffer.active, player=active?.player;
    const playing=isPlaying(), showActive=playing && hasPrior();
    const progress=(!hasPrior() || showActive) && Number.isFinite(player?.duration) && player.duration>0
      ? Math.min(1,player.currentTime/player.duration) : 0;
    return {tracks,playlists,index,artwork:covers.image,playbackError,pending:isLoading(),playbackMode:mode,online,expired,
      playing,progress,folder,unavailable,deferredSelection,
      current:showActive ? active.track : undefined, currentIndex:active?.index, currentArtwork:active?.artwork,
      activeFolder:active?.folder,activeFile:active?.file,activeTitle:active?.track?.title,
      loadingFolder:isLoading() ? loadingFolder || folder : undefined};
  };
  function remember(force=false) {
    const active=buffer.active;
    if (!active || (!force && Date.now()-lastSave<10000)) return;
    const player=active.player;
    if (player.seeking || (active.restoring && !player.currentTime && !player.ended)) return;
    active.restoring=false;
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
    if (sameTrack()) buffer.active.artwork=covers.image;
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
    const {playing,current,progress,pending:loading}=state();
    const prior=hasPrior();
    row.classList.toggle('connecting',loading);
    row.hidden=!track && !loading && !buffer.active;
    const name=playlists.find(p=>p.folder===loadingFolder)?.name || track?.title || buffer.active?.track?.title || '';
    let caption=name;
    if (playbackError) caption=current ? current.title+' · 切换失败' : playbackError;
    else if (loading) caption=current ? current.title+' · 正在加载' : '正在加载 '+name;
    else if (deferredSelection && (loadingFolder || !sameTrack())) caption='待播 · '+name;
    else if (gameActive) caption='电台已暂停 · '+name;
    title.textContent=caption;
    title.title=current ? current.title+' · '+(playbackError || '正在加载 '+name) : caption;
    const retry=!!playbackError && !!prior;
    if (retry) {
      title.setAttribute('role','button');
      title.tabIndex=0;
    } else { title.removeAttribute('role'); title.removeAttribute('tabindex'); }
    const cancel=canCancel();
    const canPause=held() || (loading && prior) ? wantsPlayback : playing;
    const label=cancel ? '取消加载' : playbackError && !prior ? '重试播放' : canPause ? '暂停' : '播放';
    toggleButton.setAttribute('aria-label',gameActive && !playbackError ?
      (canPause ? '返回后保持电台暂停' : '返回后播放电台') : label);
    toggleButton.querySelector('use').setAttribute('href',cancel ? '#stop' : canPause ? '#pause' : '#play');
    bar.style.width=(progress*100).toFixed(2)+'%';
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
    // Preparing a third song must not snap the current mix to full volume.
    // Only retire the previous pair when the new candidate can take over.
    if (outgoing) finishFade();
    remember(true);
    const old=buffer.commit();
    preloadSkips=0;
    buffer.active.track=tracks[index];
    buffer.active.index=index;
    buffer.active.restoring=resumeAt>0;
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
    // Back can reclaim the still-fading member of the pair.
    if (outgoing && buffer.incoming===outgoing) finishFade();
    update();
    const result=await loading;
    if (ticket!==selection) return;
    if (result.error) return problem(result.error,ticket);
    delete track.reason;
    if (separateAuthorization()) watchPlayback();
    const player=buffer.incoming;
    const prepared=performance.now();
    timing={ticket,start,prepared,preloaded:!!result.buffered};
    player.volume=buffer.active ? 0 : playbackVolume(player);
    if (!result.buffered) {
      player.preload='auto';
      player.src=result.src;
    }
    // A quick return already has the exact playhead. Seeking a second time
    // can discard buffered data, especially for streams without range support.
    if (!(result.returning && resumeAt>0) && (resumeAt || player.currentTime)) {
      try { player.currentTime=resumeAt; }
      catch { resumeAt=0; } // A non-seekable source can still play from its start.
    }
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
  function play(i,position=0,back=false) {
    failed.clear();
    playbackError=false;
    if (!tracks.length) return;
    wantsPlayback=true;
    const target=(i+tracks.length)%tracks.length;
    if (mode==='shuffle' && !back && index>=0 && target!==index) {
      history.push(index);
      if (history.length>tracks.length) history.shift();
    }
    return select(target,false,position);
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
    if (back && history.length) return play(history.pop(),0,true);
    const next=buffer.nextShuffle(tracks[index]?.file);
    const planned=next && tracks.findIndex(t=>t.file===next);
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
      resumeActive=wantsPlayback;
      return update();
    }
    if (deferredSelection) {
      if (!loadingFolder) return play(index,resumeAt);
      deferredSelection=false;
      wantsPlayback=true;
      return update();
    }
    if (canCancel() || ((pending || loadingFolder) && !active)) {
      if (!wantsPlayback) {
        wantsPlayback=true;
        if (buffer.incoming?.hasAttribute('src')) resumePlayer(buffer.incoming);
        return update();
      }
      ++selection;
      wantsPlayback=false;
      deferredSelection=!!loadingFolder || (!!tracks[index] && !sameTrack());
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
    // A failed request to play another album can leave a paused player in
    // the active slot. Only resume music this hold actually interrupted.
    if (!wasHeld) resumeActive=isPlaying();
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
      else if (resumeActive && !player.ended) resumePlayer(player);
    }
    update();
  }
  async function reload() {
    const ticket=++request;
    const listing = await desktop.music.list();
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
    // The library may already have saved the folder. Honour Cancel by
    // retaining the selection without resolving or buffering its audio.
    const cancelled=!!switchingTo && deferredSelection && !wantsPlayback;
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
        if (sameTrack()) {
          buffer.active.track=tracks[index];
          buffer.active.index=index;
        }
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
        const target=next ?? saved ?? (!current ? names.get(prefs.track) : undefined) ?? 0;
        const removedWhilePaused=!wantsPlayback && !switchingTo && sameFolder && current!=null &&
          !names.has(current) && !buffer.active;
        void select(tracks.length ? target : -1,false,saved===target ? position.seconds : 0,removedWhilePaused || cancelled);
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
  async function selectPlaylist(key,{play:explicit=false}={}) {
    if (key===folder && !loadingFolder) {
      if (!explicit) return;
      if (playbackError) { wantsPlayback=true; return retryPlayback(); }
      if (!wantsPlayback || (!held() && !isPlaying() && !pending)) toggle();
      return;
    }
    if (explicit) wantsPlayback=true;
    const token=++switching;
    ++selection;
    remember(true);
    deferredSelection=false;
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
      if (tracks.length===1 && !pending && sameTrack() && buffer.player.currentTime>3) {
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
      if (!routed.has(player)) {
        try {
          if (!analyser) {
            analyser = context.createAnalyser();
            analyser.fftSize = 1024; analyser.smoothingTimeConstant = .5;
            sounds.radioLevel.connect(analyser);
            analyser.connect(radio.input);
            bins = new Uint8Array(analyser.frequencyBinCount);
          }
          context.createMediaElementSource(player).connect(sounds.radioLevel);
          routed.add(player);
          applyVolume();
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
    reload, play, toggle, state, level,
    transport() {
      const player=buffer.active?.player;
      const volume = player && player.volume * (routed.has(player) ? sounds.radioLevel.gain.value : 1);
      return {gain:radio.input.gain.value, volume, paused:player?.paused, position:player?.currentTime};
    },
    setAwayPaused: value => setHold(gameActive,value),
    gameMusic: {
      output:sounds.musicOutput, holdRadio: value => setHold(value,awayPaused),
      createFader: () => musicFader(context,sounds.musicOutput),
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
    applyVolume,
    duck(playing, source = 'panel') {
      if (playing) playingPreviews.add(source); else playingPreviews.delete(source);
      applyVolume();
    },
  };
}
