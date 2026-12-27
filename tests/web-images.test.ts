import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PiSessionFactory } from '../src/harness/pi.js';
import { webAccessExtension } from '../src/harness/native.js';
import { savePictures, type Saved, type ShareTarget } from '../src/harness/web-images.js';
import { WorkService } from '../src/work/index.js';
import { fixture as modelFixture, answer } from './model-fixture.js';
import { ControlledFactory, temporary, until, workClock } from './helpers.js';
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { pagePictures, WebImages } from '../src/harness/web-images.js';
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
      if (_url.pathname.endsWith('/mixed')) return {...base,images:[{url:second},{url:root+'/late.png',label:'Late photo'}]};
      return {...base,screenshot:bytes,images:[{url:second,label:'Dynamic photo'}]};
    },
  },main?{stage:items=>shared.push(...items)}:undefined);
  api.registerTool({name:'fetch_content',parameters:{type:'object',properties:{}},execute:async(_id:string,p:{url:string}):Promise<Result>=>{
    calls.push(p.url);
    const image=p.url.endsWith('.png');
    const error=p.url.includes('tls')?'curl exited with code 35 via http://127.0.0.1:7897/: schannel: failed':
      p.url.includes('fail')?'HTTP 403':null;
    const content=image?'Image fetched':p.url.endsWith('dynamic')?'<html><script src="/load"></script></html>':
      p.url.endsWith('mixed')?html+'<script src="/gallery.js"></script>':html;
    const row={url:p.url,title:'Test',content,status:error?403:200,error,mimeType:image?'image/png':'text/html'};
    return {content:image && !error?[{type:'image',mimeType:'image/png',data:bytes}]:[{type:'text',text:content}],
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
  const later=Date.now()+16*60*1000;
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
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  t.mock.method(webAccessExtension,'factory',(pi:ExtensionAPI,target?:ShareTarget)=>{
    const api=withWebNetwork(pi,f.pi,{route:async()=>({kind:'direct'}),read:async()=>assert.fail(),tunnel:async()=>undefined},target);
    api.registerTool({name:'fetch_content',label:'Fetch',description:'Read',parameters:{
      type:'object',properties:{urls:{type:'array',items:{type:'string'}}}},
      execute:async(_id:string,p:{url:string})=>({
        content:[{type:'image',mimeType:'image/png',data:png}],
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
    assert.deepEqual(work.getRun(sent.runId).sharedPictures,saved);
  } finally { await work.close(); }
});
