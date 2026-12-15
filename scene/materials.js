import * as T from 'three';

// Reuse Three's skinning, morph and shadow chunks for the PMX material pass.
const vertex = T.ShaderLib.shadow.vertexShader
  .replace('void main()', `varying vec2 authorUv; varying vec3 worldN; varying vec3 worldP;
    #ifdef GREETING_FACE
      varying vec3 faceBind;
    #endif
    void main()`)
  .replace('#include <project_vertex>', `authorUv = uv;
    #ifdef GREETING_FACE
      faceBind = position;
    #endif
    worldP = (modelMatrix * vec4(transformed, 1.)).xyz;
    worldN = inverseTransformDirection(normalize(transformedNormal), viewMatrix);
    #include <project_vertex>`);
const shadowHeader = T.ShaderLib.shadow.fragmentShader.split('void main()')[0];
const colorOutput = '\n#include <colorspace_fragment>\n}';

const receiverVisibility = `
      uniform float shadowDepthRange;
      // Filter coverage at the shadow edge. The material supplies the shadow color.
      #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
      float contactOcclusion(ivec2 texel, float depth) {
        ivec2 edge = ivec2(directionalLightShadows[0].shadowMapSize) - 1;
        float blocker = unpackRGBAToDepth(texelFetch(directionalShadowMap[0], clamp(texel, ivec2(0), edge), 0));
        float gap = (depth - blocker) * shadowDepthRange;
        #ifdef CHAIR_SHADOW
        return smoothstep(0., 0.002, gap);
        #else
        return smoothstep(0., 0.002, gap) * mix(0.64, 0.19, smoothstep(0.035, 0.29, gap));
        #endif
      }
      #endif
      float roomVisibility() {
        #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          if (!receiveShadow) return 1.;
          vec3 coord = vDirectionalShadowCoord[0].xyz / vDirectionalShadowCoord[0].w;
          if (any(lessThan(coord, vec3(0.))) || any(greaterThan(coord, vec3(1.)))) return 1.;
          vec2 size = directionalLightShadows[0].shadowMapSize;
          vec2 pixel = coord.xy * size - 0.5;
          vec2 t = fract(pixel);
          ivec2 p = ivec2(floor(pixel));
          float z = coord.z + directionalLightShadows[0].shadowBias;
          float bottom = mix(contactOcclusion(p, z), contactOcclusion(p + ivec2(1,0), z), t.x);
          float top = mix(contactOcclusion(p + ivec2(0,1), z), contactOcclusion(p + ivec2(1,1), z), t.x);
          return 1. - mix(bottom, top, t.y);
        #else
          return 1.;
        #endif
      }
`;

