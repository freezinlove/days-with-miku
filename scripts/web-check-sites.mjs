// Fixed public targets. Only the URL, counts and verdicts belong in the report.
export const sites = [
  ['www.baidu.com', /百度|baidu/i],
  ['api.github.com', /current_user_url/],
  ['github.com', /github/i],
  ['info.miku.sega.jp', /初音|ミク|miku/i],
];

export function contentIssue(marker, body, title = '') {
  if (/百度安全验证|Just a moment\.\.\.|Attention Required! \| Cloudflare/i.test(title) ||
      /<title[^>]*>\s*(百度安全验证|Just a moment\.\.\.|Attention Required! \| Cloudflare)/i.test(body))
    return '站点验证页';
  return marker.test(body) ? null : '页面内容不匹配';
}
