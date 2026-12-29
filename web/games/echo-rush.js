// 回声突围 by @Zwdmw001. Both hosts use the same simulation and pixel artwork.
'use strict';
globalThis.mikuArcade.define('echo-rush', '回声突围', '方向键移动 · 1–3 强化', 390, ({
  root,screen,stage,$,all,random,reduced,frameDue,fields,set,announce,records,record,best,rival,pad,
  wake,chirp,chime,sound,simulate,pixels,art,item,image
}) => {
  const W=328,H=212, ink='#100e30', aqua='#75ffe1', butter='#fff4cb', pink='#ff76a7',sun='#ffdc66';
  const round=Math.round, sin=Math.sin, cos=Math.cos, pi=Math.PI;
  let scene='home',modal='',game=null,frozen='',last=0,redraw=true;
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const randInt=(lo,hi)=>lo+Math.floor(random()*(hi-lo+1));
  // One run. All simulation coordinates are logical screen pixels.
  const STEP=1/60,TAU=2*pi,topY=28,baseY=186;
  const waves=[
    {goal:45,opening:5,batch:1,interval:.60,pace:1},
    {goal:105,opening:9,batch:2,interval:.52,pace:1.2},
    {goal:220,opening:17,batch:4,interval:.41,pace:1.60},
    {goal:null,opening:6,batch:3,interval:.50,pace:1.65}
  ];
  const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  const fmtTime=t=>pad(Math.floor(t/60),2)+':'+pad(Math.floor(t%60),2);
  const keys=new Set();
  let stick=null,unlock=0;
  const skillData={
    chord:['多重和声','duet',3,'同时多发出','1 枚音符',pink],
    power:['高音爆发','star',6,'每枚音符','伤害 +1',sun],
    tempo:['加快节拍','speed',5,'音符发射','间隔缩短 16%',aqua],
    pierce:['穿透音阶','beam',3,'音符额外','穿透 1 个敌人',aqua],
    vinyl:['环绕唱片','disc',4,'增加 1 张唱片','旋转清除近敌','#c5acff'],
    bass:['低音震荡','speaker',4,'周期声波','提升范围和伤害',pink],
    surge:['电音连锁','boost',4,'音符命中后','弹向附近敌人',sun],
    guard:['护盾','shield',3,'抵挡一次伤害','护盾自动充能',aqua],
    speed:['轻快舞步','speed',3,'移动速度','提升 12%',aqua],
    reach:['强力磁场','magnet',3,'拾取范围 +22','多获得 10% 经验',pink],
    vitality:['活力应援','heart',4,'生命上限 +1','回复 2 点生命',pink],
    crowd:['热烈返场','ghost',3,'安可充能','速度提升 25%',sun],
  };
  // Attribute cards can be taken repeatedly, but only fill vacant choices.
  const statData={
    strength:['音量微调','star',null,'全伤害','+5%',sun],
    cadence:['节拍微调','duet',null,'音符射速','+4%',pink],
    stepUp:['轻盈步伐','speed',null,'移动速度','+3%',aqua],
    pull:['磁场延伸','magnet',null,'拾取范围','+4 像素','#c5acff'],
    heartUp:['体力储备','heart',null,'生命上限 +1','回复 1 点生命',pink],
  };
  const statKeys=Object.keys(statData);
  const cards={...skillData,...statData};
  const encoreDuration=4;
  const skillKeys=Object.keys(skillData);
  const attacks=skillKeys.slice(0,7);
  const delayFor=s=>.34*Math.pow(.84,s.perks.tempo)/(1+.04*s.perks.cadence);
  const needed=s=>12*s.level;
  const manaGain=s=>1+s.perks.crowd*.25;
  // Only the three gold skills are rarer early on. Fallback attributes stay uniform.
  const goldSkills=new Set(['power','surge','crowd']);
  function pickOne(ids,goldWeight=1){
    if(goldWeight===1)return ids[Math.floor(random()*ids.length)];
    const weight=id=>goldSkills.has(id)?goldWeight:1;
    let draw=random()*ids.reduce((sum,id)=>sum+weight(id),0);
    for(const id of ids){
      draw-=weight(id);
      if(draw<0)return id;
    }
    return ids.at(-1);
  }
  const palette=[aqua,pink,sun,'#afa3ff'];
  const soundScale=[523.25,587.33,659.25,783.99,880,1046.5,880,783.99];
  const news=$('.er-news'),choicePane=$('.er-options'),encoreBtn=$('.encore'),xpFill=$('.er-xp i'),energyFill=$('.encore i');
  const leadNotice='超过 Miku！';
  function message(text,life=1.35){
    game.message=text;game.messageTime=life;announce(text);
  }
  function rollSkills(s){
    let eligible=skillKeys.filter(id=>s.perks[id]<skillData[id][2]);
    // Keep the original bonus, but only include the charge card in one pool out of four.
    if(eligible.length>3&&eligible.includes('crowd')&&random()<.75)
      eligible=eligible.filter(id=>id!=='crowd');
    // A quarter of normal weight through Lv.4, then restore it by Lv.9.
    const goldWeight=Math.min(1,.25+.15*Math.max(0,s.level-4));
    const offensive=eligible.filter(id=>attacks.includes(id));
    const bag=offensive.length?[pickOne(offensive,goldWeight)]:[];
    while(bag.length<Math.min(3,eligible.length)){
      bag.push(pickOne(eligible.filter(id=>!bag.includes(id)),goldWeight));
    }
    while(bag.length<3)bag.push(pickOne(statKeys.filter(id=>!bag.includes(id))));
    return bag;
  }
  function choiceInfo(id) {
    const [name,iconId,max,a,b,tint]=cards[id],rank=game.perks[id]+1;
    let descA=a,descB=b;
    if(id==='bass'){descA='每 '+(4.2-.5*rank).toFixed(1)+' 秒震荡';descB='范围伤害 '+(4+3*rank)}
    if(id==='surge'){descA='命中时传导';descB='最多 '+rank+' 个目标'}
    if(id==='guard')descB='每 '+(20-4*rank)+' 秒恢复';
    return {name,iconId,max,rank,tint,descA,descB};
  }
  function showChoices(){
    const s=game;
    const bag=rollSkills(s);
    s.choices=bag;scene='pick';unlock=root?performance.now()+200:.2;resetInputs();
    if(!root){chime([659,880,1047],.066);return}
    choicePane.replaceChildren();
    set('newLevel','LV.'+pad(s.level,2));
    for(const [i,id] of bag.entries()){
      const {name,iconId,max,rank,tint,descA,descB}=choiceInfo(id);
      const btn=document.createElement('button');btn.type='button';btn.style.setProperty('--tint',tint);
      btn.innerHTML='<em>'+(i+1)+'</em><canvas width="16" height="16"></canvas><strong></strong><small></small><span></span>';
      const artBox=btn.querySelector('canvas');
      if(iconId==='heart')artBox.width=artBox.height=10;
      item(artBox.getContext('2d'),iconId,0,0);
      btn.querySelector('strong').textContent=name;
      btn.querySelector('small').textContent=max===null?'属性 · 第 '+rank+' 次':(rank===1?'NEW':'LV.'+(rank-1)+' →')+' '+rank+'/'+max;
      const desc=btn.querySelector('span');
      desc.append(descA,document.createElement('br'),descB);
      btn.addEventListener('click',()=>choose(i));
      choicePane.appendChild(btn);
    }
    sync();chime([659,880,1047],.066);announce('升级，请选择强化');
  }
  function choose(i){
    if(scene!=='pick'||(root?performance.now()<unlock:unlock>0))return;
    const s=game,id=s.choices[i];
    if(!id)return;
    s.perks[id]++;
    if(id==='heartUp'){s.maxHp++;s.hp++}
    if(id==='vitality'){s.maxHp++;s.hp=Math.min(s.maxHp,s.hp+2)}
    if(id==='guard')s.guard=0;
    if(id==='bass')s.bassCD=.12;
    s.inv=Math.max(.7,s.inv);s.selectLock=.8;s.choices=[];scene='run';
    chime([784,1175],.05);sync();
  }
  function begin(){
    game={
      x:164,y:107,face:1,r:5,hp:6,maxHp:6,inv:1.7,guard:0,walk:0,moving:false,
      score:0,best:best(),rival:rival(),kills:0,xp:0,level:1,energy:0,damage:0,win:false,
      t:0,acc:0,floor:1,wave:0,clock:0,spawnCD:0,serial:0,encoreLeft:0,rest:0,fireCD:.25,bassCD:0,selectLock:0,
      enemies:[],tones:[],noise:[],loot:[],fx:[],perks:Object.fromEntries(Object.keys(cards).map(k=>[k,0])),
      choices:[],message:'',messageTime:0,magnet:0,beat:0,freeze:0,shake:0,ending:0
    };
    scene='run';modal='';resetInputs();sync();nextWave();chime([392,523,659,784],.075);
  }
  function nextWave(){
    const s=game;
    if(s.enemies.length)return;
    if(s.wave===waves.length){s.floor++;s.wave=0}
    s.wave++;s.waveStart=s.kills;s.spawned=0;s.clock=0;s.spawnCD=1.1;
    s.inv=Math.max(s.inv,1.1);s.noise=[];s.tones=[];s.fx=[];s.boss=null;
    const extra=s.floor-1;
    s.hpScale=1.25**extra;
    // Gradually reduce the pace increments to leave room for dodging.
    s.speedScale=1+.7*extra/(6+extra);
    const first=s.floor===1&&s.wave===1;
    if(!first){
      s.hp=Math.min(s.hp+1,s.maxHp);
      s.magnet=1.4;s.energy=Math.min(100,s.energy+10);
      chime([659,784,1047],.06);
    }
    if(s.wave===waves.length){
      message('第 '+s.floor+' 层 · 失真之王',1.9);
      spawn(5,s.x>164?54:274,106);s.spawnCD=1;
    }else{
      message(first?'移动走位 · 自动发出音符':'第 '+s.floor+' 层 · 第 '+s.wave+' 波',1.65);
    }
    spawnBatch(waves[s.wave-1].opening,true);
  }
  function spawnBatch(requested,opening=false){
    const s=game,goal=waves[s.wave-1].goal;
    if(s.boss?.hp<=0)return;
    const count=Math.min(requested,72-s.enemies.length,goal===null?Infinity:goal-s.spawned);
    for(let i=0;i<count;i++)spawn(opening&&!s.boss&&i<3?0:enemyKind());
  }
  function finish(win,reason){
    const s=game;if(scene!=='run'&&scene!=='paused')return;
    s.win=win;s.ending=win ? .55 : .72;
    record(s.score,s.floor);resetInputs();
    set('cause','第 '+s.floor+' 层 · '+(s.score>s.best?'新纪录！':reason));set('total',pad(s.score));
    set('cleared',s.kills);set('duration',fmtTime(s.t));set('finalLevel',s.level);
    scene='ending';s.messageTime=0;
    spray(s.x,s.y,win?sun:pink,30,80);sync();
    chime(win?[523,659,784,1047,1319,1568]:[440,392,294,196],.103);
    announce(reason+'，得分 '+s.score);
  }
  // Noise creatures: hop, flutter, bass, static, rush and the final amplifier.
  function enemyKind(){
    const w=[0,1,3,5,4][game.wave],r=random();
    if(w>=5&&r<.115)return 4;
    if(w>=4&&r<.23)return 3;
    if(w>=3&&r<.44)return 2;
    return w>=2&&r<.72?1:0;
  }
  function spawn(kind,x,y){
    const s=game,w=Math.min(6,s.wave),id=++s.serial;
    if(x===undefined){
      for(let j=0;j<10;j++){
        const d=randInt(0,3);
        x=d===0?-10:d===1?338:randInt(8,320);
        y=d===2?18:d===3?196:randInt(36,179);
        if(distance({x,y},s)>83)break;
      }
    }
    const hp=[1+w,Math.ceil((1+w)*.72),(1+w)*2.6,2+w,2*w,185][kind]*s.hpScale;
    const e={id,kind,x,y,hp,maxHp:hp,r:[5,4,8,6,6,15][kind],
      speed:[13+2.25*w,26+w*2.3,10+w*1.45,15+w,20+w*2,14][kind]*(kind===5?1:waves[s.wave-1].pace)*s.speedScale,
      t:0,flash:0,contact:0,wait:kind===5?2:1.3+random()*1.7,warning:0,
      rush:0,angle:0,pattern:0,vx:0,vy:0};
    s.enemies.push(e);
    if(kind===5)s.boss=e;else s.spawned++;
  }
  function spray(x,y,color,count,speed=45){
    const s=game;if(reduced)return;
    for(let i=0;i<count&&s.fx.length<115;i++){
      const dir=(i*2.4+s.t*3),v=speed*(.4+(i*7%11)/14);
      s.fx.push({x,y,color,vx:cos(dir)*v,vy:sin(dir)*v,t:.19+.05*(i%4)});
    }
  }
  function damage(e,value,dir=0,push=0){
    if(e.hp<=0)return;
    e.hp-=value*(1+.05*game.perks.strength);e.flash=.07;
    if(push&&e.kind!==5){e.vx+=cos(dir)*push;e.vy+=sin(dir)*push}
    if(e.hp>0)return;
    const s=game,prev=s.score;
    s.kills++;s.score+=[10,10,30,20,20,1500][e.kind];
    if(prev<=s.rival&&s.score>s.rival)message(leadNotice,1.3);
    if(!s.encoreLeft)s.energy=Math.min(100,s.energy+1.65*manaGain(s));
    spray(e.x,e.y,e.kind===0?pink:e.kind===1?'#be98ff':sun,e.kind===5?30:5);
    if(e.kind===5){
      if(s.enemies.some(m=>m.hp>0))message('首领已倒下 · 清除剩余小怪',1.4);
      return;
    }
    const x=clamp(e.x,10,318),y=clamp(e.y,37,177);
    s.loot.push({x,y,age:0,kind:0,value:[1,1,3,2,2][e.kind]});
    if(s.kills%63===0||s.kills%46===0&&s.hp<=2)s.loot.push({x,y:y-4,age:0,kind:1});
    else if(s.kills%38===0)s.loot.push({x,y:y+3,age:0,kind:2});
    if(s.loot.length>145)s.loot.splice(0,1);
    if(s.t-s.damage>.09){chirp(185+(e.id%4)*36,.058,0,'triangle',.105);s.damage=s.t}
  }
  function hurt(){
    const s=game;if(s.inv>0||scene!=='run')return;
    if(s.perks.guard&&s.guard<=0){
      s.guard=20-4*s.perks.guard;chime([1109,831],.065);spray(s.x,s.y,aqua,14);
    }else{
      s.hp--;s.shake=.21;chime([215,146],.062);spray(s.x,s.y,pink,10);
    }
    s.inv=1.18;
    for(const e of s.enemies)if(e.kind!==5&&distance(e,s)<30){
      const a=Math.atan2(e.y-s.y,e.x-s.x);
      e.vx=cos(a)*135;e.vy=sin(a)*135;
    }
    if(s.hp<=0)finish(false,'演出结束');
  }
  function fireNoise(e,angle,v){
    if(game.noise.length<78)game.noise.push({x:e.x,y:e.y,vx:cos(angle)*v,vy:sin(angle)*v,t:6});
  }
  function moveEnemy(e,dt){
    const s=game,dist=distance(s,e);
    const a=Math.atan2(s.y-e.y,s.x-e.x);
    let heading=a,spd=e.speed;
    e.t+=dt;e.flash=Math.max(0,e.flash-dt);e.contact-=dt;e.wait-=dt;
    if(e.kind===1)heading+=.6*sin(e.t*5.5+e.id);
    if(e.kind===3){
      if(dist<83&&e.x>=11&&e.x<=317&&e.y>=37&&e.y<=177)spd=0;
      if(e.wait<=0&&e.x>0&&e.x<W&&e.y>=topY&&e.y<baseY){fireNoise(e,a,52);e.wait=3.3}
    }
    if(e.kind===4||e.kind===5){
      const boss=e.kind===5;
      if(e.rush>0){
        e.rush=Math.max(0,e.rush-dt);
        spd=boss?143:112;heading=e.angle;
      }else if(e.warning>0){
        e.warning=Math.max(0,e.warning-dt);spd=0;
        if(e.warning===0){
          if(!boss||e.pattern%3===2){e.rush=boss ? .78 : .62}
          else{
            const n=e.hp>e.maxHp*.5?9:13;
            for(let i=0;i<n;i++)fireNoise(e,e.angle+TAU*i/n,37+4*(e.pattern%3));
            if(e.pattern%3===1)for(let i=-1;i<=1;i++)fireNoise(e,a+i*.23,64);
          }
          e.pattern++;e.wait=boss?(e.hp>e.maxHp*.5?2.4:1.55):3.4;
        }
      }else if(e.wait<=0&&dist<235){
        e.angle=a;e.warning=boss ? .92 : .68;
      }
    }
    e.x+=(cos(heading)*spd+e.vx)*dt;e.y+=(sin(heading)*spd+e.vy)*dt;
    e.vx*=.86;e.vy*=.86;
    if(e.kind===5){e.x=clamp(e.x,24,304);e.y=clamp(e.y,52,163)}
    else{e.x=clamp(e.x,-12,340);e.y=clamp(e.y,14,198)}
    if(dist<e.r+s.r&&!e.warning)hurt();
  }
  // A local spatial grid keeps the crowd from stacking into one sprite.
  const bins=Array.from({length:26*14},()=>[]);
  function separate(){
    for(const b of bins)b.length=0;
    for(const e of game.enemies){
      const bin=Math.floor((e.y+8)/16)*26+Math.floor((e.x+32)/16);
      for(const n of [-27,-26,-25,-1,0,1,25,26,27]){
        for(const o of bins[bin+n]){
          const dx=e.x-o.x,dy=e.y-o.y,min=(o.r+e.r)*.88;
          if(dx*dx+dy*dy>=min*min)continue;
          const d=Math.sqrt(dx*dx+dy*dy)||.01,k=.23*(min-d)/d;
          if(o.kind!==5){o.x-=dx*k;o.y-=dy*k}
          if(e.kind!==5){e.x+=dx*k;e.y+=dy*k}
        }
      }
      bins[bin].push(e);
    }
  }
  function nearest(from,except,max=450){
    let target=null,d2=max*max;
    for(const e of game.enemies){
      if(e.hp<=0||except?.includes(e.id))continue;
      const k=(e.x-from.x)**2+(e.y-from.y)**2;
      if(k<d2){target=e;d2=k}
    }
    return target;
  }
  function hitTone(note,e){
    const s=game,k=s.perks;
    note.hit.push(e.id);
    damage(e,2.7+k.power,note.angle,22);
    if(k.surge){
      let prior=e;const affected=[e.id];
      for(let i=0;i<k.surge;i++){
        const other=nearest(prior,affected,41);
        if(!other)break;
        affected.push(other.id);
        if(s.fx.length<125)s.fx.push({x:prior.x,y:prior.y,toX:other.x,toY:other.y,arc:true,t:.115});
        damage(other,1+Math.ceil(k.power*.5));prior=other;
      }
    }
  }
  function cast(dt){
    const s=game,k=s.perks;
    s.fireCD-=dt*(s.encoreLeft>0?1.5:1);s.bassCD-=dt;
    if(s.fireCD<=0){
      const chosen=[];
      for(let i=0;i<=k.chord;i++){
        const e=nearest(s,chosen)||nearest(s);
        if(!e)break;
        chosen.push(e.id);
        // Aim once at launch, even if the target disappears mid-flight.
        const a=Math.atan2(e.y-s.y,e.x-s.x);
        s.tones.push({x:s.x,y:s.y,angle:a,hit:[],life:1.85});
      }
      if(chosen.length)s.fireCD=delayFor(s);
    }
    for(const b of s.tones){
      b.life-=dt;
      b.x+=cos(b.angle)*192*dt;b.y+=sin(b.angle)*192*dt;
      for(const e of s.enemies){
        if(e.hp<=0||b.hit.includes(e.id)||Math.abs(e.x-b.x)>e.r+3)continue;
        if(distance(e,b)<=e.r+3){
          hitTone(b,e);
          if(b.hit.length>k.pierce){b.life=0;break}
        }
      }
    }
    s.tones=s.tones.filter(z=>z.life>0&&z.x>-14&&z.x<342&&z.y>13&&z.y<200);
    if(k.bass&&s.bassCD<=0&&s.enemies.some(e=>distance(e,s)<43+7*k.bass)){
      const r=43+7*k.bass;
      s.bassCD=4.2-.5*k.bass;
      s.fx.push({circle:true,x:s.x,y:s.y,t:.35,r,color:'#fe97df'});
      for(const e of s.enemies)if(distance(e,s)<r+e.r)damage(e,4+3*k.bass,Math.atan2(e.y-s.y,e.x-s.x),100);
      chirp(93,.22,0,'triangle',.26);
    }
    for(let i=0;i<k.vinyl;i++){
      const d=discPos(i);
      for(const e of s.enemies)if(e.contact<=0&&distance(e,d)<e.r+5){
        damage(e,4+Math.floor(k.power/2),Math.atan2(e.y-s.y,e.x-s.x),72);e.contact=.24;
      }
    }
  }
  function discPos(i){
    const a=game.t*3.85+i*TAU/game.perks.vinyl;
    return {x:game.x+cos(a)*27,y:game.y+sin(a)*27};
  }
  function encore(){
    const s=game;
    if(scene!=='run'||s.energy<100||s.encoreLeft>0||!s.enemies.length)return;
    s.energy=0;s.encoreLeft=encoreDuration;
    message('安可 · 射速 +50%  移速 +25%',1.2);chime([523,659,784,988,1047],.053);
  }
  function gather(dt){
    const s=game;
    for(const a of s.loot){
      a.age+=dt;
      const d=distance(a,s);
      if(d<=10){
        a.gone=true;
        if(a.kind===1){s.hp=Math.min(s.maxHp,s.hp+1);chime([1047,1319]);spray(s.x,s.y,pink,6)}
        else if(a.kind===2){s.magnet=2;chirp(880,.19)}
        else{s.xp+=a.value*(1+.1*s.perks.reach)}
      }else if(a.moving||d<65+22*s.perks.reach+4*s.perks.pull||s.magnet>0){
        a.moving=true;const m=Math.min(1,(s.magnet>0?328:142)*dt/d);
        a.x+=(s.x-a.x)*m;a.y+=(s.y-a.y)*m;
      }
    }
    s.loot=s.loot.filter(a=>!a.gone&&a.age<23);
    if(s.xp+1e-6>=needed(s)&&s.selectLock<=0){
      s.xp=Math.max(0,s.xp-needed(s));s.level++;showChoices();
    }
  }
  function active(){return ['run','pick','paused','ending'].includes(scene)}
  function sync(){
    if(!root)return;
    for(const el of all('[data-screen]')){
      const id=el.dataset.screen;
      el.hidden=!(id===scene||id==='game'&&active()||id===modal);
      el.inert=!!modal?id!==modal:id==='game'&&scene!=='run';
    }
    stage.toggleAttribute('data-active',active());
    $('.ll-bar').hidden=!!modal||['paused','pick','ending'].includes(scene);
    for(const btn of all('.ll-bar button')){
      const a=btn.dataset.act;btn.hidden=a==='pause'?scene!=='run':a!=='sound'&&active();
    }
    redraw=true;last=performance.now();
  }
  function movement(dt){
    const s=game;
    const has=(a,b)=>Number(keys.has(a)||keys.has(b));
    let x=has('KeyD','ArrowRight')-has('KeyA','ArrowLeft');
    let y=has('KeyS','ArrowDown')-has('KeyW','ArrowUp');
    if(stick&&!(x||y)){
      x=(stick.x-stick.bx)/14;y=(stick.y-stick.by)/14;
      if(Math.hypot(x,y)<.14){x=0;y=0}
    }
    const amount=dt*68*(1+.12*s.perks.speed)*(1+.03*s.perks.stepUp)*(s.encoreLeft>0?1.25:1)/Math.max(1,Math.hypot(x,y));
    s.moving=!!(x||y);if(x)s.face=Math.sign(x);
    if(s.moving)s.walk+=dt*12;
    s.x=clamp(s.x+amount*x,12,316);s.y=clamp(s.y+amount*y,39,174);
  }
  function tick(dt){
    const s=game;
    if(s.freeze>0){s.freeze=Math.max(0,s.freeze-dt);return}
    s.t+=dt;s.clock+=dt;
    for(const key of ['guard','inv','selectLock','messageTime','magnet','shake'])s[key]=Math.max(0,s[key]-dt);
    for(const p of s.fx){
      if(p.vx!==undefined){p.x+=p.vx*dt;p.y+=p.vy*dt}
      p.t-=dt;
    }
    s.fx=s.fx.filter(f=>f.t>0);
    movement(dt);
    if(s.rest>0){
      s.rest=Math.max(0,s.rest-dt);
      if(s.rest===0)nextWave();else gather(dt);
      return;
    }
    const wave=waves[s.wave-1];
    if(s.beat<=0){
      s.beat=60/Math.min(155,98+s.wave*8);
      const k=Math.floor(s.t/s.beat)%8;
      chirp(soundScale[k]/4,.23,0,'triangle',.082);
      if(k%2===0)chirp(soundScale[(k+s.wave)%8]/2,.16,.055,'triangle',.046);
    }
    s.beat-=dt;
    if(!s.encoreLeft)s.energy=Math.min(100,s.energy+dt*1.45*manaGain(s));
    s.spawnCD-=dt;
    if(s.spawnCD<=0){
      const count=wave.batch+Number(!s.boss&&s.clock%9<1.1);
      spawnBatch(count);
      s.spawnCD=wave.interval*(.94+random()*.18);
    }
    for(const e of s.enemies){
      if(e.hp>0)moveEnemy(e,dt);
      if(scene!=='run')return;
    }
    separate();
    for(const b of s.noise){
      b.x+=b.vx*dt;b.y+=b.vy*dt;b.t-=dt;
      if(distance(b,s)<7.2){hurt();b.t=0}
      if(scene!=='run')return;
    }
    s.noise=s.noise.filter(b=>b.t>0&&b.x>0&&b.x<W&&b.y>topY&&b.y<baseY);
    cast(dt);s.enemies=s.enemies.filter(e=>e.hp>0);
    if(s.encoreLeft>0)s.encoreLeft=s.encoreLeft<=dt+1e-8?0:s.encoreLeft-dt;
    // Depleting the spawn budget only stops new arrivals. Wait for the last survivor.
    const exhausted=s.boss?s.boss.hp<=0:s.spawned===wave.goal;
    if(exhausted&&!s.enemies.length){
      s.rest=1;s.noise=[];s.tones=[];s.magnet=1.4;
      message(s.boss?'第 '+s.floor+' 层完成 · 下一层':'本波清空',.95);
    }else if(s.energy>=100)encore();
    gather(dt);
  }
  function update(dt){
    if(!root&&scene==='pick')unlock=Math.max(0,unlock-dt);
    const s=game;if(scene==='ending'){
      s.ending-=dt;
      if(s.ending<=0){scene='finish';sync()}
      return;
    }
    if(scene!=='run')return;
    s.acc+=dt;
    while(s.acc>=STEP&&scene==='run'){s.acc-=STEP;tick(STEP)}
  }
  function waveText(s) {
    const status=s.boss
      ? (s.boss.hp>0?'首领 '+Math.ceil(100*s.boss.hp/s.boss.maxHp)+'%':'剩余 '+s.enemies.length)
      : s.wave+' 波 · '+(s.kills-s.waveStart)+'/'+waves[s.wave-1].goal;
    return s.floor+' 层 · '+status;
  }
  function encoreText(s) {
    return s.encoreLeft>0?'安可 '+(Math.ceil(s.encoreLeft*10)/10).toFixed(1)+'s':'安可 '+Math.floor(s.energy)+'%';
  }
  function resetInputs(){stick=null;keys.clear()}
  function pause(){
    if(scene!=='run')return;
    resetInputs();scene='paused';
    if(!root)return;
    const s=game,panel=$('.er-loadout');panel.replaceChildren();
    set('stats','第 '+s.floor+' 层 · 等级 '+s.level+' · 清除 '+s.kills+' · Miku '+rival()+' 分');
    for(const id of Object.keys(cards)){
      const k=s.perks[id];if(!k)continue;
      const [name,key]=cards[id],span=document.createElement('span'),canvas=document.createElement('canvas');
      canvas.width=canvas.height=key==='heart'?10:16;
      item(canvas.getContext('2d'),key,0,0);
      span.append(canvas,name+' '+k);panel.append(span);
    }
    if(!panel.childElementCount)panel.textContent='拾取晶片，解锁本局强化';
    sync();announce('已暂停');
  }
  function resume(){
    if(scene!=='paused')return;
    scene='run';game.freeze=.6;game.inv=Math.max(.45,game.inv);sync();wake();chirp(660);
  }
  function suspend(){resetInputs();pause()}
  const directions=['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','KeyW','KeyA','KeyS','KeyD'];

  function createArt() {
    const {g,rect,span,box,oval,dotStar,sprite,pigments,txt,banner,makeLayer,seed,line,poly,spiral}=pixels(screen);
    const big={
    B:['1111110','1111111','1100011','1111110','1111110','1100011','1111111','1111110'],
    A:['0111110','1111111','1100011','1100011','1111111','1111111','1100011','1100011'],
    C:['0111111','1111111','1100000','1100000','1100000','1100000','1111111','0111111'],
    H:['1100011','1100011','1100011','1111111','1111111','1100011','1100011','1100011'],
    O:['0111110','1111111','1100011','1100011','1100011','1100011','1111111','0111110'],
    R:['1111110','1111111','1100011','1111110','1111100','1101110','1100111','1100011'],
    U:['1100011','1100011','1100011','1100011','1100011','1100011','1111111','0111110'],
    S:['0111111','1111111','1100000','1111110','0111111','0000011','1111111','1111110'],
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
    const logoPlate=makeLayer(c=>{
      g.clearRect(0,0,W,H);
      logo('ECHO',39,['#ffffff','#fff9e7','#ffe9b1','#f5ae60']);
      logo('RUSH',78,['#e5fff7','#96ffe0','#47e7dc','#268cb5']);
      c.drawImage(screen,0,0);
      const bmp=c.getImageData(0,0,W,H);
      for(let i=0;i<bmp.data.length;i+=4)if(!(bmp.data[i]+bmp.data[i+1]+bmp.data[i+2]))bmp.data[i+3]=0;
      c.putImageData(bmp,0,0);
    });
    const portrait=image('portrait'),pawn=image('pawn');
    const hairDeep='#10486a',slate='#514c79',white='#f5f6fa',red='#ed3776';
    // Neon concert stage and the singer on the title screen.
    const venue=makeLayer(c=>{
      const gradient=c.createLinearGradient(0,0,0,185);
      ['#131036','#361868','#8d329a','#f65293','#401b78'].forEach((v,i)=>gradient.addColorStop(i*.25,v));
      rect(0,0,W,H,gradient,c);
      const rand=seed(39);
      for(let j=0;j<190;j++)rect(rand()*328,rand()*142,1,1,['#915cc3','#ff93c2','#6762b4'][j%3],c);
      for(let x=0;x<328;x+=6){
        const n=round(7+rand()*48);
        for(let h=0;h<n;h+=4)rect(x,149-h,4,3,h>40?'#ff9faf':h>18?'#eb5493':'#863aae',c);
      }
      for(const x of [6,156,310]){
        rect(x-3,0,10,161,'#271347',c);
        for(let y=0;y<184;y+=10){
          rect(x-2,y,9,1,'#522464',c);
          line(c,x-2,y,x+5,y+9,1,'#623676');
        }
      }
      rect(0,152,W,39,'#201343',c);
      for(let i=-5;i<16;i++)line(c,30*i,152,i*54-130,191,1,'#6d3892');
      for(const y of [152,157,165,179])rect(0,y,W,1,'#833d9f',c);
      rect(0,150,W,2,'#ff98cb',c);
    });
    function concert(t){
      g.drawImage(venue,0,0);
      for(const [x,d,color] of [[14,1,'#f887d435'],[161,1,'#44fffc42'],[310,-1,'#fdf0ad50'],[90,-1,'#44eafa35']]){
        const end=x+d*(80+40*sin(t*1.2+x));
        poly(g,[[x-3,0],[x+4,0],[end+50,158],[end-50,158]],color);
        poly(g,[[x-1,0],[x+2,0],[end+7,149],[end-20,149]],'#fff5e213');
      }
      for(let i=0;i<84;i++){
        const x=4*i,y=157+(i*7%24),w=sin(i+t*3);
        oval(x,y+9,4,4,'#1a123b');
        rect(x-4,y+10,9,20,ink);
        const c=palette[(i*17+(i>>2))%4];
        if(i%3!==0)line(g,x,y+3,x+w*4,y-5,2,c);
      }
      for(let j=0;j<26;j++){
        const x=(j*107+15+sin(t+j)*4)%W,y=(j*17+t*(6+j%8))%167;
        if(j%3===0)dotStar(x,y,2,palette[j%4]);else rect(x,y,2,3,palette[j%4]);
      }
    }
    function singer(t,lose){
      const beat=reduced?0:sin(t*4),lift=Math.max(0,round(beat*2));
      oval(242,180,39,5,'#241331');
      g.save();
      g.translate(166,35+round(beat*2));
      if(!lift)g.drawImage(portrait,0,0);
      else{
        // Only move the boot. Keep the hem and both hair tips intact.
        g.drawImage(portrait,0,0,162,138,0,0,162,138);
        g.drawImage(portrait,0,138,84,13,0,138,84,13);
        g.drawImage(portrait,84,138,19,13,84,138-lift,19,13);
        g.drawImage(portrait,103,138,59,13,103,138,59,13);
      }
      if(lose){
        for(const x of [64,97]){
          oval(x,72,11,11,ink);
          spiral(x,72,t);
        }
      }else if(!reduced&&t%4.8>4.62){
        // Trace each cheek so that a blink leaves the fringe and the mic visible.
        const skin='#ffe9df';
        poly(g,[[49,65],[61,55],[70,55],[76,65],[77,77],[71,85],[56,85],[49,77]],skin);
        poly(g,[[84,65],[91,55],[102,55],[112,64],[111,76],[104,85],[89,85],[84,78]],skin);
        for(const x of [64,97]){
          span(x-10,72,21,ink);
          rect(x-8,70,17,2,ink);
          rect(x-4,69,9,1,ink);
        }
      }
      if(!lose&&!reduced&&beat>.22)dotStar(124,71,round(beat*4),butter);
      g.restore();
    }
    function titleWorld(t,finish){
      concert(t);
      for(let j=0;j<5;j++){const h=round(6+4*sin(5*t+j*2));rect(11+j*3,16-(h>>1),2,h,j===4?pink:aqua)}
      txt('MIKU ARCADE',31,13,1,'#f4f5ff',1);
      if(!finish){
        g.drawImage(logoPlate,0,0);
        box(33,126,103,19,3,ink);box(35,128,99,15,2,'#4a307d');
        for(const x of [43,126])dotStar(x,135,3,sun);
        dotStar(33,42,3,'#fff');dotStar(135,89,3,butter);
        item(g,'coin',163,20+round(2*sin(t*2)));
      }else{
        const win=game.win;
        banner(win?'LIVE':'GAME',84,36,3,butter);banner('OVER',84,60,3,win?aqua:pink);
        box(24,87,121,59,2,'#211b50');span(28,87,113,'#7a549b');span(28,145,113,'#654488');
      }
      box(26,154,117,32,3,ink);
      singer(t,finish&&!game.win);
      for(const [x,y,s] of [[160,137,1],[285,135,2]])item(g,'ghost',x,y+round(3*sin(t*3+x)),s);
      rect(0,190,W,22,'#171535');span(0,190,W,'#8d80c0');
    }
    function hud(){
      const s=game;
      set('hp',s.hp+'/'+s.maxHp);set('score',pad(s.score));set('kills',s.kills);
      set('wave',waveText(s));
      set('level','LV.'+pad(s.level,2));xpFill.style.transform='scaleX('+Math.min(1,s.xp/needed(s))+')';
      const playing=s.encoreLeft>0;
      set('encore',encoreText(s));
      encoreBtn.toggleAttribute('data-full',playing);
      const fill=playing?s.encoreLeft/encoreDuration:s.energy/100;
      energyFill.style.transform='scaleX('+fill+')';
      news.hidden=scene!=='run'||(s.messageTime<=0&&s.freeze<=0);
      if(!news.hidden)news.textContent=s.freeze>0?'准备继续':s.message;
    }
    // The stage is drawn once. The rail lights pulse independently of the floor.
    function arc(x,y,r,color,ctx=g){
      const radius=round(r);
      for(let i=0;i<=radius*.71;i++){
        const j=round(Math.sqrt(radius*radius-i*i));
        for(const a of [-1,1])for(const b of [-1,1]){
          rect(x+a*i,y+b*j,1,1,color,ctx);rect(x+a*j,y+b*i,1,1,color,ctx);
        }
      }
    }
    const floorArt=makeLayer(c=>{
      const gradient=c.createLinearGradient(0,28,0,186);
      gradient.addColorStop(0,'#191532');gradient.addColorStop(.4,'#242046');gradient.addColorStop(1,'#1d173f');
      rect(0,0,W,H,'#14132b',c);rect(0,27,W,160,gradient,c);
      for(let x=4;x<328;x+=16)for(let y=28;y<184;y+=16){
        rect(x,y,15,15,'#6865ae0d',c);rect(x,y,1,1,'#484269',c);
        if((x-4+y-28)%48===0)rect(x+1,y+1,3,1,'#343052',c);
      }
      for(const r of [22,25,43,44,51])arc(164,107,r,'#39345f',c);
      for(let j=-7;j<=7;j++){
        const h=[12,20,9,15,6,10,6,3][Math.abs(j)];
        rect(163+4*j,107-h/2,2,h,'#413665',c);
      }
      for(const y of [28,181]){
        rect(0,y,328,6,ink,c);rect(0,y+2,328,2,'#4e4774',c);
        for(let x=0;x<328;x+=12)rect(x,y+2,3,2,'#282046',c);
      }
      for(const x of [0,322]){
        rect(x,28,6,159,ink,c);rect(x+2,28,2,159,'#655497',c);
        for(let y=30;y<184;y+=12)rect(x+2,y,2,3,ink,c);
      }
      for(const x of [5,307])for(const y of [33,165]){
        box(x,y,16,16,2,'#17152e',c);oval(x+8,y+8,6,6,'#37305d',c);
        oval(x+8,y+8,5,5,'#14102a',c);oval(x+8,y+8,3,3,'#332a53',c);
        rect(x+6,y+6,3,1,'#53467e',c);
      }
    });
    function stageLights(t){
      const w=game.wave,c=[aqua,'#8cacff',pink,sun,'#b581ff','#ff8f7f',red][w-1],beat=round(t*8);
      for(let i=0;i<27;i++){
        const a=(beat+i)%8;
        if(a>4)continue;
        g.globalAlpha=1-a*.19;
        span(3+i*12,30,9,c);span(3+12*(26-i),184,9,c);
      }
      g.globalAlpha=1;
      for(const x of [2,324])for(let y=33;y<183;y+=24)rect(x,y,2,6,c);
      for(const x of [13,315])for(const y of [41,173]){
        rect(x-1,y-1,2,2,c);
        if(beat%4<2)arc(x,y,6,'#937ac16e');
      }
    }
    const pixelChars={
      bat:['.kk.........kk.','kbbk.......kbbk','kbvvk.kkk.kvvbk','kvvvkkvvvkkvvvk','kbbvvvvvvvvvbbk','kdbvvhvvvhvvbdk','.kkvkkyvykkvkk.','..kvkykvkykvk..','..kbddvvvddbk..','...kdbkwkbdk...','....kkdbdkk....','......kkk......'],
      bass:['...kkkkkkkkkk...','..kooyyyyyyyok..','.kywwooooooooyk.','.kookkkkkkkkook.','kbbkrrkkkkrrkbbk','kbbkprrrrrrpkbbk','kdbkkkkkkkkkkbdk','kkkddkwwwwkddkkk','.kodwddddddwdok.','.kydwdbwwbdwdyk.','.kydwdwkkwdwdyk.','.kodwdbwwbdwdok.','.koddkwwwwkddok.','.kookkddddkkoqk.','..kkkkkkkkkkkk..','..kbbk....kbbk..'],
      static:['...kk....kk...','..kmlk..klmk..','..kllkkkkllk..','.kllwwwwllllk.','kllwkmmmkllmlk','klmkdkkkdkllmk','klkdkrrrkdkmmk','kmkdkwwrkdkmfk','kmmkdrrrdkmffk','.kfmkdddkmffk.','..kfmmmmmffk..','...kkkffkkk...','......kk......'],
      rush:['....kk..kk....','...krk..krk...','..krpkkkkprk..','.krpyyyyyyprk.','kppyhyyyyyyppk','krykkyyyykkyrk','kryykkrrkkyyrk','.kroryyyyrokk.','..korwkkwrok..','...koyyyyok...','....kkrrkk....','.....krrk.....','......kk......'],
    };
    function bitmap(rows,p= "default"){
      const sheet=document.createElement('canvas');
      sheet.width=Math.max(...rows.map(r=>r.length));sheet.height=rows.length;
      sprite(sheet.getContext('2d'),rows,p==="default"?pigments:p);
      return sheet;
    }
    const monsters=[art.ghost,pixelChars.bat,pixelChars.bass,pixelChars.static,pixelChars.rush].map(rows=>bitmap(rows));
    const sprites=Object.fromEntries(['disc','heart','magnet'].map(k=>[k,bitmap(art[k])]));
    const shine=monsters.map(m=>{
      const pic=document.createElement('canvas');pic.width=m.width;pic.height=m.height;
      const c=pic.getContext('2d');c.drawImage(m,0,0);c.globalCompositeOperation='source-in';rect(0,0,pic.width,pic.height,butter,c);return pic;
    });
    function put(pic,x,y,size=1){g.drawImage(pic,round(x-pic.width*size/2),round(y-pic.height*size/2),pic.width*size,pic.height*size)}
    function king(e,x,y,t){
      g.save();g.translate(x,y);
      for(const a of [-1,1]){
        const q=round(2*sin(4*t+a));
        put(monsters[2],16*a,q+1);
        rect(a*14-2,q-1,5,2,pink);
      }
      box(-14,-12,28,27,3,ink);box(-12,-11,24,24,2,e.flash>0?butter:'#9948be');
      rect(-11,-9,22,5,'#da76f4');box(-10,-7,20,13,2,ink);
      for(const k of [-1,1]){
        line(g,k*7-1,-5,k*3-1,-2,3,red);
        rect(k*5-1,-3,2,3,butter);
        rect(k*8,7,2,4,slate);
      }
      for(let i=0;i<5;i++)rect(i*3-7,2,2,1+round(1+sin(t*13+i)),pink);
      poly(g,[[-10,-19],[-5,-15],[0,-21],[5,-15],[10,-19],[8,-10],[-8,-10]],ink);
      poly(g,[[-8,-17],[-5,-13],[0,-19],[5,-13],[8,-17],[7,-11],[-7,-11]],sun);
      rect(-2,-14,4,3,red);rect(-6,9,12,1,aqua);
      g.restore();
    }
    function hazard(e,t){
      if(e.warning<=0)return;
      const c=e.warning<.24?'#ffb052':'#ff447c';
      if(e.kind===5&&e.pattern%3!==2){
        const n=e.hp>e.maxHp*.5?9:13;
        arc(e.x,e.y,round(34-e.warning*17),c);
        for(let i=0;i<n;i++){
          const a=e.angle+TAU*i/n;
          for(let j=22;j<=59;j+=6)rect(e.x+cos(a)*j,e.y+sin(a)*j,2,2,c);
        }
      }else{
        const len=e.kind===5?112:70;
        const x=cos(e.angle),y=sin(e.angle);
        g.globalAlpha=.18;
        poly(g,[[e.x-y*e.r,e.y+x*e.r],[e.x+y*e.r,e.y-x*e.r],[e.x+x*len+y*e.r,e.y+y*len-x*e.r],[e.x+x*len-y*e.r,e.y+y*len+x*e.r]],c);
        g.globalAlpha=1;
        for(let j=round(t*32)%7;j<=len;j+=7)rect(e.x+x*j,e.y+y*j,3,2,c);
      }
    }
    function enemy(e,t){
      const x=round(e.x),y=round(e.y),hop=reduced?0:round(sin(t*(e.kind===1?12:6)+e.id)*1.2);
      oval(x,y+e.r,e.r+2,2,'#100d26b8');
      if(e.kind===5)king(e,x,y+hop,t);
      else{
        put((e.flash>0?shine:monsters)[e.kind],x,y+hop);
        if(e.kind===1&&hop<0){span(x-8,y-5,3,'#b592ee');span(x+5,y-5,3,'#b592ee')}
        if(e.kind===3&&e.wait<.55)dotStar(x,y,3,pink);
        if(e.kind===2&&e.hp<e.maxHp){
          span(x-6,y-10,12,ink);span(x-6,y-10,round(e.hp/e.maxHp*12),sun);
        }
      }
    }
    function singerSprite(s,t){
      const x=round(s.x),y=round(s.y),stride=s.moving&&!reduced?round(sin(s.walk)*1.6):0;
      oval(x,y+10,13,3,'#0a091dba');
      if(s.perks.guard&&s.guard<=0){oval(x,y,15,15,'#33e8cf28');arc(x,y,15,aqua)}
      g.save();
      if(s.inv>0){arc(x,y,13,'#fff1b9');if(s.shake>0)g.globalAlpha=.63}
      g.translate(x+(s.face<0?1:0),y);
      g.scale(s.face,1);
      if(!stride)g.drawImage(pawn,-13,-9);
      else{
        // Retain the full silhouette above the shoes, including the ends of the tails.
        g.drawImage(pawn,9,20,4,3,-4,10-(stride>0?1:0),4,3);
        g.drawImage(pawn,14,20,4,3,1,10-(stride<0?1:0),4,3);
        g.drawImage(pawn,0,0,27,20,-13,-10,27,20);
        g.drawImage(pawn,0,20,9,1,-13,10,9,1);
        g.drawImage(pawn,18,20,9,1,5,10,9,1);
      }
      // Draw in the face's local space, including its one-pixel walking bob.
      for(const u of [-4,4])rect(u,stride?-1:0,2,2,'#075561');
      g.restore();
    }
    function drawDrop(a,t){
      const x=round(a.x),y=round(a.y);
      if(a.age>20&&t%1<.2)return;
      if(a.kind===1)put(sprites.heart,x,y);
      else if(a.kind===2)g.drawImage(sprites.magnet,x-6,y-6,12,12);
      else{
        const r=a.value===1?1:2;
        rect(x-r-1,y-r-1,3+2*r,3+2*r,ink);
        rect(x-r,y-r,r*2+1,r*2+1,a.value===1?'#37d9cb':'#ad94ff');
        rect(x-r,y-r,r+1,1,'#ceffff');rect(x,y+r,r+1,1,hairDeep);
      }
    }
    function gameFrame(){
      const s=game,t=reduced?0:s.t;
      g.drawImage(floorArt,0,0);
      stageLights(t);
      g.save();g.beginPath();g.rect(2,topY,324,158);g.clip();
      if(s.shake>0&&!reduced)g.translate(round(sin(t*86)*1.3),round(cos(t*94)));
      for(const a of s.loot)drawDrop(a,t);
      for(const e of s.enemies)hazard(e,t);
      for(const e of s.enemies)if(e.hp>0)enemy(e,t);
      for(const z of s.tones){
        const x=round(z.x),y=round(z.y);
        line(g,x,y,x-cos(z.angle)*8,y-sin(z.angle)*8,2,'#6afdea8a');
        rect(x-3,y,5,3,s.encoreLeft?'#d47442':'#21aece');rect(x-2,y-1,4,3,s.encoreLeft?sun:aqua);
        rect(x,y-4,2,5,white);rect(x+1,y-4,3,2,s.encoreLeft?sun:aqua);
      }
      for(const f of s.fx){
        g.globalAlpha=Math.min(1,f.t*9);
        if(f.circle){
          const r=f.r*(1-f.t/.35);
          arc(f.x,f.y,r,f.color);if(r>3)arc(f.x,f.y,r-3,'#caffff65');
        }else if(f.arc){
          const x=(f.x+f.toX)*.5+3,y=(f.y+f.toY)*.5-3;
          line(g,f.x,f.y,x,y,1,sun);line(g,x,y,f.toX,f.toY,1,butter);
        }else rect(f.x,f.y,2,2,f.color);
      }
      g.globalAlpha=1;
      for(let j=0;j<s.perks.vinyl;j++){
        const d=discPos(j);g.drawImage(sprites.disc,round(d.x)-6,round(d.y)-6,12,12);
        dotStar(d.x+3*cos(t*7),d.y+3*sin(t*7),1,butter);
      }
      singerSprite(s,t);
      for(const b of s.noise){
        oval(b.x,b.y,4,4,'#ef509955');oval(b.x,b.y,2,2,'#ff4779');rect(b.x-1,b.y-1,2,2,butter);
      }
      if(s.shake>.05&&s.inv>0){g.globalAlpha=.1;rect(0,0,W,H,pink);g.globalAlpha=1}
      if(s.boss&&s.boss.hp>0){
        box(97,28,134,6,1,ink);
        rect(99,30,round(130*s.boss.hp/s.boss.maxHp),2,pink);
      }
      if(stick){
        const x=stick.x-stick.bx,y=stick.y-stick.by,r=Math.max(1,Math.hypot(x,y)/15);
        g.globalAlpha=.67;oval(stick.bx,stick.by,17,17,ink);arc(stick.bx,stick.by,17,white);
        oval(stick.bx+x/r,stick.by+y/r,6,6,aqua);g.globalAlpha=1;
      }
      if(scene==='ending')banner(s.win?'SCORE':'GAME OVER',164,88,2,s.win?sun:pink);
      g.restore();if(root)hud();
    }
    return {gameFrame,titleWorld};
  }
  const artwork = screen && createArt();

  // Only the standalone page owns DOM controls and an animation loop.
  function mount() {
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

        case 'exit':finish(true,'本局结算');break;
        case 'home':
          game=null;scene='home';resetInputs();records();sync();chirp(393);break;
      }
    }
    for(const btn of all('[data-act]'))btn.addEventListener('click',()=>action(btn.dataset.act));
    window.addEventListener('keydown',e=>{
      if(e.ctrlKey||e.metaKey||e.altKey||e.isComposing)return;
      const k=e.code;
      if(modal){if(k==='Escape'){e.preventDefault();action('close')}return}
      if(k==='Escape'&&scene==='finish'){e.preventDefault();action('home');return}
      if(scene==='pick'){
        const n=Number(k.replace('Digit','').replace('Numpad',''));
        if(n>=1&&n<=3){e.preventDefault();if(!e.repeat)choose(n-1)}
        return;
      }
      if((k==='KeyP'||k==='Escape')&&active()){
        e.preventDefault();if(!e.repeat)scene==='paused'?resume():pause();return;
      }
      if(scene==='run'&&directions.includes(k)){
        e.preventDefault();keys.add(k);return;
      }
      if(scene==='run'&&k==='Space'){e.preventDefault();return}
      if(e.target.closest?.('button')||e.repeat||!['Space','Enter','NumpadEnter'].includes(k))return;
      e.preventDefault();
      if(scene==='home'||scene==='finish')action('start');
      else if(scene==='paused')resume();
    });
    window.addEventListener('keyup',e=>keys.delete(e.code));
    function pointerPos(e){
      const b=screen.getBoundingClientRect();
      return {x:(e.clientX-b.left)*W/b.width,y:(e.clientY-b.top)*H/b.height};
    }
    screen.addEventListener('pointerdown',e=>{
      if(scene!=='run'||e.button!==0||stick)return;
      e.preventDefault();screen.setPointerCapture(e.pointerId);
      const p=pointerPos(e);
      stick={id:e.pointerId,bx:p.x,by:p.y,...p};
    });
    screen.addEventListener('pointermove',e=>{
      if(stick?.id!==e.pointerId)return;
      const p=pointerPos(e);stick.x=p.x;stick.y=p.y;
      const dx=p.x-stick.bx,dy=p.y-stick.by,len=Math.hypot(dx,dy);
      if(len>23){stick.bx=p.x-dx*23/len;stick.by=p.y-dy*23/len}
    });
    for(const event of ['pointerup','pointercancel','lostpointercapture'])screen.addEventListener(event,e=>{
      if(stick?.id===e.pointerId)stick=null;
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
      if(!redraw&&(modal||scene==='paused'||scene==='pick'||(!active()&&(reduced||dt<45))))return;
      if(!frameDue(now,redraw))return;
      last=now;redraw=false;
      if(scene==='run'&&dt>550){pause();return}
      if(active())update(clamp(dt*.001,0,.1));
      if(active())artwork.gameFrame();
      else artwork.titleWorld(reduced?1:now*.001,scene==='finish');
    }
    sync();artwork.titleWorld(.1,false);requestAnimationFrame(frame);
  }

  function render(time) {
    if (!artwork) return;
    if (active()) artwork.gameFrame();
    else artwork.titleWorld(reduced?1:time,scene==='finish',game?.won);
  }
  function input(code) {
    if(scene==='pick'&&/^(Digit|Numpad)[1-3]$/.test(code))choose(Number(code.at(-1))-1);
  }
  function held(down) {
    keys.clear();
    if(scene==='run')for(const code of down)keys.add(code);
  }
  function snapshot(detail = true) {
    const state={id:'echo-rush',mode:modal||scene,origin:'top left, right +x, down +y',score:game?.score??0,best:best(),rival:rival()};
    if(!game)return state;
    const s=game;
    return {...state,player:{x:s.x,y:s.y,hp:s.hp},hp:s.hp,maxHp:s.maxHp,level:s.level,floor:s.floor,wave:s.wave,
      waveText:waveText(s),goal:waves[s.wave-1].goal,encore:encoreText(s),encoreLeft:s.encoreLeft,
      xp:s.xp/needed(s),energy:Math.floor(s.energy),kills:s.kills,perks:s.perks,notice:s.freeze>0?'准备继续':s.messageTime?s.message:'',
      loadout:scene==='paused'?Object.keys(cards).filter(k=>s.perks[k]).map(k=>cards[k][0]+' '+s.perks[k]):[],
      choices:s.choices.map(choiceInfo),
      ...(detail && {tones:s.tones,enemies:s.enemies.map(({x,y,kind,hp})=>({x,y,kind,hp})),loot:s.loot,noise:s.noise})};
  }
  function syncScores(){
    const s=game;
    if(!s)return;
    s.best=best();s.rival=rival();
    if(s.score<=s.rival&&s.message===leadNotice){s.message='';s.messageTime=0}
  }
  function restore({mode,game:s}){
    const point=p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y);
    const rankOK=id=>Number.isInteger(s.perks?.[id])&&s.perks[id]>=0&&s.perks[id]<=(cards[id][2]??s.level);
    // Motion runs before the spatial grid is rebuilt. A missing velocity or
    // speed would turn a valid position into NaN on the first active tick.
    const enemyOK=e=>Number.isInteger(e.kind)&&e.kind>=0&&e.kind<=5&&
      [e.id,e.hp,e.maxHp,e.r,e.speed,e.vx,e.vy,e.t,e.wait,e.angle,e.warning,e.rush,e.pattern].every(Number.isFinite)&&e.hp>0;
    const effectOK=f=>Number.isFinite(f.t)&&f.t>0&&f.t<=1&&
      (!f.circle||(Number.isFinite(f.r)&&f.r>0&&f.r<=W))&&
      (!f.arc||([f.toX,f.toY].every(Number.isFinite)&&Math.hypot(f.toX-f.x,f.toY-f.y)<=W));
    if(!['run','pick'].includes(mode)||!Number.isSafeInteger(s.floor)||s.floor<1||!Number.isInteger(s.wave)||!waves[s.wave-1]||
      ![s.serial,s.spawned].every(n=>Number.isSafeInteger(n)&&n>=0)||
      ![s.x,s.y,s.r,s.hp,s.maxHp,s.t,s.acc,s.level,s.freeze,s.energy,s.xp,s.encoreLeft,s.fireCD,s.bassCD,s.rest,
        s.spawnCD,s.hpScale,s.speedScale,s.selectLock,s.inv].every(Number.isFinite)||s.hp<=0||s.acc<0||s.acc>.1||
      ![s.enemies,s.tones,s.noise,s.loot,s.fx].every(a=>Array.isArray(a)&&a.every(point))||
      !s.enemies.every(enemyOK)||!s.fx.every(effectOK)||!s.noise.every(n=>[n.vx,n.vy,n.t].every(Number.isFinite))||
      !s.tones.every(n=>Array.isArray(n.hit)&&[n.life,n.angle].every(Number.isFinite))||!Object.keys(cards).every(rankOK)||
      !Array.isArray(s.choices)||s.choices.length!==(mode==='pick'?3:0)||!s.choices.every(id=>Object.hasOwn(cards,id)))return false;
    // JSON duplicates the boss. Combat and the wave clock must share the
    // same enemy. A defeated boss can already be absent from enemies.
    if(!!s.boss!==(s.wave===waves.length)||(s.boss&&!Number.isFinite(s.boss.hp)))return false;
    const boss=s.enemies.find(e=>e.kind===5);
    if(s.boss?.hp>0){
      if(!boss||boss.id!==s.boss.id)return false;
      s.boss=boss;
    }else if(boss)return false;
    resetInputs();game=s;scene=mode==='pick'?'pick':'paused';unlock=0;
    return true;
  }
  return {mount,render,snapshot,active,begin,pause,resume,update,input,held,restore,syncScores,
    checkpoint:()=>({mode:scene==='pick'?'pick':'run',game}),
    finishNow(){resetInputs();scene='finish'},
    settle:()=>finish(true,'本局结算'),
    mode:()=>scene,score:()=>game?.score??0,resetClock:()=>{last=performance.now()}};
});
