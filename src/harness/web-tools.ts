import { randomUUID } from 'node:crypto';
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { TObject } from 'typebox';
import { blockedAddress, network, webTarget, type Result } from './web-network.js';
import { pageIssue, type Page } from './web-page.js';
import { webViews, galleryPage, type ViewRequest } from './web-views.js';
import { imageFile, imageTooLarge } from '../images.js';
import { imageReply, originalReply, candidates, embeddedPictures, pictureList, WebImages, visualParameters, regionOf, type ShareTarget } from './web-images.js';
import { renderPage, type Rendered } from './web-render.js';
import { cleanWebData, cleanWebResult, webProblem } from './web-problem.js';
import { cancellable, routePolicy, searchPlan, webConfig, type WebConfig, type Route } from './web-route.js';

type Params = Record<string, unknown>;
type WebNetwork = typeof network & {render?:typeof renderPage; original?:typeof renderPage};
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

// An explicit auxiliary model or media request retains its native semantics.
function nativeAnswer(config:WebConfig) {
  return config.fetch?.defaultMode==='answer' || config.fetch?.allowedModes?.includes('answer');
}

function normalizePage(input:Params,config:WebConfig,urls:string[]):Params {
  if (nativeAnswer(config) || input.timestamp || input.forceClone ||
      !urls.length || urls.some(raw=>{
        const url=webTarget(raw,true);
        return !url || /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com|vimeo\.com)$/i.test(url.hostname) ||
          imageFile.test(url.pathname) || /\.(mp[34]|m4v|mov|webm|avi|mkv|wav|ogg|pdf)$/i.test(url.pathname);
      })) return input;
  if (input.mode!=='answer' && !(input.prompt && (!input.mode || input.mode==='readable'))) return input;
  const {prompt:_prompt,answerModel:_answerModel,model:_model,...rest}=input;
  return {...rest,mode:'readable'};
}

function urlsFrom(input:Params) {
  const urls = Array.isArray(input.urls) ? input.urls.filter((s): s is string => typeof s === 'string' && !!s.trim()).map(s=>s.trim()) : [];
  if (!urls.length && typeof input.url === 'string' && input.url.trim()) urls.push(input.url.trim());
  return [...new Set(urls)];
}

function ordinaryPage(input: Params) {
  if (input.forceClone || input.auth || [input.prompt,input.timestamp,input.model,input.answerModel].some(p=>typeof p === 'string' && p.trim()) ||
      (input.frames && input.frames !== 1) ||
      (input.redirects !== undefined && input.redirects !== 'same-origin') ||
      (input.mode !== undefined && !['readable','raw','extract'].includes(String(input.mode)))) return;
  return true;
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
    const cause = meta?.error || row?.error || (result.isError ? '页面读取失败' : undefined);
    const error = cause && webProblem(cause);
    pages.push({url, responseId:meta?.responseId, urlIndex, error});
    return row ?? {url, title:'', content:'', error:error || null};
  });
  const successful = pages.filter(p=>!p.error).length;
  const responseId = pages.some(p=>p.responseId && !p.error) ? 'pages-' + randomUUID() : undefined;
  if (responseId) pi.appendEntry(batchType,cleanWebData({id:responseId,pages}));
  const lines = rows.map((row,i) => {
    const info = pages[i]!.error || (row.extraction ? JSON.stringify(row.extraction) : row.title || '已读取');
    return '[' + i + '] ' + row.url + ' · ' + info;
  });
  if (responseId) lines.push('使用 get_search_content 的 responseId "' + responseId + '" 和 urlIndex 按序号读取原文。');
  const content:Result['content']=[{type:'text',text:lines.join('\n')}];
  const pictureIds:(string|null)[]=[];
  results.forEach((result,i)=>{
    const id=(result.details as {pictureId?:string})?.pictureId;
    const pixels=result.content.filter(p=>p.type==='image');
    for (const pixel of pixels) pictureIds.push(id??null);
    if (id || pixels.length) content.push({type:'text',text:'['+i+'] '+(id?'图片编号 '+id:'图片')+(pixels.length?'':'（未传入像素）')},...pixels);
  });
  return {content, isError:successful === 0,
    structuredContent:{responseId:responseId ?? null, urls:rows} as Result['structuredContent'],
    details:{responseId,urls,urlCount:urls.length,successful,...(pictureIds.length && {pictureIds}),totalChars:rows.reduce((n,row)=>n+row.content.length,0)}};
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
  // Native research retrieval may return an arbitrary slice of serialized
  // errors. Page through the sanitized session entry in that case.
  const research=(original.details as {type?:string})?.type==='research';
  if ((!research && details(original)?.error !== 'Not found') || !params.responseId) return cleanWebResult(original);
  // The original plugin instance sees a worker's new cache references after reload.
  const entry = context.sessionManager.getBranch().findLast(e => {
    if (e.type !== 'custom' || e.customType !== 'web-search-results') return false;
    const data = e.data as {id?:string; fetchCache?:unknown; urls?:unknown; artifact?:{errors?:unknown[]}} | undefined;
    if (data?.id !== params.responseId) return false;
    return research ? !!data?.artifact?.errors?.length : data?.fetchCache || data?.id?.startsWith('render-') && Array.isArray(data.urls);
  });
  if (!entry) return cleanWebResult(original);
  try { return cleanWebResult((await net.read(directory, {entry:cleanWebData(entry),params}, signal)).result); }
  catch (error) { signal?.throwIfAborted(); return failure('无法读取网页缓存（' + webProblem(error) + '）。'); }
}

