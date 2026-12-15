// Compare the locked scene bundle with independently evaluated art sources.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { AnimationMixer, LoopOnce, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const { values } = parseArgs({ options: { blender: { type: 'string' } } });
if (!values.blender) throw Error('Usage: npm run scene:audit-actions -- --blender <Goo Blender executable>');
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const release = await json(join(root, 'scene-assets.lock.json'));
assert.match(release.bundle, /^[0-9a-f]{64}$/);
const pack = join(root, 'scene-assets', release.bundle);
const temp = await mkdtemp(join(tmpdir(), 'miku-action-audit-'));
let source;
const output = join(temp, 'samples.json');
try {
  const run = spawnSync(values.blender, ['-b', '--factory-startup', '--disable-autoexec', '--python-exit-code', '12',
    '-P', join(root, 'scripts/sample-action-sources.py'), '--', output], { stdio: 'inherit' });
  if (run.error) throw run.error;
  if (run.status !== 0) throw Error('Blender source sampling failed');
  source = await json(output);
} finally {
  await rm(output, { force: true });
  await rmdir(temp);
}

const meta = await json(join(pack, 'performance.json'));
async function loadModel(file) {
  const bytes = await readFile(file);
  return new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
}
const model = await loadModel(join(pack, 'performer.glb'));
const bubble = await loadModel(join(pack, 'message-bubble.glb'));
const fufu = await loadModel(join(pack, 'fufu-idle.glb'));
assert(bubble.animations.some(clip => clip.name === '消息提示 · 弹出控制'));
assert(fufu.animations.some(clip => clip.name === 'Fufu · 待机'));
const clips = new Map(model.animations.map(clip => [clip.name, clip]));
assert.deepEqual([...clips.keys()].sort(), Object.keys(meta.clips).sort(), 'Performer and performance.json disagree');
const touches = await json(join(pack, 'touches.json'));
assert.deepEqual(source.names.sort(), [...Object.values(touches).map(t=>t.clip), ...clips.keys(), ...Object.keys(meta.cameras), 'fufu-idle', 'message-bubble'].sort());
for (const [loop, {body, hair}] of Object.entries(source.touches)) {
  const layer = touches[loop];
  assert.equal(layer.bodyFrames, body.length);
  for (const [name, frames] of Object.entries(hair)) {
    assert.equal(layer.frames, frames.length);
    // Compare Blender offsets against the bind axes of the actual glTF.
    const bind = model.scene.getObjectByName(name.replaceAll(' ', '_')).quaternion;
    frames.forEach((values, i) => {
      if (values.length === 3) {
        const expected = new Vector3().fromArray(values).applyQuaternion(bind);
        const delta = new Vector3().fromArray(layer.positions[name][i]);
        assert.ok(delta.distanceTo(expected) < .000002, loop + ' ' + name + ' F' + (i+1));
      } else {
        const [w, x, y, z] = values;
        const actual = new Quaternion().fromArray(layer.rotations[name][i]).normalize();
        assert.ok(actual.angleTo(new Quaternion(x, y, z, w).normalize()) < .00001, loop + ' fringe F' + (i+1));
      }
    });
  }
  body.forEach(([head, face], i) => {
    const actual = new Quaternion().fromArray(layer.rotations['頭'][i]).normalize();
    assert.ok(actual.angleTo(new Quaternion().fromArray(head).normalize()) < .0001, loop + ' head F' + (i+1));
    for (const [key, weight] of Object.entries(face)) {
      assert.ok(Math.abs(layer.shapes[key][i] - weight) < 1e-6, loop + ' ' + key + ' F' + (i+1));
    }
  });
}
const phone = await json(join(root, 'animation/phone-sequence.json'));
for (const key of ['clips', 'prop', 'chair', 'typing', 'entry', 'camera', 'sequence']) {
  assert.deepEqual(meta.phone[key], phone[key], 'Phone table differs: ' + key);
}
console.log('Scene bundle', release.bundle);
console.log('Action IDs:', source.names.length, '| Performer clips:', clips.size, '| Cameras:', Object.keys(meta.cameras).length, '| Touch layers:', Object.keys(touches).length);

// Measure each clip in isolation. Runtime blending would conceal a difference in the source trajectory.
const nodes = new Map();
for (const [object, ref] of model.parser.associations) {
  if (ref?.nodes !== undefined) nodes.set(model.parser.json.nodes[ref.nodes].name, object);
}
const mixer = new AnimationMixer(model.scene);
const position = new Vector3(), rotation = new Quaternion();
const records = [];
function summarize(key, group, samples) {
  assert(samples.every(sample => Number.isFinite(sample.error)), key + ' has a non-finite ' + group);
  const worst = samples.reduce((a, b) => a.error >= b.error ? a : b);
  // Diagnostic tolerances for comparing sampled data, not thresholds for judging acting.
  const differs = worst.error > (group.endsWith('(deg)') ? 0.15 : 0.25);
  records.push({ clip: key, measurement: group, max: +worst.error.toFixed(4), frame: worst.frame,
    part: worst.part, result: differs ? 'DIFF' : 'OK' });
  if (differs) process.exitCode = 1;
}
for (const [key, frames] of Object.entries(source.bones)) {
  const anim = mixer.clipAction(clips.get(key));
  anim.setLoop(LoopOnce, 1);
  anim.clampWhenFinished = true;
  anim.play();
  const groups = new Map();
  for (const [frame, bones] of Object.entries(frames)) {
    mixer.setTime(Number(frame) / phone.fps);
    for (const [name, [parent, ...pose]] of Object.entries(bones)) {
      const node = nodes.get(name);
      assert(node && node.parent === nodes.get(parent), 'Unexpected joint parent: ' + name);
      const part = /马尾|刘海|领带/.test(name) ? 'accessory' : 'body';
      const dist = node.position.distanceTo(position.fromArray(pose)) * 1000;
      const angle = rotation.fromArray(pose, 3).normalize().angleTo(node.quaternion.clone().normalize()) * 180 / Math.PI;
      for (const [unit, error] of [['local (mm)', dist], ['local (deg)', angle]]) {
        const group = part + ' ' + unit;
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push({ frame: Number(frame), part: name, error });
      }
    }
  }
  for (const [group, samples] of groups) summarize(key, group, samples);
  anim.stop();
}
function comparePositions(key, group, actual, expected) {
  assert.equal(actual.length, expected.length, key + ' frame count');
  summarize(key, group, expected.map((v, i) => ({
    frame: i + 1, part: group, error: position.fromArray(actual[i]).distanceTo(new Vector3().fromArray(v)) * 1000,
  })));
}
function compareTransforms(key, group, poses, rows) {
  comparePositions(key, group + ' world (mm)', poses, rows);
  summarize(key, group + ' world (deg)', rows.map((row, i) => ({
    frame: i + 1, part: key, error: rotation.fromArray(row, 3).normalize()
      .angleTo(new Quaternion().fromArray(poses[i], 3).normalize()) * 180 / Math.PI,
  })));
}
for (const [key, rows] of Object.entries(source.props)) {
  compareTransforms(key, 'handheld', meta.clips[key].props['掌机演出 · 双屏机身'], rows);
}
for (const [key, rows] of Object.entries(source.cameras)) {
  compareTransforms(key, 'camera', meta.cameras[key].poses, rows);
}
console.table(records);
assert.equal((await json(join(root, 'scene-assets.lock.json'))).bundle, release.bundle, 'Scene bundle changed during audit. Run again.');
if (process.exitCode) console.error('Source and packet differ at the listed probes (0.25 mm / 0.15 degrees).');
