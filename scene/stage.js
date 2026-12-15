// The live room as a scene engine. Callers send commands; the stage owns Three.js,
// the performer, the camera and the render loop. It knows nothing about chat or tasks.
import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {characterMaterial, daylightFufuMaterial, edgeMaterial} from './materials.js';
import {nightLighting as night} from './night-lighting.js';
import {createTerminalScreen} from './terminal-screen.js';
import {powershellRecording} from './powershell-recording.js';
import {actionRoutes, performancePlayer} from './performance.js';
import {cameraPlayer} from './camera.js';
import {addDaylightClouds, group, loadRoom, matchFufuToRoom} from './room.js';

function displayGeometry(surface) {
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(surface.positions, 3));
  geometry.setAttribute('uv', new T.Float32BufferAttribute(surface.uv, 2));
  if (surface.indices) geometry.setIndex(surface.indices);
  return geometry;
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {{assets?:string, fit?:'contain'|'cover', start?:string, maxFps?:number, daylight?:boolean, lighting?:'night'|'daylight'|'dusk', characterLook?:'midtone'|'bands'|'clear'|'cel'|'d2'}} options
 */
export async function createStage(canvas, {assets='/assets/', fit='contain', start='startup-greeting', maxFps=60, daylight=false, lighting=daylight ? 'daylight' : 'night', characterLook}={}) {
  const renderer = new T.WebGLRenderer({canvas, antialias:true, powerPreference:'high-performance'});
  try {
    return await assembleStage(renderer, canvas, assets, fit, start, maxFps, lighting, characterLook);
  } catch (error) {
    renderer.dispose(); renderer.forceContextLoss();
    throw error;
  }
}

