// Return only bounded categories, never a Chromium message or a signed URL.
export function networkKind(error) {
  const message=String(error?.code || '')+' '+String(error?.name || '')+' '+String(error?.message || '');
  if (/PROXY|TUNNEL|SOCKS/.test(message)) return 'proxy';
  if (/NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN|DNS_/.test(message)) return 'dns';
  if (/CERT_|SSL_|TLS_|EPROTO/.test(message)) return 'tls';
  if (/ECONNRESET|CONNECTION_(RESET|CLOSED)|EPIPE/.test(message)) return 'reset';
  if (/REFUSED/.test(message)) return 'refused';
  if (/DISCONNECTED|NETWORK_CHANGED|ENETUNREACH/.test(message)) return 'offline';
  if (/TIMED?_?OUT|TimeoutError/.test(message)) return 'timeout';
  return 'network';
}

// Use explicit playback denials only. Catalog flags describe the track, not
// what the signed-in account can play. Never forward arbitrary server text.
export function playbackRefusal(item) {
  const yes = value => value === true || value === 1 || value === '1';
  if (yes(item.need_vip)) return 'vip';
  if (yes(item.need_buy)) return 'purchase';
  if (yes(item.need_pay)) return 'paid';
  return 'unavailable';
}

// Forward only byte ranges, never the room's cookies, authorization or arbitrary
// remote headers. Recheck CDN redirects and keep signed locations out of the page.
export function qqAudioHost(host) {
  return host === 'aqqmusic.tc.qq.com' || /\.stream\.qqmusic\.qq\.com$/.test(host);
}

function trusted(url, source, kind) {
  if (source === 'netease') return /\.music\.(126\.net|163\.com)$/.test(url.hostname);
  if (source === 'kugou') return kind === 'audio' ? kugouAudioHost(url.hostname)
    : /^(?:imge|imgessl|img[0-9]*|imgecdn)\.kugou\.com$/.test(url.hostname);
  if (source !== 'qq') return false;
  if (kind === 'audio') return qqAudioHost(url.hostname);
  return ['y.gtimg.cn','y.qq.com'].includes(url.hostname) && url.pathname.startsWith('/music/photo_new/');
}

export const kugouAudioHosts = ['fsandroid.tx.kugou.com','fsmobile.kugou.com'];
export function kugouAudioHost(host) {
  return kugouAudioHosts.includes(host) ||
    /^[a-z0-9-]*fs\d*(?:\.[a-z0-9-]+)?\.kugou\.com$/.test(host);
}

// QQ sometimes labels an MP3 as form data. Only repair this exact case,
// on an authorized QQ audio URL, after checking bytes from offset zero.
function mp3Header(bytes, total) {
  if (bytes.length >= 10 && bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 51) {
    const version = bytes[3];
    if (version < 2 || version > 4 || bytes[4] === 255 || bytes[5] & (255 >> version)) return false;
    let size = 0;
    for (const n of bytes.subarray(6,10)) {
      if (n >= 128) return false;
      size = size * 128 + n;
    }
    return !total || size + 10 < total;
  }
  // MPEG audio sync, valid version, Layer III, bitrate and sample rate.
  return bytes.length >= 4 && bytes[0] === 255 && (bytes[1] & 0xe6) === 0xe2 &&
    (bytes[1] & 0x18) !== 0x08 && (bytes[2] >> 4) > 0 && (bytes[2] >> 4) < 15 &&
    (bytes[2] & 0x0c) !== 0x0c && (bytes[3] & 3) !== 2;
}

