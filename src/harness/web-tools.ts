import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { TObject } from 'typebox';
import { blockedAddress, network, webTarget, type Result } from './web-network.js';
import { pageIssue, type Page } from './web-page.js';
import { webViews, type ViewRequest } from './web-views.js';
import { imageReply, candidates, embeddedPictures, pictureList, WebImages, visualParameters, regionOf, type ShareTarget } from './web-images.js';
import { renderPage, type Rendered } from './web-render.js';
import { webProblem } from './web-problem.js';
import { cancellable, type Route } from './web-route.js';

type Params = Record<string, unknown>;
type WebNetwork = typeof network & {render?:typeof renderPage};
type Reference = {url:string; responseId?:string; urlIndex:number; error?:string};
type Batch = { id:string; pages:Reference[] };
const batchType = 'miku-web-pages';
const unsafe = '无法确认虚拟地址对应的网络路径，未读取网页正文。请区分搜索摘要和原文。';
const noRoute = '无法确认 Windows 代理设置，已停止本次网页读取。请稍后重试。';
const failure = (error:string): Result => ({isError:true, content:[{type:'text',text:error}], details:{error}});
const details = (result: Result) => result.details as {error?:string; responseId?:string; artifact?:{sources:{url:string}[]}};
const urlsOf = (result: Result) => (result.structuredContent as {urls?:Page[]} | undefined)?.urls;

function renderedResult(pi:ExtensionAPI, url:string, doc:Rendered, images?:WebImages):Result {
  if ('error' in doc) {
    if (doc.error==='challenge') return failure('站点验证页');
    if (doc.error==='login') return failure('需要登录，未继续读取。');
    if (doc.error==='blocked') return failure('地址检查拦截，未继续加载。');
    if (doc.status) return failure('HTTP '+doc.status);
    const reason=webProblem(doc.error);
    return failure(reason==='未分类错误' ? '无法取得渲染后的正文。' : reason);
  }
  const row:Page = {url,title:doc.title,content:doc.text,error:null,status:doc.status,rendered:true};
  const problem = pageIssue(row);
  if (problem || !doc.text.trim()) return failure(problem || '空白网页');
  if (doc.truncated) row.content+='\n[页面过长，已截断]';
  const pictures=candidates(url,doc.images || []);
  if (pictures.length) {
    images?.note(url,pictures);
    row.content+='\n\n网页图片\n'+pictureList(pictures.slice(0,6));
  }
  if (doc.links) row.content+='\n\n相关链接\n'+doc.links;
  const responseId='render-'+randomUUID();
  // Pi's supported inline fetch entry lets its own cache reader handle
  // pagination, findText and restored sessions. Never store the raw DOM.
  pi.appendEntry('web-search-results',{id:responseId,type:'fetch',timestamp:Date.now(),urls:[row]});
  const text=row.content.slice(0,30000)+(row.content.length>30000 ?
    '\n使用 get_search_content({responseId:"'+responseId+'",offset:30000}) 继续阅读。' : '');
  return {content:[{type:'text',text}], structuredContent:{responseId,urls:[row]} as Result['structuredContent'],
    details:{responseId,urls:[url],urlCount:1,successful:1,totalChars:row.content.length,title:row.title,rendered:true}};
}

async function defaultRouting(directory: string) {
  if (process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.ALL_PROXY) return false;
  try {
    const config = JSON.parse(await readFile(join(directory,'web-search.json'),'utf8'));
    return config && !Array.isArray(config) && typeof config === 'object' &&
      Object.keys(config).every(key => key === 'searchRouting');
  } catch { return false; }
}

// Leave authentication, caller-selected proxies, media analysis and model calls to Pi.
// Optional defaults supplied by tool bridges have the same meaning as omitted fields.
function pageUrls(input: Params) {
  if (input.forceClone || input.auth || [input.prompt,input.timestamp,input.model,input.answerModel].some(p=>typeof p === 'string' && p.trim()) ||
      (input.frames && input.frames !== 1) ||
      (input.redirects !== undefined && input.redirects !== 'same-origin') ||
      (input.mode !== undefined && !['readable','raw','extract'].includes(String(input.mode)))) return;
  const urls = Array.isArray(input.urls) ? input.urls.filter((s): s is string => typeof s === 'string' && !!s.trim()).map(s=>s.trim()) : [];
  if (!urls.length && typeof input.url === 'string' && input.url.trim()) urls.push(input.url.trim());
  if (urls.length) return [...new Set(urls)];
}

