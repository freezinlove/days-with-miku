import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {sceneAssets} from './scene-assets.mjs';
import {mock} from 'node:test';
import {AnimationMixer, BoxGeometry, Mesh, Object3D, Quaternion, Vector3} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {cameraPlayer, pose, trimRoute} from '../scene/camera.js';
import {actionRoutes, performancePlayer} from '../scene/performance.js';
import {createCrtBody} from '../scene/crt-body.js';
import {touchLayer} from '../scene/touch.js';
import {lightingAt} from '../scene/stage.js';
import {Director} from '../web/director/director.js';

assert.deepEqual([0,5,6,15,16,18,19,23].map(lightingAt),
  ['night-cel','night-cel','daylight','daylight','dusk','dusk','night-cel','night-cel']);
const root=new URL('../',import.meta.url);
const json=async path=>JSON.parse(await readFile(new URL(path,root),'utf8'));
const release=await json('scene-assets.lock.json');
await sceneAssets();
const path='scene-assets/'+release.bundle+'/';
const meta=await json(path+'performance.json');
// A fast tap can fit between two render frames. A drag out must not bounce.
{
  const room=new Object3D(), shell=new Mesh(new BoxGeometry()), glass=new Mesh(), light={value:0};
  room.add(shell,glass);
  const body=createCrtBody(room,[shell],glass,light);
  body.set(true); body.tick(.12);
  assert.equal(light.value,1);
  body.set(true,true); body.set(false,false,true);
  body.tick(.06);
  assert.equal(shell.parent,glass.parent);
  assert.equal(shell.parent.scale.x,.985);
  assert.equal(body.targets[0].scale.x,1);
  body.tick(.10); assert.equal(shell.parent.scale.x,1.006);
  body.tick(.10); assert.equal(shell.parent.scale.x,1);
  body.set(true,true); body.tick(.06); body.set(false); body.tick(.10);
  assert(shell.parent.scale.x<1);
  body.tick(.1); assert.equal(shell.parent.scale.x,1);
  assert.equal(light.value,0);
}
// A panel may interrupt both a phone close-up and its return, without visiting main.
{
  const camera=new Object3D(), light={value:0};
  const phone=trimRoute(meta.cameras['phone-camera-in']).poses;
  pose(phone,1,camera);
  const cam=cameraPlayer(camera,meta.cameras,light);
  cam.set('phone');cam.update(12);
  for(const [shot,frames] of [['portrait',6],['main',3],['portrait',30],['phone',24],['portrait',24],['main',30]]) {
    const before=camera.position.clone(), rotation=camera.quaternion.clone();
    cam.set(shot);cam.update(0);
    assert.ok(camera.position.distanceTo(before)<1e-6 && camera.quaternion.angleTo(rotation)<.001);
    cam.update(frames);
    assert.equal(cam.state().arrived,frames>=24);
    if(shot==='phone') assert.ok(camera.position.distanceTo(new Vector3(...phone.at(-1)))<1e-6);
  }
  assert.ok(camera.position.distanceTo(new Vector3(...phone[0]))<1e-6);
  for (const source of ['main','phone']) {
    cam.set(source); cam.update(90);
    const start=camera.position.clone();
    cam.set('portrait');
    let elapsed=0, peak=0;
    const points=[];
    while (!cam.state().arrived && elapsed<36) {
      const before=camera.quaternion.clone();
      cam.update(.5); elapsed+=.5;
      peak=Math.max(peak,before.angleTo(camera.quaternion)*60*180/Math.PI);
      points.push(camera.position.clone());
    }
    const axis=camera.position.clone().sub(start).normalize();
    const bow=Math.max(...points.map(p=>p.sub(start).cross(axis).length()));
    assert.ok(bow>.02 && peak<85,source+' to portrait should arc without a whip pan');
    assert.ok(source==='main' ? elapsed>=26 && elapsed<=31 : elapsed>=20 && elapsed<=24);
    cam.set(source); cam.update(9);
    const before=camera.position.clone();
    cam.update(.5);
    const at=camera.position.clone(), incoming=at.clone().sub(before);
    cam.set('portrait'); cam.update(.05);
    assert.ok(camera.position.clone().sub(at).dot(incoming)>0,'a reversal starts with the incoming velocity');
    cam.update(35);
  }
}
async function glb(name){
  const bytes=await readFile(new URL(path+name+'.glb',root));
  return new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'');
}
const model=await glb('performer');
const touches=await json(path+'touches.json');
assert.deepEqual(Object.keys(touches).sort(),['handheld-play','phone-reading','seated-idle','typing']);
{
  const layer=touchLayer(model,touches), mixer=new AnimationMixer(model.scene);
  const sleeve=[...model.parser.associations].find(([object,ref])=>object.isSkinnedMesh && ref?.primitives===36)[0];
  const vertices=Array.from({length:sleeve.geometry.attributes.position.count},()=>new Vector3());
  const indices=sleeve.geometry.index.array;
  function measureSleeve(lengths) {
    model.scene.updateMatrixWorld(true);
    vertices.forEach((vertex,index)=>sleeve.getVertexPosition(index,vertex).applyMatrix4(sleeve.matrixWorld));
    for (let index=0;index<indices.length;index++) {
      const next=index%3===2?index-2:index+1;
      lengths[index]=vertices[indices[index]].distanceTo(vertices[indices[next]]);
    }
  }
  const reference=new Float32Array(indices.length), deformed=new Float32Array(indices.length);
  const roll=model.scene.getObjectByName('SleeveLRoll0');
  const head=model.scene.getObjectByName('頭');
  const tips=['左','右'].map(side=>model.scene.getObjectByName(side+'马尾_·_连续截面_37'));
  const bang=model.scene.getObjectByName('刘海_·_弯曲_04');
  assert(!layer.play('sleep-breathing'));
  for(const [loop,clip] of Object.entries(touches)){
    const base=mixer.clipAction(model.animations.find(a=>a.name===loop)).play();
    for(const phase of [1, 414, 710]){
      mixer.setTime(phase/30);
      const q=head.quaternion.clone();
      const guide=roll.quaternion.clone();
      measureSleeve(reference);
      const hands=(clip.release ? ['右'] : ['左','右']).map(s=>model.scene.getObjectByName(s+'手首2'));
      const saved=hands.map(h=>h.getWorldPosition(new Vector3()));
      assert(layer.play(loop));
      assert(!layer.play(loop));
      const tails=tips.map(tip=>{
        const world=tip.getWorldPosition(new Vector3());
        return {tip,world,local:head.worldToLocal(world.clone()),rigid:0,actual:0,settle:0};
      });
      const fringe=bang.quaternion.clone();
      assert.equal(clip.frames-clip.bodyFrames,15);
      let peak=0, sweep=0, guideSwing=0;
      for(let i=0;i<clip.frames;i++){
        layer.sample();
        guideSwing=Math.max(guideSwing,roll.quaternion.angleTo(guide));
        if(i<clip.bodyFrames) {
          measureSleeve(deformed);
          assert(!deformed.some((length,edge)=>length>2*reference[edge] && length-reference[edge]>.010),
            loop+' stretched sleeve at phase '+phase+' touch frame '+(i+1));
        }
        const angle=head.quaternion.angleTo(q);
        peak=Math.max(peak,angle);
        if(i===0 || i>=clip.bodyFrames-1) assert(angle<.001,loop+' did not return to neutral');
        sweep=Math.max(sweep,bang.quaternion.angleTo(fringe));
        for(const tail of tails){
          const rigid=head.localToWorld(tail.local.clone()).distanceTo(tail.world);
          const actual=tail.tip.getWorldPosition(new Vector3()).distanceTo(tail.world);
          tail.rigid=Math.max(tail.rigid,rigid);
          tail.actual=Math.max(tail.actual,actual);
          if(i>=clip.bodyFrames) tail.settle=Math.max(tail.settle,actual);
          if(i===0 || i===clip.frames-1) assert(actual<.00001,loop+' hair endpoint drift');
        }
        hands.forEach((h,j)=>assert(h.getWorldPosition(new Vector3()).distanceTo(saved[j])<.0001,loop+' wrist slid'));
        layer.restore();
        assert(roll.quaternion.equals(guide),'touch did not restore the baked sleeve');
        assert(head.quaternion.equals(q),'base accumulated a touch');
        layer.advance(1);
      }
      if(clip.release) assert(guideSwing>.2,'handheld wave must carry the sleeve');
      assert(sweep>.02 && fringe.equals(bang.quaternion),loop+' fringe response');
      for(const tail of tails){
        assert(tail.actual<tail.rigid && tail.settle>.001,loop+' tail too rigid or lost its follow-through');
        assert(tail.tip.getWorldPosition(new Vector3()).distanceTo(tail.world)<1e-6,loop+' hair accumulated an offset');
      }
      assert(!layer.active && peak>.03 && peak<.4,loop+' head rotation '+peak);
    }
    base.stop();
  }
  mixer.stopAllAction();
  console.log('Verified four touch layers at three phases, hair lag and settling, supporting wrists, return to neutral and repeat suppression.');
}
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
for (const period of ['daylight','dusk','night-cel']) {
  const room=await glb('lighting/'+period+'/desk-surfaces');
  const shell=room.scene.children.filter(mesh=>mesh.userData.part==='crt');
  assert(shell.length>0,period+' needs a separate CRT shell');
  const body=createCrtBody(room.scene,shell,new Mesh(new BoxGeometry()),{value:0});
  assert(!body.bounds.isEmpty());
}
for (const clip of model.animations) {
  const guides=clip.tracks.filter(track=>/^Sleeve[LR]/.test(track.name));
  assert.equal(guides.length,clip.name==='phone-reply'?0:16,clip.name);
}
for (const joint of ['左手捩','左手首R']) {
  const rotation=(clip,frame)=>{
    const track=model.animations.find(item=>item.name===clip).tracks.find(item=>item.name===joint+'.quaternion');
    return new Quaternion().fromArray(track.createInterpolant().evaluate(frame/30)).normalize();
  };
  for (const [clip,start,phase,count] of [['startup-greeting',332,226,7],['seated-greeting',139,226,16],['idle-message',1,45,1]]) {
    for (let offset=0;offset<count;offset++) {
      const angle=rotation(clip,start+offset).angleTo(rotation('seated-idle',phase+offset));
      assert(angle<.001,clip+' handoff: '+joint+' at '+(start+offset));
    }
  }
}
let faceShadowFade, clothFrame;
props.greeting=(frame,weight)=>{faceShadowFade=weight;clothFrame=frame;};
const standingModel=await glb('performer');
const stand=performancePlayer(standingModel,meta,preset,props,()=>{},messages,()=>{},()=>{},{start:'startup-greeting'});
stand.tick(261/30);
assert.equal(stand.state().action,'startup-greeting');
assert.equal(clothFrame,262);
stand.tick(70/30);
assert.equal(stand.state().action,'seated-idle');
assert.equal(stand.state().frame,226);
stand.tick(16/30);
assert.equal(clothFrame,0);
const returningHand=standingModel.scene.getObjectByName('右手首');
const startHeight=returningHand.getWorldPosition(new Vector3()).y;
assert(stand.greet());
assert(!stand.greet());
stand.tick(72/30);
assert.equal(stand.state().action,'seated-greeting');
assert(returningHand.getWorldPosition(new Vector3()).y-startHeight>.20,'Return wave lifts the right hand');
stand.skipGreeting();
assert.equal(stand.state().action,'seated-idle');
const seatedModel=await glb('performer');
const opening=performancePlayer(seatedModel,meta,preset,props,()=>{},messages,()=>{},()=>{},
  {start:'seated-greeting'});
