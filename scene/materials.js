import * as T from 'three';

// Reuse Three's skinning, morph and shadow chunks for the PMX material pass.
const vertex = T.ShaderLib.shadow.vertexShader
  .replace('void main()', `varying vec2 authorUv; varying vec3 worldN; varying vec3 worldP;
    #if defined(CHARACTER_FACE) || defined(SHIRT_FRONT) || defined(SHOULDER_SHADOW) || defined(DAYLIGHT_CROWN)
      varying vec3 bindPosition;
    #endif
    #ifdef DAYLIGHT_CROWN
      varying vec3 crownN;
    #endif
    void main()`)
  .replace('#include <project_vertex>', `authorUv = uv;
    #if defined(CHARACTER_FACE) || defined(SHIRT_FRONT) || defined(SHOULDER_SHADOW) || defined(DAYLIGHT_CROWN)
      bindPosition = position;
    #endif
    #ifdef DAYLIGHT_CROWN
      // A single curved light field across the layered bangs. Rotate it with
      // the same bones as the underlying hair, without editing mesh normals.
      vec3 guide = position - vec3(0., 1.45, 0.);
      #ifdef USE_SKINNING
        guide = mat3(skinMatrix) * guide;
      #endif
      crownN = inverseTransformDirection(normalMatrix * guide, viewMatrix);
    #endif
    worldP = (modelMatrix * vec4(transformed, 1.)).xyz;
    worldN = inverseTransformDirection(normalize(transformedNormal), viewMatrix);
    #include <project_vertex>`);
const shadowHeader = T.ShaderLib.shadow.fragmentShader.split('void main()')[0];
const colorOutput = '\n#include <colorspace_fragment>\n}';

const directionalVisibility = `
      uniform float shadowDepthRange;
      #ifdef DESK_SHADOW
        uniform vec4 deskShadowUv;
      #endif
      vec2 shadowDepthSlope() {
        #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          vec3 coord = vDirectionalShadowCoord[0].xyz / vDirectionalShadowCoord[0].w;
          // Compare each tap at the depth of the receiving surface there. A flat
          // comparison across the whole kernel makes slanted faces shadow themselves.
          vec3 dx = dFdx(coord), dy = dFdy(coord);
          float det = dx.x * dy.y - dx.y * dy.x;
          if (abs(det) > 1e-10) {
            return clamp(vec2(dy.y * dx.z - dx.y * dy.z, dx.x * dy.z - dy.x * dx.z) / det, -2., 2.);
          }
        #endif
        return vec2(0.);
      }
      #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
        float shadowGap(ivec2 tap, ivec2 edge, vec2 pixel, vec2 depthPerTexel, float depth) {
          ivec2 texel = clamp(tap, ivec2(0), edge);
          float blocker = unpackRGBAToDepth(texelFetch(directionalShadowMap[0], texel, 0));
          return (depth + dot(vec2(texel) - pixel, depthPerTexel) - blocker) * shadowDepthRange;
        }
      #endif
      float contactVisibility(vec2 depthSlope, vec2 uv) {
        #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          if (!receiveShadow) return 1.;
          vec3 coord = vDirectionalShadowCoord[0].xyz / vDirectionalShadowCoord[0].w;
          if (any(lessThan(coord, vec3(0.))) || any(greaterThan(coord, vec3(1.)))) return 1.;
          vec2 size = directionalLightShadows[0].shadowMapSize;
          vec2 pixel = coord.xy * size - 0.5;
          ivec2 first = ivec2(floor(pixel)) - 1;
          ivec2 edge = ivec2(size) - 1;
          vec2 depthPerTexel = depthSlope / size;
          float depth = coord.z + directionalLightShadows[0].shadowBias;
          #ifdef DESK_SHADOW
            // The desktop shares a batch with the back wall. Concentrate
            // the same 16 samples near the centre only on the desk UV island.
            bool desk = all(greaterThanEqual(uv,deskShadowUv.xy)) && all(lessThan(uv,deskShadowUv.zw));
            float total = 0.;
          #endif
          float occlusion = 0.;
          // The tent weights vary continuously as the receiver moves between texels.
          for (int y = 0; y < 4; ++y) {
            for (int x = 0; x < 4; ++x) {
              ivec2 tap = first + ivec2(x, y);
              float gap = shadowGap(tap, edge, pixel, depthPerTexel, depth);
              float coverage = smoothstep(0., 0.002, gap) * mix(0.64, 0.19, smoothstep(0.035, 0.29, gap));
              vec2 weight = 2. - abs(vec2(tap) - pixel);
              #ifdef DESK_SHADOW
                if (desk) weight *= weight * weight;
                total += weight.x * weight.y;
              #endif
              occlusion += weight.x * weight.y * coverage;
            }
          }
          #ifdef DESK_SHADOW
            if (desk) return 1. - occlusion / total;
          #endif
          return 1. - occlusion / 16.;
        #else
          return 1.;
        #endif
      }
`;

