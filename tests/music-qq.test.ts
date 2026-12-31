import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { qqAlbum, qqLibrary, qqPlaylistId } from '../desktop/music-qq.js';
import { qqApi } from '../desktop/qq-api.js';
import { onlineStream, streamMedia } from '../desktop/music-stream.js';
import { openMusicCache } from '../desktop/music-cache.js';
import { temporary } from './helpers.js';

const user={uid:'w12345678901234567890',name:'测试',cookie:{qm_keyst:'fixture-only'}};
const storage={
  isAsyncEncryptionAvailable:async()=>true,
  encryptStringAsync:async(value:string)=>Buffer.from(value).reverse(),
  decryptStringAsync:async(value:Buffer)=>({result:value.reverse().toString()}),
};
const noop=()=>{};
const song=(n:number)=>({mid:'Ab'+n,file:{media_mid:'Cd'+n},name:'标题'+n,singer:[{name:'歌手'}],album:{mid:'X'+n}});
const page=(rows:unknown[],count=rows.length)=>({dirinfo:{title:'歌单'},total_song_num:count,songlist:rows});
const response=(n:number)=>new Response('bytes',{status:n,headers:{'Content-Type':'audio/mpeg'}});

test('QQ share URLs restrict hosts and redirects, preserve numeric IDs and reject unrelated links',async()=>{
  for(const link of ['123','https://y.qq.com/n/ryqq/playlist/123','https://y.qq.com/n/yqq/playlist/123.html',
    '分享 https://i.y.qq.com/n2/m/share/details/taoge.html?foo=1&id=123，看看'])
    assert.equal(await qqPlaylistId(link),'123');
  const short='https://c.y.qq.com/base/fcgi-bin/u?__=abc';
  const to=(location:string)=>async()=>new Response(null,{status:302,headers:{location}});
  assert.equal(await qqPlaylistId(short,to('https://y.qq.com/n/ryqq/playlist/123')),'123');
  let attempts=0;
  await assert.rejects(qqPlaylistId(short,async()=>{attempts++;return to('https://localhost/path')()}));
  assert.equal(attempts,1);
  for(const bad of ['0','liked','../a','https://x.y.qq.com/n/ryqq/playlist/123','https://evil.y.qq.com/x',
    'https://x@y.qq.com/n/ryqq/playlist/1','https://y.qq.com/n/ryqq/songDetail/123','9999999999999999999'])
    await assert.rejects(qqPlaylistId(bad,async()=>assert.fail('unexpected fetch')));
});

test('QQ albums page by actual row count, preserve unavailable rows, reject changed or truncated responses',async()=>{
  const offsets:number[]=[];
  const album=await qqAlbum({page:async (_user:unknown,_id:string,offset:number)=>{
    offsets.push(offset);
    return page(Array.from({length:Math.min(27,1351-offset)},(_,i)=>offset+i===3?{}:song(offset+i)),1351);
  }},user,'9',noop);
  assert.equal(offsets.at(-1),1350);
  assert.equal(album.tracks.length,1351);
  assert.equal(album.tracks[3]?.blocked,true);
  assert.equal(album.tracks[4]?.file,'qq-song:Ab4');
  assert.equal(album.tracks.at(-1)?.mediaMid,'Cd1350');
  for (const broken of [{...page([song(0)],9),hasmore:0},page([],9),page([song(0)],9),page([song(2)],8)]) {
    let n=0;
    await assert.rejects(qqAlbum({page:async()=>n++?broken:page([song(0)],9)},user,'9',noop),/完整/);
  }
});

test('QQ discards the lookahead if a full first page is followed by a short page',async()=>{
  const offsets:number[]=[], progress:number[]=[];
  const api={page:async(_:unknown,_id:string,offset:number,size:number)=>{
    offsets.push(offset);
    if (offset===100) await new Promise(resolve=>setImmediate(resolve));
    const length=offset===100 ? 37 : Math.min(size,345-offset);
    return page(Array.from({length},(_,i)=>song(offset+i)),345);
  }};
  const album=await qqAlbum(api,user,'9',noop,undefined,(n:number)=>progress.push(n));
  assert.deepEqual(offsets,[0,100,200,137,237,337]);
  assert.deepEqual(progress,[100,137,237,337,345]);
  assert.deepEqual(album.tracks.map(t=>t.file),Array.from({length:345},(_,i)=>'qq-song:Ab'+i));
});

