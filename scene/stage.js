// The live room as a scene engine. Callers send commands; the stage owns Three.js,
// the performer, the camera and the render loop. It knows nothing about chat or tasks.
import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {characterMaterial, edgeMaterial} from './materials.js';
import {nightLighting as night} from './night-lighting.js';
import {createTerminalScreen} from './terminal-screen.js';
import {powershellRecording} from './powershell-recording.js';
import {actionRoutes, performancePlayer} from './performance.js';
import {cameraPlayer} from './camera.js';
import {bindGreetingCloth, group, loadRoom, matchFufuToRoom} from './room.js';

function displayGeometry(surface) {
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(surface.positions, 3));
  geometry.setAttribute('uv', new T.Float32BufferAttribute(surface.uv, 2));
  if (surface.indices) geometry.setIndex(surface.indices);
  return geometry;
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {{assets?:string, fit?:'contain'|'cover', start?:string, maxFps?:number, onCameraCue?:(id:string)=>void}} options
 */
export async function createStage(canvas, {assets='/assets/', fit='contain', start='startup-greeting', maxFps=60, onCameraCue}={}) {
  const renderer = new T.WebGLRenderer({canvas, antialias:true, powerPreference:'high-performance'});
  try {
    return await assembleStage(renderer, canvas, assets, fit, start, maxFps, onCameraCue);
  } catch (error) {
    renderer.dispose(); renderer.forceContextLoss();
    throw error;
  }
}

