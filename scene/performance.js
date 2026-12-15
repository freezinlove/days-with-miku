import {touchLayer} from './touch.js';
import * as T from 'three';
import {pose} from './camera.js';

const fps = 30;
const smooth = t => (t = T.MathUtils.clamp(t, 0, 1), t*t*(3-2*t));
export const actionTitles = {
  typing:'打字', 'seated-idle':'闲坐', 'startup-greeting':'起身问候', 'seated-greeting':'坐姿问候', 'chin-rest':'托腮想词',
  'headphone-listen':'扶耳静听', 'recline-and-yawn':'靠回看屏幕、打哈欠',
  'handheld-pickup':'拿起掌机', 'handheld-play':'掌机游玩', 'handheld-dock':'放回掌机',
  'fall-asleep':'犯困入睡', 'sleep-breathing':'睡眠呼吸', 'wake-up':'自然醒来',
  'idle-message':'闲坐来信', 'handheld-message':'来信放回掌机', 'sleep-message':'来信醒来',
  'phone-pickup':'拿起手机', 'phone-reading':'看手机', 'phone-reply':'拇指回信',
  'phone-putdown':'放回手机', 'phone-to-typing':'松手回键',
  'typing-to-idle':'收手回闲坐','idle-to-typing':'起手打字',
  'handheld-to-phone':'掌机归位后拿手机','wake-to-phone':'醒来拿手机',
  'idle-to-phone':'闲坐来信拿手机','phone-putdown-idle':'放回手机回闲坐',
};
// Each choice names the actual source loop, first clip and eventual destination.
// Intermediate handoffs are timed by the production animation assets.
function route(clip, to=clip, id=clip===to?clip:clip+'/'+to) {
  return {id,clip,to,label:clip===to || id===to?actionTitles[clip]:actionTitles[clip]+' → '+actionTitles[to]};
}
export const actionRoutes = {
  typing:[route('typing-to-idle','seated-idle','seated-idle'),route('chin-rest','typing'),route('headphone-listen','typing'),
    route('recline-and-yawn','typing'),route('phone-pickup','phone-reading')],
  'seated-idle':[route('idle-to-typing','typing','typing'),route('handheld-pickup','handheld-play'),
    route('fall-asleep','sleep-breathing'),route('idle-message','typing'),route('idle-message','phone-reading')],
  'handheld-play':[route('handheld-dock','seated-idle'),route('handheld-message','typing'),route('handheld-message','phone-reading')],
  'sleep-breathing':[route('wake-up','seated-idle'),route('sleep-message','typing'),route('sleep-message','phone-reading')],
  'phone-reading':[route('phone-putdown','typing'),route('phone-putdown','seated-idle')],
};
function remapFrame(frame, pairs) {
  if (!pairs) return frame;
  let i=1;
  while (i<pairs.length-1 && frame>pairs[i][0]) i++;
  const [a,b]=pairs.slice(i-1,i+1);
  return T.MathUtils.lerp(a[1],b[1],T.MathUtils.clamp((frame-a[0])/(b[0]-a[0]),0,1));
}

// Transfer an authored movement from its reference loop phase to the live phase.
function loopPhaseLayer(mixer, sourceTracks, targetTracks) {
  const targets=new Map(targetTracks.map(t=>[t.name,t]));
  const samples=[], offsets=[];
  for(const track of sourceTracks){
    const rotation=track.name.endsWith('.quaternion');
    if(!rotation && !track.name.endsWith('.position'))continue;
    const size=track.getValueSize();
    if(!track.values.some((v,i)=>Math.abs(v-track.values[i%size])>1e-6))continue;
    const reacted=targets.get(track.name);
    if(!reacted)continue;
    const value=rotation?[0,0,0,1]:[0,0,0];
    const offset=new track.constructor(track.name,[0],value);
    offsets.push(offset);
    samples.push({rotation,values:offset.values,actual:track.createInterpolant(),reference:track.createInterpolant(),
      reacted:rotation?reacted.createInterpolant():null});
  }
  const action=mixer.clipAction(new T.AnimationClip('当前循环相位',1,offsets,T.AdditiveAnimationBlendMode));
  action.play();action.paused=true;
  const delta=new T.Quaternion(),base=new T.Quaternion(),baked=new T.Quaternion();
  return (liveTime,clipTime,weight,referenceTime=clipTime)=>{
    action.enabled=weight>0;
    if(!action.enabled)return;
    for(const s of samples){
      const live=s.actual.evaluate(liveTime),ref=s.reference.evaluate(referenceTime);
      if(s.rotation){
        // Apply the phase change on the left in local space. Three's additive
        // quaternion mixer multiplies on the right, so change basis first.
        baked.fromArray(s.reacted.evaluate(clipTime));
        delta.copy(baked).invert().multiply(base.fromArray(live)).multiply(base.fromArray(ref).invert()).multiply(baked);
        delta.normalize().toArray(s.values);
      }else{
        for(let i=0;i<3;i++)s.values[i]=live[i]-ref[i];
      }
    }
    action.setEffectiveWeight(weight);
  };
}

