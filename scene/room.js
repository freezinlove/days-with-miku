import * as T from 'three';
import {createCrtBody} from './crt-body.js';
import {surfaceMaterial} from './materials.js';
import {createSpeaker,isSpeakerPart} from './speaker.js';

async function json(url) {
  const r=await fetch(url);
  if (!r.ok) throw Error('缺少场景资源 '+url);
  return r.json();
}
export function group(parent, pos) {
  const node=new T.Group();parent.add(node);if(pos)node.position.copy(pos);return node;
}
export async function loadRoom(scene,gltf,textures,geometry,maxAnisotropy,shadowDepthRange,directory) {
  const [room,model,phone,meta,radio,radioMap,keyMap,glassMap,notification,messages,clothMap]=await Promise.all([
    gltf.loadAsync(directory+'surfaces.glb'),gltf.loadAsync(directory+'performer.glb'),
    gltf.loadAsync(directory+'phone.glb'),json(directory+'performance.json'),json(directory+'radio.json'),
    textures.loadAsync(directory+'radio.png'),textures.loadAsync(directory+'key-print.png'),
    textures.loadAsync(directory+'crt-glass.png'),gltf.loadAsync(directory+'message-bubble.glb'),json(new URL('./message-response.json',import.meta.url)),
    textures.loadAsync(directory+'greeting-cloth.png'),
  ]);
  const light={value:0}, mats=new Map(),maps=new Map();
  const tex=async name=>{
    if (!maps.has(name)) maps.set(name,textures.loadAsync(directory+name).then(t=>{
      t.colorSpace=name.startsWith('board-delta')?T.NoColorSpace:T.SRGBColorSpace;
      t.flipY=false;t.anisotropy=Math.min(8,maxAnisotropy);return t;
    }));
    return maps.get(name);
  };
  const parts={}, crtLight={value:0};
  const brushes=[];
  const speaker=createSpeaker(scene);
  room.scene.traverse(mesh=>{if(mesh.isMesh)brushes.push(mesh);});
  await Promise.all(brushes.map(async mesh=>{
    const {page,board,part}=mesh.userData;
    if (part==='sky') {
      mesh.material=new T.MeshBasicMaterial({map:await tex('outside-'+mesh.userData.exterior+'.webp'),side:T.DoubleSide});
      return;
    }
    const chair=['back','seat','base'].includes(part), cone=isSpeakerPart(part);
    const crt=part==='crt';
    const matKey=[page,board,chair,cone,crt].join('-');
    if (!mats.has(matKey)) mats.set(matKey,(async ()=>{
      const [base,boardDelta,chairMap]=await Promise.all([
        tex('surface-'+page+'.webp'),board && tex('board-delta-'+page+'.png'),chair && tex('chair-shadow.webp'),
      ]);
      return surfaceMaterial({highlight:crt && crtLight,base,boardDelta,chairMap,boardPower:light,shadowDepthRange,speaker:cone&&speaker.material});
    })());
    mesh.material=await mats.get(matKey);
    mesh.receiveShadow=!part.startsWith('城区')&&part!=='sky';
    mesh.castShadow=['handheld','back'].includes(part);
    (parts[part]??=[]).push(mesh);
  }));
  scene.background=new T.Color(0x15263c);
  scene.add(room.scene);
  const base=group(scene),seat=group(base);
  const gamePivot=new T.Vector3(0,.52,-.15), phonePivot=new T.Vector3(
    meta.phone.chair.pivotMeters[0],meta.phone.chair.pivotMeters[2],-meta.phone.chair.pivotMeters[1]);
  const hinge=group(seat,gamePivot),undoGame=group(hinge,gamePivot.clone().negate());
  const phoneHinge=group(undoGame,phonePivot),undoPhone=group(phoneHinge,phonePivot.clone().negate());
  // The yawn Action animates the back assembly directly in room coordinates.
  const back=group(undoPhone);
  for (const [part,parent] of Object.entries({back,seat,base})) for(const m of parts[part]||[])parent.add(m);
  const handheld=group(scene), local=group(handheld);
  const bind=meta.clips['handheld-pickup'].props['掌机演出 · 双屏机身'][0];
  const bindMat=new T.Matrix4().compose(new T.Vector3().fromArray(bind),new T.Quaternion().fromArray(bind,3),new T.Vector3(1,1,1));
  local.applyMatrix4(bindMat.invert());
  for(const m of parts.handheld||[])local.add(m);
  scene.add(phone.scene);
  phone.scene.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}});
  scene.add(new T.HemisphereLight(0xffe8d8,0x545771,.75));
  radioMap.colorSpace=T.SRGBColorSpace;radioMap.magFilter=T.NearestFilter;
  const screen=geometry(radio);
  screen.computeVertexNormals();
  glassMap.colorSpace=T.SRGBColorSpace;
  const tube=new T.Mesh(screen,new T.ShaderMaterial({
    side:T.DoubleSide,uniforms:{signal:{value:radioMap},glass:{value:glassMap},highlight:crtLight},
    vertexShader:`varying vec2 st; varying float sheen;
      void main(){st=uv;vec3 p=(modelViewMatrix*vec4(position,1.)).xyz;
      sheen=pow(1.-abs(dot(normalize(normalMatrix*normal),normalize(-p))),2.);
      gl_Position=projectionMatrix*vec4(p,1.);}`,
    fragmentShader:`varying vec2 st; varying float sheen; uniform sampler2D signal,glass; uniform float highlight;
      void main(){vec4 ink=texture2D(glass,st);vec3 rgb=texture2D(signal,st).rgb*vec3(.65,.56,.47);
      gl_FragColor=vec4(mix(rgb,ink.rgb,ink.a*(.2+.8*sheen+.035*highlight))*(1.+.12*highlight),1.);
      #include <colorspace_fragment>
      }`,
  }));
  scene.add(tube);
  const crtBody=createCrtBody(scene,parts.crt,tube,crtLight);
  const deskOccluders=parts['动态阴影 · 桌上遮挡物'];
  keyMap.flipY=false;
  keyMap.anisotropy=Math.min(8,maxAnisotropy);
  const {center,size}=meta.keyboard;
  const keyboard=new T.Vector4(center[0],-center[1],...size);
  const caps=surfaceMaterial({base:await tex('keyboard-bare.webp'),keyboard,shadowDepthRange});
  const ink=surfaceMaterial({printMask:keyMap,inkColor:new T.Color().fromArray(meta.keyboard.ink),shadowDepthRange});
  const bubble=notification.scene;
  scene.add(bubble);bubble.visible=false;
  const bubbleMixer=new T.AnimationMixer(bubble);
  const bubbleActions=notification.animations.map(clip=>{
    for(const track of clip.tracks)track.times=track.times.map(t=>t-1/30);
    const action=bubbleMixer.clipAction(clip);
    action.setLoop(T.LoopOnce,1);action.clampWhenFinished=true;
    return action;
  });
  let bubbleTime=Infinity;
  function popBubble(){
    bubble.visible=true;bubbleTime=0;
    for(const action of bubbleActions)action.reset().play();
    bubbleMixer.update(0);
  }
  function tickBubble(dt){
    if(!bubble.visible)return;
    bubbleTime+=dt;bubbleMixer.update(dt);
    if(bubbleTime>=81/30)bubble.visible=false;
  }
  clothMap.flipY=false;clothMap.generateMipmaps=false;
  clothMap.minFilter=clothMap.magFilter=T.NearestFilter;
  const cloth={clothMap:{value:clothMap},clothScale:{value:new T.Vector3(...meta.cloth.scale)},
    clothTime:{value:0},clothWeight:{value:0}};
  const faceShadowFade={value:0};
  function greeting(frame,weight){
    faceShadowFade.value=frame?weight:0;
    const rows=meta.cloth.frames;
    const t=T.MathUtils.clamp(frame-1,0,rows.length-1);
    const lo=rows[Math.floor(t)],hi=rows[Math.ceil(t)];
    cloth.clothTime.value=T.MathUtils.lerp(lo[0],hi[0],t%1);
    cloth.clothWeight.value=frame?weight*T.MathUtils.lerp(lo[1],hi[1],t%1):0;
  }
  return {model,meta,caps,ink,cloth,light,messages,popBubble,tickBubble,bubble,faceShadowFade,speaker,crt:tube,crtBody,deskOccluders,
    props:{phone:phone.scene,base,seat,hinge,phoneHinge,yawn:back,handheld,phonePivot,gamePivot,greeting}};
}

