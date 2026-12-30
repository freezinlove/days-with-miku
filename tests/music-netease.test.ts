import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, readdirSync, existsSync, writeFileSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { temporary } from './helpers.js';
import { neteaseLibrary, playlistId, readAlbum } from '../desktop/music-netease.js';
import { openMusicCache } from '../desktop/music-cache.js';
import { musicBuffer } from '../web/ui/music-buffer.js';
import { streamMedia } from '../desktop/music-stream.js';
import { playbackStatus } from '../desktop/netease-api.js';

test('NetEase playback keeps integer SDK status codes, including failures and throttling',()=>{
  for (const n of [200,301,429,-460,-462]) {
    assert.equal(playbackStatus(String(n)),n);
    assert.equal(playbackStatus(n),n);
  }
  for (const code of [null,undefined,true,'','200foo','2e2','200.1',200.1,'9007199254740992']) {
    assert.equal(playbackStatus(code),502);
  }
});

test('accept share text, preserve playlist IDs and refuse off-site redirects before following them', async () => {
  assert.equal(await playlistId('分享歌单 https://music.163.com/#/playlist?id=135&userid=9'), '135');
  assert.equal(await playlistId('http://y.music.163.com/m/playlist/531'), '531');
  assert.equal(await playlistId('分享 https://163cn.tv/example', async () =>
    Response.redirect('https://music.163.com/playlist?id=52')), '52');
  let requests = 0;
  const redirect = async () => { requests++; return Response.redirect('https://127.0.0.1/playlist?id=55'); };
  for (const url of ['https://163cn.tv/test', 'https://music.163.com.example.org/playlist?id=1',
    'https://music.163.com@localhost/playlist?id=1','https://music.163.com:8443/playlist?id=1'])
    await assert.rejects(playlistId(url, redirect), /链接/);
  assert.equal(requests, 1);
});

test('large playlists fill partial details in batches, preserving unavailable rows and exact order', async () => {
  const ids = Array.from({ length:1202 }, (_, i) => ({ id:i + 1 }));
  const sizes:number[] = [], progress:number[][]=[];
  let active=0, peak=0;
  const album = await readAlbum('2', async (method:string, args:{ids:string}) => {
    if (method === 'playlist_detail') return { playlist:{ id:2, name:'test', trackCount:ids.length,
      trackIds:ids, tracks:[{ id:1, name:'first', ar:[{name:'artist'}] }] } };
    assert.equal(method, 'song_detail');
    const batch = args.ids.split(',');
    sizes.push(batch.length);
    peak=Math.max(peak,++active);
    await new Promise(resolve=>setImmediate(resolve));
    active--;
    return { songs:batch.reverse().filter(id => id !== '503').map(id => ({id, name:'title' + id})) };
  }, (n:number,total:number)=>progress.push([n,total]));
  assert.equal(peak,2);
  assert.deepEqual(progress,[[1,1202],[501,1202],[1001,1202],[1202,1202]]);
  assert.deepEqual(sizes, [500,500,201]);
  assert.equal(album.tracks.length, 1202);
  assert.equal(album.tracks[0].artist, 'artist');
  assert.equal(album.tracks[502].blocked, true);
  assert.equal(album.tracks[503].title, 'title504');
  assert.equal(album.tracks.at(-1).title, 'title1202');
  await assert.rejects(readAlbum('2', async () => ({playlist:{id:2,trackCount:3,trackIds:[{id:1}]}})), /完整/);
});

const storage = {
  isAsyncEncryptionAvailable:async () => true,
  encryptStringAsync:async (value:string) => Buffer.from(value).reverse(),
  decryptStringAsync:async (value:Buffer) => ({result:value.reverse().toString()}),
};
test('direct QR approval is visible before slow account verification and cancellation discards late results', async t => {
  const tmp = temporary();
  t.after(tmp.cleanup);
  let release!: () => void;
  const verifying = new Promise<void>(resolve => { release = resolve; });
  let statusRequests = 0;
  const api = { stop() {}, async call(method:string) {
    switch (method) {
      case 'login_qr_key':return {body:{data:{unikey:'mock'}}};
      case 'login_qr_create':return {body:{data:{qrimg:'mock'}}};
      case 'login_qr_check':return {body:{code:803},cookie:['MUSIC_U=fixture-only']};
      case 'login_status':
        statusRequests++;
        await verifying;
        return {body:{data:{profile:{userId:7}}}};
      default: throw Error(method);
    }
  }};
  const cloud = await neteaseLibrary({directory:tmp.root, safeStorage:storage, changed() {}, api});
  const { serial } = await cloud.startLogin();
  assert.equal(await cloud.poll(serial),'authorized');
  assert.equal(statusRequests,0);
  const finishing = cloud.poll(serial);
  assert.equal(statusRequests,1);
  cloud.cancel(serial);
  release();
  assert.equal(await finishing,'expired');
  assert.equal(cloud.status().signedIn,false);
  assert.deepEqual(readdirSync(tmp.root),[]);
});

