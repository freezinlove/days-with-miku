import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { AnimationMixer } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { touchLayer } from '../scene/touch.js';
import { trimEmptyMorphs } from '../scene/stage.js';
import { voiceLayer } from '../scene/voice-layer.js';

const root = new URL('../', import.meta.url);
const manifest = new URL('scene/voice/manifest.json', root);
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const pack = await json(manifest);
const audio = new URL(pack.audioRoot, manifest);
const lock = await json(new URL('scene-assets.lock.json', root));
const bundle = new URL('scene-assets/' + lock.bundle + '/', root);
const bytes = await readFile(new URL('performer.glb', bundle));
const model = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), '');
const supplement = await json(new URL(pack.mouthSupplement, manifest));
assert.equal(hash(bytes), pack.performerSha256);
assert.equal(supplement.performer, pack.performerSha256);
assert.equal(pack.fps, 30);
assert.equal(pack.sampleRate, 48000);
const ids = [1,2,3,4,5,6,7,8,10,11,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,29,30];
assert.deepEqual(pack.events.map(event => event.id), ids);
assert.equal(new Set(pack.events.map(e => e.key)).size, ids.length);
const touched = await json(new URL('touches.json', bundle));
// Exercise the same geometry as the first draw. The supplement arrives later,
// so verify the pinned performer still has every extended mouth primitive.
let trimmed = 0;
model.scene.traverse(mesh => {
  if (!mesh.isSkinnedMesh || !mesh.geometry.morphAttributes.position) return;
  const {geometry, morphTargetInfluences} = mesh;
  const targets = geometry.morphAttributes.position;
  const index = model.parser.associations.get(mesh).primitives;
  trimEmptyMorphs(geometry);
  assert.equal(morphTargetInfluences.length, targets.length);
  if (!geometry.morphAttributes.position) {
    assert.ok(geometry.morphTargetsRelative && targets.every(t => t.array.every(x => x === 0)));
    assert.ok(!supplement.primitives[index], 'Missing mouth geometry ' + index);
    trimmed++;
  }
});
assert.ok(trimmed > 0, 'Expected empty performer morphs to be skipped');
const voice = voiceLayer(model, supplement);
const mixer = new AnimationMixer(model.scene);
const meshes = [], bones = [];
model.scene.traverse(o => {
  if (o.isBone) bones.push(o);
  if (o.isSkinnedMesh && o.morphTargetDictionary?.['あ'] !== undefined) meshes.push(o);
});
const pose = () => bones.map(o => [...o.position.toArray(), ...o.quaternion.toArray(), ...o.scale.toArray()]);
const clips = new Set(), waves = new Set(), timerClips = [];
let count = 0, vowel = 0;