const softShadow = `
  #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
    vec4 fourShadowGaps(vec2 point, ivec2 edge, vec2 pixel, vec2 depthPerTexel, float depth) {
      ivec2 base = ivec2(floor(point));
      return vec4(
        shadowGap(base, edge, pixel, depthPerTexel, depth),
        shadowGap(base + ivec2(1, 0), edge, pixel, depthPerTexel, depth),
        shadowGap(base + ivec2(0, 1), edge, pixel, depthPerTexel, depth),
        shadowGap(base + ivec2(1, 1), edge, pixel, depthPerTexel, depth)
      );
    }
    vec4 bilinearWeights(vec2 point) {
      vec2 f = fract(point);
      return vec4((1. - f.x) * (1. - f.y), f.x * (1. - f.y), (1. - f.x) * f.y, f.x * f.y);
    }
  #endif

  float softShadowVisibility(vec2 depthSlope, float tieContact, float collarWeight, float shoulderWeight, float armholeWeight) {
    #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
      if (!receiveShadow) return 1.;
      vec3 coord = vDirectionalShadowCoord[0].xyz / vDirectionalShadowCoord[0].w;
      if (any(lessThan(coord, vec3(0.))) || any(greaterThan(coord, vec3(1.)))) return 1.;
      vec2 size = directionalLightShadows[0].shadowMapSize;
      vec2 pixel = coord.xy * size - 0.5;
      ivec2 edge = ivec2(size) - 1;
      #ifdef DAYLIGHT_CUSHION
        // A slope from one small upholstery triangle is a poor approximation
        // of the surrounding curved cushion. Fade shallow self-occlusion.
        vec2 depthPerTexel = vec2(0.);
      #else
        vec2 depthPerTexel = depthSlope / size;
      #endif
      // Give the folded collar a small depth tolerance where it nearly meets the neck.
      float depth = coord.z + directionalLightShadows[0].shadowBias - collarWeight * 0.0012 / shadowDepthRange;

      // Estimate blocker separation around the receiving point. Farther blockers,
      // such as the head casting onto the shirt, need a wider penumbra than contacts.
      const vec2 probes[5] = vec2[5](vec2(0.), vec2(-4., -4.), vec2(4., -4.), vec2(-4., 4.), vec2(4., 4.));
      float blockers = 0.;
      float totalGap = 0.;
      for (int i = 0; i < 5; ++i) {
        vec2 point = pixel + probes[i];
        vec4 gaps = fourShadowGaps(point, edge, pixel, depthPerTexel, depth);
        vec4 weights = bilinearWeights(point) * smoothstep(vec4(0.002), vec4(0.005), gaps);
        blockers += dot(weights, vec4(1.));
        totalGap += dot(weights, clamp(gaps, 0., 0.15));
      }
      float separation = totalGap / max(blockers, 0.5);
      float radius = mix(2.75, 5.5, smoothstep(0.008, 0.11, separation));
      radius += 2.1 * tieContact * (1. - smoothstep(0.035, 0.075, separation));
      radius += collarWeight * (1. - smoothstep(0.055, 0.12, separation));
      vec2 filterRadius = vec2(radius);
      #ifdef SHOULDER_SHADOW
        // Smooth the distant silhouette mostly across the shoulder. Keep a
        // separate compact filter for the fabric and skin contact shadow.
        filterRadius = max(filterRadius, mix(filterRadius, vec2(11.5, 6.6), shoulderWeight));
        float distantOcclusion = 0.;
        float distantWeight = 0.;
        float contactOcclusion = 0.;
      #endif
      ivec2 reach = ivec2(ceil(filterRadius));
      ivec2 origin = ivec2(floor(pixel));
      vec2 fraction = fract(pixel);
      float occlusion = 0.;
      float totalWeight = 0.;
      // Evaluate each texel within the tent so wider penumbras stay continuous.
      for (int y = 1 - reach.y; y <= reach.y; ++y) {
        for (int x = 1 - reach.x; x <= reach.x; ++x) {
          ivec2 offset = ivec2(x, y);
          vec2 distanceToTap = abs(vec2(offset) - fraction);
          vec2 weight = max(vec2(0.), radius - distanceToTap);
          float tapWeight = weight.x * weight.y;
          float gap = shadowGap(origin + offset, edge, pixel, depthPerTexel, depth);
          #ifdef DAYLIGHT_CUSHION
            float blocked = smoothstep(.002, .024, gap);
          #else
            float blocked = smoothstep(0., 0.002, gap);
          #endif
          occlusion += tapWeight * blocked;
          totalWeight += tapWeight;
          #ifdef SHOULDER_SHADOW
            if (shoulderWeight > 0.) {
              float distant = smoothstep(0.040, 0.095, gap);
              float contactStrength = mix(0.40, 1., smoothstep(0.006, 0.025, gap));
              contactOcclusion += tapWeight * blocked * (1. - distant) * contactStrength;
              vec2 wider = max(vec2(0.), filterRadius - distanceToTap);
              float wideTapWeight = wider.x * wider.y;
              distantOcclusion += wideTapWeight * blocked * distant;
              distantWeight += wideTapWeight;
            }
          #endif
        }
      }
      float visible = 1. - occlusion / totalWeight;
      #ifdef SHOULDER_SHADOW
        if (shoulderWeight > 0.) {
          float distantLight = smoothstep(0.25, 0.75, 1. - distantOcclusion / distantWeight);
          float contactLight = 1. - contactOcclusion / totalWeight;
          visible = mix(visible, min(distantLight, contactLight), shoulderWeight);
        }
        // Tighten the armhole contact edge after filtering. Respect the
        // pixel footprint on grazing edges and retain the distant penumbra.
        float edgeWidth = clamp(0.55 * fwidth(visible), 0.30, 0.50);
        float nearArmhole = armholeWeight * (1. - smoothstep(0.016, 0.054, separation));
        visible = mix(visible, smoothstep(0.50 - edgeWidth, 0.50 + edgeWidth, visible), nearArmhole);
      #endif
      return visible;
    #else
      return 1.;
    #endif
  }
`;

// Surface light is baked in object space. Shadow lookup uses the deformed
// world position so the same receiver works on the swivel chair and key morphs.
export function surfaceMaterial({base, chairMap, cushion, boardDelta, boardPower, exhibit=false, fixture=null, deskShadowUv, keyboard, printMask, inkColor, shadowDepthRange}) {
  const defines = {};
  if (chairMap) Object.assign(defines, {CHAIR_SHADOW:1, USE_UV1:1});
  if (cushion) defines.DAYLIGHT_CUSHION = 1;
  if (boardDelta) defines.BOARD_LIGHT = 1;
  if (exhibit) defines.EXHIBIT_LIGHT = 1;
  if (deskShadowUv) defines.DESK_SHADOW = 1;
  if (fixture) defines.FIXTURE = 1;
  if (keyboard) defines.KEY_SURFACE = 1;
  if (printMask) defines.KEY_INK = 1;
  return new T.ShaderMaterial({
    lights:true, side:T.DoubleSide, defines,
    transparent:!!printMask, depthWrite:!printMask, forceSinglePass:true,
    polygonOffset:!!printMask, polygonOffsetFactor:printMask ? -1 : 0,
    uniforms:{
      ...T.UniformsUtils.clone(T.UniformsLib.lights), base:{value:base},
      ...(fixture && {deskSource:{value:new T.Vector4(...fixture.desk)},stripSource:{value:new T.Vector4(...fixture.strip)}}),
      ...(deskShadowUv && {deskShadowUv:{value:new T.Vector4(...deskShadowUv)}}),
      shadowDepthRange:{value:shadowDepthRange}, chairMap:{value:chairMap},
      boardDelta:{value:boardDelta}, boardPower, keyboard:{value:keyboard}, printMask:{value:printMask}, inkColor:{value:inkColor},
    },
    vertexShader:T.ShaderLib.shadow.vertexShader
      .replace('void main()', `varying vec2 surfaceUv;
        #ifdef FIXTURE
          varying vec3 sourcePoint;
        #endif
        #ifdef EXHIBIT_LIGHT
          varying vec3 displayPos;
        #endif
        #ifdef CHAIR_SHADOW
          varying vec2 chairUv;
        #endif
        #ifdef KEY_SURFACE
          uniform vec4 keyboard;
        #endif
        void main()`)
      .replace('#include <begin_vertex>', `
        #ifdef FIXTURE
          sourcePoint = position;
        #endif
        #ifdef EXHIBIT_LIGHT
          displayPos = position;
        #endif
        #ifdef KEY_SURFACE
          surfaceUv = (position.xz - keyboard.xy) / keyboard.zw + 0.5;
        #else
          surfaceUv = uv;
        #endif
        #ifdef CHAIR_SHADOW
          chairUv = uv1;
        #endif
        #include <begin_vertex>`)
      .replace('#include <shadowmap_vertex>', `
        #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          vDirectionalShadowCoord[0] = directionalShadowMatrix[0] * worldPosition;
        #endif`),
    fragmentShader:shadowHeader + directionalVisibility + (chairMap ? softShadow : '') + `
      uniform sampler2D base;
      #ifdef FIXTURE
        uniform vec4 deskSource,stripSource;
        varying vec3 sourcePoint;
      #endif
      #ifdef EXHIBIT_LIGHT
        varying vec3 displayPos;
        uniform float boardPower;
      #endif
      varying vec2 surfaceUv;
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
      void main() {
         vec2 depthSlope = shadowDepthSlope();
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
        #ifdef EXHIBIT_LIGHT
          // The paper now occupies a different UV island. Follow the original
          // camera light curve on the physical noticeboard at the left of the desk.
          if (boardPower > 0. && displayPos.x < -0.84 && displayPos.z > 0.) {
            vec3 p=displayPos-vec3(-.974,1.45,.292);
            vec2 offset=vec2(max(abs(p.z)-.18,0.),p.y);
            float light=(1.-smoothstep(.02,.14,abs(p.x)))*(1.-smoothstep(.0,.68,length(offset)));
            lit += boardPower*light*vec3(1.,.61,.29)*(.18+lit);
            if (p.x>.09 && abs(p.y)<.004 && abs(p.z)<.205) lit+=boardPower*vec3(1.,.72,.41);
          }
        #endif
        #ifdef CHAIR_SHADOW
           vec3 shaded = mix(texture2D(chairMap, chairUv).rgb, lit, softShadowVisibility(depthSlope, 0., 0., 0., 0.));
        #elif defined(EXHIBIT_LIGHT)
           // A desk-local shadow must fade before the rear cabinet. The
           // cabinet has its own baked contact and strip illumination.
           float deskReach = smoothstep(-1.67,-.78,displayPos.z);
           vec3 shaded = lit * mix(1.,contactVisibility(depthSlope,surfaceUv),deskReach);
        #else
           vec3 shaded = lit * contactVisibility(depthSlope,surfaceUv);
        #endif
        #ifdef FIXTURE
          // Preserve the visible diffuser as the brightest object. The
          // footprint on opaque surfaces comes from the offline irradiance.
          vec3 shadeOffset=sourcePoint-deskSource.xyz;
          if (length(shadeOffset)<deskSource.w*1.14) {
            float lip=smoothstep(.22,.52,lit.r);
            shaded=mix(shaded*.66,vec3(1.,.915,.52),lip);
          }
          vec3 bar=abs(sourcePoint-stripSource.xyz);
          if (bar.x<stripSource.w*.501 && bar.y<.0038 && bar.z<.0013)
            shaded=mix(shaded,vec3(1.,.854,.48),.95);
        #endif
        gl_FragColor = vec4(shaded, alpha);` + colorOutput,
  });
}

