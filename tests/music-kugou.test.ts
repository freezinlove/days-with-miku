import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { temporary } from './helpers.js';
import { kugouApi } from '../desktop/kugou-api.js';
import { kugouAlbum, kugouLibrary, kugouPlaylistId } from '../desktop/music-kugou.js';
import { onlineStream, streamMedia } from '../desktop/music-stream.js';
import { validAccount, validPlaylist } from '../desktop/music-cache.js';

const id = 'collection_3_123_2_0', key = 'kugou:'+id;
const hash = 'abcdef0123456789'.repeat(2);
const user = {uid:'123',name:'测试',cookie:{token:'mock-token',mid:'98765'}};
const storage = {
  isAsyncEncryptionAvailable:async()=>true,
  encryptStringAsync:async(text:string)=>Buffer.from(text).reverse(),
  decryptStringAsync:async(bytes:Buffer)=>({result:bytes.reverse().toString()}),
};
const noop=()=>{};
const song=(i:number)=>({name:'乐队 - 曲目 '+i,hash:i.toString(16).padStart(32,'a'),fileid:i});
const page=(offset:number, songs:unknown[], count:number)=>({begin_idx:offset,count,songs,
  list_info:offset ? {} : {global_collection_id:id,name:'原名',list_ver:9,count}});
const ok=(data:unknown)=>Response.json({status:1,error_code:0,data});

test('KuGou QR approval keeps the original device, credentials stay in the account partition',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  let mid='',state=1;
  const request=async(raw:string,options:RequestInit)=>{
    const url=new URL(raw);
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.match(url.searchParams.get('signature')!,/^[a-f0-9]{32}$/);
    if (url.hostname==='login-user.kugou.com') {
      assert.equal(url.searchParams.has('token'),false);
      if (url.pathname==='/v2/qrcode') {
        mid=url.searchParams.get('mid')!;
        return ok({qrcode:'0123456789abcdef',qrcode_img:'data:image/png;base64,AAAA'});
      }
      assert.equal(url.searchParams.get('mid'),mid);
      return ok({status:state,userid:123,token:'mock-token',nickname:'测试'});
    }
    assert.equal(url.hostname,'gateway.kugou.com');
    assert.equal(url.searchParams.get('token'),'mock-token');
    assert.equal(url.searchParams.get('mid'),mid);
    if (url.pathname==='/v7/get_all_list') {
      assert.equal(JSON.parse(String(options.body)).userid,123);
      return ok({list_count:2,info:[{global_collection_id:'collection_3_4_1_0',name:'别人的',count:8,list_create_userid:4},
        {global_collection_id:id,is_def:2,name:'默认收藏',count:1,list_create_userid:123}]});
    }
    return ok(page(0,[song(1)],1));
  };
  const open=()=>kugouLibrary({directory:tmp.root,safeStorage:storage,changed:noop,request});
  let cloud=await open();
  const old=await cloud.startLogin();
  const qr=await cloud.startLogin();
  assert.equal(await cloud.poll(old.serial),'expired');
  assert.equal(await cloud.poll(qr.serial),'waiting');
  state=2;
  assert.equal(await cloud.poll(qr.serial),'confirm');
  state=4;
  assert.equal(await cloud.poll(qr.serial),'ok');
  assert.match(mid,/^\d+$/);
  cloud=await open();
  const items=await cloud.library();
  assert.deepEqual(items.map(i=>[i.name,i.owned]),[['我喜欢',true],['别人的',false]]);
  assert.equal(await cloud.add([id,id]),1);
  assert.equal(await cloud.add(id),0);
  assert.doesNotMatch(JSON.stringify([cloud.status(),items,await cloud.listing(key),qr]),/mock-token|https:/);
  const file=join(tmp.root,'kugou-session.bin');
  assert.equal(readFileSync(file).includes('mock-token'),false);
  await cloud.logout();
  assert.equal(existsSync(file),false);
  assert.equal(existsSync(join(tmp.root,'kugou','accounts','123')),false);
  assert.ok(!validAccount('kugou','../123') && !validAccount('kugou','9007199254740993'));
  assert.ok(!validPlaylist('kugou','123') && !validPlaylist('kugou',id+'/x') && !validPlaylist('netease',id));
});

