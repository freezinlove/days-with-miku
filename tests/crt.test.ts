import assert from 'node:assert/strict';
import test from 'node:test';
import { trackFrom } from '../web/ui/music.js';
import { createCrtDisplay, titleLines } from '../scene/crt-display.js';
import { gamePoint } from '../scene/crt-screen.js';
import { clickKey } from '../web/games/overlay.js';

test('CRT uses the actual artist and title without the repeated album suffix', () => {
  assert.deepEqual(trackFrom('01 - Title.wav'), {file:'01 - Title.wav',title:'Title',artist:''});
  assert.equal(trackFrom('01. 夜明けと蛍.flac').title, '夜明けと蛍');
  assert.deepEqual(trackFrom('123.mp3',{title:'曲名',artist:'歌手'}),{file:'123.mp3',title:'曲名',artist:'歌手'});
  const file = 'ツミキ,STUDY WITH MIKU - フォニイ - STUDY WITH MIKU ver. -.mp3';
  assert.deepEqual(trackFrom(file), { file, artist: 'ツミキ,STUDY WITH MIKU', title: 'フォニイ' });
  assert.equal(trackFrom('Someone - Track - Live.mix.wav').title, 'Track - Live.mix');
  assert.equal(trackFrom('Someone - Track - STUDY WITH MIKU ver. -.mp3').title, 'Track - STUDY WITH MIKU ver. -');
  assert.deepEqual(trackFrom('My Song.flac'), { file: 'My Song.flac', artist: '', title: 'My Song' });
});

test('cover balances long song titles, respects spaces and keeps surrogate pairs together', () => {
  const measure = (s: string) => Array.from(s).length;
  assert.deepEqual(titleLines('千本桜', 7, measure), ['千本桜']);
  assert.deepEqual(titleLines('ごめんね ごめんね', 7, measure), ['ごめんね', 'ごめんね']);
  assert.deepEqual(titleLines('ビターチョコデコレーション', 7, measure), ['ビターチョコ', 'デコレーション']);
  assert.deepEqual(titleLines('月🌙夜曲', 2, measure), ['月🌙', '夜曲']);
});

test('letterbox hits use the original game coordinates at all stages of Echo Rush', () => {
  const scale = 384 / 328,
    top = (288 - 212 * scale) / 2;
  assert.equal(gamePoint(50, top - 1), undefined);
  assert.equal(gamePoint(50, 288 - top + 1), undefined);
  assert.equal(gamePoint(384, 144), undefined);
  const click = (mode: string, x: number, y: number) => {
    const p = gamePoint(x * scale, top + y * scale)!;
    return clickKey('echo-rush', mode, p.x, p.y);
  };
  assert.equal(click('home', 90, 170), 'Enter');
  assert.deepEqual(
    [62, 162, 262].map(x => click('pick', x, 100)),
    ['Digit1', 'Digit2', 'Digit3']
  );
  assert.equal(click('paused', 90, 125), 'KeyP');
  assert.equal(click('paused', 215, 125), 'Enter');
  assert.equal(click('paused', 160, 125), undefined);
});

// Capture labels and hit regions without requiring a GPU or desktop profile.
function display() {
  const labels: string[] = [];
  const noop = () => {};
  const canvas = {
    fillRect: noop,
    strokeRect: noop,
    save: noop,
    restore: noop,
    beginPath: noop,
    rect: noop,
    translate: noop,
    scale: noop,
    clip: noop,
    arc: noop,
    stroke: noop,
    fill: noop,
    moveTo: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createConicGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    measureText: (s: string) => ({ width: s.length * 8 }),
    fillText: (s: string) => labels.push(s),
  };
  return { ...createCrtDisplay(canvas), labels };
}