async function assembleStage(renderer, canvas, assets, fit, start, maxFps, onCameraCue) {
  const json = async file => {
    const response = await fetch(assets + file);
    if (!response.ok) throw new Error(file + ' 载入失败');
    return response.json();
  };
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  const scene = new T.Scene();
  const textures = new T.TextureLoader();
  const gltf = new GLTFLoader();
  const shadowNear = 0.3, shadowFar = 5;
  const [info, specs, preset, fufu, touches, room] = await Promise.all([
    json('room.json'), json('materials.json'), json('transitions.json'), gltf.loadAsync(assets + 'fufu-idle.glb'), json('touches.json'),
    loadRoom(scene, gltf, textures, displayGeometry, renderer.capabilities.getMaxAnisotropy(), shadowFar-shadowNear, assets),
  ]);
  const model = room.model;
  const fileNames = new Set(['shading_hint.png']);
  for (const spec of Object.values(specs)) {
    for (const name of [spec.base,spec.shd,spec.sphere,spec.bias,spec.toon]) if (name) fileNames.add(name);
  }
  const maps = new Map(await Promise.all(Array.from(fileNames, async name => {
    const tex = await textures.loadAsync(assets + 'textures/' + encodeURIComponent(name));
    tex.flipY = false;
    tex.colorSpace = name.endsWith('_sb.png') || name === 'shading_hint.png' ? T.NoColorSpace : T.SRGBColorSpace;
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    return [name, tex];
  })));
  const white = new T.DataTexture(new Uint8Array([255,255,255,255]),1,1);
  white.needsUpdate = true;
  maps.set(null, white);
  const vec = a => new T.Vector3().fromArray(a);
  const color = a => new T.Color().fromArray(a);
  const camera = new T.PerspectiveCamera();
  camera.position.copy(vec(info.camera.pos));
  camera.up.copy(vec(info.camera.up));
  camera.lookAt(camera.position.clone().add(vec(info.camera.forward)));
  camera.updateMatrixWorld();
  const original = new T.Matrix4().set(...info.camera.projection.flat());
  camera.projectionMatrix.copy(original);
  camera.projectionMatrixInverse.copy(original).invert();
  const areas = info.lights.filter(light => light.kind === 'AREA');
  const screen = areas.find(light => light.name.includes('屏幕'));
  const deskLamp = areas.find(light => light.name.includes('台灯'));
  const windowLight = areas.find(light => light.name.includes('窗侧'));
  const face = info.lights.find(light => light.name.includes('面部'));
  const center = new T.Vector3(0, 1, 0);
  const directionTo = (light,point=center) => vec(light.pos).sub(point).normalize();
  const keyDirectionAt = point => directionTo(screen,point).multiplyScalar(night.screenDirection)
    .addScaledVector(directionTo(deskLamp,point), night.deskDirection)
    .addScaledVector(vec(face.toward), night.faceDirection).normalize();
  const keyDirection = keyDirectionAt(center);
  // The desk lamp sets the lit band's warmth; screen spill softens its amber.
  const keyColor = color(deskLamp.color).lerp(color(screen.color), night.screenTint)
    .lerp(color(face.color), night.faceTint).multiplyScalar(night.keyIntensity);
  const key = new T.DirectionalLight(keyColor);
  key.target.position.copy(center);
  // One shadow frustum serves both the chair and the fingers. Sample the
  // authored lamps between these receivers to avoid a grazing desk shadow.
  const {center:[kx,ky],surfaceHeight} = room.meta.keyboard;
  key.position.copy(center).addScaledVector(keyDirectionAt(center.clone().lerp(new T.Vector3(kx,surfaceHeight,-ky),.55)),3);
  key.castShadow = true;
  key.shadow.mapSize.set(1024,1024);
  Object.assign(key.shadow.camera, {left:-0.9,right:0.9,top:0.9,bottom:-0.9,near:shadowNear,far:shadowFar});
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.bias = -0.0003;
  key.shadow.normalBias = 0.0008;
  scene.add(key, key.target);

  const rig = fufu.scene.getObjectByName('Fufu_Idle');
  const surface = fufu.scene.getObjectByName('Fufu_Surface');
  const fufuClip = T.AnimationClip.findByName(fufu.animations, 'Fufu · 待机');
  if (!surface?.isSkinnedMesh || !fufuClip || !(rig?.userData.sourceUnitMeters > 0)) {
    throw new Error('Fufu 的绑定、制作比例或待机动作缺失');
  }
  matchFufuToRoom(surface);
  // The action mesh already includes the author's bind-time scale in meters.
  const placement = new T.Matrix4().set(...info.fufuMatrix.flat());
  placement.scale(new T.Vector3().setScalar(1 / rig.userData.sourceUnitMeters));
  fufu.scene.applyMatrix4(placement);
  scene.add(fufu.scene);
  const fufuMixer = new T.AnimationMixer(fufu.scene);
  fufuMixer.clipAction(fufuClip).play();
  const terminal = info.terminalScreen && createTerminalScreen(displayGeometry(info.terminalScreen), powershellRecording, renderer.capabilities);
  if (terminal) scene.add(terminal.mesh);

  const deskAxis = vec(deskLamp.toward);
  const bouncePos = vec(deskLamp.pos);
  bouncePos.addScaledVector(deskAxis, (0.74 - bouncePos.y) / deskAxis.y);
  const lighting = {
    keyDirection:{value:keyDirection}, keyColor:{value:keyColor}, bouncePos:{value:bouncePos},
    bounceColor:{value:color(deskLamp.color).multiplyScalar(deskLamp.power * night.deskBounce)},
    windowPos:{value:vec(windowLight.pos)}, windowColor:{value:color(windowLight.color)},
    lampPositions:{value:areas.map(light=>vec(light.pos))}, lampAxes:{value:areas.map(light=>vec(light.toward))},
    lampColors:{value:areas.map(light=>color(light.color).multiplyScalar(light.power * night.areaFill))},
  };
  const meshes = [];
  model.scene.traverse(obj => {if (obj.isMesh) meshes.push(obj);});
  const names = Object.keys(specs);
  for (const mesh of meshes) {
    const binding = model.parser.associations.get(mesh);
    const spec = specs[mesh.material.name] || (mesh.isSkinnedMesh && specs[names[binding.primitives]]);
    if (!spec) {
      const letters = mesh.name.includes('移印') || mesh.parent?.name.includes('移印');
      mesh.material = letters ? room.ink : room.caps;
      mesh.receiveShadow = true; continue;
    }
    if (!spec.alpha) {mesh.visible=false; continue;}
    const isFace = ['face','face_z','face_z2','face_z2b'].some(name=>specs[name]===spec);
    const {material, depth} = characterMaterial(spec, maps, lighting, isFace ? room.faceShadowFade : null);
    const hasCloth = mesh.geometry.attributes._greeting?.array.some(v=>v>0);
    if (hasCloth) { bindGreetingCloth(material,room.cloth); bindGreetingCloth(depth,room.cloth); }
    mesh.material = material; mesh.customDepthMaterial = depth;
    mesh.castShadow = spec.cast; mesh.receiveShadow = spec.receive; mesh.frustumCulled=false;
    if (spec.edge && spec.alpha > 0.9) {
      const edge = new T.SkinnedMesh(mesh.geometry, edgeMaterial(spec));
      if (hasCloth) bindGreetingCloth(edge.material,room.cloth);
      edge.bind(mesh.skeleton, mesh.bindMatrix);
      edge.position.copy(mesh.position); edge.quaternion.copy(mesh.quaternion); edge.scale.copy(mesh.scale);
      edge.morphTargetInfluences = mesh.morphTargetInfluences;
      edge.frustumCulled = false; mesh.parent.add(edge);
    }
  }
  scene.add(model.scene);
  if (!model.animations.length) throw new Error('人物包缺少动作');

  // Performer and camera. The shared skeleton travels with the swivel seat.
  const cam = cameraPlayer(camera, room.meta.cameras, room.light);
  const player = performancePlayer(model, room.meta, preset, room.props, onCameraCue ?? cam.set,
    room.messages, room.popBubble, room.tickBubble, {start,touches});
  const headBone = model.scene.getObjectByName('頭'), headTip = model.scene.getObjectByName('頭先');
  const actor = model.scene.getObjectByName('Miku_V4_arm');
  if (!actor) throw Error('缺少人物骨架');
  model.scene.updateMatrixWorld(true);
  const actorMount = group(model.scene); actorMount.attach(actor);
  function mountActor() {
    actorMount.position.copy(room.props.base.position);
    actorMount.quaternion.copy(room.props.seat.quaternion);
  }
  function tick(dt) {
    player.tick(dt); cam.update(dt*30); room.speaker.tick(dt); room.crtBody.tick(dt);
    mountActor();
  }

  let skipped=0;
  function elapse(ms) {
    if(ms<=0)return;
    player.tick(ms/1000,cam.elapse);
    skipped+=ms;
  }

  // Her monitor follows her hands: PowerShell while she types (and in the gestures that return to
  // typing), the screensaver for everything else.
  const atKeyboard = new Set(['typing', 'chin-rest', 'headphone-listen', 'recline-and-yawn']);
  function monitor(ms) {
    if (!terminal) return;
    terminal.show(atKeyboard.has(player.state().action) ? 'replay' : 'saver');
    terminal.advance(ms);
  }

  // The desktop can keep a hidden stage playing until it explicitly parks it.
  let active = true, playing = true, last = 0, dirty = true, runHidden = false;
  const area = canvas.parentElement;
  function resize() {
    const w = area.clientWidth, h = area.clientHeight;
    const width = Math.max(1, fit==='cover' ? Math.max(w, h*16/9) : Math.min(w, h*16/9));
    const height = Math.round(width * 9 / 16);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1920 / width));
    renderer.setSize(width, height);
  }
  // Resizing clears the canvas. Apply it only when the next frame can be drawn.
  let resizePending = false;
  const observer = new ResizeObserver(() => { resizePending = dirty = true; });
  observer.observe(area);
  resize();
  const visibility = () => { dirty=true; };
  document.addEventListener('visibilitychange', visibility);
  const draw = () => {
    if (resizePending) { resize(); resizePending = false; }
    renderer.render(scene, camera);
  };
  let frameBudget = 1000 / maxFps;
  // A minimized native compositor can stop requesting frames even with
  // timer throttling off. Both sources share one clock and one frame budget.
  let backgroundTimer, nextFrame = 0;
  function renderFrame() {
    if (!active || (document.hidden && !runHidden)) return;
    const now=performance.now();
    const moving = !playing && cam.moving();
    if (!playing && !dirty && !moving) {last=0; return;}
    if (last && now + 1 < nextFrame) return;
    // Keep the cadence when the OS rounds a timer up. Never replay a
    // missed frame or take a large step to make up for a stalled window.
    nextFrame = last && now - nextFrame < frameBudget ? nextFrame + frameBudget : now + frameBudget;
    if (last) {
      const dt = Math.min(.15, (now-last)/1000);
      if (playing) { tick(dt); fufuMixer.update(dt); monitor(dt*1000); }
      else if (moving) cam.update(dt*30);
    }
    last = now; draw(); dirty = false;
  }
  renderer.setAnimationLoop(renderFrame);

  function sampleElapsed(){
    player.sample(); mountActor();
    fufuMixer.update(skipped/1000); monitor(skipped);
    skipped=0;
  }

  return {
    dispose() {
      clearInterval(backgroundTimer);
      observer.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      renderer.setAnimationLoop(null); renderer.dispose(); renderer.forceContextLoss();
    },
    renderer, scene, camera, crt:room.crt, radio:room.radio,
    crtFeedback:room.crtBody.set, crtBody:room.crtBody, deskOccluders:room.deskOccluders,
    /** Exits available from the current loop. */
    routes: () => actionRoutes[player.state().action] || [],
    /** Trigger an exit; returns false when the performer is mid-clip or the exit is not legal.
     *  quiet: an exit into the phone without the message bubble (she picks it up herself). */
    perform: (id, random=false, quiet=false) => player.trigger(id, random, quiet),
    cancel: () => player.cancel(),
    touch: player.touch,
    reply: on => player.setReply(on),
    followPhone: on => player.setFollow(on),
    shot(id) { player.fadeTouch(); cam.set(id); },
    replayCamera: key => cam.replay(key),
    popBubble: () => room.popBubble(),
    /** Music at the desk speaker: loudness and beat, 0..1 each; 0, 0 when nothing plays. */
    speaker: (loud, beat) => room.speaker.level(loud, beat),
    restartFufu: () => fufuMixer.setTime(0),
    state: () => ({...player.state(), camera:cam.state(), bubble:room.bubble.visible, monitor:terminal?.mode()}),
    setActive(value) { active = value; last = 0; dirty = true; },
    setRunHidden(value) {
      if (runHidden===value) return;
      runHidden=value;
      clearInterval(backgroundTimer);
      // A fallback check twice per frame avoids missing the budget by
      // fractions of a millisecond when browser timers are rounded.
      if (value) backgroundTimer=setInterval(renderFrame,1000/120);
    },
    skipGreeting() { player.skipGreeting(); dirty=true; },
    elapse,
    resume() {
      sampleElapsed();
      draw();
      last=0; active=true; dirty=false;
    },
    crtRect(){
      const box=room.crtBody.bounds.clone().applyMatrix4(
        new T.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
      const r=canvas.getBoundingClientRect();
      return {left:r.left+(1+box.min.x)*r.width/2,top:r.top+(1-box.max.y)*r.height/2,
        width:(box.max.x-box.min.x)*r.width/2,height:(box.max.y-box.min.y)*r.height/2};
    },
    setPlaying(value) { playing = value; last = 0; dirty = true; },
    setMaxFps(fps) { frameBudget = 1000 / fps; },
    /** Advance deterministically, for checks. */
    advance(ms) { for (let left=ms/1000; left>1e-7; left-=1/30) { const dt=Math.min(1/30,left); tick(dt); monitor(dt*1000); } draw(); },
    redraw() { dirty = true; },
    /** Her head on the page: centre and radius in client pixels, or null when off screen. */
    head() {
      if (!headBone || !headTip) return null;
      const rect = canvas.getBoundingClientRect();
      const toPage = v => ({x:rect.left + (v.x + 1) / 2 * rect.width, y:rect.top + (1 - v.y) / 2 * rect.height, z:v.z});
      const base = toPage(headBone.getWorldPosition(new T.Vector3()).project(camera));
      const tip = toPage(headTip.getWorldPosition(new T.Vector3()).project(camera));
      if (base.z > 1 || tip.z > 1) return null;
      // 頭先 extends past the crown. Keep the hit circle on the face and headphones.
      return {x:base.x + (tip.x-base.x)*.34, y:base.y + (tip.y-base.y)*.34,
        r:Math.hypot(tip.x - base.x, tip.y - base.y) * .445};
    },
  };
}