export function bindGreetingCloth(material,cloth){
  material.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,cloth);
    shader.vertexShader=`attribute float _greeting;
      uniform sampler2D clothMap;
      uniform float clothTime,clothWeight;
      uniform vec3 clothScale;
      `+shader.vertexShader.replace('#include <skinning_vertex>',`
        #include <skinning_vertex>
        if(clothWeight>0. && _greeting>0.) {
          ivec2 lo=ivec2(int(_greeting),int(floor(clothTime)));
          ivec2 hi=ivec2(lo.x,int(ceil(clothTime)));
          vec3 offset=mix(texelFetch(clothMap,lo,0).rgb,texelFetch(clothMap,hi,0).rgb,fract(clothTime));
          transformed+=(offset*255.-128.)/127.*clothScale*clothWeight;
        }`);
  };
}

// Fit to the production room's frame 104 in linear light. Apply the small
// directional exposure correction once in bind space, retaining the fabric
// colors and the idle Action without adding another light or material pass.
export function matchFufuToRoom(surface) {
  const {normal,color}=surface.geometry.attributes;
  for (let i=0;i<color.count;i++) {
    const exposure=Math.exp(-.3035-.0653*normal.getX(i)+.0908*normal.getY(i)+.0118*normal.getZ(i));
    color.setXYZ(i,color.getX(i)*exposure,color.getY(i)*exposure,color.getZ(i)*exposure);
  }
  color.needsUpdate=true;
}