test('QQ only replaces a saved list after a consistent total, including a confirmed empty list',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  let detail:unknown=page([song(1),song(2),song(3)]);
  let calls=0, now=Date.now();
  const api={profile:async()=>({creator:{nick:user.name}}),page:async()=>{calls++;return detail;}};
  const options={directory:tmp.root,api,safeStorage:storage,changed:noop,now:()=>now,begin:()=>({poll:async()=>user})};
  const cloud=await qqLibrary(options);
  await cloud.poll((await cloud.startLogin()).serial);
  await cloud.add(['liked']);
  // Simulate a stale list before the refresh fails. A subsequent notification
  // must not start the same automatic refresh a second time.
  now+=3600000;
  for (detail of [
    {songlist:[]}, {songlist:[song(1)]}, {songlist:[],totalNum:''},
    {...page([song(2)]),dirinfo:{songnum:3}}, {...page([]),totalNum:1},
    {...page([song(1)]),hasmore:1}, {...page([song(1)],2),hasMore:false},
  ]) {
    assert.equal(await cloud.refreshSaved(),1);
    assert.equal(cloud.summaries()[0]?.refreshState,'failed');
    assert.equal((await (await qqLibrary({...options,now:Date.now})).listing('qq:liked'))?.tracks?.length,3);
  }
  const before=calls;
  await cloud.listing('qq:liked');
  assert.equal(calls,before);
  now=Date.now();
  detail={songlist:[song(2)],totalNum:'1',dirinfo:{songnum:1}};
  await cloud.refresh('qq:liked');
  assert.equal(cloud.summaries()[0]?.refreshState,undefined);
  assert.equal((await cloud.listing('qq:liked'))?.tracks?.length,1);
  detail=page([]);
  assert.equal(await cloud.refreshSaved(),0);
  assert.equal((await (await qqLibrary({...options,now:Date.now})).listing('qq:liked'))?.tracks?.length,0);
});

test('catalog payment metadata cannot turn an unavailable response into an entitlement error',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  const api={profile:async()=>({creator:{nick:user.name}}),page:async()=>page([{...song(1),pay:{pay_play:1}}]),
    play:async()=>({error:'unavailable'})};
  const cloud=await qqLibrary({directory:tmp.root,api,safeStorage:storage,changed:noop,begin:()=>({poll:async()=>user})});
  await cloud.poll((await cloud.startLogin()).serial);
  await cloud.add(['liked']);
  assert.deepEqual(await cloud.media('qq:liked','qq-song:Ab1','audio'),{error:'unavailable'});
});

test('QQ account cache, cancellation, limits and logout remain independent of NetEase',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  const other=await openMusicCache(tmp.root,'123');
  await other.add([{id:'1',name:'网易云',tracks:[{file:'netease-song:1',title:'A',artist:'B'}]}],noop);
  const cancel=new AbortController();
  let abort=false, expired=false, limited=false, calls=0;
  let current=user;
  const api={
    albums:async(_:unknown,owned:boolean)=>owned?{disslist:[{dirid:201,song_cnt:3},{tid:1,diss_name:'一',song_cnt:5}]}:
      {cdlist:[{dissid:2,dissname:'二'},{tid:1,dissname:'重复'}]},
    page:async()=>{
      if(abort)cancel.abort();
      if(expired)throw Object.assign(Error(),{code:'expired'});
      return page([song(1),song(2)]);
    },
    play:async (_:unknown,id:string,mediaId:string)=>{
      calls++;
      assert.deepEqual([id,mediaId],['Ab1','Cd1']);
      if(limited)throw Object.assign(Error(),{code:'limited'});
      return {url:'https://mock.stream.qqmusic.qq.com/song'};
    },
  };
  const options={directory:tmp.root,changed:noop,safeStorage:storage,api,
    begin:()=>({poll:async()=>current})};
  const music=await qqLibrary(options);
  const first=await music.startLogin();
  const second=await music.startLogin();
  assert.equal(await music.poll(first.serial),'expired');
  assert.equal(await music.poll(second.serial),'ok');
  assert.deepEqual((await music.library()).map((p:{id:string})=>p.id),['liked','1','2']);
  abort=true;
  await assert.rejects(music.add(['1'],cancel.signal),{name:'AbortError'});
  assert.deepEqual(music.summaries(),[]);
  abort=false;
  await music.add(['1','liked']);
  assert.ok(!music.find('netease:1'));
  assert.equal((await music.listing('qq:1'))?.tracks?.length,2);
  assert.ok(!JSON.stringify(await music.listing('qq:1')).includes('Cd1'));
  assert.ok(!readFileSync(join(tmp.root,'qq-session.bin'),'utf8').includes('fixture-only'));
  assert.equal((await music.media('qq:1','qq-song:Ab3','audio')).error,'unavailable');
  assert.equal(calls,0);
  limited=true;
  await assert.rejects(music.media('qq:1','qq-song:Ab1','audio'));
  assert.equal((await music.media('qq:1','qq-song:Ab1','audio')).error,'limited');
  assert.equal(calls,1);
  const restored=await qqLibrary(options);
  assert.ok(restored.status().signedIn);
  assert.equal(restored.summaries().length,2);
  expired=true;
  await assert.rejects(restored.refresh('qq:1'),/过期/);
  assert.ok(restored.status().expired);
  assert.equal((await restored.listing('qq:1'))?.tracks?.length,2);
  current={...user,uid:'q123'};
  await restored.poll((await restored.startLogin()).serial);
  assert.equal(restored.summaries().length,0);
  await restored.logout();
  assert.ok(!existsSync(join(tmp.root,'qq-session.bin')));
  assert.ok(existsSync(join(tmp.root,'netease','accounts','123','playlists.json')));
  await assert.rejects(openMusicCache(tmp.root,'../x','qq'));
});