test('KuGou paging preserves original order, duplicate hashes and unavailable rows without a fixed page limit',async()=>{
  const rows=[{...song(1),hash:hash.toUpperCase(),mixsongid:10,albuminfo:{id:9},cover:'https://imge.kugou.com/{size}/c'},
    {name:'缺失'}, {...song(3),audio_info:{hash_128:hash},singerinfo:[{name:'甲'},{name:'乙'}]}];
  const offsets:number[]=[];
  const api={page:async (_:unknown,_id:string,offset:number,size:number)=>{
    offsets.push(offset);
    if (size===1) return page(0,rows.slice(0,1),3);
    return page(offset,offset ? rows.slice(2) : rows.slice(0,2),3);
  }};
  const album=await kugouAlbum(api,user,id,noop);
  assert.deepEqual(offsets,[0,2,0]);
  assert.deepEqual(album.tracks.map(t=>t.file),['kugou-song:'+hash,'kugou-song:missing-1','kugou-song:'+hash+'-1']);
  const first=album.tracks[0]!;
  assert.deepEqual([first.title,first.artist,first.cover,first.audioId,first.albumId],['曲目 1','乐队','https://imge.kugou.com/400/c','10','9']);
  assert.equal(album.tracks[1]?.blocked,true);
  assert.equal(album.tracks[2]?.artist,'甲 / 乙');
  const large=await kugouAlbum({page:async(_:unknown,_id:string,n:number)=>page(n,[song(n)],25)},user,id,noop);
  assert.equal(large.tracks.length,25);
});

test('KuGou preserves shielded entries in a batch without requesting audio for them',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  const counts=[2,5,166,111];
  const ids=counts.map(n=>'collection_3_456_'+n+'_0');
  const api={
    begin:()=>({poll:async()=>user}),
    page:async(_:unknown,albumId:string)=>{
      const n=counts[ids.indexOf(albumId)]!;
      const songs=Array.from({length:n},(_,i)=>i===7 || i===87 ? {fileid:i+1,shield:1} : song(i+1));
      return {count:n,songs,list_info:{global_collection_id:albumId,count:n,name:'测试'}};
    },
    play:async()=>assert.fail('shielded rows must not request audio'),
  };
  const open=()=>kugouLibrary({directory:tmp.root,safeStorage:storage,changed:noop,api});
  const cloud=await open();
  await cloud.poll((await cloud.startLogin()).serial);
  assert.equal(await cloud.add(ids),4);
  const saved=await open();
  assert.deepEqual(saved.summaries().map((a:{count:number})=>a.count),counts);
  const folder='kugou:'+ids[2];
  const tracks=(await saved.listing(folder))!.tracks!;
  assert.equal(tracks.length,166);
  assert.equal(tracks[87].blocked,true);
  assert.equal(tracks[87].title,'歌曲暂不可用');
  assert.equal(tracks[88].title,'曲目 89');
  assert.deepEqual(await saved.media(folder,tracks[87].file,'audio'),{error:'unavailable'});
});

test('KuGou reads a single page once and only rechecks a multi-page list missing a version',async()=>{
  const calls:number[][]=[];
  let pages:unknown[]=[];
  const api={page:async (_:unknown,_id:string,offset:number,size:number)=>{
    calls.push([offset,size]);
    return pages.shift();
  }};
  pages=[page(0,[song(1)],1)];
  await kugouAlbum(api,user,id,noop);
  assert.deepEqual(calls.splice(0),[[0,300]]);
  const first=page(0,[song(1),song(2)],4);
  const last=page(2,[song(3),song(4)],4);
  pages=[first,{...last,list_info:{list_ver:9}}];
  await kugouAlbum(api,user,id,noop);
  assert.deepEqual(calls.splice(0),[[0,300],[2,300]]);
  pages=[first,last,page(0,[song(1)],4)];
  await kugouAlbum(api,user,id,noop);
  assert.deepEqual(calls.splice(0),[[0,300],[2,300],[0,1]]);
});

