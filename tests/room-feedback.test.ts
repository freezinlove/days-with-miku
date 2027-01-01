import assert from 'node:assert/strict';
import test from 'node:test';
import { roomPointer } from '../web/ui/room-pointer.js';
import { scrollPosition } from '../scene/crt-display.js';
import { messageBubble } from '../scene/message-bubble.js';

test('slight motion along a long playlist scrollbar still selects the release position',t=>{
  const room=Object.assign(new EventTarget(),{style:{}});
  const document={body:{matches:()=>false},querySelector:()=>null,
    getElementById:(id:string)=>id==='stage'?room:{querySelector:()=>null}};
  Object.assign(globalThis,{window:new EventTarget(),document});
  t.after(()=>{Reflect.deleteProperty(globalThis,'window');Reflect.deleteProperty(globalThis,'document');});
  const stage={state:()=>({camera:{target:'crt',arrived:true}}),head(){}};
  const crt={hit:(x:number,y:number)=>x>350?{scroll:scrollPosition(1500,y)}:{track:0},hover(){},releaseGamePointer(){}};
  const hits:object[]=[];
  roomPointer({stage,crt,chat:{expanded:()=>false},director:{},herNow(){},openCrt(){},blocksCrt(){},focusing(){},
    select:(target:object)=>hits.push(target)});
  const input=(type:string,x:number,y:number)=>room.dispatchEvent(Object.assign(new Event(type),
    {pointerId:1,button:0,isPrimary:true,clientX:x,clientY:y}));
  input('pointerdown',365,144);
  input('pointerup',365,145);
  input('pointerdown',365,144);
  input('pointerup',220,145);
  assert.deepEqual(hits,[{scroll:scrollPosition(1500,145)}]);
});

test('head caption enters and leaves immediately, follows motion, and respects camera and chat', () => {
  const room = Object.assign(new EventTarget(),{style:{}});
  const label = {textContent:''};
  const classes = new Set<string>();
  const hint = {classList:{contains:(k:string)=>classes.has(k),add:(k:string)=>classes.add(k),remove:(k:string)=>classes.delete(k),
    toggle:(k:string,on:boolean)=>on?classes.add(k):classes.delete(k)},style:{} as Record<string,string>,offsetHeight:40,offsetWidth:154,
    querySelector:()=>label};
  let frame: (()=>void)|undefined;
  let picks=0, x=500, target='main', arrived=true, caption='睡着啦';
  const chat={getBoundingClientRect:()=>({right:360})};
  const rail={getBoundingClientRect:()=>({left:745})};
  const globals={window:new EventTarget(),innerWidth:1280,innerHeight:720,document:{
    body:{matches:()=>false},getElementById:(id:string)=>id==='stage'?room:id==='chat'?chat:id==='rail-top'?rail:id==='music'?null:hint,
  },requestAnimationFrame:(callback:()=>void)=>{frame=callback;return 1;},cancelAnimationFrame:()=>{frame=undefined;}};
  Object.assign(globalThis,globals);
  try {
    const stage={state:()=>({camera:{target,arrived}}),head:()=>({x,y:200,r:40}),crtFeedback(){picks++;}};
    roomPointer({stage,crt:{hit:()=>null,hover(){}},director:{canTouch:()=>false},chat:{expanded:()=>true},herNow:()=>caption,
      openCrt(){},blocksCrt:()=>false,select(){},focusing:()=>false});
    const move=(clientX:number)=>room.dispatchEvent(Object.assign(new Event('pointermove'),{clientX,clientY:200,isPrimary:true}));
    move(500);
    assert.ok(classes.has('on'));
    assert.equal(label.textContent,'睡着啦');
    caption='字'.repeat(13)+'👩‍💻';
    frame!();
    assert.equal(label.textContent,caption);
    caption+='还在忙';
    frame!();
    assert.equal(label.textContent,'字'.repeat(13)+'👩‍💻…');
    caption='在看消息';
    frame!();
    assert.equal(label.textContent,caption);
    assert.ok(classes.has('right'));
    x=520;frame!();
    assert.equal(hint.style.left,'572px');
    assert.equal(picks,1,'following a moving head should not re-evaluate CRT feedback each frame');
    // Lift the short line over the head instead of clipping it.
    hint.offsetWidth=160;
    caption='键盘倒是一刻也没闲着';
    x=550; move(550);
    assert.ok(!classes.has('right'));
    assert.ok(parseFloat(hint.style.maxWidth!)>=160);
    assert.ok(parseFloat(hint.style.top!)<157);
    assert.ok(1280-parseFloat(hint.style.right!)-160>=368);
    move(700);
    assert.ok(!classes.has('on'));
    assert.equal(frame,undefined);
    target='phone'; x=750;move(750);
    assert.ok(classes.has('on'));
    assert.ok(!classes.has('right'));
    assert.equal(hint.style.maxWidth,'330px');
    room.dispatchEvent(new Event('pointerleave'));
    assert.ok(!classes.has('on'));
    arrived=false;move(750);assert.ok(!classes.has('on'));
    arrived=true;target='portrait';move(750);assert.ok(!classes.has('on'));
  } finally {
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis,key);
  }
});

test('incoming bubble is still travelling at the old deadline and clears at 1650 ms',()=>{
  const box={getBoundingClientRect:()=>({width:1000,height:600,left:0,top:0})};
  const svg={style:{translate:''},classList:new Set(),setAttribute(){},remove(){},querySelectorAll:()=>[],
    firstElementChild:{animate:()=>({pause(){},cancel(){}})}};
  Object.assign(globalThis,{document:{createElementNS:()=>svg},matchMedia:()=>({matches:false})});
  try {
    const bubble=messageBubble({...box,parentElement:box,after(){}},null,null,()=>null,11);
    bubble.pop(); bubble.tick(1/3); bubble.place();
    const x=parseFloat(svg.style.translate);
    bubble.tick(.1); bubble.place();
    assert.ok(parseFloat(svg.style.translate)>x);
    bubble.tick(1.2); assert.ok(bubble.visible);
    bubble.tick(.02); assert.ok(!bubble.visible);
  } finally {
    for (const key of ['document','matchMedia']) Reflect.deleteProperty(globalThis,key);
  }
});
