// The shared attention clock decides when to replace or dismiss a letter.
// Animate only the visible transition, with at most one outgoing line.
export function letterBubble(button, check) {
  const line=button.querySelector('.current');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let current='', previous, motion, frame;
  function reset() {
    motion?.cancel();
    cancelAnimationFrame(frame);
    line.getAnimations().forEach(animation=>animation.cancel());
    previous?.remove();
    previous=undefined;
  }
  function track() {
    check();
    if (motion?.playState==='running') frame=requestAnimationFrame(track);
  }
  return (text, {immediate=false, incoming=false}={})=>{
    if (!immediate && text===current && !(text && incoming)) return;
    const replacing=!!current && !!text;
    current=text;
    reset();
    if (immediate || reduced.matches) {
      line.textContent=text;
      button.hidden=!text;
      return;
    }
    if (replacing) {
      previous=line.cloneNode(true);
      previous.className='previous';
      previous.setAttribute('aria-hidden','true');
      line.after(previous);
      previous.animate({translate:['0 0','0 -105%'],opacity:[1,0]},
        {duration:145,easing:'ease-in',fill:'forwards'});
      line.animate({translate:['0 105%','0 0']},{duration:220,easing:'ease-out'});
    }
    if (text) {
      button.hidden=false;
      line.textContent=text;
      motion=button.animate([
        replacing ? {scale:'1.025 .88',translate:'0 2px'} : {scale:'.68 .52',translate:'0 10px',opacity:0},
        {scale:'1.035 1.09',translate:'0 -2px',opacity:1,offset:.44},
        {scale:'.99 .965',translate:'0 1px',offset:.73},
        {scale:'1',translate:'0 0'}
      ],{duration:replacing ? 310 : 380,easing:'ease-out'});
    } else {
      motion=button.animate([
        {scale:'1',opacity:1},{scale:'1.025 1.06',opacity:1,offset:.38},
        {scale:'.76 .55',translate:'0 9px',opacity:0}
      ],{duration:210,easing:'ease-in'});
    }
    motion.onfinish=event=>{
      if (motion!==event.target) return;
      previous?.remove();
      previous=undefined;
      if (!text) {
        button.hidden=true;
        line.textContent='';
      }
      check();
    };
    // A stationary cursor can cross the animated edge of a click-through window.
    track();
  };
}
