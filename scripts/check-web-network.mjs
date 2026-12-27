// Opt-in Windows smoke test. Exercise the application's web tools with public
// URLs and an empty Pi profile, without contacting a model or changing routes.
import { execFile } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { readFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import electron from 'electron';
import { sites, contentIssue } from './web-check-sites.mjs';
import { webProblem } from '../src/harness/web-problem.ts';
import { htmlIssue } from '../src/harness/web-page.ts';
import { createRouteLookup, routePolicy } from '../src/harness/web-route.ts';

const url = host => 'https://' + host + '/';
const route = routePolicy({},createRouteLookup()).route;
const run = promisify(execFile);
const output = resolve(import.meta.dirname, '../.build-cache/web-network');

async function systemProxy() {
  try {
    const { stdout } = await run(join(process.env.SystemRoot,'System32/reg.exe'), [
      'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', '/v', 'ProxyEnable',
    ], {windowsHide:true, timeout:3000});
    const match = stdout.match(/ProxyEnable\s+REG_DWORD\s+0x([01])\b/i);
    return match ? match[1] === '1' : null;
  } catch { return null; }
}

// The live Verge core can disagree with its YAML file during a switch.
// Never save the controller address, node names, credentials or raw response.
async function verge() {
  const root = '\\\\.\\pipe\\';
  const pipes = readdirSync(root).filter(name=>/^verge-mihomo-(production|sidecar)-/.test(name));
  if (pipes.length !== 1) return {};
  return new Promise((done,reject)=>{
    const req = get({socketPath:root + pipes[0], path:'/configs', agent:false, signal:AbortSignal.timeout(2500)}, res=>{
      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk=>{data += chunk;});
      res.on('error',reject);
      res.on('end',()=>{
        try {
          const {mode,tun} = JSON.parse(data);
          done({mode:['rule','global','direct'].includes(mode) ? mode : null,
            tun:typeof tun?.enable === 'boolean' ? tun.enable : null});
        } catch { done({}); }
      });
    });
    req.on('error',reject);
  });
}

async function snapshot() {
  const [proxy,core,routes] = await Promise.all([
    systemProxy(), verge().catch(()=>({})),
    Promise.all(sites.map(async ([host])=>[host,(await route(new URL(url(host)))).kind])),
  ]);
  return {systemProxy:proxy, mode:core.mode ?? null, tun:core.tun ?? null, routes:Object.fromEntries(routes)};
}

async function dnsKind(host) {
  try {
    const answers = await lookup(host,{all:true});
    return answers.some(a=>/^198\.(18|19)\./.test(a.address)) ? '198.18.0.0/15' : 'other';
  } catch { return 'lookup-failed'; }
}

async function chromium(home) {
  try {
    await run(electron,[join(import.meta.dirname,'check-web-chromium.mjs')],{
      env:{...process.env, MIKU_WEB_CHECK_HOME:home}, timeout:50000, windowsHide:true,
    });
    return JSON.parse(readFileSync(join(home,'chromium.json'),'utf8'));
  } catch {
    return sites.map(([host])=>({host,error:'Chromium 对照未完成'}));
  }
}

async function webTools(home,original=false) {
  process.env.HOME = process.env.PI_CODING_AGENT_DIR = process.env.PI_WEB_ACCESS_CACHE_ROOT = home;
  const { webAccessExtension, originalWebPlugin } = await import('../src/harness/native.ts');
  const factory=original ? await originalWebPlugin() : webAccessExtension.factory;
  const entries = [], tools = new Map();
  await factory({
    registerTool(tool) { tools.set(tool.name,tool); },
    registerCommand() {}, registerShortcut() {}, on() { return ()=>{}; },
    getAllTools:()=>[...tools.values()], getActiveTools:()=>[...tools.keys()], setActiveTools() {},
    appendEntry(customType,data) { entries.push({type:'custom',customType,data}); },
  });
  const context = {hasUI:false,cwd:home,sessionManager:{getBranch:()=>entries,getCwd:()=>home}};
  return (name,args,ms)=>tools.get(name).execute('check',args,AbortSignal.timeout(ms),undefined,context);
}

