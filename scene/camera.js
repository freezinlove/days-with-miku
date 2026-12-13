import * as T from 'three';

const routeNames = {phone:'phone-camera-in', crt:'camera-crt', board:'camera-achievements'};
const poseA = new T.Quaternion(), poseB = new T.Quaternion();
export function pose(rows, frame, object) {
  const f = T.MathUtils.clamp(frame-1, 0, rows.length-1);
  const a = rows[Math.floor(f)], b = rows[Math.ceil(f)], w = f%1;
  object.position.set(a[0]+(b[0]-a[0])*w, a[1]+(b[1]-a[1])*w, a[2]+(b[2]-a[2])*w);
  object.quaternion.copy(poseA.fromArray(a,3)).slerp(poseB.fromArray(b,3),w);
}

// Baked routes can open and close on frames where the camera stands still; played as is, a click
// seems to do nothing for a moment. Drop those held frames, keep the eased motion.
const still = (a, b, span) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]) < span * .002 &&
  Math.abs(a[3]*b[3] + a[4]*b[4] + a[5]*b[5] + a[6]*b[6]) > Math.cos(T.MathUtils.degToRad(.02));
export function trimRoute({poses, light, ...rest}) {
  const last = poses.length - 1, span = Math.hypot(...[0, 1, 2].map(i => poses[last][i] - poses[0][i]));
  let from = 0, to = last;
  while (from < last && still(poses[from + 1], poses[0], span)) from++;
  while (to > from && still(poses[to - 1], poses[last], span)) to--;
  return {...rest, poses: poses.slice(from, to + 1), light: light?.length === poses.length ? light.slice(from, to + 1) : light};
}

export function cameraPlayer(camera, baked, light) {
  const routes = Object.fromEntries(Object.entries(baked).map(([name, route]) => [name, trimRoute(route)]));
  let target='main', route=null, frame=1, dest='main';
  let next=null;
  // Portrait can interrupt an authored move. Blend directly from the live pose in both directions.
  const portrait = [0.30,1.13,1.09,...new T.Quaternion().setFromEuler(new T.Euler(-0.065,0.086,0,'YXZ')).toArray()];
  let blend;
  function set(which) {
    next=null;
    if (which===target) return;
    if (which==='portrait' || target==='portrait' || blend) {
      route = which==='main' || which==='portrait' ? null : routeNames[which];
      frame = route ? routes[route].poses.length : 1;
      dest = which;
      const to = route ? routes[route].poses.at(-1) : which==='portrait' ? portrait : routes['phone-camera-in'].poses[0];
      blend = {poses:[[...camera.position.toArray(),...camera.quaternion.toArray()],to],
        start:light.value, end:route ? routes[route].light.at(-1) ?? 0 : 0, t:0};
    }
    target=which;
  }
  function update(frames) {
    if (blend) {
      const t = blend.t = Math.min(1,blend.t + frames/17);
      const w = t*t*(3-2*t);
      pose(blend.poses,1+w,camera);
      camera.updateMatrixWorld();
      light.value=T.MathUtils.lerp(blend.start,blend.end,w);
      if (t===1) blend=null;
      return;
    }
    if (target==='portrait') return;
    if(next && !inTransit()){target=next;next=null;}
    if (!route && target!=='main') {dest=target; route=routeNames[target]; frame=1;}
    if (!route) return;
    const end=routes[route].poses.length;
    let dir=route==='phone-camera-out' ? (target==='phone'?-1:1) : (dest===target?1:-1);
    if (route==='phone-camera-in' && dir<0 && frame>=end) {
      route='phone-camera-out'; frame=1; dest='main'; dir=1;
    }
    const max=routes[route].poses.length;
    frame=T.MathUtils.clamp(frame+dir*frames,1,max);
    pose(routes[route].poses,frame,camera);
    camera.updateMatrixWorld();
    const lum=routes[route].light;
    light.value=lum.length ? T.MathUtils.lerp(lum[Math.floor(frame)-1],lum[Math.ceil(frame)-1],frame%1) : 0;
    if ((dir<0 && frame===1 && route!=='phone-camera-out') || (route==='phone-camera-out' && dir>0 && frame===max)) {
      route=null; dest='main';
    } else if (route==='phone-camera-out' && dir<0 && frame===1) {
      route='phone-camera-in'; frame=routes[route].poses.length; dest='phone';
    }
  }
  const inTransit=()=>!!blend || (route ? dest!==target || frame<routes[route].poses.length : target!=='main' && target!=='portrait');
  function replay(key) {
    if(key==='phone-camera-out'){
      target='phone';next='main';
    }else{
      const close=Object.keys(routeNames).find(id=>routeNames[id]===key);
      if(route===key){target='main';next=close;}
      else{target=close;next=null;}
    }
  }
  return {set, replay,update,moving:()=>!!next||inTransit(),
    state:()=>({target,route,frame:Math.round(frame),arrived:!next&&!inTransit()})};
}

