// Shared by the CRT and offline page. Beat zero is an audible downbeat in
// the local recording. Offset and tempo never come from a running decoder.
'use strict';
globalThis.noteRunnerMusic = (() => {
  // BPM, first downbeat (s), bars, matched song level, drum pitch, handclap level.
  const songs = [
    [190, 1.263158, 5, .59,  74, .09], // Runaway Girl
    [175,  .969000, 4, .54,  68, .13], // 空奏列車
    [124, 2.772355, 3, .72,  52, .07], // 幽霊東京
    [135,  .458444, 4, .47, 108, .09], // 神のまにまに
    [106,  .625038, 3, .60,  59, .06], // バケモノの唄
    [164, 1.282561, 4, .60,  80, .11]  // ヴァンパイア
  ].map(([bpm, origin, bars, gain, pitch, clap]) => ({step:60/bpm, origin, bars, gain, pitch, clap}));

  // The quiet break in バケモノの唄 spans three beats before bar 81.
  // Ease two visual beats over the gap so the audience never jumps back.
  function beat(world, time) {
    const song = songs[world];
    const count = (time-song.origin)/song.step;
    if (world!==4 || count<=318) return count;
    return count - Math.min(1,(count-318)/3);
  }
  function beatTime(world, n) {
    const {origin,step} = songs[world];
    return origin + (n + (world===4 ? Math.max(0,Math.min(1,(n-318)/2)) : 0))*step;
  }
  function cue(world, earliest) {
    const downbeat = Math.max(0,Math.ceil(beat(world,earliest)/4)*4);
    const start = beatTime(world,downbeat);
    return { start, duration: beatTime(world,downbeat+songs[world].bars*4)-start };
  }

  // Short, stereo bursts for hands and percussion. Use a separate generator
  // so audio, volume and output sample rate never change the course RNG.
  function sample(ctx, seconds, value) {
    const buffer = ctx.createBuffer(2, Math.ceil(seconds*ctx.sampleRate), ctx.sampleRate);
    let seed = 39;
    for (let channel=0; channel<2; channel++) {
      const data = buffer.getChannelData(channel);
      for (let i=0; i<data.length; i++) {
        seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
        data[i] = value(i/ctx.sampleRate, seed/2147483648-1);
      }
    }
    return buffer;
  }
  function liveMix(ctx, output) {
    const gate = ctx.createGain(), band = ctx.createGain(), bass = ctx.createBiquadFilter();
    const hall = ctx.createConvolver(), wet = ctx.createGain();
    bass.type = 'lowshelf';
    bass.frequency.value = 118;
    bass.gain.value = wet.gain.value = band.gain.value = 0;
    hall.buffer = sample(ctx,.48,(t,n)=>t<.021?0:n*Math.exp(-t*12));
    // Preserve the centered vocal. Short, decorrelated reflections widen the sides.
    bass.connect(gate);
    bass.connect(hall);
    band.connect(gate);
    band.connect(hall);
    hall.connect(wet).connect(gate);
    gate.connect(output);
    const clap = sample(ctx,.13,(t,n)=>n*Math.exp(-t*27)*(.52+.48*Math.cos(t*430)));
    const drum = sample(ctx,.25,(t,n)=>{
      const angle = 2*Math.PI*(70*t + 2*(1-Math.exp(-65*t)));
      return Math.exp(-t*21)*(.88*Math.sin(angle)+.12*n*Math.exp(-t*50));
    });
    let lastBeat, depth = 0;
    function sync({world,level}, time, volume) {
      gate.gain.value = volume ? 1 : 0;
      const now = ctx.currentTime;
      if (level !== depth) {
        depth = level;
        bass.gain.setTargetAtTime(1.8*depth, now, .025);
        wet.gain.setTargetAtTime(.17*depth, now, .025);
      }
      if (!level || time===null) {
        band.gain.value = 0;
        lastBeat = undefined;
        return;
      }
      // Schedule a single beat slightly ahead. Never play a backlog after a stall.
      const song = songs[world];
      const next = Math.floor(beat(world,time+.065));
      const offset = beatTime(world,next)-time;
      const hands = next%2 !== 0;
      band.gain.value = volume*level*(hands ? song.clap : .14);
      if (lastBeat === next || offset < -.04 || !volume || (world===4 && next>=318 && next<320)) return;
      lastBeat = next;
      const hit = ctx.createBufferSource();
      hit.buffer = hands ? clap : drum;
      hit.playbackRate.value = hands ? 1 : song.pitch/70;
      hit.connect(band);
      hit.start(now+Math.max(0,offset));
    }
    return {
      bass, gate, sync,
      pause() { gate.gain.value = band.gain.value = 0; lastBeat = undefined; },
      dispose() { gate.disconnect(); hall.disconnect(); hall.buffer = null; }
    };
  }

  function create(artBase, bus, volume, context) {
    let road, song, mix, playing = false, ready = false, ticket = 0, nextCheck = 0;
    let fade = 1, cheering = false, live, fader;
    // Local file pages may not route a media element into Web Audio. Leave
    // those elements on native output while the stereo accompaniment plays.
    const route = bus?.output || artBase.protocol !== 'file:';
    const cheer = load(new URL('note-runner-cheer.ogg', artBase));
    function load(url) {
      const audio = new Audio();
      audio.preload = 'auto';
      audio.volume = 0;
      audio.src = url.href;
      return audio;
    }
    function connect(audio, node) {
      if (!route || !mix) return;
      audio.source = node.context.createMediaElementSource(audio);
      audio.source.connect(node);
    }
    function unload(audio) {
      if (!audio) return;
      audio.onerror = null;
      audio.pause();
      audio.source?.disconnect();
      audio.removeAttribute('src');
      audio.load();
    }
    function stopAudio() {
      road?.pause();
      cheer.pause();
      mix?.pause();
    }
    function pause(dispose = false) {
      const request = ++ticket;
      if (dispose && road) road.onerror = null;
      cheering = false;
      playing = ready = false;
      bus?.holdRadio(false);
      function silent() {
        // A quick cancel may already have started a seek. Its play promise
        // can still be pending when the previous fade completes.
        if (request !== ticket) return;
        stopAudio();
        if (dispose) {
          unload(road);
          unload(cheer);
          mix?.dispose();
          fader?.dispose();
        }
      }
      if (fader) fader.fadeOut(silent);
      else silent();
    }
    function fail() {
      road.failed = true;
      pause();
    }
    function syncVolume() {
      if (!ready) return;
      const gain = volume();
      const value = gain * song.gain * fade;
      if (road.volume !== value) road.volume = value;
      if (cheering) cheer.volume = gain*.82;
      // Use the actual playback head for percussion, even if the decoder
      // starts a few frames late. Gameplay stays on the simulation clock.
      mix?.sync(live,live.level && !road.seeking ? road.currentTime : null,gain);
    }
    function sync(seconds, remaining, state, showTime) {
      if (road.failed) {
        bus?.holdRadio(false);
        return;
      }
      live = state;
      fade = Math.min(1,(seconds+.02)/.1,remaining/.1);
      const ctx = bus?.output?.context ?? context?.();
      if (!mix && ctx) {
        fader = bus?.createFader?.();
        mix = liveMix(ctx,fader?.input ?? bus?.output ?? ctx.destination);
        connect(road,mix.bass);
        connect(cheer,mix.gate);
      }
      if (!playing) {
        playing = true;
        const request = ++ticket;
        road.volume = 0;
        road.playbackRate = 1;
        if (seconds || road.currentTime) road.currentTime = seconds;
        nextCheck = seconds+.5;
        road.play().then(() => {
          if (request !== ticket) return;
          bus?.holdRadio(true);
          fader?.fadeIn();
          ready = true;
          syncVolume();
        }, () => { if (request === ticket) fail(); });
      }
      if (!ready) return;
      if (showTime===null || showTime>=3.6) {
        if (cheering) cheer.pause();
        cheering = false;
      } else if (!cheering && !cheer.error) {
        cheering = true;
        cheer.currentTime = showTime;
        void cheer.play().catch(()=>{});
      }
      syncVolume();
      // Catch up a slow decoder start before the timed routes, preserving
      // pitch. Never retime the course or chase frame jitter during the song.
      if (seconds >= nextCheck) {
        nextCheck = seconds+.5;
        if (!road.seeking) {
          const lag = seconds-road.currentTime;
          const rate = seconds<7 && lag>.020 && lag<=.12 ? 1.015 : 1;
          if (road.playbackRate!==rate) road.playbackRate = rate;
          if (Math.abs(lag)>.12) road.currentTime = seconds;
        }
      }
    }
    return {
      sync, syncVolume, pause, park:pause,
      world(index) {
        // Keep ownership through a portal. The outgoing song already faded
        // at the end of its world; a missing next track releases the radio.
        ticket++;
        playing = ready = cheering = false;
        stopAudio();
        unload(road);
        song = songs[index];
        road = load(new URL('../music/note-runner/0'+(index+1)+'.mp3', artBase));
        road.preservesPitch = true;
        road.onerror = fail;
        if (mix) connect(road,mix.bass);
      },
      get failed() { return !!road.failed; },
      get pending() { return !ready && !road.failed && Number.isFinite(road.duration) && road.duration>0; },
      duration() {
        const seconds = road.duration;
        return ready && Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
      },
      dispose() { pause(true); }
    };
  }
  return { beat, beatTime, cue, create };
})();
