import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PiSessionFactory } from '../src/harness/pi.js';
import { loadPhoton, webAccessExtension } from '../src/harness/native.js';
import { savePictures, type Saved, type ShareTarget } from '../src/harness/web-images.js';
import { WorkService } from '../src/work/index.js';
import { companionTools } from '../src/companion/index.js';
import { fixture as modelFixture, answer } from './model-fixture.js';
import { ControlledFactory, temporary, until, workClock } from './helpers.js';
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { originalReply, pagePictures, WebImages } from '../src/harness/web-images.js';
import { withWebNetwork } from '../src/harness/web-tools.js';
import type { Result } from '../src/harness/web-network.js';
import type { Visual } from '../src/harness/web-render.js';

const root='https://docs.example.org/start';
const picture='https://media.example.org/landscape.png';
const second='https://media.example.org/second.png';
const html='<html><base href="https://media.example.org/"><figure><img alt="Mountains" data-src="landscape.png" width="920" height="480"><figcaption>Winter light</figcaption></figure>'+
  '<img src="landscape.png#duplicate"><img src="/ad.jpg"><img width="12" src="small.jpg">'+
  '<source src="not-a-video.jpg"><img src="https://127.0.0.1/private.png"><img src="data:image/png,AAA">'+
  '<picture><source srcset="small.png 100w, second.png 900w"></picture></html>';
const bytes=Buffer.from('offline image').toString('base64');
const base={title:'Test',text:'Page text',links:'',truncated:false,status:200};

function fixture(t:TestContext, main=true) {
  const tmp=temporary(),dir=tmp.dir('pi'),attachments=join(tmp.root,'attachments');
  t.after(tmp.cleanup);
  for (const name of ['HTTPS_PROXY','HTTP_PROXY','ALL_PROXY']) {
    const previous=process.env[name];
    delete process.env[name];
    t.after(()=>{ if (previous!==undefined) process.env[name]=previous; });
  }
  writeFileSync(join(dir,'web-search.json'),'{}');
  const shared:Saved[]=[], renders:(Visual|undefined)[]=[], calls:string[]=[];
  let tool:ToolDefinition;
  const pi={registerTool(def:ToolDefinition){tool=def;},appendEntry(){}} as unknown as ExtensionAPI;
  const api=withWebNetwork(pi,dir,{
    route:async()=>({kind:'direct'}),tunnel:async()=>undefined,read:async()=>assert.fail(),
    render:async (_url,_proxy,_verified,_signal,opts)=>{
      renders.push(opts);
      if (_url.pathname.endsWith('/offline')) throw new Error('timeout');
      if (_url.pathname.endsWith('/mixed')) return {...base,images:[{url:second},{url:root+'/late.png',label:'Late photo'}]};
      return {...base,screenshot:bytes,images:[{url:second,label:'Dynamic photo'}]};
    },
  },main?{stage:items=>shared.push(...items)}:undefined);
  api.registerTool({name:'fetch_content',parameters:{type:'object',properties:{}},execute:async(_id:string,p:{url:string}):Promise<Result>=>{
    calls.push(p.url);
    const image=p.url.endsWith('.png');
    const error=p.url.includes('picture-4.png')?'HTTP 404':p.url.includes('tls')?'curl exited with code 35 via http://127.0.0.1:7897/: schannel: failed':
      p.url.includes('fail')?'HTTP 403':null;
    const content=image?'Image fetched':p.url.endsWith('dynamic')?'<html><script src="/load"></script></html>':
      p.url.endsWith('mixed')?html+'<script src="/gallery.js"></script>':html;
    const row={url:p.url,title:'Test',content:p.url.endsWith('/many')?Array.from({length:55},(_,i)=>'<img src="picture-'+i+'.png">').join(''):content,status:error?403:200,error,mimeType:image?'image/png':'text/html'};
    const data=/\/\d+\.png$/.test(p.url)?Buffer.from(p.url).toString('base64'):bytes;
    return {content:image && !error?[{type:'image',mimeType:'image/png',data}]:[{type:'text',text:content}],
      structuredContent:{urls:[row]},details:{responseId:'test'+calls.length,error},isError:!!error};
  }} as unknown as ToolDefinition);
  const run=(args:object,vision=true)=>tool.execute('id',args,undefined,undefined,
    {model:{input:vision?['text','image']:['text']}} as ExtensionToolContext);
  return {run,shared,renders,calls,attachments,tool:tool!};
}