test('KuGou merges out-of-order pages by offset and checks the version before committing',async()=>{
  const arrivals:number[]=[], progress:number[]=[];
  let changed=false;
  const api={page:async(_:unknown,_id:string,offset:number,size:number)=>{
    if (offset===300) await new Promise(resolve=>setImmediate(resolve));
    arrivals.push(offset);
    const rows=Array.from({length:Math.min(size,723-offset)},(_,i)=>song(offset+i+1));
    return {...page(offset,rows,723),...(offset ? {list_info:{list_ver:changed && offset===600?10:9}} : {})};
  }};
  const album=await kugouAlbum(api,user,id,noop,undefined,(n:number)=>progress.push(n));
  assert.deepEqual(arrivals,[0,600,300]);
  assert.deepEqual(progress,[300,600,723]);
  assert.deepEqual(album.tracks.map(t=>t.title),Array.from({length:723},(_,i)=>'曲目 '+(i+1)));
  changed=true;
  await assert.rejects(kugouAlbum(api,user,id,noop),/完整/);
});

test('KuGou keeps the last complete tracks on overlaps, corrupt rows or a changed catalog version',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  let pages:unknown[]=[];
  const api={begin:()=>({poll:async()=>user}),page:async()=>pages.shift()};
  const open=()=>kugouLibrary({directory:tmp.root,safeStorage:storage,changed:noop,api});
  const cloud=await open();
  await cloud.poll((await cloud.startLogin()).serial);
  pages=[page(0,[1,2,3,4].map(song),4)];
  await cloud.add([id]);
  const first=page(0,[song(1),song(2)],4), last=page(2,[song(3),song(4)],4);
  const verify=page(0,[song(1)],4);
  for (pages of [
    [first,page(2,[song(2),song(3)],4),verify],
    [page(0,[null,null,null,null],4)], [page(0,[song(1),{},song(3),song(4)],4)],
    [page(0,[{fileid:1,shield:0}],1)], [page(0,[{shield:1}],1)],
    [page(0,[song(1),{fileid:1,shield:1}],2)],
    [first,last,{...verify,list_info:{...verify.list_info,list_ver:10}}],
    [first,last,page(0,[song(1)],5)],
    [first,last,page(0,[song(3)],4)],
    [first,last,{...verify,list_info:{...verify.list_info,list_ver:undefined}}],
  ]) {
    await assert.rejects(cloud.refresh(key),/完整/);
    const saved=await (await open()).listing(key);
    assert.deepEqual(saved?.tracks?.map((t:{title:string})=>t.title),['曲目 1','曲目 2','曲目 3','曲目 4']);
  }
});

test('KuGou rejects a partially overlapping or incomplete account catalog before publishing it',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  const row=(i:number)=>({global_collection_id:'collection_3_123_'+i+'_0',count:1,name:'歌单 '+i});
  let pages:unknown[]=[];
  const api={begin:()=>({poll:async()=>user}),albums:async()=>pages.shift()};
  const cloud=await kugouLibrary({directory:tmp.root,safeStorage:storage,changed:noop,api});
  await cloud.poll((await cloud.startLogin()).serial);
  for(const info of [[row(2),row(3)],[{},row(4)],[],[row(3),row(4),row(5)]]) {
    pages=[{list_count:4,info:[row(1),row(2)]},{list_count:4,info}];
    await assert.rejects(cloud.library(),/完整/);
  }
});