test('QR cancellation, paginated library, restart, read-only aliases, denied streams and logout', async t => {
  const tmp = temporary();
  t.after(tmp.cleanup);
  let pollCount = 0, streamCalls = 0, authExpired = false, time = 0;
  const api = { stop() {}, async call(method:string, args:Record<string,string> = {}) {
    switch (method) {
      case 'login_qr_key': return {body:{data:{unikey:'private-key'}}};
      case 'login_qr_create':return {body:{data:{qrimg:'image'}}};
      case 'login_qr_check':return ++pollCount < 3 ? {body:{code:800+pollCount}} :
        {body:{code:803},cookie:['MUSIC_U=private-cookie; Path=/; HttpOnly']};
      case 'login_status':return {body:{data:{profile:{userId:8,nickname:'test'}}}};
    }
    assert.equal(args.cookie,'MUSIC_U=private-cookie');
    if (authExpired) return {body:{code:301}};
    if (method === 'user_playlist') return { body:{ code:200,
      playlist:[{ id:args.offset ? 2 : 1, name:'album', userId:args.offset ? 7 : 8 }], more:!args.offset }};
    if (method === 'playlist_detail') return {body:{code:200,playlist:{id:1,name:'first',trackCount:1,
      trackIds:[{id:42}],tracks:[{id:42,name:'Song',al:{picUrl:'https://example.test/cover'}}]}}};
    if (method === 'song_url_v1') {
      streamCalls++;
      assert.equal(args.crypto, 'weapi', 'playback uses the same web session as the user library');
      if (streamCalls === 2) return {body:{code:-460}};
      return {body:{code:200,data:[{id:42,code:200,url:'https://example.test/private',freeTrialInfo:{}}]}};
    }
    throw Error(method);
  }};
  const open = () => neteaseLibrary({directory:tmp.root, safeStorage:storage, changed() {},api, now:()=>time});
  let cloud = await open();
  const first = await cloud.startLogin();
  cloud.cancel(first.serial);
  assert.equal(await cloud.poll(first.serial),'expired');
  const next = await cloud.startLogin();
  assert.equal(next.image,'image');
  assert.equal(await cloud.poll(next.serial),'waiting');
  assert.equal(await cloud.poll(next.serial),'confirm');
  assert.equal(await cloud.poll(next.serial),'authorized');
  assert.equal(cloud.status().signedIn,false);
  assert.equal(await cloud.poll(next.serial),'ok');
  assert.equal(pollCount,3);
  assert.deepEqual((await cloud.library()).map(a => [a.id,a.owned]),[['1',true],['2',false]]);
  assert.equal(await cloud.add(['1','1']),1);
  assert.equal(await cloud.add(['1']),0);
  await cloud.edit('netease:1','custom');
  await cloud.refresh('netease:1');
  cloud = await open();
  assert.equal(cloud.status().signedIn,true);
  assert.equal(cloud.summaries()[0]?.name,'custom');
  const listed = await cloud.listing('netease:1');
  assert.doesNotMatch(JSON.stringify([listed,cloud.summaries(),cloud.status(),next]),/private|https:|MUSIC_U/);
  for (const file of readdirSync(tmp.root,{recursive:true,encoding:'utf8'})) {
    const path = join(tmp.root,file);
    if (statSync(path).isFile()) assert.equal(readFileSync(path).includes('private-cookie'),false);
  }
  assert.deepEqual(await cloud.media('netease:1','netease-song:100','audio'),{error:'unavailable'});
  assert.deepEqual(await cloud.media('netease:1','netease-song:42','audio'),{error:'trial'});
  assert.equal(streamCalls,1);
  await assert.rejects(cloud.media('netease:1','netease-song:42','audio'), /限制了请求/);
  assert.deepEqual(await cloud.media('netease:1','netease-song:42','audio'),{error:'limited'});
  assert.equal(streamCalls,2,'cooldown must prevent immediate repeat requests');
  assert.equal(await cloud.refreshSaved(),1);
  assert.equal(cloud.summaries()[0]?.refreshState,'failed');
  await assert.rejects(cloud.refresh('netease:1'),/限制/);
  time += 61000;
  assert.equal(await cloud.refreshSaved(),0);
  assert.equal(cloud.summaries()[0]?.refreshState,undefined);
  assert.deepEqual(await cloud.media('netease:1','netease-song:42','audio'),{error:'trial'});
  assert.equal(streamCalls,3,'after cooldown use fresh eligibility');
  assert.equal(cloud.status().signedIn,true);
  authExpired=true;
  await assert.rejects(cloud.refresh('netease:1'),/过期/);
  assert.equal(cloud.status().expired,true);
  assert.equal((await cloud.listing('netease:1'))?.tracks?.length,1);
  await cloud.logout();
  assert.equal(existsSync(join(tmp.root,'netease-session.bin')),false);
  assert.equal(existsSync(join(tmp.root,'netease','accounts','8')),false);
  assert.equal((await open()).summaries().length,0);
});

