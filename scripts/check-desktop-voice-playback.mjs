import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Run inside the disposable desktop renderer. Keep the real Web Audio clock,
// decoder, scene transitions and facial layer. Only the test output is muted.
async function prepare(captureMotion) {
  const load = path => import(new URL(path, location.href).href);
  const { createStage } = await load('/scene/stage.js');
  const { createVoicePack } = await load('/web/ui/voice-pack.js');
  const { actionRoutes } = await load('/scene/performance.js');
  const ctx = new AudioContext({sampleRate:48000});
  await ctx.resume();
  const meter = ctx.createAnalyser(), mute = ctx.createGain();
  meter.fftSize = 4096;
  mute.gain.value = 0;
  meter.connect(mute).connect(ctx.destination);
  const samples = new Float32Array(meter.fftSize);
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:-1100px;top:0;width:960px;height:540px';
  document.body.append(box);
  let stage, player, canvas, face, drawn;
  async function start() {
    stage?.dispose();
    canvas = document.createElement('canvas');
    box.replaceChildren(canvas);
    stage = await createStage(canvas, {
      start:'startup-greeting',
      async prepare(room) { player = await createVoicePack(room,meter); },
    });
    stage.setActive(false);
    stage.followPhone(false);
    face = null;
    stage.scene.traverse(mesh => {
      if (!face && mesh.isSkinnedMesh && mesh.morphTargetDictionary?.['あ'] !== undefined) face = mesh;
    });
    if (!face) throw Error('Missing face mesh');
    // The production renderer restores the underlying pose immediately after draw.
    stage.scene.onBeforeRender = () => { drawn = face.morphTargetInfluences.slice(); };
  }
  function settle() {
    for (let i=0;i<80;i++) {
      const s = stage.state();
      if (s.ready && !s.touching) return s.action;
      stage.elapse(500);
    }
    throw Error('Unfinished transition ' + stage.state().action);
  }
  function perform(id) {
    if (!stage.perform(id,false,true)) throw Error('Invalid exit ' + id + ' from ' + stage.state().action);
  }
  function loop(target) {
    for (let i=0;i<4;i++) {
      const current = settle();
      if (current === target) return;
      const next = stage.routes().find(edge => edge.to === target) ??
        stage.routes().find(edge => edge.to === 'seated-idle');
      if (!next) throw Error('No route to ' + target);
      perform(next.id);
    }
    throw Error('Could not reach ' + target);
  }
  function align(action,frame) {
    if (action === 'seated-greeting') {
      loop('seated-idle');
      if (!stage.greet()) throw Error('Greeting refused');
    } else if (actionRoutes[action]) loop(action);
    else if (action !== 'startup-greeting') {
      const [source,routes] = Object.entries(actionRoutes).find(([,edges]) => edges.some(e => e.clip === action));
      loop(source);
      perform(routes.find(e => e.clip === action).id);
    }
    const s = stage.state();
    let delta = frame-s.frame;
    if (delta<0) delta += s.period;
    stage.elapse(delta * 1000/30);
    stage.resume();
    stage.setActive(false);
    const at = stage.state();
    if (at.action !== action || Math.abs(at.frame-frame) > .01) throw Error('Missed cue ' + at.action + ' F' + at.frame);
  }
  await start();
  if (captureMotion) {
    const sheet = document.createElement('canvas');
    sheet.width = 6 * 300; sheet.height = 7 * 230;
    const pen = sheet.getContext('2d');
    align('seated-idle', 888);
    perform('typing');
    for (let i=0; i<42; i++) {
      stage.advance(i ? 1000/30 : 0);
      pen.drawImage(canvas,canvas.width*.26,0,canvas.width*.73,canvas.height,
        i%6*300,Math.floor(i/6)*230,300,230);
    }
    window.motionReview = sheet.toDataURL('image/png').split(',')[1];
    loop('sleep-breathing');
    perform('sleep-message/phone-reading');
    stage.elapse((144+22)*1000/30);
    stage.resume();
    stage.setActive(false);
    if (stage.state().action !== 'wake-to-phone' || Math.abs(stage.state().frame-23) > .01)
      throw Error('Missed message wake pose');
    await player.preload('life-wake');
    let starts = 0;
    if (!player.play('13B',0,()=>starts++)) throw Error('Wake playback refused');
    let last=ctx.currentTime;
    while (player.active) {
      await new Promise(resolve=>setTimeout(resolve,16));
      const now=ctx.currentTime;
      stage.advance((now-last)*1000);
      last=now;
      if (starts && !window.wakeReview && stage.state().frame>=34)
        window.wakeReview=canvas.toDataURL('image/png').split(',')[1];
      if (stage.state().action !== 'wake-to-phone' || stage.state().frame>98) throw Error('Wake layer failed to settle');
    }
    if (starts!==1 || !window.wakeReview) throw Error('No wake review frame');
    const {VoiceDirector} = await load('/web/director/voices.js');
    await player.preload('focus-start');
    const {Director} = await load('/web/director/director.js');
    for (const phone of [false,true]) {
      const history = {};
      const voices = new VoiceDirector(player, {history});
      const director = new Director();
      loop('sleep-breathing');
      const began = Date.now();
      voices.timer({action:'start',state:{settings:{sound:true},group:{startedAt:began},
        phase:{id:'wake',kind:'work',round:1,paused:false}}},began,true);
      const step = ms => {
        const facts = {now:began+ms,visible:true,focusing:true,pomodoro:true,workers:0,
          focusOpening:phone?'confirmed':undefined,openingPending:phone,hour:14};
        const out = director.direct(stage,facts);
        voices.step(facts,stage.state(),out);
      };
      step(0);
      const target = phone ? 'phone-reading' : 'typing';
      if (stage.state().action!=='sleep-message' || stage.state().destination!==target)
        throw Error('Wrong wake route: '+target);
      if (phone) {
        stage.elapse(144*1000/30);
        step(144*1000/30);
      }
      stage.elapse((phone?26:271)*1000/30);
      stage.resume();
      stage.setActive(false);
      step((phone?170:271)*1000/30);
      if (!player.active) throw Error('Missing focus wake voice: '+target);
      last=ctx.currentTime;
      const deadline=last+4, shot=phone?'phoneWakeReview':'focusWakeReview';
      let peak=0;
      while (player.active && ctx.currentTime<deadline) {
        await new Promise(resolve=>setTimeout(resolve,16));
        const now=ctx.currentTime;
        stage.advance((now-last)*1000);
        last=now;
        meter.getFloatTimeDomainData(samples);
        for (const value of samples) peak=Math.max(peak,Math.abs(value));
        if (history['focus-start'] && !window[shot] && stage.state().frame>=(phone?38:282))
          window[shot]=canvas.toDataURL('image/png').split(',')[1];
      }
      if (player.active || !window[shot] || peak<.0001 || settle()!==target || history['life-wake'])
        throw Error('Focus wake did not finish correctly: '+target);
    }
    await start();
  }
  const takes = [...player.events.values()].flatMap(event => event.takes.map(take => ({event,take})));
  window.playbackCheck = async (index, capture) => {
    if (index === null) {
      stage.dispose(); box.remove(); await ctx.close(); delete window.playbackCheck; return;
    }
    const {event,take} = takes[index];
    if (index && event.baseAction === 'startup-greeting') await start();
    await player.preload(event.key);
    align(event.baseAction,take.referenceStartFrame);
    if (event.sync === 'touch' && !stage.touch()) throw Error('Touch refused');
    let heard=0, audioPeak=0, facePeak=0, frames=0, image;
    let last=ctx.currentTime;
    const end=last + take.frames/30 + 2;
    if (!player.play(take.id,0,()=>heard++)) throw Error('Playback refused');
    while (player.active && ctx.currentTime < end) {
      await new Promise(resolve => setTimeout(resolve,16));
      const now=ctx.currentTime;
      drawn=null;
      stage.advance((now-last)*1000);
      last=now;
      frames++;
      meter.getFloatTimeDomainData(samples);
      for (const value of samples) audioPeak=Math.max(audioPeak,Math.abs(value));
      const base=face.morphTargetInfluences;
      const delta=Math.max(...drawn.map((value,i)=>Math.abs(value-(base[i] ?? 0))));
      if (capture && delta>facePeak) image=canvas.toDataURL('image/png').split(',')[1];
      facePeak=Math.max(facePeak,delta);
      if (!player.active && delta>1e-5) throw Error('Face did not return to the base pose');
    }
    if (player.active || ctx.state !== 'running') throw Error('Playback stalled');
    return {id:take.id, action:event.baseAction, heard, frames, audioPeak, facePeak, image};
  };
  return takes.map(({take})=>take.id);
}

