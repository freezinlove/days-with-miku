// 琴键街 · independent 328x212 scenery.  The playfield occupies y=24..189.
// Reuses the original static artwork's palette, clock and keyboard motifs.

let ctx,seed=183;
const cache=new Map();
const W=328,H=212,TAU=2*Math.PI, R=Math.round;
const ink='#151532',mint='#87ffe5',gold='#ffda68',milk='#fff5d8';
const box=(x,y,w,h,c)=>{ctx.fillStyle=c;ctx.fillRect(R(x),R(y),R(w),R(h))};
const dot=(x,y,c)=>box(x,y,1,1,c);
const oval=(x,y,w,h,c)=>{for(let j=-h;j<=h;j++){const n=R(w*Math.sqrt(1-(j/(h+.25))**2));box(x-n,y+j,1+2*n,1,c)}};
const disk=(x,y,r,c)=>oval(x,y,r,r,c);
const line=(x,y,u,v,c,w=1)=>{const n=Math.max(Math.abs(u-x),Math.abs(v-y));for(let i=0;i<=n;i++)box(x+i*(u-x)/(n||1),y+i*(v-y)/(n||1),w,w,c)};
const star=(x,y,r,c)=>{box(x-r,y,2*r+1,1,c);box(x,y-r-1,1,3+2*r,c);if(r>1)box(x-1,y-1,3,3,c)};
const wash=(a,b,...colors)=>{const g=ctx.createLinearGradient(0,a,0,b);colors.forEach((c,i)=>g.addColorStop(i/(colors.length-1),c));box(-20,a,W+40,b-a,g)};
const tri=(x,y,w,h,c)=>{for(let j=0;j<h;j++){const d=R(j*w/h);box(x-d,y+j,d*2+1,1,c)}};
const rnd=()=>((seed=seed*16807%2147483647)/2147483647);
function note(x,y,c,paired=false){
  oval(x,y,2,1,c);box(x+1,y-7,2,8,c);
  if(paired){box(x+2,y-8,7,2,c);box(x+7,y-8,2,7,c);oval(x+6,y-2,2,1,c)}
  else{box(x+3,y-6,2,2,c);box(x+4,y-5,2,2,c)}
}

