import { keyboard, edge } from './keyboard.js';
import { mouseOnPad } from '../director/pet.js';
import { oval, headTransform, backHair, face } from './portrait.js';

const ink='#243543', cream='#ffe9db', aqua='#71cbd0';
const aboveDesk = new Path2D(`M-6 -40 H1060 V${edge(1060)-4} L-6 ${edge(-6)-4} Z`);

function paint(c,path,fill,width=6,line=ink) {
  c.fillStyle=fill;
  c.fill(path);
  c.lineWidth=width;
  c.strokeStyle=line;
  c.stroke(path);
}

function keycap(c,key,on) {
  c.save();
  const [a,b,d,e]=key.shape;
  c.transform(a/key.span,b/key.span,d,e,key.x,key.y+(on ? 3 : 0));
  c.scale(1/60,1/60);
  const path=new Path2D();
  path.roundRect(-30*key.span,-30,60*key.span,60,10);
  const tint = /^Key[WASD]$/.test(key.code);
  paint(c,path,on?'#c95363':tint?'#a5ded5':'#fffaf0', 5,'#344956');
  c.fillStyle=on?'#fff':'#243543';
  if (key.label) {
    c.textAlign='center';
    c.textBaseline='middle';
    c.font=key.span===1?'bold 46px Arial, sans-serif':'bold 38px Arial, sans-serif';
    c.fillText(key.label,0,2,50*key.span);
  } else {
    c.fillRect(-63,12,126,5);
  }
  c.restore();
}

function background(c) {
  const desk=new Path2D();
  desk.moveTo(-6,edge(-6));
  desk.lineTo(1060,edge(1060));
  desk.lineTo(1060,748);
  desk.lineTo(-6,748);
  paint(c,desk,'#ebe7de',8);
  c.save();
  const pad=new Path2D('M150 427 L465 490 Q495 496 484 508 L329 675 Q310 696 273 683 L-85 554 L116 431 Q130 423 150 427Z');
  paint(c,pad,'#a9bfbc',5,'#77928f');
  c.setLineDash([7,7]);
  c.lineWidth=2.5;
  c.strokeStyle='#e6eee6';
  c.stroke(new Path2D('M-72 555 L119 439 Q132 429 150 435 L457 496 Q480 501 471 511 L323 667 Q305 686 274 675 L-72 552'));
  c.restore();
}

const shell=new Path2D('M-55 -3 Q-22 -40 3 -49 C29 -59 63 -47 67 -27 Q73 -7 36 27 C10 54 -26 57 -53 40 Q-73 25 -55 -3Z');
function mouse(c,{x,y,scale},p) {
  const shellScale=.83*scale, press=p.buttons ? 5 : 0;
  c.save();
  c.translate(x,y);
  c.scale(shellScale,shellScale);
  oval(c,3,11,77,36,'#28374742',-.53);
  c.translate(0,press);
  paint(c,shell,'#fffbf5',8);
  c.save();
  c.clip(shell);
  c.fillStyle='#c0c8c8';
  c.fill(new Path2D('M58 -34 Q69 -13 31 21 Q-4 54 -46 39 Q-13 41 12 21 Q54 -13 58 -34'));
  c.fillStyle='#f38d93';
  if (p.buttons&1) c.fill(new Path2D('M-58 43 L-10 -10 L60 9 L46 68Z'));
  if (p.buttons&2) c.fill(new Path2D('M-58 43 L-10 -10 L-61 -22 L-78 13Z'));
  if (p.buttons&24) oval(c,44,6,12,6,'#fa8b92',-.8);
  c.restore();
  c.lineWidth=5;
  c.strokeStyle=ink;
  c.stroke(new Path2D('M-53 39 Q-27 9 3 -12'));
  c.translate(-24+p.wheel*5,6-p.wheel*5);
  oval(c,0,0,19,8,ink,-.8);
  oval(c,0,0,14,5,(p.wheel || p.buttons&4)?'#ff828d':aqua,-.8);
  c.restore();
  // The grip follows the shell, including its local click displacement.
  return {x:x+20*scale,y:y-23*scale+press*shellScale};
}

