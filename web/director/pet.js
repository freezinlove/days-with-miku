// The model lives in desk coordinates, independent of CSS size, OS and frame rate.
const clamp = x => Math.max(-1, Math.min(1, x));
const idle = {x:605, y:451};

export function mouseOnPad(x,y) {
  // Fufu faces the viewer. Keep the existing fore/aft travel around her grip.
  // Blend the two travel ratios only around the centre. The blend has
  // zero slope at either end so it joins the original linear paths smoothly.
  const blend=clamp(y/.25);
  const u=-clamp(x), v=-clamp(y)*(.75+.25*blend*(2-Math.abs(blend)));
  // The usable strip follows the pad: half a row spans (87,22) at the
  // far edge and (91.5,28) at the near edge, with equal room on both sides.
  const dx=-56*v+(90+3*v)*u;
  const dy=34*v+(26+4*v)*u;
  return {x:208+dx, y:549+dy, scale:1+dy*.0013};
}

const speed = { x:22, y:24, tilt:19, bob:26, pat:27, palmX:42, palmY:42,
  left:22, leftTip:16, right:20, rightTip:14, fringe:28, lockL:25, lockR:23 };

export function petMotion(keys, reduced = false) {
  // Hair springs follow the head in world space. Only their displacement
  // relative to the moving roots goes to the renderer, in portrait pixels.
  const hair = { left:0, leftTip:0, right:0, rightTip:0, fringe:0, lockL:0, lockR:0 };
  const pose = { x:0, y:0, tilt:0, bob:0, ...hair, palmX:idle.x, palmY:idle.y,
    lit:new Set(), buttons:0, wheel:0, pat:0 };
  const velocity = Object.create(null);
  const taps = new Map();
  const buttonTaps = new Map();
  let held = [];
  let mx=0, my=0, buttons=0, wheel=0, scrollEnd=0;
  let last, target, strike=-Infinity, touched=-Infinity;

  function input([x,y,down,hits,beat,mask,push,scroll], now) {
    mx=clamp(x);
    my=clamp(y);
    buttons=mask;
    for (let bit=1;bit<=16;bit<<=1) if (push&bit) buttonTaps.set(bit,now+88);
    if (scroll) { wheel=scroll; scrollEnd=now+115; }
    held=down;
    for (const id of hits) {
      const cap=keys[id];
      if (!cap) continue;
      taps.set(id,now+100);
      target=cap;
      strike=now;
    }
    // A generic beat has no key identity. Don't light a key that wasn't pressed.
    if (beat && !hits.length) { target={x:623,y:501}; strike=now; }
    if (push) velocity.bob=160;
  }

  function touch(now) {
    // A second pat keeps the happy face and gives the plush another little dip.
    velocity.bob=pose.pat>.46 ? 240 : 175;
    touched=now;
  }

  function step(now) {
    const elapsed = Math.min(.064,Math.max(.001,(now-(last ?? now-12))/1000));
    last=now;
    // Integrate the entire chain at each substep so the lag doesn't depend
    // on how often the host repaints. Cap catch-up after long stalls.
    const n=Math.ceil(elapsed*180), dt=elapsed/n;
    let moving=false;
    function spring(name, goal, damping=.83, state=pose) {
      const w=speed[name];
      let value=state[name], v=velocity[name] || 0;
      v+=((goal-value)*w*w-2*damping*w*v)*dt;
      value+=dt*v;
      const tolerance=state===hair ? .12 : .012;
      if (reduced || Math.abs(goal-value)<tolerance && Math.abs(v)<tolerance*w) { value=goal; v=0; }
      else moving=true;
      velocity[name]=v;
      state[name]=value;
    }
    function follow(name, root, damping, limit, target=root) {
      spring(name, target, damping, hair);
      pose[name]=limit*Math.tanh((hair[name]-root)/limit);
    }
    for (const [id,end] of taps) if (end<=now) taps.delete(id);
    pose.lit.clear();
    for (const id of held) pose.lit.add(id);
    for (const id of taps.keys()) pose.lit.add(id);
    pose.buttons=buttons;
    for (const [bit,end] of buttonTaps) {
      if (end<=now) buttonTaps.delete(bit);
      else pose.buttons|=bit;
    }
    pose.wheel=now<scrollEnd ? wheel : 0;
    const age=now-strike, patAge=now-touched;
    const contact=age<100 ? target : keys[held.at(-1)];
    const hand=contact || idle;
    // Strike from above and settle onto the key. On release return to the
    // remaining chord, or rest on the rim. Never queue animations per character.
    const lift=age<60 && !reduced ? Math.sin(Math.PI*age/60)*20 : 0;
    const beat=age<120 ? Math.sin(Math.PI*age/120) : 0;
    const petting = patAge < (reduced ? 550 : 340);
    for (let i=0; i<n; i++) {
      moving=false;
      // The fingertip hits the near edge. Leave the key legend visible.
      spring('palmX',hand.x+(contact ? 6 : 0));
      spring('palmY',hand.y-(contact ? 20 : 0)-lift);
      spring('x',mx,.93);
      spring('y',my,.93);
      spring('pat',petting ? 1 : 0,.86);
      spring('bob',reduced ? 0 : 12*beat+18*pose.pat,.65);
      spring('tilt',reduced ? 0 : 1.9*pose.x+.84*beat-3*pose.pat);

      // A nod pushes the tails apart. The lower arc follows the middle
      // instead of the head, so it can still be returning as she turns again.
      const sway=26*pose.x+7*pose.tilt;
      const spread=9*pose.y+1.25*pose.bob+8*pose.pat;
      const left=sway+spread, right=sway-spread;
      follow('left',left,.64,38);
      follow('leftTip',left,.58,58,hair.left);
      follow('right',right,.65,40);
      follow('rightTip',right,.61,62,hair.right);
      follow('fringe',.75*sway+.86*pose.bob+13*pose.pat,.62,24);
      follow('lockL',.66*sway+.62*spread,.62,18);
      follow('lockR',.66*sway-.62*spread,.63,18);
    }
    const active = moving || age<125 || petting || buttonTaps.size>0 || pose.wheel!==0;
    if (!active) last=undefined;
    return active;
  }
  return {pose,input,touch,step};
}
