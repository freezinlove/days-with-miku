// A separate transparent layer keeps drifting stars out of the pet's alpha hit test.
const star = new Path2D('M0-22Q2-3 18 0Q2 3 0 22Q-2 3-18 0Q-2-3 0-22');
const core = new Path2D('M0-12L3-2L9 0L2 3L0 12L-2 2L-9 0L-2-2Z');
const colors=['#ffcd59','#fff4c5','#8ff9e8','#ffaec2'];
const rand=(a,b)=>a+Math.random()*(b-a);

export function patStars(canvas) {
  let last=-Infinity, layer, ctx;
  const particles=[];
  function burst(now) {
    if (now-last<50) return;
    const spread=now-last<300 ? 1.4 : 1;
    last=now;
    const stars=Math.floor(rand(4,7)), count=stars+Math.floor(rand(2,5));
    const side=Math.random()<.5 ? 1 : -1;
    for (let i=0;i<count;i++) {
      const dot=i>=stars, sign=i%2 ? side : -side;
      const x=rand(58,249);
      particles.push({
        start:now+i*8, life:rand(600,830), dot,
        x:sign*x, y:46+x*x/550+rand(-20,26),
        dx:sign*rand(38,134)*spread, dy:rand(64,145),
        size:dot ? rand(3,7) : rand(.78,1.55), turn:rand(-1.5,1.5),
        color:colors[Math.floor(rand(0,colors.length))],
      });
    }
  }
  function clear() {
    particles.length=0;
    layer?.remove();
    layer=ctx=undefined;
    last=-Infinity;
  }
  function draw(now,pose) {
    if (!particles.length) return false;
    if (!layer) {
      layer=document.createElement('canvas');
      layer.className='pet-stars';
      layer.setAttribute('aria-hidden','true');
      canvas.after(layer);
      ctx=layer.getContext('2d');
    }
    if (layer.width!==canvas.width || !layer.style.width) {
      layer.width=canvas.width;
      layer.height=Math.round(canvas.width*448/1054);
      layer.style.width=canvas.clientWidth+'px';
      layer.style.bottom=canvas.clientWidth*420/1054+'px';
    }
    const scale=layer.width/1054;
    ctx.resetTransform();
    ctx.clearRect(0,0,layer.width,layer.height);
    for (let i=particles.length-1;i>=0;i--) {
      const p=particles[i], t=(now-p.start)/p.life;
      if (t>=1) { particles.splice(i,1); continue; }
      if (t<0) continue;
      const travel=1-(1-t)**2;
      const x=522+pose.x*9+p.x+p.dx*travel;
      const y=120+pose.y*6+pose.bob*.6+p.y-p.dy*travel+40*t*t;
      const size=p.size*Math.min(1.15,t*7)*(1-t*t);
      ctx.setTransform(scale,0,0,scale,x*scale,y*scale);
      ctx.globalAlpha=Math.min(1,(1-t)*3);
      ctx.fillStyle=p.color;
      if (p.dot) {
        ctx.beginPath();
        ctx.arc(0,0,size,0,Math.PI*2);
        ctx.fill();
      } else {
        ctx.rotate(p.turn*(t-.25));
        ctx.scale(size,size);
        ctx.strokeStyle='#fff9df';
        ctx.lineWidth=3;
        ctx.stroke(star);
        ctx.fill(star);
        ctx.fillStyle='white';
        ctx.fill(core);
      }
    }
    if (!particles.length) clear();
    return particles.length>0;
  }
  return {burst,draw,clear};
}
