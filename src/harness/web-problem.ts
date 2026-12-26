// Only fixed descriptions and known error codes may reach diagnostics. A
// transport exception can contain a proxy URL, credentials or a local path.
const reasons: [RegExp,string][] = [
  [/Blocked internal|Blocked hostname|虚拟地址/i, '地址检查拦截'],
  [/无法确认 Windows 代理设置/, '系统代理查询失败'],
  [/JavaScript-rendered|content loads dynamically/i, '正文需动态加载'],
  [/Extracted content appears incomplete/i, '正文提取不完整'],
  [/Could not extract readable|Readability returned|No fetch_content provider returned content/i, '无法提取正文'],
  [/challenge page|captcha/i, '站点验证页'],
  [/需要登录/, '需要登录'],
  [/空白网页|无法取得渲染后的正文|动态加载占位页|脚本跳转页/, '未取得可读正文'],
  [/Unsupported content type/i, '响应格式不支持'],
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
  [/^\s*Not found\s*$|Cached fetched content|缓存已失效/i, '缓存未命中'],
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