// Start inside the cheek and leave the near end behind the face. Keep the
// same axis for the part of the sleeve that comes forward over the rim.
function shoulder(c,root,x,y,holding) {
  const dx=x-root.x, dy=y-root.y, reach=Math.hypot(dx,dy);
  const angle=-Math.atan2(dx,dy), inset=Math.min(29,reach*.32);
  c.save();
  c.translate(root.x,root.y);
  c.rotate(angle);
  c.beginPath();
  c.moveTo(0,0);
  c.lineTo(0,inset);
  c.strokeStyle=ink;
  c.lineWidth=38;
  c.stroke();
  c.strokeStyle=cream;
  c.lineWidth=32;
  c.stroke();
  c.restore();
  return {x,y,angle,length:reach-inset,holding};
}

function arm(c,{x,y,angle,length,holding},scale=1) {
  c.save();
  c.translate(x,y);
  c.rotate(angle);
  c.translate(0,-length);
  const cuff=Math.max(0,length-15*scale), w=56*scale;
  const sleeveAlpha=Math.max(0,Math.min(1,(length-32)/22));
  if (sleeveAlpha>0) {
    // Ease the sleeve out from behind the mitten as it leaves the desk rim.
    c.save();
    c.globalAlpha=sleeveAlpha;
    const sleeve=new Path2D();
    sleeve.moveTo(-18,0);
    sleeve.quadraticCurveTo(-w*.86,cuff*.6,-w,cuff);
    sleeve.quadraticCurveTo(0,cuff-10,w,cuff);
    sleeve.quadraticCurveTo(w*.79,cuff*.53,18,0);
    sleeve.quadraticCurveTo(0,-11,-18,0);
    sleeve.closePath();
    paint(c,sleeve,'#3c4a65',5);
    paint(c,new Path2D('M-18 1 Q0 -9 18 1 L20 11 Q0 1 -20 11Z'),aqua,3);
    const band=new Path2D();
    band.moveTo(-w,cuff);
    band.lineTo(-w+2,cuff-17*scale);
    band.quadraticCurveTo(0,cuff-32*scale,w-2,cuff-17*scale);
    band.lineTo(w,cuff);
    band.quadraticCurveTo(0,cuff+16*scale,-w,cuff);
    paint(c,band,aqua,4);
    oval(c,0,cuff,w-2,9*scale,'#253f54');
    c.restore();
  }
  if (sleeveAlpha<1) {
    c.save();
    c.globalAlpha=1-sleeveAlpha;
    oval(c,0,length-8,38,25,ink);
    c.restore();
  }
  c.translate(0,length);
  c.scale(scale,scale);
  if (!holding) oval(c,0,-8,35,23,aqua);
  paint(c,new Path2D(holding ?
    'M-26 -15 Q0 -23 26 -15 C37 2 29 24 12 21 Q3 30 -12 24 Q-36 18 -26 -15Z' :
    'M-32 0 C-32 -42 30 -44 31 -2 Q32 29 6 23 Q-17 36 -32 0Z'),cream,4.8);
  c.restore();
}

export function drawPet(c,p) {
  const {width,height}=c.canvas;
  c.clearRect(0,0,width,height);
  c.save();
  c.scale(width/1054,height/748);
  c.translate(0,40);
  c.lineCap=c.lineJoin='round';
  const head=headTransform(p);
  c.save();
  c.transform(head.a,head.b,head.c,head.d,head.e,head.f);
  backHair(c,p);
  c.restore();
  background(c);
  for (const key of keyboard) keycap(c,key,p.lit.has(key.slot));
  const pad=mouseOnPad(p.x,p.y);
  const hand=mouse(c,pad,p);
  oval(c,p.palmX+8,p.palmY+27,34,8,'#24354328',.16);
  const grip=shoulder(c,head.transformPoint({x:530,y:658}),hand.x,hand.y,true);
  const tap=shoulder(c,head.transformPoint({x:906,y:700}),p.palmX,p.palmY,false);
  // The sleeve tops tuck behind the jaw and sidelocks; hands cross the rim.
  c.save();
  c.clip(aboveDesk);
  c.transform(head.a,head.b,head.c,head.d,head.e,head.f);
  face(c,p);
  c.restore();
  arm(c,grip,pad.scale);
  arm(c,tap);
  c.restore();
}