// Author the swatches in sRGB. Only convert when building the shader, never per pixel.
function swatch(hex) {
  return 'vec3(' + new T.Color(hex).toArray().map(v=>v.toFixed(5)).join(',') + ')';
}

// The window plush is one skinned, vertex-painted mesh with no UVs. Its
// RoomLight colors already contain shading. Use chroma to identify the fabric
// instead of multiplying a second light into the baked result.
export function daylightFufuMaterial(keyDirection,sunset=false,nightCel=false,bakedNight=false) {
  const varyings = 'varying vec3 fabric, clothNormal;\n';
  return new T.ShaderMaterial({
    name:nightCel ? 'Fufu · 夜间布面分色' : sunset ? 'Fufu · 黄昏布面分色' : 'Fufu · 白天布面分色', vertexColors:true, side:T.DoubleSide,
    defines:nightCel ? {NIGHT_CEL:1,...(bakedNight && {BAKED_NIGHT:1})} : sunset ? {SUNSET_WINDOW:1} : {},
    // Wrap the backlight around the left side of the desk. Keep it fixed in
    // the room while the five bones move and the camera changes.
    uniforms:{windowFill:{value:keyDirection.clone().add(new T.Vector3(.15,.14,.77)).normalize()}},
    vertexShader:varyings + T.ShaderLib.shadow.vertexShader
      .replace('#include <beginnormal_vertex>', `
        #include <beginnormal_vertex>
        // Soften small folds along the bangs with one rounded crown normal.
        // Blend in bind space before skinning. Leave the tails independent.
        float crown = smoothstep(0.083, 0.12, position.y)
          * (1. - smoothstep(0.055, 0.064, abs(position.x)));
        if (color.g > 2.65 * color.r && crown > 0.) {
          vec3 guide = normalize(position - vec3(0., 0.12, 0.014));
          objectNormal = mix(objectNormal, guide, crown);
        }`)
      .replace('#include <project_vertex>', `
        fabric = color.rgb;
        clothNormal = inverseTransformDirection(transformedNormal, viewMatrix);
        #include <project_vertex>`),
    fragmentShader:varyings + `
      uniform vec3 windowFill;
      void main() {
        vec3 n = normalize(clothNormal);
        float light = dot(n, windowFill);
        float edge = max(0.036, 0.76 * fwidth(light));
        float mid = smoothstep(-0.21 - edge, -0.21 + edge, light);
        float sky = dot(n, normalize(windowFill + vec3(-0.16, 0.38, 0.)));
        float skyEdge = max(0.03, 0.76 * fwidth(sky));
        float lit = smoothstep(0.715 - skyEdge, 0.715 + skyEdge, sky);
        // Linear G/R ranges do not overlap, even in the baked shadows.
        // Keep the embroidery (eyes, blush, mouth and pink trim) intact.
        float dye = fabric.g / max(fabric.r, 0.001);
        vec3 low, base, high;
        if (dye > 2.65) {
          low = ${swatch(0x295578)};
          base = ${swatch(0x368d98)};
          high = ${swatch(0x85cdc9)};
        } else if (dye > 1.4) {
          low = ${swatch(0x2b3153)};
          base = ${swatch(0x48547a)};
          high = ${swatch(0x7f8fa9)};
        } else if (dye > 0.82) {
          low = ${swatch(0x6c6a90)};
          base = ${swatch(0xa2a2c1)};
          high = ${swatch(0xd8d3d7)};
        } else if (dye > 0.65) {
          low = ${swatch(0xaf8da5)};
          base = ${swatch(0xd7b0b9)};
          high = ${swatch(0xeccabd)};
          mid = smoothstep(-0.87 - edge, -0.87 + edge, light);
        } else {
          low = base = high = fabric;
        }
        #ifdef NIGHT_CEL
          if (dye > 2.65) {
            low=${swatch(0x142348)};
            base=${swatch(0x185b78)};
            high=${swatch(0x439399)};
          } else if (dye > .65) {
            low*=vec3(.47,.41,.67);
            base*=vec3(.83,.67,.76);
            high*=vec3(1.05,.81,.54);
          }
        #elif defined(SUNSET_WINDOW)
          if (dye > 2.65) {
            low = ${swatch(0x283451)};
            base = ${swatch(0x3a747a)};
            high = ${swatch(0x94b39b)};
          } else if (dye > 0.65) {
            low *= vec3(1.10,.57,.59);
            base *= vec3(1.18,.69,.50);
            high *= vec3(1.16,.83,.44);
          }
        #endif
        #ifdef BAKED_NIGHT
          low*=vec3(.33,.45,.44);
          base*=vec3(.41,.49,.46);
          high*=vec3(.59,.60,.48);
        #endif
        gl_FragColor = vec4(mix(mix(low, base, mid), high, lit), 1.);` + colorOutput,
  });
}

