import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { temporary } from './helpers.js';
import { neteaseLibrary, playlistId, readAlbum } from '../desktop/music-netease.js';
import { streamMedia } from '../desktop/music-stream.js';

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
  const sizes:number[] = [];
  const album = await readAlbum('2', async (method:string, args:{ids:string}) => {
    if (method === 'playlist_detail') return { playlist:{ id:2, name:'test', trackCount:ids.length,
      trackIds:ids, tracks:[{ id:1, name:'first', ar:[{name:'artist'}] }] } };
    assert.equal(method, 'song_detail');
    const batch = args.ids.split(',');
    sizes.push(batch.length);
    return { songs:batch.reverse().filter(id => id !== '503').map(id => ({id, name:'title' + id})) };
  });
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
  let pollCount = 0, streamCalls = 0, authExpired = false;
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
  const open = () => neteaseLibrary({directory:tmp.root, safeStorage:storage, changed() {},api});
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
  cloud.edit('netease:1','custom');
  await cloud.refresh('netease:1');
  cloud = await open();
  assert.equal(cloud.status().signedIn,true);
  assert.equal(cloud.summaries()[0]?.name,'custom');
  const listed = cloud.listing('netease:1');
  assert.doesNotMatch(JSON.stringify([listed,cloud.summaries(),cloud.status(),next]),/private|https:|MUSIC_U/);
  for (const file of readdirSync(tmp.root)) assert.equal(readFileSync(join(tmp.root,file)).includes('private-cookie'),false);
  assert.deepEqual(await cloud.media('netease:1','netease-song:100','audio'),{error:'unavailable'});
  assert.deepEqual(await cloud.media('netease:1','netease-song:42','audio'),{error:'trial'});
  assert.equal(streamCalls,1);
  await assert.rejects(cloud.media('netease:1','netease-song:42','audio'), /限制了请求/);
  assert.equal(streamCalls,2);
  assert.equal(cloud.status().signedIn,true);
  authExpired=true;
  await assert.rejects(cloud.refresh('netease:1'),/过期/);
  assert.equal(cloud.status().expired,true);
  assert.equal(cloud.listing('netease:1')?.tracks.length,1);
  cloud.logout();
  assert.deepEqual(readdirSync(tmp.root),[]);
  assert.equal((await open()).summaries().length,0);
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
  const bad = async () => { calls++; return Response.redirect('https://localhost/private'); };
  assert.equal((await streamMedia(valid,request,'audio',bad)).status,502);
  assert.equal((await streamMedia('https://music.126.net.host/path',request,'audio',bad)).status,502);
  assert.equal(calls,1);
  assert.equal((await streamMedia(valid,request,'cover',async () => new Response('<html>'))).status,502);
});