assert.equal(opening.state().action,'seated-greeting');
assert.equal(clothFrame,0);
assert.equal(faceShadowFade,1,'The face mask is fully on at the start of the greeting');
const greeting=meta.clips['seated-greeting'];
const handoff=greeting.frames-Math.round(preset.bodyAndAccessories.accessories.durationSeconds*30);
assert.equal(greeting.frames,154);
assert.equal(handoff,139);
assert.equal(greeting.targetPhase,226);
const seatBones=['下半身','左足首','右足首'].map(name=>seatedModel.scene.getObjectByName(name));
const waveHand=seatedModel.scene.getObjectByName('右手首');
const supportHand=seatedModel.scene.getObjectByName('左手首');
const world=bone=>bone.getWorldPosition(new Vector3());
opening.tick(0);
const seated=seatBones.map(world), lap=world(waveHand), support=world(supportHand);
let waveHeight=0;
for(let f=1;f<handoff;f++){
  opening.tick(1/30);
  for(const [i,bone] of seatBones.entries())
    assert(world(bone).distanceTo(seated[i])<.004,'The seated greeting must remain seated with planted feet');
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
  messages,()=>bubbles++,()=>{},{touches});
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
const pickup=meta.clips['idle-to-phone'];
frame(pickup.cameraFrame-2);
assert.ok(player.state().phonePushInMs>0 && cameras.length===beforePush);
frame(2);
assert.ok(player.state().phonePushInMs<0);
frame(pickup.readingFrame-pickup.cameraFrame-1);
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
assert(player.touch());
const phoneAt=player.state().frame;
frame(8);
assert(player.state().touching && player.state().frame!==phoneAt && !player.touch());
player.fadeTouch();
frame(5);
assert(!player.state().touching);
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

