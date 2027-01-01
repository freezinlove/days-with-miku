// Shared by the CRT and the offline HTML pages. Classic scripts keep file:// playable.
// Game and original pixel artwork by @Zwdmw001.
'use strict';
globalThis.mikuArcade = (() => {
  const games = new Map();
  function define(id, name, help, starter, factory) {
    games.set(id, { id, name, help, starter, factory });
  }

  // Shared pixel masks for the games, controls and upgrade cards.
  const art = {
    clock: ['....wwww....','..ww....ww..','.w...w....w.','.w...w....w.','w....w.....w','w....www...w','w......ww..w','w..........w','.w........w.','.w........w.','..ww....ww..','....wwww....'],
    leek: [
      '..........kk....','.........klmk.kk','.......kkklmkkmk','......klmklmlmmk','......klmmlmmmfk','......kllmmfffk.','......kllmffkk..','.....kwllffk....','....kwwllfk.....','...kwwwhkk......','..kwwwhk........','.kwwwhk.........','.khwhk..........','..khk...........','.k.k............','................'],
    cherry: [
      '..........kk....','........kkllkk..','.......kommmlmk.','......koofkkkk..','.....ko.ok......','....ko..ok......','..kkokk.kokkk...','.kppprkkkorrkk..','kpwwprrkpprrrqk.','kppprrkpwwprrrk.','krrrrqkppprrrqk.','kqrrrqkrrrrrrqk.','.kqqqkkqrrrrqqk.','..kkk..kqqqqqk..','........kkkkk...','................'],
    phones: [
      '.....kkkkkk.....','...kkaaaattkk...','..kattttttttuk..','.katukkkkkkutuk.','.ktuuk....kuutk.','kauk........kutk','ktuk........kutk','ktkkkk....kkkktk','kkaatk....ktaukk','ktwatuk..kutwatk','katutbk..kbtutak','katupbk..kbputak','ktuuubk..kbuuutk','.kutkk....kktuk.','..kk........kk..','................'],
    trophy: [
      '................','...wwwwwwwww....','.yyooyyyyyyoyyy.','.y.ywhyyyyyy..y.','.y.ywhyyyyyy..y.','.y.yhyyyyyyo..y.','..yyoyyyyyyoyy..','....oyyyyyo.....','.....oyyyo......','......ooo.......','.......y........','......oyo.......','.....oyyyo......','....wwwwwww.....','....ooooooo.....','................'],
    sound: [
      '................','................','.............a..','.......w......a.','......ww...a..a.','.....www....a..a','..wwwwww....a..a','..wwwwww....a..a','..wwwwww....a..a','..wwwwww....a..a','.....www...a..a.','......ww......a.','.......w.....a..','................','................','................'],
    mute: ['................','................','................','.......v........','......vv........','.....vvv..pp..pp','..vvvvvv...pppp.','..vvvvvv....pp..','..vvvvvv...pppp.','..vvvvvv..pp..pp','.....vvv........','......vv........','.......v........','................','................','................'],
    help: ['................','................','.....aaaaaa.....','...aaaaaaaaa....','...aaa....aaa...','..........aaa...','.........aaa....','.......aaaa.....','......aaa.......','......aaa.......','................','......www.......','......www.......','......www.......','................','................'],
    pause: ['................','................','...www....www...','...www....www...','...www....www...','...www....www...','...www....www...','...www....www...','...www....www...','...www....www...','...www....www...','...www....www...','...www....www...','................','................','................'],
    close: ['................','................','..ww........ww..','..www......www..','...www....www...','....www..www....','.....wwwwww.....','......wwww......','......wwww......','.....wwwwww.....','....www..www....','...www....www...','..www......www..','..ww........ww..','................','................'],
    note: ['....aaaa','....a..a','....a..a','....a.aa','....a.aa','..aaa...','.aaaa...','.aaa....'],
    shield: [
      '......kkkk......','....kkwaawkk....','..kkwwaaaawwkk..','.kwwattttttawwk.',
      '.kwatttwwtttawk.','.katttwwwwtttak.','.katwwwwwwwwtak.','.katttwwwwtttak.',
      '.katuuawwauutak.','..katuaawautak..','..kaattuuttwak..','...kwaattuawk...',
      '....kwwaawwk....','.....kkaakk.....','.......kk.......','................'],
    boost: [
      '.......kkkkk....','......kwwwyk....','.....kwwyyk.....','....kwwyyok.....',
      '...kwwyyok......','..kwwyyykkkkkk..','.kwyyyyyywwyyk..','.kooyyyyyyyok...',
      '..kkkkoyyyok....','.....koyyok.....','....koyyok......','....kyyok.......',
      '...kyyok........','..kyyok.........','..kok...........','..kk............'],
    speaker: ['.kkkkkkkkkkkkkk.','.kbbbbbbbbbbbbk.','.kdvddddddddvdk.','.kddddkkkkddddk.','.kdddkaattkdddk.','.kddkaaddttkddk.','.kddkaddddtkddk.','.kddkaddddtkddk.','.kddkuuddaakddk.','.kdddkuuaakdddk.','.kddddkkkkddddk.','.kbbbbbbbbbbbbk.','kppppppppppppppk','kwwkwwkkwwkkwwkk','kqqqqqqqqqqqqqqk','.kkkkkkkkkkkkkk.'],
    coin: ['................','.......kkkk.....','......kwyyok....','......kyoyyok...','......kykoyyok..','......kykkoyok..','......kyk.kokk..','......kyk..kk...','...kkkkyk.......','..kwwyyyk.......','.kwyyyyyk.......','.kyyyyyok.......','.koyyyook.......','..koookk........','...kkk..........','................'],
    heart: ['..........','.rrr..rrr.','rpwwrrpprr','rpwpppprrr','rpppprrrrq','.rrrrrrrq.','..rrrrqq..','...rrqq...','....qq....','..........'],
    star: ['................','.......yy.......','.......ww.......','......ywwy......','......ywwy......','..yyyywwwwyyyy..','.ywwwwwwwwwwwwy.','..oywwwwwwwwyo..','...oywwwwwyyo...','....oyyyyyyo....','....yyyyyyyy....','....yyyooyyy....','...oyyo..oyyo...','...yo......oy...','................','................'],
    gem: ['.......aa.......','......awwa......','.....awwwwa.....','....awwaaaaa....','...awawaaatta...','..awaaawaattta..','.awaaaaawaattua.','.aaaaaaattttuua.','..taaaattttuut..','...taattttuut...','....tatttuut....','.....tttuut.....','......tuut......','.......uu.......','................','................'],
    ghost: ['................','.....kkkkkk.....','...kkppppppkk...','..kprwhhrrrrrk..','.kpwhrrrrrrrrrk.','.kphrrkkkkrrrqk.','kprrkkrrrrkkrrqk','krrrkkwrrwkkrrqk','krrrkkwrrwkkrrqk','krrrkkrrrrkkrrqk','krrprrrkkrrrpqqk','kqrrrrkrrkrrrqqk','kqqrrrrrrrrrqqqk','kqqkkqqkkqqkkqqk','.kk..kk..kk..kk.','................'],
    disc: ['......kkkk......','....kkvvvvkk....','...kvwwbbbvvk...','..kvwwbdddbbvk..','.kvwwbdddddbbvk.','.kvwbddkkdddbvk.','kvwbddkppkdddbvk','kvbbdkpwwpkddbvk','kvbbdkpwwpkddbvk','kvvbdhkpprkddbwk','.kbbhddkkdddbwk.','.kvbhddddddbwvk.','..kvbbbdddbwvk..','...kvvbbbbvvk...','....kkvvvvkk....','......kkkk......'],
    magnet: ['................','..aaa.....aaa...','..www.....www...','..bbb.....bbb...','..ppp.....ppp...','..prr.....prr...','..prr.....prr...','..prr.....prr...','..prr.....prr...','..prrr...prrr...','..hprrrrrrrrq...','...hprrrrrrq....','....hprrrqq.....','.....qqqqq......','................','................'],
    duet: ['................','...........yyyy.','.......yyyyyyyy.','....yyyyyy...yy.','....yy.......yy.','....yy.......yy.','....yy.......yy.','....yy.......yy.','....yy.....yyyy.','....yy....ywwyy.','....yy....yyyyy.','..yyyy.....ooo..','.ywwyy..........','.yyyyy..........','..ooo...........','................'],
    speed: ['................','................','..aa.....aa.....','..aaa....aaa....','...aaa....aaa...','....aaa....aaa..','.....aaa....aaa.','......aaa....aaa','......att....att','.....att....att.','....att....att..','...att....att...','..att....att....','..tt.....tt.....','................','................'],
    beam: ['................','................','...........a....','...........aa...','............aa..','..aaaaaaa....aa.','.awwwwwwwwwwwwaa','..aaaaaaa....aa.','............aa..','...........aa...','...........a....','....ttt.........','..aa............','................','................','................'],
  };
  const pigments={k:'#100e30',d:'#29305a',b:'#6366aa',v:'#918edf',w:'#fff7da',y:'#ffdc66',o:'#f19143',l:'#aeff59',m:'#4ada60',f:'#0c9b77',a:'#75ffe1',t:'#28c8b9',u:'#0d788a',r:'#ef365c',p:'#ff8499',q:'#ac2757',h:'#ffd0b0'};
  function sprite(c, rows, palette, x=0, y=0, scale=1) {
    rows.forEach((row, j) => {
      for (let i=0; i<row.length; i++) {
        const color = palette[row[i]];
        if (!color) continue;
        c.fillStyle = color;
        c.fillRect(Math.round(x+i*scale), Math.round(y+j*scale), scale, scale);
      }
    });
  }
  const item = (c,id,x,y,scale=1) => sprite(c,art[id],pigments,x,y,scale);
  function pixels(screen) {
    const g=screen.getContext('2d',{alpha:false});
    g.imageSmoothingEnabled=false;
    const W=328,H=212, ink='#100e30', aqua='#75ffe1', butter='#fff4cb', pink='#ff76a7',sun='#ffdc66';
    const round=Math.round, sin=Math.sin, cos=Math.cos, pi=Math.PI;
    function rect(x,y,w,h,color,c=g){c.fillStyle=color;c.fillRect(round(x),round(y),round(w),round(h))}
    function span(x,y,w,color){rect(x,y,w,1,color)}
    function box(x,y,w,h,r,color,c=g){
      rect(x+r,y,w-2*r,h,color,c);rect(x,y+r,w,h-2*r,color,c);
      if(r>=2)rect(x+1,y+1,w-2,h-2,color,c);
    }
    function oval(x,y,a,b,col,c=g){
      for(let j=-b;j<=b;j++){
        const w=Math.floor((a+.35)*Math.sqrt(1-j*j/((b+.3)*(b+.3))));
        rect(x-w,y+j,w*2+1,1,col,c);
      }
    }
    function dotStar(x,y,r,col,c=g){
      rect(x-r,y,2*r+1,1,col,c);rect(x,y-r,1,2*r+1,col,c);
      if(r>2)rect(x-1,y-1,3,3,col,c);
      if(r>4){rect(x-2,y-1,5,3,col,c);rect(x-1,y-2,3,5,col,c)}
    }
    const glyph={
    A:'0e11111f111111',B:'1e11111e11111e',C:'0f10101010100f',D:'1e11111111111e',E:'1f10101e10101f',F:'1f10101e101010',G:'0f10101711110f',H:'1111111f111111',I:'0e04040404040e',J:'0702020212120c',K:'11121418141211',L:'1010101010101f',M:'111b1515111111',N:'11191513111111',O:'0e11111111110e',P:'1e11111e101010',Q:'0e11111115120d',R:'1e11111e141211',S:'0f10100e01011e',T:'1f040404040404',U:'1111111111110e',V:'11111111110a04',W:'1111111515150a',X:'11110a040a1111',Y:'11110a04040404',Z:'1f01020408101f',
    '!':'04040404040004','+':'0004041f040400',0:'0e11131519110e',1:'040c040404040e',2:'0e11010204081f',3:'1e01010e01011e',4:'02060a121f0202',5:'1f101e0101011e',6:'0e10101e11110e',7:'1f010204080808',8:'0e11110e11110e',9:'0e11110f01010e'};
    function txt(str,x,y,s,col,shade=0){
      if(shade)txt(str,x,y+shade,s,ink);
      for(const ch of str){
        const code=glyph[ch];
        if(code)for(let j=0;j<7;j++){
          const line=parseInt(code.slice(j*2,j*2+2),16);
          for(let i=0;i<5;i++)if(line&(16>>i))rect(x+i*s,y+j*s,s,s,col);
        }
        x+=s*6;
      }
    }
    function banner(str,x,y,s,col){
      const left=x-(str.length*6-1)*s/2;
      for(let dx=-2;dx<=2;dx++)for(let dy=-2;dy<=3;dy++)if(Math.abs(dx)+Math.abs(dy)<=4)txt(str,left+dx,y+dy,s,ink);
      txt(str,left,y+1,s,'#724e99');txt(str,left,y,s,col);
    }
    function makeLayer(draw){
      const layer=document.createElement('canvas');layer.width=W;layer.height=H;
      const ctx=layer.getContext('2d');ctx.imageSmoothingEnabled=false;draw(ctx);return layer;
    }
    function seed(n){return ()=>((n=Math.imul(1664525,n)+1013904223>>>0)/4294967296)}
    function line(c,x,y,u,v,w,col){
      const n=Math.ceil(Math.max(Math.abs(x-u),Math.abs(y-v)))||1;
      for(let j=0;j<=n;j++)rect(x+(u-x)*j/n,y+(v-y)*j/n,w,w,col,c);
    }
    function poly(c,pts,col){
      const ys=pts.map(p=>p[1]);
      for(let j=Math.floor(Math.min(...ys));j<=Math.max(...ys);j++){
        const hits=[];
        for(let k=0;k<pts.length;k++){
          const [x1,y1]=pts[k],[x2,y2]=pts[(k+1)%pts.length];
          if((y1<=j&&y2>j)||(y2<=j&&y1>j))hits.push(x1+(x2-x1)*(j-y1)/(y2-y1));
        }
        hits.sort((a,b)=>a-b);
        for(let k=0;k+1<hits.length;k+=2)rect(hits[k],j,Math.max(1,round(hits[k+1])-round(hits[k])),1,col,c);
      }
    }
    function spiral(x,y,t){
      oval(x,y,9,9,ink);oval(x,y,8,8,'#fff4cd');
      for(let i=0;i<115;i++){
        const a=i*.113+t*5,r=i*.06;
        rect(x+r*cos(a)-.5,y+r*sin(a)-.5,2,2,'#322454');
      }
    }
    return {g,rect,span,box,oval,dotStar,sprite,pigments,txt,banner,makeLayer,seed,line,poly,spiral};
  }

  function create(id, {root, random = Math.random, bestScore = 0, herScore, output, volume = () => 1, artBase, onScore, gameMusic} = {}) {
    const def = games.get(id);
    const screen = root ? root.querySelector('.ll-art') : globalThis.document?.createElement('canvas');
    if (screen) { screen.width = 328; screen.height = 212; }
    const reduced = globalThis.matchMedia?.('(prefers-reduced-motion:reduce)').matches ?? false;
    const $ = selector => root?.querySelector(selector);
    const all = selector => root ? Array.from(root.querySelectorAll(selector)) : [];
    const stage = $('.ll-stage');
    const key = id + '.v1', starter = def.starter;
    const bestFive=a=>a.filter(x=>Number.isSafeInteger(x)&&x>=0&&x<=1000000&&x%10===0).sort((a,b)=>b-a).slice(0,5);
    const profile={you:[],her:[],rounds:0,sound:true};
    function restore(v){
      if(!v||v.game!==key)return;
      for(const k of ['you','her'])if(Array.isArray(v[k]))profile[k]=bestFive(v[k]);
      if(Number.isSafeInteger(v.rounds)&&v.rounds>=0)profile.rounds=v.rounds;
      if(typeof v.sound==='boolean')profile.sound=v.sound;
    }
    if(root)try{restore(JSON.parse(localStorage.getItem(key)))}catch{}
    function save(){
      if(!root)return;
      const snap={game:key,...profile};
      try{localStorage.setItem(key,JSON.stringify(snap))}catch{}
    }
    const best=()=>profile.you[0]||0, rival=()=>profile.her[0]??starter;
    const pad=(n,len=4)=>String(n).padStart(len,'0');
    const fields=Object.fromEntries(all('[data-value]').map(el=>[el.dataset.value,all('[data-value="'+el.dataset.value+'"]')]));
    function set(k,v){for(const el of fields[k]??[])if(el.textContent!==String(v))el.textContent=v}
    function announce(v){if(root)$('.ll-live').textContent=v}
    function records(){
      if(!root)return;
      set('best',pad(best()));set('miku',pad(rival()));
      const list=$('tbody');list.replaceChildren();
      for(let i=0;i<5;i++){
        const tr=list.insertRow();
        for(const v of [pad(i+1,2),profile.you[i]??'—',profile.her[i]??(i===0?starter:'—')])tr.insertCell().textContent=v;
      }
      set('draw',profile.rounds?'已模拟 '+profile.rounds+' 局':'Miku 起始分 '+starter);
      const el=$('[data-act="sound"]');
      el.setAttribute('aria-pressed',String(profile.sound));
      el.setAttribute('aria-label',profile.sound?'关闭音效':'打开音效');
      icon(el,profile.sound?'sound':'mute');
    }
    function simulate(){
      const n=profile.rounds,add=(id==='echo-rush'?25:5)*Math.min(n,60);
      const low = 300 + 25*Math.min(n,10);
      const v=id==='note-runner' ?
        Math.max(n ? 0 : starter, 10*Math.round((low+random()*(1200+5300*n/(n+16)-low))/10)) :
        Math.round(((id==='echo-rush'?490:80)+add+random()*(id==='echo-rush'?2020:170))/10)*10;
      profile.rounds++;profile.her=bestFive([...profile.her,v]);save();records();
      set('draw','Miku 本局 '+v+' 分');announce('Miku 模拟成绩 '+v+' 分');chime([659,988]);
    }
    let audio,master;
    function wake(){
      if(!profile.sound||!screen)return;
      try{
        if(!audio){
          const AC=window.AudioContext||window.webkitAudioContext;if(!AC)return;
          audio=output?.context ?? new AC();master=audio.createGain();master.gain.value=.42*volume();master.connect(output ?? audio.destination);
        }
        if(audio.state==='suspended')audio.resume().catch(()=>{});
      }catch{audio=null;master=null}
    }
    function chirp(hz,d=.08,delay=0,type='square',vol=.11){
      if(!profile.sound||!audio||!master||audio.state!=='running')return;
      master.gain.value=.42*volume();
      const start=audio.currentTime+delay,o=audio.createOscillator(),a=audio.createGain();
      o.type=type;o.frequency.value=hz;
      a.gain.setValueAtTime(0,start);a.gain.linearRampToValueAtTime(vol,start+.005);
      a.gain.exponentialRampToValueAtTime(.0001,start+d);
      o.connect(a);a.connect(master);o.start(start);o.stop(start+d+.01);
    }
    function chime(notes,d=.08){notes.forEach((n,i)=>chirp(n,d*1.55,d*i))}

    if (!root) { profile.you = [bestScore]; profile.her = [herScore ?? starter]; }
    function icon(btn,id) {
      let canvas=btn.querySelector('canvas');
      if(!canvas){canvas=document.createElement('canvas');canvas.height=canvas.width=16;btn.appendChild(canvas)}
      const ctx=canvas.getContext('2d');ctx.clearRect(0,0,16,16);item(ctx,id,0,0);
    }
    function sound() {
      profile.sound = !profile.sound;
      if (master) master.gain.value = profile.sound ? .42 * volume() : 0;
      save(); records(); wake(); chirp(880);
    }
    // One desktop instance owns one round. Commit its score at the game's
    // own finish event, even if the user leaves during the result animation.
    let submitted = false;
    function record(score, floor) {
      if (!root) {
        if (submitted) return;
        submitted = true;
        onScore?.(score, floor);
        return;
      }
      profile.you=bestFive([...profile.you,score]); save(); records();
    }
    const images = [];
    function image(part) {
      const img = new Image();
      img.src = new URL(id + '-' + part + '.png', artBase).href;
      images.push(img.decode());
      return img;
    }
    // Standalone pages don't have the room's clock. Keep the fractional
    // remainder on 75/144 Hz displays and don't catch up after a suspension.
    let nextDraw=0;
    function frameDue(now, redraw) {
      const period=1000/60;
      if (!redraw && now+1<nextDraw) return false;
      nextDraw=(redraw || now+1>=nextDraw+period ? now : nextDraw)+period;
      return true;
    }
    const round = def.factory({root,screen,stage,$,all,random,reduced,frameDue,fields,set,announce,records,record,best,rival,pad,
      wake,chirp,chime,sound,simulate,pixels,art,item,image,artBase,gameMusic,
      musicVolume: () => profile.sound ? volume() : 0, musicContext: () => audio});
    let loading = images.length ? 'loading' : null;
    const ready = Promise.all(images).then(() => {
      loading = null;
      if (!root) return;
      all('canvas[data-item]').forEach(el=>item(el.getContext('2d'),el.dataset.item,0,0));
      all('.ll-bar button,.ll-close').forEach(el=>icon(el,el.dataset.act==='rank'?'trophy':el.dataset.act));
      records();
      round.mount();
    }, () => {
      loading = 'error';
      if (root) root.textContent = '游戏图片加载失败，请检查游戏资源。';
    });
    // A crash/ending animation can still be active after record() ran.
    const canExit = () => !root && !loading && !submitted && round.active();
    function updateScores(you, her) {
      // A reconnect can update the board after resume. Keep the record at
      // the start of a result animation so the round cannot beat itself.
      if (root || submitted) return;
      if (her === undefined) return;
      profile.you = [you ?? 0];
      profile.her = [her];
      round.syncScores();
    }
    function restoreCheckpoint(saved) {
      if (root || round.mode() !== 'home' || saved?.id !== id) return false;
      const score = saved.game?.score;
      if (!Number.isSafeInteger(score) || score < 0 || score > 10_000_000) return false;
      if (!round.restore(saved)) return false;
      // The server always supplies a starter for Miku. No opponent row
      // means the board hasn't arrived, not that both records were reset.
      if (herScore === undefined) {
        const { best: lastBest, target, rival: lastRival } = saved.game;
        const valid = n => Number.isSafeInteger(n) && n >= 0 && n <= 10_000_000;
        if (valid(lastBest)) profile.you = [Math.max(lastBest, best())];
        if (valid(target ?? lastRival)) profile.her = [target ?? lastRival];
      }
      round.syncScores();
      return true;
    }
    function settleNow() {
      if (!canExit()) return false;
      const { score, floor } = round.snapshot(false);
      round.finishNow();
      record(score, floor);
      return true;
    }
    // The CRT owns the clock and keys. Never bind window listeners or start another
    // animation loop for an embedded round.
    let time = 0;
    function update(dt, {pressed, down}) {
      if (loading) return;
      // This interval elapsed before the CRT delivered the resume key.
      if ((id === 'leek-loop' || id === 'note-runner') && round.mode() === 'paused') dt = 0;
      time += dt;
      if (!audio && pressed.size && round.active()) wake();
      for (const code of pressed) {
        const mode = round.mode();
        if (mode === 'home') {
          if (['Enter','NumpadEnter','Space'].includes(code)) { wake(); round.begin(); }
        } else if (code === 'KeyP' || (id === 'leek-loop' && code === 'Space')) {
          if (mode === 'paused') round.resume(); else round.pause();
        } else if (mode === 'paused') {
          if (code === 'Enter' || code === 'NumpadEnter') round.settle?.();
        } else round.input(code);
      }
      round.held?.(down);
      if (round.active() && round.mode() !== 'paused') round.update(dt);
    }
    return { screen, item, update, ready, suspend: round.pause, park: round.park, exitMenu: round.exitMenu,
      canExit, settleNow, restoreCheckpoint, updateScores,
      checkpoint: () => canExit() ? { id, ...round.checkpoint() } : null,
      render: () => { if (!loading) round.render(time); },
      snapshot: detail => loading ? {id, mode: loading} : round.snapshot(detail),
      mode: () => loading || round.mode(), done: () => round.mode() === 'finish', score: round.score,
      dispose() { round.dispose?.(); master?.disconnect(); if (audio && !output) void audio.close(); },
      advanceTime(ms) {
        for (let left=ms; left>0; left-=1000/60) {
          const dt = Math.min(left/1000, 1/60);
          time += dt;
          if (round.active() && round.mode() !== 'paused') round.update(dt);
        }
        round.resetClock();
        round.render(time);
      },
    };
  }
  function standalone(id) {
    const root = document.getElementById(id);
    const round = create(id, {root, artBase: new URL('../art/', document.baseURI)});
    window.render_game_to_text = () => JSON.stringify(round.snapshot());
    window.advanceTime = ms => round.ready.then(() => round.advanceTime(ms));
  }
  return { define, games, create, standalone };
})();
