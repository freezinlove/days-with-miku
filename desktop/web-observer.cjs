// The sandboxed, isolated world only publishes a snapshot. No page-facing API.
const { ipcRenderer } = require('electron');
const view = process.argv.find(arg=>arg.startsWith('--miku-view='))?.split('=')[1] || 'text';
const loading = /^(?:loading(?: (?:page|content|data))?|please wait|加载中|正在加载(?:页面|内容)?|请稍候|正在跳转|redirecting|请启用\s*javascript|(?:please |you need to )?enable javascript(?: to (?:run|use) this (?:app|site))?)[.!…。\s]*$/i;

function collect(root) {
  const links = new Map();
  for (const a of root.querySelectorAll('a[href]')) {
    const label = a.innerText?.trim().replace(/\s+/g,' ');
    if (!label || !a.getClientRects().length || !/^https?:$/.test(a.protocol) ||
        a.username || a.password || a.href.length>2048 || a.href===location.href) continue;
    links.set(a.href,label.slice(0,120));
    if (links.size===60) break;
  }
  return [...links].map(([url,label])=>label+' — '+url).join('\n').slice(0,12000);
}

function pictures(all=false) {
  // Sample a small prefix while waiting for layout; collect the full gallery
  // only once, when the caller explicitly asked to list images.
  return Array.from(document.images).slice(0,all ? undefined : 160).map(img=>{
    const source=(img.currentSrc && !img.currentSrc.startsWith('data:') && img.currentSrc) ||
      img.dataset.src || img.dataset.original || img.dataset.lazySrc || img.src;
    const figure=img.closest('figure');
    return {url:source && URL.parse(source,document.baseURI)?.href.slice(0,2049),
      priority:img.closest('nav,header,footer,aside')?-5:img.closest('main,article,figure')?2:0,
      label:(img.alt || img.title || '').slice(0,160),
      context:(figure?.querySelector('figcaption')?.textContent || img.closest('p')?.innerText || '').slice(0,180),
      width:img.naturalWidth || img.width, height:img.naturalHeight || img.height};
  });
}

addEventListener('DOMContentLoaded',()=>{
  const start=performance.now();
  let previous, changed=start, timer;
  function finish(data) {
    clearInterval(timer);
    ipcRenderer.send('reader:snapshot',data);
  }
  function sample() {
    if (!document.body) return;
    const now=performance.now();
    const main=document.querySelector('main,[role=main]') || document.querySelector('article');
    const root=main?.getClientRects().length && main.innerText.trim() ? main : document.body;
    const text=root.innerText.trim(), title=document.title.slice(0,300);
    if (document.querySelector('input[type=password]')?.getClientRects().length ||
        /^(sign in|log in|请先登录|登录)(?:$|[ |·-])/i.test(title)) return finish({error:'login'});
    if (/^(百度安全验证|Just a moment\.\.\.|Attention Required! \| Cloudflare|captcha|安全验证|人机验证)/i.test(title) ||
        /^(verify you are human|请完成安全验证|请完成验证|checking your browser)/i.test(text)) return finish({error:'challenge'});
    const visual=view==='screenshot';
    const images=view==='images' ? pictures() : undefined;
    const target = visual ? Array.from(document.images).filter(img=>{
      const r=img.getBoundingClientRect();
      return r.top<innerHeight && r.bottom>0 && r.left<innerWidth && r.right>0;
    }) : [];
    const pending = visual && (target.some(img=>!img.complete) || document.fonts.status==='loading');
    const available = images ? images.some(img=>img.url && !img.url.startsWith('data:')) :
      !!text || (visual && (target.some(img=>img.naturalWidth) || root.querySelector('canvas,svg')));
    const key = images ? document.images.length+JSON.stringify(images) : text.slice(0,120000) + (visual ? ':'+root.scrollHeight+':'+target.length : '');
    if (key!==previous) { previous=key; changed=now; }
    const ready=available && (images || !loading.test(text)) && (!pending || now-start>=3500);
    // A page can paint its static cover before inserting the gallery.
    if (ready && (now-changed>=500 && (!images || now-start>=1500) || now-start>=6500)) {
      finish({title,text:text.slice(0,120000),truncated:text.length>120000,
        images:pictures(view==='images'),links:collect(root)});
    } else if (now-start>8000) finish({error:'empty'});
  }
  timer=setInterval(sample,125);
  sample();
},{once:true});