// Surface light is baked in object space. Shadow lookup uses the deformed
// world position so the same receiver works on the swivel chair and key morphs.
// speaker: {cone, push} uniforms from scene/speaker.js; the woofer cone swells with the beat.
export function surfaceMaterial({highlight, base, chairMap, boardDelta, boardPower, keyboard, printMask, inkColor, shadowDepthRange, speaker}) {
  const defines = {};
  if (chairMap) Object.assign(defines, {CHAIR_SHADOW:1, USE_UV1:1});
  if (boardDelta) defines.BOARD_LIGHT = 1;
  if (keyboard) defines.KEY_SURFACE = 1;
  if (printMask) defines.KEY_INK = 1;
  if (speaker) defines.SPEAKER_CONE = 1;
  if (highlight) defines.CRT_SHELL = 1;
  return new T.ShaderMaterial({
    lights:true, side:T.DoubleSide, defines,
    transparent:!!printMask, depthWrite:!printMask, forceSinglePass:true,
    polygonOffset:!!printMask, polygonOffsetFactor:printMask ? -1 : 0,
    uniforms:{
      ...T.UniformsUtils.clone(T.UniformsLib.lights), base:{value:base},
      ...(highlight && {highlight}),
      shadowDepthRange:{value:shadowDepthRange}, chairMap:{value:chairMap},
      boardDelta:{value:boardDelta}, boardPower, keyboard:{value:keyboard}, printMask:{value:printMask}, inkColor:{value:inkColor},
      speakerCone:speaker?.cone ?? {value:null}, speakerPush:speaker?.push ?? {value:null},
    },
    vertexShader:T.ShaderLib.shadow.vertexShader
      .replace('void main()', `varying vec2 surfaceUv;
        #ifdef CHAIR_SHADOW
          varying vec2 chairUv;
        #endif
        #ifdef KEY_SURFACE
          uniform vec4 keyboard;
        #endif
        #ifdef SPEAKER_CONE
          uniform vec4 speakerCone, speakerPush;
          varying float coneGlow;
        #endif
        void main()`)
      .replace('#include <begin_vertex>', `
        #ifdef KEY_SURFACE
          surfaceUv = (position.xz - keyboard.xy) / keyboard.zw + 0.5;
        #else
          surfaceUv = uv;
        #endif
        #ifdef CHAIR_SHADOW
          chairUv = uv1;
        #endif
        #include <begin_vertex>
        #ifdef SPEAKER_CONE
          // Room meshes sit in room coordinates, so the offset applies to the vertex directly.
          vec3 fromCone = (modelMatrix * vec4(transformed, 1.)).xyz - speakerCone.xyz;
          float held = 1. - smoothstep(.65, 1., length(fromCone) / speakerCone.w);
          transformed += (fromCone * .12 + speakerPush.xyz * .004) * speakerPush.w * held;
          coneGlow = speakerPush.w * held;
        #endif`)
      .replace('#include <shadowmap_vertex>', `
        #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          vDirectionalShadowCoord[0] = directionalShadowMatrix[0] * worldPosition;
        #endif`),
    fragmentShader:shadowHeader + receiverVisibility + `
      uniform sampler2D base;
      varying vec2 surfaceUv;
      #ifdef CRT_SHELL
        uniform float highlight;
      #endif
      #ifdef BOARD_LIGHT
        uniform sampler2D boardDelta;
        uniform float boardPower;
      #endif
      #ifdef CHAIR_SHADOW
        uniform sampler2D chairMap;
        varying vec2 chairUv;
      #endif
      #ifdef KEY_INK
        uniform sampler2D printMask;
        uniform vec3 inkColor;
      #endif
      #ifdef SPEAKER_CONE
        varying float coneGlow;
      #endif
      void main() {
        #ifdef KEY_INK
          float alpha = texture2D(printMask, surfaceUv).a;
          if (alpha < 0.003) discard;
          vec3 lit = inkColor;
        #else
          float alpha = 1.;
          vec3 lit = texture2D(base, surfaceUv).rgb;
        #endif
        #ifdef BOARD_LIGHT
          vec3 delta = (texture2D(boardDelta,surfaceUv).rgb * 255. - 128.) / 127.;
          lit = max(vec3(0.), lit + boardPower * delta * abs(delta));
        #endif
        float visibility = roomVisibility();
        #ifdef CHAIR_SHADOW
          vec3 shaded = mix(texture2D(chairMap, chairUv).rgb, lit, visibility);
        #else
          vec3 shaded = lit * visibility;
        #endif
        #ifdef SPEAKER_CONE
          shaded *= 1. + coneGlow * .35;
        #endif
        #ifdef CRT_SHELL
          shaded *= 1. + highlight * .16;
        #endif
        gl_FragColor = vec4(shaded, alpha);` + colorOutput,
  });
}