async function fetchPages(call,group,options = {}) {
  const urls = group.map(([host])=>url(host));
  const args = urls.length===1 ? {url:urls[0]} : {urls,forceClone:false,auth:false};
  const started = performance.now();
  let result, failure;
  try { result = await call('fetch_content',{...args,...options},45000); }
  catch (error) { failure = webProblem(error); }
  const ms = Math.round(performance.now()-started);
  const pages = group.map(([host,marker],i)=>{
    const row = result?.structuredContent?.urls?.[i];
    const body = row?.content ?? '';
    const err = row?.error || result?.details?.error;
    let error = failure || (err ? webProblem(err) : null);
    if (!error && !row) error = '插件没有返回页面';
    if (!error && row.url !== urls[i]) error = '返回网址不匹配';
    if (!error && row.status && (row.status<200 || row.status>=300)) error = 'HTTP ' + row.status;
    if (!error) error = contentIssue(marker,body,row.title);
    if (!error && result.isError) error = '工具返回错误';
    const issue = options.mode==='raw' ? htmlIssue(body) : undefined;
    return {host,status:row?.status ?? null,chars:body.length,error,issue,rendered:row?.rendered};
  });
  return {result,ms,pages};
}

// Only this isolated diagnostic calls the unwrapped original with the resolved route.
async function baseline(call,site) {
  const selected = await route(new URL(url(site[0])));
  if (selected.kind==='unknown') return {host:site[0],error:'系统代理查询失败'};
  const options = {proxy:selected.kind==='proxy' ? selected.url : ''};
  const {ms,pages} = await fetchPages(call,[site],options);
  return {...pages[0],ms};
}

export async function checkPages(call,group) {
  const {pages:rawPages,ms:rawMs} = await fetchPages(call,group,{mode:'raw'});
  const {result,ms,pages} = await fetchPages(call,group);
  const responseId = result?.details?.responseId;
  for (const [i,page] of pages.entries()) {
    page.raw = rawPages[i];
    page.cache = null;
    if (page.error) continue;
    const body = result.structuredContent.urls[i].content;
    const offset = Math.floor(body.length/2);
    const started = performance.now();
    try {
      if (!responseId) page.cacheError = '缺少缓存编号';
      else {
        const next = await call('get_search_content',{responseId,urlIndex:i,offset,limit:256},12000);
        if (next.isError) page.cacheError = webProblem(next.details?.error);
        else if (next.details?.url !== url(page.host) || !next.content.some(c=>c.text?.includes(body.slice(offset,offset+64))))
          page.cacheError = '缓存网址或内容不匹配';
      }
    } catch (error) { page.cacheError = webProblem(error); }
    page.cache = !page.cacheError;
    page.cacheMs = Math.round(performance.now()-started);
  }
  return {rawMs,fetchMs:ms,pages};
}

function describePage(page) {
  const status = page.status ? 'HTTP ' + page.status + ' ' : '';
  if (page.error === 'ERR_TIMED_OUT') return status + (page.dom ? '等待完整加载超时' : '加载超时');
  if (page.error?.startsWith('HTTP ')) return page.error;
  return status + (page.error || '通过');
}

// Optional public fixtures. Keep only counts and timings, never image data.
async function checkVisuals(call) {
  const page='https://www.w3.org/';
  const checks=[
    ['图片发现',{url:page,view:'images'},0],
    ['多张图片',{urls:['https://www.w3.org/Icons/w3c_home.png','https://www.w3.org/Icons/valid-html401.png'],view:'image'},2],
    ['视口截图',{url:page,view:'screenshot'},1],
    ['局部截图',{url:page,view:'screenshot',region:{x:0,y:0,width:640,height:400}},1],
  ];
  const results=[];
  for (const [name,args,expected] of checks) {
    const start=performance.now();
    let error=null,images=0,candidates=0;
    try {
      const result=await call('fetch_content',args,50000);
      images=result.content.filter(c=>c.type==='image' && c.data?.length).length;
      if (!expected) candidates=result.content[0]?.text?.match(/^\d+\. /gm)?.length || 0;
      if (result.isError) error=webProblem(result.details?.error);
      else if (images!==expected || (!expected && !candidates)) error='图片数量不匹配';
    } catch (e) { error=webProblem(e); }
    const ms=Math.round(performance.now()-start);
    results.push({name,ms,images,candidates,error});
    console.log(name+'  '+(error || '通过')+'，'+ms+' ms');
  }
  return results;
}

const flag = value=>value == null ? '未知' : value ? '开' : '关';
const describe = s=>'系统代理 ' + flag(s.systemProxy) + ' · ' +
  ({global:'全局',rule:'规则',direct:'直连'}[s.mode] ?? 'Clash 模式未知') + ' · TUN ' + flag(s.tun);

