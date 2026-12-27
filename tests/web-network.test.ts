import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { checkPages } from '../scripts/check-web-network.mjs';
import { webProblem } from '../src/harness/web-problem.js';
import { withWebNetwork } from '../src/harness/web-tools.js';
import { createRouteLookup, parseRoute, routePolicy, type Route } from '../src/harness/web-route.js';
import { htmlIssue, pageIssue } from '../src/harness/web-page.js';
import { renderAddress, renderPage } from '../src/harness/web-render.js';
import { network, tunnelAddress, webTarget, type Result } from '../src/harness/web-network.js';
import { temporary } from './helpers.js';

const url = new URL('https://docs.example.org/article');
const ip = '198.18.0.68';
const rejection = (address = ip, host = url.hostname) => 'Blocked internal address for ' + host + ': ' + address + '. This address is in 198.18.0.0/15';
const route = async () => '198.18.0.1';

test('only HTTPS domain names on the standard port qualify for the web adapter', () => {
  assert.equal(webTarget(url.href)?.href,url.href);
  for (const value of ['http://example.org','https://localhost','https://x.localhost/','https://printer.lan',
    'https://internal','https://app.local','https://metadata.google.internal','https://a.arpa',
    'https://127.0.0.1','https://[::1]','https://10.0.1.5','https://169.254.169.254',
    'https://198.18.0.68','https://0x7f000001','https://[::ffff:127.0.0.1]',
    'https://example.org:8443','https://user:secret@example.org','file:///example.org',null])
    assert.equal(webTarget(value),undefined);
});

test('a synthetic-looking address alone never qualifies for a retry', async () => {
  let lookups = 0;
  const dns = async (host:string) => {
    lookups++;
    if (host === url.hostname) return [ip];
    assert.ok(host.endsWith('.invalid'));
    return ['198.18.0.77'];
  };
  for (const err of ['network failed',rejection('10.0.0.9'),rejection('127.0.0.1'),
    rejection('198.20.0.1'),rejection(ip,'other.example.org'),rejection('198.18.0.1/16')])
    assert.equal(await tunnelAddress(url,err,dns,route),undefined);
  assert.equal(await tunnelAddress(url,rejection(),dns,async()=>undefined),undefined);
  assert.equal(lookups,0);
  assert.equal(await tunnelAddress(url,rejection(),dns,route),ip);
  assert.equal(await tunnelAddress(url,rejection(),dns,async a=>a===ip?'198.18.0.1':'198.19.0.1'),undefined);
  for (const answers of [[ip,'::1'],['198.18.0.4'],['127.0.0.1'],[]])
    assert.equal(await tunnelAddress(url,rejection(),async h=>h===url.hostname?answers:dns(h),route),undefined);
  for (const probe of [[],[ip],['10.1.2.3'],['198.18.0.2','127.0.0.1']])
    assert.equal(await tunnelAddress(url,rejection(),async h=>h===url.hostname?[ip]:probe,route),undefined);
  assert.equal(await tunnelAddress(url,rejection(),async()=>{throw Error('unavailable')},route),undefined);
});

test('a Windows route requires an explicit, unambiguous answer', async () => {
  assert.deepEqual(parseRoute('DIRECT'),{kind:'direct'});
  assert.deepEqual(parseRoute('http://127.0.0.1:8099/'),{kind:'proxy',url:'http://127.0.0.1:8099'});
  assert.deepEqual(parseRoute('https://proxy.local/'),{kind:'proxy',url:'https://proxy.local'});
  for (const invalid of ['', 'UNKNOWN','socks://proxy.local','https:proxy.local','http://u:p@proxy.local',
    'http://example.org/x','https://example.org/?user=x','https://example.org/#x','http://host:99999'])
    assert.equal(parseRoute(invalid).kind,'unknown');
  const fail = createRouteLookup(async()=>{throw Error('policy not available');});
  assert.equal((await fail(url)).kind,'unknown');
  const incomplete = createRouteLookup(async()=>[{kind:'direct'}]);
  assert.deepEqual(await Promise.all([incomplete(url),incomplete(new URL('https://news.example.org'))]),
    [{kind:'unknown'},{kind:'unknown'}]);
});

