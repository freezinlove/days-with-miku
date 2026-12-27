import assert from 'node:assert/strict';
import test from 'node:test';
import { plainLine, segments } from '../web/ui/segments.js';
import { documentMarkdown, withPathChips } from '../web/ui/chat.js';
import { attachmentHtml, messageAttachments } from '../web/ui/chat-attachments.js';
import { deliveryContext } from '../web/ui/chat-results.js';
import { markdown } from '../web/ui/markdown.js';
import { stickerHtml, stickerTag, stickers, stickerText } from '../web/ui/stickers.js';
import { companionRole } from '../src/companion/index.js';
import { updateRunPreview } from '../src/preview.js';

test('user URLs stay literal even beside Chinese text or with a drive path in the query', () => {
  for (const text of [
    'https://github.com/freezinlove/days-with-miku多少颗星了',
    '看看http://example.org，和 HTTPS://example.org/a.md',
    'https://example.org/open?path=C:/notes/today.md',
    '[文档](https://example.org/guide.md) 和 ftp://example.org/files',
    'abc:/not-a-drive',
  ]) assert.equal(withPathChips(text), text);
  assert.equal(withPathChips('https://example.org/?a=1&b=2 <b>'), 'https://example.org/?a=1&amp;b=2 &lt;b&gt;');
});

test('real folder chips survive alongside a URL in the same user bubble', () => {
  const html = withPathChips('https://example.org，放到D:\\资料 和 X:/work，另见 \\\\server\\share /tmp/notes');
  assert.ok(html.startsWith('https://example.org，放到'));
  assert.deepEqual([...html.matchAll(/class="path-chip" title="([^"]+)"/g)].map(m => m[1]),
    ['D:\\资料', 'X:/work', '\\\\server\\share', '/tmp/notes']);
});

test('a mixed message retains all original paths, collapses long groups and escapes file labels', () => {
  const files = ['a.jpg','b.jpg','c.png','d.webp','e.avif','A&B.pdf','<script>.txt','final.docx'];
  const items = messageAttachments({attachments:files});
  const html = attachmentHtml(items);
  assert.equal(html.match(/class="attachment photo"/g)?.length,4);
  assert.match(html,/data-attachment="3" aria-label="预览 d.webp"/);
  assert.match(html,/class="attachment-extra" data-attachment="4"[^>]*>\+1<\/button>/);
  assert.match(html,/class="attachment-extra" data-attachment="3"[^>]*>\+2<\/button>/);
  assert.ok(html.includes('A&amp;B.pdf') && html.includes('&lt;script&gt;.txt') && !html.includes('<script>'));
  assert.match(html,/其余 1 个文件/);
  assert.ok(html.includes('data-attachment="7"'));
  assert.equal(attachmentHtml(items,true).match(/data-remove-attachment=/g)?.length,files.length);
});

test('overflow opens the first hidden photo, skipping interleaved files and annotations', () => {
  const files = ['a.jpg','note.txt','b.jpg','c.jpg','d.jpg','report.pdf','e.jpg','f.jpg'];
  const items = files.map(file=>({file}));
  assert.ok(!attachmentHtml(items.slice(0,6)).includes('attachment-extra'));
  items.splice(4,0,{file:'marked.png',notes:['note']} as typeof items[number]);
  const html=attachmentHtml(items);
  assert.match(html,/class="attachment-extra" data-attachment="7"[^>]*>\+2<\/button>/);
  assert.match(html,/class="attachment-extra" data-attachment="5"[^>]*>\+3<\/button>/);
  assert.ok(!attachmentHtml(items,true).includes('attachment-extra'));
});

