// Clockwork Atelier. The background is baked once per hall; machinery runs on game time.
export const Atelier=(()=>{
  const {round:R,sin,cos,abs,sqrt,PI,min,max}=Math,TAU=PI*2,cache=new Map();
  const ink='#100f2b',black='#151631',iron='#293258',teal='#3f7d96',bronze='#935137',gold='#f3ad51',light='#ffedaa',pink='#ff8c8e',mint='#75fbe1';
  let g;
  function box(x,y,w,h,col){g.fillStyle=col;g.fillRect(R(x),R(y),R(w),R(h))}
  function bar(x,y,w,h,r,c){
    box(x+r,y,w-2*r,h,c);box(x,y+r,w,h-2*r,c);
    for(let i=1;i<r;i++)box(x+i,y+r-i,w-2*i,h-2*r+2*i,c)
  }
  function line(x,y,u,v,col,size=1){
    const n=max(1,R(max(abs(u-x),abs(v-y))));
    for(let i=0;i<=n;i++)box(x+(u-x)*i/n-(size>>1),y+(v-y)*i/n-(size>>1),size,size,col)
  }
  function disc(x,y,r,c){
    for(let j=-r;j<=r;j++){
      const n=R(sqrt(r*r-j*j));box(x-n,y+j,n*2+1,1,c)
    }
  }
  function ring(x,y,r,width,c){
    for(let j=-r;j<=r;j++){
      const n=R(sqrt(r*r-j*j)),m=abs(j)>r-width?-1:R(sqrt((r-width)**2-j*j));
      if(m<0)box(x-n,y+j,2*n+1,1,c);
      else{box(x-n,y+j,n-m,1,c);box(x+m+1,y+j,n-m,1,c)}
    }
  }
  function star(x,y,r,c){box(x-r,y,r*2+1,1,c);box(x,y-r,1,r*2+1,c);box(x,y,1,1,light)}
  function shade(x,y,w,h,a,b,step=3){
    const v=code=>[1,3,5].map(i=>parseInt(code.slice(i,i+2),16)),A=v(a),B=v(b);
    for(let i=0;i<h;i+=step)box(x,y+i,w,min(h-i,step),'rgb('+A.map((u,k)=>R(u+(B[k]-u)*i/h))+')')
  }
  function chain(x,a,b){
    for(let y=a;y<b;y+=7){
      bar(x-2,y,5,6,1,'#161734');box(x-1,y,1,5,'#977050');box(x+1,y,1,5,'#574352');box(x,y+4,1,4,'#cc8850')
    }
  }
  function girder(x,y,w){
    box(x,y,w,9,'#111831');box(x,y+1,w,2,'#414967');box(x,y,w,1,'#84605a');
    for(let j=1;j<w-12;j+=16){
      line(x+j,y+2,x+j+6,y+7,'#484358',2);
      line(x+j+6,y+7,x+j+12,y+2,'#484358',2);box(x+j+3,y+1,2,1,'#bf7a4c')
    }
  }
  function pipe(x,y,h,w=9){
    box(x,y,w,h,ink);box(x+1,y+1,w-2,h-2,'#503547');box(x+2,y+1,3,h-2,'#92543d');
    box(x+2,y+2,1,h-4,'#ce8651');
    for(const row of [y+1,y+h-7]){
      bar(x-2,row,w+4,6,1,ink);box(x-1,row+1,w+2,3,'#ae6749');box(x+1,row+1,3,1,'#f7bf70')
    }
    box(x+1,y+9,w-2,5,black);box(x+1,y+9,w-2,1,'#f29c55')
  }
  function cog(x,y,r,a,scheme=0){
    const [dark,body,edge,rim]=[
      ['#161934','#363453','#655067','#51405a'],
      ['#1b1937','#674052','#b66d4d','#965544'],
      ['#171835','#374869','#6086a0','#485f78'],
      ['#2e213e','#c77b3c','#ffda78','#e89a4a']
    ][scheme];
    const n=r>=30?20:r>=18?14:10,tooth=max(3,R(r*.16)),b=max(2,R(r*.14));
    for(let i=0;i<n;i++){
      const q=a+i*TAU/n,u=x+cos(q)*(r+.5),v=y+sin(q)*(r+.5);
      box(u-tooth/2-1,v-tooth/2-1,tooth+2,tooth+3,dark);
      box(u-tooth/2,v-tooth/2,tooth,tooth,body);
      box(u-tooth/2,v-tooth/2,tooth,1,edge)
    }
    ring(x,y,r+1,b+3,dark);ring(x,y,r,b,body);ring(x,y,r,1,rim);ring(x,y,r-b+1,1,edge);
    for(let j=0;j<6;j++){
      const q=a+j*PI/3,s=sin(q),c=cos(q),u=x+c*(r-b),v=y+s*(r-b);
      line(x,y,u,v,dark,b+2);line(x,y,u,v,body,b);line(x,y-1,u,v-1,rim);
      box(x+c*(r-2)-1,y+s*(r-2)-1,2,2,edge)
    }
    const hub=max(4,R(r*.31));disc(x,y,hub+1,dark);disc(x,y,hub,body);ring(x,y,hub,1,edge);
    disc(x,y,max(2,hub-3),dark);box(x-1,y-1,3,3,rim)
  }
  function arch(x,r,y,h,c){
    for(let dx=-r;dx<=r;dx++){
      let yy=y-R(sqrt(r*r-dx*dx));box(x+dx,yy,1,y+h-yy,c)
    }
  }
  function windowBay(x,y,r,h,room){
    arch(x,r+6,y,h,ink);arch(x,r+4,y,h,'#604357');arch(x,r+3,y,h,'#283059');
    arch(x,r+1,y,h,'#161c40');arch(x,r,y,h,room===6?'#5384a2':'#356383');
    for(let m=0;m<6;m++)box(x-r+1,y+12*m,2*r-1,12,['#4e8199','#5995a3','#70abad','#84bcb0','#d7bc8b','#e3a674'][m]);
    for(let dx=-r;dx<=r;dx+=6){
      const n=abs(R(sin(dx*.5+x)*16));
      box(x+dx,y+h-28-n,6,n+28,'#3f6080');box(x+dx+2,y+h-24-n,2,2,'#c9b58b');
      box(x+dx+1,y+h-16-n,2,n+16,'#303d66')
    }
    for(let n=-1;n<=1;n++){
      const u=x+n*R(r*.51);
      box(u-1,y-r+abs(n)*6,3,h+r,iron);box(u-1,y,1,h,'#8d6958');
    }
    for(let j=0;j<4;j++)box(x-r,y+j*19,r*2+1,2,'#2a3b5e');
    disc(x,y,8,'#253361');ring(x,y,8,1,'#e6ab65');star(x,y,5,'#ffd782');
    box(x-r-6,y+h,2*r+12,4,black)
  }
  function dial(x,y,r){
    for(const [off,col] of [[6,ink],[4,'#865048'],[3,'#c88a50'],[2,ink],[0,'#956044'],[-2,'#1e294d']])
      disc(x,y,r+off,col);
    ring(x,y,r-12,1,'#ab6850');ring(x,y,r-14,1,'#564464');
    for(let j=0;j<60;j++){
      const a=TAU*j/60,s=sin(a),c=cos(a),v=j%5===0?9:5;
      line(x+c*(r-4),y+s*(r-4),x+c*(r-v),y+s*(r-v),j%5===0?'#f6c878':'#93705b',j%5===0?2:1)
    }
    for(let j=0;j<12;j++){
      const a=TAU*j/12;
      star(x+cos(a)*(r-20),y+sin(a)*(r-20),j%3?1:3,'#ba8855')
    }
  }
  function lamp(x,y,u){
    bar(x-5,y-1,11,17,3,ink);bar(x-4,y,9,13,2,'#b36539');bar(x-3,y+1,7,10,2,u?'#ffd472':'#ff9b42');
    box(x-1,y+2,3,8,u?'#fffaaf':'#ffdf79');box(x-5,y+5,11,1,'#874235');
    box(x-7,y-1,15,2,'#ca8242');box(x-3,y+13,7,2,'#ab6649');
    box(x-1,y+15,3,2,amberColor);
  }
  const amberColor='#ffc566';
  function bell(x,y,r,a){
    const cx=x+sin(a)*24,cy=y+cos(a)*23;
    line(x,y,cx,cy,ink,6);line(x,y,cx,cy,'#b87b4d',2);
    disc(cx,cy-r+2,4,ink);disc(cx,cy-r+2,3,gold);disc(cx-sin(a)*11,cy+r+3,4,ink);
    disc(cx-sin(a)*11,cy+r+3,3,gold);
    for(let j=-r+3;j<=r;j++){
      const w=R(j<0?sqrt(max(0,r*r-j*j))*.84:r*.84+j*j/r*.37);
      box(cx-w-2,cy+j,2*w+5,1,'#261c35');box(cx-w,cy+j,w*2,1,'#945337');
      box(cx-w+1,cy+j,w,1,'#df9041');box(cx-w+3,cy+j,max(2,w*.32),1,'#f7be5d')
    }
    for(const b of [-1,0,1])box(cx-r*1.4,cy+r+b,roundWidth(r),1,b===-1?light:b===0?'#f3a345':'#65384a');
    box(cx-r,cy+r-4,2*r,1,'#ffcb61');disc(cx,cy+1,3,'#854c36');star(cx,cy+1,3,light)
  }
  const roundWidth=r=>R(r*2.8);
  function background(room){
    const c=document.createElement('canvas');c.width=376;c.height=212;g=c.getContext('2d');g.translate(24,0);
    shade(-24,0,376,200,room===8?'#301d4c':'#122440',room===6?'#535082':'#34335d');
    const high=room===6;
    for(let j=0;j<7;j++){
      const x=-13+59*j;
      windowBay(x,high?67:68+j%2*5,22,84,room);
      box(x-31,24,4,139,'#32375c');box(x-31,43,1,76,'#b26c53')
    }
    if(room===7||room===8){
      for(let i=0;i<7;i++)for(const d of [-1,1]){
        const y=45+R(abs(i-2)*10)+10*(i%2),x=d<0?i*13:319-i*13;
        pipe(x,y,141-y,10)
      }
      dial(164,100,room===8?64:59)
    }
    if(room===5){
      pipe(31,29,117);pipe(42,41,109,8);pipe(279,39,104,10);pipe(290,26,115);
      girder(-20,129,370);
      for(let x=86;x<=248;x+=24)chain(x,33,101+R(sin(x)*29))
    }
    if(room===6){
      girder(-20,122,370);
      for(let x=22;x<=318;x+=48){chain(x,36,147);bar(x-4,142,8,13,2,'#2a2845')}
      dial(164,100,44);
    }
    for(const side of [0,1]){
      const x=side?305:5;
      for(let i=0;i<2;i++)pipe(x+i*9,25,148,8);
      if(room===8){
        for(let i=0;i<76;i++){
          const u=side?327-i:i,y=R(91-.83*i+8*sin(i*.14));
          box(u,23,1,y-23,['#55294b','#7c3352','#98415b','#67314e'][R(i/3)%4]);
          box(u,y-3,1,4,'#e6a357');box(u,y-2,1,1,'#ffda7b');
        }
      }
    }
    girder(-24,24,376);
    for(let i=0;i<9;i++){box(5+40*i,32,4,3,bronze);box(6+40*i,32,2,1,light)}
    return c;
  }
  function mechanism(room,t){
    if(room===5){
      cog(48,110,52,-t*.20,1);cog(129,46,42,t*.24,0);
      cog(206,131,44,t*.24,2);cog(286,74,48,-t*.22,1);
      cog(87,62,17,t*.47,2);cog(302,140,18,t*.54,2);
      for(let i=0;i<3;i++){
        const x=113+i*32,y=132+R(sin(t*2+i*1.8)*19);
        box(x-2,y,5,48,'#695164');bar(x-8,y,17,9,2,'#bd7841');box(x-6,y+2,13,1,'#ffcd76')
      }
    }else if(room===6){
      for(const [i,x] of [22,78,250,306].entries()){
        const y=i===1||i===2?37:56;
        chain(x,26,y);bell(x,y,i===1||i===2?13:17,.34*sin(t*2.6+i*1.75))
      }
      const a=sin(t*2.2)*.72;
      line(164,83,164+sin(a)*58,83+cos(a)*58,'#8c5944',4);
      cog(164+sin(a)*58,83+cos(a)*58,13,-a,3);star(164,83,5,light)
    }else{
      if(room===7){
        cog(164,100,44,t*.28,1);
        for(let i=0;i<185;i++){
          const a=.115*i-t*1.3,r=i*.167;
          box(164+cos(a)*r,100+sin(a)*r,2,2,i%7===0?'#ffc974':'#dc8a4b')
        }
        for(const x of [42,286])cog(x,102,28,(x>164?1:-1)*t*.38,2)
      }else{
        cog(164,100,28,-t*.25,0);
        for(const [a,len] of [[t*.08-.9,32],[t*.45-PI*.5,43]]){
          const x=164+cos(a)*len,y=100+sin(a)*len;
          line(164,100,x,y,'#3a243d',5);line(164,100,x,y,'#cc8f55',2);
          disc(x,y,2,'#edb462')
        }
        disc(164,100,6,'#29213d');star(164,100,5,gold)
      }
    }
    for(const [i,x] of (room===6?[111,217]:room===8?[70,258]:[17,87,241,311]).entries()){
      const y=36+11*(i%2);
      chain(x,26,y);lamp(x,y,sin(t*1.9+i)>.1)
    }
    // Lower contrast behind the actors. Sparks stay behind the playfield.
    for(let j=0;j<166;j+=4)box(-18,24+j,364,4,'rgba(13,16,47,'+(.11+.65*(j/166)**1.28)+')');
    for(let i=0;i<25;i++){
      const q=(i*.279+t*.085)%1,x=(i*71+4*sin(q*7+i)+30)%334;
      if(q>.1&&q<.9)box(x,177-q*138,1,1,i%3?'#b18870':'#8db0c7')
    }
  }
  function deck(x,y,w,clear=false,solid=false){
    const h=solid?44:12;
    bar(x-2,y-1,w+4,h+2,3,ink);box(x,y,w,h-1,'#543246');
    box(x,y+1,w,4,'#804f4c');box(x,y+3,w,2,'#b06b41');
    box(x,y+7,w,3,'#39223b');box(x,y+10,w,1,'#9c6146');
    for(let j=3;j<w-2;j+=10){
      box(x+j,y+5,6,4,'#271d39');box(x+j,y+5,6,1,'#150f2b');
      box(x+j+1,y+7,4,1,clear?mint:'#e59245');
      box(x+j-2,y+3,1,1,'#ffbb62')
    }
    if(solid){
      for(let i=0;i<3;i++){
        const sx=x+3+i*25;
        bar(sx,y+12,23,23,2,ink);
        for(let d=0;d<16;d+=4)line(sx+3,y+15+d,sx+18,y+15+d,'#594258',2);
        box(sx+2,y+14,2,19,'#be754c');box(sx+20,y+14,1,19,'#754055');
      }
      for(let j=0;j<21;j+=6){
        for(const sx of [x,x+w-4])line(sx,y+12+j,sx+3,y+15+j,gold,2)
      }
    }else{
      for(const sx of [x+2,x+w-11]){
        bar(sx,y+10,9,5,2,ink);box(sx+2,y+11,5,2,bronze);box(sx+3,y+11,2,2,gold)
      }
    }
    box(x-1,y-1,w+2,3,clear?mint:'#f2aa55');
    box(x+1,y-1,w-2,1,clear?'#effff2':'#fff1ae');
    for(let i=2;i<w;i+=12)box(x+i,y+1,2,1,'#794b4b')
  }
  function draw(context,room,t,platforms,age=-1,scroll=0,pan=0){
    if(!cache.has(room))cache.set(room,background(room));
    g=context;
    g.save();g.beginPath();g.rect(0,24,328,166);g.clip();
    const shift=R(scroll*.048);
    g.save();g.translate(-shift,0);g.drawImage(cache.get(room),-24,0);
    mechanism(room,t);
    g.restore();
    g.translate(0,pan);
    deck(-4-(R(scroll)%10+10)%10,178,348,age>=0);
    for(const l of platforms)deck(l.x,l.y,l.w,age>=0,l.solid);
    if(age>=0)for(let i=0;i<22;i++){
      let q=age-i*.044;if(q>0&&q<1)star(7+i*15,165-q*60,1+(i%2),i%2?gold:mint)
    }
    g.restore()
  }
  function gear(context,x,y,clock){
    g=context;
    disc(x,y,10,ink);cog(x,y,9,clock*5,3);
    ring(x,y,6,2,'#ff6a54');disc(x,y,4,'#70233f');star(x,y,3,'#ffe48d');
    g=null
  }
  function stageProps(context,boss,t){
    g=context;
    for(const d of [1,-1]){
      const x=d>0?15:313;
      const ready=boss?.state==='baton'&&boss.drumDir===d;
      const u=ready?boss.age/boss.span:0;
      const h=ready?R(8*u):0;
      bar(x-12,163,25,15,3,ink);bar(x-10,164,21,12,2,'#9a3652');
      for(let j=-8;j<=4;j+=6)line(x+j,166,x+j+4,174,'#dc8b43');
      box(x-11,174,23,2,bronze);box(x-11,164,23,3,ready?pink:gold);
      box(x-10,164,21,1,ready?'#fff6f4':'#dfb281');
      if(ready){
        for(let j=0;j<(boss.phase2?3:2);j++)box(x-6+5*j,170,3,3,j>=boss.beats?'#fff0b5':ink);
        line(x-11*d,159,x,156-h,ink,4);line(x-11*d,159,x,156-h,gold,2);
        disc(x,156-h,5,ink);disc(x,156-h,4,'#ef5189');star(x,156-h,2,light);
        if(u>.65)star(x+7*d,153,3,pink)
      }
      if(boss?.state==='pipeCue'&&boss.pipe===d){
        const y=boss.noteY;
        box(x-16,y-4,32,9,ink);box(x-16,y-3,32,7,bronze);box(x-16,y-2,32,2,gold);
        bar(x-3,y-9,7,19,2,ink);box(x-2,y-7,5,15,mint);star(x+6*d,y,3,mint);
      }
    }
    g=null
  }
  return {draw,gear,stageProps}
})();