test('gallery resolves base and lazy sources, deduplicates and filters passive candidates',async t=>{
  const {pictures,assets}=pagePictures(html,root);
  assert.deepEqual(pictures.map(p=>p.url),[picture,second]);
  assert.equal(pictures[0]?.context,'Winter light');
  assert.deepEqual(assets,['https://media.example.org']);
  const {run,calls,renders}=fixture(t);
  const listing=await run({view:'images',url:root});
  assert.match(JSON.stringify(listing.content),/Mountains 920×480 Winter light/);
  assert.deepEqual(calls,[root]);
  assert.equal(renders.length,0);
  const dynamic=await run({view:'images',url:root+'/dynamic'});
  assert.match(JSON.stringify(dynamic.content),/Dynamic photo/);
  assert.equal(renders[0]?.view,'images');
  const mixed=await run({view:'images',url:root+'/mixed'});
  const text=JSON.stringify(mixed.content);
  assert.match(text,/Winter light/);
  assert.match(text,/Late photo/);
  assert.equal(text.split(second).length,2);
  assert.equal(renders.length,2);
});

test('optional dynamic discovery appends to a paginated snapshot without renumbering or fetching twice',async t=>{
  const {run,calls,renders}=fixture(t);
  const url=root+'/many';
  const page=await run({view:'images',url});
  const imageListId=JSON.stringify(page.content).match(/gallery-[a-f0-9-]+/)![0];
  const extra={view:'images',url,imageListId,dynamic:true};
  for (const options of [{url:root},{imageListId:'stale'},{imageOffset:24},{view:'image'},{dynamic:'true'},{auth:true}])
    assert.ok((await run({...extra,...options})).isError);
  assert.equal(renders.length,0);
  assert.deepEqual(calls,[url]);
  const more=JSON.stringify((await run(extra)).content);
  assert.ok(more.includes(imageListId) && more.includes('56. Dynamic photo'),more);
  assert.ok(!(await run(extra)).isError);
  assert.equal(renders.length,1);
  assert.deepEqual(calls,[url,url]);
  await run({view:'image',imageListId,indices:[1,56]});
  assert.deepEqual(calls.slice(2),[root+'/picture-0.png',second]);
  await run({view:'images',url});
  assert.ok((await run(extra)).isError);
});

test('failed dynamic discovery preserves the static gallery and its original source',async t=>{
  const {run,calls}=fixture(t);
  const url=root+'/offline';
  const imageListId=JSON.stringify((await run({view:'images',url})).content).match(/gallery-[a-f0-9-]+/)![0];
  assert.ok((await run({view:'images',dynamic:true,url,imageListId})).isError);
  assert.ok(!(await run({view:'image',imageListId,indices:[1]})).isError);
  assert.equal(calls.at(-1),picture);
});

test('one failed URL does not remove ordered images and sharing persists just the selected item',async t=>{
  const {run,shared,attachments}=fixture(t);
  await run({view:'images',url:root});
  const reply=await run({urls:[picture,root+'/fail.png',second]});
  assert.equal(reply.content.filter(c=>c.type==='image').length,2);
  const ids=JSON.stringify(reply.content).match(/pic-[a-f0-9-]+/g)!;
  assert.equal(ids.length,2);
  assert.equal(existsSync(attachments),false);
  assert.equal((await run({share:['file:///a',ids[0]]})).isError,true);
  assert.equal(shared.length,0);
  const sent=await run({share:[ids[1],ids[1]]});
  assert.ok(!sent.isError);
  assert.equal(shared.length,1);
  assert.equal(shared[0]?.source,root);
  assert.equal(existsSync(attachments),false);
  const files=await savePictures(attachments,new Set(shared),new AbortController().signal);
  assert.equal(readFileSync(files[0]!.file).toString('base64'),bytes);
  assert.equal(readdirSync(attachments).length,1);
  assert.doesNotMatch(JSON.stringify(sent),/miku-web-/);
});