test('initial, steered and historical annotations only use the screenshots for that message', () => {
  const a = 'miku-annotation-1.png', b = 'miku-annotation-2.png';
  const notes = ['首页.html（截图 '+a+'）：首条', '首页.html（截图 '+a+'）：次条', '图.jpg（截图 '+b+'）：改颜色'];
  const message = {notes, attachments:['photo.png',a,b]};
  const run = {attachments:['old.txt'], directiveAttachments:[null,message.attachments], taskMessages:[null,null,
    {...message,annotationGroups:[{file:'首页.html',count:2},{file:'图.jpg',count:1}]}]};
  assert.deepEqual(messageAttachments(run), [{file:'old.txt'}]);
  assert.deepEqual(messageAttachments(run,1), []);
  const expected = [{file:'photo.png'}, {file:a,label:'首页.html',notes:['首条','次条']},{file:b,label:'图.jpg',notes:['改颜色']}];
  assert.deepEqual(messageAttachments(run,2), expected);
  assert.deepEqual(messageAttachments({taskMessages:[message]}), expected);
  assert.deepEqual(messageAttachments({taskMessages:[{file:'原图.jpg',notes:['原图.jpg：保留'],attachments:[a]}]}),
    [{file:a,label:'原图.jpg',notes:['保留']}]);
  assert.equal(attachmentHtml(expected).match(/class="attachment photo"/g)?.length,1);
});

test('her reply splits into bubbles, cards and stickers', () => {
  const text = '好了\n换成导航那个蓝了\n\n[表情:11]\n\n::: 暗色模式方案\n- 颜色抽成变量\n\n- 跟随系统\n:::\n\n开关你定一下';
  assert.deepEqual(segments(text, true), { pending: false, parts: [
    { kind: 'bubble', text: '好了\n换成导航那个蓝了' },
    { kind: 'sticker', tag: '11' },
    { kind: 'card', title: '暗色模式方案', text: '- 颜色抽成变量\n\n- 跟随系统' },
    { kind: 'bubble', text: '开关你定一下' },
  ] });
});

test('the shared format example renders one short lead and one document without prescribing a persona', () => {
  const example = companionRole.split('卡片格式示例')[1]!.split('\n\n').slice(1).join('\n\n');
  const parts = segments(example, true).parts;
  assert.deepEqual(parts.map(part => part.kind), ['bubble', 'card']);
  assert.deepEqual(parts[1], { kind: 'card', title: '两种撤销交互的取舍', href: 'cards/undo-options.md', text: '' });
  assert.doesNotMatch(companionRole, /像你：|头发|紫的|不加句号|你别就给我三个字/);
  assert.match(companionRole, /个人设定/);
});

test('only a standalone local Markdown link becomes a document card, after its paragraph ends', () => {
  for (const href of ['cards/story.md', 'plans/read%20me.MD', 'D:/My Desk/Plan (2).markdown', 'C:\\notes\\说明.md', '<cards/a b.md>']) {
    const link = '[详细说明](' + href + ')';
    assert.deepEqual(segments(link, false), { pending: true, parts: [] });
    const parts = segments(link + '\n\n', false).parts;
    assert.deepEqual(parts, [{ kind: 'card', title: '详细说明', href: href.replace(/[<>]/g, ''), text: '' }]);
    assert.equal(plainLine(parts[0]!), '详细说明');
  }
  for (const text of ['见 [原文](a.md)', '[原文](a.md) 和 [其他](b.md)', '[外链](https://example.org/note.md)',
    '[设置](miku:skill/a.md)', '[图](x.jpg)', '![图片](a.md)', '`[示例](a.md)`', '```\n[示例](a.md)\n```']) {
    assert.deepEqual(segments(text, true).parts, [{ kind: 'bubble', text }]);
  }
  assert.deepEqual(segments('::: 旧卡片\n[说明](a.md)\n:::', true).parts,
    [{ kind:'card', title:'旧卡片', text:'[说明](a.md)' }]);
});