// Read just the prefix, preserving the original byte positions and backpressure.
// A successful read also ends the connection timeout for normally typed streams.
async function startAudio(body, sniff, total, signal) {
  if (!body) return;
  const reader = body.getReader();
  const first = [], prefix = new Uint8Array(10);
  let length = 0;
  const cancel = () => { void reader.cancel().catch(()=>{}); };
  signal.addEventListener('abort',cancel,{once:true});
  try {
    signal.throwIfAborted();
    while (length < (sniff ? 10 : 1)) {
      const {value,done} = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (!value.length) continue;
      first.push(value);
      const part=value.subarray(0,prefix.length-length);
      prefix.set(part,length);
      length+=part.length;
    }
    if (!length || (sniff && !mp3Header(prefix.subarray(0,length),total))) {
      cancel();
      return;
    }
    return new ReadableStream({
      start(controller) { for (const chunk of first) controller.enqueue(chunk); },
      async pull(controller) {
        const {done,value} = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel(reason) { return reader.cancel(reason); },
    });
  } finally { signal.removeEventListener('abort',cancel); }
}

function formAudio(response, request, url, ticket) {
  const partial = response.status === 206;
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') ?? '');
  const total = Number(partial ? range?.[3] : response.headers.get('content-length'));
  if (partial) {
    const start = Number(range?.[1]), end = Number(range?.[2]);
    const requested = /^bytes=(\d+)-/i.exec(request.headers.get('range') ?? '');
    if (!range || !Number.isSafeInteger(total) || start > end || end >= total || start !== Number(requested?.[1] ?? 0)) return;
    if (start > 0) {
      // A seek needn't start on a frame. Require the same verified resource.
      if (ticket?.verified?.url !== url || ticket.verified.total !== total) return;
      return {sniff:false,total};
    }
  }
  if (request.method === 'HEAD') return;
  return {sniff:true,total};
}

export async function streamMedia(raw, request, kind, fetchMedia, source='netease', ticket=undefined) {
  const qq = source === 'qq' && kind === 'audio';
  const inspectAudio = kind === 'audio' && (qq || source === 'kugou' || !!ticket);
  const headers = new Headers();
  const range = request.headers.get('range');
  if (kind === 'audio' && range) headers.set('Range', range);
  let url = URL.parse(raw);
  for (let i = 0; i < 5 && url; i++) {
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port ||
        !trusted(url,source,kind)) break;
    url.protocol = 'https:';
    const response = await fetchMedia(url.href, { headers, method:request.method, credentials:'omit',
      redirect:'manual', signal:ticket ? AbortSignal.any([request.signal,ticket.controller.signal]) : request.signal });
    if ([301,302,303,307,308].includes(response.status)) {
      await response.body?.cancel();
      const redirect = response.headers.get('location');
      if (!redirect) break;
      url = URL.parse(redirect, url);
      continue;
    }
    let mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    // Some NetEase artwork responses use the non-standard JPEG alias.
    if (kind === 'cover' && source === 'netease' && mime === 'image/jpg') mime = 'image/jpeg';
    const form = qq && mime === 'application/x-www-form-urlencoded' && /\/M500[\w-]+\.mp3$/i.test(url.pathname)
      ? formAudio(response,request,url.href,ticket) : undefined;
    const valid = kind === 'cover' ? /^image\/(jpeg|png|webp|avif)$/.test(mime)
      : /^audio\//.test(mime) || mime === 'application/octet-stream';
    if ((!valid && !form) || ![200,206].includes(response.status)) {
      await response.body?.cancel();
      if ([401,403].includes(response.status)) return new Response(null,{status:403});
      if (inspectAudio && [200,206].includes(response.status)) return new Response(null,{status:415});
      if ([404,410,429].includes(response.status)) return new Response(null,{status:response.status});
      break;
    }
    let body = response.body;
    if (inspectAudio && request.method === 'GET') {
      body = await startAudio(body,form?.sniff,form?.total,request.signal);
      if (!body) return new Response(null,{status:415});
      if (form) {
        mime = 'audio/mpeg';
        if (ticket && form.sniff) ticket.verified = {url:url.href,total:form.total};
      }
    }
    const out = new Headers({ 'Content-Type':mime, 'X-Content-Type-Options':'nosniff',
      'Cross-Origin-Resource-Policy':'same-origin', 'Cache-Control':'no-store' });
    for (const name of ['Content-Length','Content-Range','Accept-Ranges']) {
      if (response.headers.has(name)) out.set(name, response.headers.get(name));
    }
    return new Response(body, { status:response.status, headers:out });
  }
  return new Response(null, { status:502 });
}

// Use only the addresses returned together for this playback authorization.
// Switch before handing any bytes to Chromium. Never splice two partial bodies.
export async function onlineStream(ticket, request, fetchMedia, timeoutMs) {
  const signal = AbortSignal.any([request.signal,ticket.controller.signal]);
  // Share the startup deadline so fast failures leave more time for the
  // alternate. Bound stalled prefetches even without the foreground UI timer.
  const qq = ticket.source === 'qq';
  const end = performance.now() + (qq ? 12000 : 18000);
  let problem = 'network';
  for (const raw of [ticket.url,ticket.backup]) {
    if (!raw) continue;
    signal.throwIfAborted();
    const deadline = new AbortController();
    const remaining = end-performance.now();
    if (remaining<=0) return new Response(null,{status:504});
    const limit = raw === ticket.url && ticket.backup ? Math.min(qq ? 6000 : 10000,remaining) : remaining;
    const timer = setTimeout(()=>deadline.abort(),timeoutMs ?? limit);
    const attempt = AbortSignal.any([signal,deadline.signal]);
    try {
      const response = await streamMedia(raw,{method:request.method,headers:request.headers,signal:attempt},
        'audio',fetchMedia,ticket.source,ticket);
      signal.throwIfAborted();
      if (response.ok) {
        if (raw !== ticket.url) [ticket.url,ticket.backup] = [raw,ticket.url];
        return response;
      }
      if (response.status === 429) return response;
      problem = response.status === 415 ? 'invalid' : response.status === 403 ? 'denied' :
        response.status === 410 ? 'stale' : response.status === 404 ? 'unavailable' : 'network';
    } catch (error) {
      signal.throwIfAborted();
      problem = deadline.signal.aborted || networkKind(error)==='timeout' ? 'timeout' : 'network';
    } finally {
      clearTimeout(timer);
    }
  }
  const code = {invalid:415,denied:403,unavailable:404,stale:410,timeout:504,network:502};
  return new Response(null,{status:code[problem]});
}