test('text models only receive metadata; gallery and screenshot options are strictly validated',async t=>{
  const {run,renders,calls}=fixture(t);
  for (const opts of [{region:{x:0,y:0,width:1281,height:800}},{region:{x:-1,y:4,width:4,height:8}},
    {auth:true},{urls:[root,second]},{url:'http://docs.example.org'},{url:'https://localhost/'},{url:'file:///private'}])
    assert.equal((await run({view:'screenshot',url:root,...opts})).isError,true);
  assert.equal(calls.length,0);
  const region={x:0,y:30,width:1280,height:420};
  const reply=await run({view:'screenshot',url:root,region},false);
  assert.equal(reply.content.some(p=>p.type==='image'),false);
  assert.match(JSON.stringify(reply.content),/未传入图片像素/);
  assert.deepEqual(renders[0],{view:'screenshot',assets:['https://media.example.org'],region});
  assert.equal((await run({url:picture},false)).content.some(p=>p.type==='image'),false);
  assert.ok((await run({view:'screenshot',url:root})).content.some(p=>p.type==='image'));
  const blocked=await run({view:'screenshot',url:root+'/fail'});
  assert.equal(blocked.isError,true);
  const tls=await run({view:'screenshot',url:root+'/tls'});
  assert.match(JSON.stringify(tls.content),/TLS 连接失败（curl 35）/);
  assert.doesNotMatch(JSON.stringify(tls),/127\.0\.0\.1|7897/);
  assert.equal(renders.length,2);
});

test('worker cannot share and expired or cleared picture IDs cannot write files',async t=>{
  const {run,attachments,tool}=fixture(t,false);
  assert.ok(!('share' in (tool.parameters as any).properties));
  const reply=await run({view:'image',url:picture});
  assert.ok(reply.content.some(p=>p.type==='image'));
  assert.doesNotMatch(JSON.stringify(reply),/pic-/);
  assert.equal((await run({share:['pic-123']})).isError,true);
  const cache=new WebImages({stage:()=>assert.fail()});
  const id=cache.remember({type:'image',data:bytes,mimeType:'image/png'},picture);
  const later=Date.now()+61*60*1000;
  t.mock.method(Date,'now',()=>later);
  assert.equal((await cache.share([id])).isError,true);
  const next=cache.remember({type:'image',data:bytes,mimeType:'image/png'},picture);
  cache.clear();
  assert.equal((await cache.share([next])).isError,true);
  assert.equal(existsSync(attachments),false);
});

test('stopping just as Pi returns removes only unpublished web attachments',async()=>{
  const tmp=temporary(), dir=tmp.dir('attachments'), clock=workClock();
  const factory=new ControlledFactory();
  const work=new WorkService({dataDir:tmp.root,companionPrompt:'',now:clock.now,factory,
    defaultModel:()=>({provider:'fixture',id:'fixture'}),automaticSkillReviews:false});
  try {
    const {runId}=await work.send(work.companionId,'share');
    clock.tick(work);
    await until(()=>factory.pending.has(work.companionId));
    const name='miku-web-49d3d903-22e3-4d53-8e22-ef7ca41e281f.png';
    const paths=[join(dir,name),join(dir,'user.png'),join(tmp.root,name)];
    for (const file of paths) writeFileSync(file,'image');
    factory.pending.get(work.companionId)!.resolve({text:'ok',
      sharedPictures:paths.map(file=>({file,label:'photo',source:root}))});
    await work.stop(work.companionId);
    assert.equal(work.getRun(runId).status,'stopped');
    assert.equal(work.getRun(runId).sharedPictures,undefined);
    assert.deepEqual(paths.map(file=>existsSync(file)),[false,true,true]);
  } finally { await work.close();tmp.cleanup(); }
});