test('a document uses its own folder for links and reported documents keep the task and run', () => {
  const html = documentMarkdown('[细节](../plans/a%20b.md) [文章](https://example.org/doc.md) <script>', 'C:/My Desk/cards/a.md');
  assert.ok(html.includes('data-href="C:/My Desk/plans/a b.md"'));
  assert.ok(html.includes('data-href="https://example.org/doc.md"'));
  assert.ok(html.includes('&lt;script&gt;'));
  const ctx = deliveryContext({ task: () => ({id:'t',sessionId:'w'}), state:{
    runs:new Map([['r',{files:['result.md']}]]), sessions:new Map([['w',{cwd:'C:/Work'}]]) } },
    { taskIds:['t'], reportedRuns:{ t:'r' } });
  assert.equal(ctx.deliveryFile('C:/Work/result.md')?.attrs, 'data-task="t" data-run="r" data-file="result.md"');
  assert.equal(ctx.entries(), '');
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

test('the picker and companion share the numbered sticker vocabulary', () => {
  assert.deepEqual(stickers.map(([id]) => id), Array.from({length:20}, (_, i) => String(i + 1).padStart(2, '0')));
  for (const [id, meanings] of stickers) {
    const marker = stickerText(id);
    assert.equal(stickerTag(marker), id);
    assert.ok(companionRole.includes(marker + ' ' + meanings));
    assert.ok(stickerHtml(id).includes('/media/stickers/' + id + '.jpg'));
  }
  assert.doesNotMatch(companionRole, /\[表情:[^0-9]/);
  assert.equal(stickerTag(' [表情：01] '), '01');
  assert.deepEqual(segments('[表情:02]\n\n[表情:20]', false), {
    parts: [{ kind:'sticker', tag:'02' }], pending:true,
  });
  for (const id of ['00','1','21','01.jpg','<img>']) {
    assert.equal(stickerTag(stickerText(id)), undefined);
    assert.equal(stickerHtml(id), '');
  }
});

test('historical named stickers keep their appearance, unknown tags remain text', () => {
  assert.match(stickerHtml('困'), /😪/);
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

test('repair relative links using only unique successful writes and reported files', () => {
  const ctx = deliveryContext({ task: () => ({ sessionId: 'worker' }), state: {
    sessions: new Map([['worker', { cwd:'X:/work/other' }]]), runs: new Map([['report', { files:['PLAN.md', 'demo.html'] }]])
  }}, { writtenFiles:['X:\\work\\test2\\PLAN.md'], taskIds:['a'], reportedRuns:{a:'report'} });
  const fallback = 'X:/private/test2/PLAN.md';
  const own = deliveryContext({}, { writtenFiles:['X:/elsewhere/test2/PLAN.md'] }, () => false);
  assert.equal(own.resolveFile('test2/PLAN.md', fallback), fallback);
  assert.equal(ctx.deliveryFile('PLAN.md'), undefined, 'cards cannot bypass ambiguous path resolution');
  assert.equal(ctx.resolveFile('test2/plan.md', fallback), 'X:/work/test2/PLAN.md');
  assert.equal(ctx.resolveFile('other/demo.html', fallback), 'X:/work/other/demo.html');
  for (const path of ['PLAN.md','../test2/PLAN.md','wrong/PLAN.md','Y:/test2/PLAN.md','https://example.org/demo.html']) {
    assert.equal(ctx.resolveFile(path, fallback), fallback);
  }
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

test('numbered card lists survive blank lines and retain their starting number', () => {
  assert.equal(markdown('1. 入口\n\n2. 调用\n\n3. 返回'), '<ol><li>入口</li><li>调用</li><li>返回</li></ol>');
  assert.match(markdown('5. 接续\n\n6. 验收\n\n正文'), /^<ol start="5"><li>接续<\/li><li>验收<\/li><\/ol>\s*<p>正文<\/p>$/);
});

test('display math survives streaming, table pipes, literal prices, code, links and escaping',()=>{
  const start='前言\n\n$$\nx +\n\n';
  assert.deepEqual(segments(start,false),{pending:true,parts:[{kind:'bubble',text:'前言'}]});
  const parts=segments(start+'y\n$$',true).parts;
  assert.equal(parts.length,2);
  assert.match(markdown(parts[1]!.text),/class="math-block"/);
  const raw='\\[\nI_z=\\int_A y^2\\,dA\n\\]\n\n---\n\n行内 \\(x^2\\) 和 $a*b$，合计 $100 或 $20.50。\n\n|式|值|\n|---|---|\n|$|M|$|3|';
  const html=markdown(raw);
  assert.equal(html.match(/<miku-math/g)?.length,4);
  assert.ok(html.includes('<hr>') && html.includes('$100 或 $20.50') && html.includes('<td><miku-math>$|M|$'));
  assert.ok(!markdown('`$x$`\n\n```\n$$x$$\n```\n\n[site](https://example.org/$x$)').includes('<miku-math'));
  assert.ok(!markdown('$x<img src=a>$').includes('<img'));
  assert.ok(!markdown('行内 $未闭合').includes('<miku-math'));
});

test('prices and unfinished math leave subsequent formulas and delivery cards readable',()=>{
  for (const price of ['$100，再算','$20.50再算','$1,000 for ']) {
    const html=markdown(price+'$x+1$，以及 $2x$。');
    assert.ok(html.includes(price+'<miku-math>$x+1$</miku-math>'));
    assert.equal(html.match(/<miku-math/g)?.length,2);
  }
  for (const open of ['$$','\\[']) {
    const next=open==='$$'?'$$y$$':'\\[y\\]';
    const bad=open+'x\n\n';
    assert.deepEqual(segments(bad+next,true).parts.map(p=>p.text),[open+'x',next]);
    assert.ok(markdown(bad+next).includes('class="math-block">'+next+'</miku-math>'));
    for (const done of [true,false]) {
      const result=segments(bad+'[讲解](miku:result/1)\n\n'+next+'\n\n',done);
      assert.deepEqual(result.parts.map(p=>p.kind),['bubble','card','bubble']);
      assert.deepEqual(result.parts[1],{kind:'card',title:'讲解',result:1,text:''});
    }
  }
  assert.equal(segments('前言\n\n\`$$\`\n\n结尾',true).parts.length,3);
});

test('only a standalone result card can use its own notification and exact historical delivery',()=>{
  const item=segments('[讲解](miku:result/2)',true).parts[0]!;
  assert.deepEqual(item,{kind:'card',title:'讲解',result:2,text:''});
  assert.equal(segments('`[例子](miku:result/2)`',true).parts[0]!.kind,'bubble');
  const report={id:'old',sessionId:'w',status:'returned',result:'original text'};
  const store={task:(id:string)=>id==='b'?{id,sessionId:'w',parentSessionId:'main',runId:'new'}:undefined,
    state:{companionId:'main',runs:new Map([['old',report]]),sessions:new Map([['w',{role:'worker'}]])}};
  const notice={sessionId:'main',source:'notification',status:'returned',taskIds:['a','b'],reportedRuns:{b:'old'}};
  const ctx=deliveryContext(store,notice);
  assert.equal(ctx.result(2),'data-task="b" data-run="old"');
  assert.equal(ctx.entries(),'');
  assert.equal(ctx.result(1),undefined);
  assert.equal(deliveryContext(store,{...notice,source:'user'}).result(2),undefined);
  assert.equal(deliveryContext(store,{...notice,sessionId:'elsewhere'}).result(2),undefined);
  report.status='failed';
  assert.equal(ctx.result(2),undefined);
  store.state.runs.clear();
  assert.equal(deliveryContext(store,notice).result(2),undefined);
});

test('folder tiles stay outside the photo gallery and preserve annotation positions',()=>{
  const files=messageAttachments({folderRefs:[['X:/My Desk/example.png']],attachments:['X:/a.png','X:/shot.png'],
    taskMessages:[{annotationGroups:[{file:'notes.md',count:1}],notes:['note']}]});
  const html=attachmentHtml(files);
  assert.ok(html.includes('title="X:/My Desk/example.png"') && html.includes('文件夹'));
  assert.equal(html.match(/class="attachment photo"/g)?.length,1);
  assert.ok(html.includes('notes.md'));
});
