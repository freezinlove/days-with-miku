// Offline end-to-end Chromium fixture. No network or normal desktop profile.
import { app, session, nativeImage } from 'electron';
import assert from 'node:assert/strict';
import { readDocument } from '../desktop/web-document.js';

app.setPath('userData',process.env.MIKU_WEB_CHECK_HOME);
app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
  const seen = [];
  let scriptFinished=false;
  const profile = session.fromPartition('miku-web-reader',{cache:false});
  profile.protocol.handle('https',async request=>{
    const url = new URL(request.url);
    seen.push(request.method+' '+url.host+url.pathname);
    if (url.pathname==='/big.png' || url.pathname==='/overflow.png') {
      const length=20*1024*1024+Number(url.pathname==='/overflow.png');
      return new Response(Buffer.alloc(length,0x42),{headers:{'Content-Type':'image/png'}});
    }
    if (url.pathname==='/advertised.png') return new Response('short',{headers:{
      'Content-Type':'image/png','Content-Length':String(21*1024*1024)}});
    if (url.pathname==='/news') return new Response('动态加载的新闻');
    if (url.pathname==='/slow.js') {
      await new Promise(done=>setTimeout(done,4000));
      scriptFinished=true;
      return new Response('void 0',{headers:{'Content-Type':'text/javascript'}});
    }
    if (url.pathname==='/gallery') return new Response('<body><img alt="cover" data-src="/cover.png"><script>setTimeout(()=>{document.body.innerHTML+=\'<img alt="photo" data-src="/large.png">\'},900)</script></body>',{headers:{'Content-Type':'text/html'}});
    if (url.pathname==='/screen') return new Response('<body style="background:#ff0000">Screen<img src="https://cdn.example.org/test.png"><img src="https://elsewhere.example.org/ignored.png"></body>',{headers:{'Content-Type':'text/html'}});
    if (url.pathname==='/test.png') return new Response(nativeImage.createFromBitmap(Buffer.from([0,0,255,255]),{width:1,height:1}).toPNG(),{headers:{'Content-Type':'image/png'}});
    return new Response('<title>公开网页</title><article>加载中…</article><script>' +
      'setTimeout(async()=>{const response=await fetch("/news");' +
      'document.querySelector("article").innerHTML=await response.text()+' +
      JSON.stringify('<a href="/details">查看详情</a>') +
      ';},420); fetch("/post",{method:"POST"}).catch(()=>{});' +
      'fetch("https://elsewhere.example.org/other").catch(()=>{});</script><script async src="/slow.js"></script>',
      {headers:{'Content-Type':'text/html; charset=utf-8'}});
  });
  const result = await readDocument({url:'https://docs.example.org/'});
  assert.equal(result.status,200);
  assert.match(result.text,/动态加载的新闻/);
  assert.match(result.links,/https:\/\/docs.example.org\/details/);
  assert.equal(scriptFinished,false,'slow asset must not hold up text');
  assert.deepEqual(seen,['GET docs.example.org/','GET docs.example.org/slow.js','GET docs.example.org/news']);
  const gallery=await readDocument({url:'https://docs.example.org/gallery',view:'images'});
  assert.deepEqual(gallery.images.map(i=>i.url),['https://docs.example.org/cover.png','https://docs.example.org/large.png']);
  assert.equal(seen.some(s=>s.endsWith('large.png')),false);
  const shot=await readDocument({url:'https://docs.example.org/screen',view:'screenshot',origins:['https://cdn.example.org'],
    region:{x:35,y:65,width:360,height:200}});
  assert.ok(shot.screenshot);
  const image=nativeImage.createFromBuffer(Buffer.from(shot.screenshot,'base64'));
  const {width,height}=image.getSize();
  assert.equal(width/height,1.8);
  assert.ok(image.toBitmap()[2]>245);
  assert.ok(seen.includes('GET cdn.example.org/test.png'));
  assert.equal(seen.some(s=>s.includes('elsewhere')),false);
  const original=name=>readDocument({url:'https://docs.example.org/'+name+'.png',view:'original'});
  const large=await original('big');
  assert.equal(Buffer.byteLength(large.original.data,'base64'),20*1024*1024);
  assert.equal((await original('overflow')).error,'image-size');
  assert.equal((await original('advertised')).error,'image-size');
  console.log('PASS isolated Chromium: dynamic text, absolute links, GET and same-origin restrictions');
  app.exit(0);
}).catch(error=>{console.error(error); app.exit(1);});
