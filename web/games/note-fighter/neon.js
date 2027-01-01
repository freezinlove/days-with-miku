// All artwork below is snapped to the game's 328 x 212 grid.
export const NeonCity=(()=>{
  const {sin,cos,round:R,abs,sqrt,PI}=Math,cache=new Map();
  const ink='#10132e',violet='#252456',cyan='#6ce8ff',pink='#ff75b8',pale='#e1faff';
  let g;
  function b(x,y,w,h,c){g.fillStyle=c;g.fillRect(R(x),R(y),R(w),R(h))}
  function line(x,y,u,v,c,w=1){
    const n=Math.max(abs(x-u),abs(y-v),1);
    for(let j=0;j<=n;j++)b(x+(u-x)*j/n,y+(v-y)*j/n,w,w,c)
  }
  function coin(x,y,r,c){
    for(let j=-r;j<=r;j++){const w=R(sqrt(r*r-j*j));b(x-w,y+j,2*w+1,1,c)}
  }
  function spark(x,y,c){b(x-1,y,3,1,c);b(x,y-1,1,3,c)}
  function plate(x,y,w,h,c){
    b(x+2,y,w-4,h,c);b(x,y+2,w,h-4,c);b(x+1,y+1,w-2,h-2,c)
  }
  function deck(x,y,r,a,base){
    coin(x,y,r,ink);
    for(let i=r-2;i>r/3;i-=3)coin(x,y,i,i===r-2?a:base),coin(x,y,i-1,'#1a1e48');
    for(let d of [-1,1]){
      line(x+d*r*.37,y-d*r*.5,x+d*r*.47,y-d*r*.7,'#9a9ec5',2);
      line(x+d*r*.55,y-d*r*.34,x+d*r*.73,y-d*r*.48,'#586998')
    }
    coin(x,y,R(r/3),a);coin(x,y,2,ink)
  }
  function stack(x,y,a){
    plate(x,y,39,100,ink);plate(x+2,y+3,35,95,'#313161');b(x+4,y+4,31,89,ink);
    for(let [dy,r] of [[19,12],[53,14],[85,10]]){
      coin(x+19,y+dy,r,a);coin(x+19,y+dy,r-1,'#27295a');
      coin(x+19,y+dy,r-3,'#42447e');coin(x+19,y+dy,r-5,ink);coin(x+19,y+dy,r-8,a)
    }
  }
  function city(room){
    const layer=document.createElement('canvas');layer.width=376;layer.height=216;
    g=layer.getContext('2d');g.translate(24,0);
    const n=room-13;
    const sky=g.createLinearGradient(0,24,0,155);
    sky.addColorStop(0,['#15194c','#171645','#241947','#171535'][n]);
    sky.addColorStop(.65,['#5550ac','#28559a','#7a3989','#493686'][n]);
    sky.addColorStop(1,['#e36fac','#4fadc0','#eb6792','#ce5a91'][n]);
    b(-24,0,376,212,sky);
    for(let i=1;i<=84;i++){
      const x=i*137%373-24,y=25+i*i*17%94;
      if(i%13===0)spark(x,y,'#aaaadb');else b(x,y,1,1,'#8684c8')
    }
    if(n<2){
      const x=n?88:176;
      for(let j=-28;j<=28;j++){
        if(j>=1&&j%5===0||j>14&&j%5===1)continue;
        const w=R(sqrt(784-j*j));b(x-w,75+j,w*2+1,1,n?'#8ddef0':j<-6?'#ffd9a1':j<7?'#ff96a6':'#e367b0')
      }
      for(let j=0;j<10;j++)b(x+(j%2?1:-1)*(24+j*6)-12,65+j*4,19+j%4*5,1,'#c58ad5')
    }
    for(let k=0;k<3;k++){
      let x=-24;
      for(let i=0;x<352;i++){
        const z=i*71+n*53+7*k,w=9+(z*z*17%14)+k*6;
        const y=79+k*21+z*37%37-((z%5===1||i===2)&&k===1?44:0);
        const c=['#484489','#302f69','#191e49'][k];
        b(x,y,w-1,193-y,c);b(x+4,y-4,w-8,4,c);
        if(z%3===0){b(x+5,y-16,1,16,c);b(x+5,y-16,2,2,'#e366ae')}
        const t=z%2?'#6877b8':'#a45b9c';
        b(x+1,y,1,160-y,t);
        for(let v=y+3;v<170;v+=k===2?6:5)for(let u=x+4;u<x+w-3;u+=5){
          if((u*v+z*37)%7<3)b(u,v,k?3:2,k?2:1,(u+v+z)%6?t:'#b483b6')
        }
        x+=w
      }
    }
    if(n===0){
      // Elevated monorail. Leave the skyline open between the billboards.
      for(const x of [23,261]){
        const a=x<164?'#f47dbb':'#76d8f1',y=x<164?66:47;
        plate(x,y,43,57,ink);plate(x+2,y+2,39,53,a);plate(x+3,y+3,37,51,'#383363');
        deck(x+21,y+22,16,a,'#506497');
        for(let i=0;i<7;i++)b(x+8+i*4,y+42,2,i%2?4:7,a)
      }
      b(-24,134,376,8,ink);b(-24,135,376,2,'#78619b');
      for(let i=-20;i<350;i+=24){line(i,142,i+24,165,'#383762',2);line(i+24,142,i,165,'#383762',2)}
    }else if(n===1){
      for(const x of [3,274]){
        stack(x+6,51,x<164?'#507cbd':'#b158a2');
        for(let i=0;i<6;i++)line(x+49,60+16*i,x+57,68+16*i,'#565898',2)
      }
      for(let j=0;j<7;j++)b(67,120+j*9,194,3,'#313766');
    }else{
      for(let d of [-1,1]){
        const a=d<0?'#5eaddc':'#c75caa',x=d<0?6:282;
        stack(x,60,a);
        for(let i=0;i<3;i++){
          const u=164+d*(79+i*10);
          line(u,68,u+d*13,56,a,2);line(u,68,u+d*13,80,a,2)
        }
        if(n===3){
          plate(164+(d<0?-106:40),71,66,67,ink);
          deck(164+d*73,103,30,a,'#5c5d93');
          line(164+d*98,80,164+d*98,105,'#9090bb',2);
          line(164+d*98,105,164+d*90,110,'#9090bb',2)
        }
      }
      for(let i=-20;i<350;i+=15){
        line(i,27,i+15,38,'#626194',2);line(i+15,38,i+29,27,'#53547f',2)
      }
      b(-24,24,376,3,ink);b(-24,39,376,3,ink);
      if(n===2){
        b(163,28,2,38,ink);
        coin(164,69,25,ink);
        for(let i=-4;i<=4;i++)for(let j=-4;j<=4;j++)if(i*i+j*j<21){
          b(162+i*5,67+j*5,4,4,['#7f81bf','#dd93cb','#6861a0','#81c4df'][(i*i+5*j+20)%4])
        }
      }else{
        // Headphone arch over the DJ desk.
        coin(164,81,34,ink);coin(164,81,31,'#936fb2');coin(164,81,29,'#1b1b49');
        for(let i=0;i<2;i++){
          const x=132+56*i,a=i?'#df78bb':'#6ccbec';
          plate(x-3,74,14,23,ink);plate(x,76,8,19,a);
          coin(153+i*17,87,5,a);b(156+i*17,67,3,20,a)
        }
        b(156,65,20,4,'#b28bdb');plate(96,127,136,44,ink)
      }
    }
    cache.set(room,layer);return layer
  }
  function platform(x,y,w,solid,color){
    const h=solid?188-y:10;
    plate(x-1,y-2,w+2,h+3,ink);b(x+1,y,w-2,h,'#313663');
    b(x+1,y,w-2,3,color);b(x+3,y,w-6,1,pale);
    let end=x+w-6;
    for(let u=x+4;u<end;u+=9){
      b(u,y+4,6,4,ink);b(u+1,y+4,3,1,'#7271a5');
      if(solid){b(u,y+10,6,25,ink);b(u+1,y+11,3,18,'#565387');b(u+1,y+25,3,4,color)}
    }
    b(x+3,y+9,w-6,1,color);
    for(let d of [x+2,x+w-5]){b(d,y+4,3,4,ink);b(d+1,y+5,1,2,pale)}
  }
  function draw(context,room,t,platforms,age=-1,scroll=0,pan=0){
    const layer=cache.get(room)||city(room);g=context;g.save();
    g.beginPath();g.rect(0,0,328,212);g.clip();g.drawImage(layer,-24-R(scroll*.043),0);
    if(room===13){
      const left=R((t*40+scroll*.12)%560)-215;
      for(let i=0;i<4;i++){
        const x=left+i*50;
        plate(x,120,49,14,'#141d44');plate(x+1,121,47,9,'#9d9bce');b(x+1,130,47,2,'#f471ac');
        for(let j=0;j<6;j++){b(x+4+7*j,123,5,5,'#354c8c');b(x+4+7*j,124,4,2,'#98e8ee')}
      }
      b(left+197,128,5,2,'#ffe39c')
    }else{
      if(room>14){
        for(let d of [-1,1])for(let j=0;j<3;j++){
          const x=164+d*(32+48*j),u=x-75*d+65*sin(t*1.36+j*2);
          line(x,44,u,156,d<0?'#6699ff44':'#ee65bd44',3);
          line(x+4,44,u+19,156,d<0?'#69ceec54':'#ff83cf54');b(x-4,42,9,4,'#c4a4e1')
        }
        if(room===15){
          for(let i=0;i<4;i++)spark(164+R(18*cos(t*2+i*7)),69+R(14*sin(t*2+i*11)),'#ffefd8')
        }
      }
      for(let i=0;i<39;i++){
        const u=50+i*6,n=R(3+3*sin(i*.63+t*5)+2*cos(i*.3-t*7));
        for(let j=0;j<n;j++)b(u,room===16?143-j*4:159-j*4,4,3,i>19?'#df69bc':'#49b6e5')
      }
      if(room>=15)for(let i=0;i<46;i++){
        const x=7*i,y=161+(i*7%5)+R(3*sin(t*6+i));
        line(x,y,x+4*sin(t*5+i),y-13,ink,2);line(x,y-6,x+5*sin(t*5+i),y-14,i%2?pink:cyan,2);
        coin(x,y,4,ink);b(x-4,y+3,9,19,ink)
      }
    }
    b(0,24,328,166,room===16?'#0d103d75':'#15174463');
    g.translate(0,pan);
    b(0,176,328,36,ink);b(0,178,328,2,age>=0?'#ffdf81':'#b3afff');
    for(let i=-1;i<22;i++){
      const u=i*16-R(scroll)%16;
      b(u,181,14,7,'#393861');b(u+3,181,9,1,i%2?'#7fbeed':'#d478bc');
      b(u+4,184,7,2,i%2?'#345e9e':'#864d84')
    }
    for(const l of platforms)platform(l.x,l.y,l.w,l.solid,age>=0?'#ffda74':l.x+l.w/2<165?cyan:pink);
    g.restore()
  }
  return {draw}
})();
