import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {sceneAssets} from './scene-assets.mjs';
import {mock} from 'node:test';
import {Object3D, Quaternion, Vector3} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {actionRoutes, performancePlayer} from '../scene/performance.js';

const root=new URL('../',import.meta.url);
const json=async path=>JSON.parse(await readFile(new URL(path,root),'utf8'));
const release=await json('scene-assets.lock.json');
await sceneAssets();
const path='scene-assets/'+release.bundle+'/';
const meta=await json(path+'performance.json');
async function glb(name){
  const bytes=await readFile(new URL(path+name+'.glb',root));
  return new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'');
}
const model=await glb('performer');
const props=Object.fromEntries(['phone','handheld','base','seat','hinge','phoneHinge','yawn'].map(k=>[k,new Object3D()]));
props.gamePivot=new Vector3();props.phonePivot=new Vector3();
let bubbles=0;
const messages=await json('scene/message-response.json'), cameras=[];
const preset=await json(path+'transitions.json');
if (existsSync(new URL('animation/transitions.json',root))) {
  assert.deepEqual(preset,await json('animation/transitions.json'),'The served blend preset differs from the art library');
}
for (const layer of ['body', 'accessories']) {
  assert.equal(preset.bodyAndAccessories[layer].curve,'smoothstep','Player only implements smoothstep');
  assert.equal(preset.bodyAndAccessories[layer].blend,'replace','Player only implements base-layer replacement');
}
const replyClip=model.animations.find(clip=>clip.name==='phone-reply');
assert.deepEqual(replyClip.tracks.map(track=>track.name).sort(),
  meta.phone.clips['phone-reply'].mask.map(name=>name+'.quaternion').sort(),'Reply owns only the published thumb rotations');
let faceShadowFade;
const opening=performancePlayer(model,meta,preset,props,()=>{},messages,()=>{},()=>{},
  {start:'startup-greeting',onGreetingWeight:weight=>faceShadowFade=weight});
assert.equal(opening.state().action,'startup-greeting');
assert.equal(faceShadowFade,1,'The face mask is fully on at the start of the greeting');
const greeting=meta.clips['startup-greeting'];
const handoff=greeting.frames-Math.round(preset.bodyAndAccessories.accessories.durationSeconds*30);
assert.equal(greeting.frames,154);
assert.equal(handoff,139);
assert.equal(greeting.targetPhase,226);
const seatBones=['下半身','左足首','右足首'].map(name=>model.scene.getObjectByName(name));
const waveHand=model.scene.getObjectByName('右手首');
const supportHand=model.scene.getObjectByName('左手首');
const world=bone=>bone.getWorldPosition(new Vector3());
opening.tick(0);
const seated=seatBones.map(world), lap=world(waveHand), support=world(supportHand);
let waveHeight=0;
for(let f=1;f<handoff;f++){
  opening.tick(1/30);
  for(const [i,bone] of seatBones.entries())
    assert(world(bone).distanceTo(seated[i])<.004,'The startup greeting must remain seated with planted feet');
  waveHeight=Math.max(waveHeight,world(waveHand).y-lap.y);
  assert(world(supportHand).y-support.y<.10,'The left hand stays near the lap during the right-hand wave');
}
assert(waveHeight>.22&&waveHeight<.38,'The seated greeting must contain a small raised wave');
assert.equal(opening.state().action,'seated-idle');
assert.equal(opening.state().frame,greeting.targetPhase);
assert(world(waveHand).distanceTo(lap)<.012,'Return the waving hand to the lap before handing over');
assert.equal(faceShadowFade,1,'The face mask stays on through the greeting');
const faceFade=[faceShadowFade];
for(let f=handoff;f<greeting.frames+1;f++){
  opening.tick(1/30);
  faceFade.push(faceShadowFade);
}
assert(faceFade.some(weight=>weight>0 && weight<1),'The face mask blends out on the handoff');
assert(faceFade.every((weight,i)=>weight>=0 && (i===0 || weight<=faceFade[i-1])),'The face mask fade is monotonic');
assert.equal(faceShadowFade,0,'The face mask clears once idle takes over');
assert(!Object.values(actionRoutes).flat().some(edge=>edge.clip==='startup-greeting'),'The greeting only opens the scene');
const player=performancePlayer(model,meta,preset,props,key=>cameras.push(key),
  messages,()=>bubbles++,()=>{},{onGreetingWeight:weight=>faceShadowFade=weight});