const illustratedDaylight = `
  #ifdef DAYLIGHT_CROWN
    varying vec3 crownN;
  #endif
  #ifdef DAYLIGHT_ILLUSTRATED
    float celStep(float center, float width, float value) {
      #ifdef DAYLIGHT_CEL
        width *= 0.24;
      #endif
      float feather = max(width, fwidth(value) * 0.85);
      return smoothstep(center - feather, center + feather, value);
    }

    vec3 palette(vec3 shadow, vec3 mid, vec3 lit, vec2 weights) {
      return mix(mix(shadow, mid, weights.x), lit, weights.y);
    }

    #ifdef DAYLIGHT_D2
      // Face and body share pigments. Their shapes still determine the light bands.
      vec3 skinPalette(vec2 weights) {
        #ifdef NIGHT_CEL
          return palette(${swatch(0x8e6591)}, ${swatch(0xd49594)}, ${swatch(0xffce9e)}, weights);
        #elif defined(SUNSET_WINDOW)
          // The room fill sets the rosy shade, the desk warms the midtone,
          // and direct window light is reserved for the lit band.
          vec3 shade = mix(${swatch(0xc06c6a)}, ambientColor, .20);
          vec3 peach = mix(${swatch(0xffc4a8)}, bounceColor, .10);
          vec3 sun = mix(${swatch(0xffd68e)}, windowColor, .38);
          return palette(shade, peach, sun, weights);
        #else
          return palette(${swatch(0xc397aa)}, ${swatch(0xeec5bf)}, ${swatch(0xffe1c5)}, weights);
        #endif
      }
    #endif

    #if defined(DAYLIGHT_D2) && (defined(CHARACTER_FACE) || defined(SHOULDER_SHADOW))
      // The upper neck and its base are split between the face and body meshes.
      float neckMask(vec3 p) {
        return (1. - smoothstep(0.041, 0.053, length(p.xz))) *
          smoothstep(1.288, 1.309, p.y) * (1. - smoothstep(1.372, 1.387, p.y));
      }
    #endif

    // Split reflected room light from direct window light. Use the masked
    // visibility and filtered collar/shoulder bands from the regular PMX pass.
    vec3 illustrate(vec3 shaded, vec3 paint, float facing, float visibility, float band, float grazing) {
      #ifdef NIGHT_CEL
        const float coverage = 0.89;
        vec3 faceN=normalize(worldN)*(gl_FrontFacing ? 1. : -1.);
        float windowN=dot(faceN,normalize(windowPos-worldP));
        float coldRim=celStep(.68,.16,grazing)*smoothstep(.02,.5,windowN);
        float screenSide=max(0.,dot(faceN,normalize(lampPositions[2]-worldP)));
      #elif defined(DAYLIGHT_CEL)
        const float coverage = 0.93;
      #else
        const float coverage = 0.69;
      #endif
      float reflected = facing + 0.24 * (visibility - 0.5);
      float rim = celStep(0.63, 0.16, grazing) * smoothstep(0.08, 0.54, facing) * visibility;
      #ifdef PMX_HAIR
        float strand = smoothstep(0.035, 0.40, paint.g);
        float sheen = 0.;
        #ifdef DAYLIGHT_CROWN
          float sky = dot(normalize(crownN), keyDirection);
          #ifdef CHARACTER_VOLUME
            // Follow individual locks while keeping a broad light over the head.
            const float lockWeight = 0.54;
          #else
            const float lockWeight = 0.21;
          #endif
          float flow = mix(sky, facing, lockWeight) + 0.13 * (strand - 0.5);
          #if defined(CHARACTER_VOLUME) && defined(DAYLIGHT_WINDOW)
            // Keep some turquoise on the backlit fringe as the sun drops.
            #ifdef SUNSET_WINDOW
              const float mid = -0.38;
            #else
              const float mid = -0.26;
            #endif
            vec2 weights = vec2(celStep(mid,.14,flow),celStep(.45,.16,flow)*visibility);
          #else
            vec2 weights = vec2(celStep(-0.23, 0.12, flow), celStep(0.45, 0.14, flow) * visibility);
          #endif
          // A broken arc of reflected sky follows the upper fringe.
          float x = bindPosition.x;
          float arc = bindPosition.y + 3.8*x*x - 1.531;
          float u = x + 0.52 * arc;
          float taper = 0.0036 + 0.0016 * sin(210.*u) - 0.001 * sin(390.*u);
          float glints = celStep(0.05, 0.28, cos(156.*u) + 0.54 * sin(555.*u));
          sheen = glints * (1. - celStep(taper, 0.002, abs(arc))) *
            (1. - smoothstep(0.061, 0.092, abs(x))) * smoothstep(0.02, 0.054, bindPosition.z) *
            smoothstep(-0.56, 0.22, flow);
        #else
          vec2 weights = vec2(celStep(-0.48, 0.18, facing), celStep(0.71, 0.18, band));
        #endif
        #ifdef DAYLIGHT_D2
          #ifdef NIGHT_CEL
            #if defined(DAYLIGHT_CROWN) && defined(CHARACTER_VOLUME)
              weights=vec2(celStep(.015,.22,flow),celStep(.725,.21,flow)*visibility);
            #elif defined(DAYLIGHT_CROWN)
              weights=vec2(celStep(.03,.17,flow),celStep(.73,.19,flow)*visibility);
            #else
              weights=vec2(celStep(-.13,.19,facing),celStep(.77,.15,facing)*visibility);
            #endif
            vec3 color = palette(${swatch(0x102550)}, ${swatch(0x0c647d)}, ${swatch(0x2da5a6)}, weights);
          #elif defined(SUNSET_WINDOW)
            vec3 color = palette(${swatch(0x203451)}, ${swatch(0x23888c)}, ${swatch(0xa7cfac)}, weights);
          #else
            vec3 color = palette(${swatch(0x174d78)}, ${swatch(0x209ba4)}, ${swatch(0x83dfd7)}, weights);
          #endif
          #ifdef DAYLIGHT_CROWN
            sheen *= 1. - smoothstep(0.036, 0.078, abs(x + 0.015));
          #endif
        #elif defined(DAYLIGHT_CEL)
          vec3 color = palette(${swatch(0x135c90)}, ${swatch(0x17b7bb)}, ${swatch(0x83f1df)}, weights);
        #else
          vec3 color = palette(${swatch(0x338ba0)}, ${swatch(0x51d2cb)}, ${swatch(0xbcfff0)}, weights);
        #endif
        color *= mix(0.39, 1.12, strand);
        #if defined(CHARACTER_VOLUME) && defined(DAYLIGHT_CROWN)
          color *= (0.84+0.24*smoothstep(-0.3,0.95,facing)) * (0.84+0.16*visibility);
        #endif
        #ifdef NIGHT_CEL
          color=mix(color,${swatch(0xffbd75)},.32*rim*max(0.,facing));
          color=mix(color,${swatch(0x60d4ef)},max(.47*sheen,.63*coldRim));
        #elif defined(SUNSET_WINDOW)
          #ifdef DAYLIGHT_CROWN
            // A last broad reflection above the bangs, anchored to the head.
            float glow = smoothstep(1.43,1.55,bindPosition.y) * smoothstep(-0.38,0.27,flow);
            color = mix(color, ${swatch(0xee8b6e)}, .31*glow);
          #endif
          color = mix(color, ${swatch(0xffbd78)}, max(0.42*sheen, 0.84*rim));
        #elif defined(DAYLIGHT_D2)
          color = mix(color, ${swatch(0x98eae3)}, max(0.48*sheen, 0.72*rim));
        #else
          color = mix(color, ${swatch(0xacfff1)}, max(0.68*sheen, 0.84*rim));
        #endif
        return mix(shaded, color, coverage);
      #elif defined(PMX_SCLERA)
        // Preserve the artist's blue-grey upper lid shadow on face_z2b.
        #ifdef NIGHT_CEL
          vec3 ivory = ${swatch(0xe3e9ef)};
        #elif defined(SUNSET_WINDOW)
          vec3 ivory = ${swatch(0xffefd9)};
        #else
          vec3 ivory = ${swatch(0xf4f7fc)};
        #endif
        return mix(shaded, paint * ivory, .80);
      #elif defined(PMX_SKIN)
        #ifdef DAYLIGHT_D2
          #ifdef CHARACTER_FACE
            // Keep the front of the chin on the cheek tone. Only the underside
            // crosses the curved jaw boundary, anchored in the head's bind pose.
            float side = abs(bindPosition.x);
            float jawY = 1.348 + side * (0.33 + 3.7 * side);
            float jaw = (1. - smoothstep(jawY - 0.002, jawY + 0.003, bindPosition.y)) *
              (1. - smoothstep(0.056, 0.081, side));
            float cheek = smoothstep(0.043, 0.077, side) * (1. - smoothstep(-0.90, -0.34, reflected));
            float fringe = smoothstep(1.411, 1.468, bindPosition.y) * (1. - visibility);
            float shade = max(0.49 * fringe, max(0.65 * cheek, 0.50 * jaw));
            vec2 weights = vec2(1. - shade, celStep(0.79, 0.24, band));
            #ifdef NIGHT_CEL
              // Preserve the authored nose/mouth fade without projecting the
              // hard PMX light threshold across the front of the face.
              weights.y=.68*smoothstep(.34,1.,band);
            #elif defined(SUNSET_WINDOW)
              // Keep a soft roll across the cheek as the head turns into the window.
              float windowSide = smoothstep(-.64, .36, reflected) * smoothstep(.49, .90, visibility);
              weights.y = .34 * windowSide + .35 * smoothstep(.42, .87, band);
            #endif
            vec3 color = skinPalette(weights);
            #ifdef NIGHT_CEL
              color+=vec3(.002,.033,.072)*screenSide*(1.-shade);
            #elif defined(SUNSET_WINDOW)
              // Keep the warm cheek below the eyelid as the head turns.
              vec2 cheekUV = (vec2(side, bindPosition.y) - vec2(.044, 1.408)) / vec2(.025, .020);
              float warmth = (1. - smoothstep(.04, 1., dot(cheekUV, cheekUV))) *
                smoothstep(.038, .066, bindPosition.z);
              color *= mix(vec3(1.), vec3(1., .93, .96), warmth);
            #endif
          #else
            vec2 weights = vec2(celStep(-0.43, 0.34, reflected), celStep(0.74, 0.18, band));
            #if defined(CHARACTER_VOLUME) && defined(SHOULDER_SHADOW)
              // Match the face under each key light while retaining occlusion
              // under the collar, sleeves and between the fingers.
              #ifdef NIGHT_CEL
                weights.y *= .64;
              #elif defined(SUNSET_WINDOW)
                // Keep reflected warmth on the arms when they turn away from the window.
                float reach = smoothstep(.47, .88, visibility);
                weights.x = mix(.44, 1., weights.x) * mix(.88, 1., reach);
                weights.y = max(weights.y, .50 * smoothstep(.03, .57, facing) * reach);
              #else
                weights.x = mix(.61, 1., weights.x);
              #endif
              vec3 color = skinPalette(weights);
            #elif defined(NIGHT_CEL)
              vec3 color = palette(${swatch(0x925a83)}, ${swatch(0xc98483)}, ${swatch(0xe7af87)}, weights);
            #elif defined(SUNSET_WINDOW)
              vec3 color = palette(${swatch(0xda8c80)}, ${swatch(0xfaba8b)}, ${swatch(0xffcf88)}, weights);
            #else
              vec3 color = palette(${swatch(0xc99eac)}, ${swatch(0xeec1b9)}, ${swatch(0xffe1c5)}, weights);
            #endif
          #endif
          #if defined(CHARACTER_FACE) || defined(SHOULDER_SHADOW)
            // The cast shadow follows the actual head; sky fill keeps it cool.
            float sky = smoothstep(-0.45, 0.21, facing);
            float sun = smoothstep(0.47, 0.77, visibility) * smoothstep(-0.14, 0.32, facing);
            #ifdef NIGHT_CEL
              vec3 neck = palette(${swatch(0x855177)}, ${swatch(0xbd7d86)}, ${swatch(0xe89d82)}, vec2(sky, sun));
            #elif defined(SUNSET_WINDOW)
              vec3 neck = palette(${swatch(0xa66971)}, ${swatch(0xd88678)}, ${swatch(0xf6b686)}, vec2(sky, sun));
            #else
              vec3 neck = palette(${swatch(0xb894ab)}, ${swatch(0xd6afb5)}, ${swatch(0xecc5bd)}, vec2(sky, sun));
            #endif
            color = mix(color, neck, neckMask(bindPosition));
          #endif
        #elif defined(CHARACTER_FACE)
          vec2 weights = vec2(celStep(-0.73, 0.26, reflected), celStep(0.74, 0.22, band));
          float fringe = smoothstep(1.411, 1.468, bindPosition.y);
          weights.x *= 1. - 0.47 * fringe * (1. - visibility);
          vec3 color = palette(${swatch(0xe7a7b4)}, ${swatch(0xffdaca)}, ${swatch(0xfff1da)}, weights);
        #else
          vec2 weights = vec2(celStep(-0.45, 0.20, reflected), celStep(0.68, 0.16, band));
          vec3 color = palette(${swatch(0xe6a9ad)}, ${swatch(0xffd6c2)}, ${swatch(0xfff0d4)}, weights);
        #endif
        // Preserve the authored expression, brows and the markings on the arm.
        float skin = smoothstep(0.36, 0.8, paint.r) * smoothstep(0.18, 0.65, paint.g);
        #if defined(SUNSET_WINDOW) && (defined(CHARACTER_FACE) || defined(SHOULDER_SHADOW))
          color = mix(color, ${swatch(0xffd692)}, .68 * rim);
        #else
          color = mix(color, ${swatch(0xfff2da)}, 0.7 * rim);
        #endif
        vec3 pigment = min(vec3(1.), paint / ${swatch(0xf8ebdb)});
        #if defined(CHARACTER_VOLUME) && defined(SHOULDER_SHADOW)
          pigment = mix(pigment, vec3(1.), .52 * skin * (1. - neckMask(bindPosition)));
        #endif
        return mix(shaded, color * pigment, coverage * skin);
      #elif defined(PMX_EYE)
        float blue = smoothstep(0.015, 0.19, paint.b - paint.r);
        vec3 iris = mix(${swatch(0x10306b)}, ${swatch(0x50e9f7)}, smoothstep(0.02, 0.58, paint.g));
        return mix(shaded, mix(paint, iris, blue), 0.82 * coverage);
      #elif defined(DAYLIGHT_FABRIC)
        vec2 weights = vec2(celStep(-0.30, 0.15, reflected), celStep(0.68, 0.16, band));
        #ifdef NIGHT_CEL
          vec3 dark = palette(${swatch(0x0d1028)}, ${swatch(0x20214b)}, ${swatch(0x4b4171)}, weights);
          vec3 white = palette(${swatch(0x464276)}, ${swatch(0x837eac)}, ${swatch(0xd6b5a4)}, weights);
          vec3 teal = palette(${swatch(0x123462)}, ${swatch(0x066581)}, ${swatch(0x26acb5)}, weights);
          white+=screenSide*vec3(.0,.033,.08);
        #elif defined(SUNSET_WINDOW)
          vec3 dark = palette(${swatch(0x18172f)}, ${swatch(0x48283e)}, ${swatch(0x85505e)}, weights);
          vec3 white = palette(${swatch(0xbb7e85)}, ${swatch(0xf1b699)}, ${swatch(0xffdc9c)}, weights);
          vec3 teal = palette(${swatch(0x225064)}, ${swatch(0x2c8690)}, ${swatch(0x78c0a4)}, weights);
        #elif defined(DAYLIGHT_D2)
          vec3 dark = palette(${swatch(0x171933)}, ${swatch(0x2e3257)}, ${swatch(0x52587d)}, weights);
          vec3 white = palette(${swatch(0x838ab2)}, ${swatch(0xc6c8df)}, ${swatch(0xf3e8d2)}, weights);
          vec3 teal = palette(${swatch(0x185b8a)}, ${swatch(0x19a5b2)}, ${swatch(0x58d7ce)}, weights);
        #else
          vec3 dark = palette(${swatch(0x141432)}, ${swatch(0x292855)}, ${swatch(0x545889)}, weights);
          #ifdef DAYLIGHT_CEL
            vec3 white = palette(${swatch(0x9795c8)}, ${swatch(0xe7e8fc)}, ${swatch(0xfff9df)}, weights);
          #else
            vec3 white = palette(${swatch(0xbbc3df)}, ${swatch(0xf3f4ff)}, ${swatch(0xfffcec)}, weights);
          #endif
          vec3 teal = palette(${swatch(0x155f9a)}, ${swatch(0x10b8c9)}, ${swatch(0x63eee0)}, weights);
        #endif
        vec3 pink = palette(${swatch(0x9b124b)}, ${swatch(0xef206e)}, ${swatch(0xff8ead)}, weights);
        // PMX shares one atlas between the shirt, sleeves and accessories.
        float neutral = 1. - smoothstep(0.04, 0.14, abs(paint.r - paint.g));
        float cyan = smoothstep(0.04, 0.19, min(paint.b,paint.g) - paint.r);
        float red = smoothstep(0.16, 0.43, paint.r - paint.g);
        vec3 color = mix(dark * mix(0.38,1.,smoothstep(0.,0.034,paint.b)), white, smoothstep(0.11, 0.58, paint.r));
        color = mix(mix(color, teal, cyan), pink, red);
        #ifdef NIGHT_CEL
          // Dark sleeve fabric should not turn beige at grazing angles.
          float reflectance=smoothstep(.055,.48,paint.r);
          color=mix(color,${swatch(0x719eea)},mix(.08,.31,reflectance)*coldRim);
          color=mix(color,${swatch(0xffcd93)},mix(.042,.43,reflectance)*rim);
        #else
          color = mix(color, ${swatch(0xffdec0)}, 0.54 * rim);
        #endif
        return mix(shaded, color, coverage * max(neutral, max(cyan, red)));
      #else
        return shaded;
      #endif
    }
  #endif
`;

