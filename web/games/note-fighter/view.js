import { PianoGame } from './engine.js';
import { PianoStreet } from './street.js';
import { Atelier } from './atelier.js';
import { ChimeTower } from './tower.js';
import { NeonCity } from './neon.js';
import { StarTheatre } from './theatre.js';
import { PianoEnemies } from './enemies.js';
import { clips as takes, sprites } from './clips.js';

export const PianoView = (() => {
  const W=328,H=212,ground=178,{round:R,min,max,sin,cos,abs,PI}=Math;
  const mint='#86ffde',amber='#ffdf81',cream='#fff6df',hot='#ff7b9b',navy='#151431',blue='#99bfec';
  const clamp=(v,a=0,b=1)=>min(b,max(a,v)),smooth=x=>{let a=clamp(x);return a*a*(3-2*a)};
  const clips=Object.fromEntries(takes.map(take=>{
    let until=0;
    const frames=take.frames.map(([ms,body,fx,dy])=>({until:until+=ms,body,fx,dy}));
    return [take.id,{loop:take.loop,duration:take.duration,frames}]
  }));
  function scenery(g,n,...args){(n>=17?StarTheatre:n>=13?NeonCity:n>=9?ChimeTower:n>4?Atelier:PianoStreet).draw(g,n,...args)}
  const code=r=>r.chapter+'-'+r.number;

  async function image(file){
    const im=new Image();
    im.src=new URL(file,import.meta.url).href;
    await im.decode();
    return im
  }
  // Share concurrent opens. Only the current renderer retains decoded images.
  let loading;
  function preload(){
    return loading ??= Promise.all([image('cover.png'),image('atlas.png')])
      .then(([cover,atlas])=>({cover,atlas}))
      .finally(()=>{ loading=undefined })
  }
  function renderer(canvas,{cover,atlas}){
    const g=canvas.getContext('2d'),reduced=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)') ?? {matches:false};
    g.imageSmoothingEnabled=false;
    const box=(x,y,w,h,c)=>{g.fillStyle=c;g.fillRect(R(x),R(y),R(w),R(h))};
    function cut(x,y,w,h,c){box(x+2,y,w-4,h,c);box(x,y+2,w,h-4,c);box(x+1,y+1,w-2,h-2,c)}
    function txt(s,x,y,size=10,color=cream,align='left',width=325){
      g.font='bold '+size+'px "Microsoft YaHei UI","Microsoft YaHei","Noto Sans SC",sans-serif';
      g.textBaseline='middle';g.textAlign=align;g.fillStyle=color;g.fillText(s,R(x),R(y),width)
    }
    const center=(s,y,z,c,w)=>txt(s,164,y,z,c,'center',w);
    function heart(x,y,on){
      const rows=['.##..##.','########','########','.######.','..####..','...##...'];
      rows.forEach((r,j)=>{for(let i=0;i<8;i++)if(r[i]==='#')box(x+i,y+j,1,1,on?(j>3?'#ec476f':'#ff799e'):'#4c466a')});
      if(on)box(x+1,y+1,2,1,'#ffeddd')
    }
    function star(x,y,r,c){box(x-r,y,2*r+1,1,c);box(x,y-r,1,2*r+1,c);if(r>=2)box(x,y,1,1,cream)}
    function arrow(x,y,s,c){for(let j=-3;j<=3;j++)box(x-s*abs(j),y+j,2,1,c)}
    function dot(x,y,r,c){for(let j=-r;j<=r;j++){const w=Math.round(Math.sqrt(r*r-j*j));box(x-w,y+j,2*w+1,1,c)}}
    function blit(id,x,y,d,sec,layer=true,dy=false,onlyFx=false){
      const clip=clips[id];let ms=max(0,sec*1000);
      if(clip.loop)ms%=clip.duration;
      const f=clip.frames.find(f=>f.until>ms)||clip.frames.at(-1);
      g.save();g.translate(R(x),R(y)+(dy?f.dy:0));g.scale(d,1);
      function frame(index){
        if(index<0)return;
        const [sx,sy,w,h,x,y]=sprites[index];
        g.drawImage(atlas,sx,sy,w,h,x,y,w,h)
      }
      if(!onlyFx)frame(f.body);if(layer)frame(f.fx);g.restore()
    }
    function drawHero(run,whole=false){
      const p=run.p,a=p.act,id=a?.id;
      const base=p.ground?p.y:p.y+run.fallDistance(),sw=R(clamp(13-(base-p.y)/8,6,13));
      box(p.x-sw,base-1,sw*2,2,'#17133691');
      g.save();
      if(run.phase==='defeat')blit('down',p.x,p.y,p.dir,run.age);
      else if(run.phase==='win')blit('win',p.x,p.y,p.dir,run.age,true,true);
      else{
        if(p.inv>0&&id!=='sing'&&Math.floor(run.time*13)%2===1)g.globalAlpha=.56;
        let clip='idle',t=run.time,show=true,raise=false;
        if(a){
          clip=id;t=a.age;raise=id==='wheel'||id==='upper';
          if(id==='recover'){clip='smash';t=.575+.375*clamp(a.age/.24)}
          if(id==='smash'){t=a.age<.06?.335+.085*clamp(a.age/.06):.42+.115*clamp((a.age-.06)/.085);show=true}
          if(id==='air')t=.192+.31*clamp(a.age/.255);
          if(id==='parry'||id==='perfect'){t=.18+t*1.65;show=false}
          if(id==='hurt'){t=.04+t*1.5;show=false}
          if(id==='summon')show=false;
        }else if(!p.ground){
          if(p.rebound>0){clip='rebound';t=.61+(.46-p.rebound)*.93;show=false}
          else if(p.boost>0){clip='jump';t=.21+(.24-p.boost)*1.05;show=false}
          else if(p.drop>0){clip='drop';t=.083+(.38-p.drop);show=false}
          else {clip=p.short?'hop':'jump';t=(.09+.71*clamp(.5+p.vy/614))*(p.short?.59:.845);show=false}
        }else if(p.moving>0){
          clip=abs(p.vx)>65?'run':'walk';t=p.gait;
        }else if(p.land>0){clip='land';t=.28*(1-p.land/.20)}
        else if(p.stop>0){clip='stop';t=1.48-p.stop*1.75}
        if((id==='airDash'||id==='orbit')&&!reduced.matches){
          for(const offset of [10,6,3]){
            const ghost=p.trail[p.trail.length-offset];
            if(!ghost||abs(ghost.x-p.x)<4)continue;
            g.save();g.globalAlpha*=offset>8?.13:offset>4?.23:.33;
            blit('airDash',ghost.x,ghost.y,p.dir,Math.max(0,a.age-offset/120),false);g.restore()
          }
        }
        blit(clip,p.x,p.y,p.dir,t,show,raise);
        if(id==='summon'&&a.valid)blit('summon',a.x,a.y,a.dir,a.age,true,false,true);
        if(p.energy>=39){
          star(p.x+13*cos(run.time*5),p.y-27+8*sin(run.time*5),2,amber);
          star(p.x-14*cos(run.time*5),p.y-20+8*sin(run.time*5),1,mint)
        }
        if(p.dash>0&&run.invulnerable())star(p.x-p.dir*9,p.y-15,3,cream)
      }
      g.restore();
    }
    function drawEnemy(e,run){
      if(e.state==='dead'&&e.age>=e.span)return;
      if(e.kind==='whale'){StarTheatre.whale(g,e,run.time);return}
      const boss=!!run.config.boss,x=R(e.x),h=e.h,dir=e.dir;
      box(x-e.w,(e.ledge?.y??ground)-1,e.w*2,2,'#170f337c');
      if(run.tempo>0&&e.kind!=='tempo'&&e.hp&&e.state!=='spawn'){
        const y=e.y-h-7+sin(run.time*7+e.id)*2;
        for(let j=0;j<2;j++)for(let u=-3;u<=3;u++)box(x+u,y+abs(u)+j*4,1,2,amber)
      }
      if(e.kind==='knight'){
        if(e.state==='wallEcho'||(e.state==='slam'&&e.secondWave===false)){
          const z=e.state==='wallEcho'?e.age/e.span:e.age/.93;
          for(let i=0;i<13;i++)arrow(x+dir*(22+i*22+10*z),171,dir,z>.78?cream:amber)
        }
        if(e.state==='windup'&&e.attack==='slam'&&run.difficulty>=3)
          for(let i=0;i<2;i++)star(x+dir*(33+9*i),148,3,i?amber:cream)
        if(e.state==='windup'&&e.attack==='shoot'&&run.difficulty>=5)
          for(let i=0;i<4;i++)dot(x+dir*(21+7*i),139,2,mint)
      }
      if(e.state==='windup'){
        const q=clamp(e.age/e.span),c=e.attack==='slam'?'#f593ff':e.attack==='shoot'?mint:hot;
        if(e.attack==='dive'){
          for(let j=1;j<10;j++)box(x+(e.aimX-x)*j/10-1,e.y+(e.aimY-e.y)*j/10,2,2,q>.66?cream:hot);
          for(let s of [-1,1])arrow(e.aimX+s*(15-7*q),e.aimY-2,-s,hot);
          box(e.aimX-7,e.aimY,15,2,q>.75?cream:hot)
        }else if(e.attack==='drum'){
          for(let s of [-1,1])for(let j=0;j<5;j++)arrow(x+s*(24+10*j+4*q),e.y-5,s,q>.72?cream:'#ed87ff')
        }else if(e.attack==='signal'){
          for(let j=0;j<8;j++){let a=run.time*4+j*PI/4;star(x+cos(a)*(14+8*q),e.y-17+sin(a)*(14+8*q),1,amber)}
        }else if(e.attack==='charge'){
          for(let j=0;j<12;j++){
            const px=x+dir*(26+j*22+run.time*45%22);
            arrow(px,172,dir,q>.66?amber:hot);
          }
        }else if(e.attack==='slam'){
          const base=x+30*dir;
          for(let j=-10;j<=10;j+=2)box(base+j,176-abs(j%4),2,2,c)
        }else if(e.attack!=='shoot'){
          arrow(x+dir*(e.w+4+16*q),e.y-9,dir,c)
        }
      }
      if(e.kind==='heavy'&&e.state==='drum'&&e.beats===1){
        for(let s of [-1,1])for(let j=0;j<4;j++)arrow(x+s*(19+10*j+6*e.age),e.y-5,s,e.age>.68?cream:'#ed87ff')
      }
      const y=e.state==='hurt'?e.y-e.kick*sin(PI*clamp(e.age/e.span)):e.y;
      PianoEnemies.draw(g,y===e.y?e:{...e,y},run.time);
      if(!boss&&e.hp>0&&e.hp<e.maxHp&&e.state!=='spawn'&&e.state!=='stun'&&e.state!=='windup'){
        cut(x-9,y-h-10,18,4,navy);box(x-7,y-h-9,14*e.hp/e.maxHp,2,hot)
      }
    }
    function telegraph(r,b){
      if(!b||b.state==='dead')return;
      if(b.state!=='rewind'&&b.state!=='spawn'){
        for(let j=0;j<36;j++){
          const a=r.time*.9+j*PI/18,u=b.x+cos(a)*29,v=b.y-28+sin(a)*27;
          if(j%6===0){box(u-2,v-2,5,5,navy);star(u,v,1,b.phase2?hot:amber)}
          else box(u,v,1,1,b.phase2?'#f9788e':'#d1a15f')
        }
      }
      const u=clamp(b.age/b.span),blink=sin(r.time*22)>0;
      if(b.state==='gearCue'||b.state==='pipeCue'){
        const gear=b.state==='gearCue',y=gear?b.lane:b.noteY,d=gear?b.gearDir:b.pipe;
        const col=gear?(u>.72&&blink?cream:'#ff795e'):mint;
        const origin=d>0?25:303;
        box(0,y-(gear?8:4),328,gear?17:9,gear?'#ff62451f':'#86ffe918');
        for(let i=0;i<31;i++){
          const xx=origin+d*(i*10+R(r.time*22)%10);
          if(i%5===0)arrow(xx,y,d,col);
          else box(xx,y,4,1,col)
        }
        if(gear)Atelier.gear(g,origin-d*9,y,r.time);
        else{dot(origin,y,6,navy);dot(origin,y,5,mint);dot(origin,y,3,navy)}
      }else if(b.state==='baton'){
        for(let i=0;i<14;i++){
          const xx=b.drumDir>0?36+i*20:292-i*20;
          box(xx,176,8,1,u>.7?cream:'#ff9ced');
          if(i%2===0)arrow(xx,172,b.drumDir,u>.76&&blink?cream:'#ef88fe')
        }
      }else if(b.state==='rewind'){
        const x=b.x-21*b.dir;
        for(let i=0;i<10;i++)star(x+15*cos(r.time*3+i*.63),b.y-25+15*sin(r.time*3+i*.63),1,amber);
        cut(b.x-21,b.y-67,42,6,navy);box(b.x-19,b.y-65,38*(1-u),2,amber);
      }
    }
    function owlSigns(run,b){
      if(!b||b.state==='dead')return;
      const u=clamp(b.age/b.span),pulse=sin(run.time*22)>0,src=R(b.x);
      if(b.state==='windCue'||run.wind){
        const d=run.wind||b.gust;
        for(let i=0;i<5;i++){
          const y=56+i*25,x=(run.time*85+i*132)%400-27,at=d===1?x:328-x;
          if(!reduced.matches)box(at-16,y,34,1,'#b0eafa70');
          arrow(at+d*16,y,d,run.wind?mint:cream)
        }
      }
      if(b.state==='diveCue'){
        for(let i=0;i<16;i++){
          const q=i/16,y=b.y-15+(b.aimY-b.y+8)*q;
          box(src+(b.aimX-src)*q,y,3,2,i%3||!pulse?hot:cream)
        }
        const end=b.dir>0?303:25;
        for(let x=b.aimX;x>25&&x<303;x+=b.dir*14){
          const q=(x-b.aimX)/(end-b.aimX);
          arrow(x,b.aimY-7+(174-b.aimY)*q,b.dir,u>.65?cream:hot)
        }
        box(b.aimX-13,b.aimY+2,27,2,hot);star(b.aimX,b.aimY-2,4,amber)
      }
      if(b.state==='fanCue'){
        for(const q of run.owlFan(b)){
          const c=q.kind==='feather'?mint:hot;
          for(let t=.21;t<2.6;t+=.14){
            const x=q.x+q.vx*t,y=q.y+q.vy*t;
            if(x<3||x>325||y<32||y>178)break;
            if(q.kind==='feather'&&t<.22){dot(x,y,5,navy);dot(x,y,4,c);dot(x,y,2,navy)}
            else box(x,y,3,1,c)
          }
        }
      }
      if(b.chain&&b.chainTime>0){
        cut(src-10,b.y+6,21,5,navy);box(src-8,b.y+7,17*clamp(b.chainTime/2.4),3,mint)
      }
      if(b.state==='perched'){
        cut(src-20,117,40,6,navy);box(src-18,119,36*(1-u),2,b.forced?amber:mint);
      }
      if(!b.sweep)return;
      const x=R(b.sweep.x),y=R(b.sweep.y),ax=src,ay=R(b.y)-6;
      const counter=b.state==='swing'&&y>=151;
      if(b.state==='cast'||b.state==='swing'){
        for(let i=-11;i<=11;i++){
          const a=i*.1;
          box(ax+sin(a)*86,ay+cos(a)*86,2,2,abs(a)<.6?mint:'#ee97a2')
        }
        cut(156,134,16,12,navy);txt('J',164,140,10,counter?cream:mint,'center')
      }
      const n=max(1,R(Math.hypot(x-ax,y-ay)/6));
      for(let i=0;i<n;i++){
        const m=i/n,u=R(ax+(x-ax)*m),v=R(ay+(y-ay)*m);
        dot(u,v,4,navy);dot(u,v,3,i%2?'#c98242':amber);dot(u,v,1,navy)
      }
      const col=counter||b.state==='recoil'?mint:amber;
      dot(x,y,13,navy);dot(x,y,11,'#a65a4b');dot(x,y-1,10,col);
      dot(x,y-1,8,'#39245a');dot(x,y-1,6,'#605b99');
      star(x,y-1,5,col);box(x-4,y-9,5,1,cream);
      if(counter)for(const d of [-1,1])arrow(x+d*15,y,-d,mint)
    }
    function feather(s,clock){
      const x=R(s.x),y=R(s.y),open=s.kind==='feather';
      const c=s.team?amber:open?mint:hot;
      const a=Math.atan2(s.vy,s.vx),d=cos(a),v=sin(a);
      for(let i=-10;i<=6;i++){
        const w=R((i<0?(10+i)/10:1-i/7)*5);
        for(let j=-w-1;j<=w+1;j++){
          const px=x+i*d-j*v,py=y+i*v+j*d;
          box(px,py,2,2,abs(j)>w?navy:j===0?cream:(i+10)%4===0&&j>1?navy:c)
        }
      }
      if(open){
        dot(x,y,6,navy);dot(x,y,5,c);dot(x,y,3,navy);
        if(s.team)star(x,y,3,cream)
      }else box(x-1,y-1,3,3,'#ff315e')
    }
    function djSigns(r){
      const m=r.mix;
      if(!m||r.finished)return;
      const {mode,move,tx,ty,marks,age,span}=m,cue=mode==='cue'||mode==='returnCue',
        q=clamp(age/span),col=m.lead===m.blue?'#61eaff':'#ff689f';
      if((mode==='cross'||cue)&&move==='cross'){
        for(let e of [m.blue,m.pink]){
          const c=e===m.blue?'#69eeff':'#ff75ad',d=(e===m.blue?1:-1)*(m.second?-1:1);
          for(let x=28;x<=300;x+=2){
            const y=PianoGame.mixHeight(e.kind,x,m.second)-14;
            box(x-1,y-2,4,6,navy+'aa');
            box(x,y,3,3,c);
            if(x%12===0)box(x,y,2,2,cream)
          }
          for(let i=0;i<5;i++){
            const x=42+i*52+d*(age*42%18);
            arrow(x,PianoGame.mixHeight(e.kind,x,m.second)-13,d,cream)
          }
        }
        for(let l of m.second?[{x:0,y:ground,w:328}]:r.platforms){
          const x=l.x+l.w/2;
          box(l.x,l.y,l.w,3,mint);
          for(let j=-4;j<=4;j++)box(x+j,l.y-6-abs(j)+sin(age*10)*2,1,2,cream)
        }
      }else if(cue&&(move==='rush'||move==='disc')){
        const e=m.lead;
        for(let i=0;i<14;i++){
          const x=e.x+(tx-e.x)*(i+age*3%1)/14;
          arrow(x,ty,e.dir,q>.8?cream:col);
          if(move==='disc')box(x,ty+6,5,1,amber)
        }
      }else if(cue&&move==='chord'){
        const e=m.blue;
        for(let i=1;i<=15;i++)box(e.x+(tx-e.x)*i/15,e.y-16+(ty-e.y+16)*i/15,2,2,mint);
        for(let j=0;j<m.chordCount;j++)dot(e.x-9+6*j,e.y-49,2,cream)
      }else if((cue||mode==='drop')&&move==='drop'){
        for(const mark of marks){
          const dt=mark.at+(cue?span:0)-age;
          if(dt<-.23)continue;
          const x=mark.x;
          if(dt<=0){
            box(x-12,24,24,154,'#85e8ff91');box(x-4,24,8,154,cream);continue
          }
          const w=13+13*clamp(dt);
          box(x-14,24,28,154,'#77dcff28');
          for(let d of [-1,1]){box(x+d*14,25,1,153,col);arrow(x+d*w,169,-d,amber)}
          for(let j=0;j<3;j++)box(x-5,54+((age*93+j*29)%98),11,2,dt<.25?cream:col);
          box(x-14,175,29,2,dt<.25?cream:amber)
        }
      }else if((cue||mode==='leap'||mode==='impact')&&(move==='leap'||move==='pulse')){
        const range=move==='leap'?36:51;
        box(tx-range,ty-22,2*range,22,'#ff509839');
        for(const d of [-1,1]){
          box(tx+d*range,ty-21,2,21,col);arrow(tx+d*(range+3),ty-13,d,cream);
          if(mode==='impact')box(tx+d*range*q-2,ty-21*(1-q),5,22*(1-q),cream)
        }
        box(tx-range,ty-2,range*2,3,mode==='leap'||q>.72?cream:col);
        star(tx,ty-7,3,amber)
      }
    }
    function shot(s,clock){
      if(s.kind==='quill'||s.kind==='feather'){feather(s,clock);return}
      const x=R(s.x),y=R(s.y),d=Math.sign(s.vx),c=s.team?(s.perfect?cream:amber):mint;
      if(s.echo&&!s.team){
        if(s.pause>0){
          // Align each chevron with the outgoing gear or diagonal bubble.
          const speed=Math.hypot(s.vx,s.vy),ux=s.vx/speed,uy=s.vy/speed;
          for(let i=1;i<20;i++){
            const px=x+s.vx*i*.115,py=y+s.vy*i*.115;
            if(px<1||px>326||py<25||py>177)break;
            if(i%4)box(px,py,3,2,amber);
            else for(let k=-3;k<=3;k++){
              const t=2-abs(k);
              box(px+t*ux-k*uy,py+t*uy+k*ux,2,2,cream)
            }
          }
        }
        for(const side of [-1,1])star(x+12*side,y,2,s.back?cream:amber)
      }
      if(s.kind==='bubble'){
        dot(x,y,10,navy);dot(x,y,9,c);dot(x,y,7,s.team?'#633051':'#263866');
        dot(x,y,5,navy);box(x-5,y-6,3,2,cream);box(x+5,y+3,2,2,cream);
        if(s.team)star(x,y,3,amber);
        return
      }
      if(s.kind==='falling'){
        box(x-4,y-24,7,24,'#ff738973');dot(x,y,8,navy);dot(x,y,6,hot);dot(x-1,y-1,3,amber);
        box(x+3,y-16,4,16,navy);box(x+4,y-15,2,16,hot);box(x+5,y-15,6,3,amber);return
      }
      if(s.kind==='vinyl'){
        for(let j=0;j<3;j++)box(x-d*(18+3*j),y-4+j*4,9,1,j===1?cream:mint);
        dot(x,y,12,navy);dot(x,y,11,'#68eeff');dot(x,y,9,navy);dot(x,y,7,'#524784');dot(x,y,6,navy);
        for(let j of [-1,1]){
          const a=clock*17;
          box(x+j*8*cos(a)-1,y+j*8*sin(a)-1,3,3,cream)
        }
        dot(x,y,4,s.back?hot:amber);dot(x,y,1,navy);arrow(x+15*d,y,d,cream);
        if(!s.back&&s.out-s.age<.36)arrow(s.end,y-15,-d,amber);
        return
      }
      if(s.kind==='gear'){
        for(let i=1;i<=3;i++)box(x-d*(9+4*i),y+(i-2)*4,5,1,i===2?cream:'#ff794f');
        Atelier.gear(g,x,y,clock*d);return
      }
      if(s.kind==='wave'){
        for(let z=0;z<3;z++){
          let u=x-d*(z*6),h=9-2*z;
          for(let j=0;j<h;j++){box(u-2,177-j,5,1,'#501856');box(u-1,177-j,3,1,'#c965fb');if(j%3===0)u+=d}
          box(u-1,177-h,3,2,'#ffd8ff')
        }return
      }
      for(let n=0;n<3;n++){box(x-d*(8+2*n)-(d>0?5:0),y+2*n-2,5,1,n===1?c:'#99caff')}
      dot(x,y,8,s.team?'#ffe47f36':'#66e6e732');
      dot(x,y,6,navy);dot(x,y,5,c);dot(x,y,3,s.team?'#ffc44d':'#28446a');
      box(x+3,y-11,3,11,navy);box(x+3,y-10,2,11,c);box(x+5,y-9,3,2,c);box(x+7,y-7,2,2,c);
      if(s.perfect)star(x-5,y-5,3,amber);
      if(s.demo)txt('J',x,y-17,10,cream,'center');
    }
    const fruit=[
      '    nn    nn   ',
      '   nmmn  nmn   ',
      '    nmmnnmn    ',
      '  nnnnnnnnnnn  ',
      ' nllpppnpppppn ',
      'nllwwpppppppppn',
      'nlwppppwppppprn',
      'nppppppwppppprn',
      'nppppwwwwwppprn',
      ' nrppppwpppprn ',
      '  nrpppwppprn  ',
      '   nrppppprn   ',
      '    nrppprn    ',
      '     nrrrn     ',
      '      nrn      ',
      '       n       '
    ],fruitColors={n:navy,m:mint,w:'#fffbe8',l:'#ffa6b9',p:'#f4537e',r:'#ba305c'};
    function drawHeartDrop(h,gold=false){
      const x=R(h.x),wave=reduced.matches?0:sin(h.age*5),y=R(h.y-1.6*wave);
      box(x-6,h.floor-1,13,2,'#140e30a8');
      dot(x,y,11,gold?'#ffd96455':'#ff81a82a');
      for(let j=0;j<fruit.length;j++){
        for(let i=0;i<15;i++){
          const pixel=fruit[j][i];
          const fill=gold?({n:'#ffda70',m:'#ffeb9b',w:'#fffceb',l:'#ffe6aa',p:'#ff9b37',r:'#ae4c26'})[pixel]:fruitColors[pixel];
          if(fill)box(x+i-7,y+j-8,1,1,fill)
        }
      }
      if(gold){dot(x,y-1,4,navy);star(x,y-1,3,amber);star(x,y-11,2,cream)}
      star(x-10,y-4+2*wave,wave>.3?2:1,amber);
      star(x+9,y+2-3*wave,wave<-.3?2:1,cream)
    }
    function fx(run){
      for(let o of run.fx){
        const q=clamp(o.age/o.life),x=o.x,y=o.y;
        g.save();g.globalAlpha=clamp((1-q)*3);
        if(o.kind==='points'){
          const xx=clamp(x,21,307),yy=y-9-q*16;
          txt(o.text,xx+1,yy+1,10,navy,'center');txt(o.text,xx,yy,10,o.color,'center')
        }else if(o.kind==='boost'){
          const d=5+14*(1-(1-q)**2);
          for(let j=0;j<24;j++){
            const a=j*PI/12;
            box(x+d*cos(a)-1,y+3*sin(a)+4*q,3,1,j<12?o.color:cream)
          }
          for(let s of [-1,1])star(x+s*(d-2),y-4-11*q,q<.6?2:1,s>0?o.color:amber)
        }else if(o.kind==='ground'||o.kind==='dust'){
          for(let s of [-1,1])for(let j=0;j<5;j++){
            const d=(5+6*j)*q*(o.kind==='ground'?1.2:.53);
            box(x+s*d,y-3-Math.sin(PI*q)*(3+j),3,2,j%2?cream:o.color)
          }
        }else{
          let big=['break','parry','kill'].includes(o.kind);
          for(let j=0;j<(big?12:7);j++){
            const d=(big?21:10)*(j%3===0?.54:1)*(1-(1-q)**2)+2;
            const u=x+cos(j*2.4)*d,v=y+sin(j*2.4)*d+(big?8*q*q:0);
            if(j%3===0)star(u,v,1+Number(big&&q<.65),o.color);else box(u,v,2,2,j%2?cream:o.color)
          }
        }
        g.restore();
      }
    }
    const inkByType={basic:mint,spin:'#91cdff',summon:amber};
    function token(x,y,key){
      const color=inkByType[key];
      if(key==='basic'){
        // Two raked blades above the white grip.
        for(let i=0;i<21;i++){
          const w=i<8?4:i<16?7:21-i;
          box(x-10+i,y+8-i,w,3,i<8?cream:'#27b59e');
          box(x-10+i,y+8-i,2,2,i<9?'#c1ffe6':mint);
          if(i>8&&i<19)box(x-5+i*.35,y+4-i,3,4,'#5aedac')
        }
      }else if(key==='spin'){
        for(const [r,c] of [[13,color],[12,navy],[10,'#416698'],[9,navy],[7,'#416698'],[6,navy],[4,mint],[1,navy]])dot(x,y,r,c);
        for(let d of [-1,1])for(let i=5;i<=8;i++)box(x+d*i-1,y-d*i,3,2,cream)
      }else{
        for(const d of [-1,1])for(let j=0;j<4;j++){
          box(x+5*d+(d<0?j*2-10:0),y-7+3*j,10-2*j,2,j%2?'#ed9360':amber)
        }
        dot(x-2,y+6,5,color);box(x+1,y-10,3,16,color);box(x+3,y-10,6,3,color);
        box(x-4,y+3,4,2,cream)
      }
      star(x+12,y-10,2,cream);star(x-13,y+8,1,color)
    }
    function drawChoice(r,selection=0){
      box(0,24,W,166,'#0b0929d9');
      cut(14,29,300,155,navy);cut(15,30,298,153,'#282449');
      for(const d of [-1,1]){
        box(164+(d<0?-117:60),45,57,1,'#695879');
        star(164+57*d,45,2,amber)
      }
      center('选择强化',45,14,cream);
      center('本局持续   ·   第 '+(r.rewards+1)+' 次 / 8',59,9,'#c6c4e8');
      r.options.forEach((key,i)=>{
        const x=r.options.length===1?98:i?172:24,on=i===selection||r.options.length===1;
        const d=PianoGame.upgrades[key],c=inkByType[key],lv=r.levels[key];
        cut(x,68,132,86,on?c:'#5b5681');cut(x+2,70,128,82,on?'#211e41':'#1a1834');
        cut(x+8,75,14,14,on?c:'#494766');txt(d.key,x+15,82,10,on?navy:cream,'center');
        if(on)arrow(x+120,82,1,c);
        token(x+66,90,key);
        txt(d.name,x+66,114,12,c,'center');
        const percent=n=>'+'+(R(r.bonusRate(key,n)*1000)/10)+'%';
        const desc=key==='basic'?'普攻':key==='spin'?'旋风':'葱降';
        txt(desc+'  '+percent(lv)+' → '+percent(lv+1),x+66,132,10,cream,'center',120);
        for(let j=0;j<3;j++)box(x+44+j*16,143,13,3,j<lv?c:j===lv?cream:'#484366')
      });
      center('← → 选择    J / Enter 拾取    或点击道具',169,10,cream)
    }
    function encore(r){
      const t=r.age;
      for(let j=0;j<8;j++){
        const x=42+j*35,on=t>.28+j*.44,y=55+10*cos(j*1.4+t*3)-j*1.3;
        if(!on)continue;
        const c=[mint,amber,'#ff9ccc','#b3a6ff'][j%4];
        dot(x,y,3,c);box(x+2,y-9,2,9,c);box(x+4,y-9,3,2,c);
        star(x-5,y-4,1,cream)
      }
      if(t>1.85)star(157,125+R(sin(t*7.85)),3,amber)
    }
    function hud(r){
      const p=r.p;
      box(0,0,W,24,navy);box(0,23,W,1,'#655688');
      txt(String(r.score).padStart(5,'0'),6,12,12,amber,'left',49);
      for(let j=0;j<p.maxHp;j++){
        const x=59+9*j;
        heart(x,9,j<p.hp);
        if(j>=6)box(x+1,16,6,1,amber)
      }
      cut(133,5,17,14,r.difficulty===8?amber:mint);
      txt('D'+r.difficulty,141,12,9,navy,'center',15);
      if(r.practice)txt('练习',154,12,9,'#ffb4d7');
      if(!r.config.boss){
        txt(code(r)+'   '+r.config.name+'   '+max(1,r.wave)+' / '+r.config.waves.length,320,12,10,r.chapter===2?amber:r.chapter===3?'#abd2ff':mint,'right',141);
        if(r.tempo>0){cut(6,28,67,16,navy);txt('加速  '+Math.ceil(r.tempo)+' 秒',39,36,10,amber,'center')}
      }else if(r.room===20){
        const w=r.enemy[0],maxHP=w?.maxHp??64*r.rules.hp,hp=w?.hp??maxHP;
        txt('吞音鲸  '+['','Ⅰ','Ⅱ','Ⅲ'][w?.part||1],177,12,10,cream);
        cut(223,8,78,8,'#493b67');box(225,10,74*hp/maxHP,4,w?.weak?amber:hp<=maxHP*.3?hot:mint);
        for(const f of [.3,.65])box(225+74*f,8,1,8,navy);
        txt(String(Math.ceil(hp)),321,12,10,cream,'right')
      }else if(r.room===16){
        for(let i=0;i<2;i++){
          const maxHP=24*r.rules.hp,hp=(i?r.mix?.pink:r.mix?.blue)?.hp??maxHP,c=i?'#ff75ab':'#68e7ff',y=3+i*10;
          txt(i?'粉箱':'蓝盘',178,y+4,9,hp?c:'#726c98');
          box(201,y,96,7,'#463754');box(201,y,96*hp/maxHP,7,c);box(201,y,96*hp/maxHP,1,cream);
          for(let j=1;j<4;j++)box(201+j*24,y,1,7,navy);
          txt(String(Math.ceil(hp)),320,y+4,9,hp?cream:'#726c98','right')
        }
      }else{
        txt(r.config.name,179,12,10,cream);
        const boss=r.enemy.find(e=>e.kind===r.config.boss),maxHP=boss?.maxHp??PianoGame.units[r.config.boss].hp*r.rules.hp;
        const hp=boss?.hp??(r.phase==='battle'?maxHP:0),cutoff=r.room===8?.4:.5;
        cut(233,8,87,8,'#493b67');box(235,10,83*hp/maxHP,4,hp<=maxHP*cutoff?'#ff698f':'#ffb657');
        box(235+83*cutoff,8,1,8,navy)
      }
      box(0,190,328,22,navy);box(0,190,328,1,'#716596');
      const k=(x,label)=>{box(x,195,13,13,'#544970');box(x+1,196,11,11,'#2b2553');txt(label,x+6.5,201,10,cream,'center')};
      const upgrades=r.difficulty>1;
      for(const [key,x,name,delay,col]of [['I',6,'旋风',p.spinCD,mint],['O',70,'葱降',p.summonCD,amber]]){
        k(x,key);txt(name,x+16,upgrades?199:201,10,delay>0?'#a39abe':col);
        if(delay>0)txt(Math.ceil(delay)+'s',x+58,201,10,cream,'right');
        else star(x+50,201,2,col)
      }
      if(upgrades){
        k(134,'J');txt('普攻',150,199,10,cream);
        for(let [x,key] of [[150,'basic'],[22,'spin'],[86,'summon']]){
          for(let j=0;j<3;j++)box(x+7*j,206,6,2,j<r.levels[key]?inkByType[key]:'#514968')
        }
      }
      k(178,'L');
      const full=p.energy===39;txt('♪',194,201,12,full?amber:mint);
      box(207,198,69,7,'#423b64');box(207,198,69*p.energy/39,7,full?amber:'#4cb6ba');
      box(207,198,69*p.energy/39,2,full?cream:mint);
      for(let i=1;i<10;i++)box(207+i*6.9,198,1,7,navy);
      txt(full?'开麦！':p.energy+'/39',319,201,10,full?amber:cream,'right')
    }
    function toast(s,top=31,c=cream){
      const w=min(300,26+[...s].reduce((a,k)=>a+(k.charCodeAt(0)<128?6:11),0));
      cut((328-w)/2,top,w,19,'#141333e6');center(s,top+9,10,c,w-8)
    }
    function banner(r,clock){
      if(r.phase==='clear'){
        const float=R(2.5*sin(clock*8));
        if(r.config.boss){
          if(r.age<1.7){
            toast(r.chapter===1?'找回鼓点！  发条工坊已解锁':r.chapter===2?'找回节拍！  风铃钟塔已解锁':r.chapter===3?'找回和声！  霓虹电音城已解锁':'找回电子伴奏！  星灯剧场已解锁',35,amber);
            if(r.healed>0)toast('回复 '+r.healed+' 颗心',58,mint)
          }else toast((r.chapter===1?'第二章  发条工坊':r.chapter===2?'第三章  风铃钟塔':r.chapter===3?'第四章  霓虹电音城':'第五章  星灯剧场')+'  ·  向右前进  D →',34,mint);
        }else toast((r.starHeart?'星心可增加生命上限   ·   ':r.pickup?'还有爱心可拾取   ·   ':r.untouched?'无伤 +'+r.scoreFor(200)+'   ·   ':'')+'向右前进  D →',34,mint);
        for(let j=0;j<3;j++)arrow(292+j*8+float,128,1,j===2?cream:amber);
        return
      }
      if(r.finished)return;
      if(r.room===12&&r.wind){
        for(let j=0;j<4;j++)arrow(r.wind>0?16+j*8:312-j*8,38,r.wind,j%2?mint:cream);
      }
      if(r.room===20&&r.age>=1){
        const w=r.enemy[0];
        if(w&&['staffCue','sounding'].includes(w.state)){
          const s=w.safe===178?'站在地面':w.safe===148?'站上两侧低台':'站上中央高台';
          cut(106,26,116,16,navy);center(s,34,10,mint);return
        }
        const s=r.hintTime>0?r.note:r.tipTime>0?r.tip:'';
        if(s&&r.p.y>=80){cut(68,26,192,16,navy);center(s,34,10,r.hintTime>0?amber:mint,183)}
        return
      }
      if(r.p.y<110&&![9,12,17].includes(r.room))return;
      if(r.room===12&&r.age>=1&&(r.hintTime>0||r.tipTime>0)){
        const b=r.enemy[0],left=!b||b.x>=164,x=left?5:205;
        if(r.p.y<105&&Math.abs(r.p.x-x-59)<73)return;
        const s=r.hintTime>0?r.note:r.tip;
        cut(x,28,118,17,'#141333ec');txt(s,x+59,36,10,r.hintTime>0?amber:mint,'center',111);return
      }
      if((r.room===9||r.room===17)&&r.p.y<110&&r.p.x>81&&r.p.x<247)return;
      if(r.hintTime>0)toast(r.note,31,amber);
      else if(r.age<1.0){
        cut(95,54,138,39,'#171432f2');center(r.config.boss?'B O S S':code(r),64,9,r.config.boss?hot:mint);
        center(r.config.name,81,14,cream)
      }else if(r.tipTime>0&&r.tip)toast(r.tip,30,mint);
    }
    function drawStage(run,clock){
      const r=run,p=r.p,room=r.room;
      if(r.phase==='win'){
        StarTheatre.finale(g,r,blit);
        if(r.encore)encore(r);
        center(r.age>4.65?'失声的八音盒   ·   '+(r.encore?'八音合奏':'五声合奏'):'主旋律回来了！',12,12,amber);
        center((r.practice?'练习  ·  ':'')+'Enter  /  空格    跳过谢幕',201,10,mint);return
      }
      if(r.phase==='travel'){
        const u=smooth(r.age/1.95),off=R(328*u),px=R(lerpTravel(u));
        g.save();g.translate(-off,0);scenery(g,room,clock,r.platforms,room===19?1.5:1,off);
        g.translate(328,0);scenery(g,room+1,clock,PianoGame.rooms[room+1].platforms,-1,off-328);g.restore();
        const rise=PianoGame.rooms[room+1].startHigh?smooth((u-.22)/.65):0;
        const height=PianoGame.rooms[room+1].valley?32*smooth((u-.32)/.32):r.config.valley?32*(1-smooth((u-.32)/.32)):96*rise;
        if(rise>0&&rise<1){
          for(let j=0;j<8;j++)star(px-8-j*5,178-height+j*2+4*sin(j+clock*12),1+j%2,j%2?mint:amber);
          blit('jump',px,178-height-9*sin(rise*PI),1,.13+.51*rise,false)
        }else blit('run',px,178-height,1,r.age);
        toast(room===4?'第二章   ·   发条工坊':room===8?'第三章   ·   风铃钟塔':room===12?'第四章   ·   霓虹电音城':room===16?'第五章   ·   星灯剧场':'下一站   '+PianoGame.rooms[room+1].name,rise>.8?142:41,amber);hud(r);return
      }
      g.save();g.beginPath();g.rect(0,24,328,166);g.clip();
      // One shared impulse per impact. The fixed HUD never moves.
      if(!reduced.matches){
        if(r.impact>0)g.translate(r.impactSide*(r.impact>.025?1:-1),0);
        else if(r.shake>0)g.translate(0,clamp(R(sin(r.time*177)*r.shake*8),-1,1))
      }
      // Ease into vertical tracking only above the second tier.
      const high=max(0,88-p.y),pan=R(high<12?high*high/24:high-6);
      const owl=room===12?r.enemy.find(e=>e.kind==='owl'):null;
      scenery(g,room,clock,r.platforms,r.phase==='clear'||r.phase==='win'?r.age:-1,0,pan,r.wind||(owl?.state==='windCue'?owl.gust:0));
      g.translate(0,pan);
      if(room===8){
        const maestro=r.enemy.find(e=>e.kind==='conductor');
        Atelier.stageProps(g,maestro,r.time);telegraph(r,maestro)
      }
      if(owl)owlSigns(r,owl);
      if(r.mix)djSigns(r);
      const whale=room===20&&r.enemy[0];
      if(whale&&!r.finished)StarTheatre.signs(g,r,whale);
      if(r.chapter>=2&&!r.config.boss){
        for(const e of r.enemy)if(e.state==='spawn'&&e.span-e.age<.30){
          arrow(e.dir>0?6:321,e.y-14,e.dir,amber)
        }
      }
      if(p.act?.id==='sing')box(0,24-pan,328,166,'#1a0b387d');
      for(const e of r.enemy)drawEnemy(e,r);
      if(whale&&!r.finished)StarTheatre.staff(g,r,whale);
      if(r.pickup)drawHeartDrop(r.pickup);
      if(r.starHeart)drawHeartDrop(r.starHeart,true);
      drawHero(r);
      for(const s of r.shots)shot(s,clock);
      fx(run);
      g.restore();hud(r);banner(r,clock);
    }
    const lerpTravel=u=>304-260*u;
    function title(ui){
      const {pick,clock:t,top:score,completed,difficulty:d}=ui;
      const locked=d>completed+1,full=completed===8;
      const tone=d===8?'高音 Do':PianoGame.difficulties[d].name;
      g.drawImage(cover,0,0);
      for(let i=0;i<6;i++)star(155+(i*47)%162,14+(i*39)%134,sin(t*4+i)>.24?2:1,i%2?amber:cream);
      cut(149,7,59,17,navy);cut(150,8,57,15,'#403461');
      cut(153,10,12,11,mint);txt('H',159,16,9,navy,'center');
      txt('帮助',185,16,10,cream,'center');
      if(full){
        // The gold note is a purely cosmetic keepsake.
        dot(249,66,5,navy);dot(249,66,4,amber);dot(249,65,2,cream);
        box(250,52,4,14,navy);box(251,53,2,13,amber);box(253,54,6,4,navy);
        box(253,54,5,2,amber);box(257,56,2,3,amber);star(246,55,sin(t*5)>0?2:1,cream);
        cut(212,7,109,17,navy);txt('八音合奏  R 重听旋律',266,16,9,amber,'center',103)
      }
      const rate=PianoGame.difficulties[d].scoreRate,rateY=full?25:7;
      cut(218,rateY,91,17,navy);cut(219,rateY+1,89,15,'#403461');
      txt('得分 ×'+rate,263,rateY+9,10,amber,'center');
      for(const [i,y]of [132,161].entries()){
        const on=pick===i,c=locked?'#393455':on?'#ffe881':'#423768';
        cut(23,y-1,118,26,navy);cut(25,y+1,114,22,on&&!locked?'#ef8250':'#8264a1');
        cut(25,y+1,114,19,c);box(30,y+2,104,1,on&&!locked?'#fffcbd':'#70609b');
        if(on)arrow(40+R(sin(t*7)*1.3),y+10,1,locked?'#c0b8df':'#492342');
        txt(i?'章节练习':'正式挑战',85,y+10,12,locked?'#aba4c7':on?'#332047':cream,'center')
      }
      // The eight playable notes double as a permanent clear record.
      cut(145,163,176,28,navy);box(320,175,8,15,navy);
      for(let i=1;i<=8;i++){
        const x=149+(i-1)*21,cleared=i<=completed,active=d===i,open=i<=completed+1;
        const key=cleared?amber:open?mint:'#56496f';
        if(active)cut(x-1,159,22,30,cream);
        const y=active?161:166;
        box(x,y,20,188-y,key);box(x,y,20,2,open?cream:'#8977a5');
        box(x,186,20,2,cleared?'#c27942':open?'#2ba99c':'#3d355d');
        if(cleared)star(x+10,y+6,2,'#84404d');
        if(!open){box(x+7,y+6,6,3,'#ddd3ec');box(x+8,y+3,4,4,'#ddd3ec');box(x+9,y+4,2,2,key)}
        if(active&&open&&!cleared)box(x+6,y+5,8,2,navy);
        txt(PianoGame.difficulties[i].name,x+10,active?178:181,9,open?navy:'#e1d9f2','center',17)
      }
      box(0,190,328,22,navy);
      txt(locked?'通关难度 '+(d-1)+' 后解锁':'↑↓ 选择   Enter 开始',6,201,10,locked?amber:cream,'left',104);
      cut(113,193,98,16,locked?'#68547c':d<=completed?amber:mint);
      const ink=locked?cream:navy;
      arrow(121,201,-1,ink);arrow(202,201,1,ink);
      txt('难度 '+d+' '+tone,162,201,10,ink,'center',66);
      txt(locked?'← → 切换难度':'最高  '+String(score).padStart(5,'0'),320,201,10,locked?cream:amber,'right',100)
    }
    function select(pick,clock,unlocked,difficulty){
      const chapter=1+Math.floor(pick/4),index=1+(chapter-1)*4;
      scenery(g,index,clock,PianoGame.rooms[index].platforms,-1);
      box(0,0,W,H,'#101130c9');box(0,0,W,25,navy);
      txt('章节练习  ·  难度 '+difficulty+'  ·  得分 ×'+PianoGame.difficulties[difficulty].scoreRate,10,12,11,mint);txt('练习不计入最高分',318,12,10,'#d0c6f6','right');
      for(let ch=0;ch<5;ch++){
        const lock=ch+1>unlocked,x=3+65*ch,col=[mint,amber,'#aecfff','#ff92c1','#ffe3a1'][ch];
        cut(x,30,62,143,ch+1===chapter?col:'#61587d');
        cut(x+1,31,60,141,'#1c1936');cut(x+3,33,56,34,['#27304f','#483042','#2d3561','#462750','#483050'][ch]);
        txt('0'+(ch+1),x+7,43,10,col);
        if(lock){box(x+21,43,6,5,col);box(x+22,40,4,4,col);box(x+23,41,2,2,navy)}
        txt(PianoGame.chapters[ch+1],x+31,60,10,col,'center',54);
        for(const kind of [['knight'],['conductor'],['owl'],['vinyl','speaker'],['whale']][ch]){
          g.save();g.translate(x+(kind==='vinyl'?36:kind==='whale'?35:kind==='speaker'?51:43),53);
          if(lock)g.globalAlpha=.55;
          const enemy={kind,dir:-1,x:0,y:0,state:ch===1?'baton':'idle',age:clock%1,span:1,shield:ch?0:3,hp:24};
          if(kind==='whale')StarTheatre.whale(g,enemy,clock,.275);
          else{g.scale(.32,.32);PianoEnemies.draw(g,enemy,clock)}
          g.restore()
        }
        for(let j=0;j<4;j++){
          const i=j+4*ch,y=71+j*25,on=pick===i;
          cut(x+3,y,56,22,on?col:lock?'#24223e':'#302953');
          txt(PianoGame.rooms[i+1].name,x+31,y+11,10,on?navy:lock?'#a49fbd':j===3?'#ffadc1':cream,'center',53)
        }
      }
      box(0,177,W,35,navy);
      const next=chapter>unlocked?chapter:unlocked+1;
      center(unlocked===5?'F 充能   ·   L 开麦   ·   练习可连续过关':
        '击败'+PianoGame.rooms[4*(next-1)].name+'解锁第'+'一二三四五'[next-1]+'章，练习胜利也有效',185,10,amber);
      center('方向键选择    Enter 开始    Esc 返回',202,10,cream)
    }
    function pauseCard(r){
      box(0,0,W,H,'#090922ae');cut(32,22,264,168,mint);cut(34,24,260,164,navy);
      center('已暂停',44,16,mint);
      center((r.practice?'练习':'正式')+'  ·  难度 '+r.difficulty+'  ·  '+code(r)+' '+r.config.name,65,10,cream);
      if(r.difficulty>1){
        for(const [i,k] of ['basic','spin','summon'].entries()){
          const x=41+83*i,boost=PianoGame.upgrades[k];
          cut(x,79,80,32,'#302953');
          txt(boost.key+'  '+boost.name,x+40,88,9,cream,'center');
          txt('Lv.'+r.levels[k]+'  +'+Math.round(r.bonusRate(k)*10000)/100+'%',x+40,102,10,amber,'center',76)
        }
      }else center('难度 2 起可在清场后选择强化',95,10,blue);
      center('P / 空格   继续战斗',128,11,amber);
      center('H   招式表       Esc   退出选项',148,10,cream);
      center('得分 ×'+r.rules.scoreRate+'   ·   '+(r.practice?'练习不入榜':'可结算或暂时退出'),170,9,'#c6bee3')
    }
    function result(r,top,justCleared,pending){
      const win=r.phase==='win',settled=r.phase==='settle';
      box(0,0,328,212,'#14122bc4');
      cut(26,18,276,176,win?amber:settled?mint:hot);cut(28,20,272,172,navy);
      const heading=win?(r.practice?'练习通关！':'五章通关！'):settled?(r.practice?'练习结束':'本局结算'):'演奏中断';
      center(heading+'  ·  '+code(r),37,16,win?amber:settled?mint:hot);
      center('难度 '+r.difficulty+'  ·  '+(r.practice?'章节练习':'正式挑战  ·  本档最高 '+top),57,10,mint);
      center(String(r.score).padStart(5,'0'),78,21,cream);
      center('基础分 '+r.baseScore+'   ×   '+r.rules.scoreRate,97,10,amber);
      center('击败 '+r.stats.kills+'    反弹 '+r.stats.parries+'    无伤 '+r.stats.clean+' 关',114,10,blue);
      const info=r.practice?'练习成绩不入榜':pending?'成绩待同步':'成绩已提交';
      cut(68,128,192,25,'#312c52');
      center(info,140,11,r.practice?cream:pending?amber:mint);
      const reward=r.difficulty===8?'八音合奏已解锁':'已解锁难度 '+(r.difficulty+1);
      center((justCleared?reward+'   ·   ':'')+'正在返回游戏列表',171,10,justCleared?amber:cream)
    }
    return function draw(ui){
      box(0,0,328,212,navy);
      if(ui.page==='home')title(ui);
      else if(ui.page==='select')select(ui.pick,ui.clock,ui.unlocked,ui.difficulty);
      else if(ui.run){
        drawStage(ui.run,ui.run.time);
        if(ui.run.phase==='choice'&&ui.page!=='result')drawChoice(ui.run,ui.choice);
        if(ui.paused&&ui.page!=='result')pauseCard(ui.run);
        if(ui.page==='result')result(ui.run,ui.top,ui.justCleared,ui.pending)
      }
    }
  }
  return {preload,renderer}
})();