test('concurrent routes share one query by origin, but cancellation is per caller and never stale', async () => {
  const calls:{origins:string[]; signal:AbortSignal; finish:(r:Route[])=>void}[] = [];
  const query = createRouteLookup((origins,signal)=>new Promise(finish=>calls.push({origins,signal,finish})));
  const stop = new AbortController(), other = new URL('http://other.example.org/b');
  const first = query(url,stop.signal);
  const second = query(new URL('/other?x=1',url));
  const third = query(other);
  await setImmediate();
  assert.deepEqual(calls.map(c=>c.origins),[[url.origin,other.origin]]);
  stop.abort();
  await assert.rejects(first,{name:'AbortError'});
  assert.equal(calls[0]!.signal.aborted,false);
  calls[0]!.finish([{kind:'proxy',url:'http://localhost:1234'},{kind:'direct'}]);
  assert.equal((await second).kind,'proxy');
  assert.equal((await third).kind,'direct');
  const last = new AbortController();
  const interrupted = query(url,last.signal);
  await setImmediate();
  last.abort();
  await assert.rejects(interrupted,{name:'AbortError'});
  assert.equal(calls[1]!.signal.aborted,true);
  const fresh = query(url);
  await setImmediate();
  calls[1]!.finish([{kind:'unknown'}]);
  calls[2]!.finish([{kind:'direct'}]);
  assert.equal((await fresh).kind,'direct');
  await assert.rejects(query(url,last.signal),{name:'AbortError'});
});

function profile(t:TestContext) {
  const tmp = temporary(), dir = tmp.dir('pi'), config = join(dir,'web-search.json');
  t.after(tmp.cleanup);
  for (const key of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY']) {
    const previous = process.env[key];
    delete process.env[key];
    t.after(()=>{if (previous !== undefined) process.env[key] = previous; else delete process.env[key];});
  }
  const initial = '{"searchRouting":{"providers":["exa","parallel-mcp"],"fallbackOn":["network"]}}';
  writeFileSync(config,initial);
  const tools = new Map<string,ToolDefinition>(), entries: unknown[] = [];
  const pi = {
    registerTool(tool:ToolDefinition){tools.set(tool.name,tool);},
    appendEntry(customType:string,data:unknown){entries.push({type:'custom',customType,data});},
  } as unknown as ExtensionAPI;
  const run = (params:unknown, name='fetch_content', signal?:AbortSignal) =>
    tools.get(name)!.execute('test',params,signal,undefined,{sessionManager:{getBranch:()=>entries}} as unknown as ExtensionToolContext);
  return {pi,dir,initial,config,run,entries,tools};
}

test('user settings, environment and NO_PROXY precede system lookup without guessing unsupported routes',async()=>{
  const system=async():Promise<Route>=>({kind:'unknown'});
  const proxy='http://proxy.example.org:8888';
  const env={HTTPS_PROXY:proxy,HTTP_PROXY:'http://other.example.org:8123'};
  assert.deepEqual(await routePolicy({},system,env).route(url),{kind:'proxy',url:proxy});
  assert.deepEqual(await routePolicy({proxy:env.HTTP_PROXY,lockProxy:true},system,env).route(url),
    {kind:'proxy',url:env.HTTP_PROXY});
  for (const NO_PROXY of ['.example.org','docs.example.org:443','*'])
    assert.equal((await routePolicy({},system,{...env,NO_PROXY}).route(url)).kind,'direct');
  for (const ALL_PROXY of ['DIRECT','socks://invalid','not a URL','http://user:secret@localhost/'])
    assert.equal((await routePolicy({},system,{ALL_PROXY}).route(url)).kind,'unknown');
  assert.equal((await routePolicy({},system,{...env,NO_PROXY:'docs.example.org:80'}).route(url)).kind,'unknown');
  assert.equal((await routePolicy({},system,{...env,NO_PROXY:'ample.org'}).route(url)).kind,'proxy');
  assert.equal(routePolicy({proxy:'socks5://example.org'},system,{}).nativeOnly,true);
});

test('renamed tools hide proxy, ignore stale overrides and normalize ordinary answer requests only',async t=>{
  const {pi,dir,config,tools,run}=profile(t);
  const proxy='http://proxy.example.org:8888';
  writeFileSync(config,JSON.stringify({toolActivation:'eager',toolNames:{fetchContent:'read_site'}}));
  const api=withWebNetwork(pi,dir,{...network,route:async()=>({kind:'proxy',url:proxy})});
  const calls:Record<string,unknown>[]=[];
  for (const name of ['read_site','web_search','source_check']) {
    api.registerTool({name,parameters:{type:'object',properties:{proxy:{type:'string'},
      mode:{enum:['readable','raw','answer']},answerModel:{type:'string'}}},
      execute:async(_id:string,args:Record<string,unknown>)=>{
        calls.push(args);
        return page(url.href,'ok');
      }} as unknown as ToolDefinition);
    const properties=(tools.get(name)!.parameters as any).properties;
    assert.ok(!('proxy' in properties));
    if (name==='read_site') {
      assert.ok('view' in properties);
      assert.ok(!('answerModel' in properties));
      assert.deepEqual(properties.mode.enum,['readable','raw']);
    }
    for (const value of ['', 'http://untrusted.example.org:9000']) {
      await run({url:url.href,query:'abc',claim:'abc',proxy:value},name);
      assert.equal(calls.at(-1)?.proxy,proxy);
    }
  }
  const answer={url:url.href,prompt:'question',mode:'answer',answerModel:'other'};
  await run(answer,'read_site');
  assert.deepEqual(calls.at(-1),{url:url.href,mode:'readable',proxy});
  const video={...answer,url:'https://www.youtube.com/watch?v=test'};
  await run(video,'read_site');
  assert.deepEqual(calls.at(-1),{...video,proxy});
  writeFileSync(config,JSON.stringify({fetch:{allowedModes:['readable','answer']}}));
  await run(answer,'read_site');
  assert.deepEqual(calls.at(-1),{...answer,proxy});
  const count=calls.length;
  writeFileSync(config,'{"fetchContent":{"domainPolicy":{"deny":["example.org"]}}}');
  assert.equal((await run({view:'images',url:url.href},'read_site')).isError,true);
  assert.equal(calls.length,count);
});

