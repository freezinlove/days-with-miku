// The desktop draws the controls and status into the CRT texture. Coordinates match
// the original 328 x 212 artwork. Text is rendered at the texture's native resolution.
const ink = '#151237', mint = '#76ffe2', pink = '#ff94bc', gold = '#ffe796', white = '#fff7e8';
const score = n => String(n).padStart(4, '0');

export function clickKey(id, mode, x, y) {
  if (mode === 'home' && x >= 26 && x <= 143 && y >= 154 && y <= 186) return 'Enter';
  if (mode === 'pick' && y >= 65 && y <= 155 && x >= 16 && x < 312) {
    const column = Math.floor((x - 16) / 100);
    if ((x - 16) % 100 < 96) return 'Digit' + (column + 1);
  }
  if (mode === 'paused' && id === 'echo-rush') {
    if (y >= 112 && y < 138) {
      if (x >= 47 && x < 155) return 'KeyP';
      if (x >= 173 && x < 281) return 'Enter';
    }
    return;
  }
  if (mode === 'paused') return 'KeyP';
  if (id === 'note-runner' && mode === 'running') return x < 164 ? 'ArrowDown' : 'Space';
  if (id === 'beat-wing' && (mode === 'running' || mode === 'ready')) return 'Space';
}

export function drawOverlay(g, name, help, s, item) {
  function rect(x, y, w, h, color, r = 0) {
    g.fillStyle = color;
    g.beginPath(); g.roundRect(x, y, w, h, r); g.fill();
  }
  function text(str, x, y, size = 11, color = white, align = 'center', max = 320) {
    g.fillStyle = color;
    g.font = '700 ' + size + 'px "Noto Sans SC","Microsoft YaHei",sans-serif';
    g.textBaseline = 'middle'; g.textAlign = align;
    g.fillText(str, x, y, max);
  }
  if (s.mode === 'loading' || s.mode === 'error') {
    rect(0, 0, 328, 212, ink);
    text(s.mode === 'loading' ? '载入中…' : '游戏图片加载失败，按 Esc 返回', 164, 106);
    return;
  }
  const snake = s.id === 'leek-loop', flight = s.id === 'beat-wing', runner = s.id === 'note-runner';
  const status = s.notice || (s.score > s.rival ? '领先她 ' + (s.score - s.rival) + ' 分' : '她的纪录  ' + score(s.rival));
  if (s.mode === 'home' || s.mode === 'finish') {
    const start = s.mode === 'home';
    if (start) {
      text(name, 84, 135, 12, white);
      // Mirror the original standalone pages' stepped yellow play button.
      rect(31, 156, 107, 3, '#fff9b0');
      rect(28, 159, 113, 18, '#ffdc59');
      rect(28, 177, 113, 3, '#ffb436');
      rect(31, 180, 107, 4, '#d96142');
      text('▶  开始游戏', 84, 168, 13, '#281947');
    } else {
      const label = s.score > s.best ? '新纪录！' : '本局得分';
      text(s.floor ? '第 ' + s.floor + ' 层 · ' + label : label, 84, 101, 11, gold);
      text(score(s.score), 84, 125, 23, mint);
      if (runner) text(s.meters + ' m   音符 × ' + s.notes, 84, 144, 10, white, 'center', 137);
      text('正在返回游戏列表', 84, 170, 11);
    }
    rect(0, 190, 328, 22, ink);
    text(start ? '空格 / Enter 开始' : '你的最高分  ' + score(Math.max(s.best, s.score)), 10, 201, 10, mint, 'left');
    text(start ? help : '她的最高分  ' + score(s.rival), 318, 201, 10, white, 'right');
    return;
  }
  text('得分  ' + score(s.score), 9, 13, 12, gold, 'left');
  if (runner) {
    const live = s.phase === 'encore';
    item(g,'note',131,9);
    text(live?'39 LIVE':s.charge+' / 39',169,12,11,live?pink:white);
    rect(131,21,65,2,'#383260');
    rect(131,21,65*(live?1:s.charge/39),2,live?pink:s.charge>=35?gold:mint);
    if (!live && s.glow) {
      g.save();
      g.globalAlpha=s.glow;
      rect(131,20,65*s.charge/39,2,white);
      g.restore();
    }
    text('最高  ' + score(Math.max(s.best,s.score)),319,13,11,mint,'right',110);
    text(s.meters+' m',9,201,10,mint,'left',64);
    text(live?'39 演唱会':s.world,110,201,10,gold);
    text(status,319,201,10,white,'right',166);
  } else {
    text(snake ? s.remaining : flight ? '通过  ' + s.passed : s.hp + ' / ' + s.maxHp + ' HP', 164, 13, 12, snake && s.remaining <= '00:10' ? pink : white);
    text(snake || flight ? '最高  ' + score(Math.max(s.best,s.score)) :
      s.waveText, 319, 13, 11, mint, 'right', 119);
    text('LV.' + String(s.level).padStart(2,'0'), 9, 201, 10, mint, 'left');
    if (snake || flight) {
      const bonus = snake ? (s.power ? '双倍  ' + s.power.toFixed(1) + 's' : '大葱 × ' + s.leeks) :
        (s.shield ? '护盾  ' : '') + (s.boost ? '助力 ' + s.boost.toFixed(1) + 's' : '音符 × ' + s.notes);
      text(bonus, 50, 201, 10, gold, 'left', 82);
      text(s.mode === 'ready' && flight ? '轻点 / 空格喷气起飞' : status, 319, 201, 10, white, 'right', 180);
    } else {
      rect(49, 199, 93, 5, '#443872', 2);
      rect(49, 199, Math.min(1, s.xp) * 93, 5, mint, 2);
      text('清除 ' + s.kills, 191, 201, 10);
      text(s.encore, 318, 201, 10, s.encoreLeft ? mint : gold, 'right');
      if (s.notice && s.mode === 'run') {
        rect(90, 38, 148, 18, '#151237df', 4);
        text(s.notice, 164, 47, 10, gold, 'center', 142);
      }
    }
  }
  if (s.mode === 'paused' || s.mode === 'pick') {
    rect(0, 0, 328, 212, '#0b092ac9');
    if (s.mode === 'paused') {
      if (s.floor) {
        text('已暂停', 164, 37, 16, mint);
        text('第 ' + s.floor + ' 层　清除 ' + s.kills + '　得分 ' + score(s.score), 164, 59);
        const perks = s.loadout;
        if (!perks.length) text('拾取晶片，解锁本局强化', 164, 85, 10);
        for (let i=0; i<perks.length; i+=6) {
          text(perks.slice(i,i+6).join(' · '), 164, 74 + i*2, 9, white, 'center', 300);
        }
        rect(47,112,108,26,mint,4);
        rect(173,112,108,26,gold,4);
        text('P 继续游戏',101,125,11,ink);
        text('Enter 结算本局',227,125,11,ink);
        text('Esc 退出选项',164,159,10);
        return;
      }
      text('已暂停', 164, 76, 19, mint);
      text(help, 164, 104);
      text('P 继续游戏      Esc 退出选项', 164, 132, 11, gold);
      return;
    }
    text('升级！选择一项强化', 164, 44, 15, mint);
    for (const [i,c] of s.choices.entries()) {
      const x = 16 + i * 100;
      rect(x, 65, 96, 90, c.tint, 5);
      rect(x+1, 66, 94, 88, '#231b50', 4);
      text(String(i+1), x+11, 78, 13, c.tint);
      text(c.max === null ? '属性 ×' + c.rank : c.rank + '/' + c.max, x+78, 78, 9, white, 'center', 35);
      item(g, c.iconId, x+(c.iconId === 'heart' ? 43 : 40), 72);
      text(c.name, x+48, 100, 12, c.tint);
      text(c.descA, x+48, 121, 10);
      text(c.descB, x+48, 136, 10);
    }
    text('按 1、2、3 或点击卡片', 164, 176, 11, gold);
  }
}