function cacheFixture(directory:string) {
  let uid = '7', blocked = false;
  const notifications:boolean[] = [];
  const requests:string[] = [];
  const api = { stop(){}, async call(method:string, args:Record<string,string> = {}) {
    requests.push(method);
    if(method === 'login_qr_key') return {body:{data:{unikey:'mock'}}};
    if(method === 'login_qr_create') return {body:{data:{qrimg:'mock'}}};
    if(method === 'login_qr_check') return {body:{code:803}, cookie:['MUSIC_U=testing']};
    if(method === 'login_status') return {body:{data:{profile:{userId:uid,nickname:'name'}}}};
    if(blocked) return {body:{code:301}};
    if(method === 'playlist_detail') return {body:{code:200,playlist:{
      id:args.id,name:'album',trackCount:1,tracks:[{id:3,name:'song'}]}}};
    throw Error(method);
  }};
  const open = () => neteaseLibrary({directory,safeStorage:storage,api,changed(){},
    accountChanged(info:{signedIn:boolean}){notifications.push(info.signedIn);}});
  async function login(cloud:Awaited<ReturnType<typeof open>>, id='7'){
    uid=id;
    const {serial}=await cloud.startLogin();
    await cloud.poll(serial);
    assert.equal(await cloud.poll(serial),'ok');
  }
  return {open,login,requests,notifications,expire(value:boolean){blocked=value;}};
}

test('a failed cache write cannot carry albums across account changes or restarts',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  const f=cacheFixture(tmp.root);
  const c=await f.open();
  await f.login(c);
  await c.add(['11']);
  f.expire(true);
  await assert.rejects(c.refresh('netease:11'),/过期/);
  f.expire(false);
  const denied=join(tmp.root,'netease-session.bin.tmp');
  mkdirSync(denied);
  await assert.rejects(f.login(c,'8'));
  assert.equal(c.summaries()[0]?.folder,'netease:11','failed sign-in keeps original owner');
  assert.equal(c.status().expired,true);
  rmSync(denied,{recursive:true});
  const broken=join(tmp.root,'netease-playlists.json.tmp');
  mkdirSync(broken);
  await f.login(c,'8');
  assert.deepEqual(c.summaries(),[]);
  assert.equal(await c.listing('netease:11'),undefined);
  rmSync(broken,{recursive:true});
  const target=join(tmp.root,'netease','accounts','8','playlists.json.tmp');
  mkdirSync(target,{recursive:true});
  await assert.rejects(c.add(['22']));
  assert.deepEqual(c.summaries(),[]);
  rmSync(target,{recursive:true});
  await c.add(['22']);
  const again=await f.open();
  assert.deepEqual(again.summaries().map((a:{folder:string})=>a.folder),['netease:22']);
  assert.deepEqual(f.notifications,[true,false,true]);
});