test('search chooses routes per service and per result, without direct retry on proxy failure',async t=>{
  const {pi,dir,run}=profile(t);
  const proxy='http://proxy.example.org:8888';
  const calls:Record<string,unknown>[]=[];
  let stopped=false;
  const api=withWebNetwork(pi,dir,{...network,route:async u=>u.hostname==='mcp.exa.ai' ?
    stopped ? {kind:'unknown'} : {kind:'proxy',url:proxy} : {kind:'direct'}});
  const links=[{url:url.href}];
  for (const name of ['web_search','source_check']) register(api,name,p=>{
    calls.push(p);
    if (p.query==='fail') throw Error('ECONNREFUSED '+proxy);
    return {content:[],details:{artifact:{sources:links}},structuredContent:{queries:[{results:links}]}};
  });
  register(api,'fetch_content',p=>{calls.push(p);return page(url.href,'page');});
  for (const [name,key] of [['web_search','includeContent'],['source_check','fetchContent']] as const) {
    const result=await run({[key]:true,proxy:''},name);
    assert.ok(!result.isError);
    assert.deepEqual(calls.at(-2),{[key]:false,provider:'exa',proxy});
    assert.deepEqual(calls.at(-1),{url:url.href});
  }
  const failed=await run({query:'fail'},'web_search');
  assert.deepEqual(failed.details,{error:'连接被拒绝'});
  stopped=true;
  assert.equal((await run({query:'blocked'},'web_search')).isError,true);
  assert.equal(calls.length,5);
});

test('only the selected read uses the Windows route; changes, cancellation and user settings take precedence', async t => {
  const {pi,dir,initial,config,run} = profile(t);
  const attempts: unknown[] = [];
  let proxy:string|undefined = 'http://127.0.0.1:7890', routed=0, reads=0;
  const api = withWebNetwork(pi,dir,{
    route:async(): Promise<Route>=>{routed++;return proxy?{kind:'proxy',url:proxy}:{kind:'direct'};},
    tunnel:async()=>ip,
    read:async (_dir,job)=>{
      reads++;
      if ('url' in job) {
        assert.equal(job.address,ip);
        assert.equal(job.proxy,proxy);
        assert.equal(job.url.href,url.href);
        return {result:{content:[{type:'text',text:'ok'}],details:{}},saved:{id:'saved',fetchCache:{}}};
      }
      return {result:{content:[{type:'text',text:'continued'}],details:{}}};
    },
  });
  let error = rejection();
  for (const name of ['fetch_content','get_search_content','web_search']) api.registerTool({
    name, execute:async (_id:string, input:unknown)=>{
      attempts.push(input);
      return {content:[],isError:true,details:{error:name==='get_search_content'?'Not found':error}};
    },
  } as unknown as ToolDefinition);
  const input = {url:url.href};
  assert.deepEqual((await run(input)).content,[{type:'text',text:'ok'}]);
  assert.deepEqual(attempts[0],{...input,proxy});
  proxy = undefined;
  await run({urls:[url.href]});
  assert.deepEqual(attempts[1],input);
  assert.equal(routed,2);
  assert.equal(reads,2);
  await run({responseId:'other'},'get_search_content');
  assert.equal(reads,2);
  assert.deepEqual((await run({responseId:'saved'},'get_search_content')).content,[{type:'text',text:'continued'}]);
  assert.equal(reads,3);
  error='HTTP 429';
  await run(input);
  assert.equal(reads,3);
  await assert.rejects(run(input,'fetch_content',AbortSignal.abort()),{name:'AbortError'});
  assert.equal(readFileSync(config,'utf8'),initial);
  proxy='http://127.0.0.1:7891';
  for (const args of [{...input,auth:true},{...input,proxy:''},{...input,mode:'answer',prompt:'summarize'},
    {url:'https://192.168.1.1/'}]) {
    await run(args);
    assert.equal((attempts.at(-1) as {proxy:string}).proxy,proxy);
  }
  const used=attempts.length;
  writeFileSync(config,'{');
  assert.equal((await run(input)).isError,true);
  assert.equal(attempts.length,used);
  for (const custom of ['{"ssrf":{}}','{"fetchContent":{"domainPolicy":{"deny":["example.org"]}}}']) {
    writeFileSync(config,custom);
    await run(input);
    assert.equal(readFileSync(config,'utf8'),custom);
    assert.deepEqual(attempts.at(-1),{...input,proxy});
  }
  const before=routed;
  writeFileSync(config,'{"proxy":""}');
  await run(input);
  assert.deepEqual(attempts.at(-1),input);
  writeFileSync(config,initial);
  process.env.HTTPS_PROXY='http://127.0.0.1:8888';
  await run(input);
  assert.deepEqual(attempts.at(-1),{...input,proxy:process.env.HTTPS_PROXY});
  assert.equal(routed,before);
  assert.equal(reads,3);
});

