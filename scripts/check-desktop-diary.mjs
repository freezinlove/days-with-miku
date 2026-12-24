import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { request } from '../dist/client.js';
import { DatabaseSync } from 'node:sqlite';

export async function checkDiary(window, shot) {
  const data = process.env.MIKU_HOME;
  const read = js => window.webContents.executeJavaScript(js)
    .catch(cause => { throw new Error('Electron expression failed: ' + js, { cause }); });
  const query = css => 'document.querySelector('+JSON.stringify(css)+')';
  async function until(code) {
    const deadline = Date.now()+30000;
    while (!await read(code)) {
      if (Date.now()>deadline) throw Error('Timeout: '+code);
      await wait(70);
    }
  }
  async function click(css) {
    await until(query(css)+'?.checkVisibility() && !'+query(css)+'.disabled');
    await read(query(css)+'.click()');
  }
  async function fill(css,value) {
    await until(query(css)+'?.checkVisibility()');
    await read('(()=>{const input='+query(css)+';input.value='+JSON.stringify(value)+';input.dispatchEvent(new Event("input",{bubbles:true}))})()');
  }
  await until("document.querySelector('#ws').hidden");
  const date=await read("new Intl.DateTimeFormat('sv-SE').format(new Date())");
  const month = date.slice(0,7);
  const dir = join(data,'memory','journal');
  mkdirSync(dir,{recursive:true});
  const first = '对面楼的灯一扇一扇亮起来。\n数到第七扇的时候，有一盏又灭了。';
  const second = '我把它留在了七里面。\n说不定人家只是去厨房倒杯水。';
  writeFileSync(join(dir,month+'.md'),'# '+month+'\n\n## 写于 '+date+' 14 时\n\n'+first.replace('\n','\n\n')+'\n\n## '+date+'\n\n'+second);
  const comments = ['后来它又亮起来了吗？','亮啦。','那我这扇，今晚记得也算进去。','你这扇我单独数。'];
  const thread = join(data,'memory','diary',month);
  mkdirSync(thread,{recursive:true});
  writeFileSync(join(thread,date.slice(8)+'.miku.jsonl'),comments.map((text,i)=>
    JSON.stringify({author:i%2?'miku':'user',at:new Date(Date.now()-(comments.length-i)*60000).toISOString(),text})+'\n').join(''));
  await click('[data-open=diary]');
  await until("document.querySelector('.diary-prose')?.textContent.includes('厨房')");
  assert.equal(await read(query('.diary-prose')+'.innerText'),first+'\n\n'+second);
  assert.equal(await read("document.querySelectorAll('.diary-prose > p').length"), 2, '段内换行保留，空行分段');
  assert.ok(await read("getComputedStyle(document.querySelector('.diary-prose')).fontFamily === getComputedStyle(document.body).fontFamily"));
  const visibleComments = "[...document.querySelectorAll('.diary-comment')].filter(row=>row.checkVisibility()).map(row=>row.lastElementChild.textContent)";
  assert.deepEqual(await read(visibleComments),comments);
  const pose = 'mikuCheck.scene().camera';
  const arrive = name => until(pose+'.target==="'+name+'" && '+pose+'.arrived');
  await arrive('portrait');
  await until("mikuCheck.scene().action==='seated-idle'");
  async function frame(name) {
    await wait(350);
    const dims = await read("(()=>{const {x,y,r}=mikuCheck.head();const rect=document.querySelector('#ws').getBoundingClientRect();return {x:x/innerWidth,y:y/innerHeight,r:r/innerWidth,left:rect.left/innerWidth}})()");
    console.log(name,await read('[innerWidth,innerHeight,mikuCheck.scene().action]'),dims);
    await shot(name);
    assert.ok(dims.x>0.27 && dims.x<0.49 && dims.x+dims.r*.65<dims.left && dims.y>0.18 && dims.y<.65);
  }
  await frame('diary-idle');
  // Compare widths during the same seated loop, before starting and ending a focus session.
  const [width,height]=window.getContentSize();
  window.setContentSize(1280,550);
  await until("Math.abs(innerWidth/innerHeight-1280/550)<0.02 && mikuCheck.scene().action==='seated-idle'");
  await frame('diary-wide');
  window.setContentSize(width,height);
  await until('Math.abs(innerWidth/innerHeight-'+width/height+')<0.02');
  await click('#chat-open');
  assert.ok(!await read(query('#pomodoro')+'.checkVisibility()'));
  await shot('diary-chat');
  await read("document.querySelector('#stage').dispatchEvent(new PointerEvent('pointerdown'))");
  await click('.focus-start');
  await until("mikuCheck.scene().action==='typing'");
  await frame('diary-focus');
  await click('[data-focus=end]');
  const field = '.diary-reply textarea';
  const draft = '留住草稿\n第二行';
  const widthBefore = await read(query(field)+'.clientWidth');
  assert.ok(await read(query('.diary-reply button')+'.hidden'));
  await fill(field,draft);
  await read(`window.draftField=document.querySelector('${field}');
    draftField.focus();draftField.setSelectionRange(1,3)`);
  assert.equal(await read('draftField.clientWidth'),widthBefore);
  assert.ok(await read('draftField.clientHeight > parseFloat(getComputedStyle(draftField).lineHeight)'));
  for (const flag of ['shiftKey','isComposing']) {
    assert.ok(await read(`draftField.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',cancelable:true,${flag}:true}))`));
  }
  const other=await read("new Intl.DateTimeFormat('sv-SE').format(new Date(Date.now()-2*86400000))");
  await request(data,'/diary',{date:other,text:'另一页更新',expected:''});
  await wait(300);
  assert.ok(await read("draftField===document.activeElement && draftField.selectionStart===1 && draftField.selectionEnd===3"));
  await read('delete window.draftField');
  await click('[data-prev]');
  await until("!!document.querySelector('.diary-empty')");
  // Recreate the previous day's stale control state before returning to the window.
  await read(`const calendarInput=document.querySelector('.diary-nav input');
    calendarInput.max=calendarInput.value;
    document.querySelector('[data-next]').disabled=true;
    window.dispatchEvent(new Event('focus'))`);
  assert.equal(await read(query('.diary-nav input')+'.max'),date);
  await click('[data-next]');
  await until(query(field)+'?.value==='+JSON.stringify(draft));
  await click('.diary-reply button');
  await until(visibleComments+'.length===5');
  await fill(field,'我等会儿回来。');
  await read(query(field)+".dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',cancelable:true}))");
  await until(visibleComments+'.length===6');
  assert.deepEqual(await read(visibleComments),[...comments,draft,'我等会儿回来。']);
  assert.equal((await request(data,'/diary?diary=miku&date='+date)).comments.at(-2).text,draft);
  await request(data,'/diary/comment',{date,diary:'miku',text:'我回来了。'});
  await until(visibleComments+'.length===7');
  await click('[data-write]');
  await fill('.diary textarea','今天录琴多收了两秒雨声。');
  await click('[data-author=miku]');
  await click('[data-write]');
  await until(query('.diary textarea')+'?.value.includes("雨声")');
  await click('[data-save]');
  await until(query('.diary-prose')+'?.textContent.includes("雨声")');
  await click('[data-write]');
  await fill('.diary textarea','最初的草稿');
  await request(data,'/diary',{date,text:'在另一处编辑过',expected:'今天录琴多收了两秒雨声。'});
  await click('[data-save]');
  await until(query('.diary-latest')+'?.textContent.includes("另一处")');
  assert.equal(await read(query('.diary textarea')+'.value'),'最初的草稿');
  await request(data,'/diary',{date,text:'后来又更新了',expected:'在另一处编辑过'});
  await wait(300);
  await fill('.diary textarea','只核对过第一版');
  await click('[data-save]');
  await until(query('.diary-latest')+'?.textContent.includes("后来又更新了")');
  assert.equal((await request(data,'/diary?diary=user&date='+date)).text,'后来又更新了');
  assert.equal(await read(query('.diary textarea')+'.value'),'只核对过第一版');
  await fill('.diary textarea','两秒雨声留下了。');
  await click('[data-save]');
  await until(query('.diary-prose')+'?.textContent.includes("留下了")');
  assert.equal((await request(data,'/diary?diary=user&date='+date)).text,'两秒雨声留下了。');
  for (const kind of ['tasks','skills','settings','diary']) {
    await click('[data-open='+kind+']');
    await wait(180);
    assert.equal(await read(pose+'.target'),'portrait');
  }
  window.setContentSize(960,540);
  await wait(500);
  await shot('diary-min');
  assert.ok(await read('(()=>{const page=document.querySelector(".diary");return page.scrollWidth<=page.clientWidth && page.scrollHeight<=page.clientHeight+1})()'));
  await fill(field,'a'.repeat(600));
  assert.ok(await read(`(()=>{const page=document.querySelector('.diary-page'), input=document.querySelector('${field}');
    return page.scrollWidth<=page.clientWidth && input.form.getBoundingClientRect().bottom<=page.getBoundingClientRect().bottom+1 &&
      input.scrollHeight>input.clientHeight &&
      input.clientHeight<=4*parseFloat(getComputedStyle(input).lineHeight)+1})()`));
  const earlier=await read(`(()=>{const picker=document.querySelector('.diary-nav input');
    picker.stepDown(7);picker.dispatchEvent(new Event('change'));return picker.value})()`);
  await click('[data-write]');
  await fill('.diary textarea','补记小纸船。');
  await click('[data-save]');
  await until(query('.diary-prose')+'?.textContent.includes("小纸船")');
  assert.equal((await request(data,'/diary?diary=user&date='+earlier)).text,'补记小纸船。');
  window.setContentSize(width,height);
  await click('[data-nav=close]');
  await arrive('main');
  await checkActivity(window, shot, { read, until, click, query });
  console.log('日记、留言、草稿、冲突、日期、头像、面板与聊天通过。');
}

