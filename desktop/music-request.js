import { net } from 'electron';
import { Readable } from 'node:stream';

function responseHeaders(fields) {
  const headers = new Headers();
  for (const [key, values] of Object.entries(fields)) {
    for (const value of Array.isArray(values) ? values : [values]) headers.append(key,value);
  }
  return headers;
}

// Chromium strips Set-Cookie from redirect events. In the isolated, renderer-
// free QR session keep the hop as a normal response, so the login client can
// consume all cookies and decide which login host to contact next.
export function loginTransport(profile) {
  const redirect = 'x-miku-login-location';
  profile.webRequest.onHeadersReceived(({statusCode,responseHeaders},done) => {
    if (statusCode < 300 || statusCode >= 400 || !responseHeaders) return done({});
    const fields = {};
    for (const [key,value] of Object.entries(responseHeaders)) {
      const name = key.toLowerCase();
      if (name !== redirect) fields[name === 'location' ? redirect : key] = value;
    }
    done({responseHeaders:fields});
  });
  return async (url,init) => {
    const response = await musicRequest(profile,url,init);
    if (response.status >= 300 && response.status < 400 && response.headers.has(redirect)) {
      response.headers.set('location',response.headers.get(redirect));
      response.headers.delete(redirect);
      await response.body?.cancel();
    }
    return response;
  };
}

// session.fetch rejects manual redirects. Return just one hop here, including
// the redirect headers needed by QR login. The caller validates each next URL.
// Chromium owns proxy selection for every hop, including PAC and SOCKS routes.
export function musicRequest(profile, url, options = {}) {
  if (options.redirect !== 'manual') return profile.fetch(url,options);
  const {method = 'GET', signal, body} = options;
  return new Promise((resolve,reject) => {
    signal?.throwIfAborted();
    const req = net.request({session:profile,url:String(url),method,redirect:'manual',useSessionCookies:false});
    const headers = new Headers(options.headers);
    if (options.cache === 'no-store') headers.set('Cache-Control','no-store');
    for (const [key,value] of headers) req.setHeader(key,value);
    let stream;
    const cleanup = () => signal?.removeEventListener('abort',abort);
    const abort = () => {
      reject(signal.reason);
      stream?.destroy(signal.reason);
      req.abort();
    };
    signal?.addEventListener('abort',abort,{once:true});
    req.on('error',error => {
      cleanup();
      reject(error);
      stream?.destroy(error);
    });
    req.once('redirect',(status,_method,location,fields) => {
      cleanup();
      const headers = responseHeaders(fields);
      if (!headers.has('location')) headers.set('location',location);
      resolve(new Response(null,{status,headers}));
    });
    req.once('response',res => {
      const status = res.statusCode;
      const empty = method === 'HEAD' || [204,205,304].includes(status);
      const init = {status,headers:responseHeaders(res.headers)};
      if (empty) {
        cleanup();
        res.resume();
        return resolve(new Response(null,init));
      }
      // ClientRequest's writable side closes before the response is read.
      // Keep cancellation connected until the response itself finishes.
      stream = res;
      res.once('aborted',() => res.destroy(Error('音乐请求已中断。')));
      res.once('close',() => {
        cleanup();
        if (!res.readableEnded) req.abort();
      });
      resolve(new Response(Readable.toWeb(res),init));
    });
    req.end(body);
  });
}