export async function checkVoicePlayback(window) {
  const read = code => window.webContents.executeJavaScript(code,true);
  const shots = process.env.MIKU_CHECK_SHOTS;
  const ids = await read('(' + prepare.toString() + ')(' + !!shots + ')');
  if (shots) writeFileSync(join(shots,'typing-frames.png'), Buffer.from(await read('window.motionReview'),'base64'));
  if (shots) writeFileSync(join(shots,'wake-message.png'), Buffer.from(await read('window.wakeReview'),'base64'));
  if (shots) writeFileSync(join(shots,'wake-focus.png'), Buffer.from(await read('window.focusWakeReview'),'base64'));
  if (shots) writeFileSync(join(shots,'wake-focus-phone.png'), Buffer.from(await read('window.phoneWakeReview'),'base64'));
  if (process.argv.includes('--motion-only') && shots) {
    await read('window.playbackCheck(null)');
    console.log('Checked 42 typing frames, message and focus wake handoffs');
    return;
  }
  const results = [];
  try {
    assert.equal(new Set(ids).size,54);
    for (const [i,id] of ids.entries()) {
      const {image,...result} = await read('window.playbackCheck(' + i + ',' + !!shots + ')');
      assert.equal(result.id,id);
      assert.equal(result.heard,1,id);
      assert.ok(result.audioPeak>.0001 && result.facePeak>.0001,JSON.stringify(result));
      if (shots) writeFileSync(join(shots,id+'.png'),Buffer.from(image,'base64'));
      results.push(result);
      console.log('Playback',id,result.action,result.frames,'draws');
    }
    if (shots) writeFileSync(join(shots,'playback.json'),JSON.stringify(results,null,2));
    console.log('Verified',results.length,'Web Audio and Three.js playbacks');
  } finally {
    await read('window.playbackCheck(null)');
  }
}