test('QQ restores a missing nickname without replacing the session or interrupting imports',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  const original={...user,name:'QQ 音乐用户'};
  let profileCalls=0;
  let resolveProfile!:(value:{creator:{nick:string}})=>void;
  const profile=new Promise<{creator:{nick:string}}>(resolve=>{ resolveProfile=resolve; });
  const api={
    profile:async()=>{profileCalls++;return profile;},
    page:async()=>page([song(1)]),
  };
  const options={directory:tmp.root,safeStorage:storage,changed:noop,api,
    begin:()=>({poll:async()=>original})};
  const seed=await qqLibrary({...options,api:{profile:async()=>{throw Error('offline');}}});
  assert.equal(await seed.poll((await seed.startLogin()).serial),'ok');
  assert.ok(seed.status().signedIn);
  let resolveName!:()=>void;
  const changed=new Promise<void>(resolve=>{ resolveName=resolve; });
  const music=await qqLibrary({...options,accountChanged:(info:{name:string},switched:boolean)=>{
    if (info.name==='资料昵称' && !switched) resolveName();
  }});
  assert.equal(music.accountInfo().name,original.name);
  music.accountInfo();
  assert.equal(profileCalls,1);
  const adding=music.add(['liked']);
  resolveProfile({creator:{nick:'资料昵称'}});
  await changed;
  assert.equal(await adding,1);
  const restored=await qqLibrary(options);
  assert.deepEqual(restored.status(),{name:'资料昵称',signedIn:true,expired:false});
  assert.equal(restored.summaries().length,1);
  assert.equal(profileCalls,1);
});

test('QQ catalog updates only saved changes, full refresh includes links, isolates failures and keeps aliases',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  const calls:string[]=[];
  let busy=false, changed=false;
  const api={
    profile:async()=>({creator:{nick:user.name}}),
    albums:async(_:unknown,owned:boolean)=>owned?{disslist:[
      {dirid:201,song_cnt:2},{tid:1,diss_name:'歌单',song_cnt:1},{tid:9,diss_name:'未添加',song_cnt:3},
    ]}:{cdlist:[]},
    page:async(_:unknown,id:string)=>{
      calls.push(id);
      if(busy && id==='1')throw Error('temporarily offline');
      return page(id==='liked' && changed ? [song(1),song(2)] : [song(changed?3:1)]);
    },
  };
  const music=await qqLibrary({directory:tmp.root,changed:noop,safeStorage:storage,api,
    begin:()=>({poll:async()=>user})});
  await music.poll((await music.startLogin()).serial);
  await music.add(['liked','1','2']);
  await music.edit('qq:liked','别名');
  calls.length=0;
  changed=true;
  await music.library();
  await music.refresh('qq:liked');
  assert.deepEqual(calls,['liked']);
  assert.deepEqual(music.summaries().map((a:{count:number})=>a.count),[2,1,1]);
  assert.equal(music.summaries()[0]?.name,'别名');
  calls.length=0;
  busy=true;
  assert.equal(await music.refreshSaved(),1);
  assert.deepEqual(calls,['liked','1','2']);
  assert.equal((await music.listing('qq:1'))?.tracks?.[0].file,'qq-song:Ab1');
  assert.equal((await music.listing('qq:2'))?.tracks?.[0].file,'qq-song:Ab3');
  assert.ok(!music.find('qq:9'));
});

