import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {createCanvas} from '@napi-rs/canvas';
import {pictureInfo} from '../src/images.js';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { PiFactory } from '../src/harness/index.js';
import { compressImages, limitRequestImages, recallImages } from '../src/harness/media.js';
import { answer, fixture, type Packet } from './model-fixture.js';

type Message = Parameters<typeof limitRequestImages>[0][number];
const seen = '[图片已省略：这张图之前看过，看完得出的结论仍然有效。为了给新图腾地方才拿掉的；重新读会把别的图挤掉，不要全部重读。]';
const notSent = '[图片已省略：这张图这次放不下，没有发出去。需要的话单独再读一次；还放不下就不用它，并照实说明。]';
const png = (data: string) => ({ type: 'image' as const, mimeType: 'image/png', data });
const flat = png('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAEElEQVR4AQEFAPr/ABR4AP8CvAGMY/4w4QAAAABJRU5ErkJggg==');
// Both fixtures are RGBA. Only alpha-screenshot.png has a non-opaque pixel.
const screenshot = (name: 'opaque' | 'alpha') => png(readFileSync(new URL(`./fixtures/${name}-screenshot.png`, import.meta.url)).toString('base64'));
const text = (value: string) => ({ type: 'text' as const, text: value });
const user = (timestamp: number, ...content: ReturnType<typeof png>[]): Extract<Message, { role: 'user' }> =>
  ({ role: 'user', timestamp, content: [text(`User ${timestamp}`), ...content] });