async function readPages(urls:string[], opts:Params, fetch:(args:Params)=>Promise<Result>, pi:ExtensionAPI,
    directory:string, net:WebNetwork, signal?:AbortSignal, visual?:ViewRequest):Promise<Result> {
  const targets = urls.map(raw=>webTarget(raw,true));
  const routes = await Promise.all(targets.map(async (url): Promise<Route | undefined> => {
    if (!url || visual?.failed?.has(url.href)) return;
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
  const splitImages=visual && readable && (visual.view==='image' || targets.some(u=>u && imageFile.test(u.pathname)));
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
    const original = net.original && visual && readable && url?.protocol==='https:' ?
      async () => {
        const doc=await net.original!(url,proxy,undefined,signal,{view:'original'});
        if ('error' in doc) return failure(doc.status ? 'HTTP '+doc.status : doc.error==='image-size'? imageTooLarge : doc.error==='image' ?
          '此链接未返回可用的图片。' : webProblem(doc.error));
        if (!doc.original) return failure('此链接未返回可用的图片。');
        return originalReply(url.href,doc.original,visual.images,visual.vision,signal);
      } : undefined;
    if (original && (visual?.view==='image' || imageFile.test(url!.pathname))) return original();
    let result = shared ?? await request({url:urls[index]},proxy);
    if (!url) return result;
    let row = urlsOf(result)?.[shared ? index : 0];
    // Native batches omit the pixels for image URLs without a filename extension.
    if (!original && shared && visual && readable && row?.mimeType?.startsWith('image/') && !row.error) {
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
      if (reply.saved) pi.appendEntry('web-search-results',cleanWebData(reply.saved));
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
        return original ? original() : imageReply(result,url.href,visual.images,visual.vision);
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
  const results = await readEach(urls.length,async index=>{
    const url=urls[index]!;
    if (visual?.failed?.has(url)) return failure('HTTP 404');
    const result=await readOne(index);
    if (visual?.failed && webProblem(details(result)?.error || urlsOf(result)?.[0]?.error)==='HTTP 404')
      visual.failed.add(url);
    return result;
  },signal);
  return urls.length === 1 ? results[0]! : batchResult(pi,urls,results,shared);
}

type Call = (args:Params)=>Promise<Result>;
const routesDiffer = '目标需要不同的网络路径，请分别请求。';
const unknownService = '无法确认搜索服务的网络路径，请检查联网配置。';

async function routedCall(call:Call, params:Params, urls:URL[], route:typeof network.route, signal?:AbortSignal, primary?:string) {
  if (!urls.length) return call(params);
  const choices=await Promise.all(urls.map(u=>route(u,signal)));
  signal?.throwIfAborted();
  const first=choices[0]!;
  if (first.kind==='unknown') return failure(noRoute);
  if (choices.some(c=>c.kind!==first.kind || c.kind==='proxy' && first.kind==='proxy' && c.url!==first.url)) {
    if (!primary) return failure(routesDiffer);
    params={...params,provider:primary};
  }
  return call(first.kind==='proxy' ? {...params,proxy:first.url} : params);
}

export function withWebNetwork(pi:ExtensionAPI,directory:string,net:WebNetwork={...network,render:renderPage,original:renderPage},target?:ShareTarget,legacy=false,checkCache?:()=>void):ExtensionAPI {
  let initial:WebConfig={};
  try {initial=webConfig(directory);} catch { /* Invalid settings are rejected before execution. */ }
  const aliases=initial.toolNames;
  const names=new Map(Object.entries({webSearch:'web_search',fetchContent:'fetch_content',sourceCheck:'source_check',getSearchContent:'get_search_content'})
    .map(([key,name])=>[aliases?.[key]?.trim()||name,name]));
  const images=new WebImages(target);
  pi.on?.('session_tree',()=>images.clear());
  pi.on?.('session_shutdown',()=>images.clear());
  let fetchPage:ToolDefinition|undefined;

  function adapt(tool:ToolDefinition,name:string):ToolDefinition['execute'] {
    return async (id,value,signal,update,context)=>{
      signal?.throwIfAborted();
      checkCache?.();
      if (!value || typeof value!=='object') return failure('联网工具参数无效。');
      const input={...value} as Params;
      delete input.proxy;
      const progress:typeof update=update ? event=>update(cleanWebResult(event)) : undefined;
      const call:Call=p=>tool.execute(id,p,signal,progress,context);
      const fetching=name==='fetch_content';
      if (name==='get_search_content') return retrieve(input,context,call,directory,net,signal);
      if (fetching && input.share!==undefined) {
        if (Object.keys(input).some(key=>key!=='share' && input[key]!==undefined)) return failure('分享图片时只传 share 编号。');
        return images.share(input.share,signal);
      }
      const config=webConfig(directory);
      const policy=routePolicy(config,net.route);
      if (policy.invalid) return failure('联网配置无效');
      const visual=fetching && (input.view!==undefined || input.region!==undefined || input.imageOffset!==undefined || input.imageListId!==undefined || input.indices!==undefined || input.dynamic!==undefined);
      const restricted=legacy || policy.restricted;
      if (visual && restricted) return failure('当前网页访问策略不支持内置视觉读取。');
      const render:WebNetwork['render']=net.render===renderPage ? ((u,p,a,s,v)=>renderPage(u,p,a,s,v,policy.route)) : net.render;
      const routed:WebNetwork={...net,route:policy.route,render};
      if (restricted) {
        routed.render=undefined;
        routed.tunnel=async()=>undefined;
      }
      const read = (urls:string[], opts:Params = {}, view?:ViewRequest) => readPages(urls,opts,
        args=>fetchPage!.execute(id,args,signal,progress,context),pi,directory,routed,signal,view);
      if (fetching) {
        if (input.indices!==undefined || (input.view==='image' && input.imageListId!==undefined)) {
          if (input.view!=='image' || policy.nativeOnly || !input.imageListId ||
              Object.keys(input).some(k=>!['view','imageListId','indices'].includes(k) && input[k]!==undefined))
            return failure('请只用 view="image"、imageListId 和 indices 选择图片。');
          const {urls,failed}=images.pick(input.imageListId,input.indices);
          return read(urls,{mode:'readable',redirects:'same-origin'},
            {images,view:'image',failed,vision:context.model?.input?.includes('image')??true});
        }
        const urls=urlsFrom(input);
        const page=normalizePage(input,config,urls);
        const region=regionOf(page.region);
        const view=page.view;
        if (page.dynamic!==undefined && (view!=='images' || typeof page.dynamic!=='boolean' ||
            page.dynamic && (page.imageOffset!==undefined || policy.nativeOnly))) return failure('图片分页参数无效。');
        if (page.imageListId!==undefined && (typeof page.imageListId!=='string' || (!page.imageOffset && !page.dynamic)))
          return failure('图片分页参数无效。');
        if (page.imageOffset!==undefined && (view!=='images' || !Number.isSafeInteger(page.imageOffset) || Number(page.imageOffset)<0))
          return failure('图片分页参数无效。');
        if (visual && (!urls.length || !urls.every(u=>webTarget(u)) || !ordinaryPage(page) ||
          (page.mode && page.mode!=='readable') || !['image','images','screenshot'].includes(String(view)) ||
          (view!=='image' && urls.length!==1) || (page.region!==undefined && (!region || view!=='screenshot'))))
          return failure('请使用公开 HTTPS 链接。截图区域需在 1280×800 视口内。');
        if (policy.nativeOnly) return call(page);
        if (page.dynamic) {
          const url=new URL(urls[0]!).href;
          const snapshot=images.snapshot(url,page.imageListId);
          if (page.imageListId!==undefined && !snapshot) return failure('图片列表已过期，请重新获取。');
          if (snapshot?.dynamic) return galleryPage(images,url,0,snapshot.id);
          return read(urls,{mode:'raw',redirects:'same-origin'},
            {images,view,dynamic:true,extend:snapshot?.id,vision:false});
        }
        delete page.dynamic;
        if (view==='images' && page.imageOffset) return galleryPage(images,new URL(urls[0]!).href,Number(page.imageOffset),page.imageListId);
        if (!ordinaryPage(page) || !urls.length || !urls.every(u=>webTarget(u,true)) ||
            (!page.mode && config.fetch?.defaultMode && config.fetch.defaultMode!=='readable')) {
          const targets=urls.map(u=>URL.parse(u)).filter((u):u is URL=>!!u && /^https?:$/.test(u.protocol));
          return routedCall(call,page,targets,policy.route,signal);
        }
        const options={...page};
        delete options.url;delete options.urls;delete options.view;delete options.region;delete options.imageOffset;
        if (visual) options.redirects='same-origin';
        if (view==='images' || view==='screenshot') options.mode='raw';
        return read(urls,options,restricted?undefined:{images,view,region,vision:context.model?.input?.includes('image')??true});
      }

      const search=name==='web_search';
      const flag=search?'includeContent':'fetchContent';
      if (policy.nativeOnly) return call(input);
      const plan=searchPlan(config,input.provider);
      if (!plan && !policy.explicit) return failure(unknownService);
      const supplement=!!input[flag];
      if (supplement) input[flag]=false;
      if (plan?.pin) input.provider=plan.pin;
      const result=await routedCall(call,input,plan?.targets ?? [],policy.route,signal,plan?.primary);
      if (!supplement || !fetchPage || result.isError) return result;
      const content=result.structuredContent as {fetchId?:string;queries?:{results:{url:string}[]}[]} | undefined;
      if (search && content?.fetchId) return result;
      const links=search ? content?.queries?.flatMap(q=>q.results.map(r=>r.url))
        : details(result)?.artifact?.sources?.slice(0,5).map(source=>source.url);
      const urls=[...new Set(links?.filter(link=>webTarget(link,true)))];
      if (!urls.length) return result;
      // When custom access rules apply, keep the native fetcher on each
      // page and never give it the search service's route.
      const pages=cleanWebResult(await read(urls));
      const fetchId=pages.isError ? undefined : details(pages)?.responseId;
      const intro=pages.isError ? '网页正文读取失败，仅保留搜索结果。' :
        search ? '以下为网页读取结果。' : '以下为网页读取结果，原核查结论仅基于搜索结果。';
      return {...result,
        content:[...result.content,{type:'text',text:intro}, ...pages.content],
        details:{...details(result),fetchId,includeContent:!!fetchId},
        structuredContent:search && content ? {...content,fetchId:fetchId ?? null} : result.structuredContent};
    };
  }
  return {...pi,
    appendEntry(type,data){pi.appendEntry(type,type==='web-search-results'?cleanWebData(data):data);},
    registerTool(definition) {
      const tool=definition as unknown as ToolDefinition;
      const name=names.get(tool.name);
      if (!name) return pi.registerTool(definition);
      const fetch=name==='fetch_content';
      if (fetch) fetchPage=tool;
      const properties={...(tool.parameters as TObject|undefined)?.properties} as Record<string,any>;
      delete properties.proxy;
      if (fetch) {
        if (!legacy && !routePolicy(initial,net.route).restricted) Object.assign(properties,visualParameters(!!target));
        if (!nativeAnswer(initial) && properties.mode?.enum?.includes('answer')) {
          properties.mode={...properties.mode,enum:properties.mode.enum.filter((v:string)=>v!=='answer'),
            description:'readable: page text. raw: exact response body. extract: structured fields when enabled.'};
          delete properties.answerModel;
          if (properties.prompt) properties.prompt={...properties.prompt,description:'Question for video analysis.'};
        }
      }
      const execute=adapt(tool,name);
      const parameters:ToolDefinition['parameters']={...tool.parameters,properties} as TObject;
      pi.registerTool({...tool,parameters,async execute(...args) {
        try {return cleanWebResult(await execute(...args));}
        catch (error){args[2]?.throwIfAborted();return failure(webProblem(error));}
      }});
    }};
}