const characterFragment = shadowHeader + directionalVisibility + softShadow + `
  varying vec2 authorUv;
  varying vec3 worldN;
  varying vec3 worldP;
  uniform sampler2D baseMap, shadeMap, biasMap, sphereMap, toonMap, ramp;
  uniform vec3 keyDirection, keyColor, bouncePos, bounceColor, lampPositions[5], lampColors[5], lampAxes[5];
  uniform vec3 windowPos, windowColor;
  uniform vec3 ambientColor, skinBounceColor;
  uniform float sphereMode, hasShade, alpha, shadeLift;
  #if defined(CHARACTER_FACE) || defined(SHIRT_FRONT) || defined(SHOULDER_SHADOW) || defined(DAYLIGHT_CROWN)
    varying vec3 bindPosition;
  #endif
  #ifdef CHARACTER_FACE
    uniform float faceShadowFade;
  #endif
  ${illustratedDaylight}
  #ifdef DAYLIGHT_CHARACTER
    // Each surface shares the window direction, with broader transitions on skin.
    float daylightBand(float light, float mid, float bright, float edge, float midValue) {
      #ifdef DAYLIGHT_COLOR_BANDS
        edge *= 0.57;
      #endif
      float w = max(edge, 1.5 * fwidth(light));
      return midValue * smoothstep(mid - w, mid + w, light) +
        (1. - midValue) * smoothstep(bright - w, bright + w, light);
    }
  #endif
  #ifdef DAYLIGHT_MIDTONE
    const vec3 luminanceWeights = vec3(0.2126, 0.7152, 0.0722);
    vec3 liftCharacterMidtone(vec3 rgb) {
      float luma = dot(rgb, luminanceWeights);
      float lift = smoothstep(0.045, 0.24, luma) * (1. - smoothstep(0.39, 0.83, luma));
      return rgb * (1. + 0.076 * lift / max(luma, 0.001));
    }
  #endif
  #if defined(DAYLIGHT_COLOR_BANDS) && !defined(PMX_EYE)
    vec3 colorCharacterBands(vec3 rgb, float band, float facing, float visibility) {
      #ifdef PMX_SKIN
        vec3 shadow = vec3(0.946, 0.991, 1.108);
        vec3 mid = vec3(1.018, 0.999, 0.993);
        vec3 lit = vec3(1.083, 1.017, 0.887);
        vec3 gain = vec3(0.968, 1.008, 1.033);
        const vec2 bounceEdge = vec2(-0.76, -0.61);
      #elif defined(PMX_HAIR)
        vec3 shadow = vec3(0.82, 1.005, 1.14);
        vec3 mid = vec3(0.83, 1.137, 0.96);
        vec3 lit = vec3(1.015, 1.083, 1.058);
        vec3 gain = vec3(0.950, 1.025, 1.041);
        const vec2 bounceEdge = vec2(-0.55, -0.42);
      #else
        vec3 shadow = vec3(0.84, 0.95, 1.17);
        vec3 mid = vec3(0.992, 1.01, 1.029);
        vec3 lit = vec3(1.094, 1.024, 0.898);
        vec3 gain = vec3(0.931, 1.009, 1.042);
        const vec2 bounceEdge = vec2(-0.32, -0.18);
      #endif
      // Reflected daylight can form a middle tone even where direct window light is occluded.
      float indirectFacing = facing + 0.14 * (visibility - 0.5);
      float indirectWidth = fwidth(indirectFacing) * 0.5;
      float reflected = smoothstep(bounceEdge.x - indirectWidth, bounceEdge.y + indirectWidth, indirectFacing);
      float edge = max(0.065, fwidth(band));
      float middleWeight = max(reflected, smoothstep(0.26 - edge, 0.26 + edge, band));
      float key = smoothstep(0.76 - edge, 0.76 + edge, band);
      vec3 tint = mix(mix(shadow, mid, middleWeight), lit, key);
      vec3 colored = rgb * tint;
      // Keep the common midtone lift, then trade a little brightness between bands.
      float lumaMatch = dot(rgb, luminanceWeights) / max(dot(colored, luminanceWeights), 0.001);
      return colored * (lumaMatch * mix(mix(gain.x, gain.y, middleWeight), gain.z, key));
    }
  #endif
  void main() {
    vec2 depthSlope = shadowDepthSlope();
    float tieContact = 0.;
    float collarWeight = 0.;
    #ifdef SHIRT_FRONT
      // Use bind-space garment coordinates so the two treatments follow the cloth.
      tieContact = (1. - smoothstep(0.075, 0.135, abs(bindPosition.x))) *
        smoothstep(0.014, 0.067, bindPosition.z) *
        smoothstep(0.96, 1.015, bindPosition.y) *
        (1. - smoothstep(1.275, 1.328, bindPosition.y));
      collarWeight = smoothstep(1.282, 1.307, bindPosition.y) *
        (1. - smoothstep(0.062, 0.099, abs(bindPosition.x))) *
        smoothstep(-0.02, 0.012, bindPosition.z);
      float collarEdgeWidth = max(0.0027, 0.75 * fwidth(bindPosition.y));
    #endif
    vec4 base = texture2D(baseMap, authorUv);
    vec3 n = normalize(worldN) * (gl_FrontFacing ? 1. : -1.);
    float bias = (texture2D(biasMap, authorUv).r * 2. - 1.) * hasShade;
    float facingKey = dot(n, keyDirection);
    float light = facingKey + 0.48 * bias;
    // Preserve the authored ramp, but integrate its sharp step over the screen pixel.
    float lightFootprint = max(mix(0.022, 0.13, collarWeight), fwidth(light) * 1.5);
    float opacity = base.a * alpha;
    if (opacity < 0.045) discard;
    #ifdef PMX_ALPHA_CUTOUT
      // Covered trim texels are opaque. Writing the mask to the canvas alpha
      // would brighten their straight RGB when the canvas is composited or exported.
      opacity = 1.;
    #endif
    vec3 vNormal = mat3(viewMatrix) * n;
    vec3 sphere = texture2D(sphereMap, vec2(vNormal.x, -vNormal.y) * 0.5 + 0.5).rgb;
    vec3 lit = base.rgb;
    vec3 shade = mix(base.rgb * texture2D(toonMap, vec2(0.5, 0.97)).rgb, texture2D(shadeMap, authorUv).rgb, hasShade);
    if (sphereMode > 0.5 && sphereMode < 1.5) {
      lit *= sphere; shade *= sphere;
    }
    shade = mix(shade, lit, shadeLift);
    #if defined(DAYLIGHT_CHARACTER) && defined(PMX_SKIN)
      // Cooler reflected sky in the shade, over the original skin pigment.
      shade = mix(shade, lit, 0.14) * vec3(0.970, 1.012, 1.064);
    #endif
    float rampLod = log2(lightFootprint * float(textureSize(ramp, 0).x));
    float band = textureLod(ramp, vec2(clamp(light, 0., 1.), 0.5), rampLod).r;
    #if defined(DAYLIGHT_CHARACTER)
      #ifdef CHARACTER_FACE
        band = daylightBand(facingKey + 0.16 * bias, -0.17, 0.48, 0.135, 0.59);
      #elif defined(PMX_SKIN)
        band = daylightBand(facingKey + 0.21 * bias, -0.02, 0.44, 0.075, 0.53);
      #elif defined(PMX_HAIR)
        band = daylightBand(facingKey + 0.31 * bias, 0.08, 0.54, 0.052, 0.42);
      #elif !defined(PMX_EYE)
        band = daylightBand(facingKey + 0.35 * bias, 0.06, 0.44, max(0.035, 0.65 * lightFootprint), 0.48);
      #endif
    #elif defined(DAYLIGHT_WINDOW) && defined(PMX_SKIN)
      // The window covers a wide angle. Keep the authored colour band with a broader edge.
      float skyWrap = smoothstep(-0.70, 0.72, facingKey + 0.18 * bias);
      band = mix(skyWrap, band, 0.28);
    #endif
    #if defined(PMX_HAIR) && !defined(DAYLIGHT_CHARACTER)
      band = mix(band, smoothstep(-0.16, 0.59, light), 0.42);
    #endif
    float shoulderWeight = 0.;
    float armholeWeight = 0.;
    #ifdef SHOULDER_SHADOW
      shoulderWeight = smoothstep(0.067, 0.093, bindPosition.x) *
        (1. - smoothstep(0.155, 0.190, bindPosition.x)) *
        smoothstep(1.223, 1.246, bindPosition.y) *
        (1. - smoothstep(1.297, 1.325, bindPosition.y)) *
        smoothstep(0.008, 0.024, bindPosition.z);
      armholeWeight = smoothstep(0.060, 0.071, bindPosition.x) *
        (1. - smoothstep(0.099, 0.125, bindPosition.x)) *
        smoothstep(1.217, 1.237, bindPosition.y) *
        (1. - smoothstep(1.310, 1.323, bindPosition.y)) *
        smoothstep(-0.024, -0.005, bindPosition.z);
    #endif
    float visibility = softShadowVisibility(depthSlope, tieContact, collarWeight, shoulderWeight, armholeWeight);
    #ifdef SHIRT_FRONT
      // The rolled inner edge sits close to the neck. Attenuate grazing key
      // light entering that gap without shifting the shadow on the outer flap.
      float neckDistance = length(bindPosition.xz - vec2(0., 0.003));
      float neckContact = collarWeight * smoothstep(1.304, 1.319, bindPosition.y) *
        (1. - smoothstep(0.042, 0.054, neckDistance));
      float grazingLight = 1. - smoothstep(0.70, 0.82, facingKey);
      visibility *= 1. - 0.78 * neckContact * grazingLight;
    #endif
    #if defined(DAYLIGHT_WINDOW) && defined(PMX_SKIN)
      float shadowStrength = 0.58;
      #ifdef CHARACTER_FACE
        float fringe = smoothstep(1.405, 1.480, bindPosition.y);
        #ifdef DAYLIGHT_CHARACTER
          shadowStrength = mix(0.42, 0.83, fringe);
        #else
          shadowStrength = mix(0.42, 0.73, fringe);
        #endif
      #endif
      #if defined(DAYLIGHT_D2) && (defined(CHARACTER_FACE) || defined(SHOULDER_SHADOW))
        shadowStrength = mix(shadowStrength, 0.64, neckMask(bindPosition));
      #endif
      visibility = mix(1., visibility, shadowStrength);
    #endif
    #ifdef CHARACTER_FACE
      #ifndef DAYLIGHT_WINDOW
        // Keep the eyes and expression readable under moving bangs.
        visibility = mix(visibility, 1., 0.25);
      #endif
      // The original nose and mouth mask follows the skinned face in bind space.
      float mouthAndNose = (1. - smoothstep(.045, .065, abs(bindPosition.x))) *
        smoothstep(1.347, 1.365, bindPosition.y) * (1. - smoothstep(1.409, 1.419, bindPosition.y)) *
        smoothstep(.052, .073, bindPosition.z);
      #ifdef DAYLIGHT_WINDOW
        mouthAndNose *= 0.56;
      #endif
      visibility = mix(visibility, 1., mouthAndNose * faceShadowFade);
    #endif
    band *= visibility;
    #ifdef SHIRT_FRONT
      // Give the collar flap one toon edge in garment space. Let the key
      // direction move it slightly and keep stronger projected shadows.
      float across = abs(bindPosition.x);
      float flapWeight = smoothstep(1.292, 1.302, bindPosition.y) *
        (1. - smoothstep(1.316, 1.326, bindPosition.y)) *
        smoothstep(0.006, 0.016, across) *
        (1. - smoothstep(0.055, 0.071, across)) *
        smoothstep(0.024, 0.036, bindPosition.z);
      float edgeHeight = 1.3055 + 0.18 * max(0., 0.048 - across) + 0.0025 * (facingKey - 0.30);
      float flapBand = 1. - smoothstep(edgeHeight - collarEdgeWidth, edgeHeight + collarEdgeWidth, bindPosition.y);
      float grazingWeight = 1. - smoothstep(0.50, 0.72, facingKey);
      float castLight = smoothstep(0.08, 0.43, visibility);
      band = mix(band, min(flapBand, castLight), flapWeight * grazingWeight);
    #endif
    vec3 fill = vec3(0.);
    for (int i=0; i<5; ++i) {
      vec3 delta = lampPositions[i] - worldP;
      float dist2 = max(dot(delta,delta), 0.025);
      vec3 toLamp = normalize(delta);
      float facing = max(dot(toLamp, lampAxes[i]), 0.);
      fill += lampColors[i] * max(dot(n, toLamp), 0.) * facing / (0.14 + dist2);
    }
    vec3 toDesk = bouncePos - worldP;
    vec3 pigment = mix(shade, lit, band);
    vec3 irradiance = ambientColor + band * keyColor * (0.62 + 0.38 * max(facingKey, 0.));
    #ifdef DAYLIGHT_WINDOW
      // The broad room reflection is independent of direct window occlusion.
      float roomFacing = smoothstep(-0.54, 0.71, dot(n, normalize(toDesk)));
      irradiance += bounceColor * mix(0.24, 1., roomFacing);
      #if defined(DAYLIGHT_CHARACTER) && defined(CHARACTER_FACE)
        // A soft reflected-light floor keeps the expression readable when the head dips.
        irradiance += vec3(0.052, 0.055, 0.059) * (1. - 0.45 * band);
      #endif
    #else
      // The night desk lamp leaves a smaller warm pool near the keyboard.
      fill += bounceColor * max(dot(n, normalize(toDesk)), 0.) / (0.09 + dot(toDesk,toDesk));
    #endif
    irradiance += fill * mix(0.55, 1., visibility);
    #ifdef PMX_SKIN
      // Skin scatters the desk's warm bounce into the shadow transition.
      float wrap = 0.5 + 0.5 * dot(n, normalize(toDesk));
      irradiance += skinBounceColor * wrap / (0.8 + dot(toDesk,toDesk));
    #endif
    #ifdef PMX_EYE
      irradiance += vec3(0.12, 0.14, 0.15);
    #endif
    #ifdef PMX_HAIR
      // Indigo window light grazes the outer strands and lifts the shaded crown.
      float windowFace = max(dot(n, normalize(windowPos - worldP)), 0.);
      float grazing = 1. - abs(dot(n, normalize(cameraPosition - worldP)));
      #ifdef DAYLIGHT_CHARACTER
        pigment = mix(pigment, lit, 0.10 * (1. - band));
        float rim = smoothstep(0.46, 0.87, grazing) * smoothstep(0.14, 0.57, windowFace);
        irradiance += windowColor * (0.025 * windowFace + 0.15 * rim);
      #else
        pigment = mix(pigment, lit, 0.25 * (1. - band));
        irradiance += windowColor * windowFace * (0.06 + 0.22 * grazing * grazing);
      #endif
    #endif
    vec3 surface = pigment * irradiance;
    if (sphereMode > 1.5) {
      // Preserve the PMX highlight pattern; let it appear on the light-facing strands.
      #if defined(DAYLIGHT_CHARACTER) && defined(PMX_HAIR)
        surface += sphere * smoothstep(0.29, 0.84, facingKey) * visibility * keyColor * 0.36;
      #else
        surface += sphere * smoothstep(0.18, 0.84, facingKey) * visibility * keyColor * 0.60;
      #endif
    }
    #ifdef DAYLIGHT_MIDTONE
      surface = liftCharacterMidtone(surface);
      #if defined(DAYLIGHT_COLOR_BANDS) && !defined(PMX_EYE)
        surface = colorCharacterBands(surface, band, facingKey, visibility);
      #endif
    #endif
    #ifdef DAYLIGHT_ILLUSTRATED
      surface = illustrate(surface, base.rgb, facingKey, visibility, band,
        1. - abs(dot(n, normalize(cameraPosition - worldP))));
    #endif
    #if defined(DAYLIGHT_D2) && defined(PMX_SKIN)
      // A small warm reflection on downward-facing skin above the desk.
      float desk = smoothstep(0.57, 0.92, wrap) * smoothstep(0.1, 0.7, -n.y);
      surface += base.rgb * vec3(0.027, 0.010, 0.004) * desk * (1. - band);
    #endif
    #ifdef BAKED_NIGHT
      // Balance the reflected light separately for each material. Cool edges
      // remain visible while front-facing cloth falls away from the face.
      #if defined(PMX_HAIR)
        float edgeLight=smoothstep(.68,.91,grazing)*smoothstep(.08,.58,windowFace);
        surface*=mix(vec3(.345,.43,.47),vec3(.66,.77,.84),edgeLight);
      #elif defined(CHARACTER_VOLUME) && (defined(CHARACTER_FACE) || defined(SHOULDER_SHADOW))
        // Restore warm skin without lifting the shadow under the jaw or the ink.
        float skinLight = smoothstep(.36,.8,base.r)*smoothstep(.18,.65,base.g);
        #ifdef SHOULDER_SHADOW
          // Preserve the covered forearm under the translucent sleeve. Measure
          // along the arm in bind space so the mask follows every gesture.
          vec2 arm = vec2(abs(bindPosition.x),bindPosition.y) - vec2(.094,1.272);
          float along = dot(arm,vec2(.81,-.59));
          float covered = smoothstep(.08,.115,along)*(1. - smoothstep(.41,.443,along));
          skinLight *= 1. - covered*smoothstep(.04,.075,arm.x);
          const vec3 keySkin = vec3(.803,.928,1.034);
        #else
          const vec3 keySkin = vec3(.826,.890,.952);
        #endif
        vec3 warmSkin = mix(vec3(.603,.641,.745),keySkin,skinLight);
        float neckLight = smoothstep(.47,.77,visibility)*smoothstep(-.14,.32,facingKey);
        vec3 neckSkin = mix(vec3(.39,.494,.51),vec3(.82,.88,.96),neckLight);
        surface*=mix(warmSkin,neckSkin,neckMask(bindPosition));
      #elif defined(CHARACTER_VOLUME) && defined(PMX_SKIN)
        surface*=vec3(.545,.582,.708);
      #elif defined(CHARACTER_FACE)
        surface*=vec3(.458,.53,.64);
      #elif defined(PMX_SKIN)
        surface*=vec3(.38,.44,.56);
      #elif defined(PMX_EYE) || defined(PMX_SCLERA)
        surface*=vec3(.72,.79,.86);
      #elif defined(DAYLIGHT_FABRIC)
        surface*=mix(vec3(.26,.34,.42),vec3(.395,.465,.55),band);
        #ifdef CHARACTER_VOLUME
          // Return a little more light from the pale shirt than the sleeves.
          float cotton=smoothstep(.11,.58,base.r)*(1.-smoothstep(.04,.14,abs(base.r-base.g)));
          float teal=smoothstep(.04,.19,min(base.g,base.b)-base.r);
          surface*=mix(1.11,1.43,cotton)+.11*teal;
          #ifdef SHIRT_FRONT
            // The warm front panel should still turn into blue-grey at the sides.
            surface*=mix(vec3(1.),vec3(1.58,1.57,1.39),cotton*smoothstep(.32,.87,band));
          #elif defined(NIGHT_TIE)
            surface*=mix(vec3(1.),vec3(2.5,1.055,.812),teal*band);
          #endif
        #endif
      #else
        surface*=vec3(.52,.58,.65);
      #endif
    #endif
    gl_FragColor = vec4(surface, opacity);
    #include <colorspace_fragment>
    #ifdef SHOULDER_PRINT
      // The solid red stroke in v4_tr has alpha 161/255. Preserve its original
      // display colour, and use the softer texels as coverage over the skin.
      const float stroke = 161. / 255.;
      gl_FragColor.rgb /= max(stroke, opacity);
      gl_FragColor.a = min(1., opacity / stroke);
    #endif
  }`;