assert.equal(faceShadowFade,0,'A stage started without the greeting has no face mask');
const reactionDelay=messages.bubbleExpandedFrame-1+messages.reactionDelaySeconds*30;
assert.equal(reactionDelay,23.5);
const bubble=await glb(messages.bubbleAction);
const width=bubble.animations.flatMap(clip=>clip.tracks)
  .find(track=>track.name==='消息提示_·_弹出控制.scale').createInterpolant();
const fullWidth=messages.bubbleExpandedFrame;
assert(width.evaluate((fullWidth-1)/30)[0]<1 && width.evaluate(fullWidth/30)[0]>=1);
const head=model.scene.getObjectByName('頭');
const wrists=['左手首','右手首'].map(name=>model.scene.getObjectByName(name));
const wristPositions=()=>wrists.map(wrist=>wrist.getWorldPosition(new Vector3()));
const caps=[];
model.scene.getObjectByName('键帽组').traverse(node=>{if(node.morphTargetInfluences)caps.push(node);});
assert(caps.length);
const frame=n=>player.tick(n/30);
function until(key){
  for(let n=0;n<1800;n++){
    const s=player.state();
    if(s.action===key && s.ready)return;
    frame(1);
  }
  assert.fail('Did not reach '+key+' from '+JSON.stringify(player.state()));
}
function go(id){
  assert(player.trigger(id),'Rejected legal edge '+id);
  if(id==='typing'||id==='seated-idle')assert.equal(player.state().action,id==='typing'?'idle-to-typing':'typing-to-idle');
}
function checkSleepJunction(count){
  let before=head.getWorldPosition(new Vector3());
  for(let f=0;f<count;f++){
    frame(1);
    const after=head.getWorldPosition(new Vector3());
    assert(before.distanceTo(after)<.004,'Head jumped at sleep junction');
    before=after;
  }
}
function schedule(id,framesBack){
  const {frame,period}=player.state();
  const target=1+(Math.floor(frame)-1+period-framesBack)%period;
  const rng=mock.method(Math,'random',()=>(target-.5)/period);
  try{assert(player.trigger(id,true));}finally{rng.mock.restore();}
}
const ends={
  'handheld-play':['handheld-dock/seated-idle','handheld-message/typing','handheld-message/phone-reading'],
  'sleep-breathing':['wake-up/seated-idle','sleep-message/typing','sleep-message/phone-reading'],
  'phone-reading':['phone-putdown/typing','phone-putdown/seated-idle'],
};
function checkPlayingGrip(phase,clipFrame){
  const play=model.animations.find(c=>c.name==='handheld-play');
  const reaction=model.animations.find(c=>c.name==='handheld-message');
  const period=meta.clips[play.name].period;
  const live=1+(phase+clipFrame-2)%period;
  const rows=meta.clips[play.name].props['掌机演出 · 双屏机身'];
  const low=new Vector3().fromArray(rows[Math.floor(live)-1]),high=new Vector3().fromArray(rows[Math.ceil(live)-1]);
  assert(props.handheld.position.distanceTo(low.lerp(high,live%1))<0.00005,'Handheld returned to the reference phase');
  const track='右手首.quaternion';
  function sample(clip,f){
    const values=clip.tracks.find(t=>t.name===track).createInterpolant().evaluate((f-1)/30);
    return new Quaternion().fromArray(values).normalize();
  }
  const wrist=sample(play,live).multiply(sample(play,clipFrame).invert()).multiply(sample(reaction,clipFrame));
  assert(wrist.angleTo(model.scene.getObjectByName('右手首').quaternion.clone().normalize())<0.001,'Wrist lost the play phase');
}
for(const destination of ['seated-idle','typing']){
  go(destination);
  const arms=['左手首','右手首','左ひじ','右ひじ'].map(name=>model.scene.getObjectByName(name));
  const position=new Vector3();
  const depths=()=>arms.map(bone=>bone.getWorldPosition(position).z);
  const samples=[depths()];
  const length=meta.clips[player.state().action].frames;
  for(let f=1;f<length;f++){
    frame(1);
    samples.push(depths());
  }
  for(const [i,bone] of arms.entries()){
    const from=samples[0][i],to=samples.at(-1)[i];
    // Allow a little movement from the live loop on entry and exit.
    assert(samples.every(row=>row[i]>=Math.min(from,to)-.02 && row[i]<=Math.max(from,to)+.02),
      bone.name+' overshot its resting position during '+destination);
  }
  until(destination);
}
schedule('chin-rest/typing',2);
assert.equal(player.trigger('fall-asleep/sleep-breathing'),false);
assert.equal(player.state().scheduled.edge,'chin-rest/typing');
frame(448);assert.equal(player.state().action,'chin-rest');until('typing');
for(const [loop,edges] of Object.entries(ends)){
  assert.deepEqual(actionRoutes[loop].map(edge=>edge.id),edges);
  const from=loop==='phone-reading'?'typing':'seated-idle';
  const entry={'handheld-play':'handheld-pickup','sleep-breathing':'fall-asleep','phone-reading':'phone-pickup'}[loop];
  for(const [i,id] of edges.entries()){
    const current=player.state().action;
    if(current!==from){
      go(current==='phone-reading'?'phone-putdown/'+from:from);
      until(from);
    }
    go(entry+'/'+loop);assert.equal(player.trigger('typing'),false);
    if(entry==='fall-asleep'){frame(meta.clips[entry].frames-16);checkSleepJunction(24);}
    until(loop);
    const period=meta.clips[loop].period;
    frame(period*2+91.25+i*173);
    assert.equal(player.state().action,loop);
    assert.equal(player.trigger('chin-rest/typing'),false);
    schedule(id,4);player.cancel();assert.equal(player.state().scheduled,null);
    const before=bubbles;
    if(i===0){
      // Request a random exit, then replace it with another random request.
      schedule(edges[1],2);schedule(id,1);
      const {scheduled,frame:phase}=player.state();
      const wait=(scheduled.frame-phase+period)%period;
      frame(wait-.125);assert.equal(player.state().action,loop);
      frame(.125);assert(Math.abs(player.state().lastExit.frame-scheduled.frame)<1e-6);
    }else go(id);
    const event=player.state().lastExit;
    assert.equal(event.edge,id);
    if(id.includes('-message')){
      assert.equal(bubbles,before+1);
      frame(reactionDelay-.25);assert.equal(player.state().action,loop);
      frame(.25);assert.equal(player.state().action,id.split('/')[0]);
      assert(Math.abs((event.responseFrame-event.frame+period)%period-reactionDelay)<1e-6);
      if(loop==='handheld-play'){
        frame(20);checkPlayingGrip(event.responseFrame,21);
        frame(18);checkPlayingGrip(event.responseFrame,39);
      }
      if(loop==='sleep-breathing'){
        const tip=model.scene.getObjectByName('右马尾_·_连续截面_37');
        const relative=()=>head.worldToLocal(tip.getWorldPosition(new Vector3()));
        let last=relative();
        for(let i=0;i<15;i++){
          frame(1);
          const now=relative();
          assert(now.distanceTo(last)<.006,'Old hair pose appeared under the message wake');
          last=now;
        }
      }
      if(id.endsWith('/phone-reading')){
        const key=loop==='handheld-play'?'handheld-to-phone':'wake-to-phone';
        const entry=meta.phone.entry[loop==='handheld-play'?'handheld':'sleep'];
        if(loop==='handheld-play'){
          frame(224-player.state().frame);
          assert.equal(player.state().action,'handheld-message');
          assert.equal(entry.offsetFramesFromReaction,224);
        }
        frame(1+entry.offsetFramesFromReaction-player.state().frame);
        assert.equal(player.state().action,key);
        assert.equal(player.state().frame,entry.pickupLocalStart);
        const count=cameras.length;
        const reachStart=head.getWorldPosition(new Vector3());
        while(player.state().action===key){
          assert(caps.every(node=>node.morphTargetInfluences.every(v=>v<.01)),'Key pressed during direct reach');
          if(key==='handheld-to-phone'){
            const f=player.state().frame;
            if(f===entry.pickupLocalStart+15)assert(reachStart.distanceTo(head.getWorldPosition(new Vector3()))>.003,
              'Head held still for half a second during the reach');
          }
          frame(1);
        }
        assert.deepEqual(cameras.slice(count),['phone']);
        assert.equal(player.state().action,'phone-reading');
      }
    }
    if(id.startsWith('wake-up/')){
      checkSleepJunction(12);
      frame(301-player.state().frame);
      assert.equal(player.state().action,'seated-idle');
      assert.equal(player.state().frame,391);
    }
    until(id.split('/')[1]);
  }
}
until('seated-idle');
go('idle-message/phone-reading');
frame(reactionDelay-.25);
assert.equal(player.state().action,'seated-idle');
frame(.25);
assert.equal(player.state().action,'idle-to-phone');
const beforePush=cameras.length;
frame(meta.clips['idle-to-phone'].readingFrame-1);
assert.equal(player.state().action,'phone-reading');
assert.deepEqual(cameras.slice(beforePush),['phone']);
until('phone-reading');
go('phone-putdown/seated-idle');
assert.equal(player.state().action,'phone-putdown-idle');
assert.equal(cameras.at(-1),'main');
const idleHandoff=meta.phone.sequence.putdownToIdle;
frame(idleHandoff.whenSourceLocalFrame-1);
assert.equal(player.state().action,idleHandoff.to);
assert.equal(player.state().frame,idleHandoff.targetLocalFrame,'Action and phone table specify different handoff phases');
frame(meta.clips['phone-putdown-idle'].frames-idleHandoff.whenSourceLocalFrame);
assert.equal(player.state().action,'seated-idle');
assert.equal(player.state().frame,1);
until('seated-idle');
frame((181-player.state().frame+900)%900);
go('typing');
let lastHead=head.getWorldPosition(new Vector3());
for(let i=0;i<15;i++){
  frame(1);
  const now=head.getWorldPosition(new Vector3());
  assert(now.distanceTo(lastHead)<.009,'Torso snapped when leaving the extreme of the idle sway');
  lastHead=now;
}
until('typing');
go('seated-idle');until('seated-idle');
go('fall-asleep/sleep-breathing');until('sleep-breathing');
frame((676-player.state().frame+1200)%1200);
const tail=model.scene.getObjectByName('右马尾_·_连续截面_37');
const relativeTip=()=>head.worldToLocal(tail.getWorldPosition(new Vector3()));
const restingTip=relativeTip();
go('wake-up/seated-idle');
frame(15);
assert(relativeTip().distanceTo(restingTip)<.035,'Waking pulled the ponytail back to a fixed sleep phase');
until('seated-idle');
go('idle-message/typing');
frame(reactionDelay+52);
const beforeKeys=head.getWorldPosition(new Vector3());
const landing=wristPositions();
frame(1);
assert(head.getWorldPosition(new Vector3()).distanceTo(beforeKeys)<.001,'Idle offset leaked into the typing pose');
assert(wristPositions().every((p,i)=>p.distanceTo(landing[i])<.002),'Wrists jumped at the end of the reach');
until('typing');
for(const [gesture,release,beat] of [['headphone-listen',184,4],['chin-rest',166,4],['recline-and-yawn',382,1]]){
  go(gesture+'/typing');
  frame(release-1);
  assert.equal(player.state().action,'typing');
  const target=1+(beat-1-15+meta.clips.typing.period)%meta.clips.typing.period;
  assert.equal(player.state().frame,target);
  frame(7.5);
  const name='左马尾_·_连续截面_37';
  const positionAt=(key,f)=>{
    const track=model.animations.find(clip=>clip.name===key).tracks.find(t=>t.name===name+'.position');
    return new Vector3().fromArray(track.createInterpolant().evaluate((f-1)/30));
  };
  const expected=positionAt(gesture,release+7.5).lerp(positionAt('typing',target+7.5),.5);
  assert(model.scene.getObjectByName(name).position.distanceTo(expected)<.0001,'Ponytail missed the exit blend on '+gesture);
  frame(7.5);assert.equal(player.state().frame,beat);until('typing');
}
const headX=()=>head.getWorldPosition(new Vector3()).x;
for(const [id,phase] of [['chin-rest/typing',380],['idle-message/typing',225],['idle-message/phone-reading',225]]){
  const message=id.startsWith('idle-message');
  if(message){go('seated-idle');until('seated-idle');}
  const state=player.state();
  frame((phase-(message?0:1)-state.frame+state.period)%state.period);
  if(message){go(id);frame(reactionDelay-1);}
  const before=headX();
  frame(1);
  const at=headX();
  const startHands=message?wristPositions():null;
  if(!message)go(id);
  frame(2);
  assert(Math.abs((headX()-at)/2-(at-before))<.0002,'Lost the live sway on '+id);
  if(message){
    frame(4);
    assert(wristPositions().every((p,i)=>Math.abs(p.x-startHands[i].x)<.005),'Wrists slid sideways on '+id);
  }
  until(id.split('/')[1]);
}
go('phone-putdown/seated-idle');until('seated-idle');
go('fall-asleep/sleep-breathing');until('sleep-breathing');
const chest=model.scene.getObjectByName('上半身2');
const sleepAt=f=>frame((f-player.state().frame+1200)%1200);
sleepAt(718);
const breathingHeight=chest.getWorldPosition(new Vector3()).y;
sleepAt(700-reactionDelay);go('sleep-message/typing');frame(reactionDelay+18);
assert(Math.abs(chest.getWorldPosition(new Vector3()).y-breathingHeight)<.0005,'Waking reset the ongoing breath');
// Replay the same contact at several *reaction* phases, including a fractional
// phase across the loop boundary. The click comes earlier by the bubble delay.
until('typing');
for (const phase of [45, 225, 675, 900.5]) {
  for (const destination of ['typing', 'phone-reading']) {
    go(player.state().action==='phone-reading'?'phone-putdown/seated-idle':'seated-idle');
    until('seated-idle');
    const state=player.state();
    frame((phase-reactionDelay-state.frame+state.period)%state.period);
    go('idle-message/'+destination);
    frame(reactionDelay);
    assert(Math.abs(player.state().lastExit.responseFrame-phase)<1e-6,'Reaction phase drifted');
    const hands=wristPositions();
    frame(6);
    for (const [i, hand] of wristPositions().entries()) {
      assert(Math.abs(hand.x-hands[i].x)<.005,
        'Idle entry wrist slid sideways: '+destination+' / reaction frame '+phase+' / '+wrists[i].name);
    }
    until(destination);
  }
}
console.log('Verified loop exits, reaction timing, grip, authored handoffs, thumb mask and both idle-message destinations at four reaction phases.');
// The putdown hair keeps its authored clock when it becomes the outgoing clip.
player.toggleReply();
frame(22);
go('phone-putdown/typing');
const phoneBridge=meta.phone.sequence.putdownToKeyboardBridge;
const tips=['左马尾_·_连续截面_37','右马尾_·_连续截面_37'].map(name=>model.scene.getObjectByName(name));
const [playFrame,hairFrame]=phoneBridge.sourceAccessoryTimeKeys.findLast(([f])=>f<phoneBridge.whenSourceLocalFrame);
frame(playFrame-1);
const putdown=model.animations.find(clip=>clip.name==='phone-putdown');
for(const tip of tips){
  const track=putdown.tracks.find(t=>t.name===tip.name+'.quaternion');
  const pose=new Quaternion().fromArray(track.createInterpolant().evaluate((hairFrame-1)/30)).normalize();
  assert(tip.quaternion.clone().normalize().angleTo(pose)<1e-5,'Wrong putdown hair frame for '+tip.name);
}
frame(phoneBridge.whenSourceLocalFrame-playFrame-.001);
const beforeBridge=tips.map(tip=>tip.getWorldPosition(new Vector3()));
frame(.001);
assert.equal(player.state().action,phoneBridge.to);
const tipTravel=tips.map((tip,i)=>1000*tip.getWorldPosition(new Vector3()).distanceTo(beforeBridge[i]));
assert(tipTravel.every(mm=>mm<0.05),'Ponytail jumped at the phone-to-keyboard handoff (mm): '+tipTravel.join(' / '));
console.log('Ponytail displacement across the last 0.001 frame of the phone handoff (world mm, left/right):',
  tipTravel.map(mm=>mm.toFixed(4)).join(' / '));
