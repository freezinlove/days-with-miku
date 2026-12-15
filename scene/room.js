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

function addDaylightClouds(scene,map,variant,layered,sunset=false) {
  map.colorSpace=T.SRGBColorSpace;
  map.wrapS=T.RepeatWrapping;
  // Put the translucent layer behind the city and in front of the baked sky.
  const distance=3520;
  const bank=variant==='bank';
  const geometry=new T.PlaneGeometry(distance*2.15,distance*(bank ? .62 : .38));
  const material=new T.MeshBasicMaterial({map,transparent:true,depthWrite:false,alphaTest:.004});
  const phase={value:0};
  if (bank) {
    material.onBeforeCompile=shader=>{
      shader.uniforms.cloudPhase=phase;
      shader.fragmentShader=shader.fragmentShader
        .replace('#include <common>','#include <common>\nuniform float cloudPhase;')
        .replace('#include <map_fragment>',`
          // Deform the same atlas at three scales so parts of the crest can rise
          // and dissolve independently while the rest of the bank drifts.
          vec2 cloudUv = vMapUv;
          float azimuth = cloudUv.x * 6.28318530718;
          cloudUv.x += .008 * sin(5.0 * azimuth + 10.0 * cloudUv.y - 9.0 * cloudPhase);
          cloudUv.y += .016 * sin(3.0 * azimuth - 7.0 * cloudPhase)
                     + .010 * sin(7.0 * azimuth + 11.0 * cloudPhase)
                     + .004 * sin(15.0 * azimuth - 17.0 * cloudPhase);
          ${T.ShaderChunk.map_fragment.replace('vMapUv','cloudUv')}
        `);
    };
  }
  const clouds=new T.Mesh(geometry,material);
  clouds.name='Daylight clouds';
  if (layered) clouds.renderOrder=-2;
  clouds.position.set(-.71*distance,distance*(sunset ? .041 : bank ? .085 : .205),-.70*distance);
  clouds.lookAt(0,clouds.position.y,0);
  scene.add(clouds);
  const drift=bank ? .0011 : .0015;
  return dt=>{
    map.offset.x=(map.offset.x+1-dt*drift)%1;
    phase.value=(phase.value+dt*(2*Math.PI/240))%(2*Math.PI);
  };
}

function projectExterior(positions,origin,depth) {
  for(let i=0;i<positions.count;i++){
    const x=positions.getX(i)-origin[0], y=positions.getY(i)-origin[1], z=positions.getZ(i)-origin[2];
    const scale=(depth?.[i]??4000)/Math.max(Math.abs(x),Math.abs(y),Math.abs(z));
    positions.setXYZ(i,origin[0]+x*scale,origin[1]+y*scale,origin[2]+z*scale);
  }
}