const nightMaterialDefines = {
  'hair_shd.png': {PMX_HAIR:1},
  'body_shd.png': {PMX_SKIN:1},
  'eye_shd.png': {PMX_EYE:1},
};

export function characterMaterial(spec, maps, lighting, {
  faceShadowFade, daylight, daylightCharacter, sunset=false, nightCel=false, bakedNight=false,
  characterVolume=false, characterLook, crown, sclera=false, shoulderPrint=false, tie=false,
  softenShirtShadow, refineShoulderShadow, alphaCutout,
}) {
  const transparent = shoulderPrint || (!alphaCutout && spec.alpha < 0.98);
  const windowCel = daylightCharacter && characterLook === 'd2';
  const cel = windowCel || (daylightCharacter && characterLook === 'cel');
  const illustrated = cel || (daylightCharacter && characterLook === 'clear');
  const colorBands = daylightCharacter && characterLook === 'bands';
  const midtone = colorBands || (daylightCharacter && characterLook === 'midtone');
  const material = new T.ShaderMaterial({
    defines:{...(sclera ? {PMX_SCLERA:1} : nightMaterialDefines[spec.shd]),
      ...(faceShadowFade && {CHARACTER_FACE:1}), ...(shoulderPrint && {SHOULDER_PRINT:1}),
      ...(daylight && {DAYLIGHT_WINDOW:1}),
      ...(sunset && {SUNSET_WINDOW:1}),
      ...(nightCel && {NIGHT_CEL:1}),
      ...(bakedNight && {BAKED_NIGHT:1}),
      ...(bakedNight && tie && {NIGHT_TIE:1}),
      ...(characterVolume && {CHARACTER_VOLUME:1}),
      ...(daylightCharacter && {DAYLIGHT_CHARACTER:1}),
      ...(illustrated && {DAYLIGHT_ILLUSTRATED:1}),
      ...(cel && {DAYLIGHT_CEL:1}), ...(windowCel && {DAYLIGHT_D2:1}),
      ...(illustrated && crown && {DAYLIGHT_CROWN:1}),
      ...(illustrated && spec.shd === 'clo_shd.png' && {DAYLIGHT_FABRIC:1}),
      ...(midtone && {DAYLIGHT_MIDTONE:1}), ...(colorBands && {DAYLIGHT_COLOR_BANDS:1}),
      ...(softenShirtShadow && {SHIRT_FRONT:1}), ...(refineShoulderShadow && {SHOULDER_SHADOW:1}),
      ...(alphaCutout && {PMX_ALPHA_CUTOUT:1})},
    lights:true, side:spec.double ? T.DoubleSide : T.FrontSide,
    transparent, depthWrite:!transparent,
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

export function edgeMaterial(spec, crownInk=false) {
  const ink=crownInk ? new T.Color(0x0b324a) : new T.Color().fromArray(spec.edgeColor).convertSRGBToLinear();
  return new T.ShaderMaterial({
    side:T.BackSide, uniforms:{edge:{value:spec.edge * 0.00165 * (crownInk ? .83 : 1)}, ink:{value:ink}},
    vertexShader:vertex.replace('varying vec2 authorUv;', 'uniform float edge; varying vec2 authorUv;')
      .replace('#include <project_vertex>', `
        #include <project_vertex>
        gl_Position.xy += projectionMatrix[1][1] * edge * transformedNormal.xy / max(length(transformedNormal), 0.0001);`),
    fragmentShader:'uniform vec3 ink; void main(){gl_FragColor=vec4(ink,1.);' + colorOutput,
  });
}