const assistant = (timestamp: number): Extract<Message, { role: 'assistant' }> =>
  ({ role: 'assistant', timestamp, content: [text('Reply')], api: 'openai-completions', provider: 'fixture', model: 'fixture', stopReason: 'stop',
    usage: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 11, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
const blocks = (message: Message) => (message.role === 'user' || message.role === 'toolResult' || message.role === 'custom') &&
  Array.isArray(message.content) ? message.content : [];
const saved = (ref: string): Packet[] => readFileSync(ref, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
const wireImages = (input: Packet) => input.messages.flatMap((message: Packet) => Array.isArray(message.content)
  ? message.content.filter((part: Packet) => part.type === 'image_url').map((part: Packet) => part.image_url.url)
  : []);
const dataUrl = (image: ReturnType<typeof png>) => `data:${image.mimeType};base64,${image.data}`;

test('image compression shrinks an opaque RGBA screenshot and preserves alpha, JPEG, invalid data and smaller PNG', async () => {
  const opaque = screenshot('opaque'), alpha = screenshot('alpha');
  const [jpeg] = await compressImages([opaque]);
  assert.ok(jpeg);
  assert.equal(jpeg.mimeType, 'image/jpeg');
  assert.ok(jpeg.data.length < opaque.data.length);
  assert.equal(Buffer.from(jpeg.data, 'base64').subarray(0, 3).toString('hex'), 'ffd8ff');
  const unchanged = [alpha, jpeg, png('bm90IGFuIGltYWdl'), flat];
  assert.strictEqual(await compressImages(unchanged), unchanged);
});

test('Pi stores compressed tool results and passes compressed user attachments to session.prompt', async () => {
  const opaque = screenshot('opaque');
  const f = await fixture({ compaction: { enabled: false } }, (input, response) => {
    const last = input.messages.at(-1);
    answer(response, JSON.stringify(last.content).includes('READ_SCREENSHOT')
      ? { name: 'read', args: { path: 'screen.png' } } : 'DONE');
  });
  const factory = new PiFactory(f.config);
  const path = join(f.cwd, 'screen.png');
  writeFileSync(path, Buffer.from(opaque.data, 'base64'));
  try {
    const companion = await factory.open({ id: 'companion', cwd: f.cwd, rolePrompt: 'Fixture companion', onEvent() {} });
    const worker = await factory.open({ id: 'worker', cwd: f.cwd, onEvent() {} });
    assert.equal((await companion.run('ATTACHED_SCREENSHOT', [path])).text, 'DONE');
    assert.equal((await worker.run('READ_SCREENSHOT', [path])).text, 'DONE');
    const [jpeg] = await compressImages([opaque]);
    assert.ok(jpeg);
    assert.deepEqual(f.requests.slice(0, 2).map(wireImages), [[dataUrl(jpeg)], [dataUrl(jpeg)]]);
    assert.deepEqual(wireImages(f.requests[2]!), [dataUrl(jpeg), dataUrl(jpeg)]);
    for (const run of [companion, worker]) {
      const entries = saved(run.ref);
      assert.deepEqual(entries.find(e => e.message?.role === 'user')?.message.content.filter((p: Packet) => p.type === 'image'), [jpeg]);
      if (run === worker) {
        assert.deepEqual(entries.find(e => e.message?.role === 'toolResult')?.message.content.filter((p: Packet) => p.type === 'image'), [jpeg]);
      }
    }
    assert.equal(readFileSync(path).toString('base64'), opaque.data);
  } finally { await factory.close(); await f.close(); }
});

test('image count cuts replay 60 arrivals, preserve the prefix between cuts and cut again only past 50', () => {
  const history: Message[] = [];
  const arrival = (count: number) => {
    if (history.length) history.push(assistant(history.length));
    history.push(user(history.length, ...Array.from({ length: count }, (_, i) => png(`image-${history.length}-${i}`))));
    return limitRequestImages(history);
  };
  for (let i = 0; i < 5; i++) assert.strictEqual(arrival(10), history);
  const first = arrival(10);
  for (let i = 0; i < 10; i++) assert.deepEqual(first[i], i % 2 ? history[i] : { ...history[i], content: [blocks(history[i]!)[0], ...Array(10).fill(text(seen))] });
  assert.strictEqual(first[10], history[10]);
  for (let i = 0; i < 4; i++) assert.deepEqual(arrival(10).slice(0, first.length), first);
  const second = arrival(1);
  assert.deepEqual(second.slice(0, 10), first.slice(0, 10));
  assert.deepEqual(second.flatMap(blocks).filter(part => part.type === 'image'), blocks(history.at(-1)!).slice(1));
  assert.equal(second.flatMap(blocks).filter(part => part.type === 'text' && part.text === seen).length, 100);
});

test('a cut keeps the latest user and tool images independently without sliding on the next request',()=>{
  const tool=(timestamp:number,n:number):Message=>({role:'toolResult',toolName:'read',toolCallId:'t'+timestamp,
    content:Array.from({length:n},(_,i)=>png('tool'+timestamp+'-'+i)),isError:false,timestamp});
  const input=user(1,...Array.from({length:5},(_,i)=>png('user'+i)));
  const messages=[input,assistant(2),tool(3,20),assistant(4),tool(5,20),assistant(6),tool(7,10)];
  const limited=limitRequestImages(messages);
  const images=(m:Message[])=>m.flatMap(blocks).filter(b=>b.type==='image').length;
  assert.equal(images(limited),15);
  assert.strictEqual(limited[0],input);
  assert.strictEqual(limited.at(-1),messages.at(-1));
  assert.equal(images(messages),55);
  const after=limitRequestImages([...messages,assistant(8),user(9),assistant(10),tool(11,1)]);
  assert.deepEqual(after.slice(0,messages.length),limited);
  assert.equal(images(after),16);
  assert.equal(images(limitRequestImages([...messages,assistant(8),user(9)],8)),15);
  assert.equal(images(limitRequestImages([input,assistant(2),user(3,png('a'.repeat(20_000_004)))])),5);
});

test('recalling omitted images reads only selected blocks on the active Pi branch',async()=>{
  const manager=SessionManager.inMemory();
  const first=manager.appendMessage(user(1,flat));
  manager.appendMessage(assistant(2));
  const tool=manager.appendMessage({role:'toolResult',toolName:'fetch_content',toolCallId:'p',isError:false,
    content:[flat,text('other'),screenshot('alpha')],timestamp:3});
  assert.deepEqual((await recallImages(manager,{entry:tool,indices:[2]})).content,[screenshot('alpha')]);
  await assert.rejects(recallImages(manager,{entry:tool,indices:[3]}),/没有这张/);
  manager.branch(first);
  await assert.rejects(recallImages(manager,{entry:tool,indices:[1]}),/不在当前/);
  assert.deepEqual((await recallImages(manager,{entry:first,indices:[1]})).content,[flat]);
  await assert.rejects(recallImages(manager,{entry:first,indices:[1]},AbortSignal.abort()),{name:'AbortError'});
});

test('cuts preserve a committed share over later tool images, never a failed selection',()=>{
  const tool=(timestamp:number,details:Record<string,string|string[]>,...files:string[]):Message=>({role:'toolResult',toolName:'fetch_content',
    toolCallId:'tool'+timestamp,details,content:files.length?files.map(png):[text('selected')],isError:false,timestamp});
  const messages=[user(1,...Array(46).fill(flat)),assistant(2),
    tool(3,{pictureIds:['a','b']},'A','B'),assistant(4),
    tool(5,{pictureId:'c'},'C'),assistant(6),tool(7,{selectedPictureIds:['a']}),assistant(8),
    user(9,png('new'),png('more'))];
  const group=new Map([['a',['a']]]);
  const kept=(m:Message[])=>m.flatMap(blocks).filter(p=>p.type==='image').map(p=>p.data);
  const cut=limitRequestImages(messages,undefined,undefined,group);
  assert.deepEqual(kept(cut),['A','new','more']);
  assert.deepEqual(kept(limitRequestImages(messages)),['C','new','more']);
  assert.deepEqual(limitRequestImages([...messages,assistant(10),user(11,flat)],undefined,undefined,group).slice(0,messages.length),cut);
});

test('20 MB of base64 triggers a cut before the 50-image limit', () => {
  const large = png('a'.repeat(5_000_000));
  const first = user(1, large, large, large, large), next = user(3, png('bbbb'));
  const under = [first, assistant(2)];
  assert.strictEqual(limitRequestImages(under), under);
  const cut = limitRequestImages([...under, next]);
  assert.deepEqual(blocks(cut[0]!), [text('User 1'), text(seen), text(seen), text(seen), text(seen)]);
  assert.strictEqual(cut[2], next);
});

test('a batch that cannot fit keeps the newest fitting images and marks the rest not sent', () => {
  const prior = user(1, png('prior'));
  const batch = user(3, ...Array.from({ length: 55 }, (_, i) => png(`image-${i}`)));
  const messages = [prior, assistant(2), batch];
  const cut = limitRequestImages(messages);
  assert.deepEqual(blocks(cut[0]!), [text('User 1'), text(seen)]);
  assert.deepEqual(blocks(cut[2]!), [text('User 3'), ...Array(5).fill(text(notSent)), ...blocks(batch).slice(6)]);
  const later = limitRequestImages([...messages, assistant(4), user(5, png('next'))]);
  assert.deepEqual(blocks(later[2]!).slice(1), [...Array(5).fill(text(notSent)), ...Array(50).fill(text(seen))]);
  const huge = png('a'.repeat(20_000_004));
  assert.deepEqual(blocks(limitRequestImages([user(1, flat, huge, flat)])[0]!), [text('User 1'), flat, text(notSent), flat]);
});

test('Pi compaction keeps only the newest pre-compaction image batch, even with same-timestamp arrivals', async () => {
  const f = await fixture({ compaction: { enabled: false } });
  const factory = new PiFactory(f.config);
  const manager = SessionManager.create(f.cwd, f.tmp.dir('seed'));
  const older = screenshot('opaque'), retained = screenshot('alpha');
  try {
    manager.appendMessage(user(1, older));
    manager.appendMessage(assistant(2));
    const firstKept = manager.appendMessage(user(3, retained));
    manager.appendMessage(assistant(4));
    manager.appendMessage(user(5, flat));
    manager.appendMessage(assistant(6));
    manager.appendCompaction('A summary', firstKept, 100);
    const projected = manager.buildSessionProjection().messages;
    const summary = projected[0]!;
    assert.equal(summary.role, 'compactionSummary');
    assert.ok(summary.timestamp > projected.at(-1)!.timestamp);
    assert.deepEqual(limitRequestImages(projected).flatMap(blocks).filter(part => part.type === 'image'), [flat]);

    // A post-compaction arrival can have the same timestamp as the summary.
    const [post] = await compressImages([older]); assert.ok(post);
    manager.appendMessage(user(summary.timestamp, post));
    manager.appendMessage(assistant(summary.timestamp));
    const session = await factory.open({ id: 'compaction', cwd: f.cwd, ref: manager.getSessionFile()!, onEvent() {} });
    await session.run('AFTER_CUT');
    assert.deepEqual(wireImages(f.requests[0]!), [dataUrl(flat), dataUrl(post)]);
    assert.equal(JSON.stringify(f.requests[0]).split(seen).length - 1, 1);
  } finally { await factory.close(); await f.close(); }
});

test('request cuts leave every image in saved Pi history and replay identically on reopen', async () => {
  const f = await fixture({ compaction: { enabled: false } });
  const factory = new PiFactory(f.config);
  const path = join(f.cwd, 'flat.png');
  writeFileSync(path, Buffer.from(flat.data, 'base64'));
  try {
    const options = { id: 'image-history', cwd: f.cwd, onEvent() {} };
    const session = await factory.open(options);
    await session.run('FIFTY_IMAGES', Array<string>(50).fill(path));
    await session.run('ONE_MORE_IMAGE', [path]);
    assert.equal(wireImages(f.requests[0]!).length, 50);
    assert.deepEqual(wireImages(f.requests[1]!), [dataUrl(flat)]);
    const imageCounts = () => saved(session.ref).filter(e => e.message?.role === 'user').map(e => e.message.content.filter((p: Packet) => p.type === 'image').length);
    assert.deepEqual(imageCounts(), [50, 1]);
    await session.dispose();

    const reopened = await factory.open({ ...options, ref: session.ref });
    await reopened.run('NO_NEW_IMAGES');
    const [initial, replayed] = f.requests.slice(1).map(input => input.messages.find((m: Packet) => JSON.stringify(m.content)?.includes('FIFTY_IMAGES')));
    assert.deepEqual(replayed, initial);
    assert.equal(initial.content.filter((part: Packet) => part.text === seen).length, 50);
    assert.deepEqual(imageCounts(), [50, 1, 0]);
    assert.doesNotMatch(readFileSync(session.ref, 'utf8'), /图片已省略/);
  } finally { await factory.close(); await f.close(); }
});

test('main Pi can follow a specific omission reference after the original file disappears',async()=>{
  let requests=0, ref='';
  const f=await fixture({compaction:{enabled:false}},(packet,response)=>{
    if (++requests===2) {
      ref=JSON.stringify(packet.messages).match(/chat_view_image: pi:([\w-]+) \/ 1\]/)?.[1] ?? '';
      return answer(response,{name:'chat_view_image',args:{messageId:'pi:'+ref,imageIndex:1}});
    }
    answer(response,'DONE');
  });
  const factory=new PiFactory(f.config);
  const {renameSync}=await import('node:fs');
  const path=join(f.cwd,'flat.png'), other=join(f.cwd,'alpha.png');
  writeFileSync(path,Buffer.from(flat.data,'base64'));
  writeFileSync(other,Buffer.from(screenshot('alpha').data,'base64'));
  try {
    const session=await factory.open({id:'companion',rolePrompt:'Fixture',cwd:f.cwd,onEvent(){},
      tools:[{name:'chat_view_image',description:'Recall an image.',
        parameters:{type:'object',properties:{messageId:{type:'string'},imageIndex:{type:'integer'}}},
        execute:async args=>({entry:String(args.messageId).slice(3),indices:[args.imageIndex]})}]});
    await session.run('old',Array<string>(50).fill(path));
    renameSync(path,path+'.moved');
    await session.run('new',[other]);
    assert.ok(ref);
    assert.equal(requests,3);
    assert.equal(wireImages(f.requests[1]!).length,1);
    const shown=wireImages(f.requests[2]!);
    assert.equal(shown.length,2);
    assert.equal(shown.at(-1),dataUrl(flat));
  } finally {await factory.close();await f.close();}
});

test('local AVIF, BMP and GIF become PNG previews, including on recall, and unreadable images never become text',async()=>{
  const f=await fixture({compaction:{enabled:false}});
  const factory=new PiFactory(f.config);
  const bmp=Buffer.alloc(58);
  bmp.write('BM');bmp.writeUInt32LE(58,2);bmp.writeUInt32LE(54,10);
  bmp.writeUInt32LE(40,14);bmp.writeUInt32LE(1,18);bmp.writeUInt32LE(1,22);
  bmp.writeUInt16LE(1,26);bmp.writeUInt16LE(24,28);bmp[56]=255;
  const canvas=createCanvas(40,40);
  canvas.getContext('2d').fillRect(0,0,40,40);
  const inputs=new Map([
    ['color.avif',canvas.toBuffer('image/avif')],
    ['red.bmp',bmp],
    ['frame.gif',Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64')],
  ]);
  const paths=[...inputs].map(([name,bytes])=>{
    const file=join(f.cwd,name);
    writeFileSync(file,bytes);
    return {file,label:name};
  });
  try {
    const session=await factory.open({id:'formats',cwd:f.cwd,rolePrompt:'Fixture',onEvent(){}});
    await session.run('Inspect',paths.map(p=>p.file));
    const sent=wireImages(f.requests[0]!);
    assert.equal(sent.length,3);
    assert.ok(sent.every((url:string)=>url.startsWith('data:image/png;')));
    assert.ok(!JSON.stringify(f.requests[0]).includes('ftypavif'));
    const previews=await recallImages(SessionManager.inMemory(),paths);
    assert.equal(previews.content.length,3);
    for (const p of paths) assert.ok(readFileSync(p.file).equals(inputs.get(p.label)!));
    const broken=join(f.cwd,'broken.avif');
    writeFileSync(broken,'not-a-picture');
    await assert.rejects(session.run('malformed',[broken]),/解码/);
    assert.equal(f.requests.length,1);
    const huge=Buffer.from(flat.data,'base64');
    huge.writeUInt32BE(10000,16);huge.writeUInt32BE(10000,20);
    assert.throws(()=>pictureInfo(huge),/像素/);
  } finally {await factory.close();await f.close();}
});
