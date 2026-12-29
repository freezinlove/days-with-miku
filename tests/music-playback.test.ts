import test from 'node:test';
import assert from 'node:assert/strict';
import { musicBuffer } from '../web/ui/music-buffer.js';
import { createMusic } from '../web/ui/music.js';
import { networkKind, onlineStream } from '../desktop/music-stream.js';
import { cloudLibrary } from '../desktop/music-cloud.js';
import { temporary } from './helpers.js';

const noop=()=>{};
const storage={
  isAsyncEncryptionAvailable:async()=>true,
  encryptStringAsync:async(text:string)=>Buffer.from(text).reverse(),
  decryptStringAsync:async(bytes:Buffer)=>({result:bytes.reverse().toString()}),
};

test('batch imports commit independently, cap concurrent requests and retry just failures',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  let active=0,peak=0,broken=true;
  const calls:string[]=[],events:string[]=[];
  const provider={source:'netease',title:'test',begin:()=>({poll:async()=>({uid:'1',cookie:'test'})}),
    album:async (_:unknown,id:string)=>{
      calls.push(id);
      peak=Math.max(peak,++active);
      await new Promise(done=>setImmediate(done));
      active--;
      if (broken && id==='3') throw Error('incomplete');
      return {id,name:'name',tracks:[],updated:Date.now()};
    }};
  const open=()=>cloudLibrary({directory:tmp.root,safeStorage:storage,changed:noop},provider);
  const cloud=await open();
  await cloud.poll((await cloud.startLogin()).serial);
  const progress=(id:string,state:string)=>events.push(id+':'+state);
  assert.equal(await cloud.add(['1','2','3','4'],undefined,progress),3);
  assert.equal(peak,2);
  assert.ok(events.includes('3:incomplete'));
  const reopened=await open();
  assert.deepEqual(reopened.summaries().map((a:{folder:string})=>a.folder).sort(),['netease:1','netease:2','netease:4']);
  broken=false;
  assert.equal(await reopened.add(['1','2','3','4'],undefined,progress),1);
  assert.deepEqual(calls,['1','2','3','4','3']);
  assert.equal(events.at(-1),'3:saved');
});

test('cancel keeps only completed playlist commits',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  const abort=new AbortController();
  const open=()=>cloudLibrary({directory:tmp.root,safeStorage:storage,changed:noop},{
    source:'netease',title:'test',begin:()=>({poll:async()=>({uid:'1',cookie:'test'})}),
    async album(_:unknown,id:string){
      if (id!=='1') await new Promise(done=>abort.signal.addEventListener('abort',done,{once:true}));
      return {id,name:'name',tracks:[],updated:Date.now()};
    }});
  const cloud=await open();
  await cloud.poll((await cloud.startLogin()).serial);
  await assert.rejects(cloud.add(['1','2','3'],abort.signal,(_:string,state:string)=>{
    if (state==='saved') abort.abort();
  }),{name:'AbortError'});
  const items=(await open()).summaries();
  assert.equal(items.length,1);
  assert.equal(items[0]?.folder,'netease:1');
});

test('four players bound lookahead and recent playback, a failed switch leaves the active slot intact',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const calls:string[]=[],cancelled:string[]=[];
  let created=0;
  const buffer=musicBuffer({
    prepare:async (_folder:string,file:string)=>{
      calls.push(file);
      return file==='bad'?{error:'network'}:{src:file};
    },
    cancelPrepare:async(_:number,id:string)=>cancelled.push(id),
  },noop,()=>{
    created++;
    return {src:'',pause:noop,load:noop,removeAttribute(){this.src=''},hasAttribute(){return !!this.src}};
  });
  async function start(folder:string,file:string){
    const result=await buffer.take(folder,file);
    if(result.src)buffer.incoming.src=result.src;
    if(!result.error)buffer.commit();
    return result;
  }
  await start('first','a');
  const a=buffer.player;
  await start('second','b');
  await buffer.preload('second','c');
  await buffer.preload('second','d');
  await buffer.preload('second','e');
  assert.deepEqual(calls,['a','b','c','d']);
  assert.equal(created,4);
  assert.ok((await start('first','a')).buffered);
  assert.equal(buffer.player,a);
  assert.deepEqual(await start('second','bad'),{error:'network'});
  buffer.cancel();
  assert.equal(buffer.player,a);
  t.mock.timers.tick(30000);
  assert.equal((await start('second','b')).src,'b');
  assert.equal(created,4);
  buffer.reset();
  assert.equal(new Set(cancelled).size,calls.length);
});