async function main() {
  const report = {version:4,started:new Date().toISOString(), proxyEnv:!!(process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.ALL_PROXY)};
  mkdirSync(output,{recursive:true});
  const parent = realpathSync.native(tmpdir());
  const home = mkdtempSync(join(parent,'miku-web-check-'));
  console.log('\nDays with Miku · 网页联网测试，请等本轮结束再切换网络。');
  try {
    report.before = await snapshot();
    console.log(describe(report.before));
    if (report.proxyEnv) console.log('检测到代理环境变量，网页工具会沿用已有配置。');
    const call = await webTools(home);
    console.log('正在用独立 Chromium 打开页面，并按相同系统路径运行原版插件…');
    const browser = chromium(home);
    const unwrapped=await webTools(home,true);
    const native = await Promise.all(sites.map(site=>baseline(unwrapped,site)));
    console.log('正在核对加强版原始响应、可读正文和缓存…');
    [report.single,report.batch] = await Promise.all([checkPages(call,sites.slice(0,1)),checkPages(call,sites.slice(1))]);
    const chromiumPages = await browser;
    const pages = [...report.single.pages,...report.batch.pages];
    for (const [i,page] of pages.entries()) {
      page.chromium = chromiumPages[i];
      page.native = native[i];
      const chrome = page.chromium;
      const assets = chrome.assetErrors ? '，脚本或样式失败 ' + chrome.assetErrors + ' 项' : '';
      console.log('\n' + page.host);
      console.log('  Chromium  ' + describePage(chrome) + (chrome.dom ? '，页面结构已就绪' : '') + assets);
      console.log('  原版正文  ' + describePage(page.native));
      console.log('  原始响应  ' + (page.raw.issue ? 'HTTP ' + page.raw.status + ' ' + page.raw.issue : describePage(page.raw)) + '，' + page.raw.chars + ' 字符');
      console.log('  加强正文  ' + describePage(page) + '，' + page.chars + ' 字符' + (page.rendered ? '（Chromium 读取）' : ''));
      console.log('  缓存续读  ' + (page.cache === null ? '跳过' : page.cacheError || '通过'));
    }
    if (process.argv.includes('--visual')) report.visuals=await checkVisuals(call);
    report.dns = Object.fromEntries(await Promise.all(sites.map(async ([host])=>[host,await dnsKind(host)])));
    report.after = await snapshot();
    const virtual = Object.values(report.dns).filter(value=>value==='198.18.0.0/15').length;
    if (virtual) console.log(virtual + ' 个站点的 DNS 返回了 198.18.0.0/15 网段的地址。');
    report.counts = {
      document:pages.filter(p=>p.chromium.status>=200 && p.chromium.status<300).length,
      chromium:pages.filter(p=>!p.chromium.error).length,
      native:pages.filter(p=>!p.native.error).length,
      raw:pages.filter(p=>!p.raw.error && !p.raw.issue).length,
      rendered:pages.filter(p=>p.rendered).length,
      readable:pages.filter(p=>!p.error).length,
      cached:pages.filter(p=>p.cache).length,
    };
    const {document,chromium:loaded,native:original,raw,readable,cached} = report.counts;
    console.log('\n浏览器主文档成功 ' + document + '/' + pages.length + '，完整加载并通过校验 ' + loaded + '/' + pages.length);
    console.log('原版正文 ' + original + '/' + pages.length + '，有效原文 ' + raw + '/' + pages.length +
      '，加强版正文 ' + readable + '/' + pages.length + '，缓存续读 ' + (readable ? cached + '/' + readable : '跳过'));
    const changed = JSON.stringify(report.before) !== JSON.stringify(report.after);
    if (changed) console.log('结束时为 ' + describe(report.after));
    report.status = changed ? '网络状态变动，需重测' :
      !report.visuals?.some(v=>v.error) && pages.every(p=>p.cache && (p.rendered || (!p.raw.error && !p.raw.issue)))
        ? '加强版通过' : '加强版未全部通过';
  } catch (error) {
    report.status = '测试中断';
    report.error = webProblem(error);
  } finally {
    report.finished = new Date().toISOString();
    const file = join(output, report.started.replaceAll(':','-') + '.json');
    writeFileSync(file,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
    console.log('\n' + report.status + '，报告已保存到\n' + file);
    process.exitCode = report.status === '加强版通过' ? 0 : 1;
    if (dirname(realpathSync.native(home)) === parent) rmSync(home,{recursive:true,force:true,maxRetries:3});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) await main();