const profile={
 1:{sky:['#5d8dc7','#93cfd2','#ffd0a1','#ffeeb3'],hill:'#e0a3ab',far:'#cb8ea9',wall:'#836a9b',roof:'#625688',lit:'#ffe298',glow:'#ffb368',cloud:'#fff3c5',shade:'#ffd2ba'},
 2:{sky:['#714497','#c55e9b','#ff958b','#ffdb93'],hill:'#d28a9f',far:'#ae75a0',wall:'#704b86',roof:'#514073',lit:'#ffcf8b',glow:'#ffa579',cloud:'#ffcf9d',shade:'#fda194'},
 3:{sky:['#35317e','#6952aa','#c66faa','#f7999f'],hill:'#965e9e',far:'#744c97',wall:'#534684',roof:'#3e3873',lit:'#ffc88a',glow:'#ff8b89',cloud:'#f6a4bb',shade:'#b76ba7'},
 4:{sky:['#1a2251','#373a86','#525ba8','#9973c3'],hill:'#64559c',far:'#4f478f',wall:'#3a3d7c',roof:'#272c61',lit:'#ffe28b',glow:'#ffb771',cloud:'#807ac3',shade:'#5c5baa'}
};
function cloud(x,y,s,c){
 for(let [dx,dy,r] of [[0,0,10],[12,-5,13],[28,-3,7],[35,0,5],[43,1,3]])
   oval(x+dx*s,y+dy*s,R(r*s),R(.62*r*s),c);
 box(x-16*s,y+s,73*s,2*s,c);box(x-32*s,y+5*s,26*s,1,c);box(x+53*s,y+5*s,5*s,1,c);
}
function sky(room){
 const p=profile[room],night=room>=3;
 wash(24,154,...p.sky);
 for(let i=0;i<(night?130:50);i++)dot(rnd()*W,rnd()*73+24,night?'#e5f2ffb8':'#fff1b492');
 const [cx,cy,s]=[[0],[192,65,18],[122,78,18],[239,68,15],[164,75,30]][room];
 for(const r of [2.1,1.65,1.2])disk(cx,cy,R(s*r),night?'#9acfff20':'#ffcb7328');
 if(room===3){
   for(let i=-s;i<=s;i++)for(let j=-s;j<=s;j++){
     if(i*i+j*j<=s*s&&(i+4)*(i+4)+(j+5)*(j+5)>(s-2)*(s-2))dot(cx+i,cy+j,'#fff5be');
   }
 }else{
   disk(cx,cy,s,night?'#fff7c7':'#ffed9f');disk(cx,cy-1,s-2,night?'#ffecb7':'#fff2ba');
   if(night)for(let j=0;j<11;j++){
      const f=rnd()*TAU;disk(cx+Math.cos(f)*s*.65,cy+Math.sin(f)*s*.65,R(rnd()*s*.13),'#f2bc9952');
   }
 }
 const billows=room===1?[[4,72,1.9],[100,70,.72],[141,82,1.6],[232,67,.9],[303,80,1.5]]:
      room===2?[[2,75,1.6],[56,82,.9],[161,91,1.55],[236,71,1.3],[318,49,.8]]:
      room===3?[[0,87,1.2],[70,74,1.05],[202,92,1.5],[256,81,.83],[321,62,1.1]]:
        [[0,91,1.4],[92,78,1.15],[184,90,1.4],[237,72,1.1],[321,60,1.3]];
 for(const [x,y,k] of billows){cloud(x,y,k,p.cloud);cloud(x-6,y+3*k,k,p.shade)}
 for(let i=0;i<7;i++){let x=rnd()*W,y=65+rnd()*32;box(x,y,7+rnd()*28,1,p.cloud)}
 if(!night)for(let i=0;i<4;i++){let x=82+i*6,y=54+R(Math.sin(i+room)*3);dot(x,y,p.far);dot(x+1,y+1,p.far);dot(x+2,y,p.far)}
 for(let x=-20;x<W+20;x++){
    const y=101+7*Math.cos(x*.029+room)+5*Math.sin(x*.055)+3*Math.sin(x*.134);
    box(x,y,1,70,p.hill);
 }
 for(let x=-17;x<352;x+=10){
    const y=R(112+Math.sin(x/15)*3+rnd()*9);
    box(x,y,10,45,p.far);tri(x+4,y-7,6,7,p.far);
    if(rnd()>.6){box(x+3,y-19,5,17,p.far);tri(x+5,y-29,3,10,p.far)}
 }
}
function tower(x,y){
  const plum='#643e79',deep='#49386b',lip='#ffb373',light='#df7e81';
  box(x-10,y-8,21,72,plum);box(x-9,y-6,4,70,'#b66385');
  for(let i=0;i<3;i++){box(x-6+i*5,y+15,3,17,deep);box(x-6+i*5,y+15,2,13,'#fa9e76');}
  box(x-12,y-12,25,5,deep);box(x-12,y-12,25,1,lip);
  box(x-9,y-22,19,10,plum);
  for(let i=-1;i<=1;i++){const z=x+i*5;box(z-1,y-19,3,6,lip);dot(z,y-20,lip)}
  tri(x,y-43,13,22,deep);line(x,y-43,x-12,y-22,lip);line(x,y-43,x-5,y-22,'#d26580');
  box(x-12,y-22,25,1,lip);
  box(x,y-50,1,10,plum);disk(x,y-44,2,lip);box(x+1,y-50,6,3,'#c45078');box(x+7,y-49,2,1,'#c45078');
  disk(x,y,12,deep);disk(x,y,11,light);disk(x,y,10,'#ffc779');disk(x,y,9,'#994f73');disk(x,y,8,'#ffdd92');
  for(let i=0;i<12;i++)dot(x+7*Math.sin(i*TAU/12),y+7*Math.cos(i*TAU/12),plum);
  line(x,y,x-3,y-4,plum);line(x,y,x+5,y-2,plum);disk(x,y,1,plum);
  box(x-13,y+12,27,2,deep);box(x-10,y+12,21,1,lip);
  for(let side of [-1,1]){let z=x+side*16;box(z-2,y+1,5,42,deep);tri(z,y-10,4,12,plum);line(z,y-10,z-3,y+1,lip);box(z-2,y+3,1,20,light)}
}
function roofs(){
  const row=[[-20,103,35],[14,100,28],[42,109,25],[67,126,28],[95,123,24],[119,127,31],[150,117,32],[182,122,35],[217,106,23],[240,98,27],[267,105,19],[286,101,29],[315,89,25],[340,110,20]];
  for(let [x,y,w] of row){
    const c=['#704b86','#76548c','#56467f'][Math.floor(rnd()*3)];
    const side=x<122?x+w-5:x;
    box(x,y,w,73,c);box(side,y,5,72,'#ac648e');box(side,y,1,72,'#e7918b');
    const h=R(w/2)-3;
    for(let j=0;j<h;j++)box(x-2+j,y-j,w+4-2*j,1,'#514073');
    line(x<122?x+w+1:x-2,y,x<122?x+w-h+1:x+h-2,y-h,'#ffb087');
    box(x+3,y-h-3,4,9,'#514073');box(x+2,y-h-3,6,1,'#ba7193');
    box(x,y+1,w,2,'#493c74');
    for(let z=x+3;z<x+w-4;z+=7){
      for(let a=y+7;a<168;a+=13){box(z,a,4,7,'#403767');box(z+1,a,2,5,rnd()<.63?'#e78f85':'#8b6492');dot(z+2,a-1,'#493c74');}
    }
    box(x,y+17,w,1,'#956289');
  }
  // A bell tower in the distance with a sunlit face.
  for(const x of [32,267]){let y=x==32?87:88;box(x-6,y,13,33,'#70518c');tri(x,y-22,8,23,'#523e79');box(x,y-25,1,8,'#523e79');
    for(const o of [-3,2])box(x+o,y+3,2,8,'#fbab79');}
}