// Keep Pi's individual page caches. Only a small ordered index, never a
// second copy of the pages, is added to the current conversation.
function batchResult(pi:ExtensionAPI, urls:string[], results:Result[], shared?:Result): Result {
  const pages: Reference[] = [];
  const rows = results.map((result,i) => {
    const meta = details(result);
    const urlIndex = result === shared ? i : 0;
    const row = urlsOf(result)?.[urlIndex];
    const url = urls[i]!;
    const error = meta?.error || row?.error || (result.isError ? '页面读取失败' : undefined);
    pages.push({url, responseId:meta?.responseId, urlIndex, error});
    return row ?? {url, title:'', content:'', error:error || null};
  });
  const successful = pages.filter(p=>!p.error).length;
  const responseId = successful ? 'pages-' + randomUUID() : undefined;
  if (responseId) pi.appendEntry(batchType,{id:responseId,pages});
  const lines = rows.map((row,i) => {
    const info = pages[i]!.error || (row.extraction ? JSON.stringify(row.extraction) : row.title || '已读取');
    return '[' + i + '] ' + row.url + ' · ' + info;
  });
  if (responseId) lines.push('使用 get_search_content 的 responseId "' + responseId + '" 和 urlIndex 按序号读取原文。');
  const content:Result['content']=[{type:'text',text:lines.join('\n')}];
  results.forEach((result,i)=>{
    const id=(result.details as {pictureId?:string})?.pictureId;
    const pixels=result.content.filter(p=>p.type==='image');
    if (id || pixels.length) content.push({type:'text',text:'['+i+'] '+(id?'图片编号 '+id:'图片')+(pixels.length?'':'（未传入像素）')},...pixels);
  });
  return {content, isError:successful === 0,
    structuredContent:{responseId:responseId ?? null, urls:rows} as Result['structuredContent'],
    details:{responseId,urls,urlCount:urls.length,successful,totalChars:rows.reduce((n,row)=>n+row.content.length,0)}};
}

async function readEach(count:number, readOne:(index:number)=>Promise<Result>, signal?:AbortSignal) {
  let cursor = 0;
  const results:Result[] = [];
  // Bound the number of simultaneous decoders/threads even for a long list.
  await Promise.all(Array.from({length:Math.min(3,count)},async()=>{
    while (cursor < count) {
      signal?.throwIfAborted();
      const index = cursor++;
      try { results[index] = await readOne(index); }
      catch (error) { signal?.throwIfAborted(); results[index] = failure(webProblem(error)); }
    }
  }));
  signal?.throwIfAborted();
  return results;
}

async function retrieve(input:Params, context:ExtensionToolContext, call:(p:Params)=>Promise<Result>,
    directory:string, net:typeof network, signal?:AbortSignal): Promise<Result> {
  let params = input;
  const id = input.responseId;
  if (typeof id === 'string' && id.startsWith('pages-')) {
    const entry = context.sessionManager.getBranch().findLast(e=>e.type === 'custom' &&
      e.customType === batchType && (e.data as Batch)?.id === id);
    if (entry?.type !== 'custom') return failure('本次会话中没有这组网页。');
    const {pages} = entry.data as Batch;
    const index = input.url !== undefined ? pages.findIndex(p=>p.url === input.url) : input.urlIndex;
    if (index === undefined) {
      // Preserve Pi's default index listing and cross-page findText behavior.
      if (input.findText === undefined) return {content:[{type:'text',text:pages.map((p,i)=>'['+i+'] '+p.url).join('\n')+
        '\n请指定 urlIndex 读取对应网页，或用 findText 搜索所有网页。'}],details:{responseId:id}};
      const results = await readEach(pages.length,urlIndex=>
        retrieve({...input,urlIndex},context,call,directory,net,signal),signal);
      const lines = results.map((result,i)=>{
        const body = result.content.map(c=>c.type === 'text' ? c.text : '').join('\n');
        return '[' + i + '] ' + pages[i]!.url + '\n' + body;
      });
      const text = lines.join('\n\n');
      return {content:[{type:'text',text:text.length > 30000 ? text.slice(0,29930)+'\n结果已截断，请指定 urlIndex 继续查找。' : text}],
        isError:results.every(r=>r.isError),details:{responseId:id}};
    }
    const page = typeof index === 'number' && pages[index];
    if (!page) return failure('网页序号超出范围。');
    if (page.error || !page.responseId) return failure(page.error || '这一页没有缓存。');
    params = {...input, responseId:page.responseId, urlIndex:page.urlIndex, url:undefined};
  }
  signal?.throwIfAborted();
  const original = await call(params);
  if (details(original)?.error !== 'Not found' || !params.responseId) return original;
  // The original plugin instance sees a worker's new cache references after reload.
  const entry = context.sessionManager.getBranch().findLast(e => {
    if (e.type !== 'custom' || e.customType !== 'web-search-results') return false;
    const data = e.data as {id?:string; fetchCache?:unknown; urls?:unknown} | undefined;
    return data?.id === params.responseId && (data?.fetchCache || data?.id?.startsWith('render-') && Array.isArray(data.urls));
  });
  if (!entry) return original;
  try { return (await net.read(directory, {entry,params}, signal)).result; }
  catch (error) { signal?.throwIfAborted(); return failure('无法读取网页缓存（' + webProblem(error) + '）。'); }
}

