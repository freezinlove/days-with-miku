// 葱葱蛇 by @Zwdmw001. Both hosts use the same simulation and pixel artwork.
'use strict';
globalThis.mikuArcade.define('leek-loop', '葱葱蛇', '方向键 / WASD 转向', 50, ({
  root,screen,stage,$,all,random,reduced,frameDue,fields,set,announce,records,record,best,rival,pad,
  wake,chirp,chime,sound,simulate,pixels,art,item,image
}) => {
  const W=328,H=212, ink='#100e30', aqua='#75ffe1', butter='#fff4cb', pink='#ff76a7',sun='#ffdc66';
  const round=Math.round, sin=Math.sin, cos=Math.cos, pi=Math.PI;
  let scene='home',modal='',game=null,frozen='',last=0,redraw=true;
  const melody=[523,659,784,988,880,784,659,587,523,659,880,784,659,587,392,494];
  function beat(){
    const n=game.beat++;
    chirp(melody[n%16],.105,0,'square',.06);
    if(n%2===0)chirp([131,110,147,98][(n>>2)%4],.21,0,'triangle',.18);
  }
  const cols=20,rows=10,cell=16,x0=4,y0=28;
  const dirs=[[1,0],[0,1],[-1,0],[0,-1]];
  const pos=(x,y)=>({x,y});
  const same=(a,b)=>a&&b&&a.x===b.x&&a.y===b.y;
  const cx=p=>x0+p.x*cell+8,cy=p=>y0+p.y*cell+8;
  const active=()=>['ready','running','crash','paused'].includes(scene);
  const roundSeconds=180;
  const clockText=seconds=>pad(Math.floor(seconds/60),2)+':'+pad(seconds%60,2);
  set('limit',clockText(roundSeconds));
  // Each five leeks shorten the step by roughly 10%, down to the original 90 ms limit.
  const stepMs=[260,235,210,190,170,155,140,125,112,100,90];
  const level=()=>Math.min(stepMs.length,1+Math.floor(game.leeks/5));
  const speed=()=>stepMs[level()-1]/1000;
  function free(extras=[]){
    const used=new Set([...game.body,...extras].filter(Boolean).map(v=>v.x+v.y*cols));
    const cells=[];
    for(let i=0;i<cols*rows;i++)if(!used.has(i))cells.push(i);
    if(!cells.length)return null;
    const k=cells[Math.floor(random()*cells.length)];return pos(k%cols,Math.floor(k/cols));
  }
  const leadNotice='超过 Miku 啦！';
  function notice(msg,d=1.6){game.notice=msg;game.noteTime=d;announce(msg)}
  function sync(){
    if(!root)return;
    for(const el of all('[data-screen]')){
      const id=el.dataset.screen;
      el.hidden=!(id===scene||id==='game'&&active()||id===modal);
      el.inert=!!modal&&id!==modal;
    }
    stage.toggleAttribute('data-active',active());
    $('.ll-pad').hidden=!active()||scene==='crash';
    $('.ll-bar').hidden=!!modal||scene==='paused'||scene==='crash';
    for(const el of all('.ll-bar button')){
      const a=el.dataset.act;
      el.hidden=a==='pause'?!active():a!=='sound'&&active();
    }
    redraw=true;last=performance.now();
  }
  function begin(){
    game={body:[pos(7,5),pos(6,5),pos(5,5)],dir:0,queue:[],leek:pos(11,5),cherry:null,phones:null,
      moving:false,oldTail:null,look:null,
      score:0,leeks:0,cherries:0,headsets:0,clock:0,elapsed:0,remaining:roundSeconds,ready:1.18,crash:0,why:'',won:false,
      cherryLeft:0,power:0,beat:0,beatTime:0,particles:[],ate:0,happy:0,star:0,
      noteTime:0,notice:'',best:best(),target:rival(),passed:false};
    scene='ready';modal='';sync();announce('准备开始');chirp(440,.13);
  }
  function queue(dir){
    if(scene!=='running'&&scene!=='ready')return;
    const q=game.queue,prev=q.length?q[q.length-1]:game.dir;
    if(q.length>=2||dir%2===prev%2)return;
    // Acknowledge the first valid turn with the existing head sprite.
    // Only advance() consumes a turn and changes the collision direction.
    if(!q.length)game.look=dir;
    q.push(dir);
  }
  function burst(head,color,amount){
    if(reduced)return;
    for(let i=0;i<10;i++){
      const a=i*pi/5+.17*game.leeks;
      game.particles.push({x:cx(head),y:cy(head),vx:cos(a)*28,vy:sin(a)*27-8,life:.43,color:i%2?color:butter});
    }
    if(amount){
      game.particles.push({x:Math.min(W-14,Math.max(14,cx(head))),y:cy(head)+(head.y? -9:13),vx:0,vy:head.y?-22:7,life:.55,amount,color});
      if(game.power>0)game.particles.push({x:cx(head)+6,y:cy(head),vx:7,vy:-36,life:.5,note:true,color:aqua});
    }
  }
  function gain(value,head,col){
    const amount=game.power>0?2*value:value;
    game.score+=amount;game.ate=.21;burst(head,col,amount);
    if(!game.passed&&game.score>game.target){
      game.passed=true;notice(leadNotice,2.2);
      chime([659,784,1047,1319],.075);
    }
  }
  function stop(why,won=false){
    const timedOut=game.remaining===0;
    game.won=won;game.why=why;game.crash=1.14;
    scene=timedOut?'finish':'crash';game.queue=[];game.power=0;
    game.moving=false;game.look=null;
    if(!won&&!timedOut)burst(game.body[0],pink);
    record(game.score);
    set('cause',why+(game.score>game.best?' · 新纪录！':''));set('total',pad(game.score));
    set('nLeek','×'+game.leeks);set('nCherry','×'+game.cherries);set('nPhones','×'+game.headsets);
    chime(won?[523,659,784,1047,1319]:timedOut?[659,784,1047]:[392,330,262,196,131],.095);
    announce(why+'，得分 '+game.score);sync();
  }
  function advance(){
    const s=game,head=s.body[0];s.dir=s.queue.shift()??s.dir;s.look=null;
    const [dx,dy]=dirs[s.dir],v=pos(head.x+dx,head.y+dy);
    if(v.x<0||v.y<0||v.x>=cols||v.y>=rows){stop('撞到墙啦');return}
    const grow=same(v,s.leek);
    // A departing tail is free on the same tick.
    if(s.body.some((p,i)=>(grow||i<s.body.length-1)&&same(p,v))){stop('撞到自己啦');return}
    s.body.unshift(v);
    s.oldTail=grow?null:s.body.pop();
    s.moving=true;
    if(grow){
      s.leeks++;gain(10,v,aqua);chime([587,880],.05);
      s.leek=free([s.cherry,s.phones]);
      if(!s.leek){s.phones=null;s.cherry=null;s.leek=free()}
      if(!s.leek){stop('填满棋盘啦',true);return}
      if(s.leeks%5===0){
        s.cherry=free([s.leek,s.phones]);s.cherryLeft=6;
        if(s.leeks%10===0&&!s.phones)s.phones=free([s.leek,s.cherry]);
        if(!s.noteTime)notice(s.leeks%10===0?'耳机出现 · 得分翻倍':'樱桃出现 · 限时 6 秒');
      }
    }else if(same(v,s.cherry)){
      s.cherries++;s.cherry=null;s.cherryLeft=0;s.happy=.46;gain(30,v,pink);
      chime([784,988,1175],.07);
    }else if(same(v,s.phones)){
      s.headsets++;s.phones=null;s.power=8;s.beat=0;s.beatTime=0;s.star=.62;
      burst(v,aqua);s.noteTime=0;announce('音乐模式，八秒双倍得分');
    }
  }
  function pause(){
    if(scene==='running'||scene==='ready'){
      frozen=scene;scene='paused';game.queue=[];game.look=null;sync();announce('已暂停');
    }
  }
  function resume(){
    if(scene!=='paused')return;
    scene=frozen;sync();chirp(660);announce('继续游戏');
  }
  function update(dt){
    const s=game;
    if(scene==='ready'){
      const old=s.ready;s.ready-=dt;
      if(old>.74&&s.ready<=.74)chirp(587,.11);
      if(old>.38&&s.ready<=.38)chirp(880,.16);
      if(s.ready<=0){scene='running';announce('开始！')}
      return;
    }
    if(scene!=='running'&&scene!=='crash')return;
    if(scene==='crash'){
      tickEffects(dt);
      s.crash-=dt;
      if(s.crash<=0){scene='finish';sync()}
      return;
    }
    // Split a late frame at the original cell boundaries. Growth may change
    // the very next period, and timers picked up mid-frame start at that cell.
    while(dt>0&&scene==='running'){
      const period=speed(),slice=Math.min(dt,period-s.elapsed);
      tickEffects(slice);
      s.remaining-=slice;
      if(s.remaining<=1e-7){s.remaining=0;stop('时间到');return}
      tickBonuses(slice);
      dt-=slice;s.elapsed+=slice;
      if(s.elapsed+1e-9<period)break;
      s.elapsed=0;
      advance();
    }
  }
  function tickEffects(dt){
    const s=game;
    s.clock+=dt;
    for(const bit of s.particles){bit.life-=dt;bit.x+=bit.vx*dt;bit.y+=bit.vy*dt}
    if(s.particles.length)s.particles=s.particles.filter(b=>b.life>0);
  }
  function tickBonuses(dt){
    const s=game;
    for(const k of ['ate','happy','star','noteTime','power','cherryLeft'])s[k]=Math.max(0,s[k]-dt);
    if(s.cherryLeft===0)s.cherry=null;
    if(s.power>0){
      s.beatTime-=dt;
      if(s.beatTime<=0){beat();s.beatTime+=.125}
    }
  }
  const keys={ArrowRight:0,KeyD:0,ArrowDown:1,KeyS:1,ArrowLeft:2,KeyA:2,ArrowUp:3,KeyW:3};

  function createArt() {
    const {g,rect,span,box,oval,dotStar,sprite,pigments,txt,banner,makeLayer,seed,line,poly,spiral}=pixels(screen);
    const big={
    L:['1100000','1100000','1100000','1100000','1100000','1100000','1111111','1111111'],
    E:['1111111','1111111','1100000','1111110','1111110','1100000','1111111','1111111'],
    K:['1100011','1100111','1101110','1111100','1111100','1101110','1100111','1100011'],
    O:['0111110','1111111','1100011','1100011','1100011','1100011','1111111','0111110'],
    P:['1111110','1111111','1100011','1100011','1111111','1111110','1100000','1100000']};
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
      for(let n=0;n<4;n++)span(27+n*32,y+2,4,pal[0]);
    }
    const night=makeLayer(c=>{
      const rng=seed(7751),R=n=>Math.floor(n*rng());
      const sky=c.createLinearGradient(0,0,0,170);
      ['#121335','#241c55','#473180','#884996','#f5819e'].forEach((v,i)=>sky.addColorStop(i/4,v));
      rect(0,0,W,H,sky,c);
      for(let i=0;i<230;i++)rect(R(W),R(118),1,1,['#7771bd','#645399','#be84c9','#a5a1e4'][R(4)],c);
      for(let j=0;j<2;j++)for(let i=0;i<18;i++){
        const x=R(W),y=81+R(54),l=7+R(31);
        rect(x,y,l,1,j?'#e98abc66':'#c16fbd55',c);
        rect(x+6,y-2,l*.4,2,'#d17dcd33',c);
      }
      for(let row=0;row<3;row++){
        let x=-3;
        while(x<W){
          const w=8+R(20),h=16+R(52-row*5),y=178-h+row*9;
          const col=['#633a7f','#38275f','#1a1841'][row],edge=['#ae5f9b','#7a4490','#3d3067'][row];
          if(R(4)===2){
            rect(x+3,y-4,w-6,6,col,c);rect(x+5,y-13,1,13,col,c);rect(x+5,y-14,1,1,pink,c);
          }
          rect(x,y,w,h,col,c);rect(x,y,w,1,edge,c);rect(x,y,1,h,edge,c);
          for(let j=y+4;j<178;j+=5)for(let i=x+3;i<x+w-2;i+=4)if(R(3)>0)rect(i,j,2,2,R(5)?edge:['#e07caf','#fdad93','#6bbaca'][R(3)],c);
          x+=w+R(3);
        }
      }
      rect(0,172,W,40,'#13132e',c);rect(0,172,W,1,'#d973a2',c);
      rect(0,174,W,16,'#3c336c',c);
      for(let i=0;i<3;i++){
        rect(0,[174,177,183][i],W,1,'#7358a5',c);
        for(let j=-3;j<18;j++)rect(20*j-i*(8-j)*2,[174,177,183][i],1,8,'#6b5195',c);
      }
      rect(0,190,W,22,'#171535',c);rect(0,190,W,1,'#6a558c',c);
    });
    const letterLayer=makeLayer(c=>{
      g.clearRect(0,0,W,H);
      logo('LEEK',39,['#ffffff','#fff9e5','#ffe6bb','#f2a373']);
      logo('LOOP',78,['#ebfff2','#92ffe0','#43eed4','#25b9c0']);
      c.drawImage(screen,0,0);
      const im=c.getImageData(0,0,W,H);
      for(let i=0;i<im.data.length;i+=4)if(!(im.data[i]+im.data[i+1]+im.data[i+2]))im.data[i+3]=0;
      c.putImageData(im,0,0);
    });
    function twinkle(t){
      const stars=[[12,32,3],[114,22,2],[160,28,3],[177,15,1],[206,33,3],[318,92,2],[295,111,3],[150,98,2],[105,121,2],[24,125,1],[155,167,4],[305,48,2],[185,112,3],[134,64,2]];
      stars.forEach(([x,y,r],i)=>{
        const f=sin(i*5+2.9*t);
        dotStar(x,y,Math.max(0,r+round(f)),i%3?butter:aqua);
      });
    }
    function musicNote(x,y,scale,color){
      sprite(g,['...xxxx','...x..x','...xxxx','...x..x','.xxx.xx','xxxxxxx','.xx..x.'],{x:color},x,y,scale);
    }
    const portrait=image('portrait');
    function puff(x,y,t){
      const r=round(2+t*4);g.globalAlpha=1-t*t;
      oval(x,y-r,r-1,r,'#cffaf4');oval(x-r,y,r,r-1,'#e0ebfa');oval(x+r,y,r,r-1,'#bbd6ef');
      rect(x-r,y,2*r,r,'#bbd6ef');g.globalAlpha=1;
    }
    function hero(t,dazed,won){
      const bob=reduced?0:round(1.5*sin(t*3));
      oval(236,180,68,4,'#22143e');
      g.save();g.translate(162,34);
      // Keep the coils and the tip of the tail planted as the head bobs.
      if(!bob)g.drawImage(portrait,0,0);
      else{
        g.drawImage(portrait,0,79,152,72,0,79,152,72);
        g.drawImage(portrait,0,69,39,10,0,69,39,10);
        if(bob<0)g.drawImage(portrait,54,79,45,1,54,79+bob,45,-bob);
        g.drawImage(portrait,0,0,152,69,0,bob,152,69);
        g.drawImage(portrait,39,69,113,10,39,69+bob,113,10);
      }
      g.translate(0,bob);
      for(const x of [63,90]){
        if(dazed)spiral(x,48,t);
        else if(won||(!reduced&&t%3.72>3.55)){
          g.drawImage(portrait,x-5,32,11,9,x-5,43,11,9);
          if(won)dotStar(x,48,6,'#472565');
          else{rect(x-4,48,9,2,'#552022');span(x-2,47,5,'#552022')}
        }
      }
      if(dazed){
        g.drawImage(portrait,65,63,23,6,65,56,23,6);
        for(let i=0;i<17;i++)rect(68+i,58+round(1.5*sin(i)),2,2,'#552022');
        for(let i=0;i<3;i++){
          const f=(t*.88+i/3)%1,a=t*3+i*2*pi/3;
          if(!reduced)puff(128+round(11*f+sin(f*7)*4),30-round(f*25),f);
          dotStar(74+30*cos(a),-4+5*sin(a),3,sun);
        }
      }
      g.restore();
    }
    function titleWorld(t,finish,won){
      const timedOut=finish&&game.remaining===0;
      g.drawImage(night,0,0);twinkle(t);
      for(let j=0;j<5;j++){
        const n=round(6+4*sin(5*t+j*2));rect(11+j*3,16-(n>>1),2,n,j===4?pink:aqua);
      }
      txt('MIKU ARCADE',31,13,1,'#e1dcff',1);
      if(!finish){
        g.drawImage(letterLayer,0,0);
        for(const x of [43,126]){
          dotStar(x,135,3,sun);span(x<70?28:132,135,9,'#ffc26f');
        }
        const lift=round(3*sin(t*2.4));
        item(g,'leek',157,55+lift,2);dotStar(155,59+lift,3,butter);dotStar(187,78+lift,2,sun);
        musicNote(286,53-lift,2,pink);musicNote(191,35+lift,1,aqua);
        dotStar(30,43,4,butter);dotStar(138,89,3,butter);
      }else{
        banner(won?'CLEAR!':timedOut?'TIME':'GAME',84,36,3,butter);
        if(!won)banner(timedOut?'UP!':'OVER',84,60,3,timedOut?sun:pink);
        if(won)banner('YOU WIN',84,63,2,aqua);
        box(24,87,121,59,2,'#1c143fe3');
        span(28,87,113,'#7a549b');span(28,145,113,'#654488');
      }
      hero(t,finish&&!won&&!timedOut,won);
      box(26,154,117,32,3,ink);
    }
    const bar=$('.ll-power'),track=$('.ll-track'),fill=$('.ll-power i');
    function hud(){
      const s=game;
      const seconds=Math.ceil(s.remaining-1e-7);
      set('remaining',clockText(seconds));fields.remaining[0].toggleAttribute('data-low',seconds<=10);
      set('score',pad(s.score));set('best',pad(Math.max(best(),s.score)));
      const powered=s.power>0;
      bar.hidden=!powered;track.hidden=powered;
      if(powered){
        fill.style.transform='scaleX('+(s.power/8)+')';
        set('time',(Math.ceil(s.power*10)/10).toFixed(1)+'s');
      }else{
        set('level','LV.'+pad(level(),2));set('count','大葱 × '+s.leeks);
        const msg=s.noteTime?s.notice:s.cherry?'樱桃还剩 '+Math.ceil(s.cherryLeft)+' 秒':s.score>s.target?'领先 Miku '+(s.score-s.target)+' 分':'再得 '+(s.target-s.score+10)+' 分超过 Miku';
        set('news',msg);fields.news[0].toggleAttribute('data-hot',s.noteTime>0);
      }
    }
    const board=makeLayer(c=>{
      rect(0,0,W,H,'#171538',c);rect(1,25,326,166,'#544989',c);rect(2,26,324,164,'#2691a2',c);
      rect(3,27,322,162,'#10122b',c);
      for(let i=0;i<cols;i++)for(let j=0;j<rows;j++){
        const x=x0+i*16,y=y0+j*16;
        rect(x,y,16,16,'#242449',c);
        rect(x+1,y+1,15,15,(i+j)%2?'#171933':'#181b37',c);
        rect(x,y,1,1,'#383662',c);
      }
      for(const x of [2,314])for(const y of [26,189]){
        rect(x,y,12,1,aqua,c);rect(x===2?x:x+11,y===26?y:y-10,1,11,aqua,c);
      }
    });
    function tile(rows,palette){
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=cell;
      sprite(canvas.getContext('2d'),rows,palette);
      return canvas;
    }
    // Skin is 14 pixels wide mid-segment and tapers to 12 pixels at each seam.
    // Cache both palettes so a growing snake only needs one blit per body cell.
    function bandTiles(lit){
      const colors={
        k:ink,d:lit?'#337792':'#116877',c:lit?'#5bd2dc':'#0f9e9c',
        t:lit?'#aafbea':'#39c5bb',a:lit?'#fff7bc':'#76f1ce',l:lit?'#ffffeb':'#b5ffdc'
      };
      function band(cornerX,cornerY){
        const rows=[];
        for(let j=0;j<cell;j++){
          let row='';
          for(let i=0;i<cell;i++){
            const x=i+.5,y=j+.5;
            let offset,litSide,along;
            if(cornerX==null){
              offset=(cornerY===0?y:x)-cell/2;
              litSide=offset<0;
              along=(cornerY===0?x:y)/cell;
            }else{
              const dx=x-cornerX,dy=y-cornerY;
              offset=Math.hypot(dx,dy)-cell/2;
              litSide=(dx+dy)*offset<0;
              // Use distance to the nearer join so inner and outer edges taper together.
              along=Math.min(Math.abs(dx),Math.abs(dy))/cell;
            }
            // Follow the arc through turns so the narrowing stays at the two ends.
            const inset=cos(pi*along)**4;
            const d=Math.abs(offset)+inset;
            const px=d>=8?'.':d>=7?'k':d>=6?'d':d>=4&&litSide?'a':d>=5&&!litSide?'c':'t';
            row+=px;
          }
          rows.push(row);
        }
        return tile(rows,colors);
      }
      return {
        horizontal:band(null,0),vertical:band(null,1),
        bends:[band(0,0),band(cell,0),band(0,cell),band(cell,cell)],
        tail:tile([
          '.kdtaattttttcdk.',
          '.kdtaattttttcdk.',
          'kdtaattttttttcdk',
          'kdtaattttttttcdk',
          '.kdtaattttttcdk.',
          '.kdtaattttttcdk.',
          '.kdtaattttttcdk.',
          '..kdtaattttcdk..',
          '..kdtaattttcdk..',
          '...kdtatttcdk...',
          '...kdtatttcdk...',
          '....kdtttcdk....',
          '.....kdtcdk.....',
          '......kddk......',
          '.......kk.......',
          '................'
        ],colors)
      };
    }
    const bands=[bandTiles(false),bandTiles(true)];
    // The unrotated top view faces up. Headphones sit across the back of the head.
    const crown=tile([
      '......kkkk......',
      '....kkwwwwkk....',
      '...kwwttttwwk...',
      '..ktttdttdtttk..',
      '.kttttttttttttk.',
      '.kteeetttteeetk.',
      '.ktewettltewetk.',
      '.kteeetaateeetk.',
      '.ktppttttttpptk.',
      'kkkppttttttppkkk',
      'kskttttttttttksk',
      'kpkdkkkkkkkkdkpk',
      'kpkkggggggggkkpk',
      'kskdkkkkkkkkdksk',
      '.kkkdttttttdkkk.',
      '....kddddddk....'
    ],{k:ink,g:'#595383',s:aqua,p:'#ff819f',w:'#fff8e5',e:'#381935',d:'#12677b',t:'#39c5bb',a:'#75efd5',l:'#baffef'});
    // All positions are on the last committed path. The head travels from
    // body[1] to body[0]; only the departing tail cell has to be retained.
    function body(t,back){
      const {body:snake,power,oldTail}=game;
      const pulse=Math.floor(t*13);
      const last=snake.length-1,behind=back?oldTail:null;
      for(let i=1;i<snake.length;i++){
        const p=snake[i],prev=snake[i-1],next=snake[i+1]??behind;
        if(!next)break;
        const lit=power>0&&(i+pulse)%6<2;
        const tiles=bands[Number(lit)];
        let part;
        if(prev.y===next.y)part=tiles.horizontal;
        else if(prev.x===next.x)part=tiles.vertical;
        else{
          const right=prev.x>p.x||next.x>p.x;
          const down=prev.y>p.y||next.y>p.y;
          part=tiles.bends[Number(right)+2*Number(down)];
        }
        // Keep bends anchored. Clip the two end tiles at the sliding sprites
        // so the square underneath never shows through their transparent edges.
        if(back&&(i===1||i===last)){
          const end=i===1?prev:next;
          let trim=i===1?back:cell-back;
          // At a bend the adjoining segment meets the side of the sprite.
          if(prev.y!==next.y&&prev.x!==next.x)trim=Math.min(trim,cell/2-2);
          const x=end.x<p.x?trim:0,y=end.y<p.y?trim:0;
          const w=end.x===p.x?cell:cell-trim,h=end.y===p.y?cell:cell-trim;
          if(w&&h)g.drawImage(part,x,y,w,h,cx(p)-8+x,cy(p)-8+y,w,h);
        }else g.drawImage(part,cx(p)-8,cy(p)-8);
      }
      // Slide markings and seams along adjoining grid edges, never diagonally.
      for(let i=1;i<snake.length;i++){
        const p=snake[i],q=snake[i-1],next=snake[i+1]??behind;
        let dx=q.x-p.x,dy=q.y-p.y;
        if(i===1){
          // Continue the neck under the headphones, even on a blocked turn.
          g.save();g.transform(-dy,dx,-dx,-dy,cx(q)-back*dx,cy(q)-back*dy);
          rect(-7,4,14,4,ink);rect(-6,4,12,4,'#116877');
          g.restore();
        }
        if(i===last){
          // On growth there is no departing cell; leave the tail planted.
          const tx=behind?p.x-behind.x:dx,ty=behind?p.y-behind.y:dy;
          const x=cx(p)-(behind?back*tx:0),y=cy(p)-(behind?back*ty:0);
          const tiles=bands[Number(power>0&&(last+pulse)%6<2)];
          // Rotate the tip only as it reaches the elbow. Keep its star pixel-aligned.
          const turn=back<cell/2?tx*dy-ty*dx:0;
          g.save();g.transform(-ty,tx,-tx,-ty,x,y);
          if(turn){g.save();g.rotate(turn*pi*(.5-back/cell))}
          g.drawImage(tiles.tail,-8,-8);
          if(turn)g.restore();
          dotStar(0,-1,2,butter);g.restore();
        }else{
          const x=cx(p)+back*(next.x-p.x),y=cy(p)+back*(next.y-p.y);
          if(power&&i%3===0)dotStar(x,y,2,butter);
          else rect(x+1,y+1,2,2,power&&(i+pulse)%6<2?'#85d8d5':'#1da8aa');
        }
        const offset=next?8-back:8;
        if(offset<0){dx=p.x-next.x;dy=p.y-next.y}
        g.save();g.transform(dx,dy,-dy,dx,cx(p)+offset*dx,cy(p)+offset*dy);
        const seam=power?'#227d91':'#127d80';
        rect(-1,-3,1,6,seam);rect(0,-5,1,2,seam);rect(0,3,1,2,seam);
        g.restore();
      }
    }
    function head(t,back){
      const s=game,[dx,dy]=dirs[s.look??s.dir];
      const x=cx(s.body[0])-back*dirs[s.dir][0],y=cy(s.body[0])-back*dirs[s.dir][1];
      const crash=scene==='crash'&&!s.won;
      g.save();
      // Exact quarter turns keep the 16 x 16 sprite aligned to the pixel grid.
      g.transform(-dy,dx,-dx,-dy,x,y);
      g.drawImage(crown,-8,-8);
      if(s.power)span(-3,4,6,aqua);
      for(const u of [-4,3]){
        if(crash){
          oval(u,-2,3,3,butter);
          for(let f=0;f<30;f++){
            const angle=f*.36+t*9;
            rect(u+cos(angle)*f*.087,-2+sin(angle)*f*.087,1,1,ink);
          }
        }else if(s.star>0||s.happy>0){
          rect(u-1,-3,3,3,'#39c5bb');
          if(s.star>0)dotStar(u,-2,2,sun);
          else{span(u-1,-2,3,ink);span(u,-1,1,ink)}
        }
      }
      if(s.ate>0&&!crash){
        box(-3,-8,6,3,1,'#552022');span(-2,-7,4,pink);
      }else if(!crash&&!reduced&&t%1.35<.32){
        rect(-1,-10,2,3,pink);span(-2,-11,1,pink);span(1,-11,1,pink);
      }
      g.restore();
      if(crash){
        const d=s.body[0].y<2?1:-1;
        for(let i=0;i<3;i++){
          const f=(t*1.6+i*.34)%1;
          if(!reduced)puff(x+round(sin(5*f)*5),y+d*(11+round(15*f)),f);
          dotStar(x+11*cos(6*t+i*2.1),y+10*sin(6*t+i*2.1),2,sun);
        }
      }
    }
    function food(id,v,t,blink=false){
      if(!v)return;
      const x=cx(v),y=cy(v);
      if(blink&&Math.floor(t*7)%2)g.globalAlpha=.55;
      if(id!=='leek')oval(x,y,8,7,id==='cherry'?'#63254a':'#20496c');
      const f=sin(t*5);
      item(g,id,x-8,y-8+(id==='leek'?0:round(f)));
      if(f>.18)dotStar(x-5,y-5,1,id==='cherry'?pink:butter);
      g.globalAlpha=1;
    }
    function gameFrame(){
      const s=game,t=s.clock;g.drawImage(board,0,0);g.save();
      if(s.crash>.91&&!reduced&&!s.won)g.translate(round(sin(t*90)*1.7),0);
      if(s.power){
        const color=sin(t*14)>0?pink:aqua;
        for(let i=0;i<81;i++){
          const h=1+round(3*(.5+.5*sin(i*.83+12*t)));
          rect(i*4+2,25,3,h,color);rect(i*4+2,191-h,3,h,color);
        }
      }
      food('leek',s.leek,t);food('cherry',s.cherry,t,s.cherryLeft<=2);food('phones',s.phones,t);
      // Draw from the same fraction of a cell that drives the next move.
      const back=s.moving?round(cell*(1-s.elapsed/speed())):0;
      body(t,back);head(t,back);
      g.beginPath();g.rect(x0,y0,cols*cell,rows*cell);g.clip();
      for(const v of s.particles){
        g.globalAlpha=Math.min(1,v.life*6);
        if(v.amount)txt('+'+v.amount,v.x-9,v.y,1,v.color,1);
        else if(v.note)musicNote(Math.min(W-13,v.x),Math.max(y0,v.y),1,aqua);
        else rect(v.x,v.y,v.life>.24?2:1,2,v.color);
      }
      g.restore();
      if(scene==='ready')banner(s.ready>.38?'READY':'GO!',164,67,2,s.ready>.38?butter:aqua);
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
        case 'pause':pause();break;
        case 'resume':resume();break;
        case 'home':case 'exit':switchTo('home');chirp(393);break;
      }
    }
    for(const btn of all('[data-act]'))btn.addEventListener('click',()=>action(btn.dataset.act));
    for(const btn of all('[data-dir]')){
      btn.addEventListener('pointerdown',ev=>{ev.preventDefault();queue(Number(btn.dataset.dir))});
      btn.addEventListener('click',ev=>{if(ev.detail===0)queue(Number(btn.dataset.dir))});
    }
    window.addEventListener('keydown',ev=>{
      if(ev.ctrlKey||ev.altKey||ev.metaKey||ev.isComposing)return;
      const k=ev.code;
      if(modal){if(k==='Escape'){ev.preventDefault();action('close')}return}
      if(k in keys&&active()){
        ev.preventDefault();if(!ev.repeat)queue(keys[k]);return;
      }
      if(k==='Escape'&&scene!=='home'){
        ev.preventDefault();if(ev.repeat)return;
        if(scene==='finish')action('home');else if(scene==='paused')action('resume');else pause();
      }
      if(!['Enter','NumpadEnter','Space'].includes(k))return;
      if(ev.target.closest?.('button')&&(!active()||k!=='Space'))return;
      ev.preventDefault();if(ev.repeat)return;
      if(scene==='home'||scene==='finish')action('start');
      else if(scene==='paused')action('resume');
      else if(k==='Space')pause();
    });
    let pointer=null;
    function drag(e){
      if(!pointer||pointer.id!==e.pointerId)return;
      const dx=e.clientX-pointer.x,dy=e.clientY-pointer.y;
      if(Math.max(Math.abs(dx),Math.abs(dy))<Math.max(10,screen.clientWidth*.026))return;
      const dir=Math.abs(dx)>Math.abs(dy)?(dx>0?0:2):(dy>0?1:3);
      queue(dir);pointer={id:e.pointerId,x:e.clientX,y:e.clientY,moved:true};
    }
    screen.addEventListener('pointerdown',e=>{
      if(!e.isPrimary||e.button!==0||!['running','ready'].includes(scene))return;
      screen.setPointerCapture(e.pointerId);pointer={id:e.pointerId,x:e.clientX,y:e.clientY,moved:false};
    });
    screen.addEventListener('pointermove',drag);
    screen.addEventListener('pointerup',e=>{
      if(!pointer||pointer.id!==e.pointerId)return;
      drag(e);
      if(!pointer.moved&&game){
        const b=screen.getBoundingClientRect(),p=game.body[0];
        const x=(e.clientX-b.left)*W/b.width-cx(p),y=(e.clientY-b.top)*H/b.height-cy(p);
        if(game.dir%2===0&&Math.abs(y)>3)queue(y>0?1:3);
        else if(game.dir%2===1&&Math.abs(x)>3)queue(x>0?0:2);
      }
      pointer=null;
    });
    screen.addEventListener('pointercancel',()=>{pointer=null});
    function suspend(){pointer=null;pause()}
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
        update(Math.max(0,dt*.001));
      }
      if(active())artwork.gameFrame();
      else artwork.titleWorld(reduced?1:now*.001,scene==='finish',game?.won);
    }
    sync();artwork.titleWorld(1,false,false);requestAnimationFrame(frame);
  }

  function render(time) {
    if (!artwork) return;
    if (active()) artwork.gameFrame();
    else artwork.titleWorld(reduced?1:time,scene==='finish',game?.won);
  }
  function input(code) {
    if(code in keys)queue(keys[code]);
  }
  function snapshot(detail = true) {
    const state={id:'leek-loop',mode:modal||scene,origin:'top left, right +x, down +y',score:game?.score??0,best:best(),rival:rival()};
    if(!game)return state;
    const s=game;
    return {...state,level:level(),remaining:clockText(Math.ceil(s.remaining-1e-7)),leeks:s.leeks,power:s.power,notice:s.noteTime?s.notice:'',
      player:s.body[0],body:s.body,dir:s.dir,leek:s.leek,cherry:s.cherry,phones:s.phones,grid:'20x10 cells'};
  }
  function syncScores(){
    const s=game;
    if(!s)return;
    s.best=best();s.target=rival();s.passed=s.score>s.target;
    if(!s.passed&&s.notice===leadNotice){s.notice='';s.noteTime=0}
  }
  function restore({mode,game:s}){
    const cellOK=p=>p&&Number.isInteger(p.x)&&p.x>=0&&p.x<cols&&Number.isInteger(p.y)&&p.y>=0&&p.y<rows;
    const dirOK=d=>Number.isInteger(d)&&d>=0&&d<dirs.length;
    if(!['ready','running'].includes(mode)||!Array.isArray(s.body)||!s.body.length||s.body.length>cols*rows||
      !s.body.every(cellOK)||!cellOK(s.leek)||![s.oldTail,s.cherry,s.phones].every(p=>p==null||cellOK(p))||
      !dirOK(s.dir)||!dirOK(s.look??s.dir)||!Array.isArray(s.queue)||s.queue.length>2||!s.queue.every(dirOK)||
      !Number.isInteger(s.leeks)||s.leeks<0||!Number.isInteger(s.beat)||s.beat<0||
      ![s.elapsed,s.remaining,s.ready,s.clock,s.power,s.beatTime,s.cherryLeft].every(Number.isFinite)||
      s.elapsed<0||s.elapsed>stepMs[0]/1000||s.remaining<=0||s.remaining>roundSeconds||
      !Array.isArray(s.particles)||!s.particles.every(p=>p&&[p.x,p.y,p.vx,p.vy,p.life].every(Number.isFinite)&&
        (p.amount===undefined||Number.isFinite(p.amount))))return false;
    game=s;frozen=mode;scene='paused';return true;
  }
  return {mount,render,snapshot,active,begin,pause,resume,update,input,restore,syncScores,
    checkpoint:()=>({mode:scene==='paused'?frozen:scene,game}),
    finishNow(){scene='finish'},
    mode:()=>scene,score:()=>game?.score??0,resetClock:()=>{last=performance.now()}};
});
