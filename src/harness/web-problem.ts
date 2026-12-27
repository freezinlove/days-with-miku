import type { Result } from './web-network.js';
import { imageTooLarge,pixelLimit } from '../images.js';

// Only fixed descriptions and known error codes may reach diagnostics. A
// transport exception can contain a proxy URL, credentials or a local path.
const reasons: [RegExp,string][] = [
  [/Blocked internal|Blocked hostname|虚拟地址/i, '地址检查拦截'],
  [/无法确认 Windows 代理设置/, '系统代理查询失败'],
  [/无法确认搜索服务/, '无法确认搜索服务的网络路径'],
  [/目标需要不同的网络路径/, '目标需要不同的网络路径，请分别请求。'],
  [/联网配置无效|proxy config|lockProxy|invalid proxy/i, '联网配置无效'],
  [/不支持内置视觉读取/, '当前网页访问策略不支持内置视觉读取。'],
  [/请使用公开 HTTPS/, '请使用公开 HTTPS 链接。截图区域需在 1280×800 视口内。'],
  [/图片编号无效/, '图片编号无效或已过期，请重新读取。'],
  [/分享图片时只传/, '分享图片时只传 share 编号。'],
  [/请在主聊天里指定/, '请在主聊天里指定已读取的图片编号。'],
  [/图片分页参数无效/, '图片分页参数无效。'],
  [/图片序号超出列表/, '图片序号超出列表范围。'],
  [/请只用 view=/, '请只用 view="image"、imageListId 和 indices 选择图片。'],
  [/图片列表已过期/, '图片列表已过期，请重新获取。'],
  [/图片超过 20 MiB/,imageTooLarge],
  [/图片像素尺寸过大/,pixelLimit],
  [/无法解码这张图片/, '无法解码这张图片。'],
  [/未返回可用的图片/, '此链接未返回可用的图片。'],
  [/网页截图失败|未显示可用内容|未启用网页渲染/, '未取得可用的网页画面'],
  [/网页序号超出范围|Index out of range/i, '网页序号超出范围。'],
  [/domain policy|blocked by.*policy|not allowed by|disabled by/i, '访问策略限制'],
  [/JavaScript-rendered|content loads dynamically/i, '正文需动态加载'],
  [/Extracted content appears incomplete/i, '正文提取不完整'],
  [/Could not extract readable|Readability returned|No fetch_content provider returned content/i, '无法提取正文'],
  [/challenge page|captcha/i, '站点验证页'],
  [/需要登录/, '需要登录'],
  [/空白网页|无法取得渲染后的正文|动态加载占位页|脚本跳转页/, '未取得可读正文'],
  [/Unsupported content type|此链接不是 HTML/i, '响应格式不支持'],
  [/Response too large|size limit/i, '响应超过大小限制'],
  [/timed? ?out|timeout|ETIMEDOUT|curl(?: exited with code |: \()28\b/i, '请求超时'],
  [/abort|cancelled/i, '请求中止或超时'],
  [/ENOTFOUND|EAI_AGAIN|resolve host|name_not_resolved|getaddrinfo/i, 'DNS 解析失败'],
  [/TLS|SSL|schannel|certificate|ERR_CERT_/i, 'TLS 连接失败'],
  [/ECONNRESET|connection.reset|socket hang up/i, '连接被重置'],
  [/ECONNREFUSED|connection.refused/i, '连接被拒绝'],
  [/ENETUNREACH|EHOSTUNREACH|ERR_ADDRESS_UNREACHABLE/i, '网络不可达'],
  [/resolve proxy|proxy connection|ERR_PROXY_|ERR_TUNNEL_|代理错误/i, '代理连接失败'],
  [/redirect/i, '重定向失败'],
  [/^\s*Not found\s*$|Cached fetched content|缓存已失效|没有这组网页|没有缓存/i, '缓存未命中'],
  [/fetch failed|network error|ERR_NETWORK_/i, '网络请求失败'],
];

export function webProblem(error: unknown): string {
  const outer = error instanceof Error ? error : undefined;
  const cause = outer?.cause instanceof Error ? outer.cause : undefined;
  const code = (cause as NodeJS.ErrnoException)?.code ?? (outer as NodeJS.ErrnoException)?.code;
  const message = String(outer?.message ?? error).split('Fallback options:')[0];
  const text = [code,cause?.message,message].join(' ');
  const http = text.match(/\bHTTP(?:\/[\d.]+)?\s+([45]\d\d)\b/i);
  if (http) return 'HTTP ' + http[1];
  const curl = text.match(/curl(?: exited with code |: \(| )(\d{1,3})\b/i);
  const reason = reasons.find(([pattern,label])=>text.includes(label) || pattern.test(text))?.[1];
  if (curl) return (reason ?? '传输失败') + '（curl ' + curl[1] + '）';
  return reason ?? '未分类错误';
}

// Pi can return an error as normal text, repeat it in a structured row and
// persist it in a session entry. Retain useful successes from partial batches.
export function cleanWebData<T>(data:T, errors=new Map<string,string>()):T {
  function walk(value:unknown):unknown {
    if (!value || typeof value!=='object' || ArrayBuffer.isView(value)) return value;
    if (Array.isArray(value)) {
      const items=value.map(walk);
      return items.some((v,i)=>v!==value[i]) ? items : value;
    }
    const row=value as Record<string,unknown>;
    let copy:Record<string,unknown>|undefined;
    for (const [key,field] of Object.entries(row)) {
      let next=field;
      if ((key==='error' || key==='fetch_error' || key==='fetchCacheError') && typeof field==='string' && field) {
        next=webProblem(field);
        errors.set(field,String(next));
      } else if ((key==='title' || key==='content') && row.error && typeof field==='string') {
        next='';
      } else if (key==='url' && (row.error || row.fetch_error) && typeof field==='string') {
        const u=URL.parse(field);
        next=u && /^https?:$/.test(u.protocol) ? u.origin+u.pathname : '';
        if (field!==next) errors.set(field,String(next));
      } else next=walk(field);
      if (next!==field) (copy??={...row})[key]=next;
    }
    return copy ?? value;
  }
  return walk(data) as T;
}

export function cleanWebResult(result:Result):Result {
  const errors=new Map<string,string>();
  const cleaned=cleanWebData(result,errors);
  const message=(cleaned.details as {error?:unknown})?.error;
  if (result.isError || message) {
    const text=webProblem(message || result.content.find(p=>p.type==='text')?.text);
    return {isError:true,content:[{type:'text',text}],details:{error:text}};
  }
  // Cached multi-page indexes and findText summaries are plain text only.
  const details=cleaned.details as {urls?:unknown[];title?:string};
  const listing=/^\d+ stored (URLs|queries)$/.test(details?.title??'');
  if (!errors.size && !listing) return result;
  const urls=details?.urls?.map(url=>typeof url==='string'?errors.get(url)??url:url);
  const content=cleaned.content.map(part=>{
    if (part.type!=='text') return part;
    let text=part.text;
    if (listing) {
      text=text.replace(/^Not searched \(failed\):[\s\S]*/m,'部分条目读取失败，未参与查找。')
        .replace(/^(\d+): [^\n]*?\(error: ([\s\S]*?)(?=\n\d+: |(?![\s\S]))/gm,(_,index,reason)=>index+': '+webProblem(reason));
    }
    for (const [raw,safe] of errors) text=text.replaceAll(raw,()=>safe);
    return {...part,text};
  });
  return {...cleaned,content,...(urls && {details:{...details,urls}})};
}
