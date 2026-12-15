import * as T from 'three';

function sleeveGuides(joint, side, prefix) {
  const elbow=joint(side+'ひじ'), roll=joint(side+'手捩'), wrist=joint(side+'手首R');
  const elbowRest=elbow.quaternion.clone(), rollInverse=roll.quaternion.clone().invert();
  const wristRest=wrist.quaternion.clone();
  const names=['Bend1','Bend2','Bend3','Roll0','Roll1','Roll2','Roll3','Cuff'];
  const guides=names.map(name=>({bone:joint(prefix+name), saved:new T.Quaternion()}));
  const local=new T.Quaternion(), twist=new T.Quaternion(), swing=new T.Quaternion();
  const spin=new T.Quaternion(), part=new T.Quaternion();
  function sample() {
    for (const {bone,saved} of guides) saved.copy(bone.quaternion);
    local.copy(elbowRest).invert().multiply(elbow.quaternion).normalize();
    twist.set(0,local.y,0,local.w).normalize();
    spin.copy(twist).multiply(roll.quaternion).multiply(rollInverse).normalize();
    swing.copy(local).multiply(twist.invert());
    for (let index=1;index<=3;index++) {
      part.identity().slerp(swing,index/4);
      guides[index-1].bone.quaternion.copy(elbowRest).multiply(part);
    }
    for (let index=0;index<4;index++) {
      part.identity().slerp(spin,index/4);
      guides[index+3].bone.quaternion.copy(elbowRest).multiply(swing).multiply(part);
    }
    guides[7].bone.quaternion.copy(wristRest).slerp(wrist.quaternion,.5);
  }
  function restore() {
    for (const {bone,saved} of guides) bone.quaternion.copy(saved);
  }
  return {sample,restore};
}

// Blender supplies local rotation, translation and facial offsets at 30 fps.
// Restore before the next mixer sample: Three skips writing unchanged tracks.
export function touchLayer(model, clips) {
  const faces = new Set();
  let keys;
  model.scene.traverse(o => {
    if (o.morphTargetDictionary?.['まばたき'] === undefined) return;
    keys = o.morphTargetDictionary;
    faces.add(o.morphTargetInfluences);
  });
  const morphs = [...faces].map(values => ({values, base:values.slice()}));
  function joint(name) {
    const bone = model.scene.getObjectByName(T.PropertyBinding.sanitizeNodeName(name));
    if (!bone) throw Error('触碰动作缺少骨骼 ' + name);
    return bone;
  }
  const clipsByLoop = new Map();
  const sleeves=[sleeveGuides(joint,'左','SleeveL'),sleeveGuides(joint,'右','SleeveR')];
  for (const [loop, clip] of Object.entries(clips)) {
    const joints = Object.entries(clip.rotations).map(([name, rows]) => {
      const bone = joint(name);
      const rest = clip.reference?.[name];
      return {bone, rows, base:new T.Quaternion(), rest:rest && new T.Quaternion().fromArray(rest)};
    });
    const offsets = Object.entries(clip.positions).map(([name, rows]) =>
      ({bone:joint(name), rows, base:new T.Vector3()}));
    const shapes = Object.entries(clip.shapes).map(([name, values]) => {
      if (keys?.[name] === undefined) throw Error('触碰动作缺少表情 ' + name);
      return {name, index:keys[name], values};
    });
    const grips = (clip.release ? ['右'] : ['左','右']).map(side => {
      const arm = model.scene.getObjectByName(side+'腕'), hand = model.scene.getObjectByName(side+'手首R');
      return {arm, hand, local:new T.Vector3(), point:new T.Vector3(), rotation:new T.Quaternion()};
    });
    clipsByLoop.set(loop, {joints, offsets, shapes, grips, release:clip.release, end:clip.frames - 1});
  }
  const offset = new T.Vector3(), next = new T.Vector3();
  const wrist = new T.Vector3(), delta = new T.Quaternion(), to = new T.Quaternion(), unit = new T.Quaternion();
  const eyes = ['まばたき','まば左','ウィンク','ウィンク2','じと目','見開き'].map(name => keys?.[name]);
  let current, applied, at = 0, fadeStart, fadeFrames, strength;
  function restore() {
    if (!applied) return;
    for (const sleeve of sleeves) sleeve.restore();
    for (const {arm,local} of applied.grips) arm.position.copy(local);
    for (const {bone,base} of applied.joints) bone.quaternion.copy(base);
    for (const {bone,base} of applied.offsets) bone.position.copy(base);
    for (const {values,base} of morphs) for (let i=0;i<base.length;i++) values[i]=base[i];
    applied = null;
  }
  function sample() {
    if (!current) return;
    const t = Math.floor(at), f = at - t;
    const weight = strength * (1 - T.MathUtils.smoothstep(at - fadeStart, 0, fadeFrames));
    // A small clavicle shrug sampled over another point in the breathing cycle
    // otherwise shifts the keys or phone. Pin the skinned wrist, not the IK target.
    for (const {arm,hand,local,point,rotation} of current.grips) {
      local.copy(arm.position);
      hand.getWorldPosition(point);
      hand.getWorldQuaternion(rotation);
    }
    let offGrip = 0;
    if (current.release) {
      const [a,b,c,d] = current.release;
      offGrip = weight * T.MathUtils.smoothstep(at+1,a,b)*(1-T.MathUtils.smoothstep(at+1,c,d));
    }
    for (const {bone,rows,base,rest} of current.joints) {
      base.copy(bone.quaternion);
      if (rest) bone.quaternion.slerp(rest, offGrip);
      delta.fromArray(rows[t]).slerp(to.fromArray(rows[t+1]), f);
      bone.quaternion.multiply(delta.slerp(unit, 1-weight)).normalize();
    }
    for (const {bone,rows,base} of current.offsets) {
      base.copy(bone.position);
      bone.position.addScaledVector(offset.fromArray(rows[t]).lerp(next.fromArray(rows[t+1]), f), weight);
    }
    for (const {arm,hand,point,rotation} of current.grips) {
      hand.getWorldPosition(wrist);
      arm.position.add(arm.parent.worldToLocal(point).sub(arm.parent.worldToLocal(wrist)));
      hand.quaternion.copy(hand.parent.getWorldQuaternion(delta).invert()).multiply(rotation).normalize();
    }
    for (const sleeve of sleeves) sleeve.sample();
    for (const {values,base} of morphs) {
      for (let i=0;i<values.length;i++) base[i]=values[i];
      for (const shape of current.shapes) {
        const {index,values:curve,name} = shape;
        let v = T.MathUtils.lerp(curve[t], curve[t+1], f)*weight;
        if (name==='はぅ') for (const eye of eyes) values[eye] *= 1-v;
        if (name==='まば左') v *= 1-values[keys['まばたき']];
        values[index] += (1-values[index])*v;
      }
    }
    applied = current;
  }
  return {
    restore, sample,
    get active() { return !!current; },
    play(loop, amount=1) {
      if (current || !clipsByLoop.has(loop)) return false;
      current = clipsByLoop.get(loop);
      at = 0; fadeStart = Infinity; strength = amount;
      // The waving hand travels roughly 30 cm back to the grip. Give it
      // more time than a blink, without holding up the incoming action.
      fadeFrames = current.release ? 11 : 5;
      return true;
    },
    fade() { if (current && fadeStart===Infinity) fadeStart = at; },
    advance(frames) {
      if (!current) return;
      at += frames;
      if (at >= Math.min(current.end, fadeStart+fadeFrames) - 1e-7) current = null;
    },
  };
}