function town(room){
 const p=profile[room];
 for(let x=-18;x<348;){
   const w=R(18+rnd()*15),h=R(rnd()*14+5);
   const y=113+R(6*Math.sin(x/52))-h;
   box(x,y,w,83,p.wall);box(x,y,3,83,p.far);
   tri(x+(w>>1),y-h,(w>>1)+3,h+5,p.roof);
   line(x-2,y+4,x+(w>>1),y-h,p.glow);
   box(x-1,y+4,w+3,2,p.roof);
   if(rnd()<.35)box(x+w-6,y-h+1,3,h,p.roof);
   for(let z=x+5;z<x+w-4;z+=7){
     for(let a=y+9;a<156;a+=13){box(z,a,4,8,p.roof);box(z+1,a+1,2,6,rnd()<.62?p.glow:p.far)}
   }
   x+=w;
 }
}
function lolly(x,y,r,body,hi){
 box(x-1,y,3,153-y,'#75496b');box(x,y,1,152-y,milk);
 disk(x,y,r+1,'#885177');disk(x,y,r,hi);disk(x,y,r-1,body);
 for(let i=0;i<80;i++){
   const t=i/80,angle=t*12.3,radius=t*(r-1);
   box(x+Math.sin(angle)*radius-1,y+Math.cos(angle)*radius-1,2,2,hi);
 }
 star(x-r*.58,y-r*.45,1,milk);
}
function bakery(x,y,w,tint,border){
 const mid=x+R(w/2);
 box(x,y,w,168-y,border);box(x+3,y,w-6,168-y,tint);
 tri(mid,y-22,R(w/2)+3,23,border);
 tri(mid,y-19,R(w/2)-2,20,tint);
 for(let i=0;i<=w/2+1;i+=2){
   const h=y-21+Math.floor(21*i/(w/2+1));
   for(const a of [mid-i,mid+i])disk(a,h,2,'#fff4cb');
 }
 disk(mid,y-6,6,border);disk(mid,y-6,5,'#ffe493');
 note(mid-1,y-3,'#9a5773');
 box(x+4,y+9,w-8,31,border);
 for(let u=x+7;u<x+w-8;u+=10){
    box(u,y+11,7,23,'#ef9c82');box(u,y+11,7,6,'#fecd89');
    box(u,y+19,7,11,'#9470a5');
 }
 for(let i=0;i<w+4;i+=6){
    let c=(i%12===0)?'#f46e8f':'#fff1cc';
    box(x-2+i,y,6,8,c);oval(x+i+1,y+7,3,3,c);box(x-2+i,y,6,2,i%12===0?'#ffa694':'#ffddb0');
 }
 dot(mid+1,y-24,'#ffda83');disk(mid,y-24,4,'#d14b79');disk(mid-1,y-25,1,'#ffcd86');
}
function sweets(){
 for(const [x,y,r,t,c] of [[31,85,13,'#f5749a','#ffd8b6'],[66,75,11,'#4da99f','#bbf3c9'],[95,93,8,'#f5749f','#ffecb6'],[282,83,14,'#e47790','#ffdbc4'],[319,73,10,'#60ac9d','#fff0b6']])lolly(x,y,r,t,c);
 bakery(-16,107,50,'#c97890','#794672');bakery(39,110,44,'#69aaa4','#64557d');
 bakery(238,104,50,'#c96c8b','#75416e');bakery(293,102,50,'#6799ab','#545086');
 for(const [x,y,r,t,c] of [[23,126,9,'#7bbbae','#d8f8d2'],[105,122,11,'#e68299','#ffcaac'],[215,124,10,'#69bab0','#c8f6da'],[311,122,8,'#e78299','#ffe4c1']])lolly(x,y,r,t,c);
}