test('legacy migration, alias-only updates, and invalid tracks are isolated per playlist',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  const f=cacheFixture(tmp.root);
  await f.login(await f.open());
  const old=join(tmp.root,'netease-playlists.json');
  const base=join(tmp.root,'netease','accounts','7');
  const album={id:'10',name:'before',alias:'mine',updated:Date.now(),
    tracks:[{file:'netease-song:3',title:'Song',artist:'Guest',cover:''}]};
  writeFileSync(old,JSON.stringify({uid:'7',albums:[album,{...album,id:'20'}]}));
  let c=await f.open();
  assert.equal(c.summaries()[0]?.name,'mine');
  assert.equal((await c.listing('netease:10'))?.tracks?.[0]?.title,'Song');
  const path=join(base,'playlist-10.json');
  assert.equal(existsSync(old),false);
  const mtime=statSync(path).mtimeMs;
  await c.edit('netease:10','changed');
  assert.equal(statSync(path).mtimeMs,mtime);
  writeFileSync(path,JSON.stringify({...album,tracks:[null]}));
  c=await f.open();
  assert.equal((await c.listing('netease:10'))?.unavailable,true);
  await c.refresh('netease:10');
  assert.equal(c.summaries()[0]?.name,'changed');
  assert.equal((await c.listing('netease:10'))?.tracks?.[0]?.title,'song');
  assert.equal((await c.listing('netease:20'))?.tracks?.[0]?.title,'Song');
});

test('cancel during metadata backfill stops further batches and leaves the index unchanged',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  const f=cacheFixture(tmp.root);
  const c=await f.open();
  await f.login(c);
  const abort=new AbortController();
  const operation=c.add(['10','20'],abort.signal);
  abort.abort();
  await assert.rejects(operation,{name:'AbortError'});
  assert.ok(f.requests.filter(s=>s==='playlist_detail').length<=1);
  assert.deepEqual((await f.open()).summaries(),[]);
});

test('an interrupted index commit keeps the previous playlist readable on restart', async t => {
  const tmp = temporary();
  t.after(tmp.cleanup);
  const open = () => openMusicCache(tmp.root,'7');
  const cache = await open();
  const one = {file:'netease-song:3',title:'Original',artist:'Guest'};
  const album = {id:'10',name:'Original album',updated:1,tracks:[one]};
  await cache.add([album], () => {});
  const update = {...album, updated:2, tracks:[one,{...one,file:'netease-song:4'}]};
  const blocked = join(tmp.root,'netease','accounts','7','playlists.json.tmp');
  mkdirSync(blocked);
  await assert.rejects(cache.refresh(update));
  rmSync(blocked,{recursive:true});
  const restored = await open();
  assert.deepEqual(await restored.tracks('10'),album.tracks);
  await restored.refresh(update);
  assert.deepEqual(await (await open()).tracks('10'),update.tracks);
  await restored.refresh(album);
  assert.deepEqual(await (await open()).tracks('10'),album.tracks);
});

test('cancelling a preparation only retires its own slot and never a newer request',async()=>{
  const jobs:Array<{slot:number,id:string,resolve:(value:unknown)=>void}>=[];
  const cancelled:string[]=[];
  const buffer=musicBuffer({
    prepare:(_folder:string,_file:string,slot:number,id:string)=>new Promise(resolve=>jobs.push({slot,id,resolve})),
    cancelPrepare:async(slot:number,id:string)=>{
      assert.equal(jobs.find(job=>job.id===id)?.slot,slot);
      cancelled.push(id);
    },
  },()=>{},()=>({pause(){},load(){},removeAttribute(){},hasAttribute(){return false;}}));
  const old=buffer.take('list','old');
  const current=buffer.take('list','current');
  const next=buffer.preload('list','next');
  const [a,b,c]=jobs;
  assert.ok(a?.id && b?.id && c?.id && a.id!==b.id);
  assert.equal(a.slot,b.slot);
  assert.notEqual(b.slot,c.slot);
  a.resolve({error:'changed'});
  await old;
  buffer.discard();
  assert.deepEqual(cancelled,[a.id,c.id]);
  buffer.reset();
  assert.deepEqual(cancelled,[a.id,c.id,b.id]);
  b.resolve({error:'changed'});
  c.resolve({error:'changed'});
  await Promise.all([current,next]);
});

test('taking the first in-flight lookahead immediately exposes its bound player',async ()=>{
  let release!: () => void;
  const gate = new Promise<void>(done => { release = done; });
  const requests:number[] = [];
  const players:unknown[] = [];
  const api = {async prepare(_folder:string, _file:string, id:number) {
    requests.push(id);
    await gate;
    return {src:'/stream'};
  }};
  const buffer = musicBuffer(api,(el:unknown)=>players.push(el),()=>({
    pause(){},load(){},removeAttribute(){},hasAttribute(){return false;},
  }));
  const warm = buffer.preload('list','next');
  const incoming = buffer.take('list','next');
  assert.ok(buffer.player);
  assert.equal(buffer.player,players[1]);
  buffer.discard();
  release();
  await warm;
  assert.deepEqual(await incoming,{src:'/stream'});
  assert.deepEqual(requests,[1]);
  assert.equal(buffer.player,players[1]);
});

