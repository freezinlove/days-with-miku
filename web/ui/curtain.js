// Screen-space masks. The scene clock drives the eyelids; ribbons start
// immediately on restore and never wait for a network round trip.
import { nextFrameAt } from '../../scene/frame-pacing.js';

const ease = v => v <= 0 ? 0 : v >= 1 ? 1 : v*v*(3-2*v);
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
export const ribbonMs = 1900;
const frameBudget = 1000/60;

export function createCurtain(dialog, setCovered = () => {}) {
  const canvas = dialog.querySelector('canvas');
  const failure = dialog.querySelector('.resume-error'), retry = failure.querySelector('button');
  const shade = canvas.getContext('2d');
  const aperture=document.createElement("canvas");
  aperture.width=800;aperture.height=450;
  const ctx=aperture.getContext("2d");
  const drawBlink=time=>{
    const p=time<1.48 ? .34*ease((time-.12)/1.23) : time<2.05 ? .34*(1-ease((time-1.48)/.43)) : 1-Math.pow(1-ease((time-2.05)/2.15),1.42);
    if(p>=1)return;
    ctx.clearRect(0,0,800,450);
    ctx.fillStyle="#03050a";ctx.fillRect(0,0,800,450);
    if(p>.0001){
      ctx.save();
      ctx.globalCompositeOperation="destination-out";
      ctx.globalAlpha=ease(p/.22)*(.89+.11*ease((p-.26)/.52));
      ctx.filter="blur("+(56*(.53-.23*p))+"px)";
      const y=177+p*32,top=211*p+111*Math.pow(p,3),bot=194*p+142*Math.pow(p,3);
      const right=426+400*Math.sqrt(p)+213*p*p,left=404-401*Math.sqrt(p)-213*p*p;
      ctx.beginPath();ctx.moveTo(left,y+7*p);
      ctx.bezierCurveTo(left+55*p,y-top*1.32,right-55*p,y-top*1.42,right,y-7*p);
      ctx.bezierCurveTo(right-45*p,y+bot*1.14,left+56*p,y+bot*1.42,left,y+7*p);
      ctx.fill();ctx.restore();
    }
    shade.save();shade.globalAlpha=1-ease((p-.82)/.18);shade.drawImage(aperture,0,0,1920,1080);shade.restore();
  };
  const midnight="#0d172b";
  const lanes=[
    [1210,3650],[1232,3010],[1254,2490],[1276,2005],
    [1298,1750],[1320,1600],[1342,1518]
  ];
  const colors=[midnight,"#1c586c","#1db1a8","#85ecce","#fff0cb","#ed6885","#143249"];
  const frontStars=[[120,352,14],[97,334,5],[145,374,3],[203,105,8]];
  const backStars=[[212,107,14],[240,120,4],[195,86,4],[56,445,9]];
  function progress(t){
    const u=(1-Math.cos(Math.PI*t))*.5;
    return u+.12*u*(1-u);
  }
  function glide([origin,distance],p){
    return origin-distance*p;
  }
  function ribbonEdges(p){
    return lanes.map((lane,i)=>{
      const depth=1-i/6,lag=.009+.014*depth;
      const bend=12+30*depth-52*p;
      const at=offset=>glide(lane,p+offset*p*(1-p)*4);
      return [at(lag)-138-44*depth,at(.23*lag)+84+bend,
        at(-.42*lag)-116-bend*.82,at(-lag)+165+37*depth];
    });
  }
  function glint(x,y,r,angle,alpha){
    if(r<=0 || x+r<-1 || x-r>1001 || y+r<-1 || y-r>563.5)return;
    shade.save();shade.translate(x,y);shade.rotate(angle);shade.globalAlpha=alpha;
    shade.fillStyle="#fff6d8";shade.beginPath();shade.moveTo(0,-r);
    for(let i=0;i<4;i++){
      shade.quadraticCurveTo(0,0,r,0);shade.rotate(Math.PI/2);
    }
    shade.fill();shade.restore();
  }
  function drawBand(t){
    shade.save();shade.scale(1.92,1.92);
    const p=progress(t),edges=ribbonEdges(p);
    // A cubic stays in the convex hull of its control points. If all four
    // lie beyond the right edge (with an antialias margin), this opaque
    // band covers the entire canvas and every band behind it.
    const full=edges.findIndex(v=>v.every(x=>x>=1001));
    const edge=(v,offset=0)=>{
      shade.beginPath();shade.moveTo(v[0]+offset,-8);
      shade.bezierCurveTo(v[1]+offset,138,v[2]+offset,367,v[3]+offset,571);
    };
    for(let i=full<0?6:full;i>=0;i--){
      const v=edges[i];
      if(v.every(x=>x<0))continue;
      shade.fillStyle=colors[i];
      if(i===full)shade.fillRect(0,0,1000,562.5);
      else {
        edge(v);shade.lineTo(-520,571);shade.lineTo(-520,-8);
        shade.closePath();shade.fill();
      }
      if(i===3||i===2){
        const front=i===2;
        const lead=front?14+10*p:10+6*p;
        edge(v,-lead);shade.strokeStyle=front?"#ceffed99":"#fcf4caaf";shade.lineWidth=front?2:1.5;shade.stroke();
        shade.save();edge(v);shade.lineTo(-520,571);shade.lineTo(-520,-8);shade.closePath();shade.clip();
        const x=glide(lanes[i],p)+(front?-40:26)*4*p*(1-p);
        const k=(front?1.35:1)*Math.sin(Math.PI*ease((p-(front ? .01 : .05))/(front ? .54 : .64)));
        const a=(front?-1:1)*p*.86-.31;
        for(const [off,h,r] of (front?frontStars:backStars)){
          glint(x-off,h+(front?1:-1)*(p-.3)*66,r*k,a,.95);
        }
        shade.restore();
      }
    }
    shade.restore();
    return full >= 0;
  }

  let frame, skip, openingRibbon, nextPaint=0;
  function paintDue(now) {
    const next=nextFrameAt(now,nextPaint,frameBudget);
    if(next===null)return false;
    nextPaint=next;
    return true;
  }
  function paint() {
    const w = Math.min(1920, Math.ceil(innerWidth * devicePixelRatio));
    const h = Math.round(w * innerHeight / innerWidth);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w; canvas.height = h;
      shade.setTransform(w/1920,0,0,h/1080,0,0);
    }
    shade.clearRect(0,0,1920,1080);
  }
  // Start on the first compositor callback, independent of the character clock.
  function ribbon(opening) {
    let origin;
    const duration = reduced.matches ? (opening ? 350 : 300) : ribbonMs;
    return now => {
      origin ??= now;
      const t = Math.max(0, (now-origin)/duration);
      if (t >= 1) return false;
      if (!paintDue(now)) return true;
      if (t > 0 && dialog.style.background !== 'transparent') dialog.style.background = 'transparent';
      paint();
      if (reduced.matches) {
        shade.fillStyle = opening ? 'rgba(0,0,0,' + (1-ease(t)) + ')' : 'rgba(13,23,43,' + (1-t) + ')';
        shade.fillRect(0,0,1920,1080);
        setCovered(false);
      } else {
        // The opaque band skips only the room draw. The pose keeps advancing.
        setCovered(drawBand(t));
      }
      return true;
    };
  }
  function cover(color) {
    cancelAnimationFrame(frame);
    nextPaint=0;
    setCovered(false);
    skip = undefined;
    failure.hidden = true;
    retry.onclick = null;
    dialog.removeAttribute('closedby');
    dialog.setAttribute('aria-label', '点击或按 Esc 跳过');
    dialog.style.background = color;
    if (!dialog.open) dialog.showModal();
    paint();
  }
  function finish() {
    cancelAnimationFrame(frame);
    skip = undefined;
    setCovered(false);
    canvas.width = 0;
    const notice = dialog.querySelector('#update-notice');
    if (notice) document.body.append(notice);
    dialog.close();
  }
  dialog.onclick = () => skip?.();
  dialog.oncancel = event => { event.preventDefault(); skip?.(); };

  return {
    opening(stage, done) {
      const seated = stage.state().action === 'seated-greeting';
      // When returning mid-greeting, continue the sweep without flashing its backing.
      const startRibbon = seated && !openingRibbon;
      cover(startRibbon ? (reduced.matches ? 'black' : midnight) : 'transparent');
      if (startRibbon) {
        openingRibbon = ribbon(true);
        setCovered(!reduced.matches);
      }
      // The modal curtain hides the regular room controls. Keep one live notice above it.
      const notice = document.getElementById('update-notice');
      dialog.append(notice);
      const end = skipped => {
        openingRibbon = undefined;
        if (skipped) stage.skipGreeting();
        finish();
        done(skipped);
      };
      skip = () => end(true);
      function tick(now=performance.now()) {
        const { action, frame: at } = stage.state();
        if (action !== (seated ? 'seated-greeting' : 'startup-greeting')) return end(false);
        const t = (at-1) / 30;
        if (seated) {
          if (canvas.width && !openingRibbon(now)) {
            dialog.style.background = 'transparent';
            setCovered(false);
            canvas.width = 0;
          }
        } else if (t < 4.2) {
          if(paintDue(now)) {
            paint();
            if (reduced.matches) {
              shade.fillStyle = 'rgba(0,0,0,' + (1-ease(t/.35)) + ')';
              shade.fillRect(0,0,1920,1080);
            } else drawBlink(t);
          }
        } else if (canvas.width) canvas.width = 0;
        frame = requestAnimationFrame(tick);
      }
      if (startRibbon) frame = requestAnimationFrame(tick);
      else tick();
    },
    park() { cover(midnight); },
    failed: () => !failure.hidden,
    dismiss() { if (dialog.open) finish(); },
    resume(restore, long, onRetry, onFailure = () => {}) {
      // showModal closes open popovers and takes focus even if closed in
      // the same task. A short return needs only the new room frame.
      if (long) cover(midnight);
      const start = performance.now();
      const sweep = long && ribbon(false);
      // The first visible draw can fail on resume, during the sweep or
      // when skipping. Keep the same retry path for all three cases.
      function guard(action) {
        return (...args) => {
          try { action(...args); return true; }
          catch (error) {
            onFailure();
            cover(midnight);
            dialog.setAttribute('closedby', 'none');
            dialog.setAttribute('aria-label', '房间恢复失败');
            failure.hidden = false;
            retry.disabled = false;
            retry.onclick = event => {
              event.stopPropagation();
              retry.disabled = true;
              onRetry();
            };
            retry.focus();
            console.error(error);
            return false;
          }
        };
      }
      const tick = guard(now => {
        if (!sweep(now)) return finish();
        frame = requestAnimationFrame(tick);
      });
      // Keep the solid backing until the room has submitted a fresh draw.
      return guard(() => {
        restore();
        performance.clearMeasures('resume-room');
        performance.measure('resume-room', {start});
        if (long) {
          skip = guard(finish);
          frame = requestAnimationFrame(tick);
        } else if (dialog.open) finish();
      })();
    },
  };
}
