// 失声的八音盒 · melodies, percussion and game cues synthesized entirely in Web Audio.
// The mixer never reads or advances game state.
export function createSound({output, volume = () => 1, musicPlaying = () => false} = {}) {
  const hz = n => 440 * 2 ** ((n - 69) / 12);
  const recent = new Map();
  const sources = new Map();
  let ctx, master, effects, noise, piano, bell, track;
  let disposed = false, level = 0;
  let mode = 'off', paused = false, muted = false, pausedAt = 0;

  function fade(node, target, seconds = .012) {
    const t = ctx.currentTime, gain = node.gain;
    gain.cancelAndHoldAtTime(t);
    gain.linearRampToValueAtTime(target, t + seconds);
  }
  function bus(parent, level) {
    const node = ctx.createGain();
    node.gain.value = level;
    node.connect(parent);
    return node;
  }
  function envelope(source, out, t, length, level, attack, filter) {
    const env = bus(out, 0);
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(level, t + attack);
    env.gain.exponentialRampToValueAtTime(.00008, t + length);
    if (filter) source.connect(filter).connect(env);
    else source.connect(env);
    sources.set(source, out);
    source.onended = () => {
      sources.delete(source);
      source.disconnect();
      filter?.disconnect();
      env.disconnect();
    };
    source.start(t);
    source.stop(t + length + .002);
  }
  function tone(out, t, pitch, length, level, wave, end = pitch, attack = .004) {
    const source = ctx.createOscillator();
    if (typeof wave === 'string') source.type = wave;
    else source.setPeriodicWave(wave);
    source.frequency.setValueAtTime(pitch, t);
    if (pitch !== end) source.frequency.exponentialRampToValueAtTime(end, t + length * .72);
    envelope(source, out, t, length, level, attack);
  }
  function rush(out, t, from, to, length, level, attack = .003) {
    const source = ctx.createBufferSource(), filter = ctx.createBiquadFilter();
    source.buffer = noise;
    filter.type = 'bandpass';
    filter.Q.value = .76;
    filter.frequency.setValueAtTime(from, t);
    filter.frequency.exponentialRampToValueAtTime(to, t + length * .7);
    envelope(source, out, t, length, level, attack, filter);
  }
  function drum(out, t, strength, snare = false) {
    if (snare) {
      tone(out, t, 252, .105, .19 * strength, 'triangle', 139);
      rush(out, t, 2900, 1200, .16, .39 * strength);
    } else {
      tone(out, t, 137, .21, .37 * strength, 'sine', 46);
      rush(out, t, 960, 390, .048, .18 * strength);
    }
  }

  // One row = bass, two close harmony notes and eight melody positions.
  // Null space between phrases leaves room for attacks and callouts.
  const street = [
    [38,54,61, 74,0,78,81, 0,78,76,0],
    [45,55,61, 73,0,76,0, 0,0,69,73],
    [47,54,62, 74,0,78,81, 0,83,81,0],
    [42,57,61, 78,0,0,76, 0,73,0,0],
    [43,55,62, 71,74,0,78, 0,76,74,0],
    [42,54,61, 69,73,0,76, 0,74,73,0],
    [40,55,62, 71,0,74,0, 78,0,76,74],
    [45,55,61, 73,0,0,0, 0,0,69,0],
    [43,55,59, 79,0,78,0, 74,0,71,74],
    [38,54,61, 78,0,0,0, 0,81,0,0],
    [40,55,62, 76,0,74,0, 71,0,69,71],
    [47,54,62, 74,0,0,73, 0,74,0,0],
    [43,55,62, 71,74,0,76, 0,78,79,0],
    [45,57,61, 81,0,0,76, 0,74,73,0],
    [38,54,62, 74,0,0,0, 69,0,71,73],
    [45,55,61, 76,0,0,0, 0,0,0,0]
  ];
  // The opening gesture returns in B minor over a marching bass.
  const knight = [
    [35,54,59, 71,0,74,78, 0,74,73,0],
    [35,54,62, 71,0,0,66, 0,0,71,0],
    [43,55,59, 71,0,74,79, 0,78,74,0],
    [42,58,61, 73,0,0,70, 0,0,66,0],
    [35,54,62, 71,74,78,0, 0,81,78,0],
    [40,55,59, 79,0,76,0, 0,74,71,0],
    [42,58,61, 73,0,78,76, 0,73,70,0],
    [35,54,62, 71,0,0,0, 0,0,66,70]
  ];
  // Brass escapement in 4/4, with a glassy off-beat counterline.
  const atelier = [
    [40,55,59, 76,71,0,74, 76,0,79,78],
    [36,55,60, 76,0,72,0, 67,72,74,0],
    [43,55,62, 71,74,0,79, 78,0,74,71],
    [35,54,63, 75,0,78,0, 83,0,78,75],
    [40,55,59, 76,0,71,74, 76,79,83,0],
    [45,57,60, 84,83,0,81, 76,0,72,76],
    [38,54,60, 78,0,81,78, 74,0,72,0],
    [35,54,63, 71,75,78,0, 83,0,0,0]
  ];
  const maestro = [
    [40,55,59, 83,0,79,76, 71,0,76,79],
    [35,54,63, 78,0,75,0, 71,75,78,0],
    [36,55,60, 79,0,84,83, 79,76,0,72],
    [38,57,60, 81,0,78,74, 72,0,69,74],
    [40,55,62, 83,83,0,79, 76,0,71,76],
    [42,57,60, 78,0,81,0, 84,81,78,0],
    [35,54,63, 87,83,78,0, 75,0,71,75],
    [40,55,59, 76,0,79,0, 83,0,0,0]
  ];
  // Cathedral bells over a broken 6/8 accompaniment. In the belfry
  // the same falling third is answered by the owl's pipe-organ pedals.
  const tower=[
    [43,55,62, 83,0,79, 74,76,78],
    [40,55,59, 79,0,83, 86,0,83],
    [36,52,60, 84,83,79, 76,0,72],
    [38,54,62, 74,78,81, 86,0,0],
    [35,54,59, 83,0,79, 78,76,74],
    [40,55,59, 76,0,79, 83,0,86],
    [45,52,60, 84,83,81, 79,78,76],
    [38,54,62, 74,0,78, 81,0,78],
    [43,55,62, 79,83,86, 91,0,86],
    [42,54,62, 90,0,86, 81,83,86],
    [40,55,59, 88,86,83, 79,0,76],
    [36,52,60, 84,0,79, 76,74,72],
    [33,52,60, 81,84,88, 91,0,88],
    [38,54,60, 86,0,81, 78,76,74],
    [43,55,62, 79,0,83, 86,0,91],
    [38,54,62, 90,0,86, 81,0,0]
  ];
  const chapel=[
    [40,55,59, 83,79,76, 71,0,76],
    [35,54,63, 75,78,83, 87,0,83],
    [36,55,60, 84,83,79, 76,0,72],
    [33,52,60, 81,0,76, 72,0,69],
    [38,54,62, 86,81,78, 74,0,78],
    [31,55,59, 79,83,86, 91,0,86],
    [36,52,60, 88,84,79, 76,0,79],
    [35,54,63, 83,0,78, 75,0,71]
  ];
  function bells(s,i,t){
    const boss=s.mode==='owl',m=boss?chapel:tower;
    const row=m[Math.floor(i/6)%m.length],k=i%6,n=row[k+3],out=s.out,d=s.step;
    if(n){
      tone(out,t,hz(n),d*(k===0?2.8:1.52),.2,bell);
      tone(out,t,hz(n-12),d*1.8,.106,piano)
    }
    if(k%3===0){
      tone(out,t,hz(row[0]+(k===3?7:0)),d*2.92,.25,'triangle');
      drum(out,t,boss?.78:.36,k===3);
      if(boss)for(let j=0;j<3;j++)tone(out,t,hz(row[j]),d*2.8,.105,'sine')
    }else{
      tone(out,t,hz(row[k%3]),d*1.84,.145,piano);
      if(boss)rush(out,t,4250,3400,.045,.06)
    }
    if(k===5&&i%12===11)tone(out,t,hz(row[2]+24),.58,.095,bell)
  }
  // Two synth voices trade an off-beat phrase over a four-on-the-floor kick.
  const boulevard=[
    [42,73,0,76,78,0,73,69,71],[38,69,0,73,76,0,73,69,66],
    [45,71,73,0,76,81,0,78,76],[40,71,0,68,71,76,0,73,71],
    [42,73,0,76,78,81,0,80,76],[38,78,76,0,73,0,69,73,76],
    [35,71,0,74,78,0,74,73,71],[37,68,71,73,0,68,0,76,75]
  ];
  function club(s,i,t){
    const b=Math.floor(i/8),k=i%8,boss=s.mode==='twins',d=s.step,out=s.out;
    const row=boulevard[(boss?[0,4,1,5,2,6,3,7][b%8]:b%8)],root=row[0];
    const n=row[1+k],echo=(b%2===1)!==(k>=4),answer=boss&&echo;
    if(!(k%2))drum(out,t,boss?.94:.78);
    if(k===2||k===6)drum(out,t+.006,.55,true);
    if(k%2){
      rush(out,t,6900,4200,.075,.105);
      tone(out,t,hz(root+12),d*.77,boss?.23:.18,'triangle');
      if(boss)tone(out,t+.5*d,hz(root+19),.057,.06,'square')
    }else tone(out,t,hz(root),d*1.72,.21,'triangle');
    if(n){
      const f=hz(n+(answer?-12:0));
      tone(out,t,f,d*(row[k+2]?.78:1.62),answer?.138:.18,answer?'square':'triangle');
      tone(out,t,f*2.005,d*.71,.047,'sine');
      if(!boss)tone(out,t+d*1.5,f,.14,.035,bell);
      if(boss&&k%2)tone(out,t+d*.48,f*1.5,d*.49,.045,'triangle')
    }
    if(i%32===31)rush(out,t,650,4800,d,.17,d*.72)
  }
  // 6/8 music-box waltz. Low brass answers its motif in the last fight.
  const stars=[
    [38,62,69,74,78,81,78,74,69],[45,64,69,73,76,81,83,81,76],
    [47,62,66,71,74,78,76,74,71],[43,62,67,71,74,79,78,74,69],
    [40,64,67,76,79,83,81,79,76],[42,61,66,73,78,81,85,81,78],
    [43,62,67,74,79,83,86,83,79],[45,64,69,81,76,73,76,69,73]
  ];
  function theatre(s,i,t){
    const last=s.mode==='whale',k=i%6,j=Math.floor(i/6),a=stars[(last?[2,3,4,5,2,4,3,7][j%8]:j%8)];
    const d=s.step,out=s.out,n=a[3+k],root=a[0];
    if(!last||!(k%2)){
      tone(out,t,hz(n),d*(k%3?1.55:3.3),.18,last?piano:bell);
      if(k%3===0)tone(out,t,hz(n-12),d*3.5,.16,piano);
    }
    if(k%3===0){
      drum(out,t,last?.84:.38,k===3);
      tone(out,t,hz(root+(k===3?7:0)),3.25*d,.28,'triangle');
      if(last)tone(out,t,hz(root),3*d,.092,'sawtooth',hz(root),.022)
    }else{
      tone(out,t,hz(a[1+k%2]),d*1.7,.14,piano);
      if(last&&k!==4)rush(out,t,4200,2700,.056,.088)
    }
    if(last&&k===5)tone(out,t,hz(a[1]+12),d*1.3,.12,'triangle')
  }
  function playStep(s, i, t) {
    if(s.mode==='theatre'||s.mode==='whale'){theatre(s,i,t);return}
    if(s.mode==='neon'||s.mode==='twins'){club(s,i,t);return}
    if(s.mode==='tower'||s.mode==='owl'){bells(s,i,t);return}
    const battle = s.mode === 'boss' || s.mode === 'maestro';
    const score = s.mode === 'atelier' ? atelier : s.mode === 'maestro' ? maestro : battle ? knight : street;
    const bar = Math.floor(i / 8), row = score[bar % score.length], beat = i % 8;
    const out = s.out, note = row[beat + 3], d = s.step;
    if (s.mode === 'atelier' || s.mode === 'maestro') {
      const tick = beat%2 ? 2280 : 1620;
      tone(out,t,tick,.028,.057,'triangle',tick*.7);
      if (beat%2) tone(out,t,hz(row[1+bar%2]+12),.12,.08,bell);
    }
    if (note) {
      const f = hz(note), dur = row[beat + 4] ? d * 1.2 : d * 2.3;
      tone(out, t, f, dur, battle ? .19 : .24, battle ? bell : piano);
      tone(out, t, f * 2.005, .082, .045, 'sine');
    }
    if (beat === 0 || beat === 4 || (battle && beat % 2 === 0)) {
      const bass = row[0] + (beat === 4 ? 7 : 0);
      tone(out, t, hz(bass), d * 2.45, .25, 'triangle');
      if (beat % 4 === 0) drum(out, t, battle ? .95 : .54);
    }
    if (beat === 2 || beat === 6) {
      for (const n of [row[1],row[2]]) tone(out, t, hz(n), d * 1.55, .108, piano);
      drum(out, t, battle ? .76 : .36, true);
    }
    if (beat % 2) rush(out, t, 5800, 4400, .054, battle ? .098 : .062);
    if (battle && beat === 7 && bar % 2) {
      drum(out, t, .45, true);
      drum(out, t + .5 * d, .65, true);
    }
  }
  function ending(out, t, win) {
    if(!win){
      [74,0,71,69,0,66,0,62].forEach((n,i)=>{if(n)tone(out,t+i*.205,hz(n),i===7?1.3:.45,.26,'triangle')});
      return
    }
    // Five entrances restore percussion, pulse, bells, synth and the melody.
    for(let i=0;i<32;i++){
      const at=t+i*.20,root=[38,45,47,43,40,45,43,38][Math.floor(i/4)],k=i%4;
      if(!(i%2))drum(out,at,.69,k===2);
      if(i>=4&&i%2)tone(out,at,hz(root+12),.31,.21,'triangle');
      if(i>=8&&k===0)tone(out,at,hz(root+36),.78,.19,bell);
      if(i>=12)tone(out,at,hz(root+12+(k===2?7:0)),.28,.085,'square');
      if(i>=16){
        const n=[76,79,83,86,85,81,76,73,79,78,74,71,74,78,81,86][i-16];
        tone(out,at,hz(n),.41,.25,piano);tone(out,at,hz(n-12),.38,.14,bell)
      }
    }
    for(const n of [38,57,62,66,74,81,86])tone(out,t+6.4,hz(n),1.12,.18,piano)
  }
  const periods = {
    street:30/122, boss:30/144, atelier:30/134, maestro:30/152, tower:20/102, owl:20/121,
    neon:30/132, twins:30/156, theatre:20/110, whale:20/133, win:0, lose:0
  };

  function hush(on) {
    if (track?.mode !== 'whale' || !!track.hushed === on) return;
    track.hushed = on;
    sync();
  }

  // Called by the CRT clock. Never start a second timer or disturb the radio.
  function sync() {
    if (disposed || !ctx || ctx.state === 'closed') return;
    const gain = paused || muted ? 0 : .72 * Math.min(1, Math.max(0, volume()));
    if (gain !== level) {
      level = gain;
      if (level) fade(master, level);
      else {
        master.gain.cancelScheduledValues(ctx.currentTime);
        master.gain.setValueAtTime(0, ctx.currentTime);
      }
    }
    if (!track || paused || ctx.state !== 'running') return;
    const s = track, now = ctx.currentTime;
    const backing = musicPlaying() ? 0 : s.hushed ? .008 : .31;
    if (s.level !== backing) {
      s.level = backing;
      fade(s.out, backing, backing ? .08 : .015);
    }
    if (!s.step) {
      if (!s.played && level && backing) ending(s.out, now + .015, s.mode === 'win');
      s.played = true;
      return;
    }
    // The melody clock advances even when the room playlist owns the mix.
    if (s.next < now) s.next = now + .01;
    while (s.next < now + .14) {
      const swing = s.mode === 'street' && s.index % 2 ? .024 : 0;
      if (level && backing) playStep(s, s.index, s.next + swing);
      s.index++;
      s.next += s.step;
    }
  }

  function stopSources(out) {
    for (const [source, parent] of sources) {
      if (out && out !== parent) continue;
      source.stop();
      source.disconnect();
      sources.delete(source);
    }
  }

  function resetMusic() {
    if (track) {
      stopSources(track.out);
      track.out.disconnect();
      track = null;
    }
    if (!ctx || disposed || mode === 'off') return;
    if (paused) pausedAt = ctx.currentTime;
    track = {mode, step:periods[mode], index:0, next:ctx.currentTime+.015, out:bus(master,0)};
    sync();
  }

  function unlock() {
    if (disposed || !output?.context || output.context.state === 'closed') return;
    if (!ctx) {
      ctx = output.context;
      master = bus(output, 0);
      effects = bus(master, .56);
      const harmonics = a => ctx.createPeriodicWave(new Float32Array(a.length),new Float32Array(a));
      piano = harmonics([0,1,.31,.18,.049,.07,.019,.025]);
      bell = harmonics([0,1,.16,.39,.05,.19,.019,.07,.01,.035]);
      noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate*.85), ctx.sampleRate);
      const samples = noise.getChannelData(0);
      let seed = 39017;
      for (let i=0;i<samples.length;i++) {
        seed = (seed * 16807) % 2147483647;
        samples[i] = 2*seed/2147483647-1;
      }
      resetMusic();
      sync();
    }
    if (ctx.state === 'suspended') ctx.resume().then(sync, () => {});
  }
  function setMode(value) {
    if (disposed || mode === value || (value !== 'off' && !Object.hasOwn(periods,value))) return;
    // Do not carry a skill or the title melody into a new round.
    if (ctx && (mode === 'off' || value === 'off' || value === 'street')) {
      stopSources(effects);
      recent.clear();
    }
    mode = value;
    resetMusic();
  }
  function pause(value) {
    if (disposed || paused === !!value) return;
    paused = !!value;
    if (!ctx) return;
    if (paused) {
      pausedAt = ctx.currentTime;
      stopSources(effects);
    } else if (track) track.next += ctx.currentTime - pausedAt;
    sync();
  }
  function mute(value) {
    muted = !!value;
    sync();
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    stopSources();
    track?.out.disconnect();
    effects?.disconnect();
    master?.disconnect();
    recent.clear();
    ctx = master = track = effects = piano = bell = noise = null;
  }
  function sfx(name) {
    if (!ctx || muted || paused || ctx.state === 'closed' || !volume()) return;
    const t = ctx.currentTime + .002;
    if (t - (recent.get(name) ?? -10) < (name==='move' ? .085 : .041)) return;
    recent.set(name,t);
    const beep = (a,b,l,v,delay=0,w='triangle') => tone(effects,t+delay,a,l,v,w,b);
    const swish = (a,b,l,v,delay=0) => rush(effects,t+delay,a,b,l,v,.009);
    const notes = (seq,d=.075,v=.3,w=bell) => seq.forEach((n,i) =>
      tone(effects,t+i*d,hz(n),.24,v,w));
    if(/^key[1-8]$/.test(name)){
      const key=[60,62,64,65,67,69,71,72][Number(name[3])-1];
      tone(effects,t,hz(key),.64,.28,piano);
      tone(effects,t,hz(key+12),.27,.08,bell);return
    }
    if(name==='fullScore'){
      if(t-(recent.get('ensemble')??-10)<5.4)return;
      recent.set('ensemble',t);
      const melody=[72,76,79,81,79,76,74,67,69,72,76,77,74,71,67,0,72,74,76,77,79,81,83,84];
      for(let i=0;i<melody.length;i++){
        const pitch=melody[i],at=t+i*.20;
        if(pitch)tone(effects,at,hz(pitch),i===23?1.2:.36,.18,bell);
        if(i%2===0)tone(effects,at,hz([48,55,57,53,50,55][Math.floor(i/4)]),.48,.14,'triangle');
        if(i%4===1)tone(effects,at,hz(pitch-12),.42,.14,piano)
      }
      for(const n of [48,55,64,72])tone(effects,t+4.6,hz(n),1.1,.15,piano);
      return
    }
    switch (name) {
      case 'lid': notes([62,69,74,78,81,86],.12,.2);break;
      case 'blowCue': beep(146,392,.39,.22,0,bell);break;
      case 'bubble': beep(348,836,.15,.23);beep(512,1046,.1,.12,.03);break;
      case 'breathCue': beep(97,155,.42,.28);beep(116,177,.32,.2,.38);break;
      case 'inhale': swish(240,2480,.77,.48);swish(620,3360,.8,.44,.67);break;
      case 'rainCue': notes([86,81,78],.147,.21);break;
      case 'fallNote': beep(834,129,.35,.22);break;
      case 'keyOpen': notes([74,78,81,86],.066,.23);break;
      case 'submerge': swish(1410,175,.36,.24);break;
      case 'modulate': notes([47,54,59,63,66],.106,.23);break;
      case 'hush': beep(192,77,.5,.29);break;
      case 'staffCue': notes([69,73,76,81,85],.3,.24);break;
      case 'staffSweep': swish(170,3900,.81,.48);beep(167,660,.79,.22);break;
      case 'vinylCue': notes([73,80,85],.089,.2);break;
      case 'speakerCue': beep(105,194,.12,.28);beep(148,92,.19,.27,.14);break;
      case 'mixCue': notes([66,78,69,81,73,85],.136,.24);swish(310,2580,.72,.3);break;
      case 'scratch': swish(3100,442,.19,.3);beep(830,153,.177,.13,.02);break;
      case 'zap': swish(5050,702,.156,.3);beep(1030,184,.154,.17);break;
      case 'solo': notes([66,69,73,78,81],.105,.25);break;
      case 'windChime': notes([90,86,83,79],.115,.23,bell);break;
      case 'owlCall': beep(466,291,.22,.24,0,bell);beep(349,244,.18,.22,.21,bell);break;
      case 'owlHalf': notes([59,63,66,71,75,78],.077,.26,bell);break;
      case 'swoop': swish(3400,324,.5,.58);break;
      case 'gust': swish(820,2730,.89,.3);swish(3211,530,.8,.22,.67);break;
      case 'feathers': notes([71,78,83],.085,.21,bell);break;
      case 'spray': swish(5310,1320,.31,.48);notes([88,83],.036,.17);break;
      case 'wingHit': notes([81,85],.064,.16,bell);break;
      case 'swingCue': beep(293,277,.44,.22,0,bell);beep(440,415,.53,.19,.26,bell);break;
      case 'whoosh': swish(335,1400,.58,.3);break;
      case 'clockHit': drum(effects,t,1);notes([67,74,86],.038,.34,bell);break;
      case 'heartDrop': notes([86,90],.066,.16,bell); break;
      case 'heal': notes([74,78,81,86],.057,.24,bell); break;
      case 'unlock': notes([62,66,69,74,78,81,86],.112,.31,bell); break;
      case 'tick': beep(884,530,.076,.27,0,bell); break;
      case 'chime': notes([93,88],.08,.29,bell); break;
      case 'dive': swish(4300,325,.25,.42); break;
      case 'signal': notes([67,71,74,79],.058,.24,bell); break;
      case 'drumCue': drum(effects,t,.84,true);drum(effects,t+.17,.64,true);break;
      case 'gear': swish(430,2640,.28,.42);beep(208,147,.24,.19);break;
      case 'rise': notes([52,59,64,67],.085,.22,bell);break;
      case 'wind': for(let i=0;i<5;i++)beep(430+i*90,198,.085,.15,i*.115,bell);break;
      case 'move': beep(530,730,.067,.15); break;
      case 'select': notes([69,74],.06,.23); break;
      case 'start': notes([62,69,74,78],.062,.28); break;
      case 'jump': beep(232,690,.148,.30); break;
      case 'double': beep(490,940,.095,.19); notes([78,85],.055,.17); break;
      case 'dash': swish(2800,570,.17,.48); break;
      case 'land': swish(620,180,.108,.34); beep(97,60,.08,.19); break;
      case 'slash': swish(2350,550,.142,.46,.036); break;
      case 'upper': swish(510,2550,.18,.5,.03); beep(163,438,.14,.16,.074); break;
      case 'sweep': swish(3100,420,.244,.55,.06); beep(139,54,.2,.34,.12); break;
      case 'bounce': beep(188,715,.225,.34); notes([74,81],.072,.19); break;
      case 'parry': notes([79,86],.05,.31); swish(4900,1720,.09,.32); break;
      case 'perfect': notes([74,81,86,90],.043,.36); swish(5200,1830,.11,.44); break;
      case 'hit': beep(194,64,.112,.49); swish(3300,390,.089,.64); break;
      case 'hurt': beep(330,77,.32,.39,0,bell); swish(1000,310,.14,.34); break;
      case 'shield': beep(446,271,.1,.24,0,bell); beep(1220,877,.12,.19); break;
      case 'break': swish(3600,415,.33,.65); notes([94,86,78,71],.035,.22); break;
      case 'counter': beep(716,254,.12,.32,0,bell); drum(effects,t,.9,true); break;
      case 'spin': for(let i=0;i<3;i++)swish(750,3080,.255,.44,i*.239); break;
      case 'summon': notes([57,62,69,74],.07,.27); break;
      case 'crash': beep(212,40,.32,.53); swish(2100,187,.32,.75); break;
      case 'sing': notes([69,74,78,81,86],.077,.32); notes([62,66,69,74],.075,.21,piano); break;
      case 'collect': notes([78,81],.052,.26); break;
      case 'clear': notes([69,74,78,81],.092,.27); break;
      case 'wave': swish(165,980,.46,.31); beep(83,58,.34,.29); break;
      case 'shoot': beep(657,368,.185,.22,0,bell); break;
      case 'warn': beep(318,238,.13,.27,0,bell); beep(339,251,.105,.23,.12,bell); break;
      case 'charge': swish(200,1300,.32,.6); drum(effects,t,.84); break;
      case 'wall': beep(184,52,.28,.46); drum(effects,t+.03,.95,true); break;
      case 'slam': drum(effects,t,1.28); swish(2800,480,.21,.57); break;
      case 'kill': notes([62,74],.042,.2); break;
    }
  }
  return { unlock, setMode, pause, mute, sfx, hush, sync, dispose };
}