async function checkActivity(window, shot, { read, until, click, query }) {
  const today = new Date();
  const local = date => new Intl.DateTimeFormat('sv-SE').format(date);
  const sample = new Date(today); sample.setDate(today.getDate() - 1);
  const yesterday = local(sample), year = today.getFullYear();
  const longYear = year - 2, longTotal = 8_765_432_109_876_543;
  const data = process.env.MIKU_HOME;
  const db = new DatabaseSync(join(data, 'focus.sqlite'));
  try {
    const focus = db.prepare("INSERT INTO focus VALUES (?, 'pomodoro', ?, ?)");
    const tokens = db.prepare('INSERT INTO token_response VALUES (?, ?, ?)');
    focus.run('today', local(today), 60000);
    tokens.run('today', local(today), 100);
    for (let i = 1; i <= 365; i++) {
      const day = new Date(today); day.setDate(day.getDate() - i);
      const date = local(day);
      if (i % 5 !== 0) focus.run('calendar-fixture-' + i, date, i === 1 ? 9_300_000 : (i * 59 % 270) * 60_000);
      if (i <= 120 && i % 9 !== 0) tokens.run('calendar-fixture-' + i, date, (i * 15869 % 133700) * 141);
    }
    // The narrow layout needs both units and distinct heat levels regardless of today's date.
    for (const [i,minutes] of [1,2,3,59].entries())
      focus.run('layout-' + i, longYear + '-07-0' + (i+1), minutes * 60000);
    tokens.run('calendar-long-total', longYear + '-07-05', longTotal);
    // The first imported token predates reliable coverage. Keep that earlier page reachable.
  } finally { db.close(); }
  const work = new DatabaseSync(join(data, 'work.sqlite'));
  try {
    work.prepare('UPDATE companion_time SET ms=ms+60000 WHERE day=?').run(local(today));
    const add = work.prepare('INSERT OR IGNORE INTO companion_time(day,ms) VALUES (?,?)');
    for (let i = 1; i <= 365; i++) {
      const day = new Date(today);
      day.setDate(day.getDate() - i);
      if (i % 6) add.run(local(day), (i * 91 % 490 + 20) * 60_000);
    }
  } finally { work.close(); }
  window.setContentSize(1600, 900);
  await click('[data-open=settings]');
  await click('[data-page=me]');
  assert.ok(await read('!!document.querySelector("[data-pick-avatar]")'));
  await until("document.querySelectorAll('.activity-chart').length===1 && !!document.querySelector('.activity-chart.focus')");
  await until("mikuCheck.scene().camera.target==='portrait' && mikuCheck.scene().camera.arrived && Number(getComputedStyle(document.querySelector('#ws')).opacity)===1");
  assert.deepEqual(await read('[innerWidth,innerHeight]'), [1600, 900]);
  const selectMetric = '.activity-metric', menu = '.activity-metric-menu';
  const menuOpen = `Boolean(document.querySelector('${menu}:popover-open'))`;
  const inViewport = selector => `(() => {
    const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
    return !!r && r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  })()`;
  const selectView = view => '[data-view="' + view + '"]';
  const pressed = view => read(query(selectView(view)) + '.getAttribute("aria-pressed")');
  const press = keyCode => {
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode });
  };
  const closeMenu = () => until('!(' + menuOpen + ')');
  const openMenu = async () => {
    if (!await read(menuOpen)) await click(selectMetric);
    await until(menuOpen);
  };
  const choose = async metric => {
    await openMenu();
    await click('[data-metric="' + metric + '"]');
    await closeMenu();
  };
  const capture = async name => { await wait(220); await shot('activity-layout-' + name); };
  async function checkGrid() {
    const geometry = await read(`(() => {
      const grid=document.querySelector('.activity-grid');
      const cells=[...grid.querySelectorAll('.activity-cell')].map(cell=>cell.getBoundingClientRect());
      const pixels=n=>Math.round(n*devicePixelRatio);
      const sizes=new Set(), gaps=new Set();
      cells.forEach((c,i)=>{
        sizes.add(pixels(c.right)-pixels(c.left));
        sizes.add(pixels(c.bottom)-pixels(c.top));
        if (i>=7) gaps.add(pixels(c.left)-pixels(cells[i-7].right));
        if (i%7) gaps.add(pixels(c.top)-pixels(cells[i-1].bottom));
      });
      const viewport = grid.parentElement;
      return {columns:grid.childElementCount, sizes:[...sizes], gaps:[...gaps], ratio:devicePixelRatio,
        overflow:viewport.scrollWidth-viewport.clientWidth};
    })()`);
    console.log('热力图物理像素',geometry);
    assert.equal(geometry.sizes.length,1,'所有方格宽高一致');
    assert.equal(geometry.gaps.length,1,'横向和纵向间距一致');
    assert(geometry.gaps[0]>0);
    assert.equal(geometry.overflow,0,'日历应完整放下所有列');
  }
  async function calendarShot(name) {
    if (!process.env.MIKU_CHECK_SHOTS) return;
    await wait(480);
    const bounds = await read(`(() => {
      const r=document.querySelector('.activity-calendar').getBoundingClientRect();
      const y=Math.floor(r.y)-10;
      return {x:Math.floor(r.x)-14,y,width:Math.ceil(r.width)+28,height:Math.ceil(r.bottom-y)+10};
    })()`);
    const image = await window.webContents.capturePage(bounds);
    writeFileSync(join(process.env.MIKU_CHECK_SHOTS, 'calendar-' + name + '.png'), image.toPNG());
  }
  async function checkHover(view) {
    const center = await read(`(() => {
      const cell=[...document.querySelectorAll('.activity-cell:is([data-level="1"],[data-level="2"],[data-level="3"],[data-level="4"])')].at(-1);
      const r=cell.getBoundingClientRect();
      return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
    })()`);
    window.webContents.sendInputEvent({type:'mouseMove',...center});
    await until('!!document.querySelector(".activity-grid .highlight")');
    const [date,value] = await read("[...document.querySelectorAll('.activity-readout > :is(span,strong)')].map(el => el.textContent)");
    assert.match(date,view==='day'?/\d+月\d+日 · 周/:view==='week'?/^\d+月\d+日/:/^截至 \d+月\d+日/);
    assert.match(value,/^[\d,]+ Token$/);
    assert.ok(await read("document.querySelector('.activity-readout').getBoundingClientRect().top >= document.querySelector('.activity-months').getBoundingClientRect().bottom"));
    assert.equal(await read("document.querySelectorAll('.activity-column.highlight').length"),view==='day'?0:1);
    assert.equal(await read("document.querySelectorAll('.activity-cell.highlight').length"),view==='day'?1:0);
    await calendarShot('token-hover-'+view);
    window.webContents.sendInputEvent({type:'mouseMove',x:2,y:2});
    await until('!document.querySelector(".activity-grid .highlight")');
  }
  assert.equal(await read(query(selectMetric) + '.textContent.trim()'), '专注时间');
  assert.equal(await pressed('day'), 'true');
  assert.equal(await read(query('[data-shift="6"]') + '.disabled'), true);
  await read('window.activityRoot = document.querySelector(".activity-calendar"); void 0');
  await capture('focus-1600');
  await checkGrid();
  const zoom = window.webContents.getZoomFactor();
  try {
    for (const factor of [1.25, 1.5]) {
      window.webContents.setZoomFactor(factor);
      await wait(300);
      await checkGrid();
    }
  } finally { window.webContents.setZoomFactor(zoom); }
  await wait(250);
  const gridY = query('.activity-grid') + '.getBoundingClientRect().top';
  const beforeMenu = await read(gridY);
  await click(selectMetric);
  await until(menuOpen);
  assert.equal(await read(gridY), beforeMenu);
  assert.ok(await read(inViewport(menu + ':popover-open')));
  assert.equal(await read(query('[data-metric=focus]') + '.getAttribute("aria-checked")'), 'true');
  await until("document.activeElement.dataset.metric === 'focus'");
  assert.ok(await read(`(() => {
    const menu = document.querySelector('.activity-metric-menu');
    const item = menu.querySelector('[data-metric]');
    return menu.querySelectorAll('button').length === 4 && !menu.querySelector('[data-help],.activity-summary') &&
      getComputedStyle(item).fontSize === getComputedStyle(document.body).fontSize &&
      menu.offsetWidth < parseFloat(getComputedStyle(item).fontSize) * 14 &&
      menu.scrollWidth <= menu.clientWidth && document.querySelector('.activity-heading [data-help]').checkVisibility();
  })()`));
  await capture('menu-1600');
  window.webContents.focus();
  press('Down');
  await until("document.activeElement.dataset.metric === 'token'");
  press('Enter');
  await closeMenu();
  assert.equal(await read(query(selectMetric) + '.textContent.trim()'), 'Token 活动');
  assert.equal(await read(query('[data-metric=token]') + '.getAttribute("aria-checked")'), 'true');
  assert.equal(await read("document.querySelector('.activity-modes').textContent.replace(/\\s+/g,'')"), '每天每周累计总量');
  await capture('token-1600');
  await click(selectMetric);
  await until(menuOpen + " && document.activeElement.dataset.metric === 'token'");
  press('Escape');
  await closeMenu();
  assert.ok(await read("document.activeElement.classList.contains('activity-metric') && !document.querySelector('#ws').hidden"));
  await click(selectMetric);
  await until(menuOpen);
  const outside = await read(`(() => {
    const r = document.querySelector('#ws .wh .tb').getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  for (const type of ['mouseDown', 'mouseUp']) window.webContents.sendInputEvent({ type, ...outside, button: 'left', clickCount: 1 });
  await closeMenu();

  await read("window.firstCalendarCell = document.querySelector('.activity-cell');void 0");
  const labels = { focus: '专注时间', token: 'Token 活动', together: '陪伴时长', both: '同时显示' };
  for (const metric of Object.keys(labels)) {
    await choose(metric);
    assert.equal(await read(query(selectMetric) + '.textContent.trim()'), labels[metric]);
    for (const view of ['day', 'week', 'total']) {
      await click(selectView(view));
      assert.equal(await pressed(view), 'true');
      assert.ok(await read("window.firstCalendarCell === document.querySelector('.activity-cell')"), '视图切换复用格子');
      assert.equal(await read("document.querySelectorAll('.activity-chart').length"), metric === 'both' ? 3 : 1);
      assert.equal(await read("document.querySelectorAll('.activity-summary-name').length"), metric === 'both' ? 3 : 0);
      assert.equal(await read("document.querySelectorAll('.activity-month').length"), 6*(metric === 'both' ? 3 : 1));
      assert.ok(await read(`[...document.querySelectorAll('.activity-grid')].every(grid =>
        grid.lastElementChild.querySelector('.activity-cell:not([data-level="future"]):not([data-level="blank"])'))`),
        '当前周必须是最后一列');
      assert.ok(await read('Boolean(' + query('.activity-cell:is([data-level="1"],[data-level="2"],[data-level="3"],[data-level="4"])') + ')'));
      if (view !== 'day') assert.equal(await read("document.querySelectorAll('.activity-cell:is([data-level=\"1\"],[data-level=\"2\"],[data-level=\"3\"])').length"),0);
      assert.ok(await read(`[...document.querySelectorAll('.activity-readout')].every(el=>!el.textContent.includes('秒') && el.scrollWidth <= el.clientWidth + 1)`));
      if (metric === 'both') {
        await read("document.querySelector('.activity-grid [data-point]').dispatchEvent(new PointerEvent('pointerover',{bubbles:true}))");
        assert.equal(await read("document.querySelectorAll('.activity-grid .highlight').length"),3);
        assert.equal(await read("new Set([...document.querySelectorAll('.activity-readout span')].map(e=>e.textContent)).size"),1);
        await read("document.querySelector('.activity-grid').dispatchEvent(new PointerEvent('pointerleave'))");
      }
      if (metric === 'token') {
        await calendarShot('token-'+view);
        await checkHover(view);
      }
      if (metric === 'together') {
        assert.match(await read(query('.activity-heading [data-help]') + '.dataset.help'), /累计相伴.*今天.*本月/);
        if (view === 'day') await capture('together-1600');
        await calendarShot(view);
      }
      if (metric === 'both') {
        assert.ok(await read(`(() => {
          const [first, ...rest] = document.querySelectorAll('.activity-grid');
          const columns = grid => [...grid.parentElement.querySelectorAll('.activity-month')].map(el => el.getBoundingClientRect().x);
          return rest.every(grid => first.getBoundingClientRect().left === grid.getBoundingClientRect().left &&
            JSON.stringify(columns(first)) === JSON.stringify(columns(grid)));
        })()`));
        await capture(({ day: 'both', week: 'week', total: 'total' })[view] + '-1600');
      }
    }
  }
  assert.ok(await read(`(() => {
    return document.querySelector('.activity-calendar') === window.activityRoot &&
      document.querySelector('[data-pick-avatar]') && !!document.querySelector('[data-detail=memory]');
  })()`));

  window.setContentSize(2560, 1440);
  await wait(250);
  const large = await read('[innerWidth,innerHeight]');
  if (large[0] === 2560 && large[1] === 1440) {
    await checkGrid();
    await capture('large-2560');
    await choose('token');
    for (const view of ['day', 'week', 'total']) {
      await click(selectView(view));
      await calendarShot('large-' + view);
      await checkGrid();
    }
  } else console.log('未获得 2560 × 1440 内容区，实际为', large);

  window.setContentSize(960, 540);
  await until('innerWidth===960 && innerHeight===540');
  await choose('together');
  await capture('together-960');
  await checkGrid();
  await openMenu();
  assert.ok(await read(inViewport('.activity-metric-menu:popover-open')));
  assert.equal(await read("document.querySelectorAll('.activity-metric-menu button').length"),4);
  await capture('menu-960');
  await click(selectMetric);
  await closeMenu();
  const shift = async delta => {
    const label = query('.activity-range') + '.textContent';
    const before = await read(label);
    await click('[data-shift="' + delta + '"]');
    await until(label + '!==' + JSON.stringify(before));
  };
  await shift(-6);
  await until(inViewport('[data-today]'));
  await shift(6);
  await until(query('[data-shift="6"]')+'.disabled');
  for (let i=0; i<(today.getMonth() >= 6 ? 4 : 3); i++) await shift(-6);
  await choose('token');
  await openMenu();
  assert.equal(await pressed('total'), 'true');
  assert.match(await read(query('.activity-range') + '.textContent'), new RegExp(longYear+'年'));
  assert.equal(await read(query('.activity-readout strong') + '.textContent'), longTotal.toLocaleString('zh-CN') + ' Token');
  assert.ok(await read(query('.activity-readout') + '.scrollWidth <= ' + query('.activity-readout') + '.clientWidth + 1'));
  await click(selectMetric);
  await closeMenu();
  assert.ok(await read(query('[data-shift="-6"]')+'.disabled'));
  await click(selectView('day'));
  assert.ok(await read("!!document.querySelector('.activity-cell[data-level=missing]')"));
  await choose('focus');
  await click(selectView('day'));
  assert.match(await read(query('.activity-readout strong') + '.textContent'), /1 小时 5 分钟/);
  await read("document.querySelector('.activity-grid').scrollIntoView({block:'center'})");
  await capture('minimum-960');
  assert.match(await read(query('.activity-readout') + '.textContent'), /区间合计/);
  await read(query('.activity-grid') + '.focus()');
  await until(inViewport('.activity-readout'));
  const focusedPoint = await read(query('.activity-readout') + '.textContent');
  press('Left');
  await until(inViewport('.activity-readout') + ' && ' + query('.activity-readout') + '.textContent!==' + JSON.stringify(focusedPoint));
  const selection = `[document.activeElement.classList.contains('activity-grid'),
    document.querySelector('.activity-grid-scroll').scrollLeft,
    [...document.querySelectorAll('.activity-grid .activity-cell')].findIndex(el=>el.classList.contains('current'))]`;
  const selected = await read(selection);
  await read(`window.lastCalendarGrid = document.querySelector('.activity-grid');
    document.dispatchEvent(new Event('visibilitychange'))`);
  await wait(400);
  assert.ok(await read("window.lastCalendarGrid === document.querySelector('.activity-grid')"),'后台刷新复用方格');
  assert.deepEqual(await read(selection), selected, '刷新后保留选中的日期、滚动位置和键盘焦点');
  press('Escape');
  await until('!document.querySelector(".activity-grid .highlight")');
  const cellCenter = await read(`(() => {
    const rect = document.querySelector('.activity-grid-scroll').getBoundingClientRect();
    const cell = [...document.querySelectorAll('.activity-cell[data-level="4"]')].map(el => el.getBoundingClientRect())
      .find(r => r.left >= rect.left && r.right <= rect.right && r.top >= rect.top && r.bottom <= rect.bottom);
    return cell && { x: Math.round((cell.left + cell.right) / 2), y: Math.round((cell.top + cell.bottom) / 2) };
  })()`);
  assert.ok(cellCenter);
  window.webContents.sendInputEvent({ type: 'mouseMove', ...cellCenter });
  await until(inViewport('.activity-readout'));
  await until('!!document.querySelector(".activity-cell.highlight")');
  const pointText = query('.activity-readout') + '.textContent';
  const pinned = await read(pointText);
  const clickCell = () => {
    for (const type of ['mouseDown','mouseUp']) window.webContents.sendInputEvent({type,...cellCenter,button:'left',clickCount:1});
  };
  clickCell();
  await until('!!document.querySelector(".activity-cell.current")');
  window.webContents.sendInputEvent({type:'mouseMove',x:2,y:2});
  await wait(100);
  assert.equal(await read(pointText),pinned);
  await calendarShot('pinned-960');
  window.webContents.sendInputEvent({type:'mouseMove',...cellCenter});
  clickCell();
  await until(pointText + '.includes("区间合计")');
  assert.ok(await read('!document.querySelector(".activity-grid .current")'));
  console.log('活动日历已验证十二种组合、年份保留、菜单与图表键盘操作、固定读数、点击锁定、长数值和三图对齐。');
  await click('[data-today]');
  await until(query('[data-shift="6"]')+'.disabled');
  await window.webContents.setZoomFactor(1.25);
  try {
    const rollover = await read(`(async()=>{
      const {activityCalendar}=await import('./ui/activity.js');
      const original=document.querySelector('.activity-calendar'), root=original.cloneNode(false);
      original.replaceWith(root);
      const controller=new AbortController();
      let refresh, date='2026-12-31';
      const focus={active:()=>false,subscribe:fn=>{refresh=fn;return ()=>{}}};
      const api=async path=>({year:Number(path.split('=')[1]),today:date,focusSince:'2025-01-01',tokenSince:'2025-01-01',
        togetherSince:'2025-01-01',togetherTotalMs:0,days:{'2026-12-31':{focusMs:7200000},'2027-01-01':{focusMs:1500000}}});
      const settle=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      activityCalendar(root,{api,focus,signal:controller.signal,today:()=>date});
      const q=s=>root.querySelector(s);
      await settle();
      const entrance=root.getAnimations({subtree:true}).some(a=>a.animationName==='calendar-enter');
      const count=()=>q('.activity-column:last-child').childElementCount;
      const december=count();
      date='2027-01-01';refresh();await settle();
      const january=count();
      q('.activity-grid').focus();
      q('.activity-grid').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown'}));
      const noFuture=!q('.activity-grid .current') && !q('[data-level=future]');
      date='2027-01-02';refresh();await settle();
      const tomorrow=count();
      q('[data-view=week]').click();await settle();
      const moving=root.getAnimations({subtree:true}).some(a=>a.transitionProperty==='background-color');
      q('[data-view=total]').click();await settle();
      q('.activity-column:last-child').click();
      root.scrollIntoView({block:'center'});
      window.restoreCalendar=()=>{controller.abort();root.replaceWith(original);delete window.restoreCalendar};
      return {december,january,tomorrow,noFuture,label:q('.activity-range').textContent, divider:!!q('.year-start'),value:q('.activity-readout strong').textContent,
        overflow:root.scrollWidth-root.clientWidth,entrance,moving,reduced:matchMedia('(prefers-reduced-motion: reduce)').matches};
    })()`);
    assert.deepEqual([rollover.december,rollover.january,rollover.tomorrow,rollover.noFuture],[4,5,6,true]);
    assert.equal(rollover.label,'2026年8月 – 2027年1月');
    assert.equal(rollover.value,'25 分钟');
    assert.ok(rollover.divider && !rollover.overflow);
    assert.equal(rollover.entrance,!rollover.reduced);
    assert.equal(rollover.moving,!rollover.reduced);
    assert.ok(await read(`(() => {
      const last = document.querySelector('.activity-column.current');
      const marker = getComputedStyle(last,'::after');
      const bounds = last.getBoundingClientRect(), page = last.closest('.pg').getBoundingClientRect();
      return marker.content !== 'none' && bounds.right <= page.right && bounds.bottom + 6 < page.bottom;
    })()`));
    await wait(500);
    await read("document.querySelector('.activity-column').dispatchEvent(new PointerEvent('pointerover',{bubbles:true}))");
    assert.equal(await read(query('.activity-readout strong')+'.textContent'),'25 分钟','固定读数不会被其他列的悬停覆盖');
    await shot('calendar-new-year');
    console.log('跨年、动效与末列定位',rollover);
  } finally {
    await read('window.restoreCalendar?.()');
    window.webContents.setZoomFactor(zoom);
  }
  await click('[data-open=diary]');
  await click('[data-author=user]');
  assert.equal(await read("!!document.querySelector('.diary-focus')"), false);
  await click('[data-prev]');
  await until(query('.diary-focus') + '?.textContent.includes("2 小时 35 分钟")');
  assert.equal(await read(query('.diary-focus') + '.isContentEditable'), false);
  assert.equal((await request(data, '/diary?date=' + yesterday + '&diary=user')).focusMs, 9_300_000);
  await shot('diary-focus-footer-960');
  await click('[data-write]');
  await until("!!document.querySelector('.diary-page>textarea')");
  assert.doesNotMatch(await read(query('.diary-page>textarea') + '.value'), /专注了/);
  await click('[data-author=miku]');
  assert.equal(await read("!!document.querySelector('.diary-focus')"), false);
}