test('KuGou catalog follows explicit totals, rejects stalled pages and keeps saved songs on expiry',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  let repeat=false;
  const api={
    begin:()=>({poll:async()=>user}),
    albums:async(_:unknown,n:number)=>({list_count:2,info:[{
      global_collection_id:n===1 || repeat ? id : 'collection_3_456_1_0',
      name:'歌单 '+n,list_create_userid:n===1 ? 123 : 456,count:1,
    }]}),
    page:async()=>page(0,[song(1)],1),
    play:async()=>{throw Object.assign(Error('过期'),{code:'expired'});},
  };
  const open=()=>kugouLibrary({directory:tmp.root,safeStorage:storage,changed:noop,api});
  const cloud=await open();
  await cloud.poll((await cloud.startLogin()).serial);
  assert.deepEqual((await cloud.library()).map(row=>row.owned),[true,false]);
  repeat=true;
  await assert.rejects(cloud.library(),/完整/);
  await cloud.add([id]);
  const file=(await cloud.listing(key))!.tracks![0]!.file;
  await assert.rejects(cloud.media(key,file,'audio'),/过期/);
  const restored=await open();
  assert.equal(restored.status().expired,true);
  assert.equal((await restored.listing(key))?.tracks?.length,1);
  assert.deepEqual(await restored.media(key,file,'audio'),{error:'expired'});
});

test('cancelled playback cannot expire a session during storage or apply a late rate limit',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  let controller=new AbortController();
  const safeStorage={...storage,async encryptStringAsync(text:string){
    if (!JSON.parse(text).cookie) controller.abort();
    return storage.encryptStringAsync(text);
  }};
  let calls=0;
  const api={begin:()=>({poll:async()=>user}),page:async()=>page(0,[song(1)],1),
    async play(){
      if (++calls===1) throw Object.assign(Error('expired'),{code:'expired'});
      if (calls===2) {
        controller.abort();
        throw Object.assign(Error('limited'),{code:'limited'});
      }
      return {url:'fixture'};
    }};
  const open=()=>kugouLibrary({directory:tmp.root,safeStorage,changed:noop,api});
  const cloud=await open();
  await cloud.poll((await cloud.startLogin()).serial);
  await cloud.add([id]);
  const file=(await cloud.listing(key))!.tracks![0]!.file;
  for (let i=0;i<2;i++) {
    controller=new AbortController();
    await assert.rejects(cloud.media(key,file,'audio',controller.signal),{name:'AbortError'});
    assert.ok(cloud.status().signedIn && (await open()).status().signedIn);
  }
  assert.deepEqual(await cloud.media(key,file,'audio'),{url:'fixture'});
});

test('KuGou failures, moving pages and cancelled imports never commit a partial playlist',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  let pages:unknown[]=[];
  const api={begin:()=>({poll:async()=>user}),page:async()=>pages.shift()};
  const open=()=>kugouLibrary({directory:tmp.root,safeStorage:storage,changed:noop,api});
  const cloud=await open();
  await cloud.poll((await cloud.startLogin()).serial);
  const controller=new AbortController();
  pages=[page(0,[song(1)],1)];
  const adding=cloud.add([id],controller.signal);
  controller.abort();
  await assert.rejects(adding,{name:'AbortError'});
  assert.deepEqual((await open()).summaries(),[]);
  pages=[page(0,[song(1)],1)];
  await cloud.add([id]);
  await cloud.edit(key,'别名');
  for(const broken of [page(1,[],2),page(1,[song(1)],2),page(0,[song(2)],2),page(1,[song(2)],3),
    {...page(1,[song(2)],2),list_info:{list_ver:10}},{...page(1,[song(2)],2),count:undefined}]) {
    pages=[page(0,[song(1)],2),broken];
    await assert.rejects(cloud.refresh(key),/完整/);
    const restored=await open();
    assert.equal((await restored.listing(key))?.tracks?.length,1);
    assert.equal(restored.summaries()[0]?.name,'别名');
  }
  pages=[page(0,[],0)];
  await cloud.refresh(key);
  assert.equal((await cloud.listing(key))?.tracks?.length,0);
});