function register(api:ExtensionAPI, name:string, call:(input:Record<string,unknown>)=>Result|Promise<Result>) {
  api.registerTool({name,execute:async (_id:string, params:Record<string,unknown>)=>call(params)} as unknown as ToolDefinition);
}

function page(link:string, responseId:string):Result {
  const row = {url:link, title:'Title',content:'text of ' + link,error:null};
  return {content:[{type:'text',text:row.content}],details:{responseId},structuredContent:{responseId,urls:[row]}};
}

test('ordinary parameters, extraction and HTTP use the selected route; uncertainty never falls back', async t => {
  const {pi,dir,run} = profile(t);
  const attempts:Record<string,unknown>[] = [], jobs:unknown[] = [];
  const proxy = 'http://127.0.0.1:8088';
  let route:Route = {kind:'unknown'};
  const api = withWebNetwork(pi,dir,{
    route:async()=>route, tunnel:async()=>ip, read:async (_dir,job)=>{
      jobs.push(job.params);
      return {result:page(url.href,'isolated')};
    },
  });
  register(api,'fetch_content',input=>{
    attempts.push(input);
    return {content:[],isError:true,details:{error:rejection()}};
  });
  assert.equal((await run({url:url.href})).isError,true);
  assert.equal(attempts.length,0);
  route={kind:'proxy',url:proxy};
  const opts = {url:url.href,forceClone:false,auth:false,proxy:false,frames:1,mode:'extract',fields:{title:'text'}};
  assert.equal((await run(opts)).isError,undefined);
  assert.deepEqual(attempts[0],{...opts,proxy});
  assert.deepEqual(jobs,[{url:url.href,mode:'extract',fields:opts.fields,redirects:'same-origin'}]);
  const plain = 'http://docs.example.org/article';
  assert.equal((await run({url:plain})).isError,true);
  assert.deepEqual(attempts.at(-1),{url:plain,proxy});
  assert.equal(jobs.length,1);
  await run({url:url.href,mode:'raw',redirects:'same-origin'});
  assert.deepEqual(jobs.at(-1),{url:url.href,mode:'raw',redirects:'same-origin'});
});

test('batch reads preserve order, partial results, and branch-local page references', async t => {
  const {pi,dir,run,entries} = profile(t);
  const attempts:Record<string,unknown>[] = [], lookups:Record<string,unknown>[] = [];
  const proxy = 'http://127.0.0.1:8080';
  const second = 'https://news.example.org/', missing = 'https://unavailable.example.org/';
  const api = withWebNetwork(pi,dir,{
    route:async (u):Promise<Route>=>u.href === missing ? {kind:'unknown'} :
      u.href === second ? {kind:'proxy',url:proxy} : {kind:'direct'},
    tunnel:async()=>ip, read:async()=>({result:page(url.href,'first'),saved:{id:'first',fetchCache:{}}}),
  });
  register(api,'fetch_content',async input=>{
    attempts.push(input);
    if (input.url === second) return page(second,'second');
    await setImmediate();
    return {isError:true,details:{error:rejection()},content:[]};
  });
  register(api,'get_search_content',input=>{
    lookups.push(input);
    if (input.responseId === 'first') return {content:[],details:{error:'Not found'},isError:true};
    return page(second,'second');
  });
  const batch = await run({urls:[url.href,missing,second,url.href]});
  assert.equal(batch.isError,false);
  const {responseId,successful} = batch.details as {responseId:string;successful:number};
  assert.equal(successful,2);
  assert.deepEqual(attempts,[{url:url.href},{url:second,proxy}]);
  assert.deepEqual((batch.structuredContent as {urls:{url:string}[]}).urls.map(row=>row.url),[url.href,missing,second]);
  assert.equal(JSON.stringify(entries).includes('text of '),false);
  const get = (args:object) => run({responseId,...args},'get_search_content');
  assert.equal((await get({urlIndex:1})).isError,true);
  assert.equal((await get({urlIndex:3})).isError,true);
  assert.deepEqual((await get({urlIndex:0})).content,page(url.href,'first').content);
  await get({url:second,offset:10,limit:80});
  assert.deepEqual(lookups.at(-1),{responseId:'second',url:undefined,urlIndex:0,offset:10,limit:80});
  const find = await get({findText:'text'});
  const listing = JSON.stringify(find.content);
  assert.ok(listing.includes('text of ' + url.href) && listing.includes('text of ' + second));
  assert.equal(lookups.at(-1)?.findText,'text');
  entries.length=0;
  assert.equal((await get({urlIndex:0})).isError,true);
});

