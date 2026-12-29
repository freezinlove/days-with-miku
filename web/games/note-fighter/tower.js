// Blue cloud sea, wind bells and porcelain bridges, drawn at the game grid.
export const ChimeTower=(()=>{
  const {cos,sin,PI,abs,sqrt,max,min,round:R}=Math,tau=PI*2;
  const dark='#171938',night='#222550',cream='#fff8d6',gold='#ffc66c',honey='#bf7948',aqua='#80f8e7';
  const colors={
    9:['#3268b0','#89daf3','#fbefd6','#709ec9','#567bb3','#37588c','#273663','#fff9de','#aecfeb','#fff7dc'],
    10:['#304993','#50bace','#b2efdf','#629cad','#4b829a','#2e5776','#18395c','#e2fff2','#85c4d8','#ffd47c'],
    11:['#4d4698','#e880ab','#ffce91','#a078a9','#815f98','#4c4474','#342e5e','#ffdcb1','#c38db3','#ffbf7e'],
    12:['#1a204b','#414b9e','#64aec4','#48578b','#414477','#272c5c','#141d46','#91a9df','#58679f','#ffcb78']
  };
  const cache=new Map();
  let g;
  function px(x,y,w,h,c){g.fillStyle=c;g.fillRect(R(x),R(y),R(w),R(h))}
  function trim(x,y,w,h,c){
    px(x+2,y,w-4,h,c);px(x+1,y+1,w-2,h-2,c);px(x,y+2,w,h-4,c)
  }
  function line(x,y,u,v,c,w=1){
    const n=max(1,R(max(abs(u-x),abs(v-y))));
    for(let i=0;i<=n;i++)px(x+(u-x)*i/n-(w>>1),y+(v-y)*i/n-(w>>1),w,w,c)
  }
  function oval(x,y,r,h,c,ring=0){
    for(let j=-h;j<=h;j++){
      const a=R(r*sqrt(max(0,1-j*j/(h*h))));
      if(!ring||abs(j)>h-ring)px(x-a,y+j,2*a+1,1,c);
      else{
        const b=R((r-ring)*sqrt(max(0,1-j*j/((h-ring)**2))));
        px(x-a,y+j,a-b,1,c);px(x+b+1,y+j,a-b,1,c);
      }
    }
  }
  function disc(x,y,r,c,ring=0){oval(x,y,r,r,c,ring)}
  function jewel(x,y,r,c){
    for(let j=-r;j<=r;j++)px(x-r+abs(j),y+j,2*(r-abs(j))+1,1,c)
  }
  function glint(x,y,w,c){
    px(x-w,y,2*w+1,1,c);px(x,y-w,1,w*2+1,c);px(x,y,1,1,cream)
  }
  function gradient(y,h,a,b){
    const from=[1,3,5].map(i=>parseInt(a.slice(i,i+2),16)),to=[1,3,5].map(i=>parseInt(b.slice(i,i+2),16));
    for(let n=0;n<h;n+=3)px(-30,y+n,388,3,'rgb('+from.map((v,i)=>R(v+(to[i]-v)*n/h))+')')
  }
  function create(w,h){
    const c=document.createElement('canvas');c.width=w;c.height=h;g=c.getContext('2d');return c
  }
  function cloud(x,y,r,c,shade){
    const shape=[[-.76,.1,.25],[-.48,-.06,.36],[-.12,-.28,.46],[.28,-.16,.38],[.68,.08,.32]];
    for(let i=0;i<2;i++)for(const [u,v,s] of shape){
      const cx=x+R(u*r),cy=y+R(v*r)+i*3;
      const a=R(r*s);oval(cx,cy,a,max(2,R(a*.77)),i?shade:c)
    }
    px(x-r,y+2,r*2,R(r*.36),shade);px(x-r-5,y+3,2*r+10,1,c);
    px(x-r*.42,y-R(r*.24),r*.37,1,c)
  }
  function steeple(x,y,w,h,p,lit){
    const r=R(w/2);
    px(x-r,y,w,h,p[5]);px(x-r+1,y+2,r-1,h,p[4]);px(x-r+3,y+3,1,h-3,p[3]);
    for(let i=0;i<3;i++){
      const u=x-r+3+i*R((w-6)/3);
      px(u,y+6,max(1,R(w/8)),h*.42,p[6]);px(u,y+7,1,6,lit?p[9]:p[3])
    }
    px(x-r-2,y-1,w+4,3,p[5]);px(x-r-1,y-1,w+2,1,p[9]);px(x-r-2,y+h-2,w+4,3,p[5]);
    for(let j=0;j<R(w*1.24);j++){
      const k=R((r+2)*(1-j/(w*1.24))**1.45);
      px(x-k,y-2-j,k+1,1,p[4]);px(x,y-2-j,k+1,1,p[5]);
      if(k>1&&j%5===0)px(x-k,y-2-j,k*2+1,1,p[3])
    }
    const pole=R(y-2-w*1.24);px(x,pole-7,1,9,p[6]);jewel(x,pole-6,2,p[9]);glint(x,pole-6,1,cream);
    if(lit){px(x+1,pole-4,7,2,p[9]);px(x+4,pole-2,7,2,p[9])}
  }
  function clock(x,y,r,p,ornate){
    disc(x,y,r+6,p[6]);disc(x,y,r+5,p[3]);disc(x,y,r+3,p[6]);disc(x,y,r+1,'#987153');
    disc(x,y,r,ornate?'#192856':p[5]);disc(x,y,r-2,'#c29b63',1);
    const m=r-11;
    for(let i=0;i<12;i++){
      const a=tau*i/12;
      line(x+cos(a)*m,y+sin(a)*m,x+cos(a+tau*5/12)*m,y+sin(a+tau*5/12)*m,ornate?'#27427a':p[4]);
      if(ornate)jewel(x+cos(a)*(m-6),y+sin(a)*(m-6),i%3===0?3:2,i%3===0?'#73bed0':'#4777ae')
    }
    disc(x,y,m,'#99714e',1);disc(x,y,m-2,ornate?'#456887':p[4],1);
    for(let i=0;i<60;i++){
      const a=tau*i/60,s=sin(a),c=cos(a),k=i%5===0?8:5;
      line(x+c*(r-4),y+s*(r-4),x+c*(r-k),y+s*(r-k),i%5===0?p[9]:'#896d69',i%5?1:2)
    }
    if(ornate)for(let i=-1;i<=1;i++){
      px(x+4*i-1,y-r+14,2,6,'#f6ce85');px(x+4*i-1,y+r-19,2,6,'#f6ce85');
      px(x-r+13+i*3,y-3,1,6,'#f6ce85');px(x+r-13+i*3,y-3,1,6,'#f6ce85')
    }
    disc(x,y,10,'#735676',1);starCross(x,y,6)
  }
  function starCross(x,y,r){jewel(x,y,r,'#eab563');jewel(x,y,max(1,r-2),'#69cddb')}
  function hand(x,y,n,a,w){
    const ux=R(n*cos(a)),uy=R(n*sin(a));
    line(x-ux*.13,y-uy*.13,x+ux,y+uy,dark,w+2);line(x,y,x+ux,y+uy,'#e3a764',w);
    jewel(x+ux*.79,y+uy*.79,w+1,'#ffdda1');disc(x,y,3,honey);glint(x,y,2,cream)
  }
  function column(x,w,y,h,p){
    px(x,y,w,h,p[6]);px(x+2,y,w-4,h,p[5]);px(x+3,y,w*.35,h,p[4]);px(x+5,y,1,h,p[7]);
    for(let j=0;j<2;j++){
      const u=y+j*(h-12);
      trim(x-4,u,w+8,13,p[6]);px(x-2,u+1,w+4,3,p[4]);px(x-3,u+4,w+6,2,p[9]);
      starCross(x+w/2,u+7,4);px(x,u+11,w,1,'#ab7353')
    }
  }
  function vault(x,y,r,h,p){
    for(let i=-r;i<=r;i++){
      const v=y-R(h*sqrt(max(0,1-(i/r)**2)));
      px(x+i,22,1,v-22,p[6]);px(x+i,v-9,1,4,p[5]);px(x+i,v-4,1,2,p[9]);
      if(i%8===0)px(x+i,v-10,1,8,p[4])
    }
    starCross(x,y-h+1,6)
  }
  function cable(x,y,n,depth,p,lights){
    for(let i=0;i<n;i++){
      const a=i/n,dy=R(depth*4*a*(1-a));px(x+i,y+dy,1,2,p[5]);
      if(lights&&i%13===6){px(x+i,y+dy+2,1,4,p[9]);jewel(x+i,y+dy+5,2,p[9])}
    }
  }
  function bake(room){
    const p=colors[room],sky=create(376,212);g.translate(24,0);
    gradient(23,63,p[0],p[1]);gradient(85,81,p[1],p[2]);px(-24,166,376,44,p[2]);
    const sun=room===11?244:room===9?228:147;
    if(room!==12){
      for(let j=0;j<3;j++){g.globalAlpha=.16+j*.08;disc(sun,73,38-j*8,cream)}
      g.globalAlpha=1;disc(sun,73,17,cream);
      for(let i=0;i<4;i++)px(sun-23-i*4,78+i*4,45+8*i,1,p[7])
    }else{
      for(let j=0;j<14;j++){
        const u=j*28-20;
        g.globalAlpha=.13+sin(j*5)*.07;
        for(let i=0;i<40;i++)px(u+i,22,2,45+18*sin(j+i/21),'#50dbd4')
      }
      g.globalAlpha=1;
    }
    for(let i=0;i<60;i++){
      const x=(i*47)%344-8,y=28+(i*91)%71;
      if(room===12&&i%9===0)glint(x,y,2,p[7]);else px(x,y,1,1,p[7])
    }
    const clouds=create(768,212);
    for(let j=0;j<2;j++){
      for(let i=0;i<13;i++)cloud(384*j+14+i*30,101+R(10*sin(i*2.7)),14+i%5*6,p[7],p[8]);
      for(let i=0;i<5;i++)cloud(384*j+46+i*70,63+R(12*sin(i*3.4)),14+i%3*5,p[7],p[8])
    }
    const town=create(376,212);g.translate(24,0);
    for(let i=0;i<20;i++){
      const x=i*21-21,y=111+R(14*sin(i*2.7));
      px(x,y,18,82,p[3]);px(x+1,y+5,7,90,p[8]);px(x+2,y-5,7,8,p[3])
    }
    for(let i=0;i<9;i++)steeple(i*48-23,104+R(16*cos(i*1.3)),12+i%3*3,77,p,i%3===0);
    for(let i=0;i<11;i++)cloud(i*37-17,155+R(8*cos(i*3.6)),32,p[8],p[4]);
    px(-24,161,376,38,p[5]);px(-24,174,376,29,p[6]);
    const arch=create(376,212);g.translate(24,0);
    if(room===9){
      for(const x of [53,289]){
        const y=x===53?95:104;steeple(x,y,34,67,p,true);clock(x,y+21,16,p,false)
      }
      cable(-25,39,177,16,p,true);cable(152,39,198,12,p,true);
      for(let j=0;j<4;j++){
        const x=j*79-28,y=132+j*12;
        px(x,y,83,6,p[5]);px(x,y,83,2,p[7]);column(x+4,14,y+5,64,p)
      }
    }else if(room===10){
      for(let i=0;i<3;i++){
        const x=54+i*110;vault(x,94,55,53,p);column(x-61,13,90,96,p);
        cable(x-53,91,107,25,p,false)
      }
      column(321,13,90,96,p);clock(164,93,33,p,false)
    }else if(room===11){
      for(const x of [32,296]){column(x-10,21,47,133,p);starCross(x,43,8)}
      cable(30,55,265,30,p,true);cable(32,66,263,34,p,false);
      for(let x=60;x<289;x+=26){
        const y=R(55+30*(1-((x-163)/132)**2));px(x,y,1,145-y,p[5])
      }
      for(let j=0;j<14;j++){
        line(j*26-10,150,j*26+12,172,p[5],3);line(j*26+12,172,j*26+34,150,p[5],3)
      }
      px(-24,149,376,4,p[6]);px(-24,149,376,1,p[9]);clock(164,92,38,p,false)
    }else{
      vault(164,126,158,118,p);
      for(const side of [-1,1]){
        for(let k=0;k<7;k++){
          const x=164+side*(88+k*13)-5,y=51+R(15*cos(k*1.2))+k*5;
          trim(x,y,11,178-y,'#191a42');px(x+2,y+3,7,175-y,'#34426b');
          px(x+3,y+3,1,175-y,'#9b8170');px(x+1,y+5,9,2,gold);px(x+1,y+12,9,5,dark);
          jewel(x+5,y,4,p[9])
        }
        column(164+side*81-8,16,35,145,p)
      }
      clock(164,100,65,p,true);
    }
    for(let i=0;i<2;i++)column(i?322:-9,14,22,164,p);
    for(let j=0;j<5;j++)px(-24,127+j*14,376,14,'rgba(17,24,64,'+(.04+j*.06)+')');
    return {sky,clouds,town,arch}
  }

  function glass(x,top,length,r,bend,level,ink,glassColor){
    const dx=R(length*bend*.36),cx=x+dx,cy=top+length;
    line(x,top,cx,cy-3,ink,2);line(x,top,cx,cy-3,'#f3bf7e');
    jewel(cx,cy-3,3,ink);px(cx-1,cy-4,3,3,cream);
    for(let j=-r;j<=2;j++){
      const k=R(r*sqrt(max(0,1-(j/r)**2)));
      px(cx-k-1,cy+j,2*k+3,1,ink);px(cx-k,cy+j,2*k+1,1,j< -3?glassColor:level?'#347995':'#77679c')
    }
    px(cx-r,cy+1,r*2+1,2,gold);px(cx-r+1,cy+1,r*2,1,cream);
    px(cx-3,cy-4,2,3,cream);jewel(cx+1,cy-2,1,gold);
    const ex=cx+R(bend*10);
    line(cx,cy+3,ex,cy+9,cream);jewel(ex,cy+8,2,gold);
    for(let j=0;j<12;j++){
      const u=ex+R(j*bend+.9*sin(j*.46+bend*7));
      px(u-2,cy+10+j,5,1,ink);px(u-1,cy+10+j,3,1,j%7===2?cream:level?'#68dfcb':'#ff8297')
    }
  }
  function terrace(x,y,w,clear,solid=false){
    const h=solid?16:11;
    trim(x-2,y-2,w+4,h+3,'#111331');px(x,y,w,h,'#505482');
    px(x,y,w,7,'#b3c4da');px(x,y,w,3,cream);
    for(let j=3;j<w-8;j+=14){
      px(x+j,y+3,1,4,'#758bb3');px(x+j+1,y+4,1,3,'#eef4ef');px(x+j+2,y+5,11,1,'#859ec1');
    }
    px(x-1,y-1,w+2,2,clear?aqua:'#ffd474');px(x,y-1,w,1,clear?'#f5ffe6':'#fffbdc');
    px(x,y+7,w,2,'#90634f');px(x+1,y+7,w-2,1,'#e5ae63');
    if(!solid){
      for(const end of [x+5,x+w-6]){
        jewel(end,y+8,6,night);jewel(end,y+8,4,gold);jewel(end,y+8,2,'#277e9a');px(end,y+7,1,2,aqua)
      }
      for(let j=0;j<5;j++)px(x+w/2-9+2*j,y+10+j,18-4*j,1,j<2?'#565c8c':'#333057');
      jewel(x+w/2,y+11,3,'#ad7353');jewel(x+w/2,y+11,2,clear?aqua:gold)
    }
  }
  function draw(context,room,t,platforms,age=-1,scroll=0,pan=0,wind=0){
    if(!cache.has(room))cache.set(room,bake(room));
    g=context;const layers=cache.get(room),p=colors[room];
    g.save();g.beginPath();g.rect(0,24,328,166);g.clip();g.imageSmoothingEnabled=false;
    g.drawImage(layers.sky,-24-R(.008*scroll),0);
    g.drawImage(layers.clouds,-R((t*3.4+10*384+scroll*.02)%384),0);
    g.drawImage(layers.town,-24-R(.03*scroll),0);
    g.save();g.translate(-R(scroll*.06),0);
    g.drawImage(layers.arch,-24,0);
    if(room===9)for(const x of [53,289])hand(x,x===53?116:125,10,t*.28+x,1);
    if(room!==9){
      const y=room===10?93:room===11?92:100,r=room===12?54:room===11?30:26;
      if(room===11){
        const a=sin(t*2.6)*.92,xx=164+R(60*sin(a)),yy=y+R(60*cos(a));
        line(164,y,xx,yy,p[6],4);line(164,y,xx,yy,p[9],1);
        disc(xx,yy,8,p[6]);disc(xx,yy,6,honey);disc(xx,yy,4,gold);jewel(xx,yy,3,cream)
      }
      hand(164,y,r*.68,t*.026-2.01,2);hand(164,y,r,t*.34-.8,1)
    }
    const positions=room===10?[24,83,119,207,244,304]:room===11?[20,61,266,307]:[16,88,240,312];
    for(let i=0;i<positions.length;i++){
      const x=positions[i],b=wind*.76+sin(t*2+x*.1)*(wind?.08:.26);
      glass(x,22,18+(i%3)*6,6,b,i%2,p[6],i%2?'#7ae1ec':'#fa9fa3')
    }
    g.restore();
    px(0,24,328,166,room===12?'#10143d45':'#10224b27');
    for(let i=0;i<22;i++){
      const x=(i*37+t*5)%360-12,y=30+((i*71+t*4)%135)+3*sin(i+t*1.3);
      if(i%6===0)glint(x,y,1,cream);else px(x,y,2,1,i%3?cream:p[7])
    }
    g.translate(0,pan);
    terrace(-8-(R(scroll)%14+14)%14,178,360,age>=0,true);
    for(const l of platforms)terrace(l.x,l.y,l.w,age>=0);
    if(age>=0)for(let j=0;j<17;j++){
      const dt=age-j*.05;
      if(dt>0&&dt<1.3)glint(j*19+12+dt*9,173-76*dt,2,gold)
    }
    g.restore()
  }
  return {draw}
})();
