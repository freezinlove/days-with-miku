import { session } from 'electron';

// Chromium cancels redirect:'manual' instead of returning the authorization
// redirect. Use the system's decision for each hop, never a direct retry.
let proxy;
export async function qqRequest(url, options) {
  const net = session.fromPartition('miku-qq-api', {cache:false});
  if (options.redirect !== 'manual') return net.fetch(url,options);
  const route = (await net.resolveProxy(url)).split(';',1)[0].trim();
  options.signal?.throwIfAborted();
  if (route === 'DIRECT') return fetch(url,options);
  const match = /^(PROXY|HTTPS) ([\w.[\]:-]+)$/.exec(route);
  if (!match) throw Error('无法确认系统代理。');
  const uri = (match[1] === 'PROXY' ? 'http://' : 'https://') + match[2];
  const {ProxyAgent,fetch:proxyFetch} = await import('undici');
  if (proxy?.uri !== uri) {
    void proxy?.agent.close().catch(()=>{});
    proxy = {uri, agent:new ProxyAgent(uri)};
  }
  return proxyFetch(url,{...options,dispatcher:proxy.agent});
}