for (const fail of [false,true]) test(fail?'Pi discards selected pictures when the final reply fails':
  'Pi forwards both images, and a selected share survives the work service restarting',async t=>{
  let requests=0, pixelCount=0;
  const f=await modelFixture({},(input,response)=>{
    requests++;
    if (requests===1) return answer(response,{name:'fetch_content',args:{urls:[picture,second]}});
    if (requests===2) {
      const str=JSON.stringify(input.messages);
      pixelCount=(str.match(/"type":"image_url"/g)||[]).length;
      const ids=str.match(/pic-[a-z0-9-]+/g)||[];
      return answer(response,{name:'fetch_content',args:{share:[ids[1]]}});
    }
    if (fail) {
      response.writeHead(400,{'Content-Type':'application/json'});
      response.end(JSON.stringify({error:{message:'Final reply failed'}}));
      return;
    }
    answer(response,'Selected one.');
  });
  t.after(()=>f.close());
  for (const key of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY']) {
    const previous=process.env[key];
    delete process.env[key];
    t.after(()=>{if (previous!==undefined) process.env[key]=previous;});
  }
  writeFileSync(join(f.pi,'web-search.json'),'{}');
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAEElEQVR4AQEFAPr/ABR4AP8CvAGMY/4w4QAAAABJRU5ErkJggg==';
  const other=readFileSync(new URL('./fixtures/alpha-screenshot.png',import.meta.url)).toString('base64');
  t.mock.method(webAccessExtension,'factory',(pi:ExtensionAPI,target?:ShareTarget)=>{
    const api=withWebNetwork(pi,f.pi,{route:async()=>({kind:'direct'}),read:async()=>assert.fail(),tunnel:async()=>undefined},target);
    api.registerTool({name:'fetch_content',label:'Fetch',description:'Read',parameters:{
      type:'object',properties:{urls:{type:'array',items:{type:'string'}}}},
      execute:async(_id:string,p:{url:string})=>({
        content:[{type:'image',mimeType:'image/png',data:p.url===second?png:other}],
        structuredContent:{urls:[{url:p.url,title:'photo',content:'image',mimeType:'image/png',error:null}]},
        details:{responseId:'test'},
      })} as unknown as ToolDefinition);
  });
  const clock=workClock();
  const open=()=>new WorkService({dataDir:f.config.dataDir,companionPrompt:'persona',now:clock.now,
    factory:new PiSessionFactory(f.config,undefined,true)});
  let work=open();
  try {
    const sent=await work.send(work.companionId,'select a picture');
    clock.tick(work);
    await work.wait(work.companionId);
    assert.equal(pixelCount,2);
    const saved=work.getRun(sent.runId).sharedPictures;
    assert.equal(requests,3);
    if (fail) {
      const dir=join(f.config.dataDir,'attachments');
      assert.equal(work.getRun(sent.runId).status,'failed');
      assert.equal(saved,undefined);
      assert.deepEqual(existsSync(dir)?readdirSync(dir):[],[]);
      return;
    }
    assert.equal(saved?.length,1);
    assert.equal(saved[0]!.source,second);
    assert.equal(readFileSync(saved[0]!.file).toString('base64'),png);
    await work.close();
    work=open();
    work.setCompanionTools(companionTools(work));
    assert.deepEqual(work.getRun(sent.runId).sharedPictures,saved);
    // The API can supply a larger batch than the desktop composer. When
    // crossing 50, only the published photo should survive from the pair.
    const file=join(f.cwd,'new.png');
    writeFileSync(file,Buffer.from(png,'base64'));
    const follow=await work.send(work.companionId,'compare','followUp','user',Array(49).fill(file));
    clock.tick(work);
    await work.wait(work.companionId);
    const actual=work.getRun(follow.runId);
    assert.equal(actual.status,'returned',actual.error);
    assert.equal(requests,4);
    const packet=JSON.stringify(f.requests.at(-1)!.messages);
    assert.equal(packet.match(/"type":"image_url"/g)?.length,50);
    assert.ok(!packet.includes(other) && packet.includes('chat_view_image: pi:'));
  } finally { await work.close(); }
});

test('gallery continues at the next candidate and shares more than ten distinct IDs at once',async t=>{
  const {run,tool,shared,calls}=fixture(t);
  const url=root+'/many';
  const page=async(imageOffset:number)=>JSON.stringify((await run({url,view:'images',imageOffset})).content);
  const first=await page(0);
  assert.match(first,/imageOffset=24/);
  const imageListId=first.match(/gallery-[a-f0-9-]+/)![0];
  assert.match(await page(24),/picture-24\.png.*imageOffset=48/);
  assert.match(await page(48),/picture-54\.png/);
  assert.deepEqual(calls,[url]);
  await page(0);
  assert.equal((await run({url,view:'images',imageOffset:24,imageListId})).isError,true);
  assert.equal(calls.length,2);
  assert.equal((await run({url,view:'images',imageOffset:-1})).isError,true);
  const files=Array.from({length:12},(_,n)=>root+'/'+n+'.png');
  const result=await run({urls:files,view:'image'});
  const ids=JSON.stringify(result.content).match(/pic-[a-f0-9-]+/g)!;
  assert.equal(ids.length,12);
  assert.equal((tool.parameters as any).properties.share.maxItems,undefined);
  assert.ok(!(await run({share:[...ids,ids[0]]})).isError);
  assert.equal(shared.length,12);
});