test('only account-authorized full QQ streams qualify; platform errors do not leak credentials',async()=>{
  let item:Record<string,unknown>={songmid:'Ab1',result:0,purl:'M500Cd1.mp3?ticket=mock'};
  const api=qqApi(async (url:string,init:RequestInit)=>{
    assert.equal(new URL(url).origin,'https://u.y.qq.com');
    assert.equal(init.redirect,'error');
    assert.equal(JSON.parse(String(init.body)).req_0.param.uin,user.uid.slice(1));
    return Response.json({code:0,req_0:{code:0,data:{midurlinfo:[item],sip:['https://bad.example/','https://mock.stream.qqmusic.qq.com/']}}});
  });
  assert.equal((await api.play(user,'Ab1','Cd1')).url,'https://mock.stream.qqmusic.qq.com/M500Cd1.mp3?ticket=mock');
  for (const [data,error] of [[{purl:'',result:104003},'unavailable'],[{purl:'M500a.mp3',trial:true},'trial'],
    [{purl:'',need_pay:'1'},'paid'],[{purl:'',need_buy:1},'purchase'],[{purl:'',need_vip:1},'vip'],
    [{purl:'https://evil.example/track'},'invalid'],[{purl:'M500a.mp3',songmid:'other'},'invalid'],
    [{purl:'C400a.m4a'},'invalid']] as const) {
    item=data;
    assert.equal((await api.play(user,'Ab1','Cd1')).error,error);
  }
  await assert.rejects(qqApi(async()=>{throw Error('fixture-only')}).profile(user),(e:Error)=>!e.message.includes('fixture-only'));
  await assert.rejects(qqApi(async()=>new Response(null,{status:403})).play(user,'Ab1','Cd1'),{code:'denied'});
});

test('QQ streaming rechecks redirected hosts and only forwards range requests without login state',async()=>{
  const req=new Request('https://app.local/',{headers:{Range:'bytes=5-',Cookie:'never',Authorization:'never'}});
  const ok='https://mock.stream.qqmusic.qq.com/t';
  let calls=0;
  const answer=await streamMedia(ok,req,'audio',async (_:string,args:RequestInit)=>{
    calls++;
    assert.equal(args.credentials,'omit');
    assert.deepEqual([...new Headers(args.headers)],[['range','bytes=5-']]);
    return response(206);
  },'qq');
  assert.equal(answer.status,206);
  const denied=await streamMedia(ok,req,'audio',async()=>{calls++;return Response.redirect('https://evil.example/x')},'qq');
  assert.equal(denied.status,502);
  assert.equal(calls,2);
  const primary=await streamMedia('http://aqqmusic.tc.qq.com/t',req,'audio',async(url:string)=>{
    assert.equal(url,'https://aqqmusic.tc.qq.com/t');
    return response(206);
  },'qq');
  assert.equal(primary.status,206);
  for(const url of ['https://other.tc.qq.com/t','https://aqqmusic.tc.qq.com.example/t','https://music.163.com/','https://y.gtimg.cn/music/photo_new/x','https://example.org'])
    assert.equal((await streamMedia(url,req,'audio',async()=>assert.fail(), 'qq')).status,502);
});

const primary='https://aqqmusic.tc.qq.com/M500file.mp3';
const backup='https://test.stream.qqmusic.qq.com/M500file.mp3';
const playTicket=()=>({source:'qq',url:primary,backup,controller:new AbortController()});
const rangeRequest=(start=0)=>new Request('https://app.local/track',{headers:{Range:'bytes='+start+'-'}});
function fragment(data:ConstructorParameters<typeof Response>[0], start=0, total=2000) {
  return new Response(data,{status:206,headers:{'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8',
    'Content-Range':'bytes '+start+'-'+(total-1)+'/'+total,'Accept-Ranges':'bytes'}});
}

