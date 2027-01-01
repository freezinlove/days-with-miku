import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdir, rename, rm, writeFile, copyFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { dialog } from 'electron';
import { request } from '../dist/client.js';
import { musicDirectory } from '../desktop/music-folder.js';

const file = n => `${String(n).padStart(2, '0')} - Fixture.wav`;
const wav = Buffer.alloc(44 + 8000 * 2 * 90);
wav.write('RIFF', 0);
wav.writeUInt32LE(wav.length - 8, 4);
wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24);
wav.writeUInt32LE(16000, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(wav.length - 44, 40);

export async function prepareSettingsMusic(profile) {
  const folder = join(profile, 'music-fixture');
  await mkdir(folder);
  await Promise.all(Array.from({ length: 10 }, (_, index) => writeFile(join(folder, file(index + 1)), wav)));
  await writeFile(join(folder, 'cover.jpg'), 'ignore');
  await writeFile(join(profile, 'desktop.json'), JSON.stringify({ petEnabled:false, petInput:false, musicFolder: folder, track: file(1), volume: .37 }));
  return folder;
}

export async function checkSettings(window, profile, folder, provider, capture) {
  const page = window.webContents;
  const read = expression => page.executeJavaScript(expression, true).catch(error => {
    throw Error(error.message + '\n' + expression);
  });
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const click = selector => read(query(selector) + '.click()');
  async function until(expression) {
    const end = Date.now() + 15000;
    while (!await read(expression)) {
      if (Date.now() > end) throw Error('等待设置界面变化超时：' + expression + '\n' + await read(`JSON.stringify({
        media: window.fixturePlayer && [fixturePlayer.currentTime, fixturePlayer.duration, fixturePlayer.readyState, fixturePlayer.error?.message],
        music: mikuCheck.music(), visible: document.visibilityState, panel: document.body.className,
        pointer: window.settingsFixturePointer, label: document.querySelector('.control-tip')?.textContent,
      })`));
      await wait(65);
    }
  }
  const visible = selector => until(`!!${query(selector)}?.checkVisibility()`);
  const tab = async (name, selector) => {
    for (let i=0; i<2 && !await read("document.querySelector('.set nav').checkVisibility()"); i++)
      await click('#ws [data-nav=back]');
    await visible(`[data-page=${name}]`);
    await click(`[data-page=${name}]`);
    await visible(selector);
  };
  const playlists = async () => {
    await tab('playlists', '[data-add-menu]');
  };
  async function move(selector) {
    if (selector !== '#settings-help-tip:popover-open') await read(`${query(selector)}.scrollIntoView({block:'nearest'})`);
    const rect = await read(`${query(selector)}.getBoundingClientRect().toJSON()`);
    const x = Math.round(rect.x + rect.width / 2), y = Math.round(rect.y + rect.height / 2);
    await read(`window.settingsFixturePointer = document.elementFromPoint(${x}, ${y})?.outerHTML.slice(0, 160)`);
    if (selector !== '#settings-help-tip:popover-open') {
      page.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 });
      await wait(30);
    }
    page.sendInputEvent({ type: 'mouseMove', x, y });
  }
  function press(keyCode) {
    page.sendInputEvent({ type: 'keyDown', keyCode });
    page.sendInputEvent({ type: 'keyUp', keyCode });
  }
  async function shot(name) { await wait(280); await capture(name); }
  const checkButton = async selector => {
    await visible(selector);
    assert.ok(await read(`(() => {
      const style = getComputedStyle(${query(selector)});
      return style.backgroundColor !== 'rgba(0, 0, 0, 0)' && parseFloat(style.paddingInlineStart) > 0;
    })()`), selector + ' 应有常驻底色和内边距');
  };
  const service = (path, data) => request(process.env.MIKU_HOME, path, data);
  await service('/connections', { name: '本地测试服务', api: 'openai-completions', baseUrl: provider.baseUrl,
    models: ['fixture-chat', 'fixture-work'], apiKey: 'local-settings-fixture-key' });
  await service('/own-time', { level: 'off' });
  const { text: expected } = await service('/about-you');
  await service('/about-you', { expected, text: '# 记忆\n\n- 喜欢听安静的音乐。\n- 在下午记录专注时长。' });
  const skill = join(profile, 'settings-skill');
  await mkdir(skill);
  await writeFile(join(skill, 'SKILL.md'), '---\nname: settings-fixture\ndescription: 本地验收用的示例 Skill。\n---\n正文。\n');
  await service('/resources', { action: 'add', source: skill });

  window.setContentSize(1600, 900);
  window.show();
  window.focus();
  page.focus();
  page.setAudioMuted(true);
  await read(`(() => {
    const { get } = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'paused');
    Object.defineProperty(HTMLMediaElement.prototype, 'paused', { configurable: true, get() {
      if (this.src.includes('/music/')) window.fixturePlayer = this;
      return get.call(this);
    }});
  })()`);
  await click('[data-open=settings]');
  await visible('[data-resolution]');
  assert.ok(await read(`(async () => {
    const selected = document.querySelector('.set nav [aria-current=page]');
    await Promise.allSettled(selected.getAnimations().map(animation => animation.finished));
    const style = selector => getComputedStyle(document.querySelector(selector));
    const nav = style('.set nav'), active = getComputedStyle(selected);
    const title = style('.general-section > b'), row = style('.setting-row');
    return active.color === row.color && title.color === row.color &&
      nav.getPropertyValue('--control-selected') === nav.getPropertyValue('--paper-selected') &&
      parseFloat(row.fontSize) < parseFloat(title.fontSize) &&
      parseFloat(title.fontSize) < parseFloat(style('#ws .wh b').fontSize);
  })()`), '选中分类用纸面按下色，分组标题沿用墨色，字号介于正文与面板标题之间');
  const pending = await read(`(${checkPendingSettings.toString()})()`);
  assert.deepEqual(pending, { resolution:'2k', expected:'- 新记忆', hasDraft:false }, '切页期间完成的保存要更新对应的状态');
  const volume = query('[data-volume]');
  const mix = () => read("[...document.querySelectorAll('.room-sound input[type=range]')].map(el=>el.valueAsNumber)");
  assert.deepEqual(await mix(), [37,100,100,100], '旧配置保留原音量，分类不衰减');
  await read(`for(let n=38; n<=48; n++) {
    ${volume}.value=n;
    ${volume}.dispatchEvent(new Event('input',{bubbles:true}));
  }`);
  const expectVolume = value => until(`Math.abs(mikuCheck.radio().volume - ${value}) < .00001`);
  await expectVolume(.48);
  assert.equal(await read('miku.prefs.get().then(p=>p.volume)'), .37, '试听期间不写配置');
  await read(`${volume}.dispatchEvent(new Event('change',{bubbles:true}))`);
  await until('miku.prefs.get().then(p=>p.volume===.48)');
  const adjust = (key, percent) => read(`(() => {
    const control = document.querySelector('[data-level=${key}]');
    control.value = ${percent};
    for (const type of ['input','change']) control.dispatchEvent(new Event(type,{bubbles:true}));
  })()`);
  await adjust('musicVolume', 25);
  await expectVolume(.12);
  await adjust('voiceVolume', 0);
  await adjust('effectsVolume', 30);
  await expectVolume(.12);
  await adjust('volume', 0);
  await expectVolume(0);
  await visible('[data-room-muted]');
  await read(`${query('[data-level=effectsVolume]')}.focus()`);
  press('Right');
  await until(`${query('[data-level=effectsVolume]')}.value==='31'`);
  // Returning the thumb to the starting value emits input but no change.
  await read(`(() => {
    const slider = ${query('[data-level=effectsVolume]')};
    for (const n of [40,31]) {
      slider.value = n;
      slider.dispatchEvent(new Event('input',{bubbles:true}));
    }
  })()`);
  await until('miku.prefs.get().then(p=>p.effectsVolume===.31)');
  await tab('playlists', '[data-add-menu]');
  await until('miku.prefs.get().then(p=>p.volume===0 && p.musicVolume===.25 && p.voiceVolume===0 && p.effectsVolume===.31)');
  await tab('general', '[data-volume]');
  assert.deepEqual(await mix(), [0,25,0,31], '总音量为零时保留各项调节，切页不丢失');
  await adjust('volume', 48);
  await expectVolume(.12);
  await shot('room-sound-mix');
  for (const key of ['musicVolume','voiceVolume','effectsVolume']) await adjust(key, 100);
  await read(`${volume}.value=37;
    for(const event of ['input','change']) ${volume}.dispatchEvent(new Event(event,{bubbles:true}))`);
  await until('miku.prefs.get().then(p=>p.volume===.37)');
  assert.deepEqual(await read("[...document.querySelectorAll('.set nav button')].map(b=>b.textContent.trim())"),
    ['画面与声音','歌单','Miku',...await read("miku.pet.supported ? ['fufu'] : []"),'我','模型','工具与扩展','数据管理','帮助与更新']);
  await tab('model','[data-provider-edit]');
  await wait(1000);
  await checkButton('[data-provider-check]');
  assert.ok(await read(`(() => {
    const size = selector => document.querySelector(selector).getBoundingClientRect().height;
    return size('[data-add-provider]') >= size('[data-role=companion] summary') - 1 &&
      size('[data-provider-edit]') === size('#ws .wh [data-nav=close]');
  })()`), '设置页与公共控件保持相同的按钮尺寸');
  await shot('01-model-1600');
  await move('[data-provider-delete]');
  await visible('.control-tip');
  await shot('09-delete-hover-1600');
  await click('[data-provider-edit]');
  await visible('[data-directory-fetch]');
  await click('[data-picked]');
  await read(`${query('[data-model]')}.value='filter';
    ${query('[data-model]')}.dispatchEvent(new Event('input',{bubbles:true}))`);
  assert.equal(await read("!!document.querySelector('[data-page=model][data-draft]')"), false, '搜索不改变设置');
  await click('#ws [data-nav=back]');
  await visible('[data-provider-edit]');
  assert.equal(await read("!!document.querySelector('[data-page=model][data-draft]')"), false);
  await click('[data-provider-edit]');
  for (const selector of ['.advanced summary', '[data-save-only]', '[data-cancel]'])
    await checkButton(selector);
  const advancedAligned = `(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const button = rect('.advanced summary'), form = rect('.connection-form');
    return Math.abs(button.left - form.left) < 1 && button.width < form.width;
  })()`;
  assert.ok(await read(advancedAligned), '收起的高级按钮靠左且不占满整行');
  await click('.advanced summary');
  assert.ok(await read(advancedAligned), '展开后高级按钮保持靠左');
  await shot('02-model-editor-1600');
  await read(`${query('[data-context]')}.value='96K'; ${query('[data-model]')}.value='fixture-work'`);
  await click('#ws [data-nav=back]');
  await visible('.resume-provider');
  await click('.resume-provider');
  assert.equal(await read(query('[data-context]') + '.value'), '96K');
  await tab('ext', '[data-res]');
  await shot('03-resources-1600');
  await click('.res-head [data-add]');
  await visible('#res-source');
  await click('#ws [data-nav=back]');
  await visible('[data-res]');
  await tab('miku', '[data-detail=profile]');
  await visible('[role=radiogroup][aria-label="自主活动"] [data-own-time=off][aria-checked=true]');
  await visible('[data-help][aria-label="自主活动说明"]');
  await shot('04-miku-1600');
  await click('[data-detail=background]');
  await visible('[data-edit-persona][aria-label="编辑她的背景"]');
  assert.match(await read(query('.doc.profile') + '.textContent'), /重音テト/);
  await shot('background-1600');
  await click('[data-edit-persona]');
  await read(`${query('[data-long]')}.value='改过的背景'`);
  await click('[data-long-save]');
  await visible('[data-reset-persona][aria-label="恢复默认背景"]');
  assert.match(await read(query('.doc.profile') + '.textContent'), /改过的背景/);
  await click('[data-edit-persona]');
  await read(`${query('[data-long]')}.value=''`);
  await click('[data-long-save]');
  await until(`/背景是空的/.test(${query('.doc.profile')}?.textContent)`);
  await shot('background-empty-1600');
  await click('[data-reset-persona]');
  await click('.settings-confirm [value=discard]');
  await until(`!${query('[data-reset-persona]')} && /重音テト/.test(${query('.doc.profile')}?.textContent)`);
  await click('#ws [data-nav=back]');
  await visible('[data-detail=self]');
  await click('[data-detail=self]');
  await until(`/她还没写下什么/.test(${query('.doc.profile')}?.textContent)`);
  assert.equal(await read(`!!document.querySelector('.pg button, .pg textarea')`), false, '现在的她只能看');
  await shot('self-1600');
  await click('#ws [data-nav=back]');
  await visible('[data-detail=profile]');
  await click('[data-detail=profile]');
  await visible('[data-edit-persona][aria-label="编辑她的档案"]');
  await click('[data-edit-persona]');
  await read(`${query('[data-long]')}.value='未保存的档案'`);
  await click('#ws [data-nav=back]');
  await visible('[data-detail=profile]');
  assert.match(await read(query('[data-detail=profile]') + '.textContent'), /草稿/);
  await tab('me', '[data-detail=memory]');
  await click('#ws [data-nav=close]');
  await visible('.settings-confirm[open]');
  await shot('draft-confirm');
  await click('.settings-confirm [value=stay]');
  await visible('[data-detail=memory]');
  await shot('me-1600');
  await click('[data-detail=memory]');
  await visible('[data-edit-about]');
  await shot('memory-1600');
  await click('[data-edit-about]');
  await read(`${query('[data-long]')}.value='未保存的手记'`);
  await tab('model', '[data-context]');
  assert.equal(await read(query('[data-context]') + '.value'), '96K');
  assert.equal(await read(query('[data-model]') + '.value'), 'fixture-work');
  await click('[data-cancel]');
  await tab('miku', '[data-long]');
  assert.equal(await read(query('[data-long]') + '.value'), '未保存的档案');
  await click('[data-long-cancel]');
  await tab('me', '[data-long]');
  assert.equal(await read(query('[data-long]') + '.value'), '未保存的手记');
  await click('[data-long-cancel]');
  await visible('[data-edit-about]');
  await click('[data-edit-about]');
  const writeMemory = value => read(`(() => {
    const input = document.querySelector('[data-long]');
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input', {bubbles:true}));
    return [document.querySelector('[data-long-save]').disabled, document.querySelector('[data-count]').textContent];
  })()`);
  assert.deepEqual(await writeMemory('🌱'.repeat(1501)), [true, '1501 / 1500']);
  assert.deepEqual(await writeMemory('🌱'.repeat(1500)), [false, '1500 / 1500']);
  await writeMemory('在周末画画。');
  await click('[data-long-save]');
  await visible('[data-forget]');
  assert.equal(await read(query('.memory-list li span') + '.textContent'), '在周末画画。');
  await click('[data-forget]');
  await visible('[data-undo-memory]');
  assert.equal(await read(query('[data-edit-about]') + '.textContent.trim()'), '添加记忆');
  await shot('memory-undo');
  await click('[data-undo-memory]');
  await visible('[data-forget]');
  assert.equal((await service('/about-you')).text, '在周末画画。');
  const note = join(process.env.MIKU_HOME, 'memory', 'about-you.md');
  const long = '四个字。\n' + '🌱'.repeat(1505);
  await writeFile(note, long);
  await click('#ws [data-nav=back]');
  await visible('[data-detail=memory]');
  await click('[data-detail=memory]');
  await visible('[data-forget]');
  await click('[data-forget]');
  await visible('[data-undo-memory]');
  await click('[data-undo-memory]');
  await visible('[data-forget="1"]');
  assert.equal((await service('/about-you')).text, long);
  await click('[data-edit-about]');
  assert.deepEqual(await writeMemory(long), [true, '1510 / 1500']);
  assert.deepEqual(await writeMemory(long.slice(5)), [false, '1505 / 1500']);
  await writeFile(note, '🌱'.repeat(1504));
  await click('[data-long-save]');
  await visible('[data-latest]');
  assert.equal(await read(query('[data-long-save]') + '.disabled'), true);
  assert.deepEqual(await writeMemory('🌱'.repeat(1503)), [false, '1503 / 1500']);
  await click('[data-long-save]');
  await visible('[data-forget]');
  assert.equal((await service('/about-you')).text, '🌱'.repeat(1503));
  await click('#ws [data-nav=back]');
  await visible('[data-pick-avatar]');
  await visible('.activity-grid');
  assert.ok(await read(`(() => {
    const buttons = [...document.querySelectorAll('.activity-controls > button, .activity-modes button')];
    return buttons.length === 4 && buttons.every(b => getComputedStyle(b).backgroundColor === 'rgba(0, 0, 0, 0)') &&
      getComputedStyle(buttons[1]).color !== getComputedStyle(buttons[2]).color;
  })()`), '活动标题和视图使用无底色文字，选中项需要有明显区分');
  const zoom = page.getZoomFactor();
  try {
    page.setZoomFactor(1.25);
    await wait(300);
    assert.ok(await read(`['.set .pg', '.activity-heading', '.activity-controls'].every(selector => {
      const el = document.querySelector(selector);
      return el.scrollWidth <= el.clientWidth + 1;
    })`), '125% 缩放下设置页无横向溢出');
    await shot('activity-zoom-125');
  } finally { page.setZoomFactor(zoom); }
  await click('.activity-metric');
  await visible('[data-metric=both]');
  await click('[data-metric=both]');
  assert.equal(await read('document.querySelectorAll(".activity-chart .activity-summary [data-help]").length'), 3);
  await wait(400); await shot('05-activity-1600');
  await tab('help', '[data-tour]');
  await visible('[data-result-tour]');
  await shot('help-1600');
  await tab('data', '[data-open-data]');
  await shot('data-1600');
  await move('[data-open-data]');
  await visible('.control-tip');
  await shot('08-icon-hover-1600');
  await tab('general', '[data-volume]');
  await shot('06-general-1600');
  await playlists();

  const help = '[aria-label="音乐文件夹说明"]';
  const tip = '#settings-help-tip:popover-open';
  const count = n => until(`mikuCheck.music().tracks.length === ${n} && ${query(help)}.dataset.help.includes('共有 ${n} 首')`);
  await count(10);
  assert.deepEqual(await read('miku.prefs.get().then(p=>p.playlists.map(x=>x.folder))'), [folder], '旧目录已持久化');
  for (const [width, height] of [[1390,790], [1152,720], [960, 540], [2560, 1440]]) {
    window.setContentSize(width, height);
    await wait(300);
    if (width > 1600 && window.getContentSize().join() !== [width, height].join()) {
      console.log('2560×1440 不可用，实际内容区为 ' + window.getContentSize().join('×'));
      continue;
    }
    assert.deepEqual(window.getContentSize(), [width, height]);
    assert.equal(await read("document.querySelector('.set').classList.contains('compact')"),width === 960);
    if (width === 1390 || width === 1152) {
      await visible('.set nav');
      await visible('.set .pg');
      await visible('[data-refresh-all]');
      continue;
    }
    if (width === 960) {
      try {
        page.setZoomFactor(1.25);
        await wait(250);
        await click('#ws [data-nav=back]');
        await visible('.set nav');
        await shot('categories-125');
        for (const [name, selector] of [['model','[data-add-provider]'], ['ext','[data-res]'], ['miku','[data-detail=profile]'], ['me','.activity-grid'], ['data','[data-open-data]'], ['help','[data-tour]'], ['general','[data-volume]'], ['playlists','[data-add-menu]']]) {
          await tab(name, selector);
          await wait(200);
          if (name === 'general') await shot('room-sound-125');
          assert.ok(await read(`['.set','.set nav','.set .pg'].every(selector => {
            const area = document.querySelector(selector); return area.scrollWidth <= area.clientWidth + 1 && !area.scrollLeft;
          })`), name + '：最小窗口 125% 缩放不横移');
          if (name === 'model') {
            await click('[data-add-provider]');
            await visible('[data-native=qwen-token-plan-individual-cn]');
            assert.equal(await read("document.querySelectorAll('#ws [data-back], #ws [data-nav=back]').length"), 1);
            await shot('settings-providers-125');
            await click('#ws [data-nav=back]');
            await visible('[data-provider-edit]');
            await click('[data-provider-edit]');
            await visible('[data-directory-fetch]');
            await read(`${query('[data-name]')}.value='draft-at-125'`);
            await click('#ws [data-nav=back]');
            await visible('.resume-provider');
            await click('#ws [data-nav=back]');
            await visible('.set nav');
            await tab('model', '[data-directory-fetch]');
            assert.equal(await read(query('[data-name]') + '.value'), 'draft-at-125');
            await click('[data-cancel]');
          }
        }
      } finally { page.setZoomFactor(zoom); await wait(250); }
    }
    const pathFits = `Array.from(document.querySelectorAll('.settings-path')).every(row => {
      const input = row.firstElementChild.getBoundingClientRect(), button = row.lastElementChild.getBoundingClientRect();
      return Math.abs(input.height - button.height) < 1 && input.right < button.left && button.right <= row.getBoundingClientRect().right + 1;
    })`;
    await tab('data','[data-open-data]');
    assert.ok(await read(pathFits));
    await playlists();
    await move(help);
    await visible(tip);
    assert.ok(await read(`(() => { const r = ${query(tip)}.getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`));
    await shot(width === 960 ? '10-general-narrow-960' : '11-general-2560');
    press('Escape');
    // Resizing also hides the tip. Wait for Escape to be consumed before it
    // can reach the playlist page's Back action instead.
    await until(`!${query(tip)} && !!${query(help)}`);
  }
  window.setContentSize(1600, 900);
  await wait(300);
  await move(help);
  await visible(tip);
  assert.equal(await read(`${query(help)}.getAttribute('aria-describedby')`), 'settings-help-tip');
  assert.equal(await read(`${query(help)}.hasAttribute('title')`), false);
  await shot('07-music-help-1600');
  await move(tip);
  await wait(260);
  await visible(tip);
  await until('mikuCheck.music().playing && fixturePlayer.currentTime > 1');
  assert.ok(await read('Math.abs(fixturePlayer.duration-90)<.01 && mikuCheck.music().progress>0'), '本地 WAV 有时长和进度');
  assert.ok(await read(`(async()=>{
    const r=await fetch(fixturePlayer.src,{headers:{Range:'bytes=32-63'}});
    return r.status===206 && r.headers.get('content-type')==='audio/wav' &&
      r.headers.get('content-range')?.startsWith('bytes 32-63/') && (await r.arrayBuffer()).byteLength===32;
  })()`),'本地音源支持分段读取');
  const progress = await read('fixturePlayer.currentTime');
  await writeFile(join(folder, file(11)), wav);
  await count(11);
  assert.match(await read(`${query(tip)}.textContent`), /11 首/);
  assert.ok(await read(`mikuCheck.music().playing && mikuCheck.music().index === 0 && fixturePlayer.currentTime >= ${progress}`));
  await expectVolume(.37);
  press('Escape');
  await until(`!${query(tip)} && !document.querySelector('#ws').hidden`);
  await click(help);
  await visible(tip);
  await tab('miku', '[data-detail=profile]');
  await until(`!${query(tip)}`);
  await playlists();
  await read(`${query('[data-playback-mode=repeat]')}.focus({preventScroll:true})`);
  press('Tab');
  await until(`document.activeElement === ${query(help)}`);
  await visible(tip);
  press('Escape');
  await until(`!${query(tip)}`);

  await click('#music [data-m=pp]');
  // The button reflects intent immediately. Measure the playhead only once
  // the fade is silent and the actual media element is paused.
  await until('!mikuCheck.music().playing && fixturePlayer.paused && mikuCheck.radio().gain===0');
  const pausedAt = await read('fixturePlayer.currentTime');
  window.minimize(); await wait(3000); window.restore(); window.focus(); await wait(500);
  assert.equal(await read('fixturePlayer.currentTime'),pausedAt);
  assert.equal(await read('mikuCheck.music().playing'),false);
  console.log('音乐暂停状态下恢复通过');
  await rm(join(folder, file(11)));
  await count(10);
  assert.equal(await read('fixturePlayer.currentTime'), pausedAt);
  assert.equal(await read('mikuCheck.music().playing'), false);
  const renamed = '02 - Renamed fixture.wav';
  await rename(join(folder, file(2)), join(folder, renamed));
  await until(`mikuCheck.music().tracks.some(track => track.file === ${JSON.stringify(renamed)})`);
  await read(`(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      if (String(text).includes('Renamed fixture')) window.observedCrtTrack = true;
      return fillText.call(this, text, ...args);
    };
    mikuCheck.openCrt();
  })()`);
  await until('window.observedCrtTrack === true');
  await read('mikuCheck.leaveCrt()');
  await visible('[data-open=settings]');
  if (!await read(`!!${query(help)}?.checkVisibility()`)) {
    if (!await read("!!document.querySelector('#ws:not([hidden]) .set')")) await click('[data-open=settings]');
    await playlists();
  }
  await read('window.musicNotifications = 0; void (window.stopMusicFixture = miku.music.onChanged(() => window.musicNotifications++))');
  await Promise.all([11, 12, 13].map(n => writeFile(join(folder, file(n)), wav)));
  await count(13);
  await wait(550);
  assert.equal(await read('window.musicNotifications'), 1, '批量事件只通知一次');
  await rm(join(folder, file(1)));
  await count(12);
  assert.equal(await read('mikuCheck.music().tracks[mikuCheck.music().index].file'), renamed);
  assert.equal(await read('mikuCheck.music().playing'), false);
  await click('#music [data-m=pp]');
  await until('mikuCheck.music().playing');
  window.minimize(); await wait(3000); window.restore(); window.focus(); await wait(500);
  assert.ok(await read('mikuCheck.music().playing'));
  console.log('音乐播放状态下恢复通过');
  await rm(join(folder, renamed));
  await count(11);
  assert.equal(await read('mikuCheck.music().tracks[mikuCheck.music().index].file'), file(3));
  // The folder watcher publishes the new list before the candidate is audible.
  await until('!mikuCheck.music().pending && mikuCheck.music().activeFile === '+JSON.stringify(file(3)));
  assert.equal(await read('mikuCheck.music().playing'), true);

  const outside = folder + '-moved';
  await rename(folder, outside);
  await visible('[data-music-error]');
  await count(11);
  await rename(outside, folder);
  await until(`${query('[data-music-error]')}.hidden`);
  await count(11);

  const alternate = join(profile, 'other-music');
  await mkdir(alternate);
  await writeFile(join(alternate, 'New folder.wav'), wav);
  const choose = dialog.showOpenDialog;
  try {
    const before = await read('fixturePlayer.currentTime');
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    await click('[data-add-menu]');
    await visible('[data-folder]');
    await click('[data-folder]');
    await until(`!${query('[data-folder]')}.disabled`);
    assert.ok(await read(`fixturePlayer.currentTime >= ${before}`));
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [alternate] });
    await click('[data-add-menu]');
    await visible('[data-folder]');
    await click('[data-folder]');
    await until('mikuCheck.music().playlists.length === 3');
    assert.equal(await read('mikuCheck.music().folder'), folder, '添加不打断当前歌单');
    const added = '[data-album]:last-child';
    await click(added + ' [data-album-menu]');
    await visible('.album-menu:popover-open');
    await shot('settings-album-menu');
    press('Escape');
    await until("!document.querySelector('.album-menu:popover-open')");
    await click(added + ' [data-album-menu]');
    await click(added + ' [data-rename]');
    await until("document.activeElement.matches('.album-name')");
    await read("document.querySelector('.album-name').value='另一份歌单'");
    press('Enter');
    await until('mikuCheck.music().playlists.at(-1).name === "另一份歌单"');
    await read("document.querySelector('[data-playlists]').scrollIntoView({block:'center'})");
    await until("document.activeElement.matches('[data-album-menu]')");
    await shot('settings-playlists');
    await click('#ws [data-nav=close]');
    await read("mikuCheck.openCrt()");
    await until("mikuCheck.shot()==='crt' && mikuCheck.scene().camera.arrived");
    await shot('crt-playlists');
    press('PageDown');
    await until(`mikuCheck.music().folder === ${JSON.stringify(alternate)}`);
    await read('mikuCheck.leaveCrt()');
    await click('[data-open=settings]');
    await playlists();
    await count(1);
    assert.equal(await read('mikuCheck.music().folder'), alternate);
  } finally { dialog.showOpenDialog = choose; }
  const notices = await read('window.musicNotifications');
  await writeFile(join(folder, 'Old folder.wav'), wav);
  await wait(700);
  assert.equal(await read('window.musicNotifications'), notices);
  // Only the current folder is watched. Refresh all must also scan the others.
  const otherCount = "document.querySelectorAll('[data-album] [data-count]')[1].textContent";
  assert.equal(await read(otherCount),'11 首');
  await read(`${query('[data-refresh-all]')}.focus()`);
  press('Space');
  await until(`${otherCount} === '12 首' && ${query('[data-refresh-all]')}.ariaBusy === 'false'`);
  assert.ok(await read("document.activeElement.matches('[data-refresh-all]')"));
  assert.equal(await read('mikuCheck.music().folder'),alternate);
  await rm(join(alternate, 'New folder.wav'));
  await count(0);
  assert.ok(await read('mikuCheck.music().index === -1 && !mikuCheck.music().playing && document.getElementById("music").hidden'));
  await read('window.stopMusicFixture()');
  await click('[data-album]:last-child [data-album-menu]');
  await click('[data-album]:last-child [data-remove-album]');
  await until('mikuCheck.music().playlists.length===2 && mikuCheck.music().folder === mikuCheck.music().playlists[0].folder');
  await writeFile(join(alternate, 'folder-retained.txt'), 'still writable');
  await read(`miku.music.edit('select', ${JSON.stringify(folder)})`);
  await until(`mikuCheck.music().folder === ${JSON.stringify(folder)}`);
  await count(12);
  // A quick A-B-A can reuse a player and mask a broken Range implementation.
  // Switch to another local file before returning so the MP3 must seek.
  const selectAlbum = async i => {
    await click('[data-album]:nth-child('+i+') [data-select-album]');
    await until('mikuCheck.music().playing && !mikuCheck.music().pending && mikuCheck.music().activeFolder===mikuCheck.music().playlists['+(i-1)+'].folder');
  };
  await until('mikuCheck.music().playing && !mikuCheck.music().pending');
  await click('#music [data-m=pp]');
  await until('mikuCheck.radio().paused');
  await selectAlbum(1);
  const original=await read('mikuCheck.music().activeFile');
  await read('mikuCheck.radio(); fixturePlayer.currentTime=12');
  await until('mikuCheck.radio().position>=12 && !fixturePlayer.seeking');
  const savedPosition=await read('mikuCheck.radio().position');
  await selectAlbum(2);
  const localFile=await read('mikuCheck.music().activeFile');
  await click('#music [data-m=next]');
  await until('!mikuCheck.music().pending && mikuCheck.music().activeFile!=='+JSON.stringify(localFile));
  await selectAlbum(1);
  await until('!fixturePlayer.seeking && mikuCheck.radio().position>0');
  const returnedPosition=await read('mikuCheck.radio().position');
  assert.equal(await read('mikuCheck.music().activeFile'),original);
  assert.ok(returnedPosition>=savedPosition-1 && returnedPosition<savedPosition+3,'MP3 缓存释放后仍应从原处播放');
  console.log('本地 WAV 时长、单击播放和 MP3 跨歌单续播通过',{savedPosition,returnedPosition});
  await selectAlbum(2); // Keep watching the fixture folder for the metadata checks below.
  await tab('help', '[data-result-tour]');
  await read("document.querySelector('[data-result-tour]').scrollIntoView({block:'center'})");
  await shot('settings-about');

  // A numeric filename cannot supply either the title or the artist.
  const mp3 = (await readdir('music')).find(file => file.endsWith('.mp3'));
  const source = join('music',mp3);
  await copyFile(source, join(folder,'9999999.mp3'));
  await until("mikuCheck.music().tracks.some(t=>t.file==='9999999.mp3' && t.artist && t.title!=='9999999')");
  await writeFile(join(alternate,'2.mp3'),'bad audio');
  await writeFile(join(alternate,'10.wav'),wav);
  dialog.showOpenDialog = async () => ({canceled:false, filePaths:[alternate]});
  try {
    await read('miku.music.choose()');
    await until('mikuCheck.music().playlists.length === 3');
  } finally { dialog.showOpenDialog = choose; }
  await read(`miku.music.edit('select', ${JSON.stringify(alternate)})`);
  await until("mikuCheck.music().tracks.length===2 && mikuCheck.music().index===1 && mikuCheck.music().playing");
  assert.equal(await read('mikuCheck.music().tracks[0].file'),'2.mp3');
  await rm(join(alternate,'10.wav'));
  await until('mikuCheck.music().playbackError');
  await wait(600);
  assert.equal(await read('mikuCheck.music().playing'),false);
  await writeFile(join(alternate,'3.wav'),wav);
  await until("!mikuCheck.music().playbackError && mikuCheck.music().playing && mikuCheck.music().index===1");
  const notifications = new EventEmitter();
  const builtIn = musicDirectory(() => notifications.emit('change'));
  try {
    await writeFile(join(folder, 'playlist.m3u8'), `${file(5)}\n${file(3)}\n`);
    assert.deepEqual((await builtIn.list(folder)).files.slice(0, 2), [file(5), file(3)]);
    const reordered = once(notifications, 'change', { signal: AbortSignal.timeout(6000) });
    await writeFile(join(folder, 'playlist.m3u8'), `${file(6)}\n${file(4)}\n`);
    await reordered;
    assert.deepEqual((await builtIn.list(folder)).files.slice(0, 2), [file(6), file(4)]);
  } finally { builtIn.stop(); }
  console.log('设置分类与详情、说明及按钮状态、实时歌单和播放状态通过');
}