test('a failed prefetch is not reused when a user starts the track later',async ()=>{
  const calls:number[]=[];
  const api={async prepare(_folder:string,_file:string,slot:number){
    calls.push(slot);
    return calls.length===1 ? {error:'limited'} : {src:'/verified'};
  }};
  const buffer=musicBuffer(api,()=>{},()=>({
    pause(){},load(){},removeAttribute(){},hasAttribute(){return false;},
  }));
  await buffer.preload('album','one');
  assert.deepEqual(await buffer.take('album','one'),{src:'/verified'});
  assert.deepEqual(calls,[1,1]);
});

test('media bridge validates CDN redirects and MIME, only forwarding byte ranges', async () => {
  const request = new Request('https://example.test/',{headers:{Range:'bytes=0-2',Cookie:'session=test'}});
  let calls=0;
  const valid = 'http://m1.music.126.net/test';
  const media = await streamMedia(valid, request, 'audio', async (url:string, init:RequestInit) => {
    assert.equal(url,'https://m1.music.126.net/test');
    assert.deepEqual([...new Headers(init.headers).keys()],['range']);
    assert.equal(init.credentials,'omit');
    return new Response('abc',{status:206, headers:{'content-range':'bytes 0-2/3','content-type':'audio/mpeg','set-cookie':'abc=42'}});
  });
  assert.equal(media.status,206);
  assert.equal(media.headers.get('content-range'),'bytes 0-2/3');
  assert.equal(media.headers.get('set-cookie'),null);
  assert.equal(await media.text(),'abc');
  for (const status of [401,403])
    assert.equal((await streamMedia(valid,request,'audio',async()=>new Response(null,{status}))).status,403);
  const bad = async () => { calls++; return Response.redirect('https://localhost/private'); };
  assert.equal((await streamMedia(valid,request,'audio',bad)).status,502);
  assert.equal((await streamMedia('https://music.126.net.host/path',request,'audio',bad)).status,502);
  assert.equal(calls,1);
  assert.equal((await streamMedia(valid,request,'cover',async () => new Response('<html>'))).status,502);
  const jpg = async () => new Response(null,{headers:{'content-type':'image/jpg'}});
  const cover = await streamMedia(valid,new Request(request.url,{method:'HEAD'}),'cover',jpg);
  assert.equal(cover.status,200);
  assert.equal(cover.headers.get('content-type'),'image/jpeg');
  assert.equal((await streamMedia(valid,request,'audio',jpg)).status,502);
});

test('NetEase partial imports preserve source order and do not insert missing batches as unavailable tracks',async()=>{
  const ids=Array.from({length:503},(_,i)=>({id:i+1}));
  const call=async(method:string,args:{ids:string})=>{
    if(method==='playlist_detail')return {playlist:{id:4,trackCount:504,trackIds:ids,tracks:[{id:1,name:'first'}]}};
    if(args.ids.startsWith('2,'))throw Object.assign(Error('timeout'),{code:'timeout'});
    return {songs:[{id:503,name:'last'},{id:4111,name:'foreign'},{id:502,name:'previous'}]};
  };
  const saved=await readAlbum('4',call,undefined,true);
  assert.deepEqual(saved.tracks.map((t:{file:string})=>t.file),['netease-song:1','netease-song:502','netease-song:503']);
  assert.equal('expected' in saved && saved.expected,504);
  await assert.rejects(readAlbum('4',call),/完整/);
  await assert.rejects(readAlbum('5',call,undefined,true),/完整/);
});

test('NetEase catches truncated IDs even if the catalog count also lags the details',async()=>{
  const tracks=[{id:1,name:'a'},{id:2,name:'b'}];
  const get=(trackIds:unknown[])=>async()=>({playlist:{id:3,trackCount:1,trackIds,tracks}});
  const one=await readAlbum('3',get([{id:1}]),undefined,true);
  assert.equal('expected' in one && one.expected,2);
  assert.equal(one.tracks.length,1);
  const fallback=await readAlbum('3',get([]),undefined,true);
  assert.equal('partial' in fallback && fallback.partial,true);
  assert.equal(fallback.tracks.length,2);
  await assert.rejects(readAlbum('3',get([{id:1}])),/完整/);
});