// Exercise the same clocks as the minimized desktop with the shipped rig.
{
  const live=await glb('performer'), camera=new Object3D();
  const cam=cameraPlayer(camera,meta.cameras,{value:0});
  const actor=performancePlayer(live,meta,preset,props,cam.set,messages,()=>{},()=>{},{start:'startup-greeting'});
  actor.skipGreeting();
  const stage={
    state:()=>({...actor.state(),camera:cam.state()}), perform:actor.trigger,
    reply:actor.setReply,followPhone:actor.setFollow,shot:cam.set,
    elapse:ms=>actor.tick(ms/1000,cam.elapse),
  };
  const d=new Director({random:()=>.5});
  const start=new Date(2026,11,14,12).getTime();
  const facts={hour:12,workers:0,userSendAt:start,chatOpen:true,companionRunning:true};
  d.direct(stage,{...facts,now:start});
  d.elapse(stage,start+3500);
  assert.equal(actor.state().action,'idle-to-phone');
  assert.equal(cam.state().target,'phone');
  assert.equal(cam.state().frame,Math.round(1+actor.state().frame-meta.clips['idle-to-phone'].cameraFrame),
    'the push only advances after its cue');
  d.direct(stage,{...facts,now:start+3500,companionRunning:false,workers:1});
  d.elapse(stage,start+63500);
  actor.sample();
  assert.equal(actor.state().action,'typing');
  assert.equal(cam.state().target,'main');
  assert.ok(cam.state().arrived);
  d.direct(stage,{...facts,now:start+63500,companionRunning:false});
  d.elapse(stage,start+120000);
  assert.equal(actor.state().action,'seated-idle');
  const prior=live.scene.getObjectByName('頭').quaternion.clone();
  d.elapse(stage,start+600000);
  assert.equal(actor.state().action,'handheld-play');
  assert.ok(live.scene.getObjectByName('頭').quaternion.equals(prior),'offscreen time must not sample poses');
  actor.sample();
  assert.ok(!live.scene.getObjectByName('頭').quaternion.equals(prior));
  d.elapse(stage,start+1320000);
  assert.equal(actor.state().action,'seated-idle');
  d.elapse(stage,start+1800000);
  assert.equal(actor.state().action,'handheld-play');
  d.direct(stage,{...facts,now:start+1800000,userSendAt:start+1800000});
  d.elapse(stage,start+1801000);
  assert.equal(actor.state().action,'handheld-message','a recent incoming message survives a long absence');
  console.log('Verified offscreen phone cue, delegation, idle life and a new arrival after 30 minutes.');
}
