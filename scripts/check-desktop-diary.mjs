import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { request } from '../dist/client.js';

export async function checkDiary(window, shot) {
  const data = process.env.MIKU_HOME;
  const read = js => window.webContents.executeJavaScript(js);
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
  console.log('日记、留言、草稿、冲突、日期、头像、面板与聊天通过。');
}
