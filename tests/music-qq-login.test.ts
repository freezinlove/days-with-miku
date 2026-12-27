import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { temporary } from './helpers.js';
import { qqLogin } from '../desktop/qq-login.js';
import { qqLibrary } from '../desktop/music-qq.js';

const sample = Buffer.concat([Buffer.from([137,80,78,71]),Buffer.alloc(120)]);
const qr = () => new Response(sample,{headers:{'set-cookie':'qrsig=local-fixture; Secure; HttpOnly'}});
const wx = (code:number) => new Response("window.wx_errcode="+code+";window.wx_code='"+(code===405?'test-only':'')+"';");
const qq = (code:number) => new Response("ptuiCB('"+code+"','0','','','test','');");
const storage={
  isAsyncEncryptionAvailable:async()=>true,
  encryptStringAsync:async (value:string)=>Buffer.from(value).reverse(),
  decryptStringAsync:async (value:Buffer)=>({result:value.reverse().toString()}),
};

function delayedResponse() {
  let resolve!: (value:Response)=>void;
  const promise=new Promise<Response>(done=>{resolve=done;});
  return {promise,resolve};
}

function mock(states:number[], finish?:()=>Promise<Response>) {
  return async (url:string,init:RequestInit) => {
    assert.equal(init.redirect,'manual');
    assert.equal(init.credentials,'omit');
    const target = new URL(url);
    switch(target.hostname){
      case 'ssl.ptlogin2.qq.com':return target.pathname.endsWith('ptqrshow') ? qr() : qq(states.shift()!);
      case 'open.weixin.qq.com':return target.pathname.endsWith('/qrconnect') ? new Response('uuid=localQrFixture12"') : qr();
      case 'lp.open.weixin.qq.com':return wx(states.shift()!);
      case 'u.y.qq.com':if (finish) return finish();
    }
    throw Error('unexpected test host');
  };
}

test('both QR methods distinguish confirmation, cancellation and expiration',async()=>{
  for (const [method,codes] of [['wx',[408,404,408,403]],['qq',[66,67,66,68]]] as const) {
    const login=await qqLogin(new AbortController().signal,method,mock([...codes]));
    assert.ok(login.image.startsWith('data:image/png;base64,'));
    for (const state of ['waiting','confirm','confirm','refused']) assert.equal(await login.poll(),state);
    const fresh=await qqLogin(new AbortController().signal,method,mock([method==='wx'?402:65]));
    assert.equal(await fresh.poll(),'expired');
  }
  await assert.rejects(qqLogin(new AbortController().signal,'unexpected',async()=>assert.fail()));
});

test('phone approval is reported before delayed exchange, exactly once; large WeChat ID survives restart',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  let exchanges=0;
  const finish=delayedResponse();
  const options={directory:tmp.root,safeStorage:storage,changed(){},begin:qqLogin,
    request:mock([404,405],()=>{ exchanges++;return finish.promise; })};
  const cloud=await qqLibrary(options);
  const start=await cloud.startLogin('wx');
  assert.deepEqual(Object.keys(start).sort(),['image','serial']);
  assert.equal(await cloud.poll(start.serial),'confirm');
  assert.equal(await cloud.poll(start.serial),'authorized');
  assert.equal(cloud.status().signedIn,false);
  const login=cloud.poll(start.serial);
  finish.resolve(new Response('{"code":0,"req_0":{"code":0,"data":{"musicid":12345678901234567890,"musickey":"fixture-key","nick":"样例"}}}'));
  assert.equal(await login,'ok');
  assert.equal(exchanges,1);
  assert.deepEqual(cloud.status(),{name:'样例',signedIn:true,expired:false});
  assert.deepEqual((await qqLibrary(options)).status(),cloud.status());
  const saved=JSON.parse((await storage.decryptStringAsync(readFileSync(join(tmp.root,'qq-session.bin')))).result);
  assert.equal(saved.uid,'w12345678901234567890');
  assert.equal(saved.cookie.login_type,'2');
});

test('cancelled exchange never replaces a newer QR and an exchange failure never reports expired',async t=>{
  const tmp=temporary();
  t.after(tmp.cleanup);
  const finish=delayedResponse();
  const cloud=await qqLibrary({directory:tmp.root,safeStorage:storage,begin:qqLogin,changed(){},request:mock([405,66],()=>finish.promise)});
  const old=await cloud.startLogin('wx');
  assert.equal(await cloud.poll(old.serial),'authorized');
  const late=cloud.poll(old.serial);
  const next=await cloud.startLogin('qq');
  finish.resolve(Response.json({req_0:{code:0,data:{musickey:'fixture',musicid:123}}}));
  await late.catch(()=>{});
  assert.equal(await cloud.poll(next.serial),'waiting');
  assert.equal(cloud.status().signedIn,false);
  assert.equal(existsSync(join(tmp.root,'qq-session.bin')),false);
  let count=0;
  const rejected=await qqLogin(new AbortController().signal,'wx',mock([405],async()=>{
    count++;
    throw Error('private-authorization');
  }));
  assert.equal(await rejected.poll(),'authorized');
  await assert.rejects(rejected.poll(), /未完成授权|没有完成授权/);
  await assert.rejects(rejected.poll(), /未完成授权|没有完成授权/);
  assert.equal(count,1);
});
