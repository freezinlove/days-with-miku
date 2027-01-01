// The same pixel sets run in the room and in the offline cartridge.
'use strict';
globalThis.noteRunnerWorlds = function(screen, pixels, portrait, pawn, reduced) {
  const {g, rect, oval, line, poly, seed} = pixels(screen);
  const {round, sin, cos, PI} = Math;
  const W=328, span=480, ink='#150f35', cream='#fff5d9', mint='#7bfff0';
  const cache=[];
  const block=(c,x,y,w,h,color)=>rect(x,y,w,h,color,c);
  const disc=(c,x,y,r,color)=>oval(x,y,r,r,color,c);
  const mod=(x,n)=>((x%n)+n)%n;
  function layer(draw,w=span,h=190){
    const sheet=document.createElement('canvas');
    sheet.width=w;sheet.height=h;
    const c=sheet.getContext('2d');
    c.imageSmoothingEnabled=false;
    draw(c);
    return sheet;
  }
  function wash(c,top,bottom,...colors){
    const grad=c.createLinearGradient(0,top,0,bottom);
    colors.forEach((color,i)=>grad.addColorStop(i/(colors.length-1),color));
    block(c,0,top,c.canvas.width,bottom-top,grad);
  }
  function skyWash(c,bottom,...colors){
    // Extra sky above the HUD lets the camera move without stretching the sun.
    block(c,0,0,W,26,colors[0]);
    wash(c,26,bottom,...colors);
  }
  function scatter(c,rand,n,y,h,color,spark=false){
    for(let i=0;i<n;i++){
      const x=round(rand()*c.canvas.width),v=round(y+rand()*h);
      block(c,x,v,spark?1:3+rand()*21,1,color);
      if(spark&&i%13===0){
        block(c,x-1,v,3,1,color);block(c,x,v-2,1,5,color);
      }
    }
  }
  function moon(c,x,y,r,color,glow){
    for(const more of [18,9,4])disc(c,x,y,r+more,glow);
    disc(c,x,y,r,color);
  }
  function mountains(c,base,height,color){
    for(let x=0;x<span;x+=2){
      const a=x*2*PI/span;
      const edge=base+height*(sin(3*a)+.44*cos(8*a)+.16*sin(17*a)+.09*cos(39*a));
      block(c,x,edge,2,190-edge,color);
    }
  }
  function skyline(c,rand,y,h,face,side,light){
    for(let x=0;x<span;){
      const w=7+round(rand()*14),top=y-round(7+rand()*h);
      block(c,x,top,w,y-top,face);
      block(c,x+w-4,top,4,y-top,side);
      if(rand()>.5)block(c,x+2,top-4,3,4,face);
      for(let v=top+3;v<y-2;v+=5)for(let u=x+2;u<x+w-5;u+=4){
        if(rand()<.44)block(c,u,v,2,2,light);
      }
      x+=w+1;
    }
  }
  function sea(c,rand,y,a,b,shine){
    wash(c,y,190,a,b);
    scatter(c,rand,75,y+1,190-y,shine);
  }

  // Towering summer clouds, wind and a fishing town above the sea.
  function summer(rand){
    const sky=layer(c=>{
      skyWash(c,145,'#3677db','#5bc0ef','#bcf5ed','#fff6c1');
      scatter(c,rand,24,33,65,'#effaff44');
      moon(c,95,51,12,'#fffeec','#fffcd72c');
    },W);
    const far=layer(c=>{
      for(const [x,y,s] of [[78,116,1],[200,116,.53],[307,111,.92],[411,114,.6]]){
        for(const [a,b,r] of [[0,39,31],[27,28,24],[-29,23,23],[-48,12,12],[50,10,14],[11,14,24],
          [-48,30,10],[-32,43,11],[-21,55,9],[19,51,9],[4,64,8],[-13,29,14],[17,22,10]]){
          const u=x+a*s,v=y-b*s;
          disc(c,u,v,round(r*s),'#fffef1');
          disc(c,u+3,v+4,round(r*s*.95),'#e4f6ff');
          disc(c,u+7,v+9,round(r*s*.86),'#bfdef6');
        }
        for(let i=0;i<14;i++)oval(x+(rand()-.5)*91*s,y-(5+rand()*18)*s,round(4+rand()*10),2,'#d4eafa',c);
      }
      scatter(c,rand,28,86,26,'#f6faffab');
      mountains(c,116,7,'#8bbade');
      mountains(c,124,5,'#5e9ebf');
      sea(c,rand,129,'#66d0df','#3c63a9','#c6ffff9f');
      for(const [x,y] of [[31,140],[217,145],[378,137]]){
        poly(c,[[x,y],[x,y-10],[x-6,y]],'#fff5d9');
        block(c,x-7,y+2,10,2,'#4a7aa5');
      }
    });
    const near=layer(c=>{
      for(const x of [8,44,81,113,278,302,342,378,410,439,472]){
        const y=139+round(rand()*9);
        block(c,x-19,y,38,48,'#5776ad');block(c,x-18,y,29,48,'#ebd5b6');
        block(c,x-11,y-9,5,10,'#afb9d2');
        poly(c,[[x-22,y+1],[x-15,y-6],[x+13,y-6],[x+21,y+1]],x%3?'#447caa':'#dc7d79');
        block(c,x-19,y+1,39,2,'#465887');
        for(let i=-15;i<9;i+=8)block(c,x+i,y+5,5,7,'#7191b7');
      }
      const x=293;
      poly(c,[[x-5,146],[x-3,107],[x+3,107],[x+5,146]],'#fff7da');
      block(c,x-4,115,8,6,'#df6d6e');block(c,x-4,129,8,6,'#df6d6e');
      block(c,x-6,106,13,3,'#454d83');block(c,x-3,101,7,5,'#ffe0a3');
      poly(c,[[x-6,101],[x,96],[x+6,101]],'#c95d6a');
      for(let i=0;i<40;i++){
        const u=round(rand()*span);
        disc(c,u,162+rand()*8,round(5+rand()*8),i%2?'#358094':'#4aa58d');
      }
    });
    return {sky,far,near};
  }

  // The local train overtakes the runner on the far side of the river.
  function sunset(rand){
    const sky=layer(c=>{
      skyWash(c,133,'#73459f','#ed7990','#ffaf69','#ffdf91');
      moon(c,216,85,24,'#ffef9c','#ffdc6633');
      scatter(c,rand,28,43,54,'#ffdba67a');
      sea(c,rand,117,'#f58971','#654378','#ffc56d96');
      for(let i=0;i<35;i++)block(c,181+rand()*51,118+rand()*41,4+rand()*22,1,'#ffdb83');
    },W);
    const far=layer(c=>{
      for(const [x,y] of [[68,57],[163,80],[310,50],[415,74]]){
        for(let j=0;j<9;j++){
          const u=x-39+rand()*78,v=y-6+rand()*9;
          oval(u,v,round(5+rand()*20),round(1+rand()*3),'#ffad88',c);
          block(c,u-14,v+3,27,1,'#ffd184');
        }
      }
      mountains(c,111,5,'#db747c');
      c.clearRect(0,117,span,74);
      skyline(c,rand,117,15,'#ae5c79','#974f72','#ffb67f');
      block(c,0,116,span,2,'#975273');
    });
    const train=layer(c=>{
      for(let x=2;x<300;x+=76){
        block(c,x-2,15,77,5,'#574069');
        block(c,x+2,2,69,3,'#874e6e');block(c,x,4,73,14,'#efad8b');
        block(c,x,13,73,3,'#cc5967');
        for(let i=3;i<70;i+=10){
          block(c,x+i,6,7,6,'#613f68');
          block(c,x+i+1,7,5,4,i%3?'#ffe7a3':'#ffb76d');
          if(i===13||i===53)block(c,x+i-2,5,1,13,'#a75668');
        }
      }
      block(c,297,13,6,3,'#fff7bd');
    },304,20);
    const near=layer(c=>{
      block(c,0,143,span,5,'#563360');block(c,0,144,span,1,'#b45370');
      for(let x=15;x<span;x+=80){
        block(c,x,104,2,39,'#724367');block(c,x-4,107,11,2,'#724367');
        block(c,x-3,148,9,31,'#533362');
        for(const d of [-1,1])line(c,x,162,x+d*19,148,2,'#513466');
      }
      block(c,0,110,span,1,'#754266');
    });
    return {sky,far,near,train};
  }

  function tokyo(rand){
    const sky=layer(c=>{
      skyWash(c,143,'#131746','#344488','#4b85ad','#cfafd2');
      // Close the slender gaps between towers, even when the camera is level.
      block(c,0,143,W,47,'#33306c');
      scatter(c,rand,60,28,70,'#c2d5ff9e',true);
      moon(c,78,53,11,'#cbe6fa','#87a9ea2a');
    },W);
    const far=layer(c=>{
      skyline(c,rand,164,70,'#535d9d','#4b5295','#77b4d6');
      for(const x of [208,433]){
        block(c,x-1,36,2,37,'#fa859c');block(c,x-1,42,2,4,'#ffffdd');
        disc(c,x,36,1,'#ffd5a3');disc(c,x,36,4,'#ff448952');
        for(let i=0;i<9;i++){
          const a=round(i*i*.27)+1,b=round((i+1)**2*.27)+1,y=66+i*8;
          for(const side of [-1,1]){
            line(c,x+side*a,y,x+side*b,y+8,2,'#e35f96');
            line(c,x-side*a,y,x+side*b,y+8,1,'#ffb797');
          }
          block(c,x-b,y+8,2*b+2,1,'#eb81a2');
        }
        for(const [y,w] of [[64,4],[91,9]]){
          block(c,x-w,y,w*2+2,6,'#683774');
          block(c,x-w,y+1,w*2+2,2,'#ffa49b');
        }
      }
      skyline(c,rand,182,50,'#324382','#33306c','#8495df');
    });
    const near=layer(c=>{
      for(const [x,y,w] of [[5,110,23],[48,85,41],[107,129,18],[162,113,25],[224,128,35],[284,78,32],[361,113,19],[407,96,36]]){
        block(c,x,y,w,100,'#20215a');block(c,x+4,y-6,9,6,'#29265f');
        block(c,x+w-7,y-13,1,13,'#29265f');block(c,x+w-7,y-13,1,1,'#ffb3ac');
        for(let j=y+4;j<169;j+=5){
          block(c,x+2,j,w-8,2,'#39609a');
          for(let i=3;i<w-8;i+=5)if(rand()>.57)block(c,x+i,j,3,2,rand()>.2?'#63bccb':'#e085ba');
        }
        block(c,x+w-4,y+2,1,61,'#4a63bc');
        if(w>=30){
          block(c,x-5,y+10,10,31,'#411b57');block(c,x-4,y+11,8,29,'#be4c91');
          for(let j=y+14;j<y+40;j+=9){
            block(c,x-3,j,6,1,'#ffadca');block(c,x-1,j-1,1,6,'#ffadca');
            block(c,x-2,j+4,4,1,'#ffadca');
          }
        }
      }
    });
    return {sky,far,near};
  }

  function festival(rand){
    const sky=layer(c=>{
      skyWash(c,141,'#994990','#ec879b','#ffbf8c','#fff3ba');
      moon(c,121,70,20,'#ffdfac','#fcefa628');
      scatter(c,rand,40,46,52,'#ffd4ad88');
    },W);
    const far=layer(c=>{
      mountains(c,96,9,'#ab6381');mountains(c,110,9,'#7d4c79');
      for(const x of [61,327]){
        block(c,x,46,2,80,'#553358');
        for(let j=0;j<4;j++){
          const y=70+j*16,w=15+j*4;
          block(c,x-w+7,y,w*2-14,18,'#c45657');
          for(let u=x-w+9;u<x+w-10;u+=5)block(c,u,y+3,3,6,'#ffbb71');
          poly(c,[[x-w-3,y-4],[x-w+4,y-3],[x,y-11],[x+w-4,y-3],[x+w+3,y-4],
            [x+w-2,y+1],[x-w+2,y+1]],'#54305a');
          block(c,x-w+3,y+1,w*2-6,1,'#ff976a');
        }
      }
      for(let i=0;i<54;i++){
        const x=round(rand()*span),y=110+round(rand()*27),r=round(7+rand()*11);
        disc(c,x,y,r,'#723656');disc(c,x,y-4,r-1,i%2?'#c45863':'#d36d6d');
        for(let j=0;j<9;j++){
          const u=x+round((rand()-.5)*r*1.6),v=y-r+round(rand()*7);
          disc(c,u,v,round(rand()*3+1),i%2?'#e27160':'#ee8870');
          block(c,u-1,v-2,2,1,'#ffb477');
        }
      }
      for(let i=0;i<215;i++){
        const x=round(rand()*span),y=round(118+rand()*24);
        oval(x,y,round(3+rand()*7),round(1+rand()*3),i%2?'#a64e68':'#bd5766',c);
        block(c,x-2,y-2,3,1,'#eb876b');
      }
    });
    const near=layer(c=>{
      for(const x of [179,420]){
        for(const d of [-1,1]){
          line(c,x+25*d-3,74,x+30*d-3,174,7,'#902e4c');
          line(c,x+25*d-2,74,x+30*d-2,174,4,'#ed6045');
        }
        block(c,x-36,85,73,5,'#aa3545');block(c,x-36,85,73,2,'#f77048');
        block(c,x-39,68,79,7,'#b73748');block(c,x-39,68,79,4,'#fc7e49');
        poly(c,[[x-44,59],[x-36,62],[x+36,62],[x+44,59],[x+40,68],[x-40,68]],'#472648');
        block(c,x-5,71,11,16,'#ffaf53');block(c,x-4,72,9,14,'#572345');
        block(c,x-2,75,5,1,'#ffc278');block(c,x,75,1,8,'#ffc278');
        block(c,x-2,78,5,1,'#ffc278');
      }
      for(let x=0;x<span;x++)block(c,x,35-7*cos(x*PI/80),1,1,'#5b2e50');
      for(let x=20;x<span;x+=40){
        const y=round(46-7*cos(x*PI/80));
        block(c,x,y-11,1,7,'#633454');
        disc(c,x,y,10,'#ffb44525');block(c,x-2,y-7,5,15,'#50223f');
        oval(x,y,4,5,'#da3b43',c);oval(x,y,3,4,'#ff833e',c);
        block(c,x-1,y-3,3,7,'#ffd685');block(c,x,y+8,1,3,'#ff8844');
      }
      for(let x=0;x<span;x+=16){
        const y=round(147+rand()*5);
        disc(c,x,y+12,16,'#61375e');
        for(let i=-9;i<9;i+=3)disc(c,x+i,y+rand()*4,round(3+rand()*3),'#61375e');
      }
    });
    return {sky,far,near};
  }

  function heart(c,x,y,color){
    for(const d of [-1,1]){
      block(c,x+(d<0?-5:2),y-4,4,2,color);
      block(c,x+(d<0?-7:6),y-2,2,4,color);
      line(c,x+d*6,y+1,x,y+7,1,color);
      line(c,x+d*2,y-3,x,y-1,1,color);
    }
  }
  // The crooked town shares the night sky treatment with the rose castle.
  function midnight(rand,rose){
    const sky=layer(c=>{
      if(rose)skyWash(c,154,'#210f46','#7f1a64','#ea4782','#6b2568');
      else skyWash(c,149,'#20134f','#445098','#7fa0bd','#9677b1');
      scatter(c,rand,72,28,81,rose?'#ffc1d4ac':'#c1fff0b5',true);
      const x=rose?217:121;
      moon(c,x,73,31,rose?'#ff85ad':'#e1f6d1',rose?'#ff59812d':'#b6fffd22');
      for(const [u,v,r] of [[-14,-11,7],[-5,-18,3],[9,19,4],[19,10,7]]){
        disc(c,x+u,73+v,r,rose?'#f97199':'#cde9c9');
      }
    },W);
    const far=layer(c=>{
      scatter(c,rand,27,52,46,rose?'#ffb8dc63':'#c5dff96e');
      mountains(c,115,7,rose?'#8d3379':'#565090');
      mountains(c,132,10,rose?'#581f65':'#43377a');
      if(rose){
        for(const x of [74,335]){
          for(const [a,v,w] of [[-48,100,8],[49,97,9],[-25,80,8],[22,73,7],[1,93,16]]){
            const u=x+a,roof=v-w*2-9;
            block(c,u-w,v,w*2+1,151-v,'#381647');
            block(c,u-w,v,3,151-v,'#652057');
            poly(c,[[u-w-4,v],[u,roof],[u+w+4,v]],'#330f44');
            poly(c,[[u-w-4,v],[u,roof],[u-2,v]],'#611751');
            block(c,u-w-2,v,w*2+5,2,'#c9487e');
            block(c,u,roof-8,1,10,'#301142');block(c,u-2,roof-5,5,1,'#301142');
            for(let i=-1;i<=1;i++)block(c,u+i*4-1,v+5,2,6,'#fb719d');
          }
          block(c,x-48,118,98,36,'#2d1547');disc(c,x,113,12,'#38134a');
          disc(c,x,113,10,'#a63a77');disc(c,x,113,9,'#38134a');
          heart(c,x,112,'#ff89b5');
          for(let i=-3;i<=3;i++)block(c,x+i*13,128,4,11,'#9a2e79');
        }
      }
    });
    const near=layer(c=>{
      if(rose){
        for(let x=30;x<span;x+=60){
          block(c,x-7,126,15,48,'#260e39');
          poly(c,[[x-10,126],[x,101],[x+11,126]],'#301049');
          block(c,x,96,1,10,'#280f3e');
          block(c,x-10,126,21,2,'#8c265b');
          for(let i=0;i<2;i++)block(c,x-4+i*6,131,3,12,'#c74686');
          for(let i=0;i<46;i++)block(c,x+7+i,141+sin(i*PI/46)*9,1,2,'#251039');
          heart(c,x+30,151,'#f35c9c');
        }
      }else{
        for(let x=20;x<span;x+=40){
          const lean=round(rand()*14-7),y=round(88+rand()*46),u=x+lean;
          poly(c,[[x-18,178],[u-13,y],[u+12,y],[x+18,178]],'#302360');
          poly(c,[[u+6,y],[u+12,y],[x+18,178],[x+9,178]],'#211748');
          poly(c,[[u-16,y+2],[u-4,y-23],[u+lean*2,y-34],[u+16,y-2]],'#29204f');
          line(c,u-15,y+3,u+14,y-2,1,'#946dac');
          for(let j=0;j<3;j++){
            const d=u-round(lean*j*.25);
            for(let k=0;k<2;k++){
              const a=d-9+k*11,b=y+8+j*14+round(rand()*4);
              oval(a+2,b,2,4,rand()>.38?'#eeba77':'#735589',c);
              block(c,a,b,5,1,'#553070');
            }
          }
        }
      }
    });
    return {sky,far,near};
  }

  // Key light, fill light, horizon and LED panels for each stage.
  const lights=[
    ['#80fff6','#e3fbff','#2199ce','#135488'],
    ['#ffbf6d','#ff8ba4','#e36267','#733669'],
    ['#63edff','#cf83ff','#4147c5','#292776'],
    ['#ff957e','#ffe6ac','#c44164','#741f46'],
    ['#b4ff98','#af9bff','#6152b8','#362974'],
    ['#ff80c9','#efbaff','#af247e','#581853']
  ];
  // A pair of illuminated emblems in the gaps between the three screens.
  function emblem(c,world,x,y){
    const [key,fill,glow,panel]=lights[world];
    disc(c,x,y,15,fill+'1c');
    if(world===0){
      disc(c,x+3,y-3,8,cream);
      for(const d of [-1,1])line(c,x-4,y,x-4+d*6,y-4,2,panel);
      for(let i=-12;i<12;i++)block(c,x+i,y+6+sin(i*.45),1,2,key);
    }else if(world===1){
      for(const d of [-1,1]){
        line(c,x+d*5,y+7,x+d*10,y+14,2,ink);
        line(c,x,y-9,x+d*5,y-12,1,key);
      }
      block(c,x-6,y-12,13,1,ink);
      block(c,x-9,y-8,19,17,ink);block(c,x-8,y-7,17,14,fill);
      block(c,x-6,y-5,13,6,panel);block(c,x,y-5,1,6,fill);
      block(c,x-8,y+2,17,2,glow);
      for(const d of [-1,1])block(c,x+5*d-1,y+4,3,2,cream);
    }else if(world===2){
      block(c,x,y-16,1,12,fill);
      for(const d of [-1,1]){
        line(c,x,y-11,x+d*8,y+12,2,fill);
        line(c,x+d*5,y+10,x-d*5,y,1,key);
      }
      block(c,x-3,y-7,8,2,cream);block(c,x-6,y,14,3,key);
    }else if(world===3){
      block(c,x,38,1,y-45,ink);
      block(c,x-5,y-11,11,23,ink);
      oval(x,y,8,9,glow,c);oval(x,y,6,9,key,c);
      for(let j=-6;j<=6;j+=3)block(c,x-5,y+j,11,1,fill);
      block(c,x-1,y-7,3,15,cream);block(c,x-1,y+12,3,4,key);
    }else if(world===4){
      disc(c,x-2,y-3,11,key);
      for(const d of [-1,1])poly(c,[[x+d*10,y-9],[x+d*4,y-3],[x+d*9,y]],ink);
      oval(x,y+2,10,7,ink,c);
      for(const d of [-1,1])oval(x+4*d,y+1,1,3,key,c);
      block(c,x-1,y+5,3,1,fill);
    }else{
      for(const d of [-1,1])poly(c,[[x+d*4,y-3],[x+d*15,y-9],[x+d*13,y-2],
        [x+d*10,y-3],[x+d*9,y+2],[x+d*5,y+1]],ink);
      heart(c,x,y,fill);
      block(c,x-1,y,3,3,key);
    }
  }

  function concert(rand,world){
    const [key,fill,glow,panel]=lights[world];
    const sky=layer(c=>{
      wash(c,26,166,ink,panel,glow,ink);
      scatter(c,rand,89,27,118,fill+'96',true);
      for(let x=4;x<W;x+=16){
        line(c,x,29,x+8,37,1,glow);line(c,x+8,37,x+16,29,1,glow);
        disc(c,x+8,37,3,panel);block(c,x+7,37,3,2,x%32===4?key:fill);
      }
    },W);
    const far=layer(c=>{
      for(const x of [92,236])emblem(c,world,x,76);
      for(const x of [6,112,255]){
        const w=x===112?104:67,color=x===255?fill:key;
        block(c,x-3,42,w+6,96,ink);block(c,x-1,44,w+2,92,color);
        block(c,x,45,w,90,panel);
        if(x===112)c.drawImage(portrait,114,45,100,90);
        else{
          block(c,x+2,47,w-4,61,ink+'4d');
          for(const [i,bits] of ['111001111001111','111101111001111'].entries()){
            for(let j=0;j<15;j++)if(bits[j]==='1'){
              const u=x+9+i*27+(j%3)*8,v=58+Math.floor(j/3)*8;
              block(c,u,v+2,8,8,glow);block(c,u,v,8,8,color);
            }
          }
        }
        for(let y=46;y<136;y+=3)block(c,x,y,w,1,'#1d184339');
      }
    },W);
    // Neighbours move together. The arms alternate over two beats; heads
    // bounce on every downstroke, with a little delay across each row.
    const fans=[];
    for(let row=0;row<3;row++){
      const r=3+row;
      for(let x=-3;x<W+r;x+=2*r+1){
        fans.push({
          x:x+round(rand()*3), y:17+row*10+round(rand()*4), r,
          shade:[panel,'#211344','#130d31'][row],
          phase:.35*sin(x*.047+row)+.25*rand(), side:rand()<.5?-1:1,
          reach:6+round(rand()*3), swing:.45+rand()*.34,
          light:rand()<.18?null:rand()<.62?key:fill
        });
      }
    }
    // Store one lazily generated two-beat loop, only for the active world.
    const frames=[];
    function crowd(beat){
      const frame=mod(Math.floor(beat*12),24);
      return frames[frame]??=layer(c=>{
        const angle=frame*PI/12;
        for(const fan of fans){
          const {x,y,r,phase,side,shade,reach,swing,light}=fan;
          const sway=sin(angle-phase);
          const headX=x+round(sway),headY=y-round((r-1)*.54*cos(2*angle-phase));
          block(c,x-r-1,headY+2,2*r+3,16,shade);
          disc(c,headX,headY,r,shade);
          if(!light)continue;
          const handX=headX+side*r+round(sway*2),handY=headY-1;
          line(c,x+side*r,headY+4,handX,handY,2,shade);
          const tilt=sway*swing+.12*side;
          const tipX=handX+round(reach*sin(tilt)),tipY=handY-round(reach*cos(tilt));
          line(c,handX-1,handY-2,tipX-1,tipY-1,3,light+'23');
          line(c,handX,handY-1,tipX,tipY,1,light);
          block(c,tipX,tipY,1,1,cream);
        }
      },W,44);
    }
    const beams=[key,fill].map(color=>layer(c=>{
      poly(c,[[0,107],[23,0],[27,0],[51,107]],color+'3d');
      poly(c,[[10,107],[24,0],[26,0],[41,107]],color+'24');
    },52,108));

    // Compose before applying the caller's fade, so crossfading doesn't
    // turn the audience translucent against the giant screen.
    const frame=layer(()=>{},W,166), c=frame.getContext('2d');
    function show(beat,level){
      const pulse=.5+.5*cos(beat*2*PI);
      const accent=pulse*(.5+.5*cos(beat*PI/2))**2;
      c.drawImage(sky,0,0);
      // Each pair swings across a screen gap from actual truss lights.
      const sweep=.23+.22*sin(beat*PI/4);
      for(const x of [92,236])for(const d of [-1,1]){
        c.save();c.translate(x+d*16,38);
        c.rotate(d*sweep);
        c.globalAlpha=.57+level*(.21*pulse+.22*accent);
        c.drawImage(beams[d<0?0:1],-25,0);
        c.restore();
      }
      c.drawImage(far,0,0);
      for(let i=0;i<13;i++){
        const h=5+round((.5+.5*cos(i*2.2+beat*PI/2))*(6+6*pulse+4*accent));
        block(c,8+i*5,129-h,3,h,key);
        block(c,317-i*5,129-h,3,h,fill);
      }
      confetti(c,world,beat);
      c.drawImage(crowd(beat),0,122-round(accent));
      block(c,0,91,W,75,dusk);
      g.drawImage(frame,0,0);
    }
    return {world,show,roofs:[roofTile(6,world)]};
  }

  function confetti(c,world,beat){
    const [key,fill]=lights[world];
    // Keep particles out of the portrait and the note lane below it.
    for(let i=0;i<18;i++){
      const x=(i%2?220:0)+mod(round(i*73-7*beat+5*sin(beat+i)),105);
      const y=30+mod(round(i*43+(world===0?-8:world===2?20:11)*beat),76);
      const color=(i%3?key:fill)+'b0';
      if(world===0){
        block(c,x-1,y-1,2,1,color);block(c,x-2,y,1,2,color);
        block(c,x+1,y,1,2,color);block(c,x-1,y+2,2,1,color);
      }else if(world===1){
        block(c,x,y,3+i%4,1,color);block(c,x+1,y+1,2,1,color);
      }else if(world===2){
        block(c,x,y,1,4,color);block(c,x-1,y+4,1,2,color);
      }else if(world===3){
        block(c,x,y,2,1,color);block(c,x+round(sin(i+beat)),y+1,2,2,color);
      }else if(world===4){
        block(c,x-1,y,3,1,color);block(c,x,y-2,1,5,color);
      }else{
        block(c,x-1,y,1,1,color);block(c,x+1,y,1,1,color);
        block(c,x-1,y+1,3,1,color);block(c,x,y+2,1,1,color);
      }
    }
  }

  function warmLights(world,t,amount){
    const beams=cache[world].beams??=lights[world].slice(0,2).map(color=>{
      const grad=g.createLinearGradient(0,36,0,122);
      grad.addColorStop(0,color+'00');grad.addColorStop(1,color+'74');
      return grad;
    });
    g.save();
    g.globalAlpha*=amount;
    for(const x of [92,236])for(const d of [-1,1]){
      const u=x+d*(31+6*sin(t*1.6));
      poly(g,[[x-1,122],[u-12,36],[u+12,36],[x+1,122]],beams[d<0?0:1]);
    }
    g.restore();
  }

  function scroll(sheet,dx){
    const offset=mod(round(dx),span);
    g.drawImage(sheet,-offset,0);
    if(span-offset<W)g.drawImage(sheet,span-offset,0);
  }
  function scenery(theme,live){
    if(theme===6){
      const world=live?.world??0;
      if(cache[6]?.world!==world)cache[6]=concert(seed(9883),world);
      return cache[6];
    }
    if(!cache[theme]){
      const draw=[summer,sunset,tokyo,festival,midnight,midnight][theme];
      cache[theme]=draw(seed(3901+theme*997),theme===5);
      cache[theme].roofs=[roofTile(theme)];
      cache[theme].panel=signPanel(theme);
      cache[theme].crate=barrier(theme);
    }
    return cache[theme];
  }
  function birds(t,bats){
    for(let i=0;i<(bats?6:3);i++){
      const x=mod(round(175-i*16-t*21),400)-10,y=round(53+sin(t*1.7+i)*6+i*3);
      const wing=round(sin(t*7+i)*3),color=bats?'#261138':'#fffef0';
      for(const d of [-1,1]){
        line(g,x,y,x+d*3,y+wing-1,bats?2:1,color);
        rect(x+d*4,y+wing,2,1,color);
      }
      if(bats)rect(x,y,2,3,color);
    }
  }
  // A running silhouette on the distant wall gradually grows ears and claws.
  // Keep it behind the street and well above the playable roof.
  let silhouette;
  function shadow(t,distance){
    const color='#221b51', beat=(1-cos(t*.67))*.5;
    if(!silhouette) silhouette=layer(c=>{
      c.drawImage(pawn,0,36,384,36,0,0,384,36);
      c.globalCompositeOperation='source-in';
      block(c,0,0,384,36,color);
    },384,36);
    const x=round(160+54*sin(t*.52)),y=round(107-27*beat),w=round(11+16*beat);
    const k=1+beat,frame=Math.floor(distance/8)%8;
    g.drawImage(silhouette,48*frame,0,48,36,x-round(31*k),y-round(12*k),round(48*k),round(36*k));
    if (beat<.3) return;
    const grow=(beat-.3)/.7;
    oval(x,y,w,round(9+10*beat),color);
    for(const d of [-1,1]){
      poly(g,[[x+d*7,y-11],[x+d*w,y-9-20*grow],[x+d*(w-4),y-5]],color);
      oval(x+d*9,y-3,round(3*grow),sin(t*2)>.99?0:round(4*grow),'#ffda7d');
      const u=round(x+d*(w+13*grow)),v=round(y+13+sin(t*4+d)*6);
      line(g,x+d*6,y+18,u,v,round(2+4*grow),color);
      for(let i=0;i<3;i++)line(g,u,v+i*2,u+d*grow*(8-i),v+i*4-5,2,color);
    }
  }
  const dusk=g.createLinearGradient(0,91,0,190);
  dusk.addColorStop(0,'#201b5100');dusk.addColorStop(.73,'#201b513e');dusk.addColorStop(1,'#110a38f7');
  function backdrop(theme,distance,t,live,view=0){
    const scene=scenery(theme,live);
    if(reduced){distance=0;t=0;view=0}
    if(theme===6) return scene.show(reduced ? .25 : (live?.beat??t*2),live?.level??1);
    const {sky,far,near,train}=scene;
    // Ease the parallax as the rooftops climb. A linear shift would bury
    // the train under the road. Its bridge and cars share one translation.
    const lift=view/(1+Math.abs(view)/180);
    const skyY=round(lift*.07),farY=round(lift*(train ? .12 : .18));
    const nearY=round(lift*(train ? .20 : theme===0||theme===3 ? .27 : .36));
    if(view){
      g.save();
      g.beginPath();g.rect(0,26,W,164);g.clip();
      rect(0,26,W,164,ink);
    }
    g.drawImage(sky,0,26-skyY,W,164,0,26,W,164);
    if(view)g.translate(0,farY);
    scroll(far,distance*.055);
    if(live?.warmup>0)warmLights(theme,t,live.warmup);
    if(theme===0||theme===5)birds(t,theme===5);
    if(theme===4)shadow(t,distance);
    if(view)g.translate(0,nearY-farY);
    if(train)g.drawImage(train,round(mod(217+t*56,1110))-304,123);
    scroll(near,distance*.19);
    if(theme===2){
      // Angled glints on the moving panes of a glass footbridge.
      const x=round(mod(260-distance*.56,798))-81;
      for(const d of [0,17])poly(g,[[x+d,54],[x+10+d,54],[x+6+d-56,163],[x+d-56,163]],'#a2fff21f');
    }
    if(view)g.restore();
    if(theme===3){
      for(let i=0;i<18;i++){
        const x=mod(round(i*83+sin(t*1.6+i)*11-distance*.12),W);
        const y=28+mod(round(i*67+t*13+nearY),119);
        rect(x,y,2,1,'#ffe2d2');rect(x+(i%2?1:-1),y+1,2,1,'#ffe2d2');
      }
    }
    rect(0,91,W,99,dusk);
  }

  // A bright, continuous lip always marks the exact landing height.
  // Below it, the repeating fascia belongs to the district it passes through.
  const materials=[
    ['#9ef5f9','#48b8da','#395aa2'],['#fff298','#e47b57','#72365b'],
    [mint,'#387ed5','#302769'],['#ffdb89','#ec6043','#74223f'],
    ['#d0f998','#8666c9','#513077'],['#ff94cd','#c22d76','#5c184d']
  ];
  // Extend the original 24 px trim down a single cached 96 px repeat.
  // Everything below the playable edge stays in the shade.
  function facade(c,theme,light,mid,dark){
    const h=c.canvas.height;
    block(c,0,24,96,h-24,dark);
    block(c,0,24,96,2,ink);
    for(let y=26;y<h;y+=32)for(let x=0;x<96;x+=32){
      const odd=(x+y-26)%64;
      if(theme===0){
        // Blue shuttered windows and striped awnings by the quay.
        block(c,x+3,y,25,31,'#557db1');
        block(c,x+7,y+5,17,19,'#243866');
        for(let k=0;k<2;k++){
          block(c,x+8+8*k,y+6,7,16,'#306297');
          for(let j=0;j<4;j++)block(c,x+8+8*k,y+8+3*j,7,1,mid);
        }
        for(let j=0;j<5;j++)block(c,x+6+4*j,y+3,4,4,j%2?mid:light);
        block(c,x+5,y+23,21,2,mid);
      }else if(theme===1){
        // Riveted girders carry the elevated railway.
        block(c,x,y,32,28,'#3f254c');
        line(c,x+4,y+1,x+29,y+25,3,dark);
        line(c,x+2,y+24,x+28,y,4,dark);
        line(c,x+5,y+25,x+30,y+1,1,mid);
        block(c,x+15,y+11,5,5,dark);block(c,x+16,y+12,2,2,mid);
        block(c,x,y,5,30,dark);block(c,x,y,1,30,mid);
        block(c,x,y+27,32,3,dark);block(c,x,y+27,32,1,mid);
        for(const v of [y+2,y+24])block(c,x+2,v,2,2,light);
      }else if(theme===2){
        block(c,x+1,y,29,31,ink);
        for(let i=0;i<5;i++)for(let j=0;j<4;j++){
          const n=(i*7+j*11+x+y*3)%13;
          block(c,x+3+5*i,y+2+7*j,4,5,n>4?'#283478':n>2?mid:n===2?'#eb87b7':light);
        }
      }else if(theme===3){
        // Wooden lattice and hanging festival lanterns.
        block(c,x+1,y,29,30,'#411934');
        for(let j=0;j<7;j++)block(c,x+3+4*j,y+1,2,28,dark);
        for(let j=0;j<3;j++)block(c,x+2,y+4+10*j,27,1,mid);
        if(odd){
          block(c,x+11,y,9,23,ink);
          oval(x+15,y+12,6,8,mid,c);oval(x+15,y+12,3,7,light,c);
          block(c,x+15,y+23,1,4,mid);
        }
      }else if(theme===4){
        // Pairs of eyes peer through a cracked masonry wall.
        for(let j=0;j<4;j++)for(let k=0;k<2;k++){
          const u=x+16*k,v=y+8*j;
          block(c,u,v,16,7,ink);block(c,u,v,16,6,'#493879');
          block(c,u+(j%2?0:8),v,1,6,ink);
        }
        if(odd){
          oval(x+12,y+13,11,7,ink,c);
          for(const dx of [-4,4])oval(x+12+dx,y+13,1,3,light,c);
        }
      }else{
        // The castle's lancet windows continue below the battlements.
        for(const u of [x+8,x+24]){
          poly(c,[[u-6,y+29],[u-6,y+9],[u,y],[u+6,y+9],[u+6,y+29]],ink);
          block(c,u-3,y+10,7,14,mid);block(c,u-1,y+7,3,3,mid);
          block(c,u,y+10,1,14,ink);block(c,u-3,y+14,7,1,ink);
        }
      }
    }
    wash(c,24,h,'#100d3560','#100d35d6',ink);
  }
  // Above the old street, each building has a fixed cornice. The middle
  // terrace alternates wide bays with the narrower upper-storey pattern.
  function cornice(c,theme,tier){
    const [light,mid,dark]=materials[theme];
    block(c,0,7,96,17,dark);
    for(let x=0;x<96;x+=32){
      const high=tier===3 || (tier===2 && x===32);
      block(c,x,7,32,2,mid);
      block(c,x,9,32,1,ink);
      block(c,x+1,10,2,14,ink);
      if(theme===0){
        // Canvas awnings on the quay, round windows on the lookout.
        if(high){
          for(const u of [x+10,x+24]){
            disc(c,u,16,6,mid);disc(c,u,16,5,ink);disc(c,u,16,3,dark);
            block(c,u-2,14,3,1,light);
          }
        }else{
          block(c,x+6,11,22,13,ink);
          block(c,x+7,13,9,10,'#5487b5');block(c,x+18,13,9,10,'#5487b5');
          for(let j=0;j<6;j++)block(c,x+5+4*j,9,4,j%2?6:5,j%2?mid:'#a8dcec');
        }
      }else if(theme===1){
        // Plate girders give way to open viaduct arches.
        if(high){
          disc(c,x+17,24,14,mid);disc(c,x+17,24,12,ink);
          block(c,x+16,10,3,3,light);
        }else{
          block(c,x+5,12,24,9,ink);block(c,x+6,13,22,7,'#512847');
          for(let j=0;j<2;j++)block(c,x+7,14+j*4,20,1,mid);
        }
        for(const y of [11,20])block(c,x+1,y,2,2,'#efa06b');
      }else if(theme===2){
        // Ribbon glazing below the lit mechanical floors.
        block(c,x+3,10,28,14,ink);
        if(high){
          for(let j=0;j<4;j++)block(c,x+6,11+3*j,22,1,j===1?'#9978d6':mid);
          block(c,x+25,20,3,1,light);
        }else{
          block(c,x+5,12,24,10,'#3d5cad');
          for(const u of [x+12,x+23])line(c,u,12,u-6,21,3,'#5987ca');
          block(c,x+16,11,2,12,ink);
        }
      }else if(theme===3){
        // Timber grilles and split festival curtains.
        block(c,x+4,10,26,14,ink);
        if(high){
          for(const u of [x+6,x+16])block(c,u,10,9,11,'#c73e3d');
          disc(c,x+15,15,4,mid);disc(c,x+15,15,2,'#f7ac6b');
          block(c,x+15,10,1,12,dark);
        }else{
          for(let j=0;j<6;j++)block(c,x+6+4*j,10,2,14,'#b6413e');
          for(const y of [12,19])block(c,x+4,y,26,2,mid);
        }
      }else if(theme===4){
        // Watchful eyes and fangs under the purple lintel.
        oval(x+17,16,12,6,ink,c);
        for(const u of [x+12,x+22]){
          if(high)poly(c,[[u-3,10],[u,17],[u+3,10]],'#b29ad8');
          else oval(u,16,1,3,'#e3b271',c);
        }
        block(c,x+3,11,2,9,mid);
      }else{
        // Rose windows above the castle's colonnade.
        if(high){
          disc(c,x+17,16,7,ink);disc(c,x+17,16,5,mid);
          for(const d of [-3,3]){
            disc(c,x+17+d,16,2,dark);disc(c,x+17,16+d,2,dark);
          }
          disc(c,x+17,16,1,light);
        }else{
          for(const u of [x+10,x+24]){
            disc(c,u,17,6,mid);disc(c,u,17,4,ink);
            block(c,u-4,17,9,7,ink);block(c,u-1,15,3,7,'#a82b65');
          }
        }
      }
    }
  }
  function roofTile(theme,world){
    const [light,mid,dark]=theme===6 ? [lights[world][0],lights[world][2],lights[world][3]] : materials[theme];
    return layer(c=>{
      block(c,0,0,96,24,ink);block(c,0,1,96,3,light);block(c,0,1,96,1,cream);
      block(c,0,4,96,2,mid);block(c,0,9,96,15,dark);
      for(let x=0;x<96;x+=24){
        block(c,x,3,1,3,dark);
        if(theme===0){
          block(c,x+1,10,21,14,mid);block(c,x+3,12,17,12,dark);
          for(let i=0;i<3;i++)block(c,x+5,14+i*4,13,1,'#669bcd');
        }else if(theme===1){
          line(c,x,21,x+12,9,3,mid);line(c,x+12,9,x+23,20,3,mid);
          block(c,x+10,9,6,3,mid);block(c,x+12,10,2,2,light);
          block(c,x,21,24,2,ink);
        }else if(theme===2){
          for(let j=0;j<4;j++)block(c,x+j*6+1,12,4,8,j===0?'#9070d6':'#4465b8');
          block(c,x,15,24,1,dark);block(c,x+16,9,6,1,light);
        }else if(theme===3){
          block(c,x,11,24,3,mid);
          for(let j=0;j<3;j++)block(c,x+8*j+1,15,3,9,'#bc433b');
          disc(c,x+12,10,4,ink);disc(c,x+12,10,3,mid);disc(c,x+12,10,1,light);
        }else if(theme===4){
          for(let j=0;j<2;j++){
            const u=x+j*12;
            block(c,u+1,9,10,6,mid);block(c,u+1,10,9,4,'#715492');
            block(c,u+1,16,10,6,'#4b336f');block(c,u,15,12,1,ink);
          }
        }else if(theme===5){
          for(let j=0;j<2;j++){
            const u=x+j*12;
            poly(c,[[u+2,24],[u+2,16],[u+6,11],[u+10,16],[u+10,24]],ink);
            block(c,u+5,16,3,8,mid);
          }
        }else{
          for(let j=0;j<4;j++){
            const h=5+round(4*sin(x*.05+j*2));
            block(c,x+1+j*6,21-h,4,h,lights[world][j%2]);
          }
        }
      }
      if(theme!==6)facade(c,theme,light,mid,dark);
      else wash(c,24,164,dark,ink);
    },96,164);
  }
  function ground(theme,x,width,distance,live,top=166,roof=0){
    // A 48 px building change must cross a band even when the preceding
    // local steps have raised the building's base by another 12, 24 or 36.
    const tier=theme===6 || roof<48 ? 0 : roof<72 ? 1 : roof<96 ? 2 : 3;
    const {roofs}=scenery(theme,live);
    // Keep the six-pixel running lip and the shadowed wall identical.
    // Cache the whole repeat so a raised floor still takes one draw per tile.
    const tile=roofs[tier]??=layer(c=>{
      c.drawImage(roofs[0],0,0);
      c.beginPath();c.rect(0,7,96,17);c.clip();
      cornice(c,theme,tier);
    },96,164);
    if(theme===6 && reduced)distance=0;
    top=round(top);
    const height=190-top;
    if(height<=0)return;
    const left=round(x),right=round(x+width),end=Math.min(W,right);
    for(let u=Math.max(0,left);u<end;){
      const phase=mod(u+round(distance),tile.width),w=Math.min(end-u,tile.width-phase);
      g.drawImage(tile,phase,0,w,height,u,top,w,height);
      u+=w;
    }
    if(theme===6 && live && !reduced && end>left){
      const beat=live.beat;
      g.save();
      g.globalAlpha*=.16+.08*cos(beat*2*PI)+.08*cos(beat*PI/2);
      rect(left,top+4,end-left,Math.min(2,Math.max(0,height-4)),cream);
      g.restore();
    }
    if(left>0&&left<W&&right-left>=3){
      rect(left,top,3,height,ink);rect(left+1,top+1,1,Math.min(15,height-1),cream);
    }
    if(right>0&&right<W&&right-left>=3){
      rect(right-3,top,3,height,ink);rect(right-2,top+1,1,Math.min(15,height-1),cream);
    }
  }
  function chevron(c,x,y,down,color=cream){
    for(let d=-5;d<=5;d++)block(c,x+d,y+(down?-1:1)*Math.abs(d),1,3,color);
  }
  // The first signal lives on the takeoff roof. At full speed the high
  // landing can still be offscreen when it is time to jump.
  function ledge(theme,x,top,rise,t,nearX=x){
    if(!rise || x < -32 || nearX>W+48)return;
    x=round(x);nearX=round(nearX);top=round(top);
    const from=top+rise,up=rise>0,twice=rise===48;
    const jump=up || nearX<x;
    const color=twice?'#ff97e6':up?mint:'#8bcaff';
    const launch=jump && !up ? mint : color;
    const [rim,,dark]=materials[theme];
    const step=reduced?0:Math.floor(t*6)%3;
    g.save();
    g.beginPath();g.rect(0,26,W,164);g.clip();
    // A lower landing still needs a jump if there is a gap. Only an
    // uninterrupted drop uses the blue trail on the takeoff side.
    const u=nearX-36,h=twice?20:14;
    // If there is no visible fascia, use a distant flag above the lip.
    // Retire that flag before it reaches the runner or a launch arc.
    const flag=from+4+h>190,v=flag?from-h-3:from+4;
    if(u>-12 && u<W+12 && (!flag || (u>112 && from<190))){
      rect(u-11,v+2,23,h-4,ink);rect(u-9,v,19,h,ink);
      rect(u-9,v+2,19,h-4,dark);rect(u-8,v+2,17,h-4,'#150f3566');
      rect(u-10,v+4,2,h-8,launch);rect(u+9,v+4,2,h-8,launch);
      if(jump){
        chevron(g,u,v+3,false);
        if(twice)chevron(g,u,v+10,false,color);
      }else{
        for(let i=0;i<3;i++)rect(u-6+i*4,v+3+i*3,5,3,i===step?cream:color);
      }
      for(let i=0;i<3;i++)rect(u+14+i*7,from+(flag?2:6),4,2,i===step?cream:rim);
    }
    // Keep both physical edges exact. The new roof has a bright landing
    // strip and the exposed wall has a vertical line of inset lights.
    const wall=up?x:nearX-4,y=Math.min(top,from),height=Math.abs(rise);
    rect(wall,y,4,height,ink);rect(wall+1,y+1,2,height-1,color);
    for(let j=4;j<height;j+=6)rect(wall+1,y+j,2,2,cream);
    rect(x+1,top+1,24,3,color);
    rect(x+1,top+1,24,1,cream);
    if(up){
      const cy=top+(twice?15:rise===24?7:4);
      rect(x+4,cy,15,twice?19:10,ink);
      chevron(g,x+11,cy+1,false);
      if(twice)chevron(g,x+11,cy+9,false,color);
    }else{
      for(let i=0;i<3;i++){
        const py=from+round(height*(i+1)/4);
        rect(x+i*3+1,py-2,5,4,ink);
        rect(x+i*3+2,py-1,3,2,i===step?cream:color);
      }
    }
    g.restore();
  }
  function barrier(theme){
    const [light,mid,dark]=materials[theme];
    return layer(c=>{
      block(c,0,0,18,16,ink);block(c,1,1,16,14,'#ee3756');
      block(c,2,2,14,1,'#ff9d63');
      if(theme===0){
        // Red and white lifebuoy around a blue centre.
        disc(c,9,8,6,cream);block(c,7,1,5,14,'#fd5749');block(c,2,6,14,5,'#fd5749');
        disc(c,9,8,5,dark);
      }else if(theme===1){
        for(let x=1;x<15;x+=5){
          line(c,x,3,x+2,1,2,ink);line(c,x,14,x+2,12,2,ink);
          block(c,x,1,2,1,light);block(c,x,12,2,1,light);
        }
      }else if(theme===2){
        block(c,3,3,12,10,dark);
        for(let y=4;y<=10;y+=3){
          block(c,1,y,2,2,light);block(c,15,y,2,2,light);
        }
      }else if(theme===3){
        for(const y of [1,12]){
          block(c,1,y,16,3,'#602639');block(c,1,y,16,1,light);
          for(let x=2;x<17;x+=3)block(c,x,y+1,1,1,cream);
        }
        block(c,1,4,2,8,mid);block(c,15,4,2,8,'#a02838');
      }else if(theme===4){
        for(let y=2;y<15;y+=5){
          block(c,2,y,14,3,'#a14a45');
          block(c,2,y,14,1,'#f38c58');block(c,3,y+1,1,1,ink);block(c,14,y+1,1,1,ink);
        }
        line(c,3,12,13,3,2,'#db6047');
      }else{
        block(c,2,3,14,11,dark);
        for(const x of [4,13])poly(c,[[x-1,2],[x+1,2],[x,6]],cream);
        block(c,6,12,6,1,mid);block(c,8,13,2,1,light);
      }
      chevron(c,9,4,false);
    },18,16);
  }
  function signPanel(theme){
    const [light,mid,dark]=materials[theme];
    return layer(c=>{
      block(c,0,0,32,16,dark);
      if(theme===0){
        // Lighthouse buoy and a striped sail.
        block(c,0,11,32,5,mid);
        for(let x=0;x<32;x+=4)block(c,x,11+(x%8?1:0),3,1,light);
        disc(c,7,7,6,cream);block(c,5,1,5,13,'#ff5d47');block(c,1,5,13,5,'#ff5d47');
        disc(c,7,7,3,dark);
        poly(c,[[17,9],[23,1],[23,9]],cream);poly(c,[[24,9],[24,3],[29,9]],'#ffad77');
        block(c,16,10,14,1,ink);
      }else if(theme===1){
        block(c,0,0,32,16,ink);
        for(let x=0;x<32;x+=8){
          line(c,x,3,x+3,0,2,'#ffb849');line(c,x,15,x+3,12,2,'#ffb849');
        }
        for(let x=8;x<=24;x+=16){
          disc(c,x,8,4,dark);disc(c,x,8,3,'#ff3f46');block(c,x-1,6,3,2,light);
        }
      }else if(theme===2){
        block(c,0,0,32,16,ink);
        for(let x=1;x<32;x+=4){
          const h=7+round(5*cos(x*1.2));
          block(c,x,14-h,3,h,mid);block(c,x,14-h,3,2,x%3?light:'#ff8bd3');
        }
      }else if(theme===3){
        for(const x of [0,16]){
          block(c,x+1,1,14,14,'#ac2742');block(c,x+1,1,14,2,mid);
          for(let j=0;j<5;j++)disc(c,x+8+3*sin(1.257*j),9-3*cos(1.257*j),2,cream);
          disc(c,x+8,9,1,'#ed6755');
        }
      }else if(theme===4){
        block(c,0,0,32,16,'#683344');
        for(const y of [1,6,11]){
          block(c,1,y,30,4,'#a74f48');block(c,1,y,30,1,'#e88251');
          block(c,3,y+1,2,2,ink);block(c,28,y+1,2,2,ink);
        }
        oval(16,8,10,6,ink,c);
        for(const x of [11,21])oval(x,8,2,3,'#fac467',c);
      }else{
        for(const d of [-1,1]){
          poly(c,[[16,7],[16+9*d,2],[16+15*d,3],[16+13*d,10],[16+9*d,8],[16+5*d,12],[16,10]],ink);
          const x=16+d*3;
          poly(c,[[x-1,9],[x+1,9],[x,13]],cream);block(c,x-1,6,2,2,light);
        }
      }
    },32,16);
  }
  function obstacle(theme,kind,x,width,height,lit,t,groundY=166){
    const end=round(x+width),bottom=round(groundY)-round(height);
    x=round(x);
    if(end<=0||x>=W)return;
    const w=end-x;
    const {crate,panel}=scenery(theme);
    if(kind==='box'){
      g.drawImage(crate,x,bottom,w,round(height));
      return;
    }
    const long=kind==='long',top=bottom-26,[,mid,dark]=materials[theme];
    // The two continuous uprights close off the top. Keep the middle open
    // so a long sign never hides the entire panorama.
    rect(x,26,w,top-26,'#26143854');
    for(const u of [x,end-5]){
      rect(u,26,5,top-26,ink);rect(u+1,26,2,top-26,mid);
      for(let y=28;y<top;y+=13)rect(u+1,y,3,3,'#fa5665');
    }
    rect(x,top,w,26,ink);rect(x+1,top+1,w-2,24,'#ed3c58');
    rect(x+2,top+2,w-4,1,'#ff9d7a');
    const count=long?3:1,edge=x+4+14*count;
    rect(x+3,top+4,14*count+1,16,'#b71e48');
    for(let j=0;j<count;j++)chevron(g,x+10+j*14,top+13,true);
    const available=end-3-edge,tiles=Math.max(1,Math.floor(available/32));
    const inset=Math.floor((available-tiles*32)/2);
    rect(edge,top+4,available,16,dark);
    for(let i=0;i<tiles;i++){
      g.drawImage(panel,edge+inset+i*32,top+4);
    }
    if(long){
      rect(x+2,bottom-5,w-4,4,ink);
      for(let u=x+4;u<end-8;u+=9){
        const on=lit&&(reduced||mod(Math.floor(t*12)+Math.floor((u-x)/9),4)!==0);
        rect(u,bottom-4,6,2,on?mint:lit?'#24b9a7':'#ffbe8d');
      }
    }
  }
  return {backdrop,ground,obstacle,ledge};
};