function drum(x,y,r){
 disk(x,y,r+1,'#3f2d63');disk(x,y,r,'#ffbf74');disk(x,y,r-1,'#8d4a7d');disk(x,y,r-3,'#df6884');disk(x,y,r-5,'#823d75');
 for(let j=0;j<12;j++){const a=j*TAU/12;dot(x+(r-2)*Math.cos(a),y+(r-2)*Math.sin(a),'#ffd992')}
 note(x-1,y+4,'#ffdb88');
}
function musicHall(){
 const x=164;
 for(let d of [-1,1]){
  const z=x+d*63;
  box(z-11,88,23,58,'#554278');box(z-9,88,4,58,'#955282');
  box(z-13,87,27,3,'#392f66');tri(z,66,14,23,'#453566');
  line(z-12,86,z,66,'#e3988d');box(z,57,1,13,'#f9a992');disk(z,58,2,'#ffdf87');
  drum(z,97,10);
  for(let a=0;a<4;a++){
   const xx=x+d*(27+6*a);
   box(xx-2,81+a*3,6,51,'#3b3366');box(xx-1,82+a*3,3,49,'#c15f8c');
   box(xx-2,81+a*3,6,2,'#ffbb7a');box(xx-1,84+a*3,1,30,'#ff996e');
  }
 }
 box(x-54,98,109,70,'#4c386c');
 for(let q=-4;q<=4;q++) {
  let k=x+q*12;
  box(k-2,101,5,48,'#aa537f');box(k-2,101,2,47,'#f68c7d');
  box(k-3,99,7,6,'#ffc588');box(k-5,104,11,2,'#9e5689');
  if(q<4)box(k+3,105,7,42,'#44265b');
 }
 for(let q=-52;q<=52;q++){
   let t=Math.cos(q*Math.PI/110),height=R(94-37*t);
   box(x+q,height,1,101-height,'#662e68');
   box(x+q,height+3,1,93-height,Math.floor((q+56)/8)%2===0?'#ad4f7b':'#86376c');
   box(x+q,height,1,2,'#ffd181');
 }
 box(108,95,113,4,'#3b2d5d'); box(110,95,109,1,'#ffad7c');
 for(let q=112;q<218;q+=5)disk(q,97,1,'#ffe794');
 drum(164,83,18);
 for(const d of [-1,1]){
   line(164+d*11,71,164+d*18,53,'#402556',3);line(164+d*11,71,164+d*18,53,'#fba576',1);
   disk(164+d*18,53,4,'#482660');disk(164+d*18,52,3,'#ffc581');disk(163+d*18,51,1,'#fff5ba')
 }
 star(164,54,4,'#ffe08d');
}
function turret(x,y,big=false){
  const w=big?16:11;
  box(x-w,y,2*w+1,157-y,'#372b62');box(x-w+1,y,5,157-y,'#775089');
  box(x-w+1,y,1,60,'#d07998');
  for(let a=-1;a<=1;a++){
   let n=x+a*(big?9:6);box(n-2,y+8,5,21,'#201f55');box(n-1,y+10,3,16,'#f59c77');
   tri(n,y+6,3,5,'#f59c77');box(n,y+9,1,15,'#ffde99');dot(n,y+7,milk)
  }
  for(let a=-w;a<=w;a+=6)box(x+a,y-4,4,5,'#443870');
  box(x-w-2,y-1,2*w+5,4,'#292655');box(x-w-2,y-1,2*w+5,1,'#e59f82');
  const t=big?33:21;
  tri(x,y-t,w+1,t-2,'#20234a');
  line(x,y-t,x-w+1,y-3,'#d26c89');line(x,y-t,x-5,y-3,'#8e4c81');line(x,y-t,x,y-9,'#4d4088');
  box(x,y-t-7,1,8,'#f7a77c');disk(x,y-t-6,2,'#ffd881');
}
function fortress(){
 box(18,112,292,58,'#433672');
 for(let z=17;z<316;z+=8){box(z,108,5,4,'#453875');box(z,108,5,1,'#ad6584');box(z+2,120,2,12,z%3?'#bd6e89':'#f9b975')}
 for(const d of [-1,1]){turret(164+d*91,78,true);turret(164+d*58,99);turret(164+d*32,111)}
 // Central gate in a darker value than the active fighting plane.
 const x=164;disk(x,128,28,'#3a2859');disk(x,128,25,'#885087');disk(x,128,23,'#3a2859');disk(x,128,19,'#231f51');
 box(145,127,39,23,'#231f51');
 for(let j=0;j<=12;j++){let a=j*Math.PI/12;disk(164-Math.cos(a)*26,128-Math.sin(a)*26,1,'#f3ad78')}
 for(let q=-2;q<=2;q++){box(x+q*6,112,2,40,'#432658')}
 box(134,124,61,4,'#563265');box(134,123,61,1,'#bd7086');
}
function drapes(){
 for(const side of [-1,1]){
    const pos=(n,w=1)=>side<0?n:328-n-w;
    for(let y=24;y<151;y++){
      const t=(y-24)/84;
      const w=R(11+46*Math.pow(Math.min(1,Math.abs(t-1)),1.55));
      box(pos(-18,w+18),y,w+18,1,'#502152');
      for(let k=0;k<5;k++){
        let v=k*(w+11)/5-10,b=R((w+11)/10);
        box(pos(v,b),y,b,1,'#792754');box(pos(v,b),y,2,1,'#aa395e');
      }
      dot(pos(w),y,'#f5a075');dot(pos(w-3),y,'#d55869')
    }
    box(pos(-15,31),101,31,6,'#713561');box(pos(-15,31),102,31,3,'#faa269');
    const n=pos(16);
    line(n,106,n-side*10,117,gold);
    disk(n-side*10,117,2,'#f5a866');tri(n-side*10,119,3,7,'#dc8069');
 }
}
function pennants(x0,y0,x1,y1,bend,decor,room){
 const point=x=>R(y0+(y1-y0)*(x-x0)/(x1-x0)+bend*Math.sin(Math.PI*(x-x0)/(x1-x0)));
 for(let i=x0;i<=x1;i++)dot(i,point(i),room===4?'#d59a74':'#633b74');
 for(let i=x0+5,n=0;i<x1-4;i+=8,n++){
   const y=point(i);
   if(n%3===0){box(i,y+1,1,5,'#714172');disk(i,y+6,2,'#e5806f');disk(i,y+6,1,'#ffe9aa');decor.push([i,y+6,n])}
   else if(room===4){box(i,y+1,1,6,'#b8808d');star(i,y+7,1,gold)}
   else for(let k=0;k<5;k++)box(i-2+Math.floor(k/2),y+1+k,5-2*Math.floor(k/2),1,['#f75f88','#6cbac4','#ffcf7e'][n%3]);
 }
}
function lamps(){
  for(const x of [25,303]){
    const dark='#2b244f',side=x<120?1:-1;
    box(x-2,79,5,99,dark);box(x-1,84,1,89,'#97668a');box(x-5,168,11,9,dark);box(x-4,164,9,5,dark);box(x-3,164,7,1,'#c58b89');
    line(x,100,x+side*11,89,dark,2);line(x,90,x+side*17,90,dark,2);box(x+side*16,91,1,6,dark);
    let nx=x+side*16;disk(nx,104,9,dark);disk(nx,104,8,'#bf747d');disk(nx,104,7,'#4c3669');note(nx-1,107,'#ffc871');
    const spots=[[x,72],[x-side*12,86]];
    line(x,102,x-side*12,94,dark,2);
    for(const [u,v] of spots){
      disk(u,v,12,'#ffae5723');disk(u,v,8,'#ffbc5730');
      box(u-5,v-6,11,13,dark);box(u-4,v-5,9,11,'#f48f63');box(u-3,v-4,7,9,'#ffdc8b');box(u-2,v-3,5,7,'#fff4c2');
      box(u-6,v-7,13,2,dark);tri(u,v-14,6,7,dark);dot(u,v-15,dark);box(u-4,v+7,9,2,dark);box(u-1,v+9,3,3,dark);
    }
  }
  for(let x of [0,26,306,322]){box(x-12,168,25,9,'#433069');for(let k=0;k<18;k++){let a=x-11+rnd()*22,b=159+rnd()*12;disk(a,b,2,'#40737c');if(k%3===0)disk(a,b-2,1,k%2?'#f58ba3':'#ffbb92')}}
}