for (const event of pack.events) {
  assert.deepEqual(event.takes.map(t => t.variant), ['A','B']);
  assert.ok(['action','touch','current'].includes(event.sync));
  const action = model.animations.find(a => a.name === event.baseAction);
  assert.ok(action, event.key);
  for (const take of event.takes) {
    const id = String(event.id).padStart(2,'0') + take.variant;
    assert.equal(take.id, id);
    const clip = await json(new URL(take.clip, manifest));
    const wav = await readFile(new URL(take.audio, audio));
    if (event.key.startsWith('focus-')) timerClips.push(clip);
    clips.add(take.clip);
    waves.add(take.audio);
    assert.equal(clip.base.action, event.baseAction);
    assert.equal(clip.base.overlay, event.overlay);
    assert.equal(clip.base.referenceStartFrame, take.referenceStartFrame);
    assert.equal(clip.fps, pack.fps);
    assert.equal(clip.frames, take.frames);
    assert.deepEqual(clip.rotations, {});
    assert.deepEqual(clip.positions, {});
    assert.deepEqual(clip.voice, {
      event:event.id, variant:take.variant, line:take.line, file:take.audio, startFrame:take.startFrame,
      samples:take.samples, rate:pack.sampleRate, sha256:hash(wav),
    }, id);
    // All original takes use the 44-byte PCM WAV header.
    assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ');
    assert.equal(wav.readUInt16LE(20), 1);
    assert.equal(wav.readUInt16LE(22), 1);
    assert.equal(wav.readUInt32LE(24), pack.sampleRate);
    assert.equal(wav.readUInt16LE(34), 16);
    assert.equal(wav.readUInt32LE(40), take.samples*2);
    assert.equal(wav.length, 44 + take.samples*2);
    assert.ok(take.startFrame >= 1 && take.startFrame + take.samples/1600 <= take.frames, id);
    for (const curves of [clip.shapes,clip.baseMask]) {
      for (const curve of Object.values(curves)) {
        assert.equal(curve.length, clip.frames);
        assert.ok(curve.every(v => Number.isFinite(v) && v>=0 && v<=1));
        assert.ok(curve[0] === 0 && curve.at(-1) === 0, id);
      }
    }

    mixer.stopAllAction();
    mixer.clipAction(action).play();
    mixer.setTime((take.referenceStartFrame-1)/pack.fps);
    const touch = event.sync==='touch' ? touchLayer(model, touched) : null;
    if (touch) {
      assert.ok(touch.play(event.baseAction));
      touch.advance(7);
      touch.sample();
    }
    const saved = meshes.map(mesh => mesh.morphTargetInfluences.slice());
    const basePose = pose();
    const e = clip.shapes['え'];
    const peak = e ? e.indexOf(Math.max(...e)) : Math.floor(clip.frames/2);
    if (e) vowel++;
    let frame = peak + .5;
    assert.ok(voice.controls.play(clip, () => frame/pack.fps));
    assert.equal(voice.controls.play(clip, () => 0), false);
    voice.sample();
    const half = curve => curve ? (curve[peak]+curve[peak+1])/2 : 0;
    const names = new Set([...Object.keys(clip.shapes),...Object.keys(clip.baseMask)]);
    let extended = 0;
    for (const [i,mesh] of meshes.entries()) {
      const values = mesh.morphTargetInfluences;
      assert.equal(values.length, mesh.geometry.morphAttributes.position?.length ?? saved[i].length);
      if (values.length>saved[i].length) extended++;
      for (const key of names) {
        const j = key==='え' ? saved[i].length : mesh.morphTargetDictionary[key];
        if (j === values.length) continue;
        const base = (saved[i][j] ?? 0) * (1-half(clip.baseMask[key]));
        assert.ok(Math.abs(values[j] - (base+(1-base)*half(clip.shapes[key])))<1e-6, id+' '+key);
      }
    }
    assert.equal(extended, Object.keys(supplement.primitives).length);
    assert.deepEqual(pose(), basePose);
    voice.restore();
    frame = clip.frames;
    voice.sample();
    voice.restore();
    assert.equal(voice.controls.active, false);
    assert.deepEqual(pose(), basePose);
    for (const [i,mesh] of meshes.entries()) {
      assert.deepEqual(mesh.morphTargetInfluences, saved[i]);
      if (mesh.geometry.morphAttributes.position) assert.equal(mesh.geometry.morphAttributes.position.length, saved[i].length);
    }
    touch?.restore();
    count++;
  }
}
assert.equal(clips.size, count);
assert.equal(waves.size, count);
assert.deepEqual((await readdir(new URL('clips/', manifest))).sort(), [...clips].map(c => c.slice(6)).sort());
const files = await readdir(new URL('audio/', audio), {recursive:true,withFileTypes:true});
assert.equal(files.filter(f => f.isFile()).length, count);
console.log('Verified', count, 'C85-E1 animation/WAV pairs, including', vowel, 'takes with え.');

// Timer overlays must also work away from their authored reference poses.
// Probe the beginning, middle and end of the actual clips, including a touch.
let blends = 0;
for (const name of ['typing','seated-idle','phone-reading','chin-rest','headphone-listen',
  'typing-to-idle','idle-to-typing','phone-to-typing','phone-pickup','idle-to-phone','phone-putdown',
  'phone-putdown-idle','handheld-pickup','handheld-dock','handheld-play','handheld-to-phone','idle-message','handheld-message']) {
  const action = model.animations.find(a => a.name === name);
  assert.ok(action, name);
  mixer.stopAllAction();
  mixer.clipAction(action).play();
  for (const time of [1/30, action.duration/2, action.duration-1/30]) {
    mixer.setTime(time);
    const touch = touched[name] && touchLayer(model, touched);
    if (touch) {
      assert.ok(touch.play(name));
      touch.advance(touched[name].frames/2);
      touch.sample();
    }
    const saved = meshes.map(mesh => mesh.morphTargetInfluences.slice());
    const bonesBefore = pose();
    for (const clip of timerClips) {
      const peak = Math.max(...Object.values(clip.shapes).flat());
      const frame = Object.values(clip.shapes).find(c => c.includes(peak)).indexOf(peak);
      assert.ok(voice.controls.play(clip, () => frame/pack.fps));
      voice.sample();
      for (const mesh of meshes) assert.ok(mesh.morphTargetInfluences.every(Number.isFinite), name+' '+clip.clip);
      voice.restore();
      voice.controls.stop();
      for (const [i,mesh] of meshes.entries()) assert.deepEqual(mesh.morphTargetInfluences, saved[i]);
      blends++;
    }
    assert.deepEqual(pose(), bonesBefore);
    touch?.restore();
  }
}
console.log('Verified', blends, 'timer overlays on live pose samples.');