async function readPages(urls:string[], opts:Params, fetch:(args:Params)=>Promise<Result>, pi:ExtensionAPI,
    directory:string, net:WebNetwork, signal?:AbortSignal, visual?:ViewRequest):Promise<Result> {
  const targets = urls.map(raw=>webTarget(raw,true));
  const routes = await Promise.all(targets.map(async (url): Promise<Route | undefined> => {
    if (!url) return;
    try { return await net.route(url,signal); }
    catch { signal?.throwIfAborted(); return {kind:'unknown'}; }
  }));
  signal?.throwIfAborted();
  const readable = opts.mode === undefined || opts.mode === 'readable';
  const issue = (row:Page|undefined) => readable && row ? pageIssue(row) : undefined;
  const proxyFor = (route?:Route) => route?.kind === 'proxy' ? route.url : undefined;
  const request = (args:Params, proxy?:string) => fetch(proxy ? {...opts,...args,proxy} : {...opts,...args});
  // Keep Pi's native batch, content format and pagination on a common route.
  // Only retry the individual pages rejected for synthetic addresses.
  let shared:Result | undefined;
  const first = routes[0];
  const splitImages=visual && readable && (visual.view==='image' || targets.some(u=>u && /\.(png|jpe?g|gif|webp)$/i.test(u.pathname)));
  if (!splitImages && urls.length > 1 && first && first.kind !== 'unknown' &&
      routes.every(r=>r?.kind === first.kind && proxyFor(r) === proxyFor(first))) {
    try { shared = await request({urls},proxyFor(first)); }
    catch (error) { signal?.throwIfAborted(); return failure(webProblem(error)); }
    signal?.throwIfAborted();
    const rows = urlsOf(shared);
    if (visual && readable) for (const row of rows??[]) {
      if (!row.error && webTarget(row.url)) visual.images.note(row.url,embeddedPictures(row.url,row.content));
    }
    if (!rows?.some((row,i)=>targets[i] && (blockedAddress(targets[i],row.error) || issue(row) ||
        visual && readable && row.mimeType?.startsWith('image/')))) return shared;
  }
  const readOne = async (index:number) => {
    const url = targets[index], route = routes[index];
    if (route?.kind === 'unknown') return failure(noRoute);
    const proxy = proxyFor(route);
    let result = shared ?? await request({url:urls[index]},proxy);
    if (!url) return result;
    let row = urlsOf(result)?.[shared ? index : 0];
    // Native batches omit the pixels for image URLs without a filename extension.
    if (shared && visual && readable && row?.mimeType?.startsWith('image/') && !row.error) {
      result = await request({url:urls[index]},proxy);
      row = urlsOf(result)?.[0];
    }
    const error = row?.error || details(result)?.error;
    let address:string|undefined;
    if (blockedAddress(url,error)) {
      if (url.protocol !== 'https:') return failure('虚拟地址不支持明文读取，请使用网站的 HTTPS 链接。');
      signal?.throwIfAborted();
      address = await cancellable(net.tunnel(url,error),signal);
      if (!address) return failure(unsafe);
      const options:Params = {url:url.href,redirects:'same-origin'};
      if (opts.mode) options.mode = opts.mode;
      if (opts.mode === 'extract') options.fields = opts.fields;
      const reply = await net.read(directory,{url,address,proxy,params:options},signal);
      signal?.throwIfAborted();
      if (reply.saved) pi.appendEntry('web-search-results',reply.saved);
      result = reply.result;
      row = urlsOf(result)?.[0];
    }
    if (visual?.view && (result.isError || row?.error || !row))
      return failure(webProblem(row?.error || details(result)?.error));
    if (visual && row && !row.error && !result.isError) {
      if (visual.view==='images' || visual.view==='screenshot') {
        if (!net.render) return failure('未启用网页渲染。');
        return webViews(visual,row,url,proxy,address,net.render,signal);
      }
      if (readable && row.mimeType?.startsWith('image/'))
        return imageReply(result,url.href,visual.images,visual.vision);
      if (visual.view==='image') return failure('此链接未返回可用的图片。');
      if (readable && !shared) visual.images.note(url.href,embeddedPictures(url.href,row.content));
    }
    const reason = issue(row);
    if (!reason) return result;
    if (reason==='站点验证页' || reason==='需要登录') return failure(reason);
    if (!net.render || !webTarget(url.href)) return row?.error ? result : failure(reason);
    signal?.throwIfAborted();
    const doc = await net.render(url,proxy,address,signal);
    signal?.throwIfAborted();
    if ('error' in doc && doc.error==='unavailable') return row?.error ? result : failure(reason);
    return renderedResult(pi,urls[index]!,doc,visual?.images);
  };
  const results = await readEach(urls.length,readOne,signal);
  return urls.length === 1 ? results[0]! : batchResult(pi,urls,results,shared);
}