const characterFragment = shadowHeader + `
  varying vec2 authorUv;
  varying vec3 worldN;
  varying vec3 worldP;
  uniform sampler2D baseMap, shadeMap, biasMap, sphereMap, toonMap, ramp;
  uniform vec3 keyDirection, keyColor, bouncePos, bounceColor, lampPositions[5], lampColors[5], lampAxes[5];
  uniform vec3 windowPos, windowColor;
  uniform float sphereMode, hasShade, alpha;
  #ifdef GREETING_FACE
    varying vec3 faceBind;
    uniform float faceShadowFade;
  #endif
  void main() {
    vec4 base = texture2D(baseMap, authorUv);
    if (base.a * alpha < 0.045) discard;
    vec3 n = normalize(worldN);
    if (!gl_FrontFacing) n = -n;
    vec3 vNormal = mat3(viewMatrix) * n;
    vec3 sphere = texture2D(sphereMap, vec2(vNormal.x, -vNormal.y) * 0.5 + 0.5).rgb;
    float bias = (texture2D(biasMap, authorUv).r * 2. - 1.) * hasShade;
    float facingKey = dot(n, keyDirection);
    float light = facingKey + 0.48 * bias;
    vec3 lit = base.rgb;
    vec3 shade = mix(base.rgb * texture2D(toonMap, vec2(0.5, 0.97)).rgb, texture2D(shadeMap, authorUv).rgb, hasShade);
    if (sphereMode > 0.5 && sphereMode < 1.5) {
      lit *= sphere; shade *= sphere;
    }
    float band = texture2D(ramp, vec2(clamp(light, 0., 1.), 0.5)).r;
    #ifdef PMX_HAIR
      band = mix(band, smoothstep(-0.16, 0.59, light), 0.42);
    #endif
    float visibility = getShadowMask();
    #ifdef GREETING_FACE
      float mouthAndNose = (1. - smoothstep(.045,.065,abs(faceBind.x))) *
        smoothstep(1.347,1.365,faceBind.y) * (1. - smoothstep(1.409,1.419,faceBind.y)) *
        smoothstep(.052,.073,faceBind.z);
      visibility = mix(visibility,1.,mouthAndNose*faceShadowFade);
    #endif
    band *= smoothstep(0.15, 0.85, visibility);
    vec3 fill = vec3(0.);
    for (int i=0; i<5; ++i) {
      vec3 delta = lampPositions[i] - worldP;
      float dist2 = max(dot(delta,delta), 0.025);
      vec3 toLamp = normalize(delta);
      float facing = max(dot(toLamp, lampAxes[i]), 0.);
      fill += lampColors[i] * max(dot(n, toLamp), 0.) * facing / (0.14 + dist2);
    }
    // A small patch of warm reflected light under the chin and at the keyboard.
    vec3 toDesk = bouncePos - worldP;
    fill += bounceColor * max(dot(n, normalize(toDesk)), 0.) / (0.09 + dot(toDesk,toDesk));
    vec3 ambient = vec3(0.145, 0.165, 0.235);
    vec3 pigment = mix(shade, lit, band);
    vec3 irradiance = ambient + band * keyColor * (0.62 + 0.38 * max(facingKey, 0.));
    irradiance += fill * mix(0.55, 1., visibility);
    #ifdef PMX_SKIN
      // Skin scatters the desk's warm bounce into the shadow transition.
      float wrap = 0.5 + 0.5 * dot(n, normalize(toDesk));
      irradiance += vec3(0.18, 0.055, 0.018) * wrap / (0.8 + dot(toDesk,toDesk));
    #endif
    #ifdef PMX_EYE
      irradiance += vec3(0.12, 0.14, 0.15);
    #endif
    #ifdef PMX_HAIR
      // Indigo window light grazes the outer strands and lifts the shaded crown.
      pigment = mix(pigment, lit, 0.25 * (1. - band));
      float windowFace = max(dot(n, normalize(windowPos - worldP)), 0.);
      float grazing = 1. - abs(dot(n, normalize(cameraPosition - worldP)));
      irradiance += windowColor * windowFace * (0.06 + 0.22 * grazing * grazing);
    #endif
    vec3 surface = pigment * irradiance;
    if (sphereMode > 1.5) {
      // Preserve the PMX highlight pattern; let it appear on the light-facing strands.
      surface += sphere * smoothstep(0.18, 0.84, facingKey) * visibility * keyColor * 0.60;
    }
    gl_FragColor = vec4(surface, base.a * alpha);` + colorOutput;

const nightMaterialDefines = {
  'hair_shd.png': {PMX_HAIR:1},
  'body_shd.png': {PMX_SKIN:1},
  'eye_shd.png': {PMX_EYE:1},
};

export function characterMaterial(spec, maps, lighting, faceShadowFade) {
  const material = new T.ShaderMaterial({
    defines:{...nightMaterialDefines[spec.shd], ...(faceShadowFade && {GREETING_FACE:1})},
    lights:true, side:spec.double ? T.DoubleSide : T.FrontSide,
    transparent:spec.alpha < 0.98, depthWrite:spec.alpha >= 0.98,
    uniforms:{
      ...T.UniformsUtils.clone(T.UniformsLib.lights), ...lighting, ...(faceShadowFade && {faceShadowFade}),
      baseMap:{value:maps.get(spec.base)}, shadeMap:{value:maps.get(spec.shd || spec.base)},
      biasMap:{value:maps.get(spec.bias || 'shading_hint.png')}, ramp:{value:maps.get('shading_hint.png')},
      toonMap:{value:maps.get(spec.toon || null)}, sphereMap:{value:maps.get(spec.sphere || spec.base)}, sphereMode:{value:spec.sphereMode},
      hasShade:{value:spec.shd ? 1 : 0}, alpha:{value:spec.alpha},
    },
    vertexShader:vertex, fragmentShader:characterFragment,
  });
  // Alpha-tested hair and eyelashes must cast their cutout silhouettes.
  const depth = new T.MeshDepthMaterial({depthPacking:T.RGBADepthPacking,
    map:maps.get(spec.base), alphaTest:0.35, side:material.side});
  return {material, depth};
}

export function edgeMaterial(spec) {
  return new T.ShaderMaterial({
    side:T.BackSide, uniforms:{edge:{value:spec.edge * 0.00165},
      ink:{value:new T.Color().fromArray(spec.edgeColor).convertSRGBToLinear()}},
    vertexShader:vertex.replace('varying vec2 authorUv;', 'uniform float edge; varying vec2 authorUv;')
      .replace('#include <project_vertex>', `
        #include <project_vertex>
        gl_Position.xy += projectionMatrix[1][1] * edge * transformedNormal.xy / max(length(transformedNormal), 0.0001);`),
    fragmentShader:'uniform vec3 ink; void main(){gl_FragColor=vec4(ink,1.);' + colorOutput,
  });
}

