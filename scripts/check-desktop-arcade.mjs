import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { request } from '../dist/client.js';

// An isolated profile, no model. Exercise actual renderer input and the persistent score API.
export async function checkArcade(window, saveShot) {
  const page = window.webContents;
  const read = code => page.executeJavaScript(code);
  // The game state can change one frame before the CRT texture is presented.
  async function capture(name) {
    await read('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))');
    await saveShot(name);
  }
  const board = async () => (await request(process.env.MIKU_HOME, '/arcade')).games;
  const state = () => read('mikuCheck.gameState()');
  const waitForTrack = (index, label) => until(async () => {
    const radio = await read('mikuCheck.music()');
    return radio.index === index && !radio.pending && radio.playing &&
      radio.activeFolder === radio.folder && radio.activeFile === radio.tracks[index].file;
  }, label);
  const key = keyCode => {
    for (const type of ['keyDown', 'keyUp']) page.sendInputEvent({ type, keyCode });
  };
  async function screenPoint(field, value) {
    // Locate a point on the curved display in CSS pixels, then send native input in DIP.
    const point = await read(`(() => {
      for (let y = 10; y < innerHeight; y += 10) {
        for (let x = 10; x < innerWidth; x += 10) {
          if (mikuCheck.crtHit(x, y)?.[${JSON.stringify(field)}] === ${JSON.stringify(value)}) return { x, y };
        }
      }
    })()`);
    assert.ok(point, 'CRT target ' + value);
    const zoom = page.getZoomFactor();
    return { x: Math.round(point.x * zoom), y: Math.round(point.y * zoom) };
  }
  async function clickScreen(field, value) {
    const pos = await screenPoint(field, value);
    page.sendInputEvent({type:'mouseMove', ...pos});
    for (const type of ['mouseDown','mouseUp']) page.sendInputEvent({ type, ...pos, button:'left', clickCount:1 });
  }
  async function until(predicate, label, ms = 20000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await predicate()) return;
      await wait(50);
    }
    throw Error(label + ' ' + JSON.stringify(await state()).slice(0, 350));
  }
  const mode = expected => until(async () => (await state())?.mode === expected, expected);
  const hideButton = 'document.querySelector("[data-open=hide]")';
  async function visitSettings() {
    const before = await state();
    await read('document.querySelector("[data-open=settings]").click()');
    await until(() => read('mikuCheck.shot()==="portrait" && mikuCheck.scene().camera.arrived && !mikuCheck.playing()'), '设置暂存对局');
    await read('document.querySelector("#ws [data-nav=close]").click()');
    await until(() => read('mikuCheck.shot()==="main" && mikuCheck.scene().camera.arrived'), '关闭设置返回房间');
    await read('mikuCheck.openCrt()');
    await mode(before.mode);
    assert.deepEqual(await state(), before, '从设置返回保留当前对局和选择');
  }
  const ids = ['leek-loop', 'beat-wing', 'echo-rush', 'note-runner', 'note-fighter'];
  // Probe the resources served by this window. A packaged app and the
  // development checkout can have different local recordings.
  const songs = await read(`Promise.all([1,2,3,4,5,6].map(async id => {
    const response = await fetch('/web/games/music/note-runner/0'+id+'.mp3', { headers:{ Range:'bytes=32-63' } });
    if (response.status === 404) return null;
    return [response.status, response.headers.get('Content-Range'), (await response.arrayBuffer()).byteLength];
  }))`);
  for (const track of songs) {
    if (!track) continue;
    assert.equal(track[0], 206, '场景曲需要支持断点续播');
    assert.match(track[1], /^bytes 32-63\/\d+$/);
    assert.equal(track[2], 32);
  }
  const soundtrack = songs.every(Boolean);
  console.log('滑音快线可用场景曲', songs.filter(Boolean).length, '/ 6');
  async function saveAndResume(i) {
    if (i === 0) await clickScreen('action', 'quit'); else key('Escape');
    await mode('exit');
    const frozen = await state();
    assert.equal(frozen.previous, 'running');
    assert.equal(frozen.choice, 'save');
    await wait(250);
    assert.deepEqual(await state(), frozen, '退出弹窗冻结本局');
    const runner = ids[i] === 'note-runner';
    if (runner && soundtrack) {
      await until(() => read('window.runnerMedia.song.paused && mikuCheck.music().playing'), '退出弹窗暂停场景曲并恢复电台');
    }
    key('Enter');
    await until(() => read('!mikuCheck.playing()'), '暂时退出到列表');
    assert.equal((await board())[i].you.length, 0);
    if (runner) {
      await until(() => read('mikuCheck.music().playing'), '暂退跑酷后恢复电台');
      await capture('note-runner-saved');
    }
    await clickScreen('game', i);
    await mode('paused');
    const restored = await state();
    assert.deepEqual(restored.player, frozen.player);
    assert.equal(restored.score, frozen.score);
    if (runner) {
      const { previous, choice, failed, ...saved } = frozen;
      assert.deepEqual(restored, { ...saved, mode: 'paused' }, '场景、里程、角色、地形、音符、节奏与暂停前一致');
      assert.ok(await read('mikuCheck.music().playing'), '等待继续时保留电台');
      await capture('note-runner-resume');
    }
    key('P');
    await mode('running');
    return frozen;
  }

  async function checkFighter(i) {
    await clickScreen('pick', i);
    await capture('games-fighter');
    await clickScreen('game', i);
    await mode('home');
    assert.equal((await state()).id, 'note-fighter');
    assert.ok(await read('mikuCheck.music().playing'), '战士标题不打断电台');
    assert.equal((await state()).maxDifficulty, 1);
    await capture('fighter-home');
    key('Right');
    key('Enter');
    await until(async () => (await state()).difficulty === 2, '预览第二档');
    assert.equal((await state()).mode, 'home');
    key('Left');
    await clickScreen('key', 'Help');
    await mode('help');
    await capture('fighter-help');
    key('Escape');
    await mode('home');
    await clickScreen('key', 'Tap1');
    await mode('select');
    await capture('fighter-map');
    await clickScreen('key', 'Tap3');
    await mode('running');
    assert.equal((await state()).room, 4);
    key('F');
    await until(async () => (await state()).hero.energy === 39, '练习充能');
    await capture('fighter-practice');
    key('Escape');
    await mode('exit');
    await capture('fighter-practice-exit');
    await clickScreen('action','save');
    await until(() => read('!mikuCheck.playing()'), '练习暂退');
    await clickScreen('game',i);
    await mode('saved');
    assert.equal((await state()).saved.practice, true);
    await capture('fighter-resume');
    const newGame = await screenPoint('key','Tap1');
    const clickAgain = () => {
      for (const type of ['mouseDown','mouseUp']) page.sendInputEvent({type,...newGame,button:'left',clickCount:1});
    };
    clickAgain();
    await mode('discard');
    clickAgain();
    await wait(150);
    assert.equal((await state()).mode,'discard','双击另开新局不能误删原存档');
    key('Escape');
    await mode('saved');
    key('Enter');
    await mode('paused');
    assert.equal((await state()).hero.energy,39);
    await visitSettings();
    key('Escape');
    await mode('exit');
    await clickScreen('action','settle');
    await until(() => read('!mikuCheck.playing()'), '结束练习');
    await capture('fighter-practice-end');
    assert.equal((await board())[i].you.length,0);
    key('Enter');
    await wait(250);
    await clickScreen('game',i);
    await mode('home');
    key('Enter');
    await mode('running');
    key('F');
    page.sendInputEvent({type:'keyDown',keyCode:'W'});
    key('J');
    page.sendInputEvent({type:'keyUp',keyCode:'W'});
    await until(async () => !(await state()).hero.ground,'上挑起跳');
    assert.equal((await state()).hero.energy,0,'正式局禁用练习充能');
    await capture('fighter-launch');
    await until(() => read('mikuCheck.radio().paused && mikuCheck.radio().gain===0'),'战斗配乐暂停电台');
    key('P');
    await mode('paused');
    await until(() => read('mikuCheck.music().playing'),'暂停战斗后恢复电台');
    key('P');
    await mode('running');
    await until(() => read('mikuCheck.radio().paused && mikuCheck.radio().gain===0'),'继续战斗后再次暂停电台');
    page.sendInputEvent({type:'keyDown',keyCode:'J'});
    try { await until(async () => (await state()).score>0, '正式局首次击杀'); }
    finally { page.sendInputEvent({type:'keyUp',keyCode:'J'}); }
    key('Escape');
    await mode('exit');
    const frozen=await state();
    await wait(220);
    assert.ok(await read('mikuCheck.music().playing'),'战斗退出菜单恢复电台');
    assert.deepEqual(await state(),frozen);
    await capture('fighter-exit');
    await clickScreen('action','save');
    await until(() => read('!mikuCheck.playing()'), '正式局暂退');
    await clickScreen('game',i);
    await mode('saved');
    assert.equal((await state()).saved.score,frozen.score);
    key('Enter');
    await mode('paused');
    const restored=await state();
    for (const k of ['room','difficulty','score','hero','enemies','time','wave','stats'])
      assert.deepEqual(restored[k],frozen[k], '续玩 '+k);
    key('Escape');
    await mode('exit');
    await clickScreen('action','settle');
    await until(() => read('!mikuCheck.playing()'), '正式结算');
    await until(async () => (await board())[i].you.length===1,'正式成绩入榜');
    const result=(await board())[i].you[0];
    assert.equal(result.score,frozen.score);
    assert.equal(result.difficulty,1);
    assert.equal(result.room,1);
    assert.equal(result.outcome,'settle');
    await capture('fighter-result');
    await wait(3600);
    assert.equal((await board())[i].you.length,1);
    assert.ok(await read('mikuCheck.music().playing'),'返回时电台不变');
    console.log('note-fighter 通过');
  }

  async function settleRunner(i, count) {
    const previous = (await board())[i].you.map(row => row.score);
    key('Escape');
    await mode('exit');
    const current = (await state()).score;
    await clickScreen('action', 'settle');
    await until(() => read('!mikuCheck.playing()'), '直接结算跑酷');
    await until(async () => (await board())[i].you.length === count, '跑酷直接结算写入');
    const scores = (await board())[i].you;
    assert.deepEqual(scores.map(row => row.score), [...previous, current].sort((a,b) => b-a));
    assert.ok(scores.every(row => row.floor === undefined));
    await wait(3600);
    assert.equal((await board())[i].you.length, count, '每局只结算一次');
  }

  assert.deepEqual((await board()).map(g => g.id), ids);
  await until(() => read('mikuCheck.music().tracks.length > 1 && mikuCheck.music().playing'), '电台开始播放');
  await read("document.fonts.ready.then(() => true)");
  assert.ok(await read(`document.fonts.check('12px "Fusion Pixel"') && document.fonts.check('10px "Press Start 2P"')`));
  await capture('main-cover');
  await read("mikuCheck.openCrt()");
  await until(() => read('mikuCheck.shot()==="crt" && mikuCheck.scene().camera.arrived'), 'CRT 近景');
  await wait(350);
  await capture('playlist');
  await clickScreen('track', 1);
  await waitForTrack(1, '歌单切歌');
  await clickScreen('action','toggle');
  await until(() => read('!mikuCheck.music().playing'), '点击封套暂停');
  key('Space');
  await until(() => read('mikuCheck.music().playing'), '键盘恢复');
  await clickScreen('tab','games');
  await until(() => read('!' + hideButton + '.hidden'), '游戏列表可使用只看她');
  await capture('games');
  key('Right'); key('r');
  await wait(200);
  await capture('ranking');
  await clickScreen('action','next');
  key('Escape'); key('Enter');
  await mode('home');
  assert.equal((await state()).id,'echo-rush','键盘选中第二款，排行榜切到第三款，返回后选中项不变');
  await clickScreen('action','quit');
  await until(() => read('!mikuCheck.playing()'), '点击上缘退出');
  await clickScreen('tab','radio');
  key('2');
  await wait(200);
  for (const [i, id] of ids.entries()) {
    let selectedDuringGame;
    if (id === 'note-fighter') { await checkFighter(i); continue; }
    if (i === 2) {
      window.setContentSize(960, 640);
      page.setZoomFactor(1.25);
      await wait(500);
    }
    if (id === 'note-runner') {
      if (soundtrack) {
        // Observe the detached song element in the isolated test page. Forward
        // the native play request and promise unchanged, including on resume.
        await read(`(() => {
          const media = window.runnerMedia = { play: HTMLMediaElement.prototype.play };
          HTMLMediaElement.prototype.play = function(...args) {
            if (this.src.includes('/music/note-runner/')) {
              media.song = this;
              media.start = this.currentTime;
            }
            return media.play.apply(this, args);
          };
        })()`);
      }
      await clickScreen('pick', i);
      await capture('games-scrolled');
    }
    await clickScreen('game', i);
    await mode('home');
    assert.equal((await state()).id, id);
    await wait(380);
    await capture(id + '-title');
    if (i === 0) key('Enter'); else await clickScreen('key', 'Enter');
    const running = i === 2 ? 'run' : id === 'note-runner' ? 'running' : 'ready';
    await mode(running);
    await until(() => read(hideButton + '.hidden'), '对局期间隐藏只看她');
    assert.equal(await read(hideButton + '.click(); document.body.classList.contains("ui-hidden")'), false, '误触不会屏蔽游戏按键');
    if (id !== 'note-runner') assert.ok(await read('mikuCheck.music().playing'), '原三款游戏保留电台');
    else if (soundtrack) {
      await until(() => read('mikuCheck.radio().paused && mikuCheck.radio().gain===0'), '场景曲接管播放', 1500);
      const position=await read('mikuCheck.radio().position');
      await wait(180);
      assert.equal(await read('mikuCheck.radio().position'),position,'游戏期间房间曲目停止计时');
    }
    else if (!songs.some(Boolean)) assert.ok(await read('mikuCheck.music().playing'), '缺曲时保留房间电台');
    key('P');
    await mode('paused');
    if (id === 'note-runner' && soundtrack)
      await until(() => read('mikuCheck.music().playing && window.runnerMedia.song.paused'),'暂停跑酷后恢复电台');
    await capture(id + '-pause');
    key('Escape');
    await mode('exit');
    assert.equal((await state()).choice, 'save');
    await capture(id + '-exit');
    if (i === 0) {
      key('Left');
      await until(async () => (await state()).choice === 'settle', '切换退出选项后打开设置');
      await visitSettings();
    }
    key('Escape');
    await mode('paused');
    if (i === 1) await visitSettings();
    key('P');
    await mode(running);
    if (i === 2) {
      assert.equal((await state()).floor, 1);
      assert.equal((await state()).goal, 45);
      page.sendInputEvent({ type: 'keyDown', keyCode: 'Right' });
      await until(async () => (await state()).player.x > 170, '横向移动');
      const stopped = await read("window.dispatchEvent(new Event('blur')); mikuCheck.gameState().player.x");
      await wait(250);
      assert.equal((await state()).player.x, stopped, '窗口失焦时清除按住的方向键');
      page.sendInputEvent({ type: 'keyUp', keyCode: 'Right' });
      await capture(id + '-play');
      await until(async () => (await state())?.mode === 'pick', '升级', 75000);
      await wait(450);
      await capture(id + '-pick');
      const cards = (await state()).choices;
      await visitSettings();
      key('Escape');
      await mode('exit');
      await clickScreen('action', 'save');
      await until(() => read('!mikuCheck.playing()'), '选卡时暂退');
      assert.equal((await board())[i].you.length, 0);
      await capture(id + '-saved');
      await clickScreen('game', i);
      await mode('pick');
      assert.deepEqual((await state()).choices, cards, '续玩不重抽强化卡');
      await clickScreen('key', 'Digit1');
      await mode('run');
      assert.equal(Object.values((await state()).perks).reduce((a,b) => a+b, 0), 1);
      key('P');
      await mode('paused');
      const earned = (await state()).score;
      assert.ok(earned > 0);
      await capture('echo-rush-settle');
      await clickScreen('key', 'Enter');
      await until(() => read('!mikuCheck.playing()'), '主动结算');
      await until(async () => (await board())[i].you[0]?.score === earned, '成绩入榜');
      assert.equal((await board())[i].you[0].floor, 1, '结算保存实际层数');
      await capture('echo-rush-result');
      await wait(3600);
      await clickScreen('game', i);
      await mode('home');
      assert.equal((await state()).best, earned);
      key('Enter');
      await mode('run');
      key('Escape');
      await mode('exit');
      const current = (await state()).score;
      key('Left');
      await until(async () => (await state()).choice === 'settle', '选择直接结算');
      key('Enter');
      await until(() => read('!mikuCheck.playing()'), '直接结算');
      await until(async () => (await board())[i].you.length === 2, '直接结算写入');
      assert.deepEqual((await board())[i].you.map(row => row.score), [earned, current]);
      await wait(3600);
    } else {
      if (i === 1) await clickScreen('key', 'Space');
      await mode('running');
      if (id === 'note-runner') {
        // Locate both controls while the runner is still counting down.
        const left = await screenPoint('key','ArrowDown');
        const right = await screenPoint('key','Space');
        const pointer = (type, pos) => page.sendInputEvent({type,...pos,button:'left',clickCount:1});
        await until(async () => (await state())?.delay === 0, '恢复准备结束');
        pointer('mouseDown', left);
        await until(async () => (await state())?.player?.slide > 0, '按下左半屏立即滑铲');
        pointer('mouseUp', left);
        pointer('mouseDown', right);
        await until(async () => (await state())?.player?.y < 166, '按下右半屏跳跃');
        pointer('mouseUp', right);
        const frozen = await read("window.dispatchEvent(new Event('blur')); mikuCheck.gameState().distance");
        await mode('paused');
        const radio = await read('mikuCheck.music()');
        await wait(200);
        assert.equal((await state()).distance, frozen, '失焦暂停不推进里程');
        if (soundtrack) {
          await until(() => read('mikuCheck.music().playing && window.runnerMedia.song.paused'),'关闭失焦暂停时，跑酷暂停后恢复电台');
        }
        key('P');
        await mode('running');
        await until(async () => (await state()).worldTime >= .5, '跑酷进入可验证的歌曲位置');
        const song = soundtrack && await read('window.runnerMedia.song.src');
        const saved = await saveAndResume(i);
        assert.ok(saved.score > 0);
        assert.equal(await read('mikuCheck.music().index'), radio.index);
        await until(async () => (await state()).ticks > saved.ticks, '续玩倒计时后继续跑酷');
        if (soundtrack) {
          await until(() => read('!mikuCheck.music().playing && !window.runnerMedia.song.paused'), '读档后场景曲重新接管电台');
          assert.equal(await read('window.runnerMedia.song.src'), song);
          assert.ok(Math.abs(await read('window.runnerMedia.start') - saved.worldTime) < .12, '从存档位置续播场景曲');
          await read('HTMLMediaElement.prototype.play = window.runnerMedia.play; delete window.runnerMedia');
        }
        await settleRunner(i, 1);
        await until(() => read('mikuCheck.music().playing'), '直接结算后恢复电台');
        assert.equal(await read('mikuCheck.music().index'), radio.index);
        key('Enter');
        await mode('home');
        key('Enter');
        await mode('running');
        key('Escape');
        await mode('exit');
        const before = await state();
        key('Escape');
        await mode('running');
        assert.equal((await state()).delay, 0, '取消退出不附加继续倒计时');
        await until(async () => (await state()).ticks > before.ticks, '取消退出继续跑酷');
        if (soundtrack) {
          await until(() => read('mikuCheck.radio().paused && mikuCheck.radio().gain===0'), '取消退出恢复场景曲');
          selectedDuringGame = (radio.index + 1) % radio.tracks.length;
          await read('document.querySelector("#music [data-m=next]").click()');
        }
        await wait(220);
        if (soundtrack) {
          const held = await read('mikuCheck.music()');
          assert.equal(held.index, selectedDuringGame);
          assert.equal(held.playing, false, '场景曲播放时手动切歌不抢播');
          assert.equal(held.activeFile, radio.activeFile, '选中曲目等到退出游戏后再交接');
        }
      } else if (i === 0) await until(async () => (await state()).score >= 10, '葱葱蛇得分');
      else await wait(140);
      await capture(id + '-play');
      if (id !== 'note-runner') await saveAndResume(i);
      const total = id === 'note-runner' ? 2 : 1;
      await until(() => read('!mikuCheck.playing()'), '自然结束');
      await until(async () => (await board())[i].you.length === total, '结算写入');
      await capture(id + '-result');
      if (i === 0) assert.ok((await board())[i].you[0].score >= 10);
      if (id === 'note-runner') {
        if (soundtrack) await waitForTrack(selectedDuringGame, '自然结束后播放游戏中选择的曲目');
        else await until(() => read('mikuCheck.music().playing'), '自然结束后恢复电台');
        for (const row of (await board())[i].you) {
          assert.ok(row.score > 0 && row.score % 10 === 0);
          assert.equal(row.floor, undefined);
        }
      }
      await wait(3600);
      assert.equal((await board())[i].you.length, total);
      if (id === 'note-runner' && soundtrack) {
        const toggleRadio = () => read('document.querySelector("#music [data-m=pp]").click()');
        await toggleRadio();
        await until(() => read('!mikuCheck.music().playing'), '用户暂停电台');
        key('Enter');
        await mode('home');
        key('Enter');
        await mode('running');
        await wait(250);
        await settleRunner(i, 3);
        assert.equal(await read('mikuCheck.music().playing'), false, '退出时保留用户的暂停选择');
        await toggleRadio();
        await until(() => read('mikuCheck.music().playing'), '手动恢复电台');
      }
    }
    console.log(id, '通过');
  }
  await until(() => read('!' + hideButton + '.hidden'), '离开对局恢复只看她');
  await capture('games-narrow');
  key('r');
  await wait(200);
  await capture('ranking-saved');
  window.focus();
  page.focus();
  await until(() => read('document.hasFocus()'), '排行榜键盘焦点');
  key('Escape');
  key('1');
  // Wait for the two native key events and the resulting playlist layout.
  await capture('playlist-before-selection');
  await clickScreen('track', 3);
  await waitForTrack(3, '窄窗口点选长歌名');
  await capture('playlist-narrow');
  await read('mikuCheck.leaveCrt()');
  await until(() => read('mikuCheck.shot()==="main" && mikuCheck.scene().camera.arrived'), '返回唱片封面');
  await capture('cover-long');
}
