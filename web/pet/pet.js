import { petPlayer } from './player.js';
import { letterBubble } from './letter.js';

const host = window.fufu;
const canvas = document.querySelector('canvas');
const mail = document.querySelector('#mail'), count = document.querySelector('#count');
// Ignore transparent pixels. Only send a transition when a painted edge
// crosses the cursor, including a swaying tail under a stationary mouse.
let pointer, cursor, hit=false;
function hitTest(c) {
  if (!cursor || pointer) return;
  const {x,y}=cursor;
  const el=document.elementFromPoint(x,y);
  let active=!!el?.closest('button');
  if (el===canvas) {
    const r=canvas.getBoundingClientRect();
    active=c.getImageData((x-r.left)*canvas.width/r.width,(y-r.top)*canvas.height/r.height,1,1).data[3]>0;
  }
  if (active!==hit) host.hit(hit=active);
}
const player=petPlayer(canvas,hitTest);
const check=()=>hitTest(canvas.getContext('2d'));
const showLetter=letterBubble(mail,check);
window.addEventListener('mousemove',e=>{
  cursor={x:e.clientX,y:e.clientY};
  check();
});
host.display(point=>{
  // A new layout invalidates the captured cursor offset, even while the button is down.
  if (pointer) {
    if (canvas.hasPointerCapture(pointer.id)) canvas.releasePointerCapture(pointer.id);
    pointer=undefined;
  }
  cursor=point;
  hit=false;
  if (point) document.body.style.setProperty('--art',point.art+'px');
  document.body.classList.toggle('visible',!!point);
  if (!point) {
    player.clearStars();
    showLetter('',{immediate:true});
    player.input([0,0,[],[],false,0,0,0]);
  }
  check();
});
host.frames(frame=>player.input(frame));
host.letters(({badge,text,immediate})=>{
  const label=count.querySelector('b');
  const incoming=parseInt(badge,10)>parseInt(label.textContent,10);
  count.hidden=badge==='0';
  label.textContent=badge;
  showLetter(text,{incoming,immediate});
  check();
});
mail.onclick=count.onclick=()=>host.open();
canvas.oncontextmenu=event=>{event.preventDefault();host.menu();};
canvas.onpointerdown=e=>{
  if (e.button!==0) return;
  player.touch();
  pointer={id:e.pointerId,x:e.screenX,y:e.screenY,drag:false};
  canvas.setPointerCapture(e.pointerId);
  host.drag('start');
};
canvas.onpointermove=e=>{
  if (pointer?.id!==e.pointerId) return;
  if (Math.hypot(e.screenX-pointer.x,e.screenY-pointer.y)>5) pointer.drag=true;
  if (pointer.drag) host.drag('move');
};
canvas.onlostpointercapture=e=>{
  if (pointer?.id!==e.pointerId) return;
  host.drag('end');
  pointer=undefined;
  check();
};
host.ready();