test('QQ recognises split MPEG or ID3 headers without changing the streamed bytes and validates subsequent seeks',async()=>{
  for (const prefix of [[255,251,144,0],[73,68,51,4,0,0,0,0,0,6]]) {
    const bytes=Uint8Array.from([...prefix,...Array(24).fill(0)]);
    const ticket=playTicket();
    const reply=await onlineStream(ticket,rangeRequest(),async()=>fragment(new ReadableStream({
      start(c){c.enqueue(bytes.slice(0,1));c.enqueue(bytes.slice(1,5));c.enqueue(bytes.slice(5));c.close();}
    })));
    assert.equal(reply.status,206);
    assert.equal(reply.headers.get('content-type'),'audio/mpeg');
    assert.equal(reply.headers.get('content-range'),'bytes 0-1999/2000');
    assert.deepEqual(new Uint8Array(await reply.arrayBuffer()),bytes);
    const seek=await onlineStream(ticket,rangeRequest(120),async()=>fragment('continuation',120));
    assert.equal(seek.status,206);
    assert.equal(await seek.text(),'continuation');
    for (const [start,total] of [[120,4000],[119,2000]]) {
      assert.equal((await onlineStream(ticket,rangeRequest(120),async()=>fragment('bad',start,total))).status,415);
    }
    assert.equal((await onlineStream(playTicket(),rangeRequest(120),async()=>fragment('not verified',120))).status,415);
  }
});

test('QQ never forwards error documents or accepts mislabeled payloads from unrelated sources',async()=>{
  for(const invalid of ['error=401','<html>error page</html>','{"code":403}', 'ID3not-a-real-tag',new Uint8Array([255,255,255,255])]){
    assert.equal((await onlineStream(playTicket(),rangeRequest(),async()=>fragment(invalid))).status,415);
  }
  const fake=()=>fragment(new Uint8Array([255,251,144,0,0,0,0,0,0,0]));
  assert.equal((await streamMedia(primary,rangeRequest(),'audio',async()=>fragment('<html>error</html>'),'qq')).status,415);
  assert.ok(!(await streamMedia('https://m.music.126.net/M500file.mp3',rangeRequest(),'audio',fake)).ok);
  assert.ok(!(await streamMedia(primary,rangeRequest(),'cover',fake,'qq')).ok);
  assert.ok(!(await streamMedia(primary.replace('M500file.mp3','denied.html'),rangeRequest(),'audio',fake,'qq')).ok);
  assert.ok(!(await streamMedia(primary,new Request('https://app.local/',{method:'HEAD'}),'audio',fake,'qq')).ok);
});

test('QQ changes CDN once per range on rejection or stalls, preserves the range and sticks to the successful endpoint',async()=>{
  for (const failure of ['denied','network','timeout','silent','invalid','missing']) {
    const ticket=playTicket();
    const calls:string[]=[];
    const fetchMedia=async (url:string,options:RequestInit)=>{
      calls.push(url);
      assert.equal(new Headers(options.headers).get('range'),'bytes=0-');
      assert.equal(options.credentials,'omit');
      if(url===backup)return response(206);
      if(failure==='denied')return new Response(null,{status:401});
      if(failure==='missing')return new Response(null,{status:404});
      if(failure==='invalid')return fragment('status=503');
      if(failure==='network')throw Error('offline');
      if(failure==='silent')return new Response(new ReadableStream(),{headers:{'content-type':'audio/mpeg'}});
      return new Promise<Response>((_,reject)=>options.signal!.addEventListener('abort',()=>reject(Error('timeout')),{once:true}));
    };
    const result=await onlineStream(ticket,rangeRequest(),fetchMedia,35);
    assert.equal(await result.text(),'bytes');
    assert.deepEqual(calls,[primary,backup]);
    assert.equal(ticket.url,backup);
    assert.equal((await onlineStream(ticket,rangeRequest(),fetchMedia,35)).status,206);
    assert.deepEqual(calls,[primary,backup,backup]);
  }
});