test('KuGou shares only accept confirmed collection IDs and never follow unrelated redirects',async()=>{
  const noFetch=async()=>assert.fail('unexpected request');
  for(const text of [id,'分享 https://www.kugou.com/songlist/'+id+'/',
    'https://activity.kugou.com/page/v-3023b6a0/index.html?global_specialid='+id])
    assert.equal(await kugouPlaylistId(text,noFetch),id);
  for (const bad of ['123','https://not.kugou.com/songlist/'+id,'https://www.kugou.com:9999/songlist/'+id,
    'https://u@www.kugou.com/songlist/'+id,'https://www.kugou.com/song/'+id])
    await assert.rejects(kugouPlaylistId(bad,noFetch),/收藏/);
  let calls=0;
  await assert.rejects(kugouPlaylistId('https://t1.kugou.com/test',async (_:string,init:RequestInit)=>{
    calls++;
    assert.equal(init.credentials,'omit');
    assert.equal(init.redirect,'manual');
    return Response.redirect('https://localhost/');
  }),/收藏/);
  assert.equal(calls,1);
  const share='https://www.kugou.com/songlist/gcid_abc/';
  const mobile=(gid:string,slug='gcid_abc')=>async()=>new Response('<script>window.$output = '+
    JSON.stringify({encode_gic:slug,info:{listinfo:{global_collection_id:gid}}})+';</script>');
  await assert.rejects(kugouPlaylistId(share,mobile('')),/收藏/);
  await assert.rejects(kugouPlaylistId(share,mobile(id,'gcid_def')),/收藏/);
  assert.equal(await kugouPlaylistId(share,mobile(id)),id);
});

test('KuGou allows a cold connection to finish after six seconds without double fetching',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const url='https://fsandroid.tx.kugou.com/a',backup='https://fsmobile.kugou.com/b';
  const ticket={url,backup,controller:new AbortController(),source:'kugou'};
  const calls:string[]=[];
  const result=onlineStream(ticket,new Request('https://app.local/'),(raw:string,init:RequestInit)=>{
    calls.push(raw);
    return new Promise<Response>((resolve,reject)=>{
      init.signal!.addEventListener('abort',()=>reject(init.signal!.reason),{once:true});
      setTimeout(()=>resolve(new Response('ok',{headers:{'Content-Type':'audio/mpeg'}})),6519);
    });
  });
  t.mock.timers.tick(6519);
  await new Promise(done=>setImmediate(done));
  assert.deepEqual(calls,[url]);
  assert.equal(await (await result).text(),'ok');
});

test('KuGou gives the backup time for its first byte and cancels the stalled primary',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const url='https://fsandroid.tx.kugou.com/a',backup='https://fsmobile.kugou.com/b';
  const ticket={url,backup,controller:new AbortController(),source:'kugou'};
  const calls:string[]=[];
  let elapsed=0;
  t.mock.method(performance,'now',()=>elapsed);
  const result=onlineStream(ticket,new Request('https://app.local/'),async(raw:string,init:RequestInit)=>{
    calls.push(raw);
    return new Response(new ReadableStream({start(c){
      if (raw===backup) setTimeout(()=>{c.enqueue(Uint8Array.of(1));c.close();},6049);
      else init.signal!.addEventListener('abort',()=>c.error(init.signal!.reason),{once:true});
    }}),{headers:{'Content-Type':'audio/mpeg'}});
  });
  await new Promise(done=>setImmediate(done));
  elapsed=10000;
  t.mock.timers.tick(elapsed);
  await new Promise(done=>setImmediate(done));
  assert.deepEqual(calls,[url,backup]);
  t.mock.timers.tick(6049);
  assert.equal((await result).status,200);
  assert.equal(ticket.url,backup);
});

