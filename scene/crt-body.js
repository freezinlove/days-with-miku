import * as T from 'three';

// The atlas is already in world space. Keep picking at the unpressed pose and
// use one floor pivot for the glass and every shell part.
export function createCrtBody(scene, shell, glass, highlight) {
  const bounds = new T.Box3();
  const pivot = new T.Group();
  for (const mesh of shell) bounds.expandByObject(mesh);
  bounds.getCenter(pivot.position);
  pivot.position.y = bounds.min.y;
  scene.add(pivot);
  const center = bounds.getCenter(new T.Vector3());
  const targets = shell.map(mesh => new T.Mesh(mesh.geometry, mesh.material));
  const rim = new T.Group();
  pivot.add(rim);
  // Enlarge the silhouette in projected space. All ink sits behind the case
  // at the same depth, so knobs cannot draw inner outlines or stack opacity.
  const ink = new T.ShaderMaterial({
    transparent:true, side:T.DoubleSide, forceSinglePass:true, depthFunc:T.LessDepth,
    uniforms:{tint:{value:new T.Color(0xb5eee3)}, strength:highlight, center:{value:center}},
    vertexShader:`
      uniform vec3 center;
      void main() {
        vec4 p=projectionMatrix*modelViewMatrix*vec4(position,1.);
        vec4 origin=modelViewMatrix*vec4(center,1.);
        vec4 c=projectionMatrix*origin;
        vec4 back=projectionMatrix*(origin-vec4(0.,0.,.155,0.));
        gl_Position=vec4(c.xy/c.w+(p.xy/p.w-c.xy/c.w)*1.015,back.z/back.w,1.);
      }`,
    fragmentShader:`
      uniform vec3 tint;
      uniform float strength;
      void main() {
        gl_FragColor=vec4(tint,.65*strength);
        #include <colorspace_fragment>
      }`,
  });
  for (const part of shell) {
    const outline = new T.Mesh(part.geometry, ink);
    outline.position.copy(pivot.position).negate();
    rim.add(outline);
  }
  for (const part of [...shell,glass]) pivot.attach(part);
  rim.visible=false;
  const mix=(a,b,t)=>T.MathUtils.lerp(a,b,T.MathUtils.smoothstep(t,0,1));
  let over=false, scale=1, from=1, time=0, pressed=false, confirm=false;
  function set(next, down=false, click=false) {
    over=next;
    if (pressed===down && !click) return;
    if (click) {
      // Even a tap entirely between two frames gets its short downstroke.
      time=Math.min(time,.06);
    } else {
      from=scale;
      time=0;
    }
    pressed=down;
    confirm=click;
  }
  function tick(dt) {
    if (highlight.value !== +over) {
      const step=dt/(over ? .12 : .18);
      highlight.value=over ? Math.min(1,highlight.value+step) : Math.max(0,highlight.value-step);
      rim.visible=highlight.value>0;
    }
    if (!pressed && scale===1 && !confirm) return;
    time+=dt;
    if (pressed || (confirm && time<.06)) scale=mix(from,.985,time/.06);
    else if (!confirm) scale=mix(from,1,time/.12);
    else if (time<.16) scale=mix(.985,1.006,(time-.06)/.1);
    else scale=mix(1.006,1,(time-.16)/.1);
    if (time>=.26) confirm=false;
    pivot.scale.setScalar(scale);
  }
  function syncGeometry() {
    shell.forEach((part,index)=>{
      targets[index].geometry=rim.children[index].geometry=part.geometry;
      targets[index].material=part.material;
    });
  }
  return {targets,bounds,set,tick,syncGeometry};
}
