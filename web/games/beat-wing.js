// 音浪飞行 by @Zwdmw001. Both hosts use the same simulation and pixel artwork.
'use strict';
globalThis.mikuArcade.define('beat-wing', '音浪飞行', '空格、↑ 或 W 喷气', 50, ({
  root,screen,stage,$,all,random,reduced,frameDue,fields,set,announce,records,record,best,rival,pad,
  wake,chirp,chime,sound,simulate,pixels,art,item,image
}) => {
  const W=328,H=212, ink='#100e30', aqua='#75ffe1', butter='#fff4cb', pink='#ff76a7',sun='#ffdc66';
  const round=Math.round, sin=Math.sin, cos=Math.cos, pi=Math.PI;
  let scene='home',modal='',game=null,frozen='',last=0,redraw=true;
  const active=()=>['ready','running','crash','paused'].includes(scene);
  function sync(){
    if(!root)return;
    for(const el of all('[data-screen]')){
      const id=el.dataset.screen;
      el.hidden=!(id===scene||id==='game'&&active()||id===modal);
      el.inert=!!modal&&id!==modal;
    }
    stage.toggleAttribute('data-active',active());
    $('.ll-bar').hidden=!!modal||scene==='paused'||scene==='crash';
    for(const el of all('.ll-bar button')){
      const a=el.dataset.act;
      el.hidden=a==='pause'?!active():a!=='sound'&&active();
    }
    redraw=true;last=performance.now();
  }
  // Times and distances are in seconds and logical pixels, regardless of the display scale.
  const topEdge=26,bottomEdge=190,birdX=72,hitRadius=6,impulse=-88,gravity=218;
  const step=1/120,flyKeys=['Space','ArrowUp','KeyW'];
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  // The speed curve advances only in active flight. Ready time and pauses are free.
  const speeds=[56,65,76,89,103,119,141,165,190,215,240];
  const boostSeconds=4,boostFactor=1.30;
  const progressAt=t=>clamp((t-2)/4,0,speeds.length-1);
  const levelFor=t=>Math.floor(progressAt(t));
  function speedAt(t){
    const progress=progressAt(t),i=Math.floor(progress);
    if(i===speeds.length-1)return speeds[i];
    return speeds[i]+(speeds[i+1]-speeds[i])*(progress-i);
  }
  const randInt=(lo,hi)=>lo+Math.floor(random()*(hi-lo+1));
  function nextSpacing(s,level){
    if(s.generated<=2)return randInt(106,136);
    // Draw without replacement to mix close pairs and longer breaks.
    if(!s.gaps.length)s.gaps=['tight','normal','normal','wide'];
    const choice=s.gaps.splice(randInt(0,s.gaps.length-1),1)[0];
    if(choice==='tight')return randInt(64+level,80+level);
    if(choice==='wide')return randInt(144,182);
    return randInt(94,124);
  }
  // Sample an integer outside the previous opening's immediate neighbourhood.
  function varied(lo,hi,previous,change){
    const left=Math.max(0,Math.min(hi,previous-change)-lo+1);
    const right=Math.max(lo,previous+change);
    const n=randInt(0,left+Math.max(0,hi-right+1)-1);
    return n<left?lo+n:right+n-left;
  }
  const tune=[523,659,784,880,988,1047,1175,1319];
  const go=$('[data-act="go"]');
  function placePower(prev,gate,peak,spacing){
    const s=game;
    // Leave the next gate's approach clear. In open air the further we are
    // from both gates, the more height we can safely ask the player to change.
    let offset,y;
    if(spacing>=78&&random()<.5){
      const dx=randInt(37,spacing-37);
      const from=5+Math.floor((spacing-dx)*58/peak),to=5+Math.floor(dx*58/peak);
      const lo=Math.max(topEdge+16,prev.center-from,gate.center-to);
      const hi=Math.min(bottomEdge-16,prev.center+from,gate.center+to);
      if(lo<=hi){offset=-dx;y=randInt(lo,hi)}
    }
    if(offset===undefined){
      offset=randInt(-5,5);
      const spread=Math.min(gate.half-16,Math.floor(2080/peak));
      y=gate.center+randInt(-spread,spread);
    }
    const type=(s.shield||random()<.5)?'boost':'shield';
    gate.power={type,offset,y};
    s.nextPower+=randInt(3,5);
  }
  function addGate(){
    const s=game,prev=s.gates.at(-1),i=s.generated++;
    // Higher top speeds keep the same minimum opening and spacing.
    const level=Math.min(8,levelFor(s.flightTime));
    const spacing=prev?nextSpacing(s,level):0;
    const x=prev?prev.x+spacing:170;
    // Budget for the maximum possible speed at the far edge, including a boost.
    const latest=s.flightTime+(x-birdX+14+hitRadius)/s.baseSpeed;
    const peak=speedAt(latest)*boostFactor;
    const half=prev?varied(40-2*level,56-2*level,prev.half,5):51;
    let center=108;
    if(prev){
      const margin=12+half;
      const freeTime=(spacing-2*(14+hitRadius))/peak;
      const close=spacing<94;
      const shift=Math.floor(freeTime*(close?44:56))+(close?5:9);
      const reach=Math.max(half-prev.half,Math.min(close?21:i<3?32:52,shift));
      const lo=Math.max(topEdge+margin,prev.center-reach);
      const hi=Math.min(bottomEdge-margin,prev.center+reach);
      center=varied(lo,hi,prev.center,close?4:11);
    }
    const gate={x,center,half,power:null,note:false,taken:false,cleared:false,broken:false};
    if(i===s.nextPower)placePower(prev,gate,peak,spacing);
    const freeLane=!gate.power||gate.power.offset<-14;
    gate.note=freeLane&&(i===0||i>=2&&(s.emptyNotes>=3||s.noteRun<2&&random()<.48));
    s.noteRun=gate.note?s.noteRun+1:0;
    s.emptyNotes=gate.note?0:s.emptyNotes+1;
    s.gates.push(gate);
  }
  function begin(){
    game={y:113,vy:0,clock:0,flightTime:0,gaps:[],distance:0,elapsed:0,beat:0,jetTime:0,trail:[],spark:[],gates:[],generated:0,
      speed:speeds[0],baseSpeed:speeds[0],passed:0,notes:0,score:0,best:best(),target:rival(),combo:0,
      noteRun:0,emptyNotes:0,nextPower:randInt(1,2),shield:false,shatter:0,boost:0,thrust:0,
      news:'',notice:0,crash:0,delay:0};
    addGate();addGate();scene='ready';modal='';if(go)go.hidden=false;
    announce('轻点或按空格起飞');sync();chime([523,784],.075);
  }
  function flap(){
    if(scene!=='running'&&scene!=='ready')return;
    wake();
    if(scene==='ready'){if(go)go.hidden=true;scene='running';last=performance.now();game.elapsed=0}
    const s=game;
    s.vy=impulse;s.jetTime=.32;s.delay=0;
    chirp(520,.08,0,'triangle',.14);chirp(780,.08,.028,'triangle',.12);
    if(!reduced)for(let i=0;i<3;i++)s.spark.push({x:birdX-14,y:s.y+5,vx:-31-9*i,vy:11+i*14,life:.24,color:i===1?butter:sun,r:1});
  }
  function pause(){
    if(scene==='running'||scene==='ready'){
      frozen=scene;scene='paused';sync();announce('飞行已暂停');
    }
  }
  function resume(){
    if(scene!=='paused')return;
    scene=frozen;game.delay=scene==='running' ? .65 : 0;sync();announce('继续飞行');chirp(784);
  }
  function suspend(){if(scene==='running')pause()}
  function scatter(x,y,amount){
    if(reduced)return;
    for(let j=0;j<amount;j++){
      const a=j*2*pi/amount,r=20+random()*32;
      game.spark.push({x,y,vx:cos(a)*r,vy:sin(a)*r-6,life:.44,color:[sun,aqua,pink,butter][j%4],r:j%3===0?2:1});
    }
  }
  function crash(why){
    const s=game;scene='crash';s.crash=.8;if(go)go.hidden=true;
    scatter(birdX,s.y,18);chime([392,330,247,165],.085);
    record(s.score);
    set('total',pad(s.score));set('cause',why+(s.score>s.best?' · 新纪录！':''));
    set('gates',s.passed);set('notes',s.notes);
    announce(why+'，本局 '+s.score+' 分');sync();
  }
  const leadNotice='超过 Miku 啦！';
  function score(gate){
    const s=game,prev=s.score,points=gate.taken?20:10;
    gate.cleared=true;s.passed++;s.score+=points;
    if(gate.note)s.combo=gate.taken?s.combo+1:0;
    s.notes+=Number(gate.taken);
    s.spark.push({text:'+'+points,x:birdX-26,y:clamp(s.y-17,44,173),vx:-21,vy:-14,life:.7,color:gate.taken?sun:'#fff'});
    if(prev<=s.target&&s.score>s.target){
      s.news=leadNotice;s.notice=2.3;announce(s.news);chime([659,784,988,1319],.075);
    }else if(gate.taken&&s.combo>=3){s.news='连续收集 × '+s.combo;s.notice=1.1}
    if(!gate.taken)chirp(588,.13,0,'triangle',.24);
  }
  // Circle vs. the cabinet and the slightly wider end cap. Decorative feathers are safe.
  function touches(cx,half,y1,y2){
    const x=Math.max(0,Math.abs(cx-birdX)-half),dy=game.y-clamp(game.y,y1,y2);
    return x*x+dy*dy<hitRadius*hitRadius;
  }
  function hits(gate){
    if(gate.broken||Math.abs(gate.x-birdX)>21)return false;
    const upper=gate.center-gate.half,lower=gate.center+gate.half;
    return touches(gate.x,14,upper-9,upper)||touches(gate.x,12,topEdge,upper-9)
        ||touches(gate.x,14,lower,lower+9)||touches(gate.x,12,lower+9,bottomEdge);
  }
  function collectPower(gate){
    const s=game,p=gate.power;
    gate.power=null;
    scatter(gate.x+p.offset,p.y,12);
    if(p.type==='shield'){
      s.shield=true;
      s.news='护盾就绪 · 可抵挡一次';s.notice=1.5;
      announce('拿到护盾，可抵挡一次撞击或坠落');chime([660,990,1320],.075);
    }else{
      s.boost=boostSeconds;
      announce('助力器启动，加速四秒');chime([392,523,784,1047],.054);
    }
  }
  function protect(gate){
    const s=game;
    s.shield=false;s.shatter=.48;
    // Retract the pair that took the hit, so crossing it cannot cost a second life.
    if(gate)gate.broken=true;
    if(!gate||s.y>=gate.center){
      s.vy=impulse;s.jetTime=.32;
    }else s.vy=Math.max(12,Math.min(42,s.vy));
    s.news=gate?'护盾挡住了撞击':'护盾救回了小初音';s.notice=1.35;
    announce(s.news);scatter(birdX,s.y,16);chime([990,659,880],.055);
  }
  function tick(dt){
    const s=game;
    if(s.delay>0){s.delay=Math.max(0,s.delay-dt);return}
    s.clock+=dt;
    for(const p of s.spark){p.life-=dt;p.x+=p.vx*dt;p.y+=p.vy*dt}
    s.spark=s.spark.filter(p=>p.life>0);
    if(scene==='crash'){
      s.crash-=dt;
      if(s.crash<=0){scene='finish';sync()}
      return;
    }
    s.jetTime=Math.max(0,s.jetTime-dt);s.notice=Math.max(0,s.notice-dt);
    s.shatter=Math.max(0,s.shatter-dt);
    s.boost=Math.max(0,s.boost-dt);
    const before=levelFor(s.flightTime);
    s.flightTime+=dt;
    s.baseSpeed=speedAt(s.flightTime);
    if(levelFor(s.flightTime)>before&&s.notice===0){
      s.news='飞行加速';s.notice=1.25;
    }
    // Refreshing the timer keeps the current thrust, even during the ease-out.
    s.thrust=Math.min(1,s.thrust+dt/.25,s.boost/.4);
    s.speed=s.baseSpeed*(1+(boostFactor-1)*s.thrust);
    const dx=s.speed*dt;s.distance+=dx;
    s.y+=s.vy*dt+gravity*dt*dt/2;s.vy=Math.min(129,s.vy+gravity*dt);
    if(s.y<topEdge+8){s.y=topEdge+8;s.vy=0}
    if(s.y>=bottomEdge-hitRadius){
      s.y=bottomEdge-hitRadius;
      if(s.shield)protect(null);
      else{crash('掉进云海啦');return}
    }
    if(!reduced){
      s.beat-=dt;
      if(s.beat<=0){
        s.trail.unshift({x:s.distance,y:s.y});
        if(s.trail.length>14)s.trail.pop();
        s.beat+=.03;
      }
    }
    for(const gate of s.gates){
      gate.x-=dx;
      if(hits(gate)){
        if(s.shield)protect(gate);
        else{crash('碰到音箱啦');return}
      }
      const p=gate.power;
      if(p&&(gate.x+p.offset-birdX)**2+(p.y-s.y)**2<=14**2)collectPower(gate);
      if(gate.note&&!gate.taken&&!gate.cleared&&(gate.x-birdX)**2+(gate.center-s.y)**2<=13**2){
        gate.taken=true;scatter(gate.x,gate.center,10);
        const note=tune[s.combo%tune.length];chirp(note,.15,0,'square',.075);chirp(note*1.5,.18,.06,'triangle',.13);
      }
      if(!gate.cleared&&gate.x+14<birdX-hitRadius)score(gate);
    }
    if(s.gates[0].x < -16)s.gates.shift();
    if(s.gates.at(-1).x<W-18)addGate();
  }
  function update(dt){
    if(scene==='paused')return;
    if(scene==='ready'){game.clock+=dt;return}
    game.elapsed+=dt;
    while(game.elapsed>=step&&(scene==='running'||scene==='crash')){game.elapsed-=step;tick(step)}
  }

  function createArt() {
    const {g,rect,span,box,oval,dotStar,sprite,pigments,txt,banner,makeLayer,seed,line,poly,spiral}=pixels(screen);
    const big={
    B:['1111110','1111111','1100011','1111110','1111110','1100011','1111111','1111110'],
    A:['0111110','1111111','1100011','1100011','1111111','1111111','1100011','1100011'],
    T:['1111111','1111111','0011100','0011100','0011100','0011100','0011100','0011100'],
    W:['1100011','1100011','1100011','1100011','1101011','1111111','1111111','0110110'],
    I:['1111111','1111111','0011100','0011100','0011100','0011100','1111111','1111111'],
    N:['1100011','1110011','1111011','1111011','1101111','1101111','1100111','1100011'],
    G:['0111110','1111111','1100000','1101111','1101111','1100011','1111111','0111110'],
    E:['1111111','1111111','1100000','1111110','1111110','1100000','1111111','1111111'],
    };
    function logo(word,y,pal){
      const parts=[];
      for(let a=0;a<word.length;a++)for(let j=0;j<32;j++){
        const row=big[word[a]][j>>2];
        for(let i=0;i<row.length;i++)if(row[i]==='1')parts.push([19+a*32+i*4+(7-(j>>2)),y+j,j]);
      }
      for(const [x,h] of parts)rect(x-3,h-3,10,12,ink);
      for(const [x,h] of parts)rect(x-1,h,6,6,'#694294');
      for(const [x,h] of parts)rect(x-1,h,6,4,pal[3]);
      for(const [x,h,j] of parts)span(x,h,4,pal[j<2?0:j<17?1:j<28?2:3]);
      for(let n=0;n<4;n++)span(31+n*32,y+2,4,pal[0]);
    }
    function cloud(c,x,y,n,kind){
      const rand=seed(x*89+y*131+31),w=n*2;
      const lobes=[[-.13,.34,.31],[.27,.29,.19],[-.49,.25,.15],[.56,.24,.09],[.81,.14,.04],[-.77,.16,.07],[-.94,.06,0],[0,.88,-.6]]
        .map(([px,r,h])=>[n*px,n*r,n*(h+rand()*.08)]);
      const bands=kind===0?['#fffdea','#fff0e4','#f8cddc','#cfaee6']:kind===1?['#eef8ff','#ccecf9','#add6f5','#8fc1ed']:['#ffedd6','#ffd2d1','#e2b6e6','#b79ee5'];
      for(let d=-w/2;d<=w/2;d++){
        let h=0;
        for(const [cx,r,off] of lobes)if(Math.abs(d-cx)<r)h=Math.max(h,Math.sqrt(r*r-(d-cx)**2)+off);
        h=round(h*.91);
        if(!h)continue;
        const tint=round(n*(.12+.06*sin(d*.38))+.3*rand());
        rect(x+d,y-h,1,h,bands[0],c);
        rect(x+d,y-h+tint,1,Math.max(0,h-tint),bands[1],c);
        rect(x+d,y-round(h*.48),1,round(h*.48),bands[2],c);
        rect(x+d,y-round(h*.2),1,round(h*.2),bands[3],c);
      }
      rect(x-n+4,y,2*n-8,1,bands[3],c);
      rect(x-n+14,y+3,n*.69,1,bands[2],c);
    }
    const azure=makeLayer(c=>{
      const grad=c.createLinearGradient(0,0,0,179);
      ['#363ca3','#4767e5','#4ca9f6','#71d9f7','#ffebc6'].forEach((v,i)=>grad.addColorStop(i*.25,v));
      rect(0,0,W,H,grad,c);
      const rand=seed(733);
      for(let i=0;i<62;i++)rect(rand()*W,rand()*96,1,1,'#bdeefe9e',c);
      for(let i=0;i<34;i++)rect(rand()*W,39+rand()*110,5+rand()*35,1,'#c3fff240',c);
      for(const [r,clr] of [[32,'#fff9e02b'],[25,'#ffefd846'],[20,'#fff1c7'],[17,'#fffedf']])oval(185,54,r,r,clr,c);
      rect(155,65,42,1,'#ffeedd',c);rect(167,68,51,2,'#fff3d8',c);
    });
    const cirrus=makeLayer(c=>{
      for(const [x,y,r] of [[19,69,17],[78,86,29],[153,81,18],[215,68,21],[238,73,17],[291,96,33]])cloud(c,x,y,r,1);
      for(const [x,y,r] of [[45,131,42],[86,138,26],[141,142,40],[184,150,45],[246,127,36],[284,137,42],[317,138,10]])cloud(c,x,y,r,0);
    });
    const coast=makeLayer(c=>{
      const rand=seed(2517);
      rect(0,166,328,35,'#a3c7f9',c);
      for(let j=0;j<23;j++){
        const x=j*15-4,r=round(8+rand()*25);
        poly(c,[[x-r,171],[x-3,174-r],[x+2,171-r],[x+4,172-r],[x+r,171]],'#a4bceb');
        poly(c,[[x+2,171-r],[x+4,172-r],[x+r,171],[x+1,160],[x-4,162]],'#8da7e4');
      }
      for(let j=0;j<38;j++){
        const x=j*9,w=round(rand()*7)+5,h=round(8+rand()*19);
        rect(x,181-h,w,h,'#736fc5',c);rect(x,181-h,w-3,h,'#8796e3',c);
        rect(x,180-h,w,1,'#ffddc6',c);
        for(let z=0;z<h-6;z+=5)rect(x+1,184-h+z,w-5,2,'#a4dff2',c);
        if(j%4===3){rect(x+2,173-h,1,7,'#846fc2',c);rect(x+2,172-h,1,1,'#ff7f8c',c)}
      }
    });
    const lowCloud=makeLayer(c=>{
      for(const [x,y,r] of [[32,184,31],[84,188,38],[121,183,28],[166,189,35],[220,191,28],[275,189,47],[306,184,22]])cloud(c,x,y,r,2);
      rect(0,181,W,16,'#9c80cf',c);
      for(let j=-1;j<15;j++){
        const x=j*24,r=13+((j+3)*7)%11;
        oval(x,192,r,round(r*.68),'#e8dafa',c);oval(x,195,r,round(r*.68),'#92a6ec',c);
      }
    });
    function repeatLayer(image,dx){
      const offset=round(dx)%W;
      g.drawImage(image,-offset,0);
      if(offset)g.drawImage(image,W-offset,0);
    }
    function turbine(x,y,n,t){
      const mast='#737bc6';
      poly(g,[[x-2,y+32],[x,y],[x+1,y],[x+3,y+32]],mast);
      for(let i=0;i<3;i++){
        const a=t*.83+pi*2*i/3;
        const p=(r,d)=>[x+cos(a)*r-sin(a)*d,y+sin(a)*r+cos(a)*d];
        poly(g,[p(0,0),p(4,-2),p(n,0),p(5,1)],'#fff9e6');
        line(g,...p(n-4,-.8),...p(n-4,.4),1,'#f5799b');
      }
      oval(x,y,2,2,mast);rect(x,y,1,1,butter);
    }
    function backdrop(distance,time,menu=false){
      g.drawImage(azure,0,0);
      repeatLayer(cirrus,distance*.065);
      repeatLayer(coast,distance*.17);
      for(const [px,n] of [[12,12],[107,16],[240,11],[305,18]]){
        const x=(px+22-distance*.17%W+W)%W-22;
        turbine(x,157-n*.6,n,time);
        if(x<0)turbine(x+W,157-n*.6,n,time);
      }
      repeatLayer(lowCloud,distance*.34);
      if(!menu){
        rect(0,26,W,164,'#6845b318');
        const dusk=Math.min(1,Math.max(0,(distance-1280)/450));
        const night=Math.min(1,Math.max(0,(distance-2930)/580));
        if(dusk){
          g.globalAlpha=dusk;g.fillStyle=twilight;g.fillRect(0,26,W,164);
          g.globalAlpha=1;
        }
        if(night){
          g.globalAlpha=night;g.fillStyle=evening;g.fillRect(0,26,W,164);
          for(let k=0;k<46;k++)dotStar((k*127+11)%328,30+(k*89)%93,k%7===0?1:0,butter);
          for(let j=-10;j<=10;j++){
            const half=Math.floor(Math.sqrt(104-j*j)),cut=Math.max(0,90-(j+3)**2);
            const n=cut?Math.min(half,5-Math.floor(Math.sqrt(cut))):half;
            if(n>=-half)span(185-half,54+j,n+half+1,'#fff2b7');
          }
          for(let i=0;i<32;i++){
            const x=(W+i*83-round(distance*.17)%W)%W;
            rect(x,163+(i*7)%8,2,1,i%3===0?'#8dcbe5':'#ffdb92');
          }
          g.globalAlpha=1;
        }
      }
    }
    const twilight=g.createLinearGradient(0,26,0,190);
    twilight.addColorStop(0,'#96286478');twilight.addColorStop(.55,'#ff7956c0');twilight.addColorStop(1,'#e443664a');
    const evening=g.createLinearGradient(0,26,0,190);
    evening.addColorStop(0,'#101846ec');evening.addColorStop(.65,'#2a2788ca');evening.addColorStop(1,'#2a247490');
    const logoPlate=makeLayer(c=>{
      g.clearRect(0,0,W,H);
      logo('BEAT',39,['#ffffff','#fff9e7','#ffe9b1','#f5ae60']);
      logo('WING',78,['#fff4d4','#ffb2be','#ff73a4','#db427e']);
      c.drawImage(screen,0,0);
      const bmp=c.getImageData(0,0,W,H);
      for(let i=0;i<bmp.data.length;i+=4)if(!(bmp.data[i]+bmp.data[i+1]+bmp.data[i+2]))bmp.data[i+3]=0;
      c.putImageData(bmp,0,0);
    });
    const portrait=image('portrait'),pawn=image('pawn');
    // Draw only the tips one pixel at a time. The face, equipment and hit circle
    // stay fixed relative to the approved sprite's origin.
    function hero(t,dizzy){
      const wave=reduced?0:sin(3.15*t);
      g.save();
      g.translate(157,36+round(2*wave));
      if(dizzy){
        // Cut the two jets at their sloping nozzle rims on the results screen.
        g.beginPath();g.rect(0,0,163,145);
        [46,48,50,51,54,58,60,62,64].forEach((end,i)=>g.rect(37,109+i,end-37,1));
        g.rect(37,118,28,15);g.clip('evenodd');
      }
      const tip=(x,w,dy)=>g.drawImage(portrait,x,0,w,145,x,dy,w,145);
      tip(0,12,round(-3*wave));tip(12,12,round(-2*wave));tip(24,12,round(-wave));
      tip(36,112,0);tip(148,7,round(wave));tip(155,8,round(2*wave));
      if(dizzy){
        for(const [x,y,r] of [[99,71,11],[129,68,10]]){
          oval(x,y,r,r,ink);oval(x,y,r-1,r-1,'#fff4cd');spiral(x,y,t);
        }
      }else if(!reduced&&t%4.2>4.04){
        for(const [x,y,r] of [[99,70,12],[129,67,11]]){
          oval(x,y,r,r,'#ffe9e2');
          line(g,x-r+3,y+2,x-1,y-1,2,ink);line(g,x-1,y-1,x+r-4,y+2,2,ink);
        }
      }
      g.restore();
    }
    function titleWorld(t,finish){
      backdrop(t*18,t,true);
      for(let i=0;i<13;i++){
        const x=[9,115,150,141,168,308,296,167,224,18,160,142,316][i],y=[68,21,28,124,160,146,49,42,20,115,70,25,68][i];
        dotStar(x,y,Math.max(1,round(2+sin(t*3+i))),i%2?butter:'#fff');
      }
      for(let j=0;j<5;j++){
        const n=round(6+4*sin(5*t+j*2));rect(11+j*3,16-(n>>1),2,n,j===4?pink:aqua);
      }
      txt('MIKU ARCADE',31,13,1,'#f4f5ff',1);
      if(!finish){
        g.drawImage(logoPlate,0,0);
        box(33,126,103,19,3,ink);box(35,128,99,15,2,'#4a3a8a');
        for(const x of [43,126])dotStar(x,135,3,sun);
        dotStar(33,42,3,'#fff');dotStar(135,89,3,butter);
        item(g,'coin',154,39+round(2*sin(t*2)),2);
        item(g,'coin',277,148+round(2*cos(t*3)));
      }else{
        banner('GAME',84,36,3,butter);banner('OVER',84,60,3,pink);
        box(24,87,121,59,2,'#211b50');span(28,87,113,'#7a549b');span(28,145,113,'#654488');
      }
      box(26,154,117,32,3,ink);
      hero(t,finish);
      if(finish){
        for(let j=0;j<3;j++){
          const a=t*3+j*2*pi/3;dotStar(213+26*cos(a),27+6*sin(a),4,ink);dotStar(213+26*cos(a),27+6*sin(a),3,sun);
        }
      }
      rect(0,190,W,22,'#171535');span(0,190,W,'#8d80c0');
    }
    const shieldBadge=$('.bw-level canvas'),boostBadge=$('.bw-boost');
    function hud(){
      const s=game;
      set('score',pad(s.score));set('best',pad(Math.max(best(),s.score)));
      set('level','LV.'+pad(1+levelFor(s.flightTime),2));
      set('count','通过 '+s.passed+' 组');
      shieldBadge.hidden=!s.shield;
      boostBadge.hidden=s.boost<=0;
      fields.news[0].hidden=s.boost>0&&s.notice<=0;
      if(s.boost>0)set('timer',(s.notice>0?'':'助力 +30%  ')+(Math.ceil(s.boost*10)/10).toFixed(1)+'s');
      const msg=scene==='ready'?'穿过音箱 +10　收集音符再 +10':s.notice>0?s.news:s.score>s.target?'领先 Miku '+(s.score-s.target)+' 分':'再得 '+(s.target-s.score+10)+' 分超过 Miku';
      set('news',msg);fields.news[0].toggleAttribute('data-hot',s.notice>0);
    }
    function speaker(x,y){
      for(const [r,c] of [[10,'#655c99'],[9,ink],[7,'#49476e'],[6,'#292951'],[4,'#121639'],[3,'#556198']])oval(x,y,r,r,c);
      span(x-3,y-7,7,'#9994cf');span(x-1,y-2,3,'#9cacdf');
      rect(x-5,y+5,2,1,'#8a74b4');span(x-3,y+7,6,'#2d2f55');
    }
    function cabinet(x,cap,bottom,t,on){
      const h=bottom?bottomEdge-cap:cap-topEdge;
      g.save();g.translate(x,cap);g.scale(1,bottom?1:-1);
      rect(-12,3,24,h,ink);rect(-10,6,20,h,'#514875');rect(-9,6,17,h,'#342d5a');
      rect(-11,6,1,h,'#a287cb');rect(9,5,1,h,'#65509c');
      for(let z=20;z<h+10;z+=24)speaker(0,z);
      for(let z=11;z<h;z+=23){
        rect(-10,z,1,2,'#ffb6c8');rect(9,z,1,2,'#d2a4ce');
      }
      // The lit grille is also the edge of the hitbox.
      box(-14,0,28,9,2,ink);
      const center=on?'#a3ffb6':bottom?'#58f4dc':'#ff7896';
      const dark=on?'#1d9c85':bottom?'#177b97':'#ae3566';
      rect(-12,1,24,6,dark);rect(-12,1,24,2,center);
      rect(-11,1,22,1,on?'#f1ffd4':bottom?'#c9fff5':'#ffe2de');
      rect(-10,3,20,4,ink);
      for(let j=0;j<5;j++){
        const b=1+round(1+sin(t*6+j*1.9));
        rect(-9+j*4,4,2,b,center);
      }
      rect(-13,3,2,3,center);rect(11,3,2,3,center);
      g.restore();
    }
    function ring(x,y,r,color){
      for(let i=0;i<=Math.ceil(r*.72);i++){
        const j=round(Math.sqrt(r*r-i*i));
        for(const sign of [-1,1]){
          rect(x+i,y+j*sign,1,1,color);rect(x-i,y+j*sign,1,1,color);
          rect(x+j*sign,y+i,1,1,color);rect(x+j*sign,y-i,1,1,color);
        }
      }
    }
    function pickupArt(p,x,t){
      const shield=p.type==='shield',color=shield?aqua:'#ff9862';
      const y=p.y;
      x=round(x+p.offset);
      if(x<-15||x>W+15)return;
      oval(x,y,11,11,shield?'#47f2ef55':'#ff738955');
      oval(x,y,9,9,ink);ring(x,y,9,color);
      oval(x,y,8,8,shield?'#194472':'#9f3748');
      item(g,p.type,x-8,y-8);
      dotStar(x-7,y-7,1+round(sin(5*t)),butter);
      dotStar(x+7,y+7,1-round(sin(5*t)),color);
    }
    function gateArt(gate,t){
      const x=round(gate.x),y=gate.center;
      if(gate.broken){
        if(game.shatter>.26&&!reduced){
          const k=(game.shatter-.26)/.22;
          g.globalAlpha=k;
          cabinet(x,topEdge+round((y-gate.half-topEdge)*k),false,t,true);
          cabinet(x,bottomEdge-round((bottomEdge-y-gate.half)*k),true,t,true);
          g.globalAlpha=1;
        }
      }else{
        cabinet(x,y-gate.half,false,t,gate.cleared);
        cabinet(x,y+gate.half,true,t,gate.cleared);
      }
      if(gate.power)pickupArt(gate.power,gate.x,t);
      if(gate.note&&!gate.taken&&!gate.cleared){
        oval(x,y,10,10,'#fff2a738');oval(x,y,8,8,'#fff5bf76');
        item(g,'coin',x-8,y-8);
        dotStar(x+7,y-6,round(1+sin(5*t)),'#fff');
        dotStar(x-7,y+5,round(1-sin(5*t)),butter);
      }
    }
    function jetSprite(y,t){
      const s=game,hurt=scene==='crash',ready=scene==='ready'||(scene==='paused'&&frozen==='ready');
      const tilt=ready||reduced?0:clamp(round(s.vy/70),-1,1);
      const tail=reduced?0:clamp(round(sin(t*7))-tilt,-1,1);
      g.save();g.translate(birdX-21,round(y)-10);
      if(hurt){
        g.beginPath();g.rect(-2,-5,42,30);g.rect(0,15,6,2);g.rect(0,17,8,4);g.clip('evenodd');
      }else{
        const hot=s.boost>0,thrust=ready?0:s.jetTime/.32;
        if(hot||thrust>0){
          const len=Math.max(0,round(thrust*5)+(hot?4:0)+(reduced?0:round(sin(t*27))));
          for(const [x,h] of [[4,16],[7,18]]){
            const dx=x-len,dy=h+round(len*.5);
            line(g,x,h,dx,dy,3,hot?'#f94d45':'#ff9136');
            line(g,x,h,dx+1,dy,2,sun);
          }
        }
      }
      g.drawImage(pawn,0,0,8,13,0,tail,8,13);
      g.drawImage(pawn,0,13,8,9,0,13,8,9);
      g.drawImage(pawn,8,0,28,22,8,0,28,22);
      // Retain the pale upper glint and lower iris reflection.
      if(!hurt)for(const x of [19,27])rect(x,9,2,2,'#075561');
      if(hurt){
        for(const x of [19,27]){
          oval(x,10,3,3,ink);oval(x,10,2,2,butter);
          span(x-1,8,3,ink);rect(x+1,9,1,3,ink);span(x-1,11,3,ink);rect(x-1,10,1,1,ink);
        }
        dotStar(15,-1,2,sun);dotStar(30,-2,2,sun);
      }
      g.restore();
    }
    function gameFrame(){
      const s=game,t=s.clock,ready=scene==='ready'||(scene==='paused'&&frozen==='ready');
      const birdY=round(s.y+(ready&&!reduced?sin(t*4)*2:0));
      g.save();
      g.beginPath();g.rect(0,topEdge,W,bottomEdge-topEdge);g.clip();
      if(s.crash>.58&&!reduced)g.translate(round(1.6*sin(t*87)),0);
      backdrop(s.distance,reduced?0:t);
      if(s.boost>0&&!reduced){
        for(let i=0;i<10;i++){
          const x=round((i*97+2*W-s.distance*2.2%W)%W)-28;
          rect(x,topEdge+7+(i*49)%148,11+(i*11)%25,1,i%2?'#fff7bfad':'#ff927a88');
        }
      }
      for(const gate of s.gates)gateArt(gate,reduced?0:t);
      if(!reduced)for(let i=0;i<s.trail.length;i++){
        const q=s.trail[i],x=birdX-16-s.distance+q.x;
        const trailY=q.y+6;
        g.globalAlpha=(1-i/14)*.85;
        if(s.boost>0){
          rect(x,trailY-2,6,6,'#ff5365');rect(x,trailY-1,6,4,'#ffbc32');rect(x,trailY,6,2,butter);
        }else{
          rect(x,trailY,4,2,'#fff');rect(x,trailY+2,4,1,pink);rect(x,trailY-1,4,1,aqua);
        }
      }
      g.globalAlpha=1;
      for(const p of s.spark){
        g.globalAlpha=Math.min(1,p.life*5);
        if(p.text)banner(p.text,p.x,p.y,1,p.color);
        else dotStar(p.x,p.y,p.r,p.color);
      }
      g.globalAlpha=1;
      if(s.shield){
        oval(birdX,birdY,14,14,'#35f7ed55');ring(birdX,birdY,14,'#125683');
        ring(birdX,birdY,13,aqua);span(birdX-6,birdY-11,5,'#fff');
        dotStar(birdX+10,birdY-9,reduced?2:2+round(sin(6*t)),butter);
      }else if(s.shatter>0&&!reduced){
        g.globalAlpha=s.shatter/.48;
        ring(birdX,birdY,round(14+(.48-s.shatter)*50),aqua);g.globalAlpha=1;
      }
      jetSprite(birdY,t);
      if(ready){
        const d=reduced?0:round(1.5*sin(t*5));
        for(let i=0;i<2;i++){
          const y=90+d+i*5;
          line(g,birdX-6,y,birdX,y-5,2,ink);line(g,birdX,y-5,birdX+6,y,2,ink);
          line(g,birdX-6,y-1,birdX,y-6,1,butter);line(g,birdX,y-6,birdX+6,y-1,1,butter);
        }
        for(let j=0;j<6;j++)rect(91+10*j,111-round(5*sin(pi*j/6)),3,2,butter);
      }else if(s.delay>0)banner('GO!',164,75,2,butter);
      g.restore();
      rect(0,0,W,26,'#171535');span(0,25,W,'#7c82cc');
      rect(0,190,W,22,'#171535');span(0,190,W,'#8a74b4');
      if(root)hud();
    }
    return {gameFrame,titleWorld};
  }
  const artwork = screen && createArt();

  // Only the standalone page owns DOM controls and an animation loop.
  function mount() {
    function switchTo(next){
      if(next==='home'){game=null;records()}
      scene=next;modal='';sync();
    }
    function action(name){
      if(name==='sound')return sound();
      wake();
      switch(name){
        case 'help':case 'rank':
          if(name==='rank')records();
          modal=name;sync();chirp(600);break;
        case 'draw':simulate();break;
        case 'close':modal='';sync();chirp(440);break;
        case 'again':case 'start':begin();break;
        case 'go':flap();break;
        case 'pause':pause();break;
        case 'resume':resume();break;
        case 'home':case 'exit':switchTo('home');chirp(393);break;
      }
    }
    for(const btn of all('[data-act]'))btn.addEventListener('click',()=>action(btn.dataset.act));
    screen.addEventListener('pointerdown',e=>{
      if(e.isPrimary&&e.button===0&&(scene==='running'||scene==='ready')){
        e.preventDefault();flap();
      }
    });
    window.addEventListener('keydown',e=>{
      if(e.altKey||e.ctrlKey||e.metaKey||e.isComposing)return;
      const key=e.code;
      if(modal){
        if(key==='Escape'){e.preventDefault();action('close')}
        return;
      }
      if((key==='Escape'||key==='KeyP')&&active()){
        e.preventDefault();
        if(!e.repeat)scene==='paused'?action('resume'):pause();
        return;
      }
      if(key==='Escape'&&scene==='finish'){e.preventDefault();action('home');return}
      if(flyKeys.includes(key)&&(scene==='running'||scene==='ready')){
        e.preventDefault();if(!e.repeat)flap();return;
      }
      if(!['Space','Enter','NumpadEnter'].includes(key)||e.target.closest?.('button'))return;
      e.preventDefault();if(e.repeat)return;
      if(scene==='home'||scene==='finish')action('start');
      else if(scene==='ready')flap();
      else if(scene==='paused')action('resume');
    });
    window.addEventListener('blur',suspend);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)suspend()});
    let onscreen=true;
    if(typeof IntersectionObserver==='function'){
      new IntersectionObserver(entries=>{
        onscreen=entries[0].isIntersecting;
        if(!onscreen)suspend();
        else{redraw=true;last=performance.now()}
      }).observe(stage);
    }
    function frame(now){
      if(!root.isConnected)return;
      requestAnimationFrame(frame);
      if(!onscreen)return;
      const dt=now-last;
      if(!redraw&&(modal||scene==='paused'||(!active()&&(reduced||dt<40))))return;
      if(!frameDue(now,redraw))return;
      redraw=false;last=now;
      if(active()){
        if(dt>550&&scene==='running'){pause();return}
        update(Math.min(.08,Math.max(0,dt*.001)));
      }
      if(active())artwork.gameFrame();
      else artwork.titleWorld(reduced?1:now*.001,scene==='finish');
    }
    sync();artwork.titleWorld(1,false);requestAnimationFrame(frame);
  }

  function render(time) {
    if (!artwork) return;
    if (active()) artwork.gameFrame();
    else artwork.titleWorld(reduced?1:time,scene==='finish',game?.won);
  }
  function input(code) {
    if(flyKeys.includes(code))flap();
  }
  function snapshot(detail = true) {
    const state={id:'beat-wing',mode:modal||scene,origin:'top left, right +x, down +y',score:game?.score??0,best:best(),rival:rival()};
    if(!game)return state;
    const s=game;
    return {...state,player:{x:birdX,y:s.y,vy:s.vy},gates:s.gates,shield:s.shield,boost:s.boost,passed:s.passed,notes:s.notes,
      flightTime:s.flightTime,speed:s.speed,level:levelFor(s.flightTime)+1,notice:s.notice?s.news:''};
  }
  function syncScores(){
    const s=game;
    if(!s)return;
    s.best=best();s.target=rival();
    if(s.score<=s.target&&s.news===leadNotice){s.news='';s.notice=0}
  }
  function restore({mode,game:s}){
    const point=p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y);
    const powerOK=p=>p==null||(['shield','boost'].includes(p.type)&&[p.offset,p.y].every(Number.isFinite));
    const sparkOK=p=>point(p)&&[p.vx,p.vy,p.life].every(Number.isFinite)&&(p.text===undefined||typeof p.text==='string');
    if(!['ready','running'].includes(mode)||
      ![s.y,s.vy,s.flightTime,s.elapsed,s.baseSpeed,s.clock,s.distance,s.boost,s.thrust,s.jetTime,s.shatter].every(Number.isFinite)||
      s.jetTime<0||s.jetTime>1||![s.combo,s.generated,s.nextPower].every(n=>Number.isInteger(n)&&n>=0)||
      s.elapsed<0||s.elapsed>=step||s.flightTime<0||!Array.isArray(s.gaps)||
      !Array.isArray(s.trail)||!s.trail.every(point)||!Array.isArray(s.spark)||!s.spark.every(sparkOK)||
      !Array.isArray(s.gates)||!s.gates.length||!s.gates.every(g=>g&&[g.x,g.center,g.half].every(Number.isFinite)&&
        g.center>=topEdge&&g.center<=bottomEdge&&g.half>0&&g.half<=H&&powerOK(g.power)))return false;
    game=s;frozen=mode;scene='paused';return true;
  }
  return {mount,render,snapshot,active,begin,pause,resume,update,input,restore,syncScores,
    checkpoint:()=>({mode:scene==='paused'?frozen:scene,game}),
    finishNow(){scene='finish'},
    mode:()=>scene,score:()=>game?.score??0,resetClock:()=>{last=performance.now()}};
});
