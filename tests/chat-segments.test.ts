import assert from 'node:assert/strict';
import test from 'node:test';
import { plainLine, segments } from '../web/ui/segments.js';
import { markdown } from '../web/ui/markdown.js';
import { stickerTag, stickerText } from '../web/ui/stickers.js';
import { updateRunPreview } from '../src/preview.js';

test('her reply splits into bubbles, cards and stickers', () => {
  const text = '好了\n换成导航那个蓝了\n\n[表情:得意]\n\n::: 暗色模式方案\n- 颜色抽成变量\n\n- 跟随系统\n:::\n\n开关你定一下';
  assert.deepEqual(segments(text, true), { pending: false, parts: [
    { kind: 'bubble', text: '好了\n换成导航那个蓝了' },
    { kind: 'sticker', tag: '得意' },
    { kind: 'card', title: '暗色模式方案', text: '- 颜色抽成变量\n\n- 跟随系统' },
    { kind: 'bubble', text: '开关你定一下' },
  ] });
});

test('while streaming, only finished paragraphs and closed cards show', () => {
  assert.deepEqual(segments('第一句\n\n第二句还没写', false), { pending: true, parts: [{ kind: 'bubble', text: '第一句' }] });
  assert.deepEqual(segments('看看\n\n::: 方案\n- 一', false), { pending: true, parts: [{ kind: 'bubble', text: '看看' }] });
  assert.deepEqual(segments('第一句\n\n', false), { pending: false, parts: [{ kind: 'bubble', text: '第一句' }] });
});

test('blank lines inside code fences do not split a bubble', () => {
  const { parts } = segments('```js\na()\n\nb()\n```', true);
  assert.equal(parts.length, 1);
  assert.equal(parts[0]?.kind, 'bubble');
});

test('only the ten known sticker tags become stickers', () => {
  assert.equal(stickerTag(stickerText('困')), '困');
  assert.equal(stickerTag(' [表情：收到] '), '收到');
  assert.equal(stickerTag('[表情:跳舞]'), undefined);
  assert.equal(stickerTag('好 [表情:困]'), undefined);
  assert.deepEqual(segments('[表情:跳舞]', true).parts, [{ kind: 'bubble', text: '[表情:跳舞]' }]);
});

test('the collapsed peek is one plain line', () => {
  assert.equal(plainLine({ kind: 'sticker', tag: '困' }), '[表情]');
  assert.equal(plainLine({ kind: 'card', title: '暗色模式方案', text: '' }), '暗色模式方案');
  assert.equal(plainLine({ kind: 'bubble', text: '改好了 [deploy.sh](/a/deploy.sh)\n**刷新**看看' }), '改好了 deploy.sh 刷新看看');
});

test('a bare web link keeps Markdown punctuation, query parameters and the fragment', () => {
  const url = 'http://localhost:4317/desk?theme=**mint**&mode=tea#clock';
  assert.match(markdown('打开 ' + url), /data-href="http:\/\/localhost:4317\/desk\?theme=\*\*mint\*\*&amp;mode=tea#clock"/);
});

test('a sentence said before a tool call counts as finished once the tool call starts', () => {
  let preview = updateRunPreview(undefined, { type: 'text', runId: 'r', text: '我先看看' });
  assert.equal(preview?.textDone, undefined);
  preview = updateRunPreview(preview, { type: 'text-end', runId: 'r' });
  assert.equal(preview?.textDone, true);
  preview = updateRunPreview(preview, { type: 'tool-start', runId: 'r', name: 'read' });
  preview = updateRunPreview(preview, { type: 'tool-end', runId: 'r', name: 'read' });
  assert.equal(preview?.textDone, true, 'stays shown while the tool runs and returns');
  preview = updateRunPreview(preview, { type: 'next-reply', runId: 'r' });
  assert.equal(preview?.textDone, undefined);
  preview = updateRunPreview(preview, { type: 'text', runId: 'r', text: '看完了' });
  assert.equal(preview?.textDone, undefined);
});

test('a known sticker inside a paragraph shows as its own sticker in place', () => {
  assert.deepEqual(segments('真的很高兴 [表情:喜欢]', true).parts, [
    { kind: 'bubble', text: '真的很高兴' }, { kind: 'sticker', tag: '喜欢' }]);
  assert.deepEqual(segments('[表情:开心] 好耶\n明天见', true).parts, [
    { kind: 'sticker', tag: '开心' }, { kind: 'bubble', text: '好耶\n明天见' }]);
  assert.deepEqual(segments('好了\n[表情:得意]', true).parts, [
    { kind: 'bubble', text: '好了' }, { kind: 'sticker', tag: '得意' }]);
  assert.deepEqual(segments('笑死 [表情:哈哈] 真的', true).parts, [
    { kind: 'bubble', text: '笑死 [表情:哈哈] 真的' }], 'unknown tags stay as text');
});