test('desk cover has no tabs, while the close-up exposes the real scroll window, paused status and empty states', () => {
  const d = display();
  const tracks = Array.from({ length: 10 }, (_, i) => ({ title: 'Song ' + i, artist: 'Guest' }));
  const state = { tracks, index: 9, playing: false, unavailable: false };
  d.cover(state, undefined, 0);
  assert.ok(d.labels.includes('Song 9') && d.labels.includes('Guest') && d.labels.includes('PAUSED'));
  assert.ok(!d.labels.includes('歌单') && !d.labels.includes('游戏'));
  d.labels.length = 0;
  d.menu(state, 'radio', 3, 0, false, null, undefined);
  assert.ok(d.labels.includes('歌单') && d.labels.includes('游戏') && !d.labels.includes('播放'));
  assert.deepEqual(d.hit(170, 73), { track: 3 });
  assert.deepEqual(d.hit(200, 247), { track: 9 });
  assert.deepEqual(d.hit(50, 100), { action: 'toggle' });
  assert.deepEqual(d.hit(333, 24), { tab: 'games' });
  assert.deepEqual(d.hit(366, 123), { action: 'scroll' });
  d.menu({ tracks: [], index: -1 }, 'radio', 0, 0, false, null, undefined);
  assert.equal(d.hit(200, 73), undefined);
  assert.equal(d.hit(50, 100), undefined);
  assert.ok(d.labels.includes('音乐文件夹里还没有歌'));
  d.cover({ tracks: [], index: -1, unavailable: true, playing: false }, undefined, 0);
  assert.ok(d.labels.includes('音乐文件夹暂时无法读取'));
});

test('a buffering song is selectable and distinct from both paused and playing on the CRT', () => {
  const d = display();
  const state = { tracks:[{title:'Song',artist:'Artist'}], index:0, playing:false, pending:true, unavailable:false };
  d.cover(state, undefined, 0);
  assert.ok(d.labels.includes('LOADING') && !d.labels.includes('PAUSED') && !d.labels.includes('STEREO'));
  d.menu(state, 'radio', 0, 0, false, null, undefined);
  assert.ok(d.labels.includes('...'));
  assert.deepEqual(d.hit(220, 73), { track:0 });
});

test('playlist switch buttons, indicator, song hits and tabs coexist in the close-up', () => {
  const d = display();
  const playlists = [{folder:'a',name:'Local'},{folder:'b',name:'Online'}];
  const state = { playlists, folder:'b', tracks:[{title:'Song',artist:'Artist'}], index:0, playing:true };
  d.menu(state, 'radio', 0, 0, false, { playlist:1 }, undefined);
  for (const label of ['上个歌单','下个歌单','Online','2 / 2']) assert.ok(d.labels.includes(label));
  assert.deepEqual(d.hit(66, 24), { playlist:-1 });
  assert.deepEqual(d.hit(157, 24), { playlist:1 });
  assert.deepEqual(d.hit(220, 80), { track:0 });
  assert.deepEqual(d.hit(333, 24), { tab:'games' });
});

test('arcade handles missing scores and labels real and estimated floors separately', () => {
  const d = display();
  const game = { name: '回声突围', you: [] as { score: number; floor: number }[], her: [{ score: 8220, floor: 2 }] };
  const state = { games: [game] };
  d.menu(state, 'games', 0, 0, false, null, undefined);
  assert.ok(d.labels.includes('-----') && d.labels.includes('08220'));
  assert.deepEqual(d.hit(70, 101), { game: 0 });
  assert.deepEqual(d.hit(300, 217), { action: 'rank' });
  game.you.push({ score: 8220, floor: 2 });
  d.labels.length = 0;
  d.menu(state, 'games', 0, 0, true, null, undefined);
  assert.deepEqual(
    d.labels.filter(value => value.includes('层')),
    ['2层', '约2层']
  );
  assert.deepEqual(d.hit(346, 62), { action: 'next' });
  assert.equal(d.hit(70, 101), undefined);
});

test('exit choices replace the menu hit regions and distinguish settlement from saving', () => {
  const d = display();
  d.menu({games:[{name:'回声突围', saved:true, you:[], her:[]}]}, 'games', 0, 0, false, null, undefined);
  assert.ok(d.labels.includes('继续游戏') && d.labels.includes('可续玩'));
  d.exitMenu({choice:'save',failed:false}, {score:120,floor:2}, null);
  assert.ok(d.labels.includes('直接结算') && d.labels.includes('暂时退出'));
  assert.deepEqual(d.hit(105,130), {action:'settle'});
  assert.deepEqual(d.hit(247,150), {action:'save'});
  assert.deepEqual(d.hit(261,212), {action:'cancel'});
  assert.equal(d.hit(192,136),undefined);
  assert.equal(d.hit(70,101),undefined);
});
