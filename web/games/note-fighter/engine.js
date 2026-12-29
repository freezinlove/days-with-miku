// The Silent Music Box: Piano Street, Clockwork Atelier, Wind Chime Tower Neon City and Star Theatre. 120 Hz simulation, in logical pixels.
'use strict';
export const PianoGame = (() => {
  const DT=1/120, G=1022, FLOOR=178, CEILING=-4; // Leave a full 46 + 36 px above the highest key.
  const limit=(v,l,h)=>Math.max(l,Math.min(v,h)), dir=x=>x<0?-1:1;
  const toward=(x,target,step)=>x+limit(target-x,-step,step);
  const pack=(n,...leaders)=>[...leaders,...Array(n-leaders.length).fill('blob')];
  const rooms=[null,
    {name:'糖果琴键路',platforms:[{x:54,y:144,w:72},{x:207,y:144,w:72},{x:136,y:110,w:64}],
      waves:[pack(5),pack(7),pack(9)]},
    {name:'小号桥',platforms:[{x:246,y:144,w:72},{x:23,y:144,w:64},{x:102,y:110,w:64},{x:176,y:80,w:56}],
      waves:[pack(6,'horn'),pack(9,'horn'),pack(11,'horn','horn')]},
    {name:'军鼓广场',platforms:[{x:116,y:146,w:96},{x:36,y:114,w:64},{x:228,y:114,w:64},{x:132,y:82,w:64}],
      waves:[pack(7,'guard'),pack(10,'guard','guard'),pack(12,'guard','horn','horn')]},
    {name:'军鼓骑士',boss:'knight',platforms:[{x:14,y:142,w:60},{x:254,y:142,w:60},{x:117,y:110,w:94}],waves:[['knight']]},
    // Keep the horde cadence of Piano Street, with a new lead instrument in each room.
    {name:'齿轮传动室',platforms:[{x:26,y:146,w:72},{x:109,y:114,w:68},{x:191,y:82,w:72},{x:238,y:146,w:70}],
      waves:[pack(6,'bass'),pack(8,'bass'),pack(10,'guard','bass')],
      tips:['双槌举起时跳上齿轮台','从台上按 S + J 重砸低音鼓','用第三击破盾，抢先打断鼓槌']},
    {name:'悬钟检修台',platforms:[{x:12,y:144,w:80},{x:236,y:144,w:80},{x:57,y:109,w:64},{x:207,y:109,w:64}],
      waves:[pack(6,'bat'),pack(9,'bat','bat'),pack(11,'guard','horn','bat')],
      tips:['铃铛蝠收翅后，离开落点','贴地时挥击，也能跳起追击','把小号手的音符打回去']},
    {name:'巨型发条核心',valley:true,platforms:[{x:0,y:146,w:80,solid:true},{x:248,y:146,w:80,solid:true},
        {x:124,y:114,w:80},{x:24,y:82,w:64},{x:240,y:82,w:64}],
      waves:[pack(7,'tempo'),pack(10,'guard','horn','tempo'),pack(12,'duet')],
      tips:['击倒节拍鼓手，解除全队加速','跳过护盾，从背后打断指挥','双管小号会重新瞄准第二发']},
    {name:'发条指挥家',boss:'conductor',platforms:[{x:18,y:145,w:66},{x:106,y:114,w:63},
        {x:187,y:83,w:58},{x:250,y:144,w:62}],waves:[['conductor']],
      tips:['连续鼓点，跳上铜台躲地波']},
    {name:'云阶入口',pace:1.04,startHigh:true,
      platforms:[{x:9,y:82,w:80},{x:86,y:114,w:72},{x:159,y:146,w:74},{x:247,y:114,w:70}],
      waves:[pack(6,'bat','bat'),pack(8,'bat','horn'),pack(10,'bass','bat','bat')],
      tips:['从云阶按 S + W 下穿，再接重砸','借音符打落铃铛蝠','先跳过地波，再让开红色落点']},
    {name:'风铃连廊',pace:1.08,
      platforms:[{x:9,y:145,w:80},{x:124,y:112,w:80},{x:239,y:145,w:80},{x:51,y:81,w:64},{x:213,y:81,w:64}],
      waves:[pack(7,'guard','horn'),pack(10,'horn','bat','bat'),pack(12,'guard','tempo','bat')],
      tips:['把号手的音符打回盾兵身上','俯冲落点锁定后再换层','盾兵在前，绕背打断鼓手']},
    {name:'钟摆长桥',pace:1.12,
      platforms:[{x:18,y:143,w:94},{x:216,y:143,w:94},{x:48,y:109,w:68},{x:212,y:109,w:68}],
      waves:[pack(8,'duet'),pack(11,'bass','bat'),pack(13,'guard','duet','bat')],
      tips:['留意第二发，别急着向前冲','看鼓槌起跳，等铃铛蝠俯冲','借弹拆盾，跳斩拦截俯冲']},
    {name:'风琴猫头鹰',boss:'owl',
      platforms:[{x:18,y:144,w:74},{x:128,y:120,w:72},{x:236,y:140,w:74}],
      waves:[['owl']],tips:['跃上侧台躲俯冲，跳斩两次可击落']},
    {name:'黑胶天桥',pace:1.13,
      platforms:[{x:12,y:144,w:84},{x:110,y:111,w:77},{x:208,y:144,w:103},{x:229,y:81,w:76}],
      waves:[pack(7,'guard','blob','bat'),pack(9,'duet','horn','blob'),pack(11,'bass','bat','guard')],
      tips:['绕过鼓盾，先截住俯冲','两侧轮流吹奏，反弹打开缺口','躲过地波，再留意铃铛蝠']},
    {name:'电音低谷',pace:1.16,valley:true,
      platforms:[{x:0,y:146,w:80,solid:true},{x:248,y:146,w:80,solid:true},{x:119,y:113,w:90},{x:30,y:82,w:63},{x:235,y:82,w:63}],
      waves:[pack(8,'tempo','blob','bat'),pack(11,'heavy','horn','blob'),pack(12,'duet','guard','bat')],
      tips:['击倒节拍鼓手，解除加速','重鼓连敲两下，站上侧台躲避','打回双管音符，留心俯冲']},
    {name:'双频舞池',pace:1.19,
      platforms:[{x:18,y:143,w:96},{x:214,y:143,w:96},{x:70,y:107,w:64},{x:194,y:107,w:64}],
      waves:[pack(9,'horn','bat','guard'),pack(12,'duet','blob','blob'),pack(14,'tempo','guard','duet')],
      tips:['两侧夹击，先截住一边','双管会重新瞄准，挥两次葱','绕到盾后，打断节拍鼓手']},
    {name:'双子 DJ',boss:'twins',
      platforms:[{x:38,y:141,w:87},{x:203,y:141,w:87}],
      waves:[['vinyl','speaker']],tips:['黑胶会折返，看准蓝线换层']},
    {name:'幕后走廊',pace:1.18,startHigh:true,
      platforms:[{x:8,y:82,w:76},{x:86,y:114,w:74},{x:167,y:146,w:78},{x:249,y:114,w:69}],
      waves:[pack(8,'guard','guard','horn'),pack(10,'bass','bat','bat'),pack(12,'duet','guard','blob','blob')],
      tips:['穿台到盾后，打回号手的音符','跳过鼓波，等两只铃铛蝠依次俯冲','绕盾切后排，I 旋风解围']},
    {name:'星光升降台',pace:1.22,
      platforms:[{x:15,y:145,w:90},{x:124,y:111,w:80},{x:223,y:145,w:90},{x:44,y:81,w:66},{x:218,y:81,w:66}],
      waves:[pack(9,'tempo','bat','bat'),pack(11,'heavy','horn','blob'),pack(14,'tempo','guard','duet')],
      tips:['打断节拍鼓手，让俯冲慢下来','重鼓连敲两次，留在台上接音符','鼓盾护住双管，先切另一侧']},
    {name:'最后的演出',pace:1.26,
      platforms:[{x:10,y:145,w:91},{x:115,y:111,w:98},{x:227,y:145,w:91},{x:54,y:80,w:61},{x:213,y:80,w:61}],
      waves:[pack(10,'guard','bat','bat','horn'),pack(12,'heavy','blob','blob','guard'),
        pack(14,'tempo','duet','guard','bat'),pack(16,'heavy','duet','blob','blob')],
      tips:['四波连战   ·   借音符破盾','两侧留有落脚点，跳起躲双波','先打断加速，再处理夹击','最后一波   ·   重鼓和双管交替出招']},
    {name:'吞音鲸',boss:'whale',
      platforms:[{x:13,y:148,w:68},{x:94,y:118,w:60},{x:174,y:118,w:60},{x:247,y:148,w:68}],
      waves:[['whale']],tips:['迎着空心泡泡按 J，金音符亮时攻嘴部']}
  ];
  const chapters=['','琴键街','发条工坊','风铃钟塔','霓虹电音城','星灯剧场'];
  const units={
    blob:{hp:2,w:8,h:16,speed:32,pts:100},horn:{hp:3,w:9,h:25,speed:19,pts:100},
    guard:{hp:4,w:11,h:28,speed:22,pts:150},knight:{hp:24,w:20,h:53,speed:42,pts:1000},
    bass:{hp:5,w:13,h:27,speed:16,pts:150}, bat:{hp:2,w:9,h:17,speed:42,pts:100},
    tempo:{hp:4,w:10,h:29,speed:23,pts:150}, duet:{hp:5,w:10,h:27,speed:19,pts:250},
    conductor:{hp:32,w:17,h:48,speed:0,pts:1000},
    owl:{hp:38,w:18,h:39,speed:0,pts:1000},
    heavy:{hp:8,w:15,h:31,speed:16,pts:250},
    vinyl:{hp:24,w:15,h:34,speed:0,pts:0},speaker:{hp:24,w:15,h:34,speed:0,pts:0},
    // x,y are the vulnerable jaw's centre and lower edge, not the hull.
    whale:{hp:64,w:17,h:28,speed:0,pts:1000}
  };
  // The new two-handed swing settles low before the returning uppercut.
  // Windows start on the forward pass, never on the backswing.
  const rush={distance:38,time:.14,cooldown:.45,invFrom:.03,invTo:.11};
  const actions={
    slash: {time:.23,from:.135,to:.194,reach:34,power:1,push:3,keep:.65,stop:.025,next:'upper',hit:.143},
    upper: {time:.26,from:.109,to:.186,reach:36,power:1,push:4,keep:.5,stop:.030,next:'sweep',hit:.117},
    sweep: {time:.41,from:.14,to:.303,reach:42,back:30,power:2,push:27,keep:.2,stop:.055,breaks:true,hit:.15},
    wheel: {time:.36,advance:32,from:.077,to:.305,reach:30,back:14,power:2,push:15,keep:0,stop:.036,next:'upper',hit:.135},
    air:   {time:.255,from:.066,to:.215,reach:34,power:2,push:9,keep:.8,stop:.03,hit:.105},
    spin:  {time:1.08,keep:.85},summon:{time:.92,keep:0},sing:{time:.85,keep:0},
    smash: {time:1,keep:0},recover:{time:.24,keep:0},hurt:{time:.24,keep:0},
    parry: {time:.135,keep:.6,next:'upper'},perfect:{time:.145,keep:.75,next:'upper'},
    dash:{time:rush.time,keep:0},airDash:{time:rush.time,keep:0},
    launch:{time:.32,from:.068,to:.221,peak:56,reach:32,power:2,keep:.82,stop:.040,push:6},
    airRise:{time:.27,from:.080,to:.191,peak:52,reach:30,power:2,keep:1,stop:.035,push:5},
    orbit:{time:.32,from:.055,to:.262,advance:12,radius:32,power:2,keep:0,stop:.035,push:12}
  };
  // Movement carry and buffered actions for the aerial (B) controls.
  const agileKeep={slash:.85,upper:.75,sweep:.45,air:1,spin:1};
  const agileBuffers={jump:.15,dash:.15,spin:.18,summon:.18,sing:.18};
  const spinActive=.90;
  function canExit(a){
    if(!a)return true;
    if(a.id==='slash'||a.id==='upper')return a.hit.size>0||a.age>=actions[a.id].to;
    if(a.id==='air'||a.id==='sweep'||isRise(a.id)||a.id==='orbit')return a.age>=actions[a.id].to;
    if(a.id==='recover')return a.age>=.16; // leave the initial empty-slam landing intact
    return false
  }
  // The wheel clip travels one body length. Ease into the flip as the
  // leek comes down, then settle onto the ground without a second dash.
  const wheelTravel=age=>{
    const t=limit((age-.025)/(actions.wheel.time-.025),0,1);
    return actions.wheel.advance*t*t*(3-2*t);
  };
  const isHorn=e=>e.kind==='horn'||e.kind==='duet';
  const isDJ=e=>e.kind==='vinyl'||e.kind==='speaker';
  const isDrum=e=>e.kind==='bass'||e.kind==='heavy';
  const isBoss=e=>e.kind==='knight'||e.kind==='conductor'||e.kind==='owl'||isDJ(e)||e.kind==='whale';
  const attacking=new Set(['windup','pounce','bash','shoot','drum','dive','signal']);
  const melee=['slash','upper','sweep','air'];
  const isRise=id=>id==='launch'||id==='airRise';
  const isAerialHit=id=>id==='air'||isRise(id)||id==='orbit';
  const orbitTravel=age=>{
    const u=limit((age-.022)/.240,0,1);
    return actions.orbit.advance*u*u*(3-2*u)
  };
  const posOn=(p,x)=>x>=p.x-3&&x<=p.x+p.w+3;
  function state(e,name,span,attack=''){
    e.state=name;e.span=span;e.age=0;e.attack=attack;
  }
  function hero(){
    return {x:51,y:FLOOR,vx:0,vy:0,dir:1,hp:6,inv:0,ground:true,support:null,skip:null,coyote:0,
      act:null,next:'slash',comboTime:0,dash:0,dashCD:0,spinCD:0,summonCD:0,airUsed:false,plunged:false,
      airJump:false,boost:0,short:false,jumpTime:0,land:0,stop:0,moving:0,gait:0,runSpeed:0,
      blink:0,stagger:0,energy:0,damage:0,trail:[],rebound:0,drop:0};
  }
  // Shared score for both DJs. A single cue owns the dangerous objects.
  // The crossover switches lanes only inside the gap between the decks.
  function mixHeight(kind,x,second=false){
    const q=limit((x-145)/38,0,1);
    return 92+(second?49:86)*(kind==='vinyl'?q:1-q)
  }
  const duetScore=['disc','rush','cross','chord','leap','drop','pulse','cross'];
  const pulseScore=['disc','rush','cross','chord','leap','pulse','drop','cross'];
  const finaleScore=['disc','rush','cross','chord','drop','leap','pulse','cross'];
  const soloScore={vinyl:['chord','drop','disc'],speaker:['rush','leap','pulse']};
  const blueLead=new Set(['disc','chord','drop']);
  class Mixer {
    constructor(run){
      [this.blue,this.pink]=run.enemy;
      this.level=run.difficulty;
      this.second=false;
      this.blue.x=350;this.pink.x=-22;
      this.blue.y=this.pink.y=95;
      this.solo='';this.turn=0;this.move='';this.rate=1;this.marks=[];
      this.phase('spawn',1.02);
      this.to(this.blue,273,141);this.to(this.pink,55,FLOOR)
    }
    snapshot(){
      const {mode,age,span,move,solo,tx,ty,marks,rate}=this;
      return {mode,age,span,move,solo,tx,ty,rate,...(this.second?{second:true}:{}),marks:marks.map(m=>({...m}))}
    }
    get chordCount(){return (this.solo?4:3)+(this.level>=3?1:0)}
    get pair(){return [this.blue,this.pink].filter(e=>e.hp)}
    phase(mode,span){
      this.mode=mode;this.span=span;this.age=0;
      for(const e of this.pair){
        e.ox=e.x;e.oy=e.y;e.didHit=false;
        state(e,this.move==='cross'||this.lead===e||mode==='spawn'||mode==='recover'?mode:'mix',span,this.move)
      }
    }
    to(e,x,y){e.tx=x;e.ty=y;e.dir=dir(x-e.x)}
    fly(e,q,arc=0){
      e.x=e.ox+(e.tx-e.ox)*q;
      e.y=e.oy+(e.ty-e.oy)*q-4*q*(1-q)*arc
    }
    plan(r){
      const score=this.solo
        ?this.level>=6&&this.solo==='vinyl'?['chord','disc','drop']:soloScore[this.solo]
        :this.level>=8?finaleScore:this.level>=7?pulseScore:duetScore;
      const previous=this.move;
      this.move=score[this.turn++%score.length];this.second=false;
      const move=this.move,x=r.p.x;
      const relay=this.level>=2&&previous==='disc'&&move==='rush';
      const far=relay?328-this.blue.x:x<164?271:57;
      this.lead=blueLead.has(move)?this.blue:this.pink;
      const link=relay||(this.level>=6&&this.solo&&((previous==='rush'&&move==='leap')||(previous==='disc'&&move==='drop')))||
        (this.level>=7&&previous==='leap'&&move==='pulse')||(this.level>=8&&previous==='chord'&&move==='drop');
      this.phase('route',(link?.45:.72)/this.rate);
      for(const e of this.pair){
        if(move==='cross'){
          const end=e===this.blue?28:300;
          this.to(e,end,mixHeight(e.kind,end))
        }else if(e!==this.lead){
          // The other DJ keeps mixing on the opposite deck, in reach of a jump cut.
          this.to(e,move==='pulse'?far:328-far,94)
        }else if(move==='pulse'){
          // Decide the landing deck before the cue, then commit to it.
          const deck=r.platforms.find(l=>posOn(l,x)&&r.p.y<=l.y+4);
          this.to(e,limit(x+dir(e.x-x)*23,deck?deck.x+6:25,deck?deck.x+deck.w-6:303),deck?.y||FLOOR)
        }
        else{
          // Pick a lane on approach. The preview and the entire return pass
          // use that same height, even if the player changes decks mid-cue.
          const high=move==='chord'||move==='drop'||r.p.support?.y===141;
          this.to(e,far,high?141:FLOOR)
        }
      }
    }
    cue(r){
      const e=this.lead,p=r.p,m=this.move;
      this.phase('cue',({cross:1.24,drop:1.08,pulse:.86,leap:.68,rush:.84,disc:.84,chord:.72})[m]);
      this.tx=limit(p.x,21,307);this.ty=p.y-14;
      for(const dj of this.pair)dj.dir=dir(p.x-dj.x);
      if(m==='cross'){
        for(const dj of this.pair)dj.dir=dir(164-dj.x);
        r.hint(this.second?'第二次交叉   ·   回到地面':'交叉混音   ·   站上任一侧台',1.65);r.sound('mixCue');return
      }
      if(!this.solo){
        const backing=e===this.blue?this.pink:this.blue;
        // Backing DJ floats between the decks. The front voice alone attacks.
        backing.home=backing.x;backing.glide=0;
      }
      if(m==='rush'||m==='disc'){
        e.dir=dir(164-e.x);this.tx=e.dir>0?306:22;this.ty=e.y-15
      }
      if(m==='leap'){
        this.ty=r.platforms.find(l=>posOn(l,this.tx)&&p.y<=l.y+4)?.y||FLOOR
      }
      if(m==='pulse'){this.tx=e.x;this.ty=e.y}
      if(m==='drop'){
        // Lock columns once. No tracking or forced hit on a cornered player.
        const count=(this.solo?3:2)+(this.level>=5?1:0);
        const spacing=count===4?46:62;
        this.marks=Array.from({length:count},(_,i)=>({x:this.tx+dir(164-this.tx)*spacing*i,at:i*.34,fired:false}))
      }
      if(m==='chord')r.hint('空心音符   ·   迎着音符按 J',1.25);
      r.sound(e===this.blue?'vinylCue':'speakerCue')
    }
    launch(r){
      const e=this.lead,move=this.move;
      if(move==='disc'){
        const start=e.x,end=this.tx,out=1.18/this.rate;
        r.shots.push({kind:'vinyl',x:start,start,end,out,y:this.ty,vx:(end-start)/out,vy:0,team:0,age:0});
        r.sound('scratch');this.phase('scratch',out*2)
      }else if(move==='rush'){
        this.phase('rush',.83/this.rate);this.to(e,this.tx,e.y);r.sound('charge')
      }else if(move==='cross'){
        this.phase('cross',.88);r.sound('charge')
      }else if(move==='chord'){
        this.count=this.chordCount;this.fired=0;this.phase('chord',(this.count-1)*.52+.35)
      }else if(move==='leap'){
        this.phase('leap',.61/this.rate);this.to(e,this.tx,this.ty);r.sound('charge')
      }else if(move==='drop'){
        this.phase('drop',this.marks.at(-1).at+.31);this.strikes(r)
      }else if(move==='pulse')this.impact(r,51)
    }
    impact(r,radius){
      const e=this.pink,p=r.p;
      this.phase('impact',.32);r.sound('slam');r.shake=.13;
      r.burst('ground',e.x,e.y,'#ff8bd3',.31);
      if(Math.abs(e.x-p.x)<radius&&p.y>=e.y-24&&p.y<=e.y+4)r.hurt(e.x,dir(p.x-e.x))
    }
    strikes(r){
      for(const mark of this.marks){
        if(mark.fired||this.age<mark.at)continue;
        mark.fired=true;r.sound('zap');r.burst('ground',mark.x,FLOOR,'#80ecff',.23);
        if(Math.abs(r.p.x-mark.x)<16)r.hurt(mark.x,dir(r.p.x-mark.x))
      }
    }
    rest(span){
      const relay=this.level>=2&&!this.solo&&this.move==='disc';
      const afterRush=this.level>=6&&this.solo&&(this.move==='rush'||this.move==='disc');
      const afterLeap=this.level>=7&&this.move==='leap';
      this.phase('recover',(relay||afterRush||afterLeap?.16:span)*(this.solo?.8:1))
    }
    reset(r,only){
      r.shots.length=0;r.tipTime=0;
      this.stunned=false;this.returning=false;this.second=false;this.move='';this.marks=[];this.lead=null;
      if(only){
        this.solo=only.kind;this.rate=1.2;this.turn=0;
        const blueCue=this.level>=3?'蓝盘独奏！  留意第五发':'蓝盘独奏！  留意第四发';
        r.msg(only===this.blue?blueCue:'粉箱独奏！  小心折返冲锋',1.5);
        r.sound('solo')
      }
      this.phase('reset',.46);
      for(const e of this.pair)this.to(e,limit(e.x,22,306),FLOOR)
    }
    tick(r,dt){
      const pair=this.pair;
      if(!pair.length)return;
      if(!this.solo&&pair.length===1)this.reset(r,pair[0]);
      else if(this.stunned)this.reset(r);
      const p=r.p,e=this.lead;
      this.age+=dt;
      const q=limit(this.age/this.span,0,1),s=q*q*(3-2*q),done=q>=1-1e-7;
      if(pair.length===2&&this.move&&this.move!=='cross'&&this.mode!=='route'){
        const b=e===this.blue?this.pink:this.blue;
        b.glide+=dt;
        const drift=1-cos(b.glide*1.66);
        b.x=b.home+dir(164-b.home)*drift*86;
        b.y=94-19*sin(b.glide*1.66)**2;
        b.dir=dir(p.x-b.x)
      }
      switch(this.mode){
        case 'spawn':case 'route':case 'regroup':case 'reset':
          for(const dj of pair)this.fly(dj,s,this.mode==='route'?36:13);
          if(done){
            if(this.mode==='route')this.cue(r);
            else if(this.mode==='spawn')this.plan(r);
            else if(this.mode==='regroup'){this.rest(2.15);r.hint('双子靠拢！   I 旋风  /  L 开麦',1.24)}
            else this.rest(1.05)
          }
          break;
        case 'cue':case 'returnCue':if(done)this.launch(r);break;
        case 'cross':case 'rush':{
          const cross=this.mode==='cross';
          for(const dj of pair){
            if(!cross&&dj!==e)continue;
            if(cross){
              dj.x=dj.ox+(328-2*dj.ox)*q;dj.y=mixHeight(dj.kind,dj.x,this.second)
            }else this.fly(dj,q);
            if(!dj.didHit&&Math.abs(dj.x-p.x)<17&&p.y>=dj.y-25&&p.y<=dj.y+22){
              dj.didHit=true;r.hurt(dj.x,dj.dir);
              if(r.finished)return
            }
          }
          if(done&&cross&&this.level>=4&&!this.second){
            // Return along the side decks, with a fresh 1.24 s preview.
            this.second=true;this.phase('route',.36);
            for(const dj of pair)this.to(dj,dj.x,mixHeight(dj.kind,dj.x,true))
          }else if(done&&cross){
            this.phase('regroup',.52);this.to(this.blue,185,FLOOR);this.to(this.pink,143,FLOOR)
          }else if(done&&this.solo&&!this.returning){
            this.returning=true;this.tx=328-this.tx;e.dir=dir(this.tx-e.x);
            this.phase('returnCue',.64);r.sound('speakerCue')
          }else if(done){this.returning=false;this.rest(1.15)}
          break
        }
        case 'scratch':if(done)this.rest(.62);break;
        case 'chord':{
          // Every chord converges on the point marked before the first beat.
          const lift=sin(Math.PI*q);
          e.x=e.ox+dir(164-e.ox)*lift*46;
          e.y=e.oy-lift*54;e.dir=dir(this.tx-e.x);
          if(this.fired<this.count&&this.age>=this.fired*.52){
            const angle=Math.atan2(this.ty-(e.y-16),this.tx-e.x);
            const speed=131*this.rate;
            r.shots.push({kind:'note',x:e.x,y:e.y-16,vx:speed*cos(angle),vy:speed*sin(angle),age:0,team:0,dj:true});
            r.sound('shoot');this.fired++
          }
          if(done)this.rest(this.level>=8&&!this.solo?.86:1.34);
          break
        }
        case 'leap':this.fly(e,q,82);if(done)this.impact(r,36);break;
        case 'drop':this.strikes(r);if(done)this.rest(1);break;
        case 'impact':if(done)this.rest(1.06);break;
        case 'recover':if(done)this.plan(r);break
      }
    }
  }
  const whaleScore=[null,
    [['notes'],['tail'],['inhale']],
    [['double'],['rain'],['inhale','rain']],
    [['inhale','rain','tail'],['staff'],['notes','double'],['rain','notes','double']]
  ];
  // The opening score is the shipped five-chapter game, including its
  // later-chapter HP bonus. All multipliers are absolute, never compounded.
  const difficulties=[null,...[
    ['Do',1,.02,0,0,0],['Re',1.25,.023,20,40,60],['Mi',1.6,.026,25,50,70],
    ['Fa',2,.03,30,60,80],['Sol',2.5,.034,35,70,90],['La',3.15,.038,40,80,100],
    ['Si',4,.042,45,90,115],['Do',5,.046,50,100,125]
  ].map(([name,hp,heart,j,i,o],index)=>({
    name,hp,heart,count:449+15*index,damage:(10+index)/10,
    scoreRate:[1,1.2,1.4,1.6,1.9,2.2,2.6,3][index],
    boost:{basic:j/100,spin:i/100,summon:o/100}
  }))];
  const upgrades={basic:{name:'力量葱叶',key:'J'},spin:{name:'旋律唱片',key:'I'},summon:{name:'金色重音',key:'O'}};
  const rewardRooms=new Set([2,5,7,9,11,13,15,18]);
  const grade=[0,.4,.7,1];
  const basicMoves=new Set(['slash','upper','sweep','launch','airRise','orbit','air','wheel','smash','shock']);
  const precise=v=>Math.round(v*1e6)/1e6;
  function arrangement(room,difficulty){
    const map=rooms[room];
    if(map.boss||difficulty===1)return map;
    const waves=map.waves.map(g=>g.slice());
    // Distribute extra entries from the last wave back toward the first.
    // Specialists enter only on routes with suitable lanes and partners.
    for(let level=2;level<=difficulty;level++){
      let index=waves.length-1-(level-2)%waves.length;
      // Keep the double trumpet away from other volleys by trading
      // the first two waves' level-six/seven reinforcements.
      if((room===9||room===13)&&(level===6||level===7))index=1-index;
      const wave=waves[index];
      let kind='blob';
      if(level===4&&room>=3&&!wave.includes('guard'))kind='guard';
      if(level===5&&room===10)kind='horn';
      if(level===5&&room===15)kind='bat';
      if(level===6&&(room===9||room===13))kind='duet';
      if(level===7&&room>=7&&!wave.includes('tempo')&&!wave.includes('duet'))kind='tempo';
      if(level===8&&(room===17||room===18))kind='heavy';
      wave.push(kind)
    }
    return {...map,waves}
  }
  class Run {
    constructor({room=1,practice=false,sound=()=>{},record=()=>{},unlock=()=>{},complete=()=>{},random=Math.random,difficulty=1}={}){
      this.difficulty=Number.isInteger(difficulty)&&difficulties[difficulty]?difficulty:1;
      this.rules=difficulties[this.difficulty];
      this.complete=complete;this.encore=false;
      this.levels={basic:0,spin:0,summon:0};this.options=[];
      this.lastStarChapter=0;this.rewards=0;
      this.random=random;
      this.practice=practice;this.startRoom=room;this.unlock=unlock;this.sound=sound;this.record=record;
      this.baseScore=0;this.time=0;this.wall=0;this.freeze=0;this.shake=0;this.impact=0;this.impactSide=1;this.finished=false;
      this.p=hero();this.p.maxHp=6;this.keys=new Set();this.resetKeys();
      this.stats={pendulum:0,grounded:0,kills:0,parries:0,perfect:0,damage:0,blocked:0,breaks:0,wall:0,clean:0,rebounds:0,interrupts:0,drops:0,hearts:0};
      this.start(room);
    }
    start(room){
      this.mix=null;this.room=room;this.config=arrangement(room,this.difficulty);this.platforms=this.config.platforms;
      this.chapter=Math.ceil(room/4);this.number=1+(room-1)%4;
      this.pace=this.config.pace||1;this.nextDive=0;this.wind=0;this.windTime=0;
      this.ledges=this.platforms.filter(l=>l.solid);
      this.tempo=0;this.lastDrum=-10;
      this.pickup=null;this.starHeart=null;this.heartDropped=false;this.options=[];
      this.phase='battle';this.age=0;this.wave=0;this.nextWave=-1;this.spawnWait=this.config.boss?1.18:1.2;
      this.enemy=[];this.shots=[];this.fx=[];this.note='';this.hintTime=0;this.tipTime=0;
      this.packs=[];this.refill=0;this.impact=0;this.untouched=true;this.trainingShot=room===2;this.bonus=0;this.gate=0;
      const p=this.p;
      Object.assign(p,{x:room===1?48:44,y:FLOOR,vx:0,vy:0,dir:1,ground:true,support:null,skip:null,drop:0,
        moving:0,gait:0,reversing:false,act:null,next:'slash',dash:0,comboTime:0,land:0,stop:0,inv:0,stagger:0,
        airUsed:false,fullLaunch:false,airDashUsed:false,riseUsed:false,plunged:false,airJump:false,boost:0,rebound:0,trail:[],coyote:0});
      if(this.config.valley){p.support=this.ledges[0];p.y=p.support.y}
      if(this.config.startHigh){p.support=this.platforms[0];p.y=p.support.y}
      this.resetKeys();
    }
    resetKeys(){
      this.keys.clear();this.lastDir=0;this.taps={};this.buffer={};this.attackAt=-100;this.dashAt=0;this.wantDrop=false;
      this.dashAir=false;this.clearUp();
    }
    bonusRate(key,level=this.levels[key]){
      return precise(this.rules.boost[key]*grade[level])
    }
    choose(index){
      const key=this.options[index];
      if(this.phase!=='choice'||!Number.isInteger(index)||!key||this.levels[key]>=3)return false;
      this.levels[key]++;this.options=[];this.rewards++;
      this.phase='clear';this.age=0;this.resetKeys();this.sound('collect');
      this.burst('points',this.p.x,this.p.y-26,'#ffdf84',.88,upgrades[key].name+' +1');
      return true
    }
    clearUp(){
      this.wJump=false;this.upReady=0;this.upTakeoff=null;delete this.buffer.rise;
    }
    requestRise(){
      const p=this.p,b=this.buffer;
      // W + J is one intention. A second attempt in the same flight
      // cannot become a delayed jump or use the spare diagonal attack.
      delete b.jump;delete b.attack;
      this.wJump=false;
      if(!p.plunged&&!p.riseUsed)b.rise=.15;
    }
    press(code){
      if(this.keys.has(code))return;
      this.keys.add(code);
      if(this.phase!=='battle'&&this.phase!=='clear')return;
      const p=this.p,b=this.buffer,k=this.keys;
      if(code==='left'||code==='right'){
        this.lastDir=code==='left'?-1:1;
        if(b.dash<agileBuffers.dash&&this.lastDir!==this.dashAt)delete b.dash;
        this.taps[code==='left'?'right':'left']=-100;
        const inAir=!p.ground;
        const allowed=!inAir||(!p.airDashUsed&&!p.plunged);
        if(this.wall-(this.taps[code]??-100)<=.23&&allowed&&p.dashCD<=agileBuffers.dash){
          this.dashAt=this.lastDir;this.dashAir=inAir;b.dash=agileBuffers.dash;this.taps[code]=-100
        }else this.taps[code]=this.wall;
      }else if(code==='down'&&(k.has('attack')||this.wall-this.attackAt<=.100001)){
        if(b.rise&&p.ground){b.jump=agileBuffers.jump;this.wantDrop=true;this.wJump=false;this.upReady=0}
        delete b.rise;b.dive=.17;
      }else if(code==='charge'&&this.practice){
        p.energy=39;this.msg('练习 · 能量已满',1.1);this.sound('collect');
      }else if(code==='up'||code==='jump'){
        const up=code==='up',a=p.act;
        // Only a fresh J before first contact can be redirected. Holding
        // automatic attacks must never turn an escape jump into a lift.
        const fresh=this.wall-this.attackAt<=.100001&&(b.attack||
          (a?.manual&&melee.includes(a.id)&&!a.hit.size&&a.age<actions[a.id].from));
        if(up&&!k.has('down')&&!b.dive&&fresh&&a?.id!=='spin'&&!p.dash&&!b.dash){
          this.requestRise();return
        }
        if(k.has(code==='jump'?'up':'jump'))return;
        b.jump=agileBuffers.jump;this.wantDrop=k.has('down');
        this.wJump=up&&!this.wantDrop;
        const waitForChord=this.wJump&&!p.ground&&!p.coyote&&!p.plunged&&a?.id!=='spin';
        this.upReady=this.time+(waitForChord?.04:0);
      }else if(code==='attack'){
        this.attackAt=this.wall;
        if(k.has('down')){delete b.rise;b.dive=.17}
        else if(!p.dash&&!b.dash&&!b.dive&&p.act?.id!=='spin'&&
          (k.has('up')||b.jump&&this.wJump||this.recentLaunch(DT))){
          this.requestRise();return
        }
        b.attack=.12
      }else if(['spin','summon','sing'].includes(code))b[code]=agileBuffers[code]
    }
    recentLaunch(offset=0){
      // Input arrives before tick() advances the simulation clock.
      return this.upTakeoff&&!this.p.ground&&!this.p.plunged&&this.time+offset-this.upTakeoff.time<=.100001;
    }
    rise(axis){
      const p=this.p,a=p.act;
      const takeoff=p.ground||p.coyote>0;
      const fromJump=this.recentLaunch();
      if(a?.id==='air'&&a.age<actions.air.from&&!a.hit.size)p.airUsed=false;
      if(axis)p.dir=axis;
      if(takeoff)this.jump(false);
      // A quick W tap may already have clipped the jump. Restore only
      // the remaining ascent, never add a second impulse or move the feet.
      if(fromJump&&p.short)p.vy=-Math.sqrt(2*G*Math.max(0,46-(this.upTakeoff.y-p.y)));
      if(takeoff||fromJump){p.short=false;p.fullLaunch=true}
      p.riseUsed=true;
      this.action(takeoff||fromJump?'launch':'airRise');
      this.clearUp()
    }
    release(code){this.keys.delete(code)}
    msg(text,seconds=.95){this.note=text;this.hintTime=seconds}
    hint(text,time=2.5){this.tip=text;this.tipTime=time}
    burst(kind,x,y,color='',life=.32,text=''){
      this.fx.push({kind,x,y,color,age:0,life,text});
    }
    scoreFor(base){return Math.round(base*this.rules.scoreRate)}
    get score(){return this.scoreFor(this.baseScore)}
    points(base,x,y){
      const before=this.score;
      this.baseScore+=base;
      const n=this.score-before;
      const recent=this.fx.find(o=>o.kind==='points'&&o.text.startsWith('+')&&o.age<.12&&Math.abs(x-o.x)<30&&Math.abs(y-o.y)<18);
      if(recent){
        recent.text='+'+(Number(recent.text)+n);recent.age=0;
      }else this.burst('points',x,y,'#ffdf84',.62,'+'+n);
    }
    spawnWave(){
      const room=this.room;
      const group=this.config.waves[this.wave++];
      this.packs=group.map((kind,i)=>({kind,i}));
      if(this.config.pace){this.lastDrum=-10;this.nextDive=0;this.lastLead=null}
      this.deploy(Math.min(group.length,room===1?7:8));
      if(this.config.boss==='twins')this.mix=new Mixer(this);
      this.refill=.80;this.spawnWait=-1;this.nextWave=-1;
      this.sound(this.config.boss?'warn':'wave');
      if(this.config.tips){
        if(this.wave===1&&[6,9,12].includes(room))this.hint(room===12?'W + J 上挑接空斩，两次命中可击落':'W + J 上挑拦截俯冲，空中双击方向追击',2.6);
        else this.hint(this.config.tips[this.wave-1],2.6);
        return
      }
      if(this.wave===1)this.hint(['','W 跳跃   ·   W + J 升空上挑','迎着空心音符按 J 打回去','第三击破盾，双击方向键绕背','跳过冲锋，引它撞墙！'][room],3.1);
      else if(room===1)this.hint(this.wave===2?'跳起来按 S + J 重砸':'双击方向冲刺，再按 J 翻滚');
      else if(room===2)this.hint(this.wave===2?'S + W 下穿平台    空中 S + J 重砸':'按 I 旋风解围');
      else this.hint(this.wave===2?'按 O 在身前落葱破盾':'打回音符，贯穿盾兵和后排');
    }
    deploy(n){
      const p=this.p,far=p.x<=164?-1:1;
      const taken=new Set(this.enemy.filter(e=>e.hp>0).map(e=>e.perch||e.ledge));
      const lines=new Map([[far,0],[-far,0]]);
      for(const {kind,i} of this.packs.splice(0,n)){
        const spec=units[kind],boss=this.config.boss==='twins'||kind===this.config.boss;
        const secondHorn=kind==='horn'&&this.enemy.some(e=>e.kind==='horn'||(this.chapter===4&&e.kind==='duet'));
        // Keep the first trumpeter behind the guard. The opposite flank
        // joins a little later so the player can see both groups arriving.
        let side=(kind==='horn'||kind==='duet')?(secondHorn?-far:far):lines.get(far)<=lines.get(-far)?far:-far;
        if((kind==='tempo'||kind==='bass')&&i>0)side=far;
        if(this.chapter>=4&&kind==='guard')side=this.room===17&&this.wave===1&&i===1?-far:far;
        if(this.chapter===5){
          if((kind==='tempo'&&this.wave===3)||(kind==='bat'&&i===1))side=-far;
          if(kind==='bat'&&i===2)side=far;
          if((kind==='horn'||kind==='duet')&&this.config.waves[this.wave-1].includes('heavy'))side=-far;
        }
        if(this.chapter===4&&kind==='bat'&&this.config.waves[this.wave-1].includes('guard'))side=-far;
        if(this.room===15&&this.wave===3&&kind==='tempo')side=-far;
        lines.set(side,lines.get(side)+1);
        const edge=side>0?0:328;
        const x=boss?(kind==='conductor'?268:256):edge-32*side;
        // Apply the chapter bonus once on entry, including every reserve.
        const hp=precise((spec.hp+(!boss&&this.chapter>=3?1:0))*this.rules.hp);
        const e={kind,x,y:FLOOR,ledge:null,vx:0,dir:boss?dir(p.x-x):side,hp,maxHp:hp,w:spec.w,h:spec.h,
          shield:kind==='knight'?3:kind==='guard'?1:0,flash:0,cd:boss?.3:.46+(i%5)*.23,turn:0,step:0,
          pattern:0,phase2:false,air:0,kick:0,live:0,serial:i,id:i,transfer:1.1+.24*(i%4)};
        if(kind==='whale'){
          Object.assign(e,{x:164,y:159,dir:-1,part:1,cycle:0,verse:[],safe:0,staff:0,marks:[],weak:false});
          state(e,'spawn',1.42);this.sound('lid')
        }else if(kind==='owl'){
          e.x=257;e.y=48;e.cycle=0;e.chain=0;e.chainTime=0;e.dropCount=0;e.sweep=null;
          state(e,'spawn',1.06);
        }else if(kind==='conductor'){
          e.y=78;e.cycle=0;e.beats=0;e.side=-1;e.stagger=0;
          state(e,'spawn',.85);
        }else if(boss)state(e,'spawn',.42);
        else{
          if(this.config.valley&&kind!=='bat'){e.y=146;e.ledge=this.ledges[edge?1:0]}
          if(kind==='bat'){
            e.y=78+18*(i%3);
            if(this.chapter>=3&&this.config.waves[this.wave-1].includes('bass'))e.waitForDrum=true;
          }
          const upstairs=secondHorn||(kind==='blob'&&(i%3===1||i>=8));
          if(upstairs){
            const seats=this.platforms.filter(l=>!l.solid&&Math.abs(l.x+l.w/2-edge)<=204);
            const cost=l=>(taken.has(l)?330:0)+Math.abs(l.x+l.w/2-edge);
            e.perch=seats.sort((a,b)=>cost(a)-cost(b))[0];
            taken.add(e.perch);
          }
          // A fast clear may call in reserves before the previous row
          // has crossed the boundary. Leave one stride on that side.
          let delay=.22+(side===far?0:.13);
          for(const prev of this.enemy){
            if(prev.dir!==side)continue;
            if(prev.state==='spawn')delay=Math.max(delay,prev.span-prev.age+.26);
            if(prev.state==='enter')delay=Math.max(delay,.26-prev.age);
          }
          state(e,'spawn',delay);
        }
        this.enemy.push(e);
      }
    }
    enter(e){
      const d=e.dir,edge=d>0?0:328;
      if(e.state==='spawn'){
        // Wait out of view, then cross the edge at running speed.
        e.x=edge-d*limit((e.span-e.age)*146,0,32);
        if(e.age>=e.span)state(e,'enter',0);
        return;
      }
      const travel=e.age*146;
      if(e.kind==='bat'){
        e.x=edge+d*travel;
        if(travel>=68){e.cd=.45+.25*(e.serial%2);state(e,'hover',1)}
        return;
      }
      if(e.perch&&travel>19){
        const l=e.perch,to=l.x+l.w/2,dist=Math.abs(to-edge)-19;
        const q=Math.min(1,(travel-19)/Math.max(66,dist));
        e.x=edge+d*(19+dist*q);
        const start=this.config.valley?146:FLOOR;
        e.y=start+(l.y-start)*q-4*q*(1-q)*Math.max(22,(start-l.y)*.43);
        if(q<1)return;
        e.ledge=l;e.perch=null;
      }else{
        e.x=edge+d*travel;
        const range=isHorn(e)?34:e.kind==='guard'?162:e.kind==='tempo'?62:192;
        if(this.config.valley&&travel>80){
          e.ledge=null;e.y=146+32*Math.min(1,((travel-80)/32)**2);
          if(e.y<FLOOR)return;
        }
        if(e.kind==='heavy'&&travel<124)return;
        if(travel<19||(travel<range&&Math.abs(this.p.x-e.x)>48))return;
      }
      // Arriving is harmless. Even a player camping at the edge gets
      // the usual turn, telegraph and attack delay before the first hit.
      e.transfer=1.1+.24*(e.serial%4);
      e.cd=Math.max(e.cd,.36);
      state(e,'idle',2);
    }
    // Notes hop up to the player's platform, then fall back to the floor.
    // The hop is harmless; the normal windup still precedes every attack.
    changeLevel(e,target){
      e.fromX=e.x;e.fromY=e.y;e.ledge=target;
      e.toX=target?limit(this.p.x+dir(e.x-this.p.x)*24,target.x+9,target.x+target.w-9):this.walkX(e.x,e.w);
      state(e,'vault',.44);e.transfer=1.35;
    }
    // The two copper plinths have solid sides. Their tops also catch normal landings.
    walkX(x,w){
      return this.config.valley?limit(x,80+w,248-w):limit(x,16,312)
    }
    insidePlinth(x,y){return this.config.valley&&y>146&&(x<80||x>248)}
    acrossWall(p,e){
      return this.config.valley&&Math.max(p.y,e.y)>146&&((p.x<80)!==(e.x<80)||(p.x>248)!==(e.x>248))
    }
    moveEnemy(e,x){
      e.x=e.ledge?limit(x,e.ledge.x+7,e.ledge.x+e.ledge.w-7):this.walkX(x,e.w)
    }
    action(id){
      const p=this.p;
      p.act={id,age:0,manual:!!this.buffer.attack,dir:p.dir,x:p.x,y:p.y,hit:new Set(),stopped:false,triggered:false,parried:false};
      p.stop=0;p.land=0;p.comboTime=0;p.next='slash';
      if(id==='spin')p.spinCD=8;
      if(['hurt','wheel','dash','airDash','orbit','recover','smash','summon','sing'].includes(id))p.reversing=false;
      if(id==='hurt'||id==='smash'||id==='airDash'||id==='spin')this.clearUp();
      if(id==='airDash'){p.airDashUsed=true;p.coyote=0;this.sound('dash')}
      if(isRise(id)){p.act.manual=true;this.sound('upper')}
      if(id==='orbit'){p.airUsed=true;this.sound('sweep')}
      if(id==='summon'){
        p.summonCD=12;
        const ax=p.x+40*p.dir;
        p.act.valid=ax>=0&&ax<=328&&!this.insidePlinth(ax,p.y)&&(!p.support||(ax>=p.support.x&&ax<=p.support.x+p.support.w));
      }
      if(id==='sing'){p.energy=0;p.inv=Math.max(1,p.inv)}
      if(id==='air')p.airUsed=true;
      if(id==='smash'){
        p.plunged=true;p.airJump=false;p.vx=p.vy=0;p.rebound=p.boost=0;
        p.act.height=this.fallDistance();this.sound('sweep')
      }
      if(['slash','upper','sweep','spin','summon','sing','dash'].includes(id))this.sound(id);
      if(id==='wheel'||id==='air')this.sound('sweep');
    }
    endAction(){
      const p=this.p,a=p.act;if(!a)return;
      const next=actions[a.id].next;
      p.act=null;p.comboTime=next?.4:0;p.next=next||'slash';
    }
    fallDistance(){
      const p=this.p;
      let y=FLOOR;
      for(const ledge of this.platforms)if(ledge!==p.skip&&posOn(ledge,p.x)&&ledge.y>p.y+.01)y=Math.min(y,ledge.y);
      return y-p.y;
    }
    jump(drop){
      const p=this.p,spin=p.act?.id==='spin'?p.act:null;
      const through=drop&&p.support&&!p.support.solid;
      p.skip=through?p.support:null;
      p.vy=through?66:-Math.sqrt(2*46*G);p.ground=false;p.coyote=0;p.support=null;
      p.drop=through?.38:0;p.jumpTime=0;p.short=false;p.fullLaunch=false;p.airUsed=false;p.plunged=false;
      p.land=p.stop=0;p.act=spin;p.comboTime=0;p.next='slash';p.dash=0;p.airJump=true;p.boost=0;
      if(!spin&&this.keys.has('down')&&this.keys.has('attack'))this.buffer.dive=.17;
      this.sound(through?'move':'jump');
    }
    doubleJump(){
      const p=this.p;
      p.airJump=false;p.boost=.24;p.vy=-Math.sqrt(2*36*G);
      p.jumpTime=0;p.short=true;p.skip=null;p.drop=p.coyote=0;
      this.burst('boost',p.x,p.y,'#89ffe6',.25);this.sound('double')
    }
    control(dt){
      const p=this.p,k=this.keys,b=this.buffer;
      const axis=k.has('right')&&k.has('left')?this.lastDir:Number(k.has('right'))-Number(k.has('left'));
      const a=p.act,spinning=a?.id==='spin',exit=canExit(a);
      if((!a||spinning)&&axis)p.dir=axis;
      const jumpOK=(exit||spinning)&&this.time+1e-8>=this.upReady;
      const dashOK=exit||(spinning&&a.age>=spinActive-1e-7);
      const redirect=a?.manual&&melee.includes(a.id)&&a.age<actions[a.id].from&&!a.hit.size;
      if(b.dash&&this.dashAir===p.ground)delete b.dash;
      let consumed=false;
      if(b.sing&&p.energy<39){
        delete b.sing;this.msg(this.practice?'按 F 充能，再按 L':'开麦需 39 点能量',.95)
      }
      if(b.sing&&exit){
        this.action('sing');consumed=true
      }else if(b.rise&&!b.dive&&!p.riseUsed&&!p.plunged&&(exit||redirect)){
        this.rise(axis);consumed=true
      }else if(b.jump&&(p.ground||p.coyote>0)&&jumpOK){
        if(axis)p.dir=axis;
        this.upTakeoff=this.wJump&&!spinning?{time:this.time,y:p.y}:null;
        this.jump(this.wantDrop);consumed=true
      }else if(b.jump&&!p.ground&&p.airJump&&!p.plunged&&jumpOK){
        if(!spinning){p.act=null;if(axis)p.dir=axis}
        this.upTakeoff=null;this.doubleJump();consumed=true
      }else if(b.dash&&dashOK&&p.dashCD<=0&&
               (p.ground||!p.airDashUsed&&!p.plunged)){
        p.dir=this.dashAt;p.dash=rush.time;p.dashCD=rush.cooldown;
        this.action(p.ground?'dash':'airDash');consumed=true
      }else if(b.spin&&exit&&p.spinCD<=0){
        if(axis)p.dir=axis;
        this.action('spin');consumed=true
      }else if(b.summon&&exit&&p.ground&&p.summonCD<=0){
        if(axis)p.dir=axis;
        this.action('summon');consumed=true
      }
      if(consumed){
        if(!p.act&&b.spin&&p.spinCD<=0)this.action('spin');
        delete b.jump;delete b.dash;delete b.spin;delete b.summon;delete b.sing;delete b.rise;
        this.wJump=false;this.upReady=0
      }
      if(b.attack&&p.act?.id==='dash'){
        delete b.attack;this.action('wheel');
      }else if(b.attack&&p.act?.id==='airDash'&&!b.dive){
        delete b.attack;
        if(!p.airUsed)this.action('orbit')
      }else if(b.dive&&!p.ground&&!p.plunged&&
               (!p.act||p.act.id==='air'||(isRise(p.act.id)||p.act.id==='orbit')&&canExit(p.act))){
        // Reserve early chords through takeoff. A descending hit can land immediately.
        delete b.attack;
        if(this.fallDistance()>=8||p.vy>=0){
          delete b.dive;this.action('smash')
        }
      }else if(!p.act&&!b.rise&&(b.attack||k.has('attack')&&p.ground&&!k.has('up'))){
        if(p.ground){
          this.action(p.comboTime>0?p.next:'slash');delete b.attack;
        }else if(!p.airUsed&&b.attack){
          this.action('air');delete b.attack;
        }
      }else if(!p.ground&&isRise(p.act?.id)&&canExit(p.act)&&b.attack&&!p.airUsed){
        this.action('air');delete b.attack
      }
      for(const key of Object.keys(b)){b[key]-=dt;if(b[key]<=0)delete b[key]}
      this.physics(axis,dt)
    }
    physics(axis,dt){
      const p=this.p,a=p.act,id=a?.id;
      const was=p.ground,old=p.y;
      const lock=id==='sing'||id==='summon'||id==='recover'||id==='smash'||id==='wheel'||id==='orbit';
      const glide=p.dash>0&&(id==='airDash'||id==='orbit');
      if(id==='hurt')p.vx=toward(p.vx,0,dt*540);
      else if(p.dash>0)p.vx=p.dir*rush.distance/rush.time;
      else if(lock)p.vx=0;
      else{
        const speed=125;
        const keep=a?(agileKeep[id]??actions[id].keep):1;
        const goal=axis*speed*keep,reverse=p.vx*goal<0;
        if(reverse)p.vx=0;
        if(reverse)p.reversing=true;
        const span=!axis?.040:!p.ground?.055:p.reversing?.045:.055;
        p.vx=toward(p.vx,goal,dt*speed/span);
        if(!axis||p.vx===goal)p.reversing=false
      }
      const oldX=p.x;
      let dx=p.vx*(p.dash>0?Math.min(p.dash,dt):dt);
      if(id==='wheel'||id==='orbit'){
        const travel=id==='orbit'?orbitTravel:wheelTravel;
        // Use each tick's delta before collision checks. Blocked travel is
        // spent, never banked for when the wall or knight moves away.
        dx+=a.dir*(travel(a.age+dt)-travel(a.age));
        p.vx=dx/dt;
      }
      // Wind is a small, announced drift. It never changes dash, wheel or slam travel.
      if(this.wind&&!lock&&id!=='hurt'&&id!=='dash'&&p.dash===0)
        dx+=this.wind*(p.ground?(axis?9:0):18)*dt;
      p.x=limit(p.x+dx,10,318);
      if(this.config.valley&&p.y>146)p.x=this.walkX(p.x,5);
      p.dash=Math.max(0,p.dash-dt);
      if(p.ground||id==='dash'||id==='wheel'||id==='airDash'||id==='orbit'){
        const e=this.enemy.find(e=>e.hp>0&&((e.kind==='knight'&&!['charge','spawn'].includes(e.state))||
          (e.kind==='conductor'&&e.state==='rewind')||(e.kind==='owl'&&e.state==='perched')));
        if(e&&Math.abs(p.x-e.x)<23&&p.y>e.y-32&&Math.abs(p.x-e.x)<Math.abs(oldX-e.x))
          p.x=oldX;
      }
      if(was&&p.support&&!posOn(p.support,p.x)){
        p.ground=false;p.airJump=true;p.coyote=.11;p.support=null;p.jumpTime=.32;
      }
      if(!p.ground&&id!=='sing'&&!glide){
        // Hover only during the original dash. Releasing the spin never
        // grants another dash, lift, jump or invulnerability window.
        p.jumpTime+=dt;
        if(id!=='smash'){
          if(!p.short&&!p.fullLaunch&&!p.plunged&&!this.keys.has('jump')&&!this.keys.has('up')&&p.vy<0&&p.jumpTime>.051){
            p.vy=Math.max(-132,p.vy);p.short=true
          }
          const fall=id==='airRise'&&a.age<.08&&p.vy>=0?dt*.48:dt;
          p.y+=fall*(p.vy+G*fall/2);p.vy+=G*fall;
        }else if(a.age>=.06){p.vy=360;p.y+=p.vy*dt}
        if(p.y<CEILING){p.y=CEILING;p.vy=Math.max(0,p.vy)}
        let floor=FLOOR,base=null;
        if(p.skip&&p.y>p.skip.y+3)p.skip=null;
        for(const l of this.platforms)if(l!==p.skip&&posOn(l,p.x)&&old<=l.y+.01&&p.y>=l.y&&p.vy>0&&l.y<floor){floor=l.y;base=l}
        if(p.y>=floor&&p.vy>0){
          p.y=floor;p.ground=true;p.support=base;p.vy=0;p.skip=null;p.land=.20;
          p.plunged=false;p.airUsed=false;p.airJump=false;p.fullLaunch=false;p.riseUsed=false;p.airDashUsed=false;p.rebound=p.drop=p.boost=0;
          this.upTakeoff=null;delete this.buffer.rise;
          if(this.dashAir)delete this.buffer.dash;
          delete this.buffer.dive;
          if(id==='smash')this.groundSmash();
          else {if(id==='air'||isRise(id))this.endAction();this.sound('land');this.burst('dust',p.x,p.y,'#fff0ae',.2)}
        }
      }
      if(p.ground&&axis&&!p.act&&Math.abs(p.vx)>4){p.moving+=dt;p.gait+=dt*(125/110);p.stop=0}
      else {if(p.moving>.11&&!p.act&&p.ground)p.stop=.23;p.moving=0}
      if(p.dash>0||id==='wheel'||id==='orbit')p.trail.push({x:p.x,y:p.y,age:0});
      p.trail=p.trail.filter(o=>(o.age+=dt)<.11)
    }
    invulnerable(){
      const p=this.p;
      return p.inv>0||(p.dash>rush.time-rush.invTo&&p.dash<=rush.time-rush.invFrom)
    }
    hurt(x,sign){
      const p=this.p;
      if(this.invulnerable()||this.phase!=='battle'||p.hp<=0)return;
      this.untouched=false;p.hp--;p.inv=1.2;
      // Armour protects the current spin, not the heart. The original
      // hit sets, time, velocity and platform stay intact until recovery.
      if(!(p.act?.id==='spin'&&p.act.age<spinActive-1e-7)){
        p.vx=sign*86;p.dash=0;p.trail=[];
        p.ghost=null;p.stagger=.43;p.skip=null;
        if(p.ground){p.ground=false;p.vy=-86;p.support=null;p.short=true}
        else p.vy=Math.min(p.vy,-74);
        this.action('hurt')
      }
      this.shake=.13;this.freeze=.055;
      this.burst('hit',p.x,p.y-16,'#ff82a9',.25);this.sound('hurt');
      if(p.hp===0)this.conclude(false);
    }
    gain(n){
      const p=this.p,prev=p.energy;p.energy=Math.min(39,p.energy+n);
      if(prev<39&&p.energy===39){this.sound('collect');this.msg('39！按 L 开麦',1.45)}
    }
    makeDrop(e,other){
      const x=limit(e.x,12,316);
      let floor=FLOOR;
      for(const l of this.platforms){
        if(x>=l.x&&x<=l.x+l.w&&(l.solid||l.y>=e.y-.01))floor=Math.min(floor,l.y)
      }
      let spot=x;
      if(other&&floor===other.floor&&Math.abs(x-other.x)<19){
        const deck=this.platforms.find(l=>l.y===floor&&posOn(l,x));
        const left=deck?deck.x+5:this.walkX(12,7),right=deck?deck.x+deck.w-5:this.walkX(316,7);
        spot=limit(other.x+(other.x>(left+right)/2?-20:20),left,right)
      }
      const origin=Math.min(e.y,floor)-10;
      return {x:spot,y:origin,origin,floor,age:0}
    }
    dropHeart(e){
      if(this.config.boss||isBoss(e))return;
      if(!this.heartDropped&&this.p.hp<this.p.maxHp&&this.random()<this.rules.heart){
        this.pickup=this.makeDrop(e,this.starHeart);
        this.heartDropped=true;this.stats.drops++;this.sound('heartDrop')
      }
      if(this.difficulty>1&&this.p.maxHp<8&&this.lastStarChapter!==this.chapter&&this.random()<.0012){
        this.starHeart=this.makeDrop(e,this.pickup);this.lastStarChapter=this.chapter;
        this.sound('unlock')
      }
    }
    tickHeart(dt){
      const p=this.p;
      for(const field of ['pickup','starHeart']){
        const h=this[field],gold=field==='starHeart';
        if(!h)continue;
        h.age+=dt;
        const t=Math.min(1,h.age/.44);
        h.y=h.origin+(h.floor-10-h.origin)*t*t-42*t*(1-t);
        if(h.age<.18||(gold?p.maxHp>=8:p.hp>=p.maxHp)||Math.abs(h.x-p.x)>16||
           h.y<p.y-32||h.y>p.y+2||this.acrossWall(p,h))continue;
        this[field]=null;
        if(gold)p.maxHp++;else this.stats.hearts++;
        p.hp++;
        const color=gold?'#ffe070':'#ff95b1';
        this.burst('heal',p.x,p.y-16,color,.41);
        this.burst('points',p.x,p.y-(gold?42:27),color,.82,gold?'上限 +1':'♥ +1');
        this.sound(gold?'collect':'heal')
      }
    }
    attackEnemy(e,hit){
      if(!e.hp||e.state==='spawn'||e.state==='submerge')return false;
      const {power,breaks=false,push=0,attackDir,source}=hit;
      const p=this.p,boss=isBoss(e);
      const blocked=e.shield>0&&e.state!=='stun'&&(boss||hit.source==='sing'||e.dir!==attackDir);
      const x=e.x+e.dir*(boss?17:9),y=e.y-e.h*.5;
      let broken=false;
      if(blocked){
        this.stats.blocked++;
        if(!breaks){this.sound('shield');this.burst('block',x,y,'#b6d6ff',.18);return true}
        e.shield=source==='sing'?0:e.shield-1;
        e.flash=.06;
        if(e.shield){
          this.sound('shield');this.burst('hit',x,y,'#fdd571',.2);
          this.msg('骑士鼓盾  '+e.shield+' / 3',.55);return true;
        }
        broken=true;this.stats.breaks++;this.burst('break',x,y,'#ffee94',.46);
        this.msg('破盾！',.67);this.sound('break');state(e,'stun',boss?2.5:.8);
        if(boss&&source!=='sing')return true;
      }
      if(source==='sing'&&e.shield>0){e.shield=0;this.stats.breaks++}
      const weak=(e.kind==='conductor'&&e.state==='rewind'&&source!=='sing')||
        (e.kind==='whale'&&e.weak&&(isAerialHit(source)||[...melee,'wheel','smash'].includes(source)));
      // The moving escapement softens sustained ground combos. Jump cuts,
      // plunges, reflected notes and the concert can reach the exposed key.
      const shell=e.kind==='conductor'&&e.state!=='rewind'&&['slash','upper','sweep','wheel','spin'].includes(source);
      const channel=basicMoves.has(source)?'basic':source;
      const boost=Object.hasOwn(upgrades,channel)?this.bonusRate(channel):0;
      const dealt=power*this.rules.damage*(1+boost)*(weak?1.5:shell?.5:1);
      const damage=Math.min(precise(dealt),e.hp);
      e.hp=precise(e.hp-damage);e.flash=.09;
      this.stats.damage=precise(this.stats.damage+damage);
      if(this.impact<=0)this.impactSide=attackDir;
      this.impact=Math.max(this.impact,damage>1?.075:.05);
      if(source!=='sing'&&p.energy<39){
        const step=4*this.rules.hp;
        p.damage=precise(p.damage+damage);
        if(p.damage>=step){
          const points=Math.floor((p.damage+1e-8)/step);
          this.gain(points);p.damage=precise(p.damage-points*step)
        }
      }
      this.burst('hit',e.x,y,damage>1?'#ffdc77':'#affff4',.18);
      this.sound('hit');
      if(e.hp<=0){
        state(e,'dead',.4);e.vx=attackDir*(boss?0:40);e.kick=0;
        if(e.kind==='tempo')this.tempo=0;
        this.dropHeart(e);
        this.stats.kills++;
        if(e.kind==='whale')this.shots.length=0;
        if(isDJ(e)){
          // A reflected note can end the duet partway through projectiles().
          for(const shot of this.shots)if(!shot.team)shot.gone=true;
          if(!this.enemy.some(o=>o.hp>0))this.points(1000,e.x,y-7)
        }else this.points(units[e.kind].pts,e.x,y-7);
        this.sound('kill');
        this.burst('kill',e.x,y,boss?'#ffcf6b':'#80fce1',.46);
        return true;
      }
      if(e.kind==='whale'){
        if(source==='bubble'&&hit.perfect)this.whaleRest(e,.96,true);
      }else if(isDJ(e)){
        if(source==='sing')this.mix.stunned=true;
      }else if(e.kind==='owl'){
        if(source==='sing'||source==='pendulum'||(source==='feather'&&hit.perfect))this.owlDown(e,true);
        else if((isAerialHit(source)||source==='smash')&&!['perched','tumble','recoil'].includes(e.state)){
          e.chain++;e.chainTime=2.4;
          if(e.chain>=2)this.owlDown(e,true);
          else this.sound('wingHit')
        }
      }else if(e.kind==='conductor'){
        if(source==='sing'||source==='note')this.beginRewind(e,true);
      }else if(boss){
        if(source==='sing'&&e.state!=='stun')state(e,'stun',1);
      }else{
        if(e.state==='vault'||e.state==='enter'){
          e.perch=null;
          e.ledge=e.kind==='bat'?null:this.platforms.filter(l=>posOn(l,e.x)&&l.y>=e.y).sort((a,b)=>a.y-b.y)[0]||null;
        }
        e.vx=attackDir*push*9;
        if(isRise(source)&&['blob','horn','guard','tempo'].includes(e.kind)&&!broken&&!e.shield&&
          Math.abs(e.y-(e.ledge?.y??FLOOR))<1&&e.state!=='stun')e.pop=true;
        else if(e.pop)delete e.pop;
        e.kick=e.pop?0:source==='upper'?5:source==='summon'?10:power>1?3:0;
        if(!broken&&e.state!=='stun'){
          state(e,'hurt',power===1?.19:.34);
          e.cd=Math.max(e.cd,.17)
        }
      }
      return true;
    }
    contact(e,a,attack,source=a.id){
      if(a.hit.has(e)||(source!=='sing'&&this.acrossWall(this.p,e)))return;
      const ok=this.attackEnemy(e,{...attack,source,attackDir:e.x===this.p.x?this.p.dir:dir(e.x-this.p.x)});
      if(ok){
        a.hit.add(e);
        if(!a.stopped){
          this.freeze=Math.max(this.freeze,attack.stop??.03);a.stopped=true;
          if(attack.power>=2&&this.impact>0)this.shake=.07;
        }
      }
      return ok;
    }
    smashTargets(){
      const p=this.p,a=p.act,surface=p.ground?p.y:p.y+this.fallDistance();
      for(const e of this.enemy){
        const d=(e.x-p.x)*a.dir;
        if(!e.hp||d< -e.w||d>e.w+25||p.y>e.y+1||p.y<e.y-Math.min(e.h,25)-1)continue;
        if(e.y>surface+2)continue;
        this.contact(e,a,{power:3,breaks:true,push:7,stop:.038});
      }
    }
    groundSmash(){
      const p=this.p,a=p.act;
      this.smashTargets();
      const direct=a.hit.size>0;
      this.burst('ground',p.x,p.y,'#82ffdb',.27);this.shake=.11;this.sound('crash');
      for(const e of this.enemy)if(!a.hit.has(e)&&Math.abs(e.x-p.x)<=36&&Math.abs(e.y-p.y)<=6)
        this.contact(e,a,{power:1,push:14,stop:.03},'shock');
      if(direct)this.kickOff();else this.action('recover');
    }
    kickOff(){
      const p=this.p;
      this.stats.rebounds++;p.vy=-Math.sqrt(52*G);p.airUsed=false;p.plunged=true;p.ground=false;
      p.support=null;p.airJump=false;p.rebound=.46;p.jumpTime=0;p.short=true;p.act=null;p.coyote=0;
      p.drop=0;this.sound('bounce');this.shake=.09;this.freeze=.038;
      this.burst('ground',p.x,p.y,'#ffdb75',.26)
    }
    tickAction(dt){
      const p=this.p,a=p.act;if(!a)return;
      a.age+=dt;
      const id=a.id,m=actions[id],u=a.age;
      if(id==='smash'){
        if(u<=.06)return;
        this.smashTargets();
        if(a.hit.size){this.kickOff();return}
      }else if(isRise(id)&&u>=m.from&&u<=m.to){
        // The hands pass low first. Only the upward arc reaches hovering
        // targets. The edge of that arc narrows as the leek goes overhead.
        const progress=(u-m.from)/(m.to-m.from);
        const top=19+(m.peak-19)*limit(progress/.62,0,1);
        for(const e of this.enemy){
          const ahead=(e.x-p.x)*a.dir,above=p.y-e.y;
          if(ahead< -6-e.w||ahead>m.reach+e.w||above>top||above+e.h< -8+progress*22)continue;
          if(above>42&&ahead>m.reach-8+e.w)continue;
          if(e.ledge&&above>31)continue;
          this.contact(e,a,m)
        }
      }else if(id==='orbit'&&u>=m.from&&u<=m.to){
        for(const e of this.enemy){
          const x=Math.max(0,Math.abs(e.x-p.x)-e.w),y=(p.y-14)-limit(p.y-14,e.y-e.h,e.y);
          if(x*x+y*y<=m.radius*m.radius)this.contact(e,a,m)
        }
      }else if(m.reach&&u>=m.from&&u<=m.to){
        const air=id==='air',wheel=id==='wheel';
        for(const e of this.enemy){
          const dx=(e.x-p.x)*a.dir,dy=e.y-p.y;
          // Ledges separate ordinary swipes. An aerial cut can reach down.
          if(dx<-(m.back||0)-e.w || dx>m.reach+e.w)continue;
          if(dy<-(id==='upper'?31:wheel?29:24)||dy>e.h+(air?14:wheel?4:0))continue;
          this.contact(e,a,m);
        }
      }else if(id==='spin'&&u<=spinActive){
        if(!a.second&&u>=.48){a.hit.clear();a.stopped=false;a.second=true}
        for(const e of this.enemy)if(Math.abs(e.x-p.x)<=34+e.w&&e.y>=p.y-24&&p.y>=e.y-e.h)
          this.contact(e,a,{power:a.second?2:1,push:a.second?18:2,stop:.017});
      }else if(id==='summon'&&u>=.53&&!a.triggered){
        a.triggered=true;this.sound('crash');
        if(a.valid){
          const target=a.x+40*a.dir;this.shake=.12;
          for(const e of this.enemy){
            const d=(e.x-a.x)*a.dir;
            if(d>=24&&d<=56&&Math.abs(e.y-a.y)<=5){
              this.contact(e,a,{power:Math.abs(e.x-target)<9?4:3,breaks:true,push:14,stop:.045})
            }
          }
        }
      }else if(id==='sing'&&u>.16&&!a.triggered){
        a.triggered=true;this.shots.length=0;this.shake=.15;
        for(const e of this.enemy)this.contact(e,a,{power:5,breaks:true,push:25,stop:.06})
      }
      if(p.act===a&&a.age>=m.time-1e-7){if(['dash','wheel','airDash','orbit'].includes(id))p.vx=0;this.endAction()}
    }
    fire(e,spread=0){
      const boss=e.kind==='knight',x=e.x+e.dir*(boss?20:19),y=e.y-(boss?23:13);
      const dy=e.aimY-y,dx=Math.max(23,(e.aimX-x)*e.dir);
      const phi=limit(Math.atan2(dy,dx),-.84,.48)+spread;
      const demo=!boss&&this.trainingShot;
      const speed=demo?62:boss?113:88*this.pace;
      this.trainingShot=false;
      this.shots.push({kind:'note',x,y,vx:e.dir*cos(phi)*speed,vy:sin(phi)*speed,demo,team:0,age:0});
      this.sound('shoot')
    }
    reflect(s,perfect){
      const p=this.p,r=perfect?2:1.5;
      s.vx*=-r;s.vy*=-r;s.team=1;s.perfect=perfect;s.touched=new Set();
      this.stats.parries++;if(perfect)this.stats.perfect++;
      if(s.orchestra){
        const target=this.enemy.find(e=>e.kind==='conductor'&&e.hp>0);
        if(target){
          const a=Math.atan2(target.y-22-s.y,target.x-s.x);
          s.vx=110*r*cos(a);s.vy=110*r*sin(a);
        }
      }
      if(!s.demo){
        const bonus=perfect?2:1;
        if(!this.bonus)this.points(100,p.x,p.y-28);
        if(bonus>this.bonus){this.gain(bonus-this.bonus);this.bonus=bonus;}
      }
      this.burst('parry',s.x,s.y,perfect?'#ffdf6c':'#8dfff0',.31);
      this.sound(perfect?'perfect':'parry');this.freeze=perfect?.055:.032;
      this.msg(perfect?'完美反弹！':'反弹！',.7);
      p.blink=perfect?.24:.13;
      if(!p.act||melee.includes(p.act.id)||isRise(p.act.id))this.action(perfect?'perfect':'parry');
      this.attackAt=-100;delete this.buffer.attack
    }
    projectiles(dt){
      const p=this.p;
      for(const s of this.shots){
        if(this.finished)break;
        if(s.gone)continue;
        if(s.team&&(s.orchestra||s.kind==='feather'||s.kind==='bubble')){
          const target=this.enemy.find(e=>isBoss(e)&&e.hp);
          if(target){
            const a=Math.atan2(target.y-22-s.y,target.x-s.x),speed=(s.kind==='feather'?114:110)*(s.perfect?2:1.5);
            s.vx=cos(a)*speed;s.vy=sin(a)*speed
          }
        }
        s.age+=dt;
        if(s.kind==='vinyl'){
          const t=s.age/s.out;
          if(t>=2){s.gone=true;continue}
          if(t>=1&&!s.back){s.back=true;s.vx*=-1;this.sound('scratch')}
          s.x=s.start+(s.end-s.start)*(1-Math.abs(t-1));
          if(Math.abs(s.x-p.x)<13&&s.y>=p.y-29&&s.y<=p.y+3)this.hurt(s.x,dir(s.vx));
          continue
        }
        // Marked gears and bubbles reverse only once. While winding up at
        // the rim they are harmless. Player-returned bubbles belong to Miku.
        if(s.echo&&!s.team){
          if(s.pause>0){s.pause-=dt;continue}
          if(!s.back&&((s.x<=9&&s.vx<0)||(s.x>=319&&s.vx>0)||
            (s.kind==='bubble'&&((s.y<=32&&s.vy<0)||(s.y>=175&&s.vy>0))))){
            s.pause=.72;s.back=true;s.vx=-s.vx;s.vy=-s.vy;this.sound('scratch');continue
          }
        }
        s.x+=s.vx*dt;s.y+=s.vy*dt;
        if(s.x< -10||s.x>338||s.y<CEILING-38||s.y>184||s.age>(s.echo?9:6)||this.insidePlinth(s.x,s.y)){s.gone=true;continue}
        if(s.team){
          for(const e of this.enemy)if(e.hp>0&&e.state!=='spawn'&&!s.touched.has(e)&&
            Math.abs(s.x-e.x)<=e.w+4&&s.y>e.y-e.h-4&&s.y<e.y+3){
            s.touched.add(e);
            if(s.orchestra||s.kind==='feather'||s.kind==='bubble')s.gone=true;
            this.attackEnemy(e,{power:s.perfect?4:2,breaks:true,push:13,perfect:s.perfect,
              source:s.kind==='bubble'?'bubble':s.kind==='feather'?'feather':'note',attackDir:dir(s.vx)})
          }
          continue
        }
        const delta=s.x-p.x;
        if(s.kind==='falling'){
          if(Math.abs(delta)<14&&s.y>=p.y-31&&s.y<=p.y+4){
            this.hurt(s.x,dir(p.x-s.x));s.gone=true
          }
          if(s.y>=FLOOR-4){s.gone=true;this.burst('ground',s.x,FLOOR,'#ffb782',.24)}
          continue
        }
        if(s.kind==='quill'){
          if(Math.abs(delta)<10&&s.y>=p.y-29&&s.y<=p.y+2){
            if(!this.invulnerable())this.hurt(s.x,dir(s.vx));s.gone=true
          }
          continue
        }
        if(s.kind==='gear'){
          if(Math.abs(delta)<14&&s.y>=p.y-34&&s.y<=p.y+7){
            if(!this.invulnerable())this.hurt(s.x,dir(s.vx));s.gone=true;
          }
          continue;
        }
        if(s.kind==='wave'){
          if(Math.abs(delta)<12&&p.y>FLOOR-9){
            if(!this.invulnerable())this.hurt(s.x,dir(s.vx));s.gone=true
          }
          continue
        }
        const dist=delta*p.dir,front=dist>=-2&&s.vx*p.dir<0,within=s.y>=p.y-31&&s.y<=p.y+3;
        const a=p.act,m=a&&actions[a.id];
        if(within&&a?.id==='spin'&&a.age<spinActive&&Math.abs(delta)<34){
          s.gone=true;this.burst('block',s.x,s.y,'#79efea',.15);continue
        }
        if(within&&front&&a&&(melee.includes(a.id)||isRise(a.id))){
          const perfect=this.wall-this.attackAt<=.10&&dist<=18&&a.age<=.105&&a.manual;
          const normal=dist<=m.reach+3&&a.age>=m.from&&a.age<=m.to;
          // A note entering the body during a fresh wind-up still has a contact frame.
          const catchEarly=dist<=11&&a.age<=m.from;
          if(perfect||normal||catchEarly){this.reflect(s,perfect);continue}
        }
        if(Math.abs(delta)<10&&s.y>=p.y-28&&s.y<=p.y+1){
          if(s.demo){s.gone=true;this.hint('音符快碰到你时，点按 J',1.8)}
          else if(!this.invulnerable()){this.hurt(s.x,dir(s.vx));s.gone=true}
        }
      }
      this.shots=this.shots.filter(s=>!s.gone)
    }
    prepare(e,attack,span){
      if(this.config.pace){
        if(attack!=='signal')span=Math.max(this.chapter===5?.43:.56,span/this.pace);
        if(attack==='dive')this.nextDive=this.time+1.48;
      }
      if(this.tempo>0&&e.kind!=='tempo')span*=.9;
      state(e,'windup',span,attack);e.aimX=this.p.x;e.aimY=this.p.y-13;e.didHit=false;
      e.dir=dir(this.p.x-e.x);e.turn=0;
      this.gate=this.room===1?.83:this.chapter===5?[.355,.305,.27][this.number-1]:this.chapter===4?[.36,.34,.31][this.number-1]:this.config.pace?[.59,.46,.36][this.number-1]:.45;
      if(e.kind==='knight')this.sound('warn');
    }
    launch(e){
      const name=e.attack;
      if(this.chapter===5&&(isHorn(e)||isDrum(e)))this.lastLead=e.kind;
      e.from=e.x;e.didHit=false;
      if(name==='drum'){
        // One windup owns both beats. A hit in between cancels the second.
        state(e,'drum',e.kind==='heavy'?1.22:.32,name);e.beats=1;e.cd=3.5;
        this.drumHit(e)
      }
      if(name==='signal'){
        state(e,'signal',.48,name);e.cd=7.8;this.tempo=5;
        this.sound('signal');this.hint('鼓手加速了同伴，先击倒它',1.5);
        for(const a of this.enemy)if(a.hp&&a.state!=='spawn')this.burst('hit',a.x,a.y-a.h,'#ffc267',.32)
      }
      if(name==='pounce'){state(e,'pounce',.31,name);e.cd=1.46}
      if(name==='bash'){state(e,'bash',.30,name);e.cd=1.35}
      if(name==='charge'){
        state(e,'charge',2,name);this.sound('charge')
      }
      if(name==='slam'){
        state(e,'slam',this.difficulty>=3?1.32:.44,name);
        if(this.difficulty>=3)e.secondWave=false;
        this.shake=.14;this.sound('slam');
        const x=limit(e.x+e.dir*30,7,321);
        this.shots.push({kind:'wave',x,y:FLOOR-4,vx:e.dir*112,vy:0,team:0,age:0});
        this.burst('ground',x,FLOOR,'#d7abff',.29)
      }
      if(name==='shoot'){
        const boss=e.kind==='knight';
        state(e,'shoot',boss?(this.difficulty>=5?2.14:1.66):e.kind==='duet'?.88:.31,name);this.fire(e);e.fired=1;e.cd=2.05
      }
    }
    drumHit(e){
      this.shake=.13;this.sound('slam');this.burst('ground',e.x,e.y,'#eda2ff',.3);
      for(const d of [-1,1])this.shots.push({kind:'wave',x:e.x+d*8,y:e.y-4,vx:d*112,vy:0,team:0,age:0});
    }
    // Leave a dodge after a low shockwave. A bat pair alternates, and
    // the double trumpeter must lock both notes before a dive can start.
    towerSlot(e){
      const other=this.enemy.filter(b=>b!==e&&b.hp>0);
      const diving=b=>b.kind==='bat'&&(b.state==='windup'||b.state==='dive');
      if(this.chapter>=4&&(isHorn(e)||isDrum(e))){
        // If both are ready, let the other instrument answer first.
        if(this.chapter===5&&this.lastLead===e.kind&&other.some(b=>
          (isDrum(e)?isHorn(b):isDrum(b))&&b.cd<=0&&['idle','walk'].includes(b.state)&&
          (!isHorn(b)||Math.abs(this.p.x-b.x)<=295)))return false;
        // Don't fire across a dive, a second volley or a two-beat drum.
        if(other.some(b=>(isHorn(b)||isDrum(b))&&['shoot','drum','windup'].includes(b.state)))return false;
        if(this.shots.some(s=>!s.team&&(s.kind==='wave'||(s.kind==='note'&&(s.age<.58||this.chapter===5&&isDrum(e))))))return false;
      }
      if(isDrum(e)||isHorn(e))return !other.some(diving);
      if(e.kind!=='bat')return true;
      if(this.time<this.nextDive||other.some(diving))return false;
      if(e.waitForDrum&&this.lastDrum<0&&other.some(b=>b.kind==='bass')&&e.live<3.8)return false;
      if(other.some(b=>(isDrum(b)||isHorn(b))&&['windup','drum','shoot'].includes(b.state)))return false;
      for(const s of this.shots){
        if(s.team||!s.vx)continue;
        const eta=(this.p.x-s.x)/s.vx;
        if(s.kind==='wave'&&eta>-.25)return false;
        if(s.kind==='note'&&eta>=.3&&eta<1.7&&Math.abs(this.p.y-15-s.y-eta*s.vy)<32)return false;
      }
      return true
    }
    canAttack(e){
      if(this.gate>0||e.cd>0||(this.config.pace&&!this.towerSlot(e)))return false;
      const busy=this.enemy.filter(b=>b!==e&&attacking.has(b.state)).length;
      if(this.chapter===5){
        // Add a third threat only when it has a different job. Never let a
        // pack of three jumping notes take all the reserved attack slots.
        if(busy>=3)return false;
        if(busy===2&&['blob','guard'].includes(e.kind)){
          const active=this.enemy.filter(b=>b!==e&&attacking.has(b.state));
          if(active.every(b=>b.kind==='guard'||b.kind==='blob'))return false;
          if(active.some(b=>(b.kind==='blob'||b.kind==='guard')&&dir(b.x-this.p.x)===dir(e.x-this.p.x)))return false
        }
        return true
      }
      if(this.room===15&&this.wave===3&&busy===2)
        return e.kind==='tempo'||this.enemy.some(o=>o.hp&&o.kind==='tempo'&&attacking.has(o.state));
      return busy<(this.room===1&&this.wave===1?1:2);
    }
    tickBat(e,dt){
      const p=this.p;
      if(e.state==='hurt'){
        e.x=limit(e.x+e.vx*dt,12,316);e.vx*=Math.exp(-10*dt);
        if(e.age>=e.span){e.kick=0;e.cd=.7;state(e,'hover',1)}
        return
      }
      if(e.state==='windup'){
        if(e.age>=e.span){
          e.fromX=e.x;e.fromY=e.y;
          const distance=Math.hypot(e.aimX-e.x,e.aimY-e.y);
          state(e,'dive',Math.max(.16,distance/150),'dive');
          this.sound('dive');
        }
        return
      }
      if(e.state==='dive'){
        const q=Math.min(1,e.age/e.span);
        e.x=e.fromX+(e.aimX-e.fromX)*q;
        e.y=e.fromY+(e.aimY-e.fromY)*q;
        if(!e.didHit&&Math.abs(e.x-p.x)<13&&p.y>=e.y-12&&p.y<=e.y+25){
          e.didHit=true;this.hurt(e.x,e.dir)
        }
        if(q===1){if(this.config.pace)this.nextDive=Math.max(this.nextDive,this.time+.38);state(e,'skim',.94);e.cd=2.8;this.burst('dust',e.x,e.y,'#ffd283',.2)}
        return
      }
      if(e.state==='skim'){
        e.y=toward(e.y,FLOOR-4,dt*170);
        if(e.x<17||e.x>311)e.dir=e.x<17?1:-1;
        e.x=limit(e.x+dt*e.dir*54,14,314);
        if(e.age>=e.span)state(e,'hover',1);
        return
      }
      // Leave room to move out of the marked line. Never redirect after folding the wings.
      const d=dir(p.x-e.x);
      e.dir=d;
      const dist=Math.abs(p.x-e.x);
      const goal=dist<42?-d:dist>103?d:0;
      e.x=limit(e.x+dt*42*goal*Math.min(1.3,this.pace*(this.tempo>0?1.15:1)),16,312);
      e.y=toward(e.y,90+e.serial%2*14+7*sin(e.live*4+e.serial),dt*76);
      if(this.canAttack(e)&&dist<=126&&e.y<122){
        this.prepare(e,'dive',.7);e.aimX=limit(p.x,15,313);e.aimY=Math.max(e.y+5,p.support?.y??FLOOR)-3;
        this.sound('chime')
      }
    }
    beginRewind(e,interrupted=false){
      if(['lower','rewind','dead'].includes(e.state))return;
      e.fromY=e.y;state(e,'lower',.38);
      if(interrupted){
        if(this.difficulty>=2)for(const shot of this.shots)if(!shot.team)shot.gone=true;
        this.stats.interrupts++;this.msg('打断指挥！快攻发条',.94);
        this.sound('break');this.burst('break',e.x,e.y-28,'#fff095',.38)
      }
    }
    // A bar alternates a drum roll, warning lanes, then answering pipes.
    // Every repetition ends in a free melee window, even without parries.
    conduct(e,dt){
      const u=limit(e.age/e.span,0,1),ease=u*u*(3-2*u);
      const face=dir(this.p.x-e.x);
      const cue=(name,length)=>{state(e,name,length);this.sound('tick')};
      const phase=()=>{
        if(!e.phase2&&e.hp<=e.maxHp*.4){
          e.phase2=true;this.hint('加速乐段 · 三连鼓与高低齿轮',2.1);this.sound('warn')
        }
      };
      if(e.state==='spawn'||e.state==='lift'){
        if(e.state==='spawn')e.y=90+15*ease;
        else {e.x=e.fromX+(e.toX-e.fromX)*ease;e.y=FLOOR-73*ease-13*Math.sin(Math.PI*u)}
        e.dir=face;
        if(u===1){
          phase();e.side=e.x>164?-1:1;e.beats=0;e.gears=0;e.calls=0;e.barTime=0;e.drumDir=e.side;
          if(this.difficulty>=5)e.pickupNotes=0;
          cue('baton',1.02)
        }
        return
      }
      if(e.state==='lower'){
        e.y=e.fromY+(FLOOR-e.fromY)*u*u;
        if(u===1){
          e.dir=-face;state(e,'rewind',2.2);this.burst('ground',e.x,FLOOR,'#ffe293',.27);
          this.sound('wind');this.hint('发条露出！伤害 ×1.5',1.75)
        }
        return
      }
      if(e.state==='rewind'){
        if(u===1){
          e.cycle++;e.fromX=e.x;e.toX=e.side===-1?60:268;
          state(e,'lift',1.1);this.sound('rise')
        }
        return
      }
      e.barTime+=dt;
      e.x=164-e.side*104*cos(.78*e.barTime);
      e.dir=face;e.y=101+6*sin(2.05*e.barTime);
      if(u<1)return;
      phase();
      const from=d=>d>0?17:311;
      if(e.state==='betweenDrums'){
        e.drumDir*=-1;cue('baton',.96)
      }else if(e.state==='baton'){
        const x=from(e.drumDir);
        this.shots.push({kind:'wave',x,y:174,vx:e.drumDir*142,vy:0,team:0,age:0});
        this.burst('ground',x,FLOOR,'#ef97ff',.24);this.sound('slam');this.shake=.11;
        // Let even the far end of a wave pass before the other drum responds.
        if(++e.beats<(e.phase2?3:2)+(this.difficulty>=7?1:0))state(e,'betweenDrums',2.02);
        else if(this.difficulty>=5){
          e.pickupNotes=this.difficulty>=8?2:1;
          state(e,'betweenNotes',1.54)
        }else state(e,'afterDrums',1.04);
      }else if(e.state==='afterDrums'||e.state==='betweenGears'){
        // Read the occupied tier once. The warning and the moving gear always share a lane.
        if(this.difficulty>=6&&this.shots.some(s=>s.kind==='gear'))return;
        const two=e.phase2||this.difficulty>=4;
        if(!e.gears)e.lane=this.p.support?this.p.y-13:two?110:164;
        else e.lane=this.difficulty>=4&&e.lane>144?110:164;
        e.gearDir=e.gears&&this.difficulty>=6?-e.drumDir:e.drumDir;
        cue('gearCue',.96);
        if(!e.cycle&&!e.gears)this.hint('齿轮锁层，跳起或下穿',1.55)
      }else if(e.state==='gearCue'){
        const last=e.gears+1>=(e.phase2||this.difficulty>=4?2:1);
        const gear={kind:'gear',x:from(e.gearDir),y:e.lane,vx:e.gearDir*141,vy:0,team:0,age:0};
        if(last&&this.difficulty>=2){gear.echo=true;this.hint('齿轮会沿原路折返',1.45)}
        this.shots.push(gear);e.gears++;
        this.sound('gear');
        if(!last)state(e,'betweenGears',.65);
        else state(e,'afterGears',1.55);
      }else if(e.state==='afterGears'||e.state==='betweenNotes'){
        if(this.difficulty>=2&&this.shots.some(s=>s.kind==='gear'))return;
        e.pipe=e.calls%2?-e.side:e.side;
        e.noteY=limit(this.p.y-14,73,163);
        if(!e.cycle&&!e.calls)this.hint('迎着空心音符按 J 打断指挥',2.3);
        cue('pipeCue',.84)
      }else if(e.state==='pipeCue'){
        this.shots.push({kind:'note',orchestra:true,x:from(e.pipe),y:e.noteY,vx:e.pipe*110,vy:0,team:0,age:0});
        this.sound('shoot');
        // A note needs up to 2.74 s to reach the far wall. Never trap an
        // edge player between two simultaneous notes from opposite sides.
        e.calls++;
        if(e.pickupNotes&&--e.pickupNotes===0){
          e.calls=0;state(e,'afterDrums',2.52)
        }else if(e.pickupNotes||e.calls<(this.difficulty>=3?3:2))state(e,'betweenNotes',2.52);
        else state(e,'release',2.80);
      }else if(e.state==='release')this.beginRewind(e)
    }
    // A turned pendulum, two aerial blows, a perfect return or the concert
    // all use the same fall and cannot extend an existing knock-down.
    owlDown(e,forced){
      if(!e.hp||['tumble','perched'].includes(e.state))return;
      e.sweep=null;e.chain=0;e.chainTime=0;e.fromY=e.y;e.forced=forced;
      this.wind=0;this.windTime=0;
      if(forced){
        this.stats.grounded++;this.stats.interrupts++;
        this.sound('break');this.burst('break',e.x,e.y-22,'#ffe695',.37);
        for(const s of this.shots)if(!s.team)s.gone=true;
        this.msg('击落！趁现在进攻',.94)
      }
      state(e,'tumble',.36)
    }
    owlFan(e){
      const x=e.x+e.dir*12,y=e.y-16;
      const angle=Math.atan2(e.aimY-y,e.aimX-x);
      const step=e.route==='highFan'?.073:e.phase2?.255:.41,count=(e.phase2?2:1)+(this.difficulty>=3?1:0);
      return Array.from({length:count*2+1},(_,i)=>{
        const n=i-count,a=angle+n*step;
        return {kind:Math.abs(n)===count?'quill':'feather',x,y,
          vx:cos(a)*114,vy:sin(a)*114,age:0,team:0}
      })
    }
    swingBob(e){
      const p=this.p,a=p.act,m=a&&actions[a.id],q=limit(e.age/e.span,0,1);
      const angle=e.side*1.12*cos(q*Math.PI*2);
      const bob=e.sweep={x:e.x+86*sin(angle),y:e.y-6+86*cos(angle)};
      const delta=bob.x-p.x,close=p.y>=bob.y-7&&p.y<=bob.y+34;
      const low=bob.y>=151;
      // A fresh tap can catch the low arc even during the wind-up. Auto-repeat
      // is still a normal attack but cannot repeatedly bat the pendulum back.
      const swing=a&&melee.includes(a.id)&&a.manual&&
        ((a.age>=m.from&&a.age<=m.to)||this.wall-this.attackAt<=.10);
      if(close&&low&&swing&&delta*a.dir>=-(m.back||0)-10&&delta*a.dir<=m.reach+9){
        e.returnX=bob.x;e.returnY=bob.y;state(e,'recoil',.27);
        this.burst('parry',bob.x,bob.y,'#fff9b8',.33);this.sound('counter');
        this.stats.pendulum++;this.freeze=.045;this.action('perfect');
        this.attackAt=-100;delete this.buffer.attack;
        return
      }
      if(!e.didHit&&close&&Math.abs(delta)<14){
        e.didHit=true;this.hurt(bob.x,-e.side*(q<.5?1:-1))
      }
      if(q>=.5&&!e.returning){e.didHit=false;e.returning=true}
      if(q>=1){e.sweep=null;state(e,'retract',.43)}
    }
    owlTick(e,dt){
      const p=this.p,u=limit(e.age/e.span,0,1),q=u*u*(3-2*u);
      const pickSide=()=>p.x<164?1:-1;
      const phase=()=>{
        if(!e.phase2&&e.hp<=e.maxHp*.5){
          e.phase2=true;this.hint('风铃变向 · 留意横风',1.65);this.sound('owlHalf')
        }
      };
      const move=(id,time,toX,toY)=>{
        e.fromX=e.x;e.fromY=e.y;e.toX=toX;e.toY=toY;state(e,id,time);
      };
      const prepDive=()=>{
        e.dir=e.x>164?-1:1;
        // Pick the occupied shelf once. Dropping through it or leaping
        // away during the warning both evade the exact same flight path.
        e.aimX=p.support?limit(p.x,38,290):limit(p.x,e.dir>0?112:121,e.dir>0?207:216);
        e.aimY=(e.route==='skim'?FLOOR:p.support?.y??FLOOR)-4;e.didHit=false;
        state(e,'diveCue',e.phase2?.80:.98);this.sound('owlCall')
      };
      const prepFan=()=>{
        e.dir=dir(p.x-e.x);
        e.aimX=limit(p.x,11,317);e.aimY=limit(p.y-15,53,163);
        if(e.route==='highFan'){e.dir=dir(164-e.x);e.aimX=328-e.x;e.aimY=82}
        state(e,'fanCue',e.phase2?.82:1.04);this.sound('feathers');
        if(!e.cycle)this.hint('青色空心羽箭可用 J 打回',1.44)
      };
      if(e.chainTime>0){e.chainTime-=dt;if(e.chainTime<=0)e.chain=0}
      if(e.state==='spawn'){
        e.x=253+14*q;e.y=51+43*q;e.dir=-1;
        if(u===1)prepDive();return
      }
      if(e.state==='tumble'){
        e.y=e.fromY+(FLOOR-e.fromY)*u*u;
        if(u===1){
          e.dir=dir(p.x-e.x);state(e,'perched',e.forced?2.5:1.6);
          this.burst('ground',e.x,FLOOR,'#d5edff',.3);this.shake=.12;this.sound('land')
        }
        return
      }
      if(e.state==='perched'){
        if(u===1){
          e.cycle++;phase();e.forced=false;
          if(this.difficulty>=2){e.route='';e.encore=false}
          move('takeoff',1.02,164+pickSide()*103,94);this.sound('rise')
        }
        return
      }
      if(['takeoff','ascend','floatIn'].includes(e.state)){
        e.x=e.fromX+(e.toX-e.fromX)*q;
        e.y=e.fromY+(e.toY-e.fromY)*q-14*sin(u*Math.PI);
        e.dir=dir(p.x-e.x);
        if(u<1)return;
        phase();
        if(e.state==='takeoff')prepDive();
        else if(e.state==='ascend'){
          if(e.route==='diveAgain'||e.route==='skim'){prepDive();return}
          if(e.phase2||this.difficulty>=4){
            e.gust=e.x>164?-1:1;state(e,'windCue',1.0);this.sound('windChime');
            this.hint(e.gust>0?'横风向右  →':'←  横风向左',1.40)
          }else prepFan()
        }else{
          e.side=p.x<164?1:-1;e.didHit=false;e.returning=false;
          state(e,'cast',1.05);this.sound('swingCue');
          this.hint('钟摆到低点时，按 J 敲回',2.25)
        }
        return
      }
      if(e.state==='diveCue'){
        e.y=94-6*sin(u*Math.PI);
        if(u===1){
          const duration=Math.hypot(e.aimX-e.x,e.aimY-e.y)/(e.phase2?228:206);
          move('swoop',duration,e.aimX,e.aimY);this.sound('swoop')
        }
        return
      }
      if(e.state==='swoop'||e.state==='glide'){
        e.x=e.fromX+(e.toX-e.fromX)*u;
        e.y=e.fromY+(e.toY-e.fromY)*u;
        if(!e.didHit&&Math.abs(e.x-p.x)<21&&p.y>e.y-23&&p.y<e.y+25){
          e.didHit=true;this.hurt(e.x,e.dir)
        }
        if(u<1)return;
        if(e.state==='swoop'){
          const edge=e.dir>0?303:25;
          this.burst('dust',e.x,e.y+4,'#d9fffa',.3);
          move('glide',Math.max(.26,Math.hypot(edge-e.x,174-e.y)/(e.phase2?192:171)),edge,174)
        }else{
          phase();
          // Each flight has one continuation, so any knockdown cancels
          // all queued follow-ups when the next takeoff starts.
          if(e.route==='skim'){move('floatIn',1.15,164,86);return}
          if(this.difficulty>=2&&!e.route){
            e.route=this.difficulty>=7?'earlyFan':'diveAgain';
            const side=pickSide();
            move('ascend',.94,164+111*side,98);
            this.hint(e.route==='earlyFan'?'追击羽箭':'准备第二次俯冲',.86);return
          }
          if(this.difficulty>=2)e.route='mainFan';
          // Alternate the fan flank when there is room for a readable arc.
          // Never fire from directly above the player on a side platform.
          const side=e.cycle%2===0?1:-1;
          const flank=Math.abs(p.x-(164+111*side))>=90?side:pickSide();
          move('ascend',1.12,164+111*flank,98)
        }
        return
      }
      if(e.state==='windCue'){
        if(u===1){this.wind=e.gust;this.windTime=1.76;this.sound('gust');prepFan()}
        return
      }
      if(e.state==='fanCue'){
        if(u===1){
          this.shots.push(...this.owlFan(e));this.sound('spray');
          state(e,'fanRest',1.33)
        }
        return
      }
      if(e.state==='fanRest'){
        e.y=98-7*sin(Math.PI*u);
        if(u===1){
          if(e.route==='earlyFan'){
            e.route='diveAgain';move('ascend',.96,164+103*pickSide(),94)
          }else if(this.difficulty===8&&e.route==='mainFan'){
            e.route='highFan';move('ascend',1.15,328-e.x,98);
            this.hint('高音追奏   ·   留在地面',1.1)
          }else if(this.difficulty>=5){
            e.route='skim';this.hint('留意低空掠过',.88);move('ascend',.86,164+103*pickSide(),94)
          }else move('floatIn',1.15,164,86)
        }
        return
      }
      if(e.state==='cast'||e.state==='retract'){
        const k=e.state==='cast'?q:1-q,a=e.side*1.12;
        e.sweep={x:e.x+k*86*sin(a),y:e.y-6+k*86*cos(a)};
        if(u===1){
          if(e.state==='cast'){state(e,'swing',e.phase2?2.91:3.34);this.sound('whoosh')}
          else if(this.difficulty>=6&&!e.encore){
            e.encore=true;e.didHit=false;e.returning=false;e.side*=-1;
            state(e,'cast',1.05);this.sound('swingCue');this.hint('第二轮钟摆',.90)
          }else this.owlDown(e,false)
        }
        return
      }
      if(e.state==='swing'){this.swingBob(e);return}
      if(e.state==='recoil'){
        e.sweep={x:e.returnX+(e.x-e.returnX)*u,y:e.returnY+(e.y-24-e.returnY)*u};
        if(u===1){
          this.attackEnemy(e,{source:'pendulum',power:4,attackDir:dir(e.x-e.returnX)});
          this.sound('clockHit')
        }
      }
    }
    whaleRest(e,span,weak=false){
      // A perfect return knocks the whale out of the rest of its phrase.
      e.verse=[];e.marks=[];e.weak=weak;e.fromY=e.y;
      if(weak){
        for(const s of this.shots)if(!s.team)s.gone=true;
        this.shots=this.shots.filter(s=>!s.gone);
        this.sound('keyOpen');this.hint('金音符露出  ·  攻击嘴部',Math.min(1.6,span))
      }
      state(e,'cadenza',span)
    }
    staffWave(e){
      // Every sweep, including repeats, gets the full warning interval.
      if(e.staffCount>1)e.safe=[FLOOR,148,118][e.staffBeat];
      state(e,'staffCue',1.5,'staff');this.sound('staffCue')
    }
    whaleCue(e){
      const p=this.p,move=e.verse.shift();
      e.weak=false;e.fromY=e.y;e.marks=[];e.fired=0;
      e.aimX=p.x;e.aimY=p.y-14;e.didHit=false;
      if(move==='staff'){
        // The top two strings close off high jumps. The three lower
        // strings coincide with the centre of the standing hero's body.
        const safe=[148,178,118][e.staff++%3];
        e.safe=safe===118&&(p.x<70||p.x>258)?148:safe;
        if(p.support?.y===e.safe)e.safe=178;
        if(this.difficulty>=5){e.staffCount=this.difficulty===8?3:2;e.staffBeat=0;e.safe=FLOOR}
        state(e,'hush',.62,move);this.sound('hush');
        this.hint('失声乐章   ·   找到绿色谱线',1.35)
      }else if(move==='notes'||move==='fan'){
        state(e,'blowCue',.82,move);this.sound('blowCue')
      }else if(move==='tail'||move==='double'||move==='triple'){
        e.beats=move==='tail'?1:move==='double'?2:3;
        state(e,'tailCue',.89,move);this.sound('drumCue')
      }else if(move==='rain'){
        // One fixed target, two staggered neighbours. Even at a wall
        // the adjacent gap admits a normal step, without a dash.
        const x=limit(p.x,15,313),d=dir(164-x);
        e.marks=[x,x+d*68,x<85||x>243?x+d*136:x-d*68];
        state(e,'rain',1.24,move);this.sound('rainCue')
      }else{
        state(e,'breathCue',.93,move);this.sound('breathCue');
        this.hint('背对鲸口跑开，或双击方向冲刺',1.35)
      }
    }
    whalePhrase(e){
      const score=whaleScore[e.part];
      e.verse=score[e.cycle%score.length].slice();
      if(e.part===1&&this.difficulty>=4&&e.verse[0]==='inhale')e.verse.push('fan');
      if(e.part===2){
        if(this.difficulty>=3&&e.verse[0]==='double'&&e.cycle%2===0)e.verse[0]='triple';
        if(this.difficulty>=6&&e.verse[0]==='rain')e.verse.push('notes')
      }
      if(e.part===3&&this.difficulty>=7&&e.verse[0]==='inhale')e.verse[2]='double';
      e.cycle++;
      this.whaleCue(e)
    }
    whaleDive(e){
      e.weak=false;e.fromY=e.y;e.fromX=e.x;
      e.nextX=this.p.x<164?244:84;
      state(e,'submerge',1.02);this.sound('submerge')
    }
    whaleTick(e,dt){
      const u=limit(e.age/e.span,0,1),done=u>1-1e-8,p=this.p;
      const part=e.hp<=e.maxHp*.30?3:e.hp<=e.maxHp*.65?2:1;
      if(part>e.part&&(e.state!=='cadenza'||done)){
        e.part=part;e.cycle=0;e.verse=[];e.marks=[];this.shots=[];
        this.msg(part===2?'第二乐章   ·   双波与落音':'终乐章   ·   五线谱',1.05);
        this.sound('modulate');this.whaleDive(e);return
      }
      const recover=()=>this.whaleRest(e,e.part===3?1.2+.4*e.hp/(e.maxHp*.30):1.46);
      const settle=(wait=.25)=>state(e,'settle',wait,e.attack);
      if(e.state==='spawn'){
        e.x=164+80*u;e.y=170-42*u-54*sin(Math.PI*u);
        if(done)this.whalePhrase(e);
        return
      }
      if(e.state==='submerge'){
        if(u<.5)e.y=e.fromY+(248-e.fromY)*u*2;
        else{e.x=e.nextX;e.dir=dir(164-e.x);e.y=248-120*(u-.5)*2}
        if(done)this.whalePhrase(e);
        return
      }
      if(e.state==='cadenza'){
        e.y=toward(e.y,FLOOR,dt*256);
        if(done)this.whaleDive(e);
        return
      }
      if(e.state==='settle'){
        if(!done)return;
        // Wait for the last moving hitbox to pass before the next cue.
        if(this.shots.some(s=>!s.gone))return;
        if(e.verse.length)this.whaleCue(e);
        else if(e.attack==='fan')this.whaleRest(e,2.23,true);
        else recover();
        return
      }
      if(e.state==='hush'){
        e.y=toward(e.y,116,80*dt);
        if(done)this.staffWave(e);
        return
      }
      if(e.state==='staffCue'){
        if(done){state(e,'sounding',.94,'staff');this.sound('staffSweep')}
        return
      }
      if(e.state==='sounding'){
        const x=e.dir>0?u*356-14:342-u*356;
        if(!e.didHit&&Math.abs(p.x-x)<15){
          e.didHit=true;
          if(Math.abs(p.y-e.safe)>13)this.hurt(x,e.dir)
        }
        if(done&&!this.finished){
          if(e.staffCount>1&&++e.staffBeat<e.staffCount){
            e.didHit=false;this.staffWave(e)
          }else this.whaleRest(e,this.difficulty===8?4:3,true)
        }
        return
      }
      if(e.state==='blowCue'){
        e.y=toward(e.y,136,dt*120);
        if(e.span-e.age>.30){e.aimX=p.x;e.aimY=p.y-14}
        if(done)state(e,'bubbles',e.attack==='fan'?.34:1.37,e.attack);
        return
      }
      if(e.state==='bubbles'){
        e.y=136+10*sin(u*Math.PI*2);
        const fan=e.attack==='fan';
        if(e.fired<3&&(fan||e.age>=e.fired*.54)){
          const a=Math.atan2(e.aimY-(e.y-14),e.aimX-e.x);
          const speed=e.part===3?134:113;
          for(const offset of fan?[-.35,0,.35]:[0]){
            const b={kind:'bubble',x:e.x,y:e.y-14,vx:cos(a+offset)*speed,vy:sin(a+offset)*speed,age:0,team:0};
            if(this.difficulty>=2&&(fan?offset===0:e.fired===2))b.echo=true;
            this.shots.push(b)
          }
          e.fired+=fan?3:1;this.sound('bubble')
        }
        if(done)settle();
        return
      }
      if(e.state==='tailCue'){
        e.y=toward(e.y,139,dt*110);
        if(done)state(e,'tailBeats',e.beats===3?2.18:e.beats===2?1.22:.32,e.attack);
        return
      }
      if(e.state==='tailBeats'){
        if(e.fired<e.beats&&e.age>=e.fired*.93-1e-8){
          const x=e.dir>0?9:319;
          this.shots.push({kind:'wave',x,y:174,vx:e.dir*143,vy:0,team:0,age:0});
          this.burst('ground',x,FLOOR,'#ffbe6e',.34);this.sound('slam');this.shake=.12;e.fired++
        }
        e.y=139+16*Math.max(0,1-Math.abs(e.age-(e.fired-1)*.93)/.30);
        if(done)settle(.30);
        return
      }
      if(e.state==='rain'){
        e.y=toward(e.y,116,dt*106);
        if(e.fired<3&&e.age>=.8+.22*e.fired-1e-8){
          const x=e.marks[e.fired++];
          this.shots.push({kind:'falling',x,y:30,vx:0,vy:242,age:0,team:0});
          this.sound('fallNote')
        }
        if(done)settle(.5);
        return
      }
      if(e.state==='breathCue'){
        e.y=toward(e.y,FLOOR,dt*114);
        if(done){state(e,'inhale',1.84,'inhale');this.sound('inhale')}
        return
      }
      if(e.state==='inhale'){
        // Pull only during the telegraphed breath. Do not modify the dash
        // or wheel distance, a plunge, or the player's ordinary velocity.
        if(!['dash','wheel','airDash','orbit','smash','sing','hurt'].includes(p.act?.id)&&!p.dash)
          p.x=toward(p.x,e.x,dt*(e.part===1?61:72));
        if(!e.didHit&&Math.abs(p.x-e.x)<23&&p.y>=FLOOR-31){
          e.didHit=true;this.hurt(e.x,dir(p.x-e.x))
        }
        if(done&&!this.finished){
          if(e.verse.length)this.whaleCue(e);
          else this.whaleRest(e,2.23,true)
        }
      }
    }
    knightStun(e){
      this.msg('撞晕了！趁现在',1);state(e,'stun',2)
    }
    enemyTick(e,dt){
      const p=this.p,boss=e.kind==='knight';
      const boosted=this.tempo>0&&e.kind!=='tempo';
      e.age+=dt;e.live+=dt;e.flash=Math.max(0,e.flash-dt);e.cd-=dt*(boosted?1.25:1)*this.pace;
      if(e.state==='dead'||isDJ(e))return;
      if(e.kind==='conductor'){this.conduct(e,dt);return}
      if(e.kind==='owl'){this.owlTick(e,dt);return}
      if(e.kind==='whale'){this.whaleTick(e,dt);return}
      if(!boss&&(e.state==='spawn'||e.state==='enter')){
        this.enter(e);return
      }
      if(e.kind==='bat'){this.tickBat(e,dt);return}
      if(e.state==='spawn'){
        if(e.age>=e.span)state(e,'idle',2);
        return
      }
      const step=dir(p.x-e.x),dist=Math.abs(p.x-e.x);
      const speed=units[e.kind].speed*Math.min(1.3,this.pace*(boosted?1.15:1)),forward=(p.x-e.x)*e.dir;
      const canHit=()=>!e.didHit;
      const strike=()=>{
        // A successful dash through a hit must not damage the player on its far edge.
        e.didHit=true;if(!this.invulnerable())this.hurt(e.x,e.dir)
      };
      const base=e.ledge?.y??FLOOR;
      if(e.state==='vault'){
        const q=limit(e.age/e.span,0,1);
        e.x=e.fromX+(e.toX-e.fromX)*q;
        e.y=e.fromY+(base-e.fromY)*q-4*q*(1-q)*(base<e.fromY?22:8);
        if(this.insidePlinth(e.x,e.y)){
          if(base===FLOOR)e.y=146;
          else e.x=this.walkX(e.x,4)
        }
        if(q===1){state(e,'idle',1);e.cd=.26}
        return
      }
      if(e.state==='hurt'||e.state==='stun'){
        if(e.pop)e.y=base-14*sin(Math.PI*limit(e.age/e.span,0,1));
        else e.y=toward(e.y,base,dt*155);
        if(e.ledge)this.moveEnemy(e,e.x+e.vx*dt);
        else e.x=this.config.valley?this.walkX(e.x+e.vx*dt,e.w):limit(e.x+e.vx*dt,e.w+3,325-e.w);
        e.vx*=Math.exp(-10*dt);
        if(e.age>=e.span){
          e.vx=0;e.kick=0;if(e.pop)delete e.pop;state(e,'idle',1);e.cd=boss?.32:isDrum(e)||e.kind==='duet'?Math.max(.15,e.cd):.1
        }
        return
      }
      if(e.y!==base&&e.state!=='pounce'){
        e.y=toward(e.y,base,dt*190);
        if(e.y!==base)return
      }
      if(e.state==='signal'||e.state==='drum'){
        if(e.kind==='heavy'&&e.beats===1&&e.age>=.90-1e-7){e.beats=2;this.drumHit(e)}
        if(e.age>=e.span)state(e,'recover',.35);return
      }
      if(e.state==='recover'){
        if(e.age>=e.span)state(e,'idle',1);return
      }
      if(e.state==='windup'){
        if(e.attack==='shoot'&&e.span-e.age>.25){
          e.aimX=p.x;e.aimY=p.y-13;e.dir=dir(p.x-e.x)
        }
        if(e.age>=e.span)this.launch(e);
        return
      }
      if(e.state==='wallEcho'){
        if(e.age<e.span)return;
        const x=e.x+e.dir*12;
        this.shots.push({kind:'wave',x,y:FLOOR-4,vx:e.dir*112,vy:0,team:0,age:0});
        this.burst('ground',x,FLOOR,'#ffcf73',.3);this.sound('slam');
        if(e.wallHits){
          state(e,'windup',.99,'slam');this.sound('warn')
        }else this.knightStun(e);
        return
      }
      if(e.state==='charge'){
        e.x=limit(e.x+e.dir*190*dt,28,300);
        if(canHit()&&p.y>FLOOR-31&&Math.abs(e.x-p.x)<25)strike();
        if((this.difficulty===8||this.difficulty>=4&&e.phase2)&&!e.folded&&
          (e.dir<0?e.x<=60:e.x>=268)){
          e.folded=true;e.dir*=-1;
          state(e,'windup',.83,'charge');this.sound('warn');this.hint('折返冲锋！',.8);
          return
        }
        if(e.x<=28||e.x>=300){
          this.shake=.19;this.freeze=.042;this.stats.wall++;
          this.burst('break',e.x+e.dir*17,e.y-25,'#ffcd6f',.46);
          this.sound('wall');
          if(this.difficulty>=2){
            e.dir=dir(164-e.x);e.wallHits=e.folded&&this.difficulty>=6?(this.difficulty===8?2:1):0;
            state(e,'wallEcho',.74);this.hint('撞墙余震   ·   跳过地波',.77)
          }else this.knightStun(e)
        }
        return
      }
      if(e.state==='pounce'||e.state==='bash'){
        const hop=e.state==='pounce',q=Math.min(1,e.age/e.span);
        this.moveEnemy(e,e.from+e.dir*(hop?38:32)*Math.sin(q*Math.PI/2));
        if(hop)e.y=base-10*4*q*(1-q);
        if(canHit()&&p.y>=e.y-e.h+2&&p.y<e.y+25&&Math.abs(e.x-p.x)<(hop?14:18))strike();
        if(q>=1){e.y=base;state(e,'recover',hop?.32:.51)}
        return
      }
      if(e.state==='shoot'||e.state==='slam'){
        if(e.state==='slam'&&canHit()&&forward>=-3&&forward<40&&p.y>FLOOR-22&&e.age<.13)strike();
        if(e.state==='slam'&&this.difficulty>=3&&!e.secondWave&&e.age>=.93){
          e.secondWave=true;this.sound('slam');this.shake=.10;
          const x=limit(e.x+e.dir*30,7,321);
          this.shots.push({kind:'wave',x,y:FLOOR-4,vx:e.dir*112,vy:0,team:0,age:0});
          this.burst('ground',x,FLOOR,'#d7abff',.29)
        }
        if(e.state==='shoot'&&(boss||e.kind==='duet')&&e.fired<(boss?(this.difficulty>=5?4:3):2)){
          if(e.age>=e.fired*.58){
            this.fire(e);e.fired++
          }else if(e.age<e.fired*.58-.2){
            e.aimX=p.x;e.aimY=p.y-13;e.dir=dir(p.x-e.x);
          }
        }
        if(e.age>=e.span){
          if(e.state==='slam'&&(e.wallHits||e.extraSlam)){
            if(e.wallHits&&--e.wallHits===0)this.knightStun(e);
            else{e.extraSlam=false;state(e,'windup',.82,'slam');this.sound('warn')}
          }else{state(e,'recover',boss?.64:.20);if(boss)e.cd=.94}
        }
        return
      }
      // Follow a fixed attack order. The next move changes only after a cue has begun.
      if(boss){
        if(!e.phase2&&e.hp<=e.maxHp*.5){
          e.phase2=true;e.pattern=2;this.hint(this.difficulty>=5?'半血 · 连续打回四枚音符':'半血 · 连续打回三枚音符',2.7);this.sound('warn');
        }
        const next=['charge','slam','shoot'][e.pattern];
        e.dir=step;
        if(next==='slam'&&dist>100&&e.age<1.55){
          e.x=limit(e.x+step*speed*dt,28,300);e.state='walk';return;
        }
        if(next!=='slam'&&dist<(next==='charge'?84:72)&&e.age<1.65&&((step<0&&e.x<300)||(step>0&&e.x>28))){
          e.x=limit(e.x-step*speed*dt,28,300);e.state='walk';return;
        }
        if(e.cd<=0){
          if(this.difficulty>=2){
            e.folded=false;e.wallHits=0;
            e.extraSlam=next==='slam'&&this.difficulty>=7&&e.phase2
          }
          this.prepare(e,next,next==='charge'?(e.phase2?.75:.94):next==='slam'?.88:.69);
          e.pattern=next==='charge'?1:next==='slam'&&e.phase2?2:0;
        }
        return
      }
      // A stagger during entry can leave the heavy on a side plinth.
      // Its two ground waves are only legal on the floor of the pit.
      if(e.kind==='heavy'&&e.ledge){this.changeLevel(e,null);return}
      e.transfer-=dt;
      if(e.kind!=='heavy'&&e.transfer<=0&&p.ground&&e.ledge!==p.support){
        if(e.ledge&&(!p.support||p.y>=base||(e.kind==='blob'&&dist>=45))){
          const landing=this.ledges.find(l=>posOn(l,e.x));
          this.changeLevel(e,landing!==e.ledge?landing||null:null);return;
        }
        if(this.config.valley&&!e.ledge&&p.support?.solid&&!isHorn(e)&&dist<102){
          this.changeLevel(e,p.support);return;
        }
        if(e.kind==='blob'&&p.support&&dist<45&&p.y<base&&
            this.enemy.filter(o=>o.hp&&o.ledge===p.support).length<3){
          this.changeLevel(e,p.support);return;
        }
      }
      if(step!==e.dir){
        e.turn+=dt;
        if(e.turn<(e.kind==='guard'&&e.shield?.55:.105)){e.state='idle';return}
        e.dir=step;e.turn=0;
      }else e.turn=0;
      const ranged=isHorn(e),target=ranged?295:e.kind==='guard'?49:47;
      if(this.canAttack(e)){
        if(isDrum(e)&&this.time-this.lastDrum>1.15){
          this.lastDrum=this.time;this.prepare(e,'drum',.95);this.sound('drumCue');return
        }
        if(e.kind==='tempo'&&e.live>=(e.nextSignal||0)){
          e.nextSignal=e.live+9;
          this.prepare(e,'signal',1.2);this.sound('tick');return
        }
        if(e.kind!=='tempo'&&!isDrum(e)&&dist<=target&&(ranged||Math.abs(base-p.y)<25)){
          const move=ranged?'shoot':e.kind==='guard'?'bash':'pounce';
          this.prepare(e,move,ranged?.75:move==='bash'?.8:.65);return;
        }
      }
      let steer=dist>(e.kind==='blob'?20:target-9)?step:0;
      if(e.kind==='tempo')steer=dist<72?-step:dist>146?step:0;
      if(ranged)steer=dist<95?-step:dist>194?step:0;
      else if(dist<15)steer=-step;
      if(this.config.pace&&(ranged||e.kind==='tempo')){
        const shield=this.enemy.find(g=>g.kind==='guard'&&g.hp>0&&g.shield&&g.state!=='spawn'&&
          Math.abs(g.y-e.y)<9&&dir(g.x-p.x)===dir(e.x-p.x));
        if(shield){
          const behind=limit(shield.x-43*step,18,310);
          steer=Math.abs(e.x-behind)>5?dir(behind-e.x):0;
        }
      }
      for(const other of this.enemy){
        if(e===other||!other.hp||isHorn(other)||ranged||other.state==='spawn'||other.state==='enter')continue;
        if(Math.abs(e.y-other.y)<14&&Math.abs(e.x-other.x)<13&&e.serial>other.serial)steer=dir(e.x-other.x);
      }
      e.state=steer?'walk':'idle';this.moveEnemy(e,e.x+steer*speed*dt);
    }
    conclude(win){
      if(this.finished)return;
      this.finished=true;this.pickup=null;this.starHeart=null;this.options=[];this.wind=0;this.windTime=0;this.phase=win?'win':'defeat';this.age=0;this.resetKeys();
      this.shots=[];this.hintTime=0;this.p.act=null;this.p.dash=0;this.p.vx=0;
      if(win){this.baseScore+=this.p.hp*100;this.finishHp=this.p.hp;this.p.hp=Math.min(this.p.maxHp,this.p.hp+2)}
      if(!this.practice){
        this.record(this.score);
        if(win&&this.startRoom===1&&this.room===rooms.length-1)this.complete(this.difficulty)
      }
    }
    finishRoom(){
      if(this.untouched){this.stats.clean++;this.points(200,this.p.x,this.p.y-38)}
      this.shots=[];this.hintTime=0;
      if(this.room===rooms.length-1){this.conclude(true);return}
      if(this.config.boss){
        this.healed=Math.min(2,this.p.maxHp-this.p.hp);this.p.hp+=this.healed;
        this.unlock(this.chapter+1);this.sound('unlock');
      }
      this.phase='clear';this.age=0;this.sound('clear');
      if(this.difficulty>1&&rewardRooms.has(this.room)&&this.rewards<8){
        const pool=Object.keys(upgrades).filter(k=>this.levels[k]<3);
        while(pool.length&&this.options.length<2){
          const i=Math.min(pool.length-1,Math.floor(this.random()*pool.length));
          this.options.push(pool.splice(i,1)[0])
        }
        if(this.options.length){this.phase='choice';this.resetKeys()}
      }
    }
    tick(){
      if(this.phase==='choice')return;
      const dt=DT,p=this.p;
      this.wall+=dt;
      if(this.freeze>1e-6){this.freeze=Math.max(0,this.freeze-dt);return}
      this.time+=dt;this.age+=dt;this.shake=Math.max(0,this.shake-dt);this.impact=Math.max(0,this.impact-dt);
      this.fx=this.fx.filter(o=>(o.age+=dt)<o.life);
      this.hintTime-=dt;this.tipTime-=dt;
      this.tempo=Math.max(0,this.tempo-dt);
      this.windTime=Math.max(0,this.windTime-dt);
      if(this.windTime===0)this.wind=0;
      if(this.finished){
        if(p.y<FLOOR&&!p.ground){p.vy+=G*dt;p.y=Math.min(FLOOR,p.y+p.vy*dt)}
        for(const e of this.enemy)if(!e.hp)e.age+=dt;
        return
      }
      if(this.phase==='travel'){
        if(this.age>=1.95)this.start(this.room+1);
        return
      }
      for(const key of ['dashCD','comboTime','inv','blink','land','stop','coyote','rebound','drop','stagger','boost']){
        p[key]=Math.max(0,p[key]-dt)
      }
      if(this.packs.length){
        this.refill-=dt;
        const count=this.enemy.filter(e=>e.hp>0).length;
        if(count===0||(this.refill<=0&&count<=6)){
          this.deploy(Math.min(this.packs.length,9-count));this.refill=.63;this.sound('wave')
        }
      }
      const live=this.phase==='battle'&&this.enemy.some(e=>e.hp>0&&e.state!=='spawn');
      if(live){
        p.spinCD=Math.max(0,p.spinCD-dt);p.summonCD=Math.max(0,p.summonCD-dt);
      }
      this.gate-=dt;
      if(this.spawnWait>=0){this.spawnWait-=dt;if(this.spawnWait<=0)this.spawnWave()}
      if(this.nextWave>=0){this.nextWave-=dt;if(this.nextWave<=0)this.spawnWave()}
      this.control(dt);this.tickAction(dt);this.tickHeart(dt);
      if(this.phase==='clear'){
        this.enemy=this.enemy.filter(e=>(e.age+=dt)<e.span);
        if(p.x>=304&&this.keys.has('right')&&this.age>(this.config.boss?1.65:this.room===19?1.45:.45)){
          this.phase='travel';this.age=0;this.pickup=null;this.starHeart=null;p.act=null;p.dir=1;this.resetKeys();this.sound('start');
        }
        return
      }
      if(this.mix)this.mix.tick(this,dt);
      for(const e of this.enemy){if(this.finished)break;this.enemyTick(e,dt)}
      if(!this.finished)this.projectiles(dt);
      this.enemy=this.enemy.filter(e=>e.hp>0||e.age<e.span);
      if(this.finished)return;
      if(!this.packs.length&&this.spawnWait<0&&this.nextWave<0&&this.enemy.every(e=>!e.hp)){
        this.shots=[];
        if(this.wave===this.config.waves.length)this.finishRoom();
        else this.nextWave=this.room===19&&this.wave===3?1.23:.79;
      }
    }
    snapshot(){
      const {p}=this;
      return {
        room:this.room,chapter:this.chapter,number:this.number,place:this.config.name,tempo:this.tempo,wind:this.wind,windTime:this.windTime,practice:this.practice,phase:this.phase,wave:this.wave,reserve:this.packs.length,age:this.age,score:this.score,baseScore:this.baseScore,time:this.time,
        difficulty:this.difficulty,levels:{...this.levels},options:this.options.slice(),starHeart:this.starHeart&&{...this.starHeart},
        air:{dashUsed:p.airDashUsed,cutUsed:p.airUsed,riseUsed:p.riseUsed,dashCD:p.dashCD},
        mix:this.mix&&this.mix.snapshot(),stats:{...this.stats},pickup:this.pickup&&{...this.pickup},platforms:this.platforms,freeze:this.freeze,inv:this.invulnerable(),
        hero:{x:p.x,y:p.y,dir:p.dir,hp:p.hp,maxHp:p.maxHp,vx:p.vx,vy:p.vy,ground:p.ground,platform:!!p.support,airJump:p.airJump,boost:p.boost,slam:p.plunged,rebound:p.rebound,
          action:p.act?.id||'',elapsed:p.act?.age||0,dash:p.dash,combo:p.next,energy:p.energy,spin:p.spinCD,summon:p.summonCD,inv:p.inv},
        enemies:this.enemy.map(e=>({...e})),shots:this.shots.map(({touched,...s})=>({...s}))
      }
    }
  }
  const {cos,sin}=Math;
  return {mixHeight,Run,Mixer,rewardRooms,rooms,units,actions,DT,FLOOR,chapters,difficulties,upgrades,arrangement};
})();
