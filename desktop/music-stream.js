// Forward only byte ranges, never the room's cookies, authorization or arbitrary
// remote headers. Recheck CDN redirects and keep signed locations out of the page.
export function qqAudioHost(host) {
  return host === 'aqqmusic.tc.qq.com' || /\.stream\.qqmusic\.qq\.com$/.test(host);
}

function trusted(url, source, kind) {
  if (source === 'netease') return /\.music\.(126\.net|163\.com)$/.test(url.hostname);
  if (source !== 'qq') return false;
  if (kind === 'audio') return qqAudioHost(url.hostname);
  return ['y.gtimg.cn','y.qq.com'].includes(url.hostname) && url.pathname.startsWith('/music/photo_new/');
}

export async function streamMedia(raw, request, kind, fetchMedia, source='netease') {
  const headers = new Headers();
  const range = request.headers.get('range');
  if (kind === 'audio' && range) headers.set('Range', range);
  let url = URL.parse(raw);
  for (let i = 0; i < 5 && url; i++) {
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port ||
        !trusted(url,source,kind)) break;
    url.protocol = 'https:';
    const response = await fetchMedia(url.href, { headers, method:request.method, credentials:'omit',
      redirect:'manual', signal:request.signal });
    if ([301,302,303,307,308].includes(response.status)) {
      await response.body?.cancel();
      const redirect = response.headers.get('location');
      if (!redirect) break;
      url = URL.parse(redirect, url);
      continue;
    }
    const mime = response.headers.get('content-type')?.split(';')[0]?.toLowerCase();
    const valid = kind === 'cover' ? /^image\/(jpeg|png|webp|avif)$/.test(mime)
      : /^audio\//.test(mime) || mime === 'application/octet-stream';
    if (!valid || ![200,206].includes(response.status)) {
      await response.body?.cancel();
      if ([404,410,429].includes(response.status))
        return new Response(null, { status:response.status === 429 ? 429 : 404 });
      break;
    }
    const out = new Headers({ 'Content-Type':mime, 'X-Content-Type-Options':'nosniff',
      'Cross-Origin-Resource-Policy':'same-origin', 'Cache-Control':'no-store' });
    for (const name of ['Content-Length','Content-Range','Accept-Ranges']) {
      if (response.headers.has(name)) out.set(name, response.headers.get(name));
    }
    return new Response(response.body, { status:response.status, headers:out });
  }
  return new Response(null, { status:502 });
}
