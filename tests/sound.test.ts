import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createSounds } from '../web/ui/sound.js';

// Follow the real connections with instantaneous ramps and silent samples.
function room(t: TestContext, prefs = {}, savePrefs = async (_patch:object) => {}) {
  const played: Node[] = [];
  class Node {
    parent?: Node;
    gain = {
      value: 1, cancelAndHoldAtTime() {}, setValueAtTime() {},
      linearRampToValueAtTime(value:number) { this.value = value; },
    };
    connect(parent:Node) { this.parent = parent; }
    start() { played.push(this); }
    stopped = false;
    stop() { this.stopped = true; }
    onended?: () => void;
    get level():number { return this.gain.value * (this.parent?.level ?? 1); }
  }
  class Audio {
    currentTime = 0;
    destination = new Node();
    createGain() { return new Node(); }
    createBufferSource() { return new Node(); }
    async decodeAudioData() { return {}; }
    resume() {}
  }
  t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array(1)));
  for (const [key,value] of Object.entries({ AudioContext:Audio, document:{body:{classList:{contains:()=>false}}} })) {
    const old = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{if (old) Object.defineProperty(globalThis,key,old); else Reflect.deleteProperty(globalThis,key);});
  }
  const sounds = createSounds({startupVoice:'startup', prefs, savePrefs, onMusicVolume:()=>{}});
  return { sounds, played };
}

test('room mix preserves sample trim, both voice paths and independent timer output', async t => {
  const { sounds, played } = room(t);
  await setImmediate();
  const pack = sounds.voiceOutput as unknown as {level:number};
  assert.equal(sounds.musicVolume(), .5);
  assert.equal(sounds.effectsVolume(), .5);
  assert.equal(pack.level, .8 * .94);
  sounds.setVolume('volume', 1);
  sounds.setVolume('effectsVolume', .25);
  sounds.setVolume('musicVolume', .4);
  sounds.setVolume('voiceVolume', .5);
  assert.equal(sounds.musicVolume(), .4);
  assert.equal(sounds.radioLevel.gain.value, .4);
  assert.equal(sounds.effectsVolume(), .25);
  assert.ok(sounds.play('touch'));
  assert.equal(played.at(-1)?.level, .68 * .25);
  assert.ok(sounds.play('startup'));
  assert.equal(played.at(-1)?.level, .94 * .5);
  assert.equal(pack.level, .94 * .5);
  assert.ok(sounds.musicOutput.gain.value < .25);
  sounds.setVolume('voiceVolume', 0);
  assert.equal(pack.level, 0);
  assert.equal(played.at(-1)?.level, 0);
  assert.equal(sounds.musicOutput.gain.value, .45);
  sounds.setVolume('volume', 0);
  assert.equal(sounds.effectsVolume(), 0);
  assert.equal(sounds.musicVolume(), 0);
  sounds.setVolume('chimeVolume', .3);
  assert.ok(sounds.chime('rest'));
  assert.equal(played.at(-1)?.level, 4.75 * .3);
  sounds.setVolume('chimeVolume', 0);
  assert.equal(sounds.chime('work'), false);
  assert.equal(played.at(-1)?.level, 0);
  assert.ok(played.at(-1)?.stopped);
});

test('timer previews cannot stack or mask a real transition', async t => {
  const { sounds, played } = room(t, {volume:0});
  await setImmediate();
  assert.ok(sounds.chime('preview'));
  sounds.setVolume('chimeVolume', .4);
  assert.equal(sounds.chime('preview'), false);
  assert.equal(played.length, 1);
  assert.equal(played[0]!.level, 4.75 * .4);
  assert.ok(sounds.chime('work'));
  assert.ok(played[0]!.stopped);
  played[0]!.onended!();
  assert.equal(sounds.chime('preview'), false);
  played[1]!.onended!();
  assert.ok(sounds.chime('preview'));
});

test('muted speech still starts without ducking, and failures only revert the unchanged slider', async t => {
  let fail = false;
  const { sounds } = room(t, {volume:.37, voiceVolume:0}, async () => {
    if (fail) throw Error('write failed');
  });
  await setImmediate();
  assert.ok(sounds.play('startup'));
  assert.equal(sounds.musicOutput.gain.value, .45);
  sounds.setVolume('musicVolume', .4);
  await sounds.saveVolume('musicVolume');
  fail = true;
  sounds.setVolume('musicVolume', .7);
  const earlier = sounds.saveVolume('musicVolume');
  sounds.setVolume('musicVolume', .8);
  await earlier;
  assert.equal(sounds.musicVolume(), .37 * .8);
  sounds.setVolume('effectsVolume', .2);
  await assert.rejects(sounds.saveVolume('musicVolume'), /write failed/);
  assert.equal(sounds.musicVolume(), .37 * .4);
  assert.equal(sounds.effectsVolume(), .37 * .2);
});
