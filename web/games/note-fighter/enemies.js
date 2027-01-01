// 琴键街 · render only. All coordinates use the local right-facing foot anchor.
export const PianoEnemies = (() => {
  const {abs,cos,sin,round:R,min,max,sqrt,PI}=Math, tau=2*PI;
  const ink='#161433', deep='#30204a', plum='#52325c', iris='#795699',
    brass='#c66737', amber='#f79d3d', gold='#ffd05b', pale='#fff1a1', ivory='#fff7df',
    wine='#8d294f', scarlet='#ce3357', red='#f7515e', peach='#ff9276',
    pink='#ff78a0', rose='#ce457b', mint='#81fbde', ice='#a2d5fc', blue='#4f78c7', shadow='#333b79';
  const clamp=t=>min(1,max(0,t)),smooth=t=>clamp(t)**2*(3-2*clamp(t));

  // Keep ink, visors and face panels dark. A white hit still shows the
  // eyes, shield cracks and drum ribs. No filter or full-sprite overlay.
  const hitColors=[1,.64,.32,.12].map(amount=>{
    const colors={};
    for(const c of [iris,brass,amber,gold,pale,ivory,wine,scarlet,red,peach,pink,rose,mint,ice,blue,
      shadow,'#e39dfd','#fba7e4','#ec8acf','#8049bf','#b879f2','#ffcae5','#945382','#c1a9dc','#eadcf4']){
      const weight=amount*([shadow,wine,'#8049bf','#945382'].includes(c)?.54:
        [iris,brass,scarlet,rose,blue,'#c1a9dc'].includes(c)?.81:1);
      const rgb=parseInt(c.slice(1),16);
      const channel=n=>n+R((255-n)*weight);
      colors[c]='rgb('+channel(rgb>>16)+','+channel(rgb>>8&255)+','+channel(rgb&255)+')';
    }
    return colors;
  });

  function draw(g,e,clock=0){
    const st=e.state, kind=e.kind, boss=kind==='knight'||kind==='conductor'||kind==='owl'||kind==='vinyl'||kind==='speaker', age=e.age||0,
      t=clamp(age/(e.span>0?e.span:.4)), wind=st==='windup'?smooth(t):0,
      hit=st==='hurt', dead=st==='dead', dizzy=st==='stun', walk=st==='walk'||st==='enter'||(!boss&&st==='spawn'), recover=st==='recover',
      brace=e.shield>0, charging=st==='charge',
      clock0=clock+(typeof e.id==='number'?e.id*.183:0),
      step=sin(clock0*(charging?34:walk&&st!=='walk'?27:walk?16:5)),
      bob=walk||charging?abs(step):.5+.5*sin(clock0*5.3),
      wince=hit||dead||e.flash>0,
      blink=(clock0+1.3)%3.4<.09&&!wind&&!charging&&st!=='shoot',
      warm=wind>.77&&Math.floor(age*22)%2===0;
    if(dead&&t===1)return;
    // A cleared room may advance only the death clock. Hit-stop freezes
    // both clocks. Shield damage (60 ms) skips the bright 30 ms crest.
    const left=dead?min(e.flash||0,.09-age):e.flash;
    const tint=left>.06?hitColors[0]:left>.04?hitColors[1]:left>.02?hitColors[2]:left>0?hitColors[3]:null;
    g.save();
    g.translate(R(e.x),R(e.y));
    if(e.dir<0)g.scale(-1,1);
    g.imageSmoothingEnabled=false;
    let fill;
    const box=(x,y,w,h,c)=>{
      if(w<1||h<1)return;
      const col=tint?.[c]??c;
      if(fill!==col){fill=col;g.fillStyle=col}
      g.fillRect(R(x),R(y),R(w),R(h));
    };
    const pos=(x,y,c)=>box(x,y,1,1,c);
    function seg(x1,y1,x2,y2,c,w=1){
      const steps=R(max(abs(x2-x1),abs(y2-y1)))||1, k=Math.floor(w/2);
      for(let i=0;i<=steps;i++)box(x1+(x2-x1)*i/steps-k,y1+(y2-y1)*i/steps-k,w,w,c);
    }
    function oval(x,y,a,b,c){
      a=R(a);b=R(b);
      if(b<1){box(x-a,y,2*a+1,1,c);return}
      for(let v=-b;v<=b;v++){
        const w=Math.floor((a+.4)*sqrt(1-(v/(b+.35))**2));
        box(x-w,y+v,2*w+1,1,c);
      }
    }
    function star(x,y,c,k=2){
      box(x-k,y,k*2+1,1,c);box(x,y-k,1,k*2+1,c);
      if(k>=3)box(x-1,y-1,3,3,c);
      pos(x,y,ivory);
    }
    function pad(x,y,w,h,c,corner=2){
      for(let j=0;j<corner;j++)box(x+corner-j,y+j,w-2*(corner-j),1,c);
      box(x,y+corner,w,h-2*corner,c);
      for(let j=0;j<corner;j++)box(x+corner-j,y+h-j-1,w-2*(corner-j),1,c);
    }
    function glint(x,y,k=1){
      if(!wind)return;
      const s=1+R(2*clamp(t*1.1));
      if(t>.25)star(x,y,warm?ivory:gold,s);
      if(t>.6){
        const d=k+3+R((age*20)%4);
        for(let j=-1;j<=1;j++){
          const a=.8*j;
          seg(x+cos(a)*d,y+sin(a)*d,x+cos(a)*(d+2),y+sin(a)*(d+2),warm?gold:pale);
        }
      }
    }
    function stars(x,y,w){
      if(!dizzy)return;
      for (let i=0;i<3;i++){
        const a=age*6.4+i*tau/3;
        star(x+cos(a)*w,y+3*sin(a),i===1?mint:gold,2+(sin(a)>.7?1:0));
      }
    }
    function eyes(x,y,gap,large=false){
      const r=large?2:1;
      for(const side of [-1,1]){
        let u=x+side*gap;
        if(dizzy || wince){
          if(large && dizzy){
            box(u-2,y-2,5,1,gold);box(u-2,y-1,1,4,gold);box(u-2,y+2,5,1,gold);
            box(u+2,y,1,2,gold);box(u,y,2,1,gold);
          } else {
            seg(u-r,y-r,u+r,y+r,ivory);seg(u+r,y-r,u-r,y+r,ivory);
          }
        }else if(blink){
          box(u-r,y,r*2+1,1,pale);
        }else{
          box(u-r,y-(large?2:1),large?4:2,large?6:3,large?gold:ivory);
          if(large)box(u-1,y-1,2,4,ivory);
          if(large||wind>.18||charging){
            seg(u+side*(r+1),y-r-2,u-side*r,y-1,deep,large?3:1);
          }
        }
      }
    }
    function boots(dx,y=0,large=false){
      const walkAmt=charging?5:walk?3:wind>.2&&boss?3:0;
      for(const s of [-1,1]){
        const kick=wind>.2&&boss?sin(age*35):step,
          off=kick*s*walkAmt, x=R(s*dx+off), h=large?5:3,
          v=R(y-h-max(0,off)*.75);
        if(large){
          pad(x-6,v-6,11,10,ink);
          pad(x-5,v-5,9,7,shadow);
          pad(x-6,v-2,15,7,ink);
          pad(x-5,v-1,13,4,plum,1);box(x-4,v-1,9,2,iris);box(x+3,v,3,1,ice);
          box(x-5,v-4,10,2,brass);box(x-5,v-4,8,1,gold);
        }else{
          pad(x-3,v-3,7,6,ink,1);box(x-2,v-1,5,3,plum);box(x-2,v-1,4,1,iris);
        }
      }
    }
    // The eighth-note stem springs backwards on the wind-up.
    function blob(){
      const spring=st==='recover'?sin(PI*t*3)*(1-t):0;
      const flight=st==='pounce'||(st==='enter'&&e.y<178),flat=R(2.5*wind+spring+(hit?1:0));
      const x=R(-wind*2+(flight?1:0)),a=8+flat-(flight?1:0),b=6-flat+(flight?1:0);
      const y=-b-3-R(bob)+(flight?-1:0);
      const fx=x-5-R(2*wind),fy=y-b-6+R(2*wind+sin(clock0*7));
      boots(4,flight?-1:0);
      box(x-6,y-b-4,3,8,ink);seg(x-5,y-b+1,fx,fy,ink,4);
      seg(fx,fy,fx+6,fy+1,ink,4);seg(fx+5,fy+1,fx+8,fy+4,ink,3);
      seg(x-5,y-b,fx,fy,'#e39dfd',2);seg(fx,fy,fx+6,fy+1,'#fba7e4',2);seg(fx+5,fy+1,fx+8,fy+4,'#ec8acf');
      oval(x,y,a,b,ink);oval(x,y,a-1,b-1,'#8049bf');
      oval(x,y-1,a-1,max(1,b-2),warm?peach:'#b879f2');
      oval(x+2,y,a-3,b-2,deep);
      box(x-a+3,y-b+2,3,1,'#ffcae5');
      if(wind>.52){
        seg(x-2,y-1,x,y+1,ivory);seg(x+6,y-1,x+4,y+1,ivory);
        seg(x-1,y-b-1,x+2,y-b-1,pale);
      }else eyes(x+2,y,2);
      if(flight){
        seg(x-a-5,y-2,x-a-1,y-2,'#fda9f3');
        seg(x-a-4,y+1,x-a-1,y+1,ivory);
      }
      stars(x,fy-4,7);
    }
    // The bell stays close to the emission point during the puff and recoil.
    function horn(){
      const firing=st==='shoot',recoil=firing?(1-smooth(t*1.6)):0;
      const x=R(-2*wind-3*recoil+(hit?-2:0)), y=R(.8*bob+wind+1.5*recoil);
      boots(5);
      oval(x-2,y-11,9,7,ink);oval(x-2,y-11,8,6,rose);oval(x-1,y-12,8,5,pink);
      oval(x,y-16,9,9,ink);oval(x,y-16,8,8,pink);oval(x+2,y-15,6,5,plum);
      if(wind){
        const r=R(wind*3);
        oval(x-3,y-12,r+1,r+1,rose);oval(x-3,y-13,r+1,r,pink);box(x-4,y-13-r,r+1,1,ivory);
      }
      eyes(x+3,y-16,2);
      seg(x+3,y-9,x-7,y-8,gold);seg(x-2,y-9,x-1,y-6,gold);
      // Bandleader cap. Feather lags behind the bob of the visor.
      const h=y-R(recoil*4),f=R(sin(clock0*7)*1.5);
      box(x-7,h-28,14,7,ink);box(x-6,h-27,12,5,rose);box(x-6,h-27,12,2,pink);box(x-6,h-24,12,2,gold);
      box(x-7,h-22,17,3,ink);box(x,h-21,9,1,'#945382');pos(x-1,h-26,ivory);
      seg(x-3,h-27,x-9,h-33+f,ink,3);seg(x-4,h-28,x-9,h-33+f,gold,2);box(x-10,h-34+f,3,2,ivory);
      const v=y-13-R(wind*1.6),k=x+R(wind*3);
      box(k+3,v-2,16,5,ink);box(k+4,v-1,12,3,brass);box(k+4,v-1,12,2,gold);
      for(let i=0;i<6;i++){
        const l=R(i*.65);
        box(k+19-i,v-5+l,1,11-2*l,ink);box(k+19-i,v-4+l,1,9-2*l,i%2?gold:pale)
      }
      box(k+18,v-7,4,15,ink);box(k+19,v-6,2,13,warm?ivory:gold);box(k+20,v-5,1,7,ivory);
      for(let i of [11,14])box(k+i,v-4,1,4,gold);
      oval(k+7,v+2,3,3,ink);oval(k+7,v+2,2,2,ivory);
      glint(k+21,v);
      if(kind==='duet'){
        const u=v+8,j=k+4,light=firing&&e.fired===1;
        box(j+4,u-2,12,5,ink);box(j+5,u-1,11,3,brass);box(j+5,u-1,10,1,gold);
        for(let z=0;z<6;z++){box(j+15+z,u-2-z,1,4+z*2,ink);box(j+15+z,u-1-z,1,2+z*2,amber)}
        pad(j+18,u-6,4,13,1,ink);box(j+19,u-5,2,11,light?mint:pale);
        if(light)star(j+25,u,2+R(t*2),mint);
        box(x-7,h-26,12,2,mint);star(x-4,h-24,2,pale)
      }
      if(firing&&t<.52)star(k+23+t*3,v,ivory,3);
      stars(x,h-32,9);
    }
    function clockKey(x,y,a,big=false){
      const r=big?5:3,d=big?6:4;
      for(const s of [-1,1]){
        const u=x+s*R(d*cos(a)),v=y+s*R(d*sin(a));
        oval(u,v,r+1,r+1,ink);oval(u,v,r,r,gold);oval(u,v,r-2,r-2,wine);
        box(u-1,v-r+1,3,1,ivory)
      }
      oval(x,y,3,3,brass);oval(x,y,2,2,pale)
    }
    function bass(){
      const heavy=kind==='heavy',second=heavy&&st==='drum'&&e.beats===1;
      const load=second?smooth((age-.28)/.58):wind;
      const q=st==='drum'?1-smooth((age-(heavy&&e.beats===2?.9:0))/.32):0,off=R(1.5*bob+3*load+q*2);
      boots(8);
      for(const d of [-1,1]){
        const x=d*13,y=-15+off;
        const mx=d*R(20-8*load+2*q),my=R(-22-16*load+16*q+off);
        seg(x,y,mx,my,ink,5);seg(x,y,mx,my,brass,3);seg(x,y,mx,my,pale);
        oval(x,y,5,5,ink);oval(x,y,3,3,blue);
        oval(mx,my,6,6,ink);oval(mx,my,5,5,warm?ivory:rose);oval(mx,my-1,4,3,warm?gold:pink);
        box(mx-2,my-3,3,2,ivory);glint(mx+d*5,my-5)
      }
      const y=-15+off;
      pad(-13,y-10,27,22,ink,5);pad(-12,y-9,25,18,wine,4);
      for(let j=-10;j<=7;j+=6){
        seg(j,y-8,j+4,y+8,amber,2);seg(j,y+8,j+5,y-8,brass,2)
      }
      for(let j of [-10,6]){
        pad(-14,y+j,29,5,ink,2);box(-12,y+j+1,25,2,gold);box(-8,y+j+1,12,1,ivory)
      }
      oval(0,y,9,7,ink);oval(0,y,8,6,shadow);oval(1,y,7,5,deep);eyes(2,y-1,2);
      pad(-10,y-16,21,8,ink,3);box(-8,y-14,17,4,blue);box(-9,y-11,19,2,pale);
      if(heavy){
        pad(-14,y-23,29,13,ink,3);pad(-12,y-21,25,9,shadow,2);
        for(const d of [-1,1]){
          const lit=wind>0||second&&d===1;
          oval(6*d,y-17,4,4,ink);oval(6*d,y-17,3,3,lit?gold:iris);
          if(lit)star(6*d,y-17,ivory,2);
          pad(15*d-3,y-7,7,17,ink,2);box(15*d-1,y-5,3,12,iris);box(15*d-1,y-4,3,2,pink)
        }
      }else star(0,y-14,pale,3);
      if(q>.2)for(const d of [-1,1])star(d*19,-5,ivory,3)
    }
    function bat(){
      const fly=st==='dive',up=st==='windup';
      const v=fly?-1:R(sin(clock0*18)*4),fold=fly?.65:wind;
      const y=-12+R(bob*1.5);
      for(const s of [-1,1]){
        const tip=R(22-11*fold),ty=y+v-R(7*fold);
        for(let i=5;i<=tip;i++){
          const a=(i-5)/(tip-5),b=R(y-3-a*(y-ty+5)-sin(a*PI)*3);
          const h=max(1,R((1-a*.86)*(10+2*cos(a*PI*4))));
          box(s*i,b-1,1,h+2,ink);
          if(i<tip-1)box(s*i,b+1,1,max(1,h-2),i%4?iris:blue)
        }
        seg(s*6,y-5,s*(tip-4),ty-7,blue,2);box(s*tip,ty-6,1,3,pale);
        seg(s*4,y-4,s*7,y-10,ink,5);seg(s*4,y-4,s*7,y-10,rose,2)
      }
      oval(0,y,9,8,ink);oval(0,y,8,7,blue);oval(1,y+1,7,5,deep);
      if(up){seg(-3,y-2,0,y,ivory,2);seg(5,y-2,2,y,ivory,2)}
      else eyes(1,y,2);
      const x=R(sin(clock0*12)*1.5),hy=y+7;
      oval(x,hy+3,2,2,ink);box(x-1,hy+3,2,2,amber);
      oval(x,hy,4,4,ink);oval(x,hy,3,3,warm?ivory:gold);box(x-4,hy+1,9,2,bronzeColor);box(x-3,hy+1,7,1,pale);
      if(up)glint(7,y-10);
      if(fly){box(-15,y-7,7,1,pale);box(-18,y-4,6,1,pink)}
    }
    const bronzeColor='#87404a';
    function tempo(){
      const y=-15+R(bob*1.3),q=st==='signal'?sin(PI*t):wind;
      boots(6);
      for(let j=0;j<21;j++){
        const w=5+Math.floor(j*.29);
        box(-w-1,y-12+j,2*w+3,1,ink);
        box(-w+1,y-11+j,2*w-1,1,j<10?iris:wine)
      }
      pad(-11,y+6,23,6,2,ink);box(-9,y+7,19,2,gold);box(-7,y+7,6,1,pale);
      const u=R(8*sin(clock0*(wind?19:6)));
      seg(0,y+7,u,y-20,ink,4);seg(0,y+7,u,y-20,gold,2);
      pad(u-3,y-22,7,6,2,ink);box(u-2,y-21,5,3,pale);
      for(const d of [-1,1]){
        const mx=d*(13+R(3*q)),my=y-3-R(14*q);
        seg(d*7,y+2,mx,my,ink,5);seg(d*7,y+2,mx,my,blue,3);
        seg(mx-3*d,my+5,mx+4*d,my-6,brass,3);seg(mx,my,mx+4*d,my-6,gold,2);
        oval(mx,my,3,3,ink);oval(mx,my,2,2,ivory);
        oval(mx+4*d,my-7,3,3,ink);oval(mx+4*d,my-7,2,2,wind?ivory:pink);
      }
      pad(-8,y-9,17,12,4,ink);pad(-6,y-7,13,7,2,deep);eyes(1,y-4,2);
      star(0,y+4,3,gold);
      if(wind)star(1,y-24,2+R(2*q),ivory);
      if(st==='signal')for(let i=0;i<5;i++)star(-24+i*12,y-R(24*t)-i%2*7,2,pale)
    }
    function conductor(){
      const winding=st==='rewind',lift=st==='lift',drop=st==='lower',cue=st==='baton';
      const shake=winding?R(2*sin(age*19)):0,y=R(bob*1.4)+(winding?6:drop?3:0);
      const redCoat=e.phase2?scarlet:iris,trim=e.phase2?pink:blue;
      const x=R(winding?4+shake:cue?3*sin(t*PI):0),a=clock0*4;
      // Split tails, gold piping and an escapement jet below the waist.
      for(const s of [-1,1]){
        const tx=x+s*(12+R(2*sin(a))),ty=y-5+R(s*2*cos(a));
        seg(x+s*6,y-19,tx,ty,ink,10);seg(x+s*6,y-19,tx,ty,redCoat,7);seg(x+s*7,y-19,tx+s,ty,gold,1);
        const v=winding?-4:-6+R(2*sin(a)*s);
        seg(s*6,y-14,s*6,v,ink,7);seg(s*6,y-14,s*6,v,shadow,4);
        pad(s*6-3,v-1,10,5,2,ink);box(s*6-2,v,8,2,blue)
      }
      if(!winding&&!dead){
        for(let j=-1;j<=1;j++)box(j*4-1,-5,2,3+R((lift?9:4)*(.5+.5*sin(clock0*20+j))),j?blue:mint)
      }
      const ky=y-30+shake,kx=x-(winding?21:18);
      seg(x-7,ky+4,kx,ky,ink,6);seg(x-7,ky+4,kx,ky,gold,3);
      clockKey(kx,ky,winding?age*7:.48+sin(a)*.37,true);
      if(winding){star(kx-7,ky-10,4,gold);star(kx+5,ky+9,3,ivory)}
      // Jointed telescopic brass arms. The baton drops exactly on the drum strike.
      for(const side of [-1,1]){
        const right=side===1,beat=cue?1-smooth((t-.74)/.26):0;
        const spread=st==='pipeCue'||st==='gearCue'?smooth(t):0;
        const mx=R(x+side*(21+spread*7+4*beat)), my=y-20+R(side*3*sin(a))-R(beat*(right?16:5)+spread*6);
        const handX=winding?(right?x+15:kx):mx,handY=winding?(right?y-16:ky+4):my;
        const ex=x+side*16,ey=y-17;
        seg(x+side*8,y-25,ex,ey,ink,8);seg(x+side*8,y-25,ex,ey,redCoat,5);
        seg(ex,ey,handX,handY,ink,7);seg(ex,ey,handX,handY,brass,5);seg(ex,ey,handX,handY,gold,2);
        oval(ex,ey,5,5,ink);oval(ex,ey,4,4,brass);oval(ex-1,ey-1,2,2,pale);
        if(right){
          const rot=winding?1.2:cue?.45-beat*1.86:st==='gearCue'?-.21:-.91+.25*sin(a);
          const px=R(handX+cos(rot)*21),py=R(handY+sin(rot)*21);
          seg(handX,handY,px,py,ink,4);seg(handX,handY,px,py,pale,2);
          star(px,py,st==='pipeCue'?4:3,cue?pink:mint);
          if(cue&&t>.8)for(let i=1;i<=4;i++)box(handX+cos(rot-.18*i)*18,handY+sin(rot-.18*i)*18,2,2,pale)
        }
        oval(handX,handY,5,5,ink);oval(handX,handY,4,4,ice);oval(handX+1,handY-1,3,2,ivory)
      }
      pad(x-11,y-31,23,22,5,ink);pad(x-9,y-30,19,18,4,redCoat);
      for(let i=0;i<8;i++){
        box(x-5+R(i/2),y-25+i,11-R(i/2)*2,1,ivory)
      }
      for(let j=0;j<3;j++)box(x,y-19+j*3,2,2,gold);
      for(const s of [-1,1])seg(x,y-25,x+5*s,y-26,rose,5);
      star(x,y-25,2,pale);
      const cy=y-37+R(shake*.6),cx=x+1;
      oval(cx,cy,15,13,ink);oval(cx,cy,13,11,brass);oval(cx,cy-1,12,10,gold);
      oval(cx+1,cy,11,9,ink);oval(cx+1,cy+1,10,7,deep);
      if(winding||wince)eyes(cx+2,cy+1,3);
      else{
        for(const s of [-1,1]){
          const u=cx+s*5+2;
          box(u-1,cy-1,3,5,e.phase2?pink:mint);box(u,cy,1,2,ivory);
          seg(u-2*s,cy-3,u+2*s,cy-5,pale,2)
        }
      }
      box(cx+1,cy+6,3,1,gold);
      for(const s of [-1,1]){
        oval(cx+s*13,cy+1,4,6,ink);oval(cx+s*13,cy+1,3,5,brass);
        box(cx+s*13-1,cy-2,2,6,pale)
      }
      // Top hat, ribbon, clock-face cockade and two fine plumes.
      const hy=cy-11;
      pad(cx-10,hy-15,21,17,3,ink);box(cx-8,hy-13,17,12,shadow);box(cx-7,hy-12,12,1,blue);
      box(cx-6,hy-10,2,8,iris);box(cx-9,hy-5,19,5,rose);box(cx-8,hy-3,17,1,pink);
      pad(cx-16,hy-2,33,6,2,ink);box(cx-14,hy-1,29,2,gold);box(cx-8,hy,19,1,pale);
      seg(cx-8,hy-5,cx-18,hy-14+R(step*2),ink,5);
      seg(cx-8,hy-5,cx-18,hy-14+R(step*2),mint,3);
      oval(cx-8,hy-5,5,5,ink);oval(cx-8,hy-5,4,4,gold);star(cx-8,hy-5,2,ivory);
      if(winding)stars(cx,hy-19,12)
    }

    // A drum shield in perspective. Cracks and disappearing top rivets
    // belong to shield durability, independent of the health of the wearer.
    function shield(x,y,big,pressure=0){
      const h=big?12:8,w=(big?11:7)-R(pressure*2),rim=big?5:3,lit=warm&&pressure>.3;
      oval(x-rim,y,w,h,ink);box(x-rim,y-h,rim,2*h+1,ink);
      oval(x-rim,y,w-1,h-1,wine);box(x-rim,y-h+1,rim,2*h-1,scarlet);
      for(let j=-1;j<=1;j++){
        const u=R((w-1)*sqrt(1-j*j*.33));
        box(x-rim-u,y+j*R(h*.55),rim,2,amber);
        box(x-rim-u,y+j*R(h*.55),rim,1,pale)
      }
      oval(x,y,w,h,ink);oval(x,y,w-1,h-1,brass);oval(x,y-1,w-1,h-2,lit?ivory:gold);
      oval(x,y,w-2,h-2,big?wine:shadow);oval(x,y-1,w-3,h-4,big?red:blue);
      if(big){
        for(let a=0;a<8;a++){
          const th=a*PI/4;box(x+(w-3)*cos(th)-1,y+(h-3)*sin(th)-1,2,2,pale);
        }
        oval(x,y,w-4,h-5,scarlet);
        if(e.shield<3){seg(x-2,y-h+1,x+2,y-7,ink,2);seg(x+2,y-7,x-3,y-2,ink,2)}
        if(e.shield<2){seg(x+2,y+2,x-1,y+7,ink,2);seg(x-1,y+7,x+3,y+h-2,ink,2)}
      }
      // A brass four-point badge.
      for(let i=-4;i<=4;i++){
        if(!big&&abs(i)>3)continue;
        const u=abs(i);
        const z=u===0 ? w-3 : u===1?2:u===2?1:0;
        box(x-z,y+i,2*z+1,1,i>0?gold:ivory)
      }
      pos(x,y,amber);
      if(big){
        for(let i=-1;i<=1;i++){
          pad(x-2+i*5,y-h-1,5,5,ink,1);
          box(x-1+i*5,y-h,3,3,i+2<=e.shield?gold:plum);
          if(i+2<=e.shield)pos(x-1+i*5,y-h,ivory);
        }
      }else{
        box(x-1,y-h-2,3,3,ink);box(x,y-h-1,1,2,ivory);
      }
    }
    function guard(){
      const push=st==='bash'?1-smooth((t-.4)/.6):0;
      const x=R(-2*wind+3*push-dizzy*2),y=R(.6*bob+1.5*wind+2*dizzy+hit);
      boots(5);
      oval(x-1,y-11,10,7,ink);oval(x-1,y-11,9,6,shadow);oval(x-2,y-12,8,5,blue);
      box(x-9,y-8,15,2,brass);box(x-9,y-8,15,1,gold);
      // Crossed drumsticks and brass finials on a cobalt kettle hat.
      for(const s of [-1,1]){
        seg(x-2,y-23,x-2+s*5,y-29,ink,3);
        seg(x-2,y-23,x-2+s*5,y-29,gold);
        oval(x-2+s*5,y-30,2,2,ink);oval(x-2+s*5,y-30,1,1,gold);
      }
      pad(x-10,y-26,20,15,ink,5);pad(x-9,y-25,18,13,shadow,4);
      pad(x-8,y-25,16,9,blue,3);box(x-5,y-24,7,1,ice);box(x+3,y-24,1,1,ice);
      pad(x-6,y-20,15,7,deep);
      eyes(x+2,y-17,2);
      box(x-10,y-22,21,3,ink);box(x-9,y-21,19,1,gold);
      oval(x-7,y-17,3,3,ink);oval(x-7,y-17,2,2,blue);pos(x-7,y-17,ivory);
      const glove=y-10-R(dizzy*4);
      oval(x-9,glove,4,4,ink);oval(x-9,glove,3,3,shadow);box(x-11,glove-2,5,2,ice);
      if(brace){
        const px=x+12-R(wind*2)+R(4*push),py=min(-9,y-10-R(wind));
        seg(x+5,y-10,px-2,py,ink,5);seg(x+5,y-10,px-2,py,shadow,3);
        shield(px,py,false,wind);
        glint(px+6,py);
      }else{
        const u=x+8+R(9*push)-R(3*wind);
        seg(x+5,glove,u,glove,ink,5);seg(x+5,glove,u,glove,blue,3);
        oval(u,glove,4,4,ink);oval(u,glove,3,3,shadow);box(u-2,glove-2,5,2,ice);
        if(wind)glint(u+4,glove)
      }
      stars(x,y-34,11);
    }
    // Marching plume. Bends after each step, then streams back during a rush.
    function plume(x,y,rush,nod){
      const sway=R(sin(clock0*6)*2.2)-nod;
      const pts=[];
      for(let i=0;i<19;i++){
        const u=i/18;
        pts.push([x-R((15+10*rush)*u),y+R((-10+6*rush)*sin(PI*u*.81)+(sway-2*rush)*u*u),R(1.4+3.4*sin(u*PI)**.7)])
      }
      for(const [a,b,r] of pts)oval(a,b,r+1,r+1,ink);
      for(const [a,b,r] of pts)oval(a,b,r,r,'#c1a9dc');
      for(let j=0;j<pts.length-2;j++){
        const [a,b,r]=pts[j];oval(a,b-1,r,max(0,r-1),j%5===0?'#eadcf4':ivory);
        if(j%6===0)box(a-1,b+r-2,1,2,blue)
      }
      pad(x-3,y-3,7,6,ink);box(x-2,y-2,5,4,amber);box(x-2,y-2,4,2,pale);
    }
    function knight(){
      const half=e.hp<=e.maxHp/2,
        load=e.attack==='charge'?wind:0,
        windHit=e.attack==='slam'?wind:0,
        blowing=e.attack==='shoot'?wind:0, song=st==='shoot',
        slump=dizzy||dead?1:recover?.4:0, push=charging?1:0,
        crush=st==='slam' ? 1-smooth((t-.32)/.68):0,
        roll=R(sin(age*18)*slump*1.5),shoot=song?1-smooth((age%.58)/.28):0,
        ox=R(-load*3-windHit*2+push*3+crush*4-slump*3-blowing*2-shoot*3),
        oy=R(2*bob+4*load-2*windHit+3*push+6*crush+5*slump+hit*2+roll*.6);
      const lean=R(push*4+windHit*-3+crush*2+roll);
      const capX=ox+lean,capY=oy-R(windHit+shoot*1.5);
      const x=ox,y=oy;
      // Burgundy split tailcoat.
      for(let f=0;f<2;f++){
        const ax=x-10,ay=y-28+9*f,
          endX=ax-13-f*4-8*push,
          endY=ay+R(sin(clock0*6.2+f*3)*2)+(push?-2:5);
        seg(ax,ay,endX,endY,ink,8);seg(ax,ay,endX,endY,wine,6);
        seg(ax,ay-2,endX-1,endY-2,scarlet,3);seg(endX,endY+2,endX-3,endY+4,ink,2);
        seg(ax,ay+1,endX,endY+1,amber);
      }
      if(charging){
        for(let i=0;i<3;i++)box(x-37-i*3,y-27+i*5,6+R(3*sin(50*clock0+i)),1,i===1?gold:ivory)
      }
      boots(10,0,true);
      // Deep drum shell and diamond lacing.
      const shellY=y-20-R(oy*.50);
      pad(x-18,shellY-11,37,25,ink,6);pad(x-16,shellY-10,33,23,wine,5);
      pad(x-14,shellY-8,29,17,scarlet,4);box(x-12,shellY-6,14,10,red);
      for(let d=-13;d<12;d+=8){
        seg(x+d,shellY+8,x+d+4,shellY-6,wine,3);
        seg(x+d,shellY+8,x+d+4,shellY-6,gold);
        seg(x+d+4,shellY-6,x+d+8,shellY+8,gold);
      }
      for(const v of [shellY-8,shellY+9]){
        pad(x-18,v-1,37,5,ink,2);
        box(x-16,v,33,3,brass);box(x-15,v,30,2,gold);box(x-9,v,11,1,pale);
        for(let u=-13;u<=13;u+=6)box(x+u,v,2,2,ivory)
      }
      // Visor and sweeping white feather, with a jewel on the brow.
      const cx=capX,cy=capY-38;
      plume(cx-1,cy-11,push+load*.6,roll);
      pad(cx-16,cy-12,32,25,ink,8);pad(cx-14,cy-11,29,23,wine,7);
      pad(cx-13,cy-11,25,19,scarlet,7);pad(cx-11,cy-10,22,13,red,5);
      box(cx-7,cy-9,7,2,peach);box(cx+1,cy-9,2,1,pale);
      box(cx+3,cy-10,4,8,brass);box(cx+4,cy-9,2,6,gold);
      pad(cx-9,cy-3,25,14,ink,4);pad(cx-7,cy-2,22,12,deep,4);
      pad(cx-13,cy-5,31,5,ink);box(cx-12,cy-4,28,3,amber);
      box(cx-11,cy-4,27,2,gold);box(cx-7,cy-4,9,1,ivory);
      oval(cx+5,cy-4,4,4,wine);oval(cx+5,cy-4,3,3,gold);oval(cx+5,cy-4,2,2,half?red:blue);pos(cx+5,cy-5,ivory);
      eyes(cx+5,cy+5,5,true);
      // Helmet hinge and side guard.
      oval(cx-12,cy+3,6,7,ink);oval(cx-12,cy+3,5,6,brass);
      oval(cx-12,cy+2,4,5,gold);oval(cx-12,cy+3,3,3,wine);
      star(cx-12,cy+3,pale,2);
      if(half){
        seg(cx+8,cy-10,cx+11,cy-7,wine);seg(cx+11,cy-7,cx+9,cy-5,wine);
        seg(cx+11,cy-7,cx+9,cy-6,peach);
      }
      const sx=x+18+R(-load*2+5*push-(windHit+crush)*4),sy=min(-13,y-15-R(load)+R(slump));
      seg(x+11,y-20,sx-2,sy,ink,9);seg(x+11,y-20,sx-2,sy,blue,6);
      oval(sx-1,sy-1,6,6,ink);oval(sx-1,sy-1,5,5,shadow);box(sx-4,sy-5,7,2,ice);
      if(brace&&dizzy){
        // The shield has gone slack after hitting the wall. Put it on its
        // edge, leaving the knight's vulnerable body and eyes unobstructed.
        const drop=smooth(age/.14), u=R(21-4*drop), v=-6-R(9*(1-drop)+3*sin(PI*clamp((age-.14)/.20)));
        pad(u-9,v-2,19,8,ink,3);pad(u-8,v-1,17,6,wine);
        box(u-6,v+3,13,1,brass);
        oval(u,v-1,9,4,ink);oval(u,v-1,8,3,brass);oval(u,v-1,7,2,scarlet);
        for(let i=-1;i<=1;i++)box(u-1+i*4,v-2,2,2,i+2<=e.shield?gold:plum);
      }else if(brace){
        shield(sx,sy,true,load);
        if(load)glint(sx+10,sy);
      }
      // Mallet swing. Its head reaches x + 30, y - 8 on the impact tick.
      let ax=x-16,ay=y-19,mx=ax-11,my=ay-17+R(step*2);
      if(windHit){
        const a=smooth(t/.64),z=smooth((t-.72)/.28);
        ax=R(ax*(1-a)+a*(-15+27*z));ay=R(ay*(1-a)+a*(-36+20*z));
        mx=R(mx*(1-a)+a*(-18+48*z));my=R(my*(1-a)+a*(-58+50*z*z-8*sin(PI*z)));
        if(t>.79){
          for(let j=1;j<=4;j++){
            const k=clamp(z-j*.085);
            box(-18+48*k,-58+50*k*k-8*sin(PI*k),3,2,j>2?amber:ivory);
          }
        }
      }else if(st==='slam'){
        ax=R(12*crush+ax*(1-crush));ay=R(-16*crush+ay*(1-crush));
        mx=R(30*crush+mx*(1-crush));my=R(-8*crush+my*(1-crush)-15*sin(PI*crush));
      }else if(dizzy||dead){ax=x-17;ay=-11;mx=ax-19;my=-8}
      else if(song||blowing){
        const drum=blowing||1-shoot;
        ax+=R(drum*4);ay-=R(3*drum);
        mx=R(ax+15*shoot-6);my=R(ay-20+22*shoot);
      }
      const handX=R(x-10),handY=R(y-23);
      seg(handX,handY,ax,ay,ink,10);seg(handX,handY,ax,ay,shadow,7);
      seg(ax,ay,mx,my,ink,6);seg(ax,ay,mx,my,brass,4);seg(ax-1,ay-1,mx-1,my-1,gold,2);
      oval(ax,ay,6,6,ink);oval(ax,ay,5,5,shadow);oval(ax-1,ay-1,4,3,blue);
      box(ax-3,ay-3,5,2,ice);box(ax-3,ay+1,6,1,plum);
      oval(mx,my,7,7,ink);oval(mx,my,6,6,wine);
      oval(mx-1,my-1,5,5,scarlet);oval(mx-2,my-2,4,3,warm?gold:peach);
      box(mx-4,my-4,4,2,ivory);box(mx-5,my+2,11,2,brass);box(mx-4,my+2,9,1,gold);
      if(windHit&&t<=.8)glint(mx+4,my-5,2);
      if(blowing||song){
        for(let j=0;j<3;j++)star(x+13+j*5,y-24+R(sin(clock0*19+j)*3),j===1?gold:mint,song?3:1+R(wind));
      }
      stars(cx+7,cy-16,16);
    }
    // A pair of pipe organs fan out from the shoulders. Foreshortening
    // each pipe separately keeps the brass mouths visible on the downbeat.
    function owl(){
      const glide=st==='glide'||st==='swoop',rest=st==='perched',charged=st==='fanCue',
        retract=st==='diveCue',cast=st==='cast'||st==='swing',fall=st==='tumble',
        fury=e.phase2,metal=fury?'#ff9971':gold,trim=fury?'#fe7498':mint;
      const phase=clock0*(glide?20:rest?5:10);
      const flap=rest?-1:fall?.74:charged?.7+sin(phase)*.12:cast?.35*sin(phase):sin(phase);
      const spread=rest?.31:retract?1-.57*t:glide?.5:charged?1+.16*t:.88;
      const y=R((rest?6:glide?4:0)+1.1*cos(phase)),x=glide?4:0;
      // Tail feathers and clockwork feet.
      for(let i=-2;i<=2;i++){
        const u=glide?-R(18+4*abs(i)):i*5,v=y-6+R(abs(i)*1.2);
        seg(i*2,y-16,u,v,ink,7);seg(i*2,y-16,u,v,blue,4);
        seg(i*2,y-14,u,v,shadow,2);box(u-1,v-1,3,2,metal)
      }
      for(const side of [-1,1]){
        const far=glide&&side>0;
        const root=13*side,top=y-24;
        for(let j=4;j>=0;j--){
          const d=R((9+j*5.8)*spread*(far?.54:1));
          const ax=root+side*d;
          const ay=top+R(j*1.5-6*flap-j*2.8*flap);
          const baseX=root+side*R(d*.66),baseY=top+9+R(j*(2-flap));
          const tipX=ax+side*(charged?5:3),tipY=ay-10-R(flap*4)-j;
          seg(root,top+4,baseX,baseY,ink,8);seg(root,top+4,baseX,baseY,iris,5);
          seg(baseX,baseY+4,tipX,tipY,ink,8);
          seg(baseX,baseY+4,tipX,tipY,brass,6);seg(baseX,baseY+3,tipX,tipY,metal,4);
          seg(baseX+side,baseY-3,tipX+side,tipY,pale,1);
          pad(tipX-4,tipY-3,9,6,2,ink,1);box(tipX-3,tipY,7,2,metal);
          box(tipX-2,tipY-2,5,2,charged&&t>.12*j?trim:deep);
          if(charged&&t>.58+j*.065)star(tipX,tipY-4,2,ivory);
          const q=R((baseX+root)/2),v=R((baseY+top)/2)+4;
          seg(q,v,baseX,baseY+4,ink,7);seg(q,v,baseX,baseY+4,shadow,5);
          seg(q,v,baseX,baseY+3,blue,2);box(baseX-1,baseY+2,3,2,trim)
        }
        oval(root,top,8,9,ink);oval(root,top,6,7,brass);oval(root-1,top-1,5,6,metal);
        oval(root,top,4,4,shadow);star(root,top,2,trim)
      }
      oval(0,y-16,16,15,ink);oval(0,y-17,14,13,deep);
      oval(0,y-15,11,11,ice);oval(0,y-15,9,10,ivory);
      for(let j=0;j<3;j++)for(const side of [-1,1]){
        const u=side*(9-2*j),v=y-17+j*4;
        seg(u-side*3,v+2,u,v,blue,2);seg(u-side*3,v+1,u,v-1,ivory,1)
      }
      for(const side of [-1,1]){
        const u=side*8,v=rest?-3:y-4;
        pad(u-4,v-3,9,6,2,ink);box(u-2,v-2,6,3,metal);
        for(let j=-1;j<=1;j++)box(u+j*2,v,1,2,pale)
      }
      // Brass escutcheon at the pivot of the pendulum.
      oval(0,y-11,5,5,ink);oval(0,y-11,4,4,metal);oval(0,y-11,3,3,iris);star(0,y-11,2,trim);
      const cy=y-32+R((retract?4*t:0)+(rest?3:0)),cx=x+1;
      for(const side of [-1,1]){
        const tx=cx+side*15,ty=cy-17+R((rest?6:0)+flap*1.6);
        seg(cx+side*10,cy-6,tx,ty,ink,9);seg(cx+side*10,cy-6,tx,ty,blue,6);
        seg(cx+side*11,cy-6,tx,ty,metal,3);box(tx-1,ty-4,3,3,pale);
      }
      oval(cx,cy,20,14,ink);oval(cx,cy-1,18,13,shadow);oval(cx,cy-2,16,10,blue);
      for(const side of [-1,1]){
        const u=cx+side*9;
        oval(u,cy+2,10,11,ink);oval(u,cy+2,9,10,ice);oval(u,cy+2,9,9,brass);
        oval(u,cy+1,8,8,metal);oval(u,cy+1,7,7,deep);
        if(rest||wince||dead){
          seg(u-4,cy,u,cy+3,pale,2);seg(u,cy+3,u+4,cy,pale,2);
        }else{
          for(let i=0;i<12;i++){
            const a=i*PI/6;box(u+6*cos(a),cy+1+6*sin(a),1,1,i%3?amber:pale)
          }
          const time=phase*(side>0?.35:-.22);
          seg(u,cy+1,u+4*cos(time),cy+1+4*sin(time),trim,2);
          seg(u,cy+1,u+2*side,cy-2,ivory);
          oval(u,cy+1,1,1,ivory);
          if(retract&&t>.62)star(u,cy,4,pink)
        }
        const brow=R((retract||fury?3:0)+sin(phase*.44));
        seg(u+side*7,cy-9,u-side*5,cy-8+brow,ink,4);
        seg(u+side*7,cy-10,u-side*5,cy-9+brow,ivory,2)
      }
      for(let j=0;j<6;j++){
        const w=3-Math.floor(j/2);
        box(cx-w-1,cy+2+j,2*w+3,1,ink);
        box(cx-w,cy+2+j,2*w+1,1,j<2?pale:metal)
      }
      pad(cx-4,cy-16,9,8,2,ink);star(cx,cy-12,4,metal);box(cx-1,cy-13,3,3,trim);
      if(rest&&e.forced)for(let j=0;j<3;j++){
        const a=clock0*5+j*tau/3;star(cx+19*cos(a),cy-22+4*sin(a),2+j%2,gold)
      }
    }
    function dj(){
      const record=kind==='vinyl',accent=record?mint:pink,bright=record?ice:'#ffcae5',
        side=record?blue:rose,shade=record?shadow:wine,
        ready=st==='cue'||st==='returnCue',rush=st==='rush'||st==='cross',
        tilt=ready?-3:rush?5:st==='leap'?3:0,beat=R(1.5*sin(clock0*9))+1,
        y=R(-16+beat+(ready?3*t:st==='impact'?5*(1-t):0)),x=tilt;
      function vinyl(x,y,r){
        oval(x,y,r+1,r+1,ink);oval(x,y,r,r,accent);oval(x,y,r-1,r-1,deep);
        if(r>=9){oval(x,y,r-3,r-3,side);oval(x,y,r-4,r-4,ink)}
        for(let d of [-1,1]){
          const a=clock0*(st==='scratch'?22:5),u=d*cos(a),v=d*sin(a);
          seg(x+u*(r-2),y+v*(r-2),x+u*(r-4),y+v*(r-4),bright,2)
        }
        oval(x,y,3,3,accent);box(x,y,1,1,ink)
      }
      if(rush||st==='route'||st==='regroup'){
        for(let i=0;i<4;i++){
          const tail=(clock0*87+i*11)%15;
          box(x-33-tail,y-15+i*7,12+tail,1,i%2?accent:bright)
        }
      }
      boots(7,0);
      pad(-11,y-5,24,18,ink,4);pad(-9,y-4,20,14,shade,3);
      box(-7,y+8,16,2,accent);box(-2,y,3,8,ivory);box(0,y+2,2,5,side);
      for(let d of [-1,1]){
        const ax=x+d*(ready?16:13),ay=y+(ready?-6-7*t:2+d*step*2);
        seg(0,y+2,ax,ay,ink,7);seg(0,y+2,ax,ay,side,4);
        oval(ax,ay,5,5,ink);oval(ax,ay,3,3,bright)
      }
      // A tilted turntable and a pair of oversized woofers distinguish the silhouettes.
      const cy=y-12;
      if(record){
        vinyl(x-7,cy-2,14);
        pad(x-10,cy-12,25,24,ink,8);pad(x-8,cy-10,22,21,side,7);
        pad(x-7,cy-9,17,16,bright,5)
      }else{
        for(const d of [-1,1])for(let j=0;j<10;j++){
          box(x+d*(10-j*.4)-1,cy-16+j,2+j*.6,1,ink);
          if(j>2)box(x+d*(10-j*.4),cy-16+j,j*.4,1,pink)
        }
        pad(x-14,cy-11,30,24,ink,5);pad(x-12,cy-9,26,21,side,4);
        box(x-7,cy-8,17,3,bright)
      }
      pad(x-9,cy-5,24,15,ink,5);pad(x-6,cy-3,19,10,deep,3);
      for(let d of [-1,1]){
        const ex=x+4+d*5;
        if(wince||recover&&t<.3){seg(ex-2,cy+1,ex+1,cy+4,accent,2);seg(ex+1,cy+1,ex-2,cy+4,accent,2)}
        else if(blink)box(ex-2,cy+3,4,1,bright);
        else if(ready||rush)seg(ex-d*2,cy+3,ex+d*2,cy,ready?gold:bright,2);
        else {box(ex-1,cy,3,6,accent);box(ex,cy,2,2,ivory)}
      }
      if(record){
        pad(x-12,cy-13,24,7,ink);box(x-10,cy-11,20,4,blue);
        box(x-1,cy-8,19,3,ink);box(x+1,cy-8,16,1,accent);
        star(x-3,cy-10,ivory,2);
        vinyl(x-11,cy+1,6);
        const u=ready?15:11,v=ready?y-8:y+5;
        if(st!=='scratch')vinyl(u,v,8);
        else {seg(6,y,16,y-4,ice,3);star(17,y-4,ivory,3)}
      }else{
        for(const d of [-1,1]){
          const m=d*(ready?17:13),h=y+R(d*step*2);
          pad(m-7,h-8,15,19,ink);pad(m-6,h-7,13,17,side);
          oval(m,h+2,6,6,ink);oval(m,h+2,5,5,shade);
          oval(m,h+2,ready?4:3,ready?4:3,accent);
          oval(m,h+2,2,2,ink);box(m-3,h-6,7,1,ivory)
        }
        star(x-9,cy-7,ivory,3)
      }
      if(ready)star(x+15,cy-14,Math.floor(t*16)%2?gold:ivory,2+R(2*t))
    }
    if(dead){
      g.globalAlpha*=1-smooth((t-.12)/.83);
      g.translate(0,-R((boss?6:4)*sin(t*PI)));
    }else if(st==='spawn'&&boss)g.globalAlpha*=.35+.65*smooth(t*2);
    if(kind==='blob')blob();
    if(kind==='horn'||kind==='duet')horn();
    if(kind==='guard')guard();
    if(kind==='knight')knight();
    if(kind==='bass'||kind==='heavy')bass();
    if(kind==='vinyl'||kind==='speaker')dj();
    if(kind==='bat')bat();
    if(kind==='tempo')tempo();
    if(kind==='conductor')conductor();
    if(kind==='owl')owl();
    g.restore();
  }
  return Object.freeze({draw});
})();