function front(room,decor){
 if(room===1){
   for(let x=-20;x<348;x+=10){
      let y=145+2*Math.sin(x/40);
      box(x,y,10,35,'#664979');disk(x+4,y,5,'#956087');disk(x+4,y-1,3,'#ab7393');
      box(x+4,y,1,20,'#bb7592');
   }
   for(let i=0;i<150;i++)disk(rnd()*368-20,167+rnd()*13,3+rnd()*4,rnd()<.6?'#445878':'#417581');
   pennants(-8,23,130,22,23,decor,1);pennants(130,22,341,29,17,decor,1);
 }else if(room===2){
   box(-20,141,368,40,'#332f66');
   for(let x=-28;x<W+14;x+=28){
     disk(x+14,155,10,'#4e447e');disk(x+14,155,8,'#332f66');
     box(x,145,2,28,'#514781');box(x+1,145,1,27,'#675789');
     box(x+13,153,3,3,'#675789');box(x+14,151,1,7,'#675789');
   }
   box(-20,139,368,2,'#675280');box(-20,142,368,2,'#3a326a');box(-20,168,368,2,'#6f5985');
   pennants(-8,30,197,36,22,decor,2);pennants(198,36,340,20,23,decor,2);
 }else{
   const palace=room===4;
   box(-20,136,368,42,palace?'#302957':'#46346d');
   for(let x=-12;x<348;x+=16){
      box(x,136,10,36,'#30244f');disk(x+5,142,4,'#553970');box(x+4,142,2,12,'#804e80');
   }
   box(-20,132,368,2,'#764579');box(-20,134,368,3,'#492e61');
   if(!palace){
     pennants(-10,26,107,31,16,decor,3);pennants(108,31,218,24,10,decor,3);pennants(218,24,345,26,18,decor,3);
   }else{
     pennants(-5,19,84,19,17,decor,4);pennants(84,19,240,19,19,decor,4);pennants(240,19,350,22,15,decor,4);
     drapes();
   }
 }
 wash(103,178,room===1?'#41386b00':'#35255f00','#39326558','#342e60c8','#27224edb','#251f4a');
 box(-20,178,368,14,'#251f4a');
 if(room===2||room===3)lamps();
 if(room===1){
   for(const x of [3,286]){
     for(let j=0;j<13;j++){
       let px=x+rnd()*38,py=166+rnd()*9;
       disk(px,py,4,'#345379');
       disk(px-1,py-1,2,'#457384');
       if(j%4===0){disk(px-2,py-4,2,'#bb6281');dot(px-2,py-5,'#fba496')}
     }
   }
 }
 if(room>=3){
   // Very low contrast ornament; no luminous marks near incoming projectiles.
   box(-16,171,W+32,1,room===3?'#453369':'#39305d');
   box(-16,174,W+32,2,'#333059');
   if(room===4)for(let z=8;z<328;z+=24){
      box(z,137,1,32,'#48356a');
      box(z-1,142,3,13,'#453463');disk(z,161,3,'#453463');
   }
 }
}