test('search and source checks route only requested pages and keep the original evidence', async t => {
  const {pi,dir,run} = profile(t);
  const inputs:Record<string,unknown>[] = [], reads:unknown[] = [];
  const api = withWebNetwork(pi,dir,{
    route:async ():Promise<Route>=>({kind:'direct'}), tunnel:async()=>undefined, read:async()=>assert.fail(),
  });
  const links = [url.href,url.href,'file:///a','https://localhost/path'].map(url=>({url}));
  const artifact = {sources:links,passages:[]};
  register(api,'web_search',params=>{
    inputs.push(params);
    return {content:[],details:{responseId:'search'},structuredContent:{
      queries:[{results:links}],fetchId:params.query==='inline'?'provider-cache':null}};
  });
  register(api,'source_check',params=>{
    inputs.push(params);
    return {content:[],details:{artifact,responseId:'check'}};
  });
  register(api,'fetch_content',params=>{
    if (params.urls) throw Error('simulated upstream interruption');
    reads.push(params.url);
    return page(String(params.url),'fetched');
  });
  await run({query:'normal'},'web_search');
  await run({claim:'normal'},'source_check');
  await run({query:'inline',includeContent:true},'web_search');
  assert.equal(reads.length,0);
  const search = await run({query:'full',includeContent:true},'web_search');
  assert.equal((search.structuredContent as {fetchId:string}).fetchId,'fetched');
  assert.equal(inputs.at(-1)?.includeContent,false);
  const check = await run({claim:'full',fetchContent:true},'source_check');
  assert.equal(inputs.at(-1)?.fetchContent,false);
  assert.equal((check.details as {artifact:unknown}).artifact,artifact);
  assert.equal((check.details as {fetchId:string}).fetchId,'fetched');
  assert.deepEqual(reads,[url.href,url.href]);
  await run({claim:'override',fetchContent:true,proxy:''},'source_check');
  assert.equal(inputs.at(-1)?.fetchContent,false);
  assert.equal('proxy' in inputs.at(-1)!,false);
  assert.deepEqual(reads,[url.href,url.href,url.href]);
  links.push({url:'https://other.example.org/'});
  const partial = await run({query:'keep the snippets',includeContent:true},'web_search');
  assert.deepEqual(partial.structuredContent,{queries:[{results:links}],fetchId:null});
  assert.equal((partial.details as {includeContent:boolean}).includeContent,false);
  assert.match(JSON.stringify(partial.content),/仅保留搜索结果/);
});

test('a common route keeps Pi batching, retrying just the verified page without shifting its neighbors', async t => {
  const {pi,dir,run} = profile(t);
  const urls = [url.href,'https://other.example.org/'];
  const calls:unknown[] = [], retries:string[] = [];
  const api = withWebNetwork(pi,dir,{
    route:async ():Promise<Route>=>({kind:'direct'}), tunnel:async()=>ip,
    read:async (_dir,job)=>{
      if ('url' in job) retries.push(job.url.href);
      return {result:page(url.href,'recovered')};
    },
  });
  const rows = urls.map(link=>({url:link,title:'Title',content:'page',error:null as string|null}));
  const native:Result = {content:[],details:{responseId:'native'},structuredContent:{responseId:'native',urls:rows}};
  register(api,'fetch_content',params=>{calls.push(params);return native;});
  register(api,'get_search_content',params=>{calls.push(params);return page(urls[1]!,'native');});
  assert.equal(await run({urls}),native);
  rows[0]!.error=rejection();
  const result = await run({urls});
  assert.deepEqual(calls,[{urls},{urls}]);
  assert.deepEqual(retries,[url.href]);
  assert.equal((result.details as {successful:number}).successful,2);
  const {responseId} = result.details as {responseId:string};
  await run({responseId,urlIndex:1},'get_search_content');
  assert.deepEqual(calls.at(-1),{responseId:'native',urlIndex:1,url:undefined});
});