test('QQ cancellation and rate limits never trigger an alternate request and startup deadlines never cut off playback',async()=>{
  for (const halt of ['switch','cancel','limited']) {
    const ticket=playTicket(), cancel=new AbortController();
    let calls=0;
    const task=onlineStream(ticket,new Request('https://app.local/',{signal:cancel.signal}),async()=>{
      calls++;
      if (halt==='limited')return new Response(null,{status:429});
      return new Response(new ReadableStream(),{headers:{'content-type':'audio/mpeg'}});
    },100);
    if(halt==='limited')assert.equal((await task).status,429);
    else {
      await new Promise(done=>setImmediate(done));
      (halt==='switch'?ticket.controller:cancel).abort();
      await assert.rejects(task,{name:'AbortError'});
    }
    assert.equal(calls,1);
  }
  const timed=await onlineStream(playTicket(),rangeRequest(),async()=>fragment(new ReadableStream()),30);
  assert.equal(timed.status,504);
  let interrupted=false;
  const running=await onlineStream(playTicket(),rangeRequest(),async (_:string,opts:RequestInit)=>{
    opts.signal!.addEventListener('abort',()=>{interrupted=true;});
    return new Response(new ReadableStream({start(c){
      c.enqueue(Uint8Array.of(1));
      setTimeout(()=>{c.enqueue(Uint8Array.of(2));c.close();},70);
    }}),{headers:{'content-type':'audio/mpeg'}});
  },30);
  assert.deepEqual(new Uint8Array(await running.arrayBuffer()),Uint8Array.of(1,2));
  assert.equal(interrupted,false);
});

test('partial QQ imports survive restart, remain playable and only a full refresh replaces them',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  let reads=0, full=false;
  const api={profile:async()=>({creator:{nick:user.name}}),play:async()=>({url:'ok'}),
    page:async(_:unknown,id:string,offset:number)=>{
      reads++;
      if (id==='2') return page([]);
      if (id==='3') return page([song(9)]);
      if (full) return page([song(1),song(2),song(3)]);
      if (offset) throw Object.assign(Error('timeout'),{code:'timeout'});
      return page([song(1),song(2)],3);
    }};
  const open=()=>qqLibrary({directory:tmp.root,safeStorage:storage,changed:noop,api,begin:()=>({poll:async()=>user})});
  let cloud=await open();
  await cloud.poll((await cloud.startLogin()).serial);
  const done:string[]=[];
  const added=await cloud.add(['1','2','3'],undefined,(id:string,state:string)=>{
    if (state!=='loading') done.push(id+':'+state);
  });
  assert.equal(added,2);
  assert.deepEqual(done.sort(),['1:partial','2:empty','3:saved']);
  await cloud.edit('qq:1','我的别名');
  cloud=await open();
  const before=reads;
  assert.equal(cloud.find('qq:1').expected,3);
  assert.equal(cloud.find('qq:1').partial,true);
  assert.equal((await cloud.listing('qq:1'))?.tracks?.length,2);
  assert.equal((await cloud.media('qq:1','qq-song:Ab1','audio')).url,'ok');
  await cloud.refreshSaved([{id:'1',name:'歌单',count:3}]);
  assert.equal(reads,before,'partial playlists wait for a manual refresh');
  await assert.rejects(cloud.refresh('qq:1'));
  assert.equal(cloud.find('qq:1').count,2);
  assert.equal(cloud.find('qq:1').partial,true);
  full=true;
  assert.equal(await cloud.refreshSaved(),0);
  cloud=await open();
  assert.equal(cloud.find('qq:1').count,3);
  assert.equal(cloud.find('qq:1').alias,'我的别名');
  assert.equal(cloud.find('qq:1').partial,undefined);
  assert.equal(cloud.find('qq:1').expected,undefined);
});

test('cancellation and access denial cannot publish a partial QQ album',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  const ctrl=new AbortController();
  const api={page:async(_:unknown,id:string,offset:number)=>{
    if (id==='3') return {...page([song(1)]),dirinfo:{disstid:4}};
    if (!offset) return page([song(1)],3);
    if (id==='1') ctrl.abort();
    throw Object.assign(Error('denied'),{code:'denied'});
  }};
  const cloud=await qqLibrary({directory:tmp.root,safeStorage:storage,changed:noop,api,begin:()=>({poll:async()=>user})});
  await cloud.poll((await cloud.startLogin()).serial);
  await assert.rejects(cloud.add(['1'],ctrl.signal),{name:'AbortError'});
  await assert.rejects(cloud.add(['2']),{code:'denied'});
  await assert.rejects(cloud.add(['3']),/完整/);
  assert.deepEqual(cloud.summaries(),[]);
});