test('diagnostic categories do not include credentials or URLs and only a gone address is stale',async()=>{
  for(const [raw,kind] of Object.entries({ERR_PROXY_CONNECTION_FAILED:'proxy',ENOTFOUND:'dns',ERR_CERT_AUTHORITY_INVALID:'tls',
    ECONNRESET:'reset',ERR_CONNECTION_REFUSED:'refused',ERR_INTERNET_DISCONNECTED:'offline',ERR_TIMED_OUT:'timeout',OTHER:'network'}))
    assert.equal(networkKind(Error(raw+' https://example.invalid/path?key=sensitive')),kind);
  const ticket={url:'https://mock.stream.qqmusic.qq.com/test',controller:new AbortController(),source:'qq'};
  for (const code of [403,410,429])
    assert.equal((await onlineStream(ticket,new Request('https://app.local/'),async()=>new Response(null,{status:code}))).status,code);
});

test('network interruption resumes the saved position once, a late response cannot take over',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const row={querySelector(){return this;},classList:{toggle:noop},style:{},addEventListener:noop,setAttribute:noop,removeAttribute:noop};
  let current:Player;
  class Player extends EventTarget {
    paused=true; ended=false; currentTime=0; duration=120; src=''; readyState=4; error:unknown;
    async play(){
      current=this;
      this.paused=false;
      this.dispatchEvent(new Event('playing'));
    }
    pause(){this.paused=true;}
    removeAttribute(){this.src='';}
    hasAttribute(){return !!this.src;}
    getAttribute(){return this.src;}
    load(){this.currentTime=0;this.error=undefined;}
    interrupt(){this.error={code:2};this.dispatchEvent(new Event('error'));}
  }
  const win=new EventTarget();
  const mocks={window:win,document:{getElementById:()=>row},Audio:Player,
    HTMLMediaElement:{HAVE_CURRENT_DATA:2,HAVE_FUTURE_DATA:3},MediaError:{MEDIA_ERR_NETWORK:2,MEDIA_ERR_DECODE:3}};
  for (const [key,value] of Object.entries(mocks)) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{if(old) Object.defineProperty(globalThis,key,old);else Reflect.deleteProperty(globalThis,key);});
  }
  const calls:string[]=[];
  let reply!:(result:unknown)=>void;
  const tracks=['1','2','3'].map(file=>({file,title:file}));
  const music=createMusic({api:async()=>{},onChange:noop,onVolume:noop,
    sounds:{output:{context:{createGain:()=>({connect:noop})}}},
    desktop:{prefs:{get:async()=>({}),set:async()=>{}},pomodoro:{onChime:noop},
      music:{onChanged:noop,onAccount:noop,remember:async()=>{},cancelPrepare:async()=>{},timing:async()=>{},
        list:async()=>({folder:'qq:1',source:'qq',playlists:[{folder:'qq:1'}],tracks}),
        problem:async()=>'network',prepare:async (_:string,file:string)=>{
          calls.push(file);
          if(file==='2')return new Promise(resolve=>{reply=resolve;});
          return {src:'/test/'+file};
        }}}});
  const flush=()=>new Promise(done=>setImmediate(done));
  await music.reload();await flush();
  current!.currentTime=36;
  current!.interrupt();await flush();
  t.mock.timers.tick(350);await flush();
  assert.equal(current!.currentTime,36);
  assert.equal(music.state().playing,true);
  assert.deepEqual(calls,['1','1']);
  current!.interrupt();await flush();
  t.mock.timers.tick(1000);await flush();
  assert.deepEqual(calls,['1','1']);
  assert.match(String(music.state().playbackError),/连接失败/);
  await music.play(0);
  const late=music.play(1);
  assert.ok(music.state().pending && music.state().playing);
  await music.play(2);
  reply({src:'/late'});
  await late;
  assert.equal(music.state().activeFile,'3');
  assert.equal(current!.src,'/test/3');
});