test('cancelling a pending DNS check leaves no fallback read or saved result', async t => {
  const {pi,dir,run,entries} = profile(t);
  let begin!:()=>void, attempts=0;
  const pending = new Promise<undefined>(()=>{});
  const api = withWebNetwork(pi,dir,{
    route:async ():Promise<Route>=>({kind:'direct'}),
    tunnel:async()=>{begin();return pending;},
    read:async()=>{attempts++;return {result:page(url.href,'unused')};},
  });
  register(api,'fetch_content',()=>({isError:true,content:[],details:{error:rejection()}}));
  const ctrl = new AbortController();
  const started = new Promise<void>(resolve=>{begin=resolve;});
  const inflight = run({url:url.href},'fetch_content',ctrl.signal);
  await started;
  ctrl.abort();
  await assert.rejects(inflight,{name:'AbortError'});
  assert.equal(attempts,0);
  assert.deepEqual(entries,[]);
});

test('web failures preserve the cause without recording exception text, endpoints or credentials', async t => {
  const privateText = 'http://example:secret@127.0.0.1:1234/private';
  const dnsError = new Error('fetch failed at ' + privateText, {
    cause:Object.assign(new Error('internal host'),{code:'ENOTFOUND'}),
  });
  assert.equal(webProblem(dnsError),'DNS 解析失败');
  assert.equal(webProblem('HTTP 429: Slow down\nFallback options: proxy settings'),'HTTP 429');
  assert.equal(webProblem('curl exited with code 56 via ' + privateText + ': schannel: failed'),'TLS 连接失败（curl 56）');
  assert.equal(webProblem('Page appears to be JavaScript-rendered (content loads dynamically)'),'正文需动态加载');
  assert.equal(webProblem('Extracted content appears incomplete: 47 chars'),'正文提取不完整');
  assert.equal(webProblem('Could not extract readable content from HTML structure'),'无法提取正文');
  assert.equal(webProblem('Blocked internal address for localhost'),'地址检查拦截');
  assert.equal(webProblem(privateText),'未分类错误');

  const {pi,dir,run} = profile(t);
  const api = withWebNetwork(pi,dir,{
    route:async ():Promise<Route>=>({kind:'direct'}),
    tunnel:async()=>ip,
    read:async()=>{throw new Error('ECONNRESET '+privateText);},
  });
  let threw=true;
  register(api,'fetch_content',()=>{
    if (threw) throw dnsError;
    return {isError:true,details:{error:rejection()},content:[]};
  });
  for(const params of [{url:url.href},{urls:[url.href,'https://other.example.org/']}]) {
    const result=await run(params);
    assert.equal(result.isError,true);
    assert.deepEqual(result.details,{error:'DNS 解析失败'});
    assert.doesNotMatch(JSON.stringify(result),/127\.0\.0\.1|secret|private/);
  }
  threw=false;
  assert.deepEqual((await run({url:url.href})).details,{error:'连接被重置'});
});

test('partial native results keep successful text and scrub repeated transport errors in progress, history and details',async t=>{
  const {pi,dir,tools,entries}=profile(t);
  const api=withWebNetwork(pi,dir,{...network,route:async()=>({kind:'direct'})});
  const bad='https://other.example.org/doc?key=secret';
  const error='curl exited with code 35 via http://user:pass@127.0.0.1:7897/: schannel: failed Cookie: private';
  const urls=[{url:url.href,title:'Title',content:'original article',error:null},{url:bad,title:'',content:'',error}];
  const raw:Result={content:[{type:'text',text:'original article\n'+bad+' '+error}],
    details:{urls:[url.href,bad],successful:1},structuredContent:{urls}};
  const updates:unknown[]=[];
  api.registerTool({name:'fetch_content',execute:async(_id:string,_params:unknown,_signal:unknown,update:(p:Result)=>void)=>{
    update(raw);
    api.appendEntry('web-search-results',{urls});
    return raw;
  }} as unknown as ToolDefinition);
  const result=await tools.get('fetch_content')!.execute('id',{urls:[url.href,bad]},undefined,
    value=>updates.push(value),{} as ExtensionToolContext);
  assert.equal(updates.length,1);
  assert.equal(entries.length,1);
  for (const item of [result,...updates,...entries]) {
    const text=JSON.stringify(item);
    assert.match(text,/original article/);
    assert.match(text,/TLS 连接失败（curl 35）/);
    assert.doesNotMatch(text,/secret|pass@|private|127\.0\.0\.1|7897/);
  }
});

test('HTTP, extraction, challenges and cache validation are separate results in the live checker', async () => {
  const host='docs.example.org', input=[[host,/Example/]];
  const page = (body:string,error:string|null=null)=>({details:{responseId:'id'},
    structuredContent:{urls:[{url:'https://'+host+'/',content:body,error,status:200}]}});
  let content = page('', 'Extracted content appears incomplete');
  let reads=0;
  const call = async (name:string,args:{mode?:string})=>{
    if(name==='get_search_content') {
      reads++;
      return {details:{url:'https://'+host+'/'},content:[{type:'text',text:'unrelated'}]};
    }
    return args.mode==='raw' ? page('<html>Example private sample</html>') : content;
  };
  const first=(await checkPages(call,input)).pages[0];
  assert.equal(first.raw.status,200);
  assert.equal(first.raw.error,null);
  assert.equal(first.error,'正文提取不完整');
  assert.equal(first.cache,null);
  assert.equal(reads,0);
  assert.doesNotMatch(JSON.stringify(first),/private sample/);
  content=page('<title>百度安全验证</title>Example');
  assert.equal((await checkPages(call,input)).pages[0].error,'站点验证页');
  content=page('Example with article text');
  const last=(await checkPages(call,input)).pages[0];
  assert.equal(last.error,null);
  assert.equal(last.cache,false);
  assert.equal(last.cacheError,'缓存网址或内容不匹配');
});

