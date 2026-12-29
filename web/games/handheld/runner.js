// Estimate arrivals by sight. Retain only the time for the next move.
export function runner({random, skill, delay}) {
  let committed = 0, takeoff = 0;
  return (s,t,keys) => {
    if (s.mode !== 'running' || s.phase !== 'road') return;
    const p = s.player, speed = s.speed;
    // Faster scrolling leaves less time to judge the approach.
    const error = () => (random()-random()) * (.083 + speed*.00016 - .048*skill);
    if (takeoff && t >= takeoff - .04) {
      // Reassess the gap close to its edge. Don't use the hidden landing
      // height, cue time, or the part of the gap that is still off screen.
      const gap = s.blocks.find(b => !b.h && b.x < 328 && b.x+b.w > p.x);
      if (gap && Math.min(gap.w,328-gap.x) > .30*speed) {
        keys.tap('Space', Math.max(0,takeoff+.35+2*error()-t-delay));
        committed = takeoff+.64;
      }
      takeoff = 0;
    }
    if (t < committed) return;
    const ahead = item => item.x > p.x && item.x < 328;
    const b = s.blocks.find(item => ahead(item) && item.kind !== 'drop');
    const rail = s.rails.find(ahead);
    if (!b && !rail) return;
    const lead = ((b?.x ?? rail.x) - p.x) / speed;
    if (lead > delay + .36) return;
    const aim = before => Math.max(0, lead - delay - before + error());
    committed = t + lead + .16;
    if (b?.kind === 'sign' || b?.kind === 'long') {
      keys.tap('ArrowDown',aim(.22));
      return;
    }

    // Try a visible string if the approach looks good, or take the lower path.
    if (rail && (!b || rail.x <= b.x + speed*.18) && (p.rail || random() < .61 + .27*skill)) {
      const jump = Math.max(0, (rail.x - p.x)/speed - delay - .265 + error());
      keys.tap('Space',jump);
      keys.tap('ArrowDown',jump+.3+error(),.15);
      committed = t + delay + jump + .55;
    } else if (b) {
      // One jump clears a close pair of crates.
      const jump = aim(b.h ? .245 - Math.min(b.w,328-b.x)/(2*speed) : .13);
      keys.tap('Space',jump);
      if (!b.h) takeoff = t + delay + jump;
    }
  };
}
