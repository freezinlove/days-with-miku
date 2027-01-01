import { PianoEnemies } from './enemies.js';

// Starlight Theatre. The painted sets are cached at the native pixel grid.
// Only the ropes, lamps, players and score move between frames.
export const StarTheatre=(()=>{
  const {round:R,cos,sin,PI,abs,sqrt,min,max}=Math,tau=PI*2,cache=new Map();
  const ink='#110f2c',night='#241b46',plum='#533260',bronze='#995346',gold='#f4ad50',
    butter='#ffe693',cream='#fff8d7',aqua='#89ffe2',coral='#ff7d91',lavender='#a493df';
  let g;
  const sat=v=>min(1,max(0,v)),ease=v=>sat(v)**2*(3-2*sat(v));
  function b(x,y,w,h,c){g.fillStyle=c;g.fillRect(R(x),R(y),R(w),R(h))}
  function pad(x,y,w,h,r,c){
    b(x+r,y,w-2*r,h,c);b(x,y+r,w,h-2*r,c);
    for(let i=1;i<r;i++){b(x+r-i,y+i,w-2*r+2*i,1,c);b(x+r-i,y+h-i-1,w-2*r+2*i,1,c)}
  }
  function line(x,y,u,v,c,w=1){
    const n=max(1,abs(R(x-u)),abs(R(y-v))),k=Math.floor(w/2);
    for(let i=0;i<=n;i++)b(x+(u-x)*i/n-k,y+(v-y)*i/n-k,w,w,c)
  }
  function oval(x,y,r,h,c){
    r=R(r);h=max(1,R(h));
    for(let j=-h;j<=h;j++){const a=R(r*sqrt(1-(j/h)**2));b(x-a,y+j,2*a+1,1,c)}
  }
  function ring(x,y,r,c,step=1){
    for(let i=0;i<360;i+=step){
      const a=i*PI/180;
      b(x+r*cos(a),y+r*sin(a),1,1,c)
    }
  }
  function gem(x,y,n,c){
    for(let j=0;j<n;j++){b(x-j,y-n+j,2*j+1,1,c);b(x-j,y+n-j,2*j+1,1,c)}
    b(x-n,y,2*n+1,1,c)
  }
  function spark(x,y,n,c){
    b(x-n,y,n*2+1,1,c);b(x,y-n,1,n*2+1,c);
    if(n>=3)b(x-1,y-1,3,3,c);b(x,y,1,1,cream)
  }
  function note(x,y,c,d=1){
    oval(x,y,3*d,2*d,c);b(x+d,y-10*d,2*d,10*d,c);b(x+2*d,y-10*d,4*d,2*d,c);b(x+5*d,y-9*d,2*d,3*d,c)
  }
  function curtains(width){
    for(let d of [1,-1]){
      g.save();if(d===-1){g.translate(328,0);g.scale(-1,1)}
      for(let j=0;j<158;j++){
        const y=24+j,w=R(width*(.46+.54*(1-sin(j/181*PI))))+max(0,29-j);
        b(-3,y,w+5,1,ink);
        for(let i=0;i<6;i++){
          const s=w/6,x=i*s;
          b(x,y,s+1,1,'#49204c');b(x+.12*s,y,s*.58,1,'#833268');b(x+.27*s,y,s*.18,1,'#b44f78')
        }
        b(w-2,y,1,1,'#e19568');b(w,y,1,1,'#eeba73')
      }
      for(let j=0;j<3;j++)for(let i=0;i<58;i++){
        const w=164-i*2.72-j*13;
        const y=25+R(26*sin(i*PI/60)+j*4);
        b(w-2,23,4,y-23,['#311a46','#502454','#71305c'][2-j]);
        b(w-1,y,4,1,j===2?'#db925d':'#8f4c58');
        if(j===2&&i%5===0){b(w,y+1,1,5,gold);gem(w,y+6,1,butter)}
      }
      b(0,105,width*.47+2,7,ink);b(0,106,width*.47+1,4,'#d98a50');
      gem(width*.47,108,5,gold);gem(width*.47,108,2,butter);
      b(width*.47,111,1,13,gold);gem(width*.47,125,2,gold);
      g.restore()
    }
  }
  function set(room){
    const canvas=document.createElement('canvas');canvas.width=328;canvas.height=212;
    g=canvas.getContext('2d');const z=room-17;
    const sky=g.createLinearGradient(0,27,0,178);
    sky.addColorStop(0,'#15133e');sky.addColorStop(.65,['#533d83','#305388','#774887','#303d83'][z]);
    sky.addColorStop(1,['#b36d88','#b37db5','#df8871','#b35eb3'][z]);b(0,0,328,212,sky);
    for(let i=0;i<116;i++){
      const x=i*101%328,y=i*i*13%143+29;
      if(i%13===0)spark(x,y,2,'#d5afe0');else b(x,y,1,1,'#a8a2ec')
    }
    if(room===17){
      for(const x of [47,116,185,254]){
        oval(x,95,27,45,'#2c2056');b(x-27,94,55,85,'#2c2056');
        oval(x,94,23,40,'#855579');oval(x,93,21,39,'#453775');b(x-21,94,43,84,'#453775');
        for(let j=0;j<7;j++)b(x-18+6*j,91+j%3*7,3,78,'#604c92');
        b(x-1,53,3,90,'#271e51');b(x-22,90,45,3,'#281d4a');gem(x,77,7,'#cb8959');gem(x,77,5,'#552e65');
        for(const d of [-1,1]){b(x+28*d-4,43,9,136,'#291942');b(x+28*d-3,47,2,129,'#a35c65')}
      }
      for(let i=0;i<2;i++){
        const x=70+153*i;
        for(let j=0;j<4;j++)b(x+j*8,25,1,85+6*j,'#b28b75');
        for(let j=0;j<3;j++){pad(x-4,113+j*18,33,17,2,'#2d2145');b(x-2,115+j*18,29,1,'#b97165')}
      }
    }else{
      const radius=[0,36,48,62][z];
      for(let r of [radius+8,radius+6,radius-2])ring(164,104,r,'#a88ac5',r===radius-2?5:1);
      for(let j=0;j<24;j++){
        const a=j*PI/12;
        line(164+radius*cos(a),104+radius*sin(a),164+(radius+5)*cos(a),104+(radius+5)*sin(a),'#e1b076',j%3?1:2)
      }
      if(room===18){
        oval(164,94,28,28,'#dac5ce');oval(174,85,26,26,'#37478b');
        for(let x of [35,104,224,293]){
          for(let d of [-7,7])b(x+d,24,2,155,'#221941');
          for(let y of [63,116]){
            oval(x,y,13,13,ink);oval(x,y,11,11,'#967691');oval(x,y,9,9,'#352450');
            oval(x,y,5,5,'#735c87');gem(x,y,2,butter)
          }
        }
      }else if(room===19){
        for(let j=-7;j<=7;j++){
          const x=160+j*10,y=68+abs(j%4)*8;
          pad(x,y,9,112,3,'#242044');b(x+2,y+2,5,104,'#aa777d');b(x+3,y+7,2,88,'#604165');b(x+2,y+11,5,3,'#563053')
        }
        oval(164,101,21,21,night);ring(164,101,19,'#ce9266');note(160,108,'#e9b174',2)
      }else{
        for(let j=0;j<12;j++){
          const a=j*PI/6,x=164+54*cos(a),y=104+54*sin(a);
          gem(x,y,3,'#ddad87');gem(x,y,1,'#fff0b3')
        }
        for(let j=0;j<7;j++){
          const r=49-j*5;
          for(let i=0;i<32;i++){const a=i/5+j*.2;b(164+r*cos(a),104+r*sin(a),1,1,'#bb9bd4')}
        }
      }
    }
    for(let j=0;j<3;j++)for(let i=0;i<38;i++){
      const x=i*10-13,y=161-j*4+(i*53)%11,r=6+i%7;
      oval(x,y,r,r,['#4d3270','#674980','#493674'][j])
    }
    b(0,162,328,25,'#201940');
    for(let i=0;i<44;i++){
      const y=154+(i*3)%8;
      oval(i*8,y+4,5,6,'#201940');b(i*8-3,y-3,2,2,'#493870')
    }
    curtains([56,39,65,52][z]);
    cache.set(room,canvas);return canvas
  }
  function floor(x,y,w,clear){
    const a=clear?aqua:butter;
    pad(x-1,y-2,w+2,13,3,ink);b(x+1,y,w-2,3,clear?'#41bfb5':'#e3844d');b(x+3,y,w-6,1,a);
    b(x+3,y+4,w-6,4,'#513359');
    for(let j=x+5;j<x+w-5;j+=8){b(j-1,y+4,4,4,ink);b(j,y+5,2,2,a)}
    for(let u of [x+3,x+w-4]){gem(u,y+2,4,ink);gem(u,y+2,3,gold);gem(u,y+2,1,cream)}
    gem(x+w/2,y+8,4,ink);gem(x+w/2,y+8,2,a)
  }
  function musicBox(open,t){
    const top=144-R(48*open);
    b(119,top,90,150-top,ink);b(121,top+1,86,147-top,'#ad6d4c');b(124,top+3,80,143-top,'#493065');
    b(126,top+4,76,141-top,'#271f56');
    if(open>.55){
      oval(164,top+20,17,15,'#64426b');oval(164,top+20,15,13,'#302356');
      for(let j=0;j<5;j++)b(128,top+12+j*4,72,1,'#bc8485');
      note(162,top+25,butter);
      for(let i=0;i<6;i++)spark(137+i*11,top+37-(t*27+i*17)%40,1,gold)
    }
    pad(111,141,106,31,4,ink);pad(114,142,100,24,4,'#9e584b');
    b(114,144,100,3,gold);b(118,149,92,15,'#31214c');b(118,162,92,2,gold);
    for(let x=120;x<209;x+=6){b(x,149,5,9,'#dfbd92');if(x%18)b(x+3,149,2,5,ink)}
    gem(164,155,8,ink);gem(164,155,6,gold);gem(164,155,3,'#99485c')
  }
  function draw(context,room,t,platforms,age=-1,scroll=0,pan=0){
    const layer=cache.get(room)||set(room);g=context;g.save();
    g.beginPath();g.rect(0,0,328,212);g.clip();g.drawImage(layer,0,0);
    for(let i=0;i<9;i++){
      const x=35+32*i+3*sin(t*1.4+i),y=45+9*(i%3)+sin(t*2+i)*2;
      line(35+32*i,26,x,y,'#957293');gem(x,y,4,bronze);gem(x,y,3,gold);spark(x,y,2,cream)
    }
    for(let i=0;i<16;i++){
      const x=i*71%290+18,y=45+(t*4+i*47)%115;
      spark(x,y,sin(t*2+i)>0?1:0,lavender)
    }
    if(room===18)for(const l of platforms){
      for(let x of [l.x+7,l.x+l.w-8]){b(x,26,1,l.y-25,'#614673');b(x+1,26,1,l.y-25,'#cab292')}
    }
    if(room>=19){
      for(let d of [-1,1]){
        g.fillStyle='#fff5b81a';g.beginPath();g.moveTo(164+94*d,28);
        g.lineTo(139+d*(35+28*sin(t*.74)),180);g.lineTo(189+d*(35+28*sin(t*.74)),180);g.fill()
      }
      if(room===19&&age>=0){b(0,23,328,160,'rgba(15,8,35,'+(.83*ease(age/.8))+')');musicBox(ease((age-.42)/.95),t)}
    }
    b(0,24,328,166,room===20?'#140d366c':'#140d364e');
    g.translate(0,pan);
    b(0,176,328,23,ink);b(0,178,328,2,'#ffc579');b(0,181,328,9,'#7a3e52');
    for(let i=-1;i<24;i++){
      const x=i*15-R(scroll)%15;
      b(x,182,14,8,night);b(x+3,183,8,4,bronze);b(x+4,183,6,3,butter);b(x+5,183,4,1,cream)
    }
    for(const l of platforms)floor(l.x,l.y,l.w,age>=0);
    g.restore()
  }
  function whale(context,e,t,scale=1){
    g=context;g.save();g.translate(R(e.x),R(e.y));g.scale(scale*e.dir,scale);
    const st=e.state,part=e.part||1,u=sat(e.age/e.span),weak=e.weak,flash=e.flash>0,
      inhale=st==='inhale'||st==='breathCue',tail=st==='tailCue'||st==='tailBeats',
      bob=R(sin(t*4)*2),j=tail?st==='tailCue'?-10*u:-10*cos(6.76*e.age):4*sin(t*3),
      blue=flash?cream:part===3?'#6752b5':part===2?'#416fba':'#378bbb',
      dark=flash?'#c0b2de':'#323273',teal=flash?cream:part===3?'#ef92e0':'#70e8eb',
      light=flash?cream:'#c5f9f3',edge=weak?gold:teal;
    if(st==='spawn'){const q=.3+.7*ease(u*1.7);g.scale(q,q)}
    // Jointed tail and brass speaker.
    for(let i=0;i<17;i++){
      const q=i/16,y=-22+bob+(j-14)*q*q;
      b(-42-i*2,y-8,5,18,ink);b(-41-i*2,y-6,4,13,i%4?blue:gold);
      b(-41-i*2,y-5,4,3,i%4?teal:butter)
    }
    const ty=R(-37+j);
    for(let d of [-1,1]){
      for(let i=0;i<14;i++){
        const w=R(9-8*(i/14)**2),x=-70-i*.65;
        b(x-w-1,ty+d*(i+5),w*2+3,3,ink);b(x-w+1,ty+d*(i+5),w*2-1,2,blue);
        b(x-w+2,ty+d*(i+5),3,1,teal)
      }
    }
    oval(-72,ty,13,13,ink);oval(-72,ty,11,11,gold);oval(-72,ty,9,9,dark);
    oval(-72,ty,6,6,ink);oval(-72,ty,4,4,tail?butter:teal);b(-74,ty-2,3,2,cream);
    // The piano-key belly turns into an opening jaw at the front.
    oval(-27,-25+bob,35,25,ink);oval(-18,-23,35,24,ink);
    oval(-27,-25+bob,33,23,blue);oval(-18,-23,33,22,blue);
    oval(-19,-15,31,15,ink);oval(-19,-15,29,13,light);
    for(let i=0;i<9;i++){
      const x=-39+5*i,h=R(10-abs(i-4)*.8);
      b(x,-13,1,h,blue);if(![0,3,7].includes(i))b(x-1,-13,3,5,night)
    }
    oval(-19,-29,34,16,blue);oval(-26,-35+bob,25,11,blue);
    for(let i=0;i<32;i++){
      const x=-49+i*2,y=-36-R(10*sin(i*PI/31))+bob;
      b(x,y,2,2,teal)
    }
    b(-22,-42+bob,13,2,light);b(-7,-40+bob,4,2,light);
    for(const x of [-44,-35,-26,-17]){b(x,-32,3,3,dark);b(x,-32,2,2,light)}
    const mouth=inhale?R(7+4*(st==='breathCue'?u:1)):weak?9:st==='bubbles'?8:4;
    oval(3,-13,14,mouth+3,ink);oval(3,-13,12,mouth+1,edge);oval(3,-13,11,mouth,night);
    if(!weak)oval(4,-13+mouth*.54,6,max(1,mouth*.32),'#e05f83');
    if(mouth>=7){b(-4,-13-mouth,4,3,cream);b(6,-13-mouth,4,3,cream)}
    const ey=-27;
    oval(-1,ey,7,7,ink);oval(-1,ey,6,6,gold);oval(-1,ey,5,5,night);
    if(weak||flash){line(-4,ey-2,1,ey+1,cream,2);line(-4,ey+2,1,ey-1,cream,2)}
    else if(e.happy){line(-4,ey,-1,ey-3,cream,2);line(-1,ey-3,2,ey,cream,2)}
    else if(part===3){line(-4,ey-2,2,ey+1,coral,3);b(0,ey,2,2,cream)}
    else {oval(0,ey,3,4,teal);b(0,ey-3,2,2,cream);b(-1,ey+2,2,1,cream)}
    b(-15,-21,6,2,'#ff9a9e');b(-13,-23,5,2,'#ffbdaf');
    // Hinged vinyl fin, rotating grooves and tone arm.
    const fx=-34,fy=-20+R(3*sin(4*t));
    for(let i=0;i<=14;i++){b(fx-22+i,fy+10-i*.76,6,5+i*.4,ink);b(fx-20+i,fy+12-i*.76,4,2,teal)}
    for(let i=0;i<6;i++)oval(fx,fy,[15,13,11,9,7,4][i],[14,12,10,8,6,4][i],[ink,gold,night,'#665083',ink,teal][i]);
    for(let d of [-1,1])line(fx+d*cos(t*4)*6,fy+d*sin(t*4)*6,fx+d*cos(t*4)*10,fy+d*sin(t*4)*10,light,2);
    gem(fx,fy,2,butter);line(fx-10,fy-10,fx-8,fy-1,gold,2);line(fx-8,fy-1,fx-4,fy+4,gold,2);
    // Small imperial crown with a singing star.
    const cy=-47+bob;
    pad(-35,cy-3,24,7,2,ink);b(-33,cy-1,20,3,gold);
    for(let i=-1;i<=1;i++){
      const x=-23+8*i,y=cy-10+3*abs(i);
      line(x,cy-1,x+2*i,y,ink,6);line(x,cy-2,x+2*i,y,gold,3);
      gem(x+2*i,y,3,bronze);gem(x+2*i,y,2,i?butter:teal)
    }
    gem(-23,cy-1,4,bronze);gem(-23,cy-1,2,part===3?coral:cream);
    if(weak){
      note(1,-9,gold);spark(4,-16,2,cream);
      for(let j=0;j<3;j++){const a=t*5+j*tau/3;spark(-24+19*cos(a),-60+sin(a)*4,2,butter)}
    }
    g.restore()
  }
  function signs(context,r,e){
    g=context;
    const t=r.time,st=e.state,q=sat(e.age/e.span),x=e.x,y=e.y-14,d=e.dir;
    if(st==='spawn'||st==='submerge'){
      if(st==='spawn')musicBox(ease(e.age*3),t);
      const cx=st==='submerge'?e.nextX:164;
      for(let j=0;j<7;j++){
        const u=(t*1.3+j/7)%1;
        spark(cx-28+j*9+4*sin(j+t*6),174-40*u,2,j%2?butter:aqua)
      }
    }
    if(st==='blowCue'){
      for(let j=1;j<=13;j++)b(x+(e.aimX-x)*j/14,y+(e.aimY-y)*j/14,2,2,aqua);
      if(e.attack==='fan'){
        const a=Math.atan2(e.aimY-y,e.aimX-x);
        for(let offset of [-.35,.35])for(let j=18;j<280;j+=12){
          const px=x+cos(a+offset)*j,py=y+sin(a+offset)*j;
          if(px<1||px>326||py<25||py>177)break;
          b(px,py,2,2,aqua)
        }
      }
      for(let i=-1;i<2;i++){oval(x+d*26,y+i*15,5,5,ink);oval(x+d*26,y+i*15,4,4,aqua);oval(x+d*26,y+i*15,3,3,night)}
    }
    if(st==='tailCue'||st==='tailBeats'){
      for(let j=0;j<e.beats;j++){
        const u=x-69*d+14*d*j;
        oval(u,62,6,6,ink);oval(u,62,4,4,e.fired>j?plum:gold);if(j>=e.fired)spark(u,62,2,cream)
      }
      if(e.fired<e.beats)for(let i=0;i<11;i++){
        const px=(d>0?4:324)+d*(i*29+(t*50)%27);
        for(let j=-3;j<=3;j++)b(px-abs(j)*d,170+j,2,1,butter)
      }
    }
    if(st==='rain'){
      for(let j=e.fired;j<3;j++){
        const a=e.marks[j],left=.8+j*.22-e.age;
        b(a-12,24,25,154,'#ff768233');
        for(let d of [-1,1])b(a+12*d,28,1,149,left<.25?cream:coral);
        b(a-12,175,25,2,coral);gem(a,48,7,ink);gem(a,48,5,coral);
        b(a-1,45,2,5,cream);b(a-1,51,2,1,cream);
        for(let k=0;k<3;k++)for(let j=-4;j<=4;j++)b(a+j,68+(k*30+t*80)%95-abs(j),1,2,butter)
      }
    }
    if(st==='breathCue'||st==='inhale'){
      b(x-23,146,46,30,'#ff56635c');b(x-23,175,46,2,coral);
      for(let i=0;i<12;i++){
        const u=(t*(st==='inhale'?1.4:.69)+i/12)%1,sign=i%2?1:-1;
        const px=x+(sign>0?325-x:-x)*(1-u),py=y-abs(sin(i*3.3))*44*(1-u);
        for(let j=-3;j<=3;j++)b(px+abs(j)*sign,py+j,2,1,i%3?butter:cream)
      }
    }
  }
  function staff(context,r,e){
    g=context;
    const u=sat(e.age/e.span),charging=e.state==='staffCue',now=e.state==='sounding';
    if(!charging&&!now&&e.state!=='hush')return;
    b(0,12,328,177,'rgba(7,5,29,'+(.72*(now||charging?1:u))+')');
    if(!(charging||now))return;
    if(e.staffCount>1)for(let i=0;i<e.staffCount;i++){
      const x=13+i*12;
      gem(x,34,5,ink);gem(x,34,3,i===e.staffBeat?aqua:i<e.staffBeat?plum:butter)
    }
    const front=e.dir>0?356*u-14:342-356*u;
    for(let i=0;i<5;i++){
      const h=58+i*30,y=h-14,green=e.safe===h;
      if(green){
        b(0,y-12,328,25,'#47f4c440');b(0,y,328,2,aqua);
        for(let j=0;j<9;j++){
          const px=18+37*j;
          line(px-4,y-2,px-1,y+2,aqua,2);line(px-1,y+2,px+5,y-5,aqua,2)
        }
      }else{
        const c=charging&&u<.67?'#e687b7':coral;
        b(0,y-1,328,3,'#562347');b(0,y,328,1,c);
        if(charging){
          const w=R(328*u);b(e.dir>0?0:328-w,y-1,w,3,coral);
          for(let j=0;j<8;j++){const px=11+j*44;gem(px,y,3,ink);gem(px,y,2,c)}
        }else{
          for(let j=-13;j<=13;j++)b(front-6+4*sin(j*.42+r.time*22),y+j,10,1,coral);
          b(front-1,y-12,3,25,cream);spark(front,y,5,cream)
        }
      }
      if(green)for(const l of h===178?[{x:0,w:328}]:r.platforms.filter(l=>l.y===h)){
        b(l.x,h-1,l.w,4,aqua);b(l.x,h,l.w,1,cream)
      }
    }
  }
  function finale(context,r,blit){
    const t=r.age,clock=r.time,p=r.p,w=r.enemy[0],shrink=ease((t-.25)/1.46),shift=ease((t-.48)/1.26);
    draw(context,20,clock,[]);g=context;g.save();
    // The box winds up and restores the five parts, one by one.
    const cx=p.x+(149-p.x)*shift,cy=p.y+(153-p.y)*shift;
    const wx=w.x+(211-w.x)*shrink,wy=w.y+(137-w.y)*shrink+5*shrink*sin(clock*5);
    b(0,0,328,24,ink);b(0,190,328,22,ink);
    b(0,24,328,166,'rgba(24,10,44,'+(.46*shift)+')');
    for(let d of [-1,1]){
      g.beginPath();g.moveTo(164+d*104,24);g.lineTo(164+d*95,162);g.lineTo(164-d*9,162);
      g.fillStyle='rgba(255,219,129,'+(.14*shift)+')';g.fill()
    }
    if(t>.55){
      const v=ease((t-.55)/1.2);
      for(let j=0;j<7;j++){
        const a=PI/7*j+clock*.09;
        for(const d of [-1,1])b(164+d*65*cos(a),67+32*sin(a)*d,2,2,butter)
      }
      for(let j=0;j<5;j++){
        const y=44+j*10;
        b(164-133*v,y,266*v,1,'#927097');
        if(t>.85+j*.9){note(47+j*48,y,butter);spark(56+j*48,y-3,2,cream)}
      }
      floor(93,154,142,true);
      // The old ensemble returns as the orchestra below the stage.
      for(const [i,kind] of ['knight','conductor','owl','vinyl','speaker'].entries()){
        const a=ease((t-.72-i*.9)/.4);if(!a)continue;
        const x=47+i*58;
        g.save();g.translate(x,207-19*a+2*sin(t*9+i));g.scale(.52,.52);
        PianoEnemies.draw(g,{kind,dir:i>2?-1:1,x:0,y:0,state:'idle',age:t,span:8,hp:24,shield:0,id:i},clock);
        g.restore();
        const u=(t*1.8+i*.35)%1;
        if(a===1)note(x+18+3*sin(t*4),169-u*12,i%2?aqua:butter)
      }
    }
    whale(g,{...w,x:wx,y:wy,state:'idle',dir:t<.35?w.dir:-1,age:t,span:8,part:1,weak:false,happy:true,flash:0},clock,1-.59*shrink);
    const fly=ease(t/1.65);
    if(t<2.35){note(w.x+(166-w.x)*fly,w.y-12+(72-w.y)*fly-30*sin(PI*fly),gold,2)}
    if(t>1.7){
      for(let j=0;j<6;j++){
        const u=(t*.85+j/6)%1;
        note(220+u*(j%2?1:-1)*35,108-20*sin(PI*u),[butter,coral,aqua][j%3])
      }
    }
    if(t<1.33)blit('win',cx,cy,1,t,true,true);
    else{
      // Hold the two-handed vertical pose by the white end of the leek.
      const k=sin(t*7.85),h=cy+R(1.2*k);
      blit('win',cx,h,1,1.39+.055*k,false);
      if(k>.1)note(cx+22,cy-36-4*k,butter)
    }
    if(t>4.47){
      const digits=['111101111','000101001','000101001','011101111','000100001','000100001','111101111'];
      for(let i=0;i<7;i++)for(let j=0;j<9;j++)if(digits[i][j]==='1'){
        const x=139+j*6,y=43+i*6;
        b(x-1,y-1,7,8,ink);b(x,y,5,5,t>4.65+j*.052?butter:bronze);b(x,y,4,1,cream)
      }
      for(let j=0;j<6;j++)spark(164+46*cos(t+j*PI/3),63+33*sin(t+j*PI/3),2,cream)
    }
    for(let j=0;j<37*shift;j++){
      const x=12+(j*57)%304+sin(j+3*t)*7,y=24+(j*27+t*37)%164;
      if(j%6)spark(x,y,j%2,lavender);else b(x,y,2,4,[gold,aqua,coral][(j/6)%3])
    }
    g.restore()
  }
  return {draw,whale,signs,staff,finale}
})();