const unparsed = 'Could not extract readable content from HTML structure';
const dynamic = (url:string) => ({url,title:'Docs',content:'',error:unparsed});
const sample = {title:'Docs',text:'Delayed article',links:'More — https://docs.example.org/details',truncated:false,status:200};

test('isolated Chromium loads delayed text and links, blocking writes and cross-origin requests',
  {skip:process.platform!=='win32'}, async t=>{
    const tmp=temporary();
    t.after(tmp.cleanup);
    const electron=createRequire(import.meta.url)('electron');
    const script=fileURLToPath(new URL('./web-render-fixture.mjs',import.meta.url));
    const env={...process.env,MIKU_WEB_CHECK_HOME:tmp.dir('reader')};
    const {stdout}=await promisify(execFile)(electron,[script],{env,timeout:25000,windowsHide:true});
    assert.match(stdout,/PASS isolated Chromium/);
  });

test('redirect shells and loading screens differ from short documents and API responses',()=>{
  assert.equal(htmlIssue('<html><head><script>location.replace("/next")</script></head><body></body></html>'),'脚本跳转页');
  assert.equal(htmlIssue('<html><meta http-equiv="refresh" content="0; url=/main"></html>'),'脚本跳转页');
  assert.equal(htmlIssue('<!DOCTYPE html><title>Docs</title><div id="root"></div><script src="/app.js"></script>'),'动态加载占位页');
  assert.equal(htmlIssue('<html><p>42</p><script>location.href="/here"</script></html>'),undefined);
  assert.equal(pageIssue({...dynamic(url.href),error:null,content:'加载中…'}),'动态加载占位页');
  assert.equal(pageIssue({...dynamic(url.href),error:null,content:'{"text":"Loading..."}',mimeType:'application/json'}),undefined);
  assert.equal(pageIssue({...dynamic(url.href),title:'百度安全验证'}),'站点验证页');
  assert.equal(pageIssue({...dynamic(url.href),content:'请完成安全验证'}),'站点验证页');
  assert.equal(pageIssue({...dynamic(url.href),error:null,mimeType:'text/html'}),'空白网页');
  assert.equal(pageIssue({...dynamic(url.href),error:null,mimeType:'text/html',status:204}),undefined);
  assert.equal(pageIssue({...dynamic(url.href),title:'Sign in to continue'}),'需要登录');
  assert.equal(pageIssue({...dynamic(url.href),status:403}),undefined);
  assert.equal(pageIssue({...dynamic(url.href),mimeType:'application/pdf'}),undefined);
});

test('the browser requires fresh public DNS or the exact previously verified TUN address',async()=>{
  const internet = '93.184.216.34';
  assert.equal(renderAddress([internet]),internet);
  assert.equal(renderAddress(['2606:4700:4700::1111',internet]),internet);
  for (const address of [ip,'0.0.0.0','127.0.0.1','192.168.1.1','10.1.2.3','169.254.169.254','fe80::1',
    '::ffff:127.0.0.1','fd00::1','::1','2002:7f00::1','2001:db8::1','example.org'])
    assert.equal(renderAddress([internet,address]),undefined);
  assert.equal(renderAddress([ip],ip),ip);
  assert.equal(renderAddress(['198.18.0.69'],ip),undefined);
  assert.equal(renderAddress([ip,internet],ip),undefined);
  assert.equal(renderAddress(['127.0.0.1'],'127.0.0.1'),undefined);
  assert.deepEqual(await renderPage(new URL('file:///example.org')),{error:'blocked'});
  await assert.rejects(renderPage(url,undefined,undefined,AbortSignal.abort()),{name:'AbortError'});
});