// Use the real settings panel with controlled responses. No credentials or
// preferences from the live window are needed for these interleavings.
async function checkPendingSettings() {
  const { settingsPanel } = await import('./ui/settings.js');
  const root = document.createElement('div');
  root.hidden = true;
  document.body.append(root);
  const $ = selector => root.querySelector(selector);
  const click = selector => $(selector).click();
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  const noop = () => {};
  let finish, expected, revealed, memory = '- 旧记忆';
  const delay = () => new Promise(resolve => { finish = resolve; });
  const panel = settingsPanel({
    focus: { active:()=>false, subscribe:()=>noop },
    api: async (key, body) => {
      if (key === '/desktop-providers') return { supportsModelDirectory:true, native:[], relays:[
        { id:'test', name:'测试', api:'openai-completions', baseUrl:'http://localhost', hasKey:true, models:['test'] },
      ] };
      if (key === '/connections') { await delay(); return { id:'test' }; }
      if (key === '/persona') return { text:'外部档案内容', externalPath:'fixture.md', active:true };
      if (['/own-time', '/background', '/self'].includes(key)) return {};
      if (key === '/about-you' && !body) return { text:memory };
      if (key === '/about-you') {
        expected = body.expected;
        await delay();
        if (expected !== memory) throw Error('记忆有更新');
      }
    },
    desktop:{ shell:{show:path=>{ revealed = path; }}, pet:{supported:false}, app:{info:async()=>({}), onFullScreen:()=>noop, onAudio:()=>noop},
      prefs:{get:async()=>({}), set:delay} },
    music:{subscribe:()=>noop}, sounds:{volume:key=>key==='volume' ? .5 : 1}, store:{subscribe:()=>noop}, resolution:noop,
    models:{refresh:noop, subscribe:()=>noop, find:noop, get:()=>({companion:{model:{provider:'test',id:'test'}},worker:{},groups:[]})},
  });
  let close = panel.render(root, {page:'general'});
  try {
    await settle();
    click('[data-resolution="2k"]');
    click('[data-page=me]');
    click('[data-page=general]');
    await settle();
    finish(); await settle();
    const resolution = $('[data-resolution][aria-pressed=true]')?.dataset.resolution;
    click('[data-page=me]');
    click('[data-detail=memory]'); await settle();
    click('[data-edit-about]');
    $('[data-long]').value = '- 草稿';
    click('[data-long-save]');
    panel.back();
    memory = '- 新记忆';
    finish(); await settle();
    click('[data-detail=memory]');
    $('[data-long]').value = '- 合并后的记忆';
    $('[data-long]').dispatchEvent(new Event('input'));
    click('[data-long-save]');
    // Visit a resource and return to the same pending draft in a new panel.
    click('[data-page=data]');
    close();
    close = panel.render(root, {page:'me'});
    click('[data-detail=memory]');
    finish(); await settle();
    if (!$('[data-edit-about]')) throw Error('记忆保存结束后，编辑器应回到列表');
    click('[data-page=model]'); await settle();
    click('[data-provider-edit]');
    $('[data-name]').value = '修改后的服务商';
    click('[data-save-only]');
    click('[data-page=data]');
    finish(); await settle();
    click('[data-page=miku]'); await settle();
    if (!$('[data-detail=profile]').textContent.includes('外部文件')) throw Error('未标明外部档案');
    click('[data-detail=profile]'); await settle();
    if ($('[data-edit-persona],[data-reset-persona]') || !$('.doc.profile').textContent.includes('外部档案内容'))
      throw Error('外部档案应显示为只读');
    click('[data-show-persona]');
    if (revealed !== 'fixture.md') throw Error('外部档案位置不正确');
    return {resolution, expected, hasDraft:panel.hasDraft()};
  } finally { close(); panel.dispose(); root.remove(); }
}