function cityMaterial(map, projected) {
  const options={side:T.DoubleSide,transparent:true,depthWrite:false,forceSinglePass:true};
  if (!projected) return new T.MeshBasicMaterial({...options,map,alphaTest:.003});
  // Each tile is a projection from the original room camera. Interpolating
  // ordinary UVs would bend window rows at jumps in the reduced depth grid.
  return new T.ShaderMaterial({
    ...options,
    uniforms:{cityMap:{value:map}},
    vertexShader:`
      attribute vec3 captureUV;
      varying vec3 projectedUV;
      void main() {
        projectedUV = captureUV;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader:`
      uniform sampler2D cityMap;
      varying vec3 projectedUV;
      void main() {
        gl_FragColor = texture2D(cityMap, projectedUV.xy / projectedUV.z);
        if (gl_FragColor.a < .003) discard;
        #include <colorspace_fragment>
      }`,
  });
}

async function layerExterior(mesh,tex,exterior) {
  const index=mesh.userData.exterior;
  const tile=exterior.tiles[index];
  const source=mesh.geometry;
  const [skyMap,cityMap]=await Promise.all([
    tex(`daylight-sky-${index}.webp`),tile && tex(`daylight-city-${index}.webp`),
  ]);
  const cityPosition=source.getAttribute('position');
  const width=Math.round(Math.sqrt(cityPosition.count));
  if (tile) {
    // Older previews sample every vertex of the approved exterior grid.
    const stride=tile.stride ?? 1;
    const row=(width-1)/stride;
    const [x0,y0,x1,y1]=tile.crop ?? [0,0,row,row];
    const cols=x1-x0, rows=y1-y0, count=(cols+1)*(rows+1);
    if (tile.depth.length!==count) throw Error('城市深度网格与采集范围不匹配 '+index);
    const relief=new T.BufferGeometry();
    const positions=new T.BufferAttribute(new Float32Array(count*3),3);
    const projected=tile.stride!==undefined;
    const channels=projected ? 3 : 2;
    const uv=new T.BufferAttribute(new Float32Array(count*channels),channels);
    const sourceUV=source.getAttribute('uv');
    for(let y=0;y<=rows;y++)for(let x=0;x<=cols;x++){
      // Keep the original sightlines, but address the cropped image locally.
      const from=((y+y0)*width+x+x0)*stride, to=y*(cols+1)+x;
      positions.copyAt(to,cityPosition,from);
      const d=tile.depth[to];
      if (tile.crop) uv.setXYZ(to,x/cols*d,y/rows*d,d);
      else if (projected) uv.setXYZ(to,sourceUV.getX(from)*d,sourceUV.getY(from)*d,d);
      else uv.copyAt(to,sourceUV,from);
    }
    projectExterior(positions,exterior.origin,tile.depth);
    relief.setAttribute('position',positions);
    relief.setAttribute(projected?'captureUV':'uv',uv);
    const indices=new Uint16Array(tile.cells.length*6);
    tile.cells.forEach((cell,i)=>{
      const corner=cell+Math.floor(cell/cols), below=corner+cols+1;
      indices.set([corner,below,corner+1,corner+1,below,below+1],i*6);
    });
    relief.setIndex(new T.BufferAttribute(indices,1));
    // Draw coverage over the cloud. Indoor meshes still occlude both layers.
    const city=new T.Mesh(relief,cityMaterial(cityMap,projected));
    city.name=`Daylight city ${index}`;
    city.renderOrder=-1;
    mesh.parent.add(city);
  }
  const corners=[0,width-1,cityPosition.count-width,cityPosition.count-1];
  const positions=new T.Float32BufferAttribute(corners.flatMap(i=>[
    cityPosition.getX(i),cityPosition.getY(i),cityPosition.getZ(i),
  ]),3);
  projectExterior(positions,exterior.origin);
  const skyGeometry=new T.BufferGeometry();
  skyGeometry.setAttribute('position',positions);
  skyGeometry.setAttribute('uv',new T.Float32BufferAttribute([0,0,1,0,0,1,1,1],2));
  skyGeometry.setIndex([0,2,1,1,2,3]);
  mesh.geometry=skyGeometry;
  mesh.material=new T.MeshBasicMaterial({map:skyMap,side:T.DoubleSide});
}

// A soft highlight around the two visible diffusers, in one depth-tested
// batch. No fullscreen blur. Opaque geometry in front still hides the light.
function fixtureGlare(sources) {
  const geometry=new T.BufferGeometry();
  const positions=[],coords=[],index=[];
  for (const [i,source] of [sources.desk,sources.strip].entries()) {
    const [x,y,z,size]=source;
    const half=i ? size*.5 : 0;
    const radius=i ? .095 : size*1.42;
    for (const [u,v] of [[-1,-1],[1,-1],[-1,1],[1,1]]) {
      positions.push(x+u*half,y,z);
      coords.push(u,v,radius,half);
    }
    index.push(...[0,1,2,2,1,3].map(k=>k+i*4));
  }
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geometry.setAttribute('glow',new T.Float32BufferAttribute(coords,4));
  geometry.setIndex(index);
  const material=new T.ShaderMaterial({
    transparent:true,depthWrite:false,blending:T.AdditiveBlending,
    side:T.DoubleSide,forceSinglePass:true,
    vertexShader:`
      attribute vec4 glow;
      varying vec3 local;
      void main(){
        vec4 p=modelViewMatrix*vec4(position,1.);
        if(glow.w>0.) {
          p.xyz+=mat3(viewMatrix)*vec3(glow.x*glow.z,glow.y*glow.z,.01);
        } else {
          p.xyz+=vec3(glow.xy*glow.z,.059);
        }
        local=vec3(glow.x*(1.+glow.w/glow.z),glow.y,glow.w/glow.z);
        gl_Position=projectionMatrix*p;
      }`,
    fragmentShader:`
      varying vec3 local;
      void main(){
        vec2 d=vec2(max(0.,abs(local.x)-local.z),local.y);
        float r=dot(d,d);
        float glow=local.z>0. ? .11*exp(-7.*r)+.19*exp(-88.*r)
                              : .16*exp(-4.8*r)+.20*exp(-30.*r);
        gl_FragColor=vec4(1.,.77,.36,glow*(1.-smoothstep(.72,1.,r)));
      }`
  });
  const mesh=new T.Mesh(geometry,material);
  mesh.name='台灯与灯带 · 灯芯柔光';
  mesh.frustumCulled=false;
  return mesh;
}

export async function loadRoom(scene,gltf,textures,geometry,maxAnisotropy,shadowDepthRange,directory,period) {
  const light={value:0}, crtLight={value:0};
  const speaker=createSpeaker(scene);
  const exterior=json(directory+'lighting/daylight-exterior.json');
  async function prepare(period) {
    const directory=layers+period+'/';
    const [room,info,projection]=await Promise.all([
      gltf.loadAsync(directory+'desk-surfaces.glb'), json(directory+'room.json'), exterior,
    ]);
    const {nightSources,nightCel}=info;
    const maps=new Map(), mats=new Map();
    const tex=(name,loader=bitmaps)=>{
      if (!maps.has(name)) maps.set(name,loader.loadAsync(directory+name).then(image=>{
        const t=new T.Texture(image);
        t.needsUpdate=true;
        t.colorSpace=T.SRGBColorSpace;
        t.flipY=false;t.anisotropy=Math.min(8,maxAnisotropy);return t;
      }));
      return maps.get(name);
    };
    const brushes=[];

    room.scene.traverse(mesh=>{if(mesh.isMesh)brushes.push(mesh);});
    await Promise.all(brushes.map(async mesh=>{
      const {page,part}=mesh.userData;
      if (part==='sky') {
        await layerExterior(mesh,tex,projection);
        return;
      }
      if (page === undefined && mesh.material.transparent) {
        // The organizer uses thin, double-sided sheets over baked opaque cartridges.
        mesh.material.forceSinglePass = true;
        return;
      }
      const chair=['back','seat','base'].includes(part), cone=isSpeakerPart(part);
      const crt=part==='crt';
      const cushion=chair && !!mesh.userData.daylightCushion;
      const exhibit=nightCel && page===0 && part==='游戏墙 · 双板、挂件及墙面';
      const fixture=nightSources && (part==='床边工作台 · 灯与小物' || part==='夜航 · 墙饰与椅面');
      const matKey=[page,chair,cone,crt,cushion,exhibit,fixture].join('-');
      if (!mats.has(matKey)) mats.set(matKey,(async ()=>{
        const [base,chairMap]=await Promise.all([
          tex('surface-'+page+'.webp'),chair && tex('chair-shadow.webp'),
        ]);
        return surfaceMaterial({highlight:crt && crtLight,speaker:cone && speaker.material,base,chairMap,cushion,boardPower:light,exhibit,
          fixture:fixture?nightSources:null,deskShadowUv:exhibit && nightSources?.deskShadowUv,shadowDepthRange});
      })());
      mesh.material=await mats.get(matKey);
      mesh.receiveShadow=!part.startsWith('城区')&&part!=='sky';
      mesh.castShadow=['handheld','back'].includes(part);
    }));
    const effects=new T.Group();
    if(nightSources) effects.add(fixtureGlare(nightSources));
    const sky=await tex('daylight-clouds.webp',cloudBitmaps);
    const clouds=addDaylightClouds(effects,sky,info.daylightClouds,true,info.sunsetWindow);
    const keys=await tex('keyboard-bare.webp');
    const slots=new Map();
    const resources=new Set(await Promise.all(maps.values()));
    for (const group of [room.scene,effects]) group.traverse(mesh=>{
      if (!mesh.isMesh) return;
      if (group===room.scene) slots.set(mesh.name,mesh);
      resources.add(mesh.geometry);
      resources.add(mesh.material);
      if(mesh.material.map) resources.add(mesh.material.map);
    });
    const texturesToUpload=[...resources].filter(resource=>resource.isTexture);
    return {info,root:room.scene,slots,effects,keys,clouds,textures:texturesToUpload,dispose(){
      resources.forEach(resource=>resource.dispose());
      resources.clear();
      for (const texture of texturesToUpload) texture.image.close?.();
      texturesToUpload.length=0;
    }};
  }
  const layers=directory+'lighting/';
  const bitmaps=new T.ImageBitmapLoader();
  const cloudBitmaps=new T.ImageBitmapLoader().setOptions({premultiplyAlpha:'none',imageOrientation:'flipY'});
  const [first,model,phone,meta,radio,radioMap,keyMap,glassMap,notification,messages,clothMap]=await Promise.all([
    prepare(period),gltf.loadAsync(directory+'performer.glb'),
    gltf.loadAsync(directory+'phone.glb'),json(directory+'performance.json'),json(directory+'radio.json'),
    textures.loadAsync(directory+'radio.png'),textures.loadAsync(directory+'key-print.png'),
    textures.loadAsync(directory+'crt-glass.png'),gltf.loadAsync(directory+'message-bubble.glb'),json(new URL('./message-response.json',import.meta.url)),
    textures.loadAsync(directory+'greeting-cloth.png'),
  ]);
  const parts={};
  for (const mesh of first.slots.values()) (parts[mesh.userData.part]??=[]).push(mesh);
  let layer=first;
  const slots=first.slots;
  scene.background=new T.Color(0x15263c);
  scene.add(first.root,first.effects);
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
    side:T.DoubleSide,uniforms:{signal:{value:radioMap},glass:{value:glassMap},highlight:crtLight,warm:{value:!!first.info.sunsetWindow}},
    vertexShader:`varying vec2 st; varying float sheen;
      void main(){st=uv;vec3 p=(modelViewMatrix*vec4(position,1.)).xyz;
      sheen=pow(1.-abs(dot(normalize(normalMatrix*normal),normalize(-p))),2.);
      gl_Position=projectionMatrix*vec4(p,1.);}`,
    fragmentShader:`varying vec2 st; varying float sheen; uniform sampler2D signal,glass; uniform float highlight; uniform bool warm;
      void main(){vec4 ink=texture2D(glass,st);vec3 rgb=texture2D(signal,st).rgb*vec3(.65,.56,.47);
      gl_FragColor=vec4(mix(rgb,ink.rgb,ink.a*(.2+.8*sheen+.035*highlight))*(1.+.12*highlight),1.);
        // A narrow pair of window reflections rakes across the convex glass.
        // Limit it to dark phosphor so it never bleaches the tuner lettering.
        float edge = st.x + .32*st.y + .14*sheen;
        float window = smoothstep(1.016,1.039,edge) - smoothstep(1.128,1.15,edge)
                     + .56*(smoothstep(1.164,1.175,edge) - smoothstep(1.192,1.21,edge));
        float sky = (.016 + .055*window + .048*sheen)*smoothstep(.13,1.,st.y);
        gl_FragColor.rgb += (warm ? vec3(1.,.39,.15) : vec3(.36,.62,1.))*sky*(1.-smoothstep(.025,.18,rgb.g));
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
  const caps=surfaceMaterial({base:first.keys,keyboard,shadowDepthRange});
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
    faceShadowFade.value=weight;
    const rows=meta.cloth.frames;
    const t=T.MathUtils.clamp(frame-1,0,rows.length-1);
    const lo=rows[Math.floor(t)],hi=rows[Math.ceil(t)];
    cloth.clothTime.value=T.MathUtils.lerp(lo[0],hi[0],t%1);
    cloth.clothWeight.value=frame?weight*T.MathUtils.lerp(lo[1],hi[1],t%1):0;
  }
  function applyLayer(next) {
    if(next.slots.size!==slots.size || [...slots.keys()].some(name=>!next.slots.has(name))) {
      next.dispose();
      throw Error('时段房间的物件分组不一致');
    }
    for (const [name,mesh] of slots) {
      const source=next.slots.get(name);
      mesh.geometry=source.geometry;
      mesh.material=source.material;
    }
    crtBody.syncGeometry();
    caps.uniforms.base.value=next.keys;
    tube.material.uniforms.warm.value=!!next.info.sunsetWindow;
    scene.remove(layer.effects);
    scene.add(next.effects);
    layer.dispose();
    layer=next;
  }
  return {model,meta,caps,ink,cloth,light,prepare,applyLayer,info:first.info,tickClouds:dt=>layer.clouds(dt),messages,popBubble,tickBubble,bubble,faceShadowFade,speaker,crt:tube,crtBody,deskOccluders,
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