async function assembleStage(renderer, canvas, assets, fit, start, maxFps, lightingMode, characterLook) {
  const dusk = lightingMode === 'dusk';
  const daylight = lightingMode === 'daylight' || dusk;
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
  const roomInfo=json('room.json');
  const [info, specs, preset, fufu, room] = await Promise.all([
    roomInfo, json('materials.json'), json('transitions.json'), gltf.loadAsync(assets + 'fufu-idle.glb'),
    roomInfo.then(data=>loadRoom(scene,gltf,textures,displayGeometry,renderer.capabilities.getMaxAnisotropy(),
      shadowFar-shadowNear,assets,{boardLighting:!daylight&&!data.nightCel,nightCel:!!data.nightCel,
        nightSources:!daylight && data.nightCel ? data.nightSources : null,
        layeredDaylightExterior:(daylight||data.nightCel)&&data.layeredDaylightExterior,
        deskFinishes:(daylight||data.nightCel)&&data.deskFinishes,sunset:dusk&&!!data.sunsetWindow})),
  ]);
  const sunset = dusk && !!info.sunsetWindow;
  const nightCel = !daylight && !!info.nightCel;
  const bakedNight = nightCel && !!info.nightSources;
  const daylightCharacter = lightingMode === 'daylight' || sunset || nightCel;
  const windowDefault = lightingMode === 'daylight' && info.deskFinishes;
  const look = sunset || nightCel ? 'd2' : characterLook ?? (windowDefault ? 'd2' : undefined);
  const characterVolume = (bakedNight && !!info.nightVolume) ||
    (daylight && daylightCharacter && look === 'd2');
  const tickClouds = daylightCharacter && info.daylightClouds
    ? await addDaylightClouds(scene,textures,assets,info.daylightClouds,info.layeredDaylightExterior,sunset) : null;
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
  const keyDirectionAt = point => daylight
    ? directionTo(windowLight,point)
    : directionTo(screen,point).multiplyScalar(night.screenDirection)
    .addScaledVector(directionTo(deskLamp,point), night.deskDirection)
    .addScaledVector(vec(face.toward), night.faceDirection).normalize();
  const keyDirection = keyDirectionAt(dusk && !sunset ? new T.Vector3(0, 1.37, .08) : center);
  // The desk lamp sets the lit band's warmth; screen spill softens its amber.
  const keyColor = daylight ? color(windowLight.color).lerp(color([.96,.94,.89]),dusk ? .22 : .64).multiplyScalar(dusk ? .76 : .88)
    : color(deskLamp.color).lerp(color(screen.color), night.screenTint)
    .lerp(color(face.color), night.faceTint).multiplyScalar(night.keyIntensity);
  const key = new T.DirectionalLight(keyColor);
  key.target.position.copy(center);
  // One shadow frustum serves both the chair and the fingers. Sample the
  // authored lamps between these receivers to avoid a grazing desk shadow.
  const {center:[kx,ky],surfaceHeight} = room.meta.keyboard;
  const shadowDirection = dusk ? keyDirection : keyDirectionAt(center.clone().lerp(new T.Vector3(kx,surfaceHeight,-ky),.55));
  key.position.copy(center).addScaledVector(shadowDirection,3);
  key.castShadow = true;
  key.shadow.mapSize.set(2048,2048);
  Object.assign(key.shadow.camera, {left:-0.9,right:0.9,top:0.9,bottom:-0.9,near:shadowNear,far:shadowFar});
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.bias = -0.00024;
  key.shadow.normalBias = 0.0008;
  scene.add(key, key.target);
  if (daylight) scene.add(new T.HemisphereLight(dusk ? 0xe8d9f4 : 0xe0edff,dusk ? 0x989bbd : 0xb2b5bd,dusk ? .41 : .53));

  const rig = fufu.scene.getObjectByName('Fufu_Idle');
  const surface = fufu.scene.getObjectByName('Fufu_Surface');
  const fufuClip = T.AnimationClip.findByName(fufu.animations, 'Fufu · 待机');
  if (!surface?.isSkinnedMesh || !fufuClip || !(rig?.userData.sourceUnitMeters > 0)) {
    throw new Error('Fufu 的绑定、制作比例或待机动作缺失');
  }
  if (daylightCharacter) {
    surface.material.dispose();
    surface.material = daylightFufuMaterial(keyDirection,sunset,nightCel,bakedNight);
  } else if (!daylight) matchFufuToRoom(surface);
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
  const deskBouncePos = vec(deskLamp.pos);
  deskBouncePos.addScaledVector(deskAxis, (0.74 - deskBouncePos.y) / deskAxis.y);
  // The daytime lobe stands for reflected window light from the desk and the wall in front.
  const bouncePos = daylight ? new T.Vector3(kx, surfaceHeight + .24, -ky + .24) : deskBouncePos;
  const lighting = {
    shadowDepthRange:{value:shadowFar-shadowNear},
    keyDirection:{value:keyDirection}, keyColor:{value:keyColor}, bouncePos:{value:bouncePos},
    bounceColor:{value:daylight ? color(sunset ? [.33,.121,.061] : dusk ? [.155,.111,.101] : [.219,.184,.156]) : color(deskLamp.color).multiplyScalar(deskLamp.power * night.deskBounce)},
    ambientColor:{value:color(daylight ? (sunset ? [.342,.18,.218] : dusk ? [.26,.245,.31] : [.34,.367,.423]) : [.145,.165,.235])},
    shadeLift:{value:daylight ? (dusk ? .18 : .09) : 0},
    skinBounceColor:{value:color(daylight ? [0,0,0] : [.18,.055,.018])},
    windowPos:{value:vec(windowLight.pos)}, windowColor:{value:color(windowLight.color)},
    lampPositions:{value:areas.map(light=>vec(light.pos))}, lampAxes:{value:areas.map(light=>vec(light.toward))},
    lampColors:{value:areas.map(light=>color(light.color).multiplyScalar(light.power * (daylight ? .004 : night.areaFill)))},
  };
  const faceShadowFade = {value:0};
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
    const eyeWhite = spec === specs.face_z2 || spec === specs.face_z2b;
    const isFace = spec === specs.face || spec === specs.face_z || (eyeWhite && !characterVolume);
    const crown = spec === specs.hair || spec === specs.hair_b;
    const {material, depth} = characterMaterial(spec, maps, lighting, {
      faceShadowFade: isFace ? faceShadowFade : null,
      daylight, daylightCharacter, sunset, nightCel, bakedNight, characterLook:look,
      crown, characterVolume,
      sclera: characterVolume && eyeWhite,
      shoulderPrint: characterVolume && spec === specs.bo_tr,
      tie: spec === specs.n_tai,
      softenShirtShadow: spec === specs.clo1 || spec === specs.clo2,
      refineShoulderShadow: spec === specs.body,
      alphaCutout: spec === specs.sode_tr,
    });
    mesh.material = material; mesh.customDepthMaterial = depth;
    mesh.castShadow = spec.cast; mesh.receiveShadow = spec.receive; mesh.frustumCulled=false;
    if (spec.edge && spec.alpha > 0.9) {
      const edge = new T.SkinnedMesh(mesh.geometry, edgeMaterial(spec,characterVolume && crown));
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
  const player = performancePlayer(model, room.meta, preset, room.props, id=>cam.set(id),
    room.messages, room.popBubble, room.tickBubble, {start, onGreetingWeight:weight=>faceShadowFade.value=weight});
  const actor = model.scene.getObjectByName('Miku_V4_arm');
  if (!actor) throw Error('缺少人物骨架');
  model.scene.updateMatrixWorld(true);
  const actorMount = group(model.scene); actorMount.attach(actor);
  function tick(dt) {
    player.tick(dt); cam.update(dt*30);
    tickClouds?.(dt);
    actorMount.position.copy(room.props.base.position);
    actorMount.quaternion.copy(room.props.seat.quaternion);
    fufuMixer.update(dt);
    terminal?.advance(dt*1000);
  }

  // Render loop. Hidden or inactive stages draw nothing.
  let active = true, playing = true, last = 0, dirty = true;
  const area = canvas.parentElement;
  function resize() {
    const w = area.clientWidth, h = area.clientHeight;
    const width = Math.max(1, fit==='cover' ? Math.max(w, h*16/9) : Math.min(w, h*16/9));
    const height = Math.round(width * 9 / 16);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1920 / width));
    renderer.setSize(width, height);
    dirty = true;
  }
  const observer = new ResizeObserver(resize);
  observer.observe(area);
  resize();
  const visibility = () => {last=0; dirty=true;};
  document.addEventListener('visibilitychange', visibility);
  const draw = () => renderer.render(scene, camera);
  let frameBudget = 1000 / maxFps - 1;
  renderer.setAnimationLoop(now => {
    if (!active || document.hidden) {last=0; return;}
    const moving = !playing && cam.moving();
    if (!playing && !dirty && !moving) {last=0; return;}
    if (last && now-last < frameBudget) return;
    if (last) {
      const dt = Math.min(.15, (now-last)/1000);
      if (playing) tick(dt);
      else if (moving) cam.update(dt*30);
    }
    last = now; draw(); dirty = false;
  });

  return {
    dispose() {
      observer.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      renderer.setAnimationLoop(null); renderer.dispose(); renderer.forceContextLoss();
    },
    renderer, scene, camera, crt:room.crt, radio:room.radio,
    /** Exits available from the current loop. */
    routes: () => actionRoutes[player.state().action] || [],
    /** Trigger an exit; returns false when the performer is mid-clip or the exit is not legal. */
    perform: (id, random=false) => player.trigger(id, random),
    cancel: () => player.cancel(),
    reply: on => player.setReply(on),
    followPhone: on => player.setFollow(on),
    shot: id => cam.set(id),
    replayCamera: key => cam.replay(key),
    popBubble: () => room.popBubble(),
    restartFufu: () => fufuMixer.setTime(0),
    state: () => ({...player.state(), camera:cam.state(), bubble:room.bubble.visible}),
    setActive(value) { active = value; last = 0; dirty = true; },
    setPlaying(value) { playing = value; last = 0; dirty = true; },
    setMaxFps(fps) { frameBudget = 1000 / fps - 1; },
    /** Advance deterministically, for checks. */
    advance(ms) { for (let left=ms/1000; left>1e-7; left-=1/30) tick(Math.min(1/30,left)); draw(); },
    redraw() { dirty = true; },
  };
}