test('KuGou distinguishes account, network and playback errors, restricts media hosts and retries authorized backup only',async()=>{
  const primary='https://fsandroid.tx.kugou.com/ok',backup='https://fsmobile.kugou.com/next';
  const play=(body:unknown)=>kugouApi(async(raw:string)=>{
    assert.equal(new URL(raw).searchParams.get('IsFreePart'),'0');
    return Response.json(body);
  }).play(user,hash,{});
  for (const code of [20018,429]) await assert.rejects(play({status:0,error_code:code}),{code:code===429?'limited':'expired'});
  assert.deepEqual(await play({status:1,url:[primary],is_free_part:1}),{error:'trial'});
  assert.deepEqual(await play({status:2}),{error:'unavailable'});
  assert.deepEqual(await play({status:2,priv_status:0,privilege:10}),{error:'restricted'});
  assert.deepEqual(await play({status:2,priv_status:0,need_vip:1}),{error:'vip'});
  assert.deepEqual(await play({status:2,need_buy:true}),{error:'purchase'});
  assert.deepEqual(await play({status:1,privilege:10,url:[primary]}),{url:primary});
  for (const bad of [null,{},{status:0,error_code:500},{status:1,url:[]},{status:1,hash:'bad',url:[primary]},
    {status:1,url:['https://fs.test.kugou.com.evil.net/x']},{status:1,error_code:'bad',url:[primary]}])
    assert.deepEqual(await play(bad),{error:'invalid'});
  const malformed=kugouApi(async()=>new Response('<html>unexpected</html>'));
  assert.deepEqual(await malformed.play(user,hash,{}),{error:'invalid'});
  assert.deepEqual(await play({status:1,url:[primary],backupUrl:[backup]}),{url:primary,backup});
  assert.deepEqual(await play({status:1,url:[primary.replace('https:','http:')],backupUrl:[backup.replace('https:','http:')]}),{url:primary,backup});
  for (const host of ['fsandroid.tx.kugou.com.evil.org','fsmobile.kugou.com.evil.org','other.kugou.com'])
    assert.deepEqual(await play({status:1,url:['https://'+host+'/x']}),{error:'invalid'});
  const ticket={url:primary,backup,controller:new AbortController(),source:'kugou'};
  const req=new Request('https://app.local/',{headers:{Cookie:'private',Range:'bytes=5-'}});
  const res=await onlineStream(ticket,req,async (url:string,options:RequestInit)=>{
    assert.equal(new Headers(options.headers).get('cookie'),null);
    assert.equal(new Headers(options.headers).get('range'),'bytes=5-');
    return url===primary ? Response.redirect('https://example.org/') : new Response('ok',{headers:{'Content-Type':'audio/mpeg'}});
  });
  assert.equal(ticket.url,backup);
  assert.equal(await res.text(),'ok');
  assert.equal((await streamMedia(primary,req,'cover',async()=>assert.fail(),'kugou')).status,502);
  const offline=kugouApi(async()=>{throw Error('https://private.example/?token=mock-token')});
  await assert.rejects(offline.albums(user,1,100),e=>e instanceof Error && !/mock-token/.test(e.message));
});

test('KuGou first import keeps good rows, avoids overlapping entries and refuses foreign pages',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  let pages:unknown[]=[];
  const api={begin:()=>({poll:async()=>user}),page:async()=>pages.shift()};
  const cloud=await kugouLibrary({directory:tmp.root,safeStorage:storage,changed:noop,api});
  await cloud.poll((await cloud.startLogin()).serial);
  const first=page(0,[song(1),{},song(3)],6);
  const foreign={...first,list_info:{...first.list_info,global_collection_id:'collection_3_321_1_0'}};
  pages=[foreign];
  await assert.rejects(cloud.add(id),/完整/);
  pages=[first,page(3,[song(3),song(4),song(5)],6),page(0,[song(1)],6)];
  assert.equal(await cloud.add(id),1);
  assert.equal(cloud.find(key).expected,6);
  assert.deepEqual((await cloud.listing(key))?.tracks?.map((r:{title:string})=>r.title),['曲目 1','曲目 3','曲目 4','曲目 5']);
  await cloud.edit(key);
  pages=[{...first,list_info:{...first.list_info,count:7}}];
  assert.equal(await cloud.add(id),1);
  assert.equal(cloud.find(key).count,2);
  assert.equal(cloud.find(key).partial,true);
  await cloud.edit(key);
  pages=[first,{...page(3,[song(6)],6),list_info:{list_ver:10}}];
  await cloud.add(id);
  assert.equal(cloud.find(key).count,2,'do not mix two playlist revisions');
});
