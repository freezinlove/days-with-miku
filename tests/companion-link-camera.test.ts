import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveHere } from '../web/ui/chat.js';
import { trimRoute } from '../scene/camera.js';

test('round 2 #10: relative links resolve under her cwd, all explicit targets stay untouched', () => {
  for (const [cwd, expected] of [
    ['C:\\Miku Data\\companion-workspace\\', 'C:\\Miku Data\\companion-workspace\\studio\\index.html'],
    ['/home/miku/companion-workspace/', '/home/miku/companion-workspace/studio/index.html'],
  ] as const) {
    for (const target of ['studio/index.html', './studio/index.html', '.\\studio\\index.html']) {
      assert.equal(resolveHere(target, cwd), expected, cwd + ' / ' + target);
    }
    assert.equal(resolveHere('readme.md', cwd), cwd + 'readme.md');
    for (const target of ['D:\\shared\\index.html', 'D:/shared/index.html', '\\\\server\\share\\index.html',
      '/var/tmp/index.html', 'http://example.test/a', 'https://example.test/a', 'file:///D:/test.html', '#note']) {
      assert.equal(resolveHere(target, cwd), target);
    }
  }
});

test('round 2 #17: real baked routes trim the CRT and achievements holds without shifting light', t => {
  // Fixed production bundle from scene-assets.lock.json, not a fabricated set of poses.
  const file = new URL('../scene-assets/4f0a69dca4011b9609daf17f45e7ff7c903758f0f2a368652afa1dac41851f36/performance.json', import.meta.url);
  const { cameras } = JSON.parse(readFileSync(file, 'utf8'));
  for (const name of ['camera-crt', 'camera-achievements', 'phone-camera-in', 'phone-camera-out']) {
    const route = cameras[name];
    const result = trimRoute(route);
    const from = route.poses.indexOf(result.poses[0]);
    const to = route.poses.indexOf(result.poses.at(-1));
    assert.ok(from > 0 && to < route.poses.length - 1, name + ' removes both holds');
    assert.deepEqual(result.poses, route.poses.slice(from, to + 1), name + ' keeps contiguous travel');
    if (name.startsWith('phone-')) assert.ok(route.poses.length - result.poses.length <= 2, name);
    else assert.deepEqual([route.poses.length, result.poses.length], [114, 55], name);
    if (name === 'camera-achievements') {
      assert.equal(route.light.length, 114, 'test must use a route with baked lighting');
      assert.deepEqual(result.light, route.light.slice(from, to + 1));
      assert.equal(result.light.length, result.poses.length);
    }
    t.diagnostic(name + ' ' + route.poses.length + ' -> ' + result.poses.length + ' indices ' + from + '..' + to);
  }
});
