import { petPlayer } from './player.js';
import { edge, keyboard, slotFor } from './keyboard.js';

// The page stands in for the desktop. Keys and clicks stay local to the canvas.
export function petSample(canvas) {
  const player=petPlayer(canvas);
  const controller=new AbortController();
  const held=new Set();
  let x=0,y=0,buttons=0;
  const send=(hits=[],beat=false,push=0,wheel=0)=>player.input([x,y,[...held],hits,beat,buttons,push,wheel]);
  const on=(type,fn)=>canvas.addEventListener(type,fn,{signal:controller.signal});
  function move(e) {
    x=e.clientX*2/Math.max(1,innerWidth-1)-1;
    y=e.clientY*2/Math.max(1,innerHeight-1)-1;
    // Additional mouse buttons change via pointermove during a captured press.
    const mask=canvas.hasPointerCapture(e.pointerId) ? e.buttons&31 : 0;
    const pushed=mask & ~buttons;
    buttons=mask;
    send([],false,pushed);
  }
  window.addEventListener('pointermove',e=>{
    if (!canvas.checkVisibility()) return;
    move(e);
  },{capture:true,passive:true,signal:controller.signal});
  on('pointerdown',e=>{
    canvas.focus({preventScroll:true});
    canvas.setPointerCapture(e.pointerId);
    move(e);
    const {width,height,left,top}=canvas.getBoundingClientRect();
    const u=(e.clientX-left)*1054/width, v=(e.clientY-top)*748/height-40;
    if (v<edge(u) && e.button===0) player.touch();
    else {
      const nearest=keyboard.find(k=>{
        const [a,b,d,f]=k.shape, det=a*f-b*d;
        return Math.abs(((u-k.x)*f-(v-k.y)*d)/det)<.55 && Math.abs(((v-k.y)*a-(u-k.x)*b)/det)<.55;
      });
      if (nearest) send([nearest.slot]);
    }
  });
  on('lostpointercapture',()=>{buttons=0;send();});
  on('contextmenu',e=>e.preventDefault());
  on('wheel',e=>{send([],false,0,-Math.sign(e.deltaY));});
  on('keydown',e=>{
    // Let Tab move focus as usual. Blur releases held keys but preserves the tap.
    if (e.code==='Escape' || (e.ctrlKey && e.code!=='ControlLeft') || e.altKey || e.metaKey) return;
    if (e.code==='Space' || e.code.startsWith('Arrow')) e.preventDefault();
    if (e.repeat) return;
    const id=slotFor(e.code);
    if (keyboard[id]) { held.add(id); send([id]); }
    else send([],true);
  });
  on('keyup',e=>{held.delete(slotFor(e.code));send();});
  on('blur',()=>{held.clear();buttons=0;send();});
  return ()=>{controller.abort();player.dispose();};
}
