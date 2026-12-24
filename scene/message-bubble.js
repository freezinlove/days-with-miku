import { Vector3 } from 'three';

// The screen is nearly edge-on. Use its right edge in UV space, not the
// right edge of its world bounding box (which can be behind the camera).
function monitorPoint(mesh) {
  const { position, uv } = mesh.geometry.attributes;
  let top = 0, bottom = 0;
  for (let i = 1; i < uv.count; i++) {
    if (uv.getX(i)+uv.getY(i) > uv.getX(top)+uv.getY(top)) top = i;
    if (uv.getX(i)-uv.getY(i) > uv.getX(bottom)-uv.getY(bottom)) bottom = i;
  }
  return new Vector3().fromBufferAttribute(position, top)
    .lerp(new Vector3().fromBufferAttribute(position, bottom), .25);
}

const shape = 'M32 49C32 26 51 18 81 18S132 28 132 50C132 73 111 82 78 81Q72 81 66 80Q55 92 38 91Q48 83 48 75Q32 67 32 49Z';
const star = 'M0-13Q1-2 10 0Q1 2 0 13Q-1 2-10 0Q-1-2 0-13';
const duration = 1650;

function artwork() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('aria-hidden','true');
  svg.setAttribute('viewBox','0 0 164 110');
  svg.classList.add('message-bubble');
  svg.style.cssText = 'position:absolute;visibility:hidden;left:0;top:0;pointer-events:none;overflow:visible;will-change:transform,opacity;filter:drop-shadow(0 3px 4px #1535484d)';
  svg.innerHTML = `
    <g style="transform-origin:center" stroke-linejoin="round" stroke-linecap="round">
      <path d="${shape}" fill="#48bbae" stroke="#fff8dc" stroke-width="4" transform="translate(1 4)"/>
      <path d="${shape}" fill="#fffbeb" stroke="#61cdbf" stroke-width="2.5"/>
      <path d="M43 41Q47 30 65 28" fill="none" stroke="white" stroke-width="5"/>
      <g fill="#238d87">
        <circle cx="61" cy="50" r="6"/><circle cx="82" cy="50" r="6"/><circle cx="103" cy="50" r="6"/>
      </g>
      <path d="M5 62L23 57M12 74L27 66" fill="none" stroke="#fff5c5" stroke-width="3"/>
      <g stroke="#fffbea" stroke-width="1.8">
        <g transform="translate(22 28)"><path fill="#ffcf60" d="${star}"/></g>
        <g transform="translate(137 17) scale(.78)"><path fill="#90f9ed" d="${star}"/></g>
        <g transform="translate(144 75) scale(.58)"><path fill="#ffda78" d="${star}"/></g>
      </g>
      <circle cx="36" cy="12" r="2.6" fill="#fff6d9"/>
      <circle cx="154" cy="61" r="2.8" fill="#9dfbee"/>
    </g>`;
  return svg;
}

// The desktop paints one still under its loading cover, outside the player's clock.
export function warmMessageBubble(canvas) {
  const sample = artwork();
  sample.style.width = 'min(14.5vw, 24vh)';
  sample.style.visibility = 'visible';
  canvas.after(sample);
  return sample;
}

// Screen-space presentation shared by the room and the animation rehearsal.
// The stage supplies the camera and its existing clock, including pauses.
export function messageBubble(canvas, monitor, camera, head, expandedFrame) {
  const anchor = monitor && monitorPoint(monitor);
  const travelMs = (expandedFrame-1)*1250/30;
  let svg, age, animations;
  function clear() {
    if (!svg) return;
    for (const animation of animations) animation.cancel();
    svg.remove();
    svg = animations = undefined;
  }
  function pop() {
    clear();
    if (document.hidden) return;
    svg = artwork();
    canvas.after(svg);
    age = 0;
    animations = [];
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    function animate(element, frames, delay, ms) {
      const animation = element.animate(frames, { delay, duration:ms, fill:'both', easing:'ease-out' });
      animation.pause();
      animations.push(animation);
    }
    // Scale the artwork inside the shadow so the blur radius stays constant
    // through the pop, instead of rasterizing a different blur at every scale.
    animate(svg.firstElementChild, [
      { transform:'scale(.06) rotate(-18deg)', opacity:0 },
      { transform:'scale(1.13,.84) rotate(-12deg)', opacity:1, offset:.15 },
      { transform:'scale(.95,1.08) rotate(-4deg)', offset:.23 },
      { transform:'scale(1) rotate(-7deg)', offset:.32 },
      { transform:'translateY(-4%) rotate(-5deg)', opacity:1, offset:.72 },
      { transform:'translateY(-26%) scale(.62) rotate(-9deg)', opacity:0 },
    ], 0, duration);
    svg.querySelectorAll('g[fill] circle').forEach((dot,i) => {
      animate(dot, [{transform:'none'}, {transform:'translateY(-9px)'}, {transform:'none'}], 405+i*105, 430);
    });
    svg.querySelectorAll('g[stroke] path').forEach((spark,i) => {
      spark.style.transformOrigin = 'center';
      spark.style.transformBox = 'fill-box';
      animate(spark, [{scale:'0',opacity:0},{scale:'1.2',opacity:1,offset:.28},{scale:'0',opacity:0}], 220+i*75, 850);
    });
  }
  function tick(dt) {
    if (svg && (age += dt*1000) >= duration) clear();
  }
  function place() {
    if (!svg) return;
    const area = canvas.parentElement.getBoundingClientRect(), rect = canvas.getBoundingClientRect();
    const w = area.width, h = area.height;
    const size = Math.min(w*.145, h*.24);
    const point = anchor?.clone().applyMatrix4(monitor.matrixWorld).project(camera);
    const x = point && point.z <= 1 ? rect.left-area.left + (point.x+1)*rect.width/2 : 0;
    const fromX = Math.max(0, Math.min(x, w*.32));
    const fromY = fromX ? rect.top-area.top + (1-point.y)*rect.height/2 : h*.36;
    const face = head();
    const toX = face ? Math.max(size*.57, Math.min(w*.44, face.x-area.left-face.r*1.12-size*.42)) : w*.44;
    const toY = Math.max(size*.56, h*.22);
    const t = animations.length ? Math.min(1,age/travelMs) : 1;
    // Let the first few frames unfold at the monitor before crossing the room.
    const p = t*t*(3-2*t);
    const left = fromX+(toX-fromX)*p-size/2;
    const top = fromY+(toY-fromY)*p-size*55/164-Math.sin(p*Math.PI)*size*.16;
    svg.style.visibility = 'visible';
    svg.style.width = size+'px';
    svg.style.translate = left+'px '+top+'px';
    for (const animation of animations) animation.currentTime = age;
  }
  return { pop, tick, place, clear, get visible() { return !!svg; } };
}