export function withWebNetwork(pi: ExtensionAPI, directory: string, net:WebNetwork = {...network,render:renderPage}, target?:ShareTarget): ExtensionAPI {
  const images=new WebImages(target);
  pi.on?.('session_tree',()=>images.clear());
  pi.on?.('session_shutdown',()=>images.clear());
  let fetchPage: ToolDefinition | undefined;
  function adapt(tool: ToolDefinition): ToolDefinition['execute'] {
    return async (id, value, signal, update, context) => {
      const call = (params: unknown) => tool.execute(id, params, signal, update, context);
      if (!value || typeof value !== 'object') return call(value);
      const input = value as Params;
      if (tool.name === 'get_search_content') return retrieve(input, context, call, directory, net, signal);
      const fetching = tool.name==='fetch_content';
      if (fetching && input.share!==undefined) {
        if (Object.keys(input).some(key=>key!=='share' && input[key]!==undefined)) return failure('分享图片时只传 share 编号。');
        return images.share(input.share,signal);
      }
      const visual = fetching && (input.view!==undefined || input.region!==undefined);
      if (visual && (input.proxy!==undefined || !await defaultRouting(directory))) return failure('自定义网络设置下不使用内置视觉读取。');
      const search = tool.name === 'web_search', check = tool.name === 'source_check';
      if ((search && !input.includeContent) || (check && !input.fetchContent) ||
          (input.proxy !== undefined && input.proxy !== false) || !fetchPage) return call(input);
      if (!visual && !await defaultRouting(directory)) return call(input);
      signal?.throwIfAborted();

      const read = (urls:string[], opts:Params = {}, view?:ViewRequest) => readPages(urls,opts,
        args=>fetchPage!.execute(id,args,signal,update,context),pi,directory,net,signal,view);
      if (!search && !check) {
        const urls = pageUrls(input);
        const region=regionOf(input.region);
        const view=input.view;
        if (visual && (!urls || !urls.every(u=>webTarget(u)) || (input.mode && input.mode!=='readable') ||
          !['image','images','screenshot'].includes(String(view)) || (view!=='image' && urls.length!==1) ||
          (input.region!==undefined && (!region || view!=='screenshot'))))
          return failure('请使用公开 HTTPS 链接。截图区域需在 1280×800 视口内。');
        if (!urls || !urls.some(u=>webTarget(u,true))) return call(input);
        const options = {...input}; delete options.url; delete options.urls;
        delete options.view; delete options.region;
        if (visual) options.redirects='same-origin';
        if (view==='images' || view==='screenshot') options.mode='raw';
        return read(urls,options,{images,view,region,vision:context.model?.input?.includes('image')??true});
      }

      // The plugin's automatic page fetches do not call the registered fetch_content tool.
      // Keep the search/assessment itself native; route the optional page reads here.
      const result = await call({...input,[search?'includeContent':'fetchContent']:false});
      if (result.isError) return result;
      const content = result.structuredContent as {fetchId?:string;queries?:{results:{url:string}[]}[]} | undefined;
      if (search && content?.fetchId) return result;
      const links = search ? content?.queries?.flatMap(q=>q.results.map(r=>r.url))
        : details(result)?.artifact?.sources?.slice(0,5).map(source=>source.url);
      const urls = [...new Set(links?.filter(link=>webTarget(link,true)))];
      if (!urls.length) return result;
      const pages = await read(urls).catch(error => {
        signal?.throwIfAborted();
        return failure(webProblem(error));
      });
      const fetchId = pages.isError ? undefined : details(pages)?.responseId;
      const intro = pages.isError ? '网页正文读取失败，仅保留搜索结果。' :
        search ? '以下为网页读取结果。' : '以下为网页读取结果，原核查结论仅基于搜索结果。';
      return {...result,
        content:[...result.content,{type:'text',text:intro}, ...pages.content],
        details:{...details(result),fetchId, includeContent:!!fetchId},
        structuredContent:search && content ? {...content,fetchId:fetchId ?? null} : result.structuredContent};
    };
  }
  return {...pi, registerTool(definition) {
    const tool = definition as unknown as ToolDefinition;
    if (tool.name === 'fetch_content') fetchPage = tool;
    if (!['fetch_content','get_search_content','web_search','source_check'].includes(tool.name)) return pi.registerTool(definition);
    const parameters=tool.name==='fetch_content' && tool.parameters ?
      {...tool.parameters,properties:{...(tool.parameters as TObject).properties,...visualParameters(!!target)}} : tool.parameters;
    pi.registerTool({...tool,parameters,execute:adapt(tool)});
  }};
}