const isGreeting=key=>key==='startup-greeting'||key==='seated-greeting';
export function performancePlayer(model, meta, preset, props, onCamera, messages, popBubble, tickBubble, {start='typing', touches={}}={}) {
  const touch=touchLayer(model,touches);
  const mixer=new T.AnimationMixer(model.scene);
  const edges=meta.phone.sequence, enter=meta.phone.entry.typing;
  const push=meta.phone.camera.push.trigger;
  const pushFrame=key=>key===push.clip ? push.localFrame : meta.clips[key].cameraFrame;
  const defaults={bodyBlendFrames:preset.bodyAndAccessories.body.durationSeconds*fps,
    accessoryBlendFrames:preset.bodyAndAccessories.accessories.durationSeconds*fps};
  const masks=new Set(meta.phone.clips['phone-reply'].mask);
  const parts=new Map(),clips=new Map(model.animations.map(clip=>[clip.name,clip]));
  function actionsFor(key) {
    if(parts.has(key))return parts.get(key);
    const clip=clips.get(key);
    const groups={body:[],torso:[],hair:[],thumbs:[]};
    for (const track of clip.tracks) {
      track.times=track.times.map(t=>t-1/fps);
      const i=track.name.lastIndexOf('.');
      const node=track.name.slice(0,i);
      const part=masks.has(node) && track.name.endsWith('.quaternion')?'thumbs':
        /連続截面|连续截面|刘海.*弯曲|发束|ツインテ|髪|领带/.test(node)?'hair':
        /^(Miku_V4_arm|全ての親|センター|グルーブ|下半身|上半身2?|首|頭)$/.test(node)?'torso':'body';
      groups[part].push(track);
    }
    const actions={};
    for (const [part,tracks] of Object.entries(groups)) {
      if (!tracks.length) continue;
      const length=part==='hair'?meta.clips[clip.name].accessoryFrames:meta.clips[clip.name].frames;
      const action=mixer.clipAction(new T.AnimationClip(clip.name+'/'+part, (length-1)/fps, tracks));
      action.setLoop(T.LoopOnce,1);action.clampWhenFinished=true;
      action.play(); action.paused=true; action.enabled=false; actions[part]=action;
    }
    parts.set(clip.name,actions);
    return actions;
  }
  let current={key:'typing',frame:104}, previous=null, blend=defaults, age=0;
  let destination='typing', reply=false, replyWeight=0, replyFrame=1, follow=true;
  let pendingMessage=null, scheduled=null, lastExit=null;
  let playPhase=null,phaseLayer=null;
  const entryLayers=new Map();
  let entryLayer=null;
  const wakeHairLayers=new Map();
  let wakeHair=null,sleepPhase=1;
  const gestures=new Set(['chin-rest','headphone-listen','recline-and-yawn']);
  const bases=messages.reactionByActivity;
  const rest=meta.clips['handheld-pickup'].props;
  const phoneRest=meta.clips['phone-pickup'].props;
  const targets=[
    ['手机 · 握持根节点',props.phone,phoneRest],
    ['掌机演出 · 双屏机身',props.handheld,rest],
    ['掌机演出 · 椅脚位移',props.base,rest],
    ['掌机演出 · 座面旋转',props.seat,rest],
    ['掌机演出 · 椅背铰链',props.hinge,rest],
    ['椅背 · 后靠铰轴',props.phoneHinge,phoneRest],
  ];
  const from=new T.Object3D(),to=new T.Object3D();
  const liveProp=new T.Object3D(),referenceProp=new T.Object3D(),corrected=new T.Quaternion();
  let handoff=null;
  function nextHandoff(key){
    const {frames:end,readingFrame,targetPhase}=meta.clips[key];
    if(key==='seated-greeting')return {at:end-defaults.accessoryBlendFrames,key:'seated-idle',frame:targetPhase,
      rule:{...defaults,bodyDelay:defaults.accessoryBlendFrames-defaults.bodyBlendFrames}};
    if(targetPhase)return {at:end-defaults.bodyBlendFrames,key:destination,frame:targetPhase};
    if(readingFrame)return {at:readingFrame,key:'phone-reading',rule:edges.pickupToReading,frame:1};
    if(key==='phone-pickup'||key==='phone-putdown'||key==='phone-to-typing'){
      const rule=key==='phone-pickup'?edges.pickupToReading:key==='phone-to-typing'?edges.keyboardBridgeToTyping:
        destination==='seated-idle'?edges.putdownToIdle:edges.putdownToKeyboardBridge;
      return {at:rule.whenSourceLocalFrame,key:rule.to,rule,frame:rule.defaultTargetPhase||rule.targetLocalFrame};
    }
    if(key.endsWith('-message')){
      if(destination==='phone-reading'){
        const rule=meta.phone.entry[key.split('-')[0]];
        return {at:1+rule.offsetFramesFromReaction,key:rule.clip||'phone-pickup',rule,frame:rule.pickupLocalStart};
      }
      const typing=meta.clips[key].typingHandoff;
      return {at:end,key:'typing',frame:typing.phase+end-1-typing.start};
    }
    if(key==='handheld-pickup')return {at:end-6,key:'handheld-play'};
    if(key==='handheld-dock')return {at:end-30,key:'seated-idle',rule:{...defaults,bodyBlendFrames:30}};
    if(key==='fall-asleep')return {at:end,key:'sleep-breathing'};
    // The wake Action ends on seated-idle 391. Start both clocks six frames earlier.
    if(key==='wake-up')return {at:end-defaults.bodyBlendFrames,key:'seated-idle',frame:391-defaults.bodyBlendFrames};
    if(gestures.has(key)){
      // The last authored pose meets beat 4 of typing for the ear and chin
      // gestures, and beat 1 for the yawn. Hands and keycaps share this phase.
      const beat=key==='recline-and-yawn'?1:4,period=meta.clips.typing.period;
      const bodyStart=end-defaults.bodyBlendFrames;
      const hairStart=meta.clips[key].hairWeights.findLastIndex(weight=>weight>=1-1e-6)+1;
      const at=hairStart>0?Math.min(bodyStart,hairStart):bodyStart;
      return {at,key:'typing',frame:1+(beat-1-(end-at)+period)%period,
        rule:{...defaults,bodyDelay:bodyStart-at}};
    }
    return null;
  }
  function goto(key,rule=defaults,frame=1) {
    if(entryLayer)entryLayer(0,0,0);
    entryLayer=null;
    if(rule.referencePhase){
      if(!entryLayers.has(key)){
        const tracks=id=>{
          const parts=actionsFor(id), torso=parts.torso.getClip().tracks;
          if(key==='sleep-message')return torso.filter(t=>/^(上半身2?|首|頭)\./.test(t.name));
          if(key!=='idle-message' && key!=='idle-to-phone')return torso;
          // The idle sway counter-rotates the arms to keep the hands on the lap.
          // Sleeve guides share the same phase correction through the phone pickup.
          const arms=parts.body.getClip().tracks.filter(t=>
            /^(?:[左右](?:肩|腕|腕捩|ひじ|手捩|手首)|Sleeve[LR](?:Bend\d+|Roll\d+|Cuff))\./.test(t.name));
          return torso.concat(arms);
        };
        entryLayers.set(key,loopPhaseLayer(mixer,tracks(current.key),tracks(key)));
      }
      entryLayer=entryLayers.get(key);
    }
    if(wakeHair)wakeHair(0,0,0);
    wakeHair=null;
    if(current.key==='sleep-breathing' && (key==='wake-up'||key==='sleep-message')){
      sleepPhase=local(current);
      if(!wakeHairLayers.has(key)){
        const hair=actionsFor(current.key).hair.getClip().tracks.filter(t=>!t.name.includes('领带'));
        wakeHairLayers.set(key,loopPhaseLayer(mixer,hair,actionsFor(key).hair.getClip().tracks));
      }
      wakeHair=wakeHairLayers.get(key);
    }
    previous=current;current={key,frame};age=0;blend=rule;handoff=nextHandoff(key);
    if (isPutdown(key) && follow) onCamera('main');
  }
  function local(state,accessory=false) {
    const spec=meta.clips[state.key];
    let f=state.frame;
    if (accessory && state.key==='phone-putdown' && destination==='typing') {
      f=remapFrame(f,edges.putdownToKeyboardBridge.sourceAccessoryTimeKeys);
    }
    if(!spec.period)return Math.min(f,accessory?spec.accessoryFrames:spec.frames);
    const phase=(f-1)%spec.period;
    return spec.period-phase<1e-7?1:1+phase;
  }
  function isPutdown(key){return key==='phone-putdown'||key==='phone-putdown-idle';}
  function apply(state,body,hair,torso) {
    const actions=actionsFor(state.key);
    for (const [type,a] of Object.entries(actions)) {
      a.enabled=true;
      a.time=(local(state,type==='hair')-1)/fps;
      a.setEffectiveWeight(type==='torso'?torso:type==='hair'?hair:type==='thumbs'?body*(1-replyWeight):body);
    }
  }
  function step(dt,samplePose=true) {
    touch.advance(dt);
    const old=current.frame;
    current.frame+=dt; age+=dt;
    if (previous) previous.frame+=dt;
    const key=current.key, f=current.frame;
    if (pendingMessage) {
      pendingMessage.left-=dt;
      if(pendingMessage.left<=1e-7) {
        if (lastExit?.source===key) lastExit.responseFrame=local(current);
        if(key==='handheld-play')playPhase=local(current);
        goto(pendingMessage.key,entryRules[pendingMessage.key]||defaults,1-pendingMessage.left);
        pendingMessage=null;
      }
    } else {
      const cue=pushFrame(key);
      if(old<cue && f>=cue && follow)onCamera('phone');
      if(handoff && f>=handoff.at-1e-7)goto(handoff.key,handoff.rule,handoff.frame);
    }
    const w=previous?smooth((age-(blend.bodyDelay||0))/blend.bodyBlendFrames):1;
    // Both clips advance during the blend. Zero endpoint slopes preserve the live
    // sway velocity on entry and the authored velocity on exit, including fractional frames.
    const torso=previous && blend.torsoFrames?smooth((age-(blend.torsoHold||0))/blend.torsoFrames):w;
    let h=previous?smooth(age/blend.accessoryBlendFrames):1;
    if(previous) {
      const sample=(weights,f)=>T.MathUtils.lerp(weights[Math.floor(f)-1],weights[Math.ceil(f)-1],f%1);
      const a=meta.clips[current.key].hairWeights,b=meta.clips[previous.key].hairWeights;
      // The fall and breathing Actions share the exact hair pose at frame 451.
      // Start the breathing motion there, with no second fade through a held tail.
      if(previous.key==='fall-asleep' && current.key==='sleep-breathing' &&
        meta.clips[previous.key].accessoryFrames===meta.clips[previous.key].frames)h=1;
      else if (a?.length) h=Math.min(h,sample(a,local(current,true)));
      else if(b?.length) h=1-sample(b,local(previous,true));
    }
    const replying=reply && current.key==='phone-reading';
    const release=isPutdown(current.key)?edges.readingToPutdown.activeReplyFadeOutFrames:edges.reply.exitFrames;
    replyWeight=T.MathUtils.clamp(replyWeight+(replying?dt/edges.reply.enterFrames:-dt/release),0,1);
    if (replyWeight>0) replyFrame+=dt; else replyFrame=1;
    if(samplePose)sample(w,h,torso);
    if (previous && w>=.999999 && h>=.999999 && torso>=.999999) {
      if(entryLayer)entryLayer(0,0,0);
      entryLayer=null;previous=null;
    }
  }
  function sample(w,h,torso){
    for (const actions of parts.values()) for (const a of Object.values(actions)) a.enabled=false;
    const coreWeight=entryLayer?w:torso;
    if (previous) apply(previous,1-w,1-h,1-coreWeight);
    apply(current,w,h,coreWeight);
    if(entryLayer && previous){
      const period=meta.clips[previous.key].period;
      const reference=(blend.referencePhase-1+age)%period;
      entryLayer((local(previous)-1)/fps,(local(current)-1)/fps,coreWeight*(1-torso),reference/fps);
    }
    if(wakeHair){
      // The opening breath is still visible while the eyes wake. Keep its live
      // hair displacement, releasing it as the neck starts to carry the hair.
      const period=meta.clips['sleep-breathing'].period;
      const weight=h*(1-smooth((age-15)/30));
      wakeHair(((sleepPhase-1+age)%period)/fps,(local(current,true)-1)/fps,weight,age/fps);
      if(age>=45)wakeHair=null;
    }
    let liveFrame=1,phaseWeight=0;
    if(current.key==='handheld-message' && playPhase!==null){
      const [start,end]=meta.clips[current.key].releasePlay;
      phaseWeight=1-smooth((current.frame-start)/(end-start));
      liveFrame=1+(playPhase+current.frame-2)%meta.clips['handheld-play'].period;
      if(!phaseLayer){
        const tracks=key=>{const p=actionsFor(key);return [p.body,p.torso,p.thumbs].filter(Boolean).flatMap(a=>a.getClip().tracks);};
        phaseLayer=loopPhaseLayer(mixer,tracks('handheld-play'),tracks(current.key));
      }
      if(!phaseWeight)playPhase=null;
    }
    phaseLayer?.((liveFrame-1)/fps,(current.frame-1)/fps,phaseWeight*w);
    if (replyWeight>0) {
      const a=actionsFor('phone-reply').thumbs;a.enabled=true;a.time=((replyFrame-1)%meta.clips['phone-reply'].period)/fps;
      a.setEffectiveWeight(replyWeight);
    }
    touch.restore();
    mixer.update(0);
    touch.sample();
    for (const [slot,obj,restPose] of targets) {
      const sample=(state,temp)=>{
        const rows=meta.clips[state.key].props[slot];
        pose(rows || restPose[slot],rows?local(state):1,temp);
      };
      sample(current,to);
      const playRows=meta.clips['handheld-play'].props[slot];
      if(phaseWeight && playRows){
        pose(playRows,liveFrame,liveProp);pose(playRows,current.frame,referenceProp);
        to.position.addScaledVector(liveProp.position.sub(referenceProp.position),phaseWeight);
        corrected.copy(liveProp.quaternion).multiply(referenceProp.quaternion.invert()).multiply(to.quaternion);
        to.quaternion.slerp(corrected,phaseWeight);
      }
      if (previous) {sample(previous,from);obj.position.lerpVectors(from.position,to.position,w);obj.quaternion.copy(from.quaternion).slerp(to.quaternion,w);}
      else {obj.position.copy(to.position);obj.quaternion.copy(to.quaternion);}
    }
    props.hinge.position.add(props.gamePivot);
    props.phoneHinge.position.add(props.phonePivot);
    const yawn=meta.clips['recline-and-yawn'].props['哈欠 · 靠背变换'];
    if(current.key==='recline-and-yawn'||previous?.key==='recline-and-yawn'){
      const state=current.key==='recline-and-yawn'?current:previous;
      const weight=state===current?w:1-w;
      pose(yawn,local(state),to);
      props.yawn.position.copy(to.position).multiplyScalar(weight);
      props.yawn.quaternion.identity().slerp(to.quaternion,weight);
    } else {props.yawn.position.set(0,0,0);props.yawn.quaternion.identity();}
    const currentGreeting=isGreeting(current.key), outgoing=previous && isGreeting(previous.key);
    const standing=current.key==='startup-greeting'?current:previous?.key==='startup-greeting'?previous:null;
    props.greeting?.(standing?local(standing):0,currentGreeting?w:outgoing?1-w:0);
  }
  const ready=()=>!!actionRoutes[current.key] && !previous && !pendingMessage;
  const sway={...defaults,torsoFrames:15};
  const fromLoopStart={...defaults,referencePhase:1,torsoFrames:30};
  const entryRules={'phone-pickup':enter,'phone-putdown':edges.readingToPutdown,
    'typing-to-idle':{...sway,referencePhase:440},'idle-to-typing':{...sway,referencePhase:888},
    'headphone-listen':sway,'recline-and-yawn':sway,
    'chin-rest':fromLoopStart,'idle-to-phone':fromLoopStart,
    'idle-message':{...fromLoopStart,referencePhase:meta.clips['idle-message'].referencePhase||1},
    'fall-asleep':{...defaults,bodyBlendFrames:24},
    'wake-up':{...defaults,bodyBlendFrames:18},
    // Carry the first second of breathing, then release it by the authored glance at frame 82.
    'sleep-message':{...defaults,bodyBlendFrames:18,referencePhase:1,torsoHold:30,torsoFrames:51},
    'handheld-pickup':{...defaults,bodyBlendFrames:30},'handheld-dock':{...defaults,bodyBlendFrames:12}};
  // quiet: she reaches for the phone herself, so no message bubble and no reaction delay.
  function fire(edge, quiet=false) {
    touch.fade();
    const source=current.key;
    scheduled=null;
    destination=edge.to;
    lastExit={source,edge:edge.id,label:edge.label,frame:local(current),period:meta.clips[source].period};
    reply=false;
    if(bases[source]===edge.clip) {
      const key=source==='seated-idle' && destination==='phone-reading'?meta.phone.entry.idle.reaction:edge.clip;
      if(quiet) {
        if(source==='handheld-play')playPhase=local(current);
        goto(key,entryRules[key]||defaults);
      } else {
        popBubble();
        pendingMessage={key,left:messages.bubbleExpandedFrame-1+messages.reactionDelaySeconds*fps};
      }
    } else {
      const key=edge.clip==='phone-putdown' && destination==='seated-idle'?edges.putdownToIdle.clip||edge.clip:edge.clip;
      goto(key,entryRules[edge.clip]||defaults);
    }
  }
  function trigger(id,random=false,quiet=false) {
    if(!ready())return false;
    const edge=actionRoutes[current.key].find(option=>option.id===id);
    if(!edge)return false;
    if(random){
      const period=meta.clips[current.key].period;
      const frame=1+Math.floor(Math.random()*period);
      const wait=(frame-local(current)+period)%period;
      if(wait>1e-7){scheduled={edge,frame,due:current.frame+wait};return true;}
    }
    fire(edge,quiet);
    return true;
  }
  if(isGreeting(start)){current={key:start,frame:1};destination='seated-idle';handoff=nextHandoff(start);}
  // While offscreen, split only at cues and handoffs. The camera gets the time
  // before a cue under its old target, and only the remainder under its new one.
  function advance(seconds,moveCamera){
    let frames=seconds*fps;
    while(frames>1e-7){
      const cue=pushFrame(current.key);
      const n=Math.min(frames,moveCamera?Infinity:1,scheduled?scheduled.due-current.frame:Infinity,
        pendingMessage?.left??Infinity,handoff?handoff.at-current.frame:Infinity,
        moveCamera && cue>current.frame ? cue-current.frame : Infinity);
      moveCamera?.(n);
      tickBubble(n/fps);step(n,!moveCamera);frames-=n;
      if(scheduled && current.frame>=scheduled.due-1e-7)fire(scheduled.edge);
    }
  }
  step(0);
  return {
    tick:advance,
    sample:()=>step(0),
    greet(){
      if(current.key!=='seated-idle' || !ready() || scheduled || touch.active)return false;
      destination='seated-idle';
      goto('seated-greeting');
      return true;
    },
    skipGreeting(){
      if(!isGreeting(current.key))return;
      current={key:handoff.key,frame:handoff.frame};
      handoff=null;previous=null;age=0;
      step(0);
    },
    touch: amount=>ready() && !scheduled && touch.play(current.key,amount),
    fadeTouch:touch.fade,
    trigger, cancel(){scheduled=null;},
    toggleReply(){if(ready() && current.key==='phone-reading') reply=!reply;},
    setReply(value){reply=!!value;},
    setFollow(value){follow=value;},
    state:()=>({action:current.key,frame:local(current),period:meta.clips[current.key].period,destination,reply,follow,
      phonePushInMs:pushFrame(current.key)==null ? undefined : (pushFrame(current.key)-current.frame)*1000/fps,
      ready:ready(),touchAvailable:!!touches[current.key],touching:touch.active,pending:pendingMessage?.key||null,lastExit,
      scheduled:scheduled?{edge:scheduled.edge.id,label:scheduled.edge.label,frame:scheduled.frame}:null}),
  };
}
