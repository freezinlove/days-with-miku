import { parse, type DefaultTreeAdapterMap } from 'parse5';

export type Page = {url:string; title:string; content:string; error:string|null; extraction?:unknown;
  status?:number; mimeType?:string; rendered?:boolean};

const placeholder = /^(?:loading(?: (?:page|content|data))?|please wait|加载中|正在加载(?:页面|内容)?|请稍候|正在跳转|redirecting|请启用\s*javascript|(?:please |you need to )?enable javascript(?: to (?:run|use) this (?:app|site))?)[.!…。\s]*$/i;

// A redirect can contain the requested domain and still have no visible text.
// Only inspect HTML, never infer an empty shell from a short response alone.
export function htmlIssue(html:string) {
  if (!/^\s*(?:<!doctype html|<(?:html|head|body|script|meta|div|main)\b)/i.test(html)) return;
  if (/<title[^>]*>\s*(?:百度安全验证|Just a moment\.\.\.|Attention Required! \| Cloudflare)/i.test(html)) return '站点验证页';
  if (html.length>100000) return;
  let visible='', script=false, redirect=false, password=false;
  function walk(node:DefaultTreeAdapterMap['node']) {
    if ('tagName' in node) {
      if (node.tagName==='script') {
        script=true;
        redirect ||= node.childNodes.some(n=>'value' in n && /\blocation\s*(?:\.\s*(?:replace|assign)\s*\(|(?:\.href)?\s*=)/i.test(n.value));
        return;
      }
      if (node.tagName==='meta' && node.attrs.some(a=>a.name==='http-equiv' && /^refresh$/i.test(a.value))) redirect=true;
      if (node.tagName==='input' && node.attrs.some(a=>a.name==='type' && /^password$/i.test(a.value))) password=true;
      if (['noscript','style','template','title','svg'].includes(node.tagName) || node.attrs.some(a=>a.name==='hidden')) return;
    }
    if ('value' in node) visible+=node.value+' ';
    if ('childNodes' in node) for (const child of node.childNodes) walk(child);
  }
  walk(parse(html));
  if (password && !visible.trim()) return '需要登录';
  if (visible.trim() && !placeholder.test(visible.trim())) return;
  return redirect ? '脚本跳转页' : script ? '动态加载占位页' : '空白网页';
}

export function pageIssue(row:Page) {
  const {title,content,error,status,mimeType} = row;
  if (status && (status<200 || status>=300)) return;
  if (mimeType && !/^(?:text\/html|application\/xhtml\+xml)\b/i.test(mimeType)) return;
  if (/^(?:百度安全验证|Just a moment\.\.\.|Attention Required! \| Cloudflare|captcha|安全验证|人机验证)/i.test(title.trim()) ||
      /^(?:verify you are human\b|请完成安全验证|请完成验证|checking your browser\b)/i.test(content.trim())) return '站点验证页';
  if (/^(?:sign in|log in|登录|请先登录|需要登录)(?:$|[ |·-])/i.test(title.trim()) ||
      /^(?:please (?:sign|log) in to continue|请先登录|登录后(?:可见|继续)|需要登录)[.!。！\s]*$/i.test(content.trim())) return '需要登录';
  // No renderer on transport, access, rate limit or policy failures.
  if (error) {
    if (/^(?:Page appears to be JavaScript-rendered|Could not extract readable content from HTML structure|Extracted content appears incomplete)/i.test(error))
      return '网页正文不完整';
    return;
  }
  if (row.extraction) return;
  if (!content.trim()) return mimeType && status!==204 ? '空白网页' : undefined;
  if (placeholder.test(content.trim())) return '动态加载占位页';
  return htmlIssue(content);
}
