import { PianoGame } from './engine.js';

const navy = '#13122d', mint = '#86ffde', gold = '#ffe18d', cream = '#fff6ec', muted = '#c7c5e7';
const tips = [
  ['A / D', '移动，双击冲刺。空中也能冲一次'],
  ['W / 空格', '短按小跳，长按高跳，可二段跳'],
  ['J', '长按连击。冲刺中接风火轮或飞旋'],
  ['W + J', '升空上挑，对付蝙蝠与飞行首领'],
  ['S + J / S + W', '空中重砸 / 向下穿过悬空平台'],
  ['I / O / L', '旋风 / 落葱 / 满 39 格后开麦'],
  ['P / Esc', '暂停 / 结算或保存。练习按 F 充能'],
];
function panel(g, ui) {
  const fill = (x,y,w,h,color) => {g.fillStyle=color;g.fillRect(x,y,w,h)};
  function label(s,x,y,size,color=cream,align='center',limit=294) {
    g.font='bold '+size+'px "Microsoft YaHei UI","Noto Sans SC",sans-serif';
    g.textBaseline='middle';g.textAlign=align;g.fillStyle=color;g.fillText(s,x,y,limit);
  }
  fill(0,0,328,212,'#090822bd');
  const frame = (x,y,w,h) => {
    fill(x,y,w,h,mint);
    fill(x+2,y+2,w-4,h-4,navy);
  };
  if (ui.help) {
    frame(7,5,314,202);
    const d = PianoGame.difficulties[ui.difficulty];
    label('招式表    ·    难度 '+ui.difficulty+'    得分 ×'+d.scoreRate,164,21,13,gold);
    tips.forEach(([k,v],i)=>{
      if (i%2===0) fill(16,33+i*18,296,17,'#292748');
      label(k,22,42+i*18,10,mint,'left',76);
      label(v,102,42+i*18,10,cream,'left',205);
    });
    label(ui.difficulty===1?'通关五章解锁下一档与局内强化':'每局八次强化，三项各可升三级，跨章保留',164,169,10,gold);
    label('H / Esc  返回   ·   正式挑战才计入排行榜',164,190,10,muted);
    return;
  }
  frame(16,25,296,162);
  const saved = ui.panel === 'saved', bad = ui.panel === 'corrupt', data = ui.saved;
  label(bad?'存档无法读取':saved?'继续上局？':'确认放弃这一局？',164,51,16,gold);
  if (bad) {
    label('本局数据不完整或版本不兼容',164,80,11);
    label('重开前会备份原存档，已解锁进度保留',164,102,10,muted);
  } else {
    const stage = Math.ceil(data.room/4)+'-'+(1+(data.room-1)%4);
    label((data.practice?'练习':'正式挑战')+'    ·    难度 '+data.difficulty+'    ·    '+stage+'  '+PianoGame.rooms[data.room].name,164,79,11);
    label(saved?'已获得 '+data.score+' 分':'清除本局存档，当前分数不会入榜',164,102,12,saved?mint:'#ff95b1');
  }
  const labels = bad?['返回列表','备份后重开']:saved?['继续上局','另开新局']:['取消','放弃本局'];
  labels.forEach((s,i)=>{
    const x=34+i*136, active=ui.confirm===i;
    fill(x,127,124,28,active?(saved || !i ? mint : '#ff95b1'):'#373457');
    label(s,x+62,141,12,active?navy:cream);
  });
  label('← →  选择     Enter  确认     Esc  返回',164,170,10,muted);
}

export function compose(canvas, draw) {
  const g = canvas.getContext('2d');
  return (ui,ctx,w,h) => {
    draw(ui);
    if (ui.panel || ui.help) {
      g.save();
      panel(g,ui);
      g.restore();
    }
    ctx.save();
    ctx.imageSmoothingEnabled=false;
    ctx.drawImage(canvas,0,0,w,h);
    ctx.restore();
  };
}