test('only readable public HTML is rendered, with real Pi continuation and search on the rendered text',async t=>{
  const {pi,dir,run,entries}=profile(t);
  let renders=0;
  let row=dynamic(url.href);
  const api=withWebNetwork(pi,dir,{
    ...network,route:async():Promise<Route>=>({kind:'direct'}),
    render:async()=>{
      renders++;
      return {...sample,text:'A'.repeat(30000)+'continuation needle'};
    },
  });
  register(api,'fetch_content',()=>({isError:!!row.error,content:[],structuredContent:{urls:[row]},details:{error:row.error}}));
  register(api,'get_search_content',()=>({isError:true,content:[],details:{error:'Not found'}}));
  for(const opts of [{mode:'raw'},{mode:'extract'},{auth:true},{forceClone:true}])
    await run({url:url.href,...opts});
  for(const error of ['HTTP 403','HTTP 429','ECONNRESET','The operation was aborted.','Blocked internal address for docs.example.org: 127.0.0.1']) {
    row={...row,error};
    await run({url:url.href});
  }
  row={...dynamic(url.href),title:'百度安全验证'};
  assert.deepEqual((await run({url:url.href})).details,{error:'站点验证页'});
  assert.equal(renders,0);
  row=dynamic(url.href);
  const result=await run({url:url.href,mode:'answer',answerModel:'stale',prompt:'summarize'});
  assert.equal(renders,1);
  const {responseId,rendered}=result.details as {responseId:string;rendered:boolean};
  assert.ok(rendered);
  assert.match(JSON.stringify(result.content),/get_search_content/);
  const next = await run({responseId,offset:30000},'get_search_content');
  assert.match(JSON.stringify(next.content),/continuation needle/);
  assert.match(JSON.stringify(next.content),/docs.example.org\/details/);
  assert.match(JSON.stringify((await run({responseId,findText:'needle'},'get_search_content')).content),/needle/);
  entries.length=0;
  assert.equal((await run({responseId},'get_search_content')).isError,true);
  assert.equal(renders,1);
});

test('a mixed batch renders only the placeholder and keeps the original successful page and indexes', async t=>{
  const {pi,dir,run}=profile(t);
  const other='https://other.example.org/';
  const seen:string[]=[];
  const api=withWebNetwork(pi,dir,{
    ...network,route:async():Promise<Route>=>({kind:'direct'}),
    render:async u=>{seen.push(u.href);return sample;},
  });
  const ready = {url:other,title:'small',content:'ok',error:null};
  register(api,'fetch_content',()=>({content:[],details:{responseId:'shared'},structuredContent:{urls:[ready,dynamic(url.href)]}}));
  register(api,'get_search_content',params=>params.responseId==='shared'?page(other,'shared'):
    {isError:true,content:[],details:{error:'Not found'}});
  const batch = await run({urls:[other,url.href]});
  const {responseId,successful}=batch.details as {responseId:string;successful:number};
  assert.equal(successful,2);
  assert.deepEqual(seen,[url.href]);
  assert.match(JSON.stringify((await run({responseId,urlIndex:0},'get_search_content')).content),/other\.example/);
  assert.match(JSON.stringify((await run({responseId,urlIndex:1},'get_search_content')).content),/Delayed article/);
});

test('the browser follows a verified tunnel and cancellation never publishes a late document',async t=>{
  const {pi,dir,run,entries}=profile(t);
  const proxy='http://127.0.0.1:8080';
  const controller=new AbortController();
  const seen:unknown[]=[];
  const api=withWebNetwork(pi,dir,{
    route:async():Promise<Route>=>({kind:'proxy',url:proxy}),tunnel:async()=>ip,
    read:async()=>({result:{content:[],isError:true,details:{error:unparsed},structuredContent:{urls:[dynamic(url.href)]}}}),
    render:async (u,p,a)=>{seen.push([u.href,p,a]);controller.abort();return sample;},
  });
  register(api,'fetch_content',()=>({content:[],details:{error:rejection()},isError:true}));
  await assert.rejects(run({url:url.href},'fetch_content',controller.signal),{name:'AbortError'});
  assert.deepEqual(seen,[[url.href,proxy,ip]]);
  assert.deepEqual(entries,[]);
});


test('a cached partial result does not repeat a native proxy failure in listings or research slices',async t=>{
  const {pi,dir,run}=profile(t);
  const api=withWebNetwork(pi,dir,{...network,route:async()=>({kind:'direct'})});
  const error='ECONNREFUSED http://127.0.0.1:7711\nCookie: secret';
  const artifact={id:'test-research',timestamp:Date.now(),sources:[],errors:[{query:'test',error}]};
  api.appendEntry('web-search-results',{type:'research',id:artifact.id,timestamp:artifact.timestamp,artifact});
  register(api,'get_search_content',args=>args.responseId===artifact.id ?
    {content:[{type:'text',text:JSON.stringify(artifact)}],details:{type:'research'}} :
    {content:[{type:'text',text:'0: Article (100 chars)\n1: Other?key=secret (error: '+error+')\n2: More (100 chars)'}],
      details:{title:'3 stored URLs'}});
  for (const responseId of ['batch',artifact.id]) {
    const reply=await run({responseId},'get_search_content');
    const text=JSON.stringify(reply.content);
    assert.doesNotMatch(text,/secret|127\.0\.0\.1|7711/);
    assert.match(text,/连接被拒绝/);
    if (responseId==='batch') assert.match(text,/Article.*More/);
  }
});