function keyboard(x,y,w,elevated=false){
 if(elevated)box(x-1,y-1,w+2,14,ink);
 box(x,y,w,11,'#9586b8');box(x,y,w,8,'#ffe8bf');
 for(let k=0;k<w;k+=8){
   const width=Math.min(8,w-k);
   box(x+k,y,1,11,'#57496d');if(width>1)box(x+k+1,y,width-1,1,'#fffde4');
   if(k&&k%56!==0&&k%56!==24&&k<=w-2){box(x+k-2,y,4,5,'#201e42');box(x+k-1,y,2,3,'#473761')}
 }
 if(elevated){
   box(x-2,y-1,w+4,2,'#ffcf73');box(x,y,w,1,'#fff9c5');box(x,y+10,w,2,'#bd736d');
   for(const u of [x+5,x+w-5]){box(u-4,y+12,9,2,ink);box(u-2,y+14,5,2,'#784576');dot(u,y+16,'#ffcb66')}
 }
}
function make(g,width,height){
 const canvas=typeof document!=='undefined'?document.createElement('canvas'):
   typeof OffscreenCanvas!=='undefined'?new OffscreenCanvas(width,height):new g.canvas.constructor(width,height);
 canvas.width=width;canvas.height=height;
 ctx=canvas.getContext('2d');ctx.imageSmoothingEnabled=false;return canvas;
}
function layer(g,f){
 const c=make(g,368,212);ctx.translate(20,0);f();return c;
}
let keys;
function paint(g,room){
 if(!keys){keys=make(g,384,12);keyboard(0,0,384);box(0,11,384,1,ink)}
 const decor=[],dots=[];
 seed=183+room*411;
 const skybox=layer(g,()=>sky(room));
 const houses=layer(g,()=>{
   if(room===2){tower(197,81);roofs()}
   else{town(room);if(room===1)sweets();else if(room===3)musicHall();else fortress()}
 });
 const border=layer(g,()=>front(room,decor));
 for(let i=0;i<16;i++)dots.push([R(rnd()*W),R(30+rnd()*51),rnd()*TAU]);
 return {skybox,houses,border,decor,dots};
}
function animation(room,t,a,scenery,scroll){
 const offset=R(scroll*.049),drift=R(scroll*.009),baseAlpha=ctx.globalAlpha;
 for(const [x,y,p] of scenery.dots){
   let f=Math.sin(t*1.7+p);
   if(f>.83)star(x-drift,y,f>.982?2:1,room>2?'#fff4d9':'#fffacf');
   else if(f>0)dot(x-drift,y,'#fff1ca');
 }
 for(const [x,y,k] of scenery.decor){
   let b=Math.cos(t*3+k*.75);
   if(a>=0&&a*380>=x){disk(x-offset,y,4,'#ffd7884a');disk(x-offset,y,2,'#fff2ad');dot(x-offset,y,milk)}
   else if(b>.42){disk(x-offset,y,3,'#f5a59533');dot(x-offset,y,milk)}
 }
 if(room===3){
   for(let side of [-1,1]){
      const xx=164+side*63-R(scroll*.025);
      for(let i=0;i<10;i++){
         const x=xx+1+i,y=58+R(1.5*Math.sin(t*4-i*.46));
         box(x,y,1,5-(i%5===4?1:0),i<6?'#f37b84':'#d45578');dot(x,y,'#ffcc89');
      }
   }
 }
 const anchors=room===1?[96,153,272]:room===2?[67,156,245]:room===3?[59,190,264]:[83,179,252];
 for(let i=0;i<3;i++){
    const h=(t*.19+i*.34)%1;
    if(h<.77){
       ctx.globalAlpha=baseAlpha*.76*Math.min(1,h*7,(.77-h)*6);
       note(anchors[i]+R(3*Math.sin(6*h+i))-offset,91-i*7-h*50,i===0?'#ffc476':i===1?'#a1e6e8':'#fff0af',i===2);
    }
 }
 ctx.globalAlpha=baseAlpha;
 if(a>=0){
   for(let i=0;i<10;i++){
     const life=a-i*.08;if(life<0||life>1.33)continue;
     const x=15+i*33+R(Math.sin(life*5)*4);
     ctx.globalAlpha=baseAlpha*Math.max(0,1-life*.75);
     star(x,175-life*74,2,i%2?gold:mint);
   }
   ctx.globalAlpha=baseAlpha;
 }
}
const islands=new Map();
function draw(g,room,clock=0,platforms=[],clearAge=-1,scroll=0,pan=0){
 room=Math.max(1,Math.min(4,room|0));
 if(!cache.has(room))cache.set(room,paint(g,room));
 const s=cache.get(room);
 g.save();g.imageSmoothingEnabled=false;g.beginPath();g.rect(0,24,W,166);g.clip();
 g.drawImage(s.skybox,-20-R(scroll*.009),0);
 g.drawImage(s.houses,-20-R(scroll*.025),0);
 g.drawImage(s.border,-20-R(scroll*.049),0);
 ctx=g;animation(room,clock,clearAge,s,scroll);
 g.translate(0,pan);
 for(const p of platforms){
   const w=R(p.w);
   if(!islands.has(w)){
      const c=make(g,w+4,18);keyboard(2,1,w,true);islands.set(w,c);ctx=g;
   }
   g.drawImage(islands.get(w),R(p.x)-2,R(p.y)-1);
 }
 g.drawImage(keys,-(R(scroll)%56+56)%56,178);
 if(clearAge>=0){
    const edge=clearAge*380;
    for(let j=0;j<41;j++){
       let d=edge-j*8;if(d<0)break;
       const x=j*8+1;
       box(x,183,7,3,d>55?'#b9f7d2':'#fffbc5');
       box(x,186,7,1,d>55?mint:milk);
       if(d<47)star(x+3,176-d*.12,1,milk);
    }
 }
 g.restore();ctx=null;
}
export const PianoStreet = { draw };