test('main chat searches persisted metadata and reopens only the chosen photo, including after restart',async t=>{
  let stage=0, messageId='', listing='', seen=0;
  const f=await modelFixture({},(input,res)=>{
    const messages=JSON.stringify(input.messages);
    if (++stage===1) return answer(res,'Recorded.');
    if (stage===2) return answer(res,{name:'chat_search',args:{imagesOnly:true,query:'holiday'}});
    if (stage===3) {
      listing=messages;
      messageId=messages.match(/\[([^\[\]\s"]+:u0)\]/)?.[1] ?? '';
      return answer(res,{name:'chat_view_image',args:{messageId,imageIndex:2}});
    }
    seen=(messages.match(/"type":"image_url"/g)??[]).length;
    return answer(res,'Compared.');
  });
  t.after(()=>f.close());
  const clock=workClock();
  const open=()=>{
    const factory=new PiSessionFactory(f.config,undefined,true);
    t.mock.method(factory,'readChat',async()=>assert.fail('image search must not open the transcript'));
    const work=new WorkService({dataDir:f.config.dataDir,companionPrompt:'persona',now:clock.now,factory});
    work.setCompanionTools(companionTools(work));
    return work;
  };
  let work=open();
  try {
    const files=['opaque','alpha'].map(name=>{
      const file=join(f.cwd,name+'.png');
      writeFileSync(file,readFileSync(new URL('./fixtures/'+name+'-screenshot.png',import.meta.url)));
      return file;
    });
    const sent=await work.send(work.companionId,'holiday','followUp','user',files);
    clock.tick(work);
    await work.wait(work.companionId);
    await work.close();
    work=open();
    const {renameSync}=await import('node:fs');
    renameSync(files[0]!,files[0]+'.moved');
    await work.send(work.companionId,'compare the second one');
    clock.tick(work);
    await work.wait(work.companionId);
    assert.equal(stage,4);
    assert.equal(messageId,sent.runId+':u0');
    assert.ok(listing.includes('1. opaque.png') && listing.includes('2. alpha.png'));
    assert.equal(seen,(listing.match(/"type":"image_url"/g)??[]).length+1);
    assert.deepEqual(work.chatImageFiles({messageId,imageIndices:[2,2]}),[{file:files[1],label:'alpha.png'}]);
    assert.throws(()=>work.chatImageFiles({messageId,imageIndex:0}));
    assert.throws(()=>work.chatImageFiles({messageId,imageIndex:3}));
    assert.throws(()=>work.chatImageFiles({messageId:files[1],imageIndex:1}));
  } finally {await work.close();}
});

test('a wide original stays byte-identical on disk while the tool result only contains its smaller preview',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  const photon=await loadPhoton();
  assert.ok(photon);
  const raw=new photon.PhotonImage(new Uint8Array(2500*100*4).fill(255),2500,100);
  const data=Buffer.from(raw.get_bytes()).toString('base64');
  raw.free();
  const staged=new Set<Saved>();
  const cache=new WebImages({stage:items=>items.forEach(item=>staged.add(item))});
  try {
    const result=await originalReply(picture,{type:'image',mimeType:'image/png',data},cache,true);
    assert.ok(!JSON.stringify(result).includes(data));
    const preview=result.content.find(part=>part.type==='image');
    assert.ok(preview && preview.type==='image');
    const decoded=photon.PhotonImage.new_from_byteslice(Buffer.from(preview.data,'base64'));
    assert.equal(decoded.get_width(),2000);
    decoded.free();
    const id=(result.details as {pictureId:string}).pictureId;
    await cache.share([id]);
    const saved=[...staged][0]!;
    assert.ok(saved.original && existsSync(saved.original.file));
    const published=await savePictures(tmp.root,staged,new AbortController().signal);
    assert.equal(readFileSync(published[0]!.file).toString('base64'),data);
    saved.release?.();
    assert.ok(!existsSync(saved.original.file));
    assert.ok((await cache.share([id])).isError);
    await assert.rejects(originalReply(picture,{type:'image',mimeType:'image/png',data:bytes},cache,true));
  } finally {for (const item of staged) item.release?.();cache.clear();}
});

test('canceling a queued photo prevents both history discovery and direct retrieval',async t=>{
  const tmp=temporary(),clock=workClock(),factory=new ControlledFactory();
  t.after(tmp.cleanup);
  const file=join(tmp.root,'private.png');
  writeFileSync(file,readFileSync(new URL('./fixtures/alpha-screenshot.png',import.meta.url)));
  const work=new WorkService({dataDir:tmp.root,companionPrompt:'',now:clock.now,factory,
    defaultModel:()=>({provider:'fixture',id:'fixture'}),automaticSkillReviews:false});
  const sid=work.companionId;
  try {
    await work.send(sid,'hold');
    clock.tick(work);
    await until(()=>factory.pending.has(sid));
    const {runId}=await work.send(sid,'private','followUp','user',[file]);
    const view=()=>work.chatImageFiles({messageId:runId+':u0',imageIndex:1});
    assert.throws(view);
    work.cancelQueued(sid,runId);
    factory.finish(sid);
    await work.wait(sid);
    assert.throws(view);
    assert.equal(await work.searchCompanionChat({imagesOnly:true}),'没找到图片。');
    assert.ok(existsSync(file));
    const open=factory.open.bind(factory);
    t.mock.method(factory,'open',(options:Parameters<typeof open>[0])=>open({...options,workUpdate:false}));
    const update=await work.send(sid,'worker update','followUp','notification');
    clock.tick(work);
    await until(()=>factory.pending.has(sid));
    assert.equal((await work.send(sid,'added photo','steer','user',[file])).delivery,'steering');
    factory.opened.at(-1)!.onEvent({type:'input-received'});
    factory.finish(sid);
    await work.wait(sid);
    const listing=await work.searchCompanionChat({imagesOnly:true});
    assert.ok(listing.includes(update.runId+':u1') && !listing.includes(runId) && !listing.includes('NaN'));
    assert.deepEqual(work.chatImageFiles({messageId:update.runId+':u1',imageIndex:1}),[{file,label:'private.png'}]);
  } finally {await work.close();}
});

test('equal original bytes share only once across calls and selected files survive expiry until publication',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  const staged=new Set<Saved>();
  const cache=new WebImages({stage:items=>items.forEach(item=>staged.add(item))});
  const data=readFileSync(new URL('./fixtures/alpha-screenshot.png',import.meta.url)).toString('base64');
  const get=async(url:string)=>((await originalReply(url,{type:'image',data,mimeType:'image/png'},cache,true)).details as {pictureId:string}).pictureId;
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  try {
    const a=await get(picture),b=await get(second),c=await get(root+'/other.png');
    now+=59*60_000;
    assert.ok(!(await cache.share([a,b])).isError);
    assert.ok(!(await cache.share([b])).isError);
    assert.equal(staged.size,1);
    now+=60_000;
    assert.ok((await cache.share([c])).isError);
    const saved=await savePictures(tmp.root,staged,new AbortController().signal);
    for(const item of staged) item.release?.();
    cache.clear();
    assert.equal(readFileSync(saved[0]!.file).toString('base64'),data);
  } finally {for(const item of staged) item.release?.();cache.clear();}
});

test('a comma in a candidate URL survives srcset parsing, main photos rank first and script-only pages avoid extra renders',()=>{
  const srcset='https://assets.example.org/image/upload/c_fill,w_850/s.jpg 850w, https://assets.example.org/image/upload/c_fill,w_1200/big.jpg 1200w';
  const body='<script src="metrics.js"></script><nav><img alt="menu" src="menu.png"></nav><main>'+
    '<img alt="console" srcset="'+srcset+'">'+[1,2,3].map(n=>'<img src="gallery'+n+'.png" alt="product">').join('')+'</main>';
  const page=pagePictures(body,root);
  assert.equal(page.pictures[0]?.url,'https://assets.example.org/image/upload/c_fill,w_1200/big.jpg');
  assert.ok(page.pictures.at(-1)?.url.endsWith('/menu.png'));
  assert.equal(page.dynamic,false);
  assert.equal(pagePictures(body+'<img data-src="lazy.png">',root).dynamic,true);
  assert.equal(pagePictures(body+'<div data-gallery></div>',root).dynamic,true);
});

test('a candidate ID uses original URLs, scopes negative caching to one list, and rejects invalid mixed parameters',async t=>{
  const {run,calls}=fixture(t);
  const url=root+'/many';
  async function listing() {
    const page=await run({view:'images',url});
    return JSON.stringify(page.content).match(/gallery-[a-f0-9-]+/)![0];
  }
  const imageListId=await listing();
  const select={view:'image',imageListId,indices:[5,3,3]};
  const result=await run(select);
  assert.equal(result.content.filter(p=>p.type==='image').length,1);
  assert.deepEqual(calls,[url,root+'/picture-4.png',root+'/picture-2.png']);
  for (const args of [{url},{url:picture},{indices:[0]},{indices:[1,56]},{imageListId:'other'},{indices:[]},{view:'images'}])
    assert.ok((await run({...select,...args})).isError);
  assert.ok((await run({...select,indices:[5]})).isError);
  assert.equal(calls.length,3);
  const next=await listing();
  assert.ok((await run(select)).isError);
  await run({...select,imageListId:next,indices:[5]});
  assert.equal(calls.filter(p=>p===root+'/picture-4.png').length,2);
});
