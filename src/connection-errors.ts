import { redactError, type AppConfig } from './config.js';
import type { ConnectionFailure } from './protocol.js';

// A model endpoint can also return 401/403 for permissions. Only the refresh
// endpoint's status alone is evidence that the stored login was rejected.
export function loginFailure(text: string, provider: { id: string; name: string }, status?: number) {
  const refresh = text.startsWith('OAuth refresh failed for ' + provider.id + ':');
  if (refresh) {
    const header = text.split(/[\r\n{]/, 1)[0]!;
    status ??= Number(header.match(/(?:\bhttp(?:\s+status)?[\s:=]+|\bstatus(?:\s+code)?[\s:=]+|\(|:\s+)([45]\d\d)\b/i)?.[1]) || undefined;
    if (status === 429 || (status && status >= 500 && status < 600))
      return { message: '登录服务暂时异常，请稍后重试。', status };
    const network = /\b(?:dns|enotfound|eai_again|econn\w+|ehostunreach|enet\w+|epipe|und_err_socket)\b|getaddrinfo|timed?\s*out|timeout/i.test(text)
      || /fetch failed|failed to fetch|network ?(?:error|unreachable|is unreachable|request failed)|socket hang up|connection (?:refused|reset|closed|lost|interrupted)|other side closed/i.test(text);
    // A blocked region or a proxy page also answers 403. Signing in again would not help.
    const blocked = status === 403 && /unsupported_country|region|cloudflare|<!doctype|<html/i.test(text);
    if (status === 408 || blocked || (!status && network))
      return { message: '连不上登录服务，暂时无法续期登录。请检查网络后重试。', status };
  }
  const rejected = refresh && (status === 400 || status === 401 || status === 403);
  const revoked = /\b(?:invalid_grant|invalid_token|expired_token|invalid_refresh_token|login_required|(?:access_|refresh_)?token_(?:expired|revoked|invalidated|reused|invalid)|refresh_token_(?:already_used|reuse_detected|not_found))\b/i;
  const expired = /\b(?:token|session|sign-in|login|grant) (?:is |has |has been |was )?(?:expired|invalidated|revoked|no longer valid)\b/i;
  const signIn = /\b(?:sign|log|signing|logging)[ -]?in again\b|\bplease re-?authenticate\b/i;
  if (rejected || revoked.test(text) || expired.test(text) || signIn.test(text))
    return { message: (provider.id === 'openai-codex' ? 'Codex' : provider.name) + ' 登录已失效，请重新登录。', status, expired: true };
}

export class LoginError extends Error {
  constructor(message: string, readonly detail: string, readonly httpStatus?: number) { super(message); }
}

function describeFailure(detail: string, httpStatus?: number, fallback = '请求失败，请检查服务地址、凭据和模型。'): ConnectionFailure {
  const text = detail.toLowerCase();
  const status = httpStatus && httpStatus >= 400 ? httpStatus
    : Number(text.match(/(?:\bhttp(?:\s+status)?[\s:=]+|\bstatus(?:\s+code)?[\s:=]+|^)\s*([45]\d\d)\b/)?.[1]) || undefined;
  let message: string;
  if (/provider is not configured: cloudflare/.test(text)) message = '请检查 Cloudflare 的账户 ID、网关 ID 和 API Key。';
  else if (/azure openai base url is required/.test(text)) message = '请在服务商设置里填写 Azure 资源名称。';
  else if (/provider is not configured|no api key/.test(text)) message = '请先填写 API Key 或完成可用的账号登录。';
  else if (/model_not_found|model.*(?:does not exist|not found)|模型不存在/.test(text)) message = '请检查模型 ID 或重新选择模型。';
  else if (status === 402 || /insufficient_quota|insufficient.balance|quota.exceeded|billing.hard.limit|余额不足/.test(text)) message = '请求受到额度限制，请检查账户余额和用量。';
  else if (/invalid_api_key|incorrect api key|expired api key/.test(text)) message = 'API Key 无效或已过期，请检查密钥。';
  else if (/enotfound|eai_again|getaddrinfo|\bdns\b/.test(text)) message = '无法解析服务商地址。';
  else if (/econnrefused|connection refused/.test(text)) message = '连接被拒绝，请检查服务地址和端口。';
  else if (/(?:\b|_)(?:tls|ssl)(?:\b|_)|\bcert_|certificate/.test(text)) message = '安全连接建立失败，请检查证书和服务地址。';
  else if (/timeout|timed?\s*out|etimedout|aborted|超时/.test(text) || status === 408 || status === 504) message = '服务响应超时，请稍后重试。';
  else if (/econnreset|socket hang up|und_err_socket/.test(text)) message = '连接中断，请检查网络或代理设置。';
  else if (/redirect/.test(text)) message = '接口发生重定向，请填写最终服务地址。';
  else if (/没有返回模型输出/.test(text)) message = '服务没有返回模型输出，请检查接口协议和流式响应。';
  else {
    message = ({
      400: '请求参数或接口协议可能不兼容。',
      401: '服务商拒绝了认证，请检查 API Key 或登录状态。',
      403: '当前账户可能没有访问权限。',
      404: '接口地址或模型 ID 可能错误。',
      405: '接口不支持该请求方式，请检查地址和协议。',
      422: '请求参数和模型要求不匹配。',
      429: '请求受到频率或额度限制。',
    } as Record<number, string>)[status ?? 0] ?? (status && status >= 500 ? '服务商暂时异常，请稍后重试。'
      : fallback);
  }
  return { message, httpStatus: status, detail: detail !== message ? detail.slice(0, 1500) || undefined : undefined };
}

export function connectionFailure(error: unknown, config: AppConfig, key?: string, fallback?: string) {
  const value = error instanceof Error ? error : new Error(String(error));
  const cause = value.cause as NodeJS.ErrnoException | undefined;
  const detail = redactError(value instanceof LoginError ? value.detail : [value.message, cause?.code, cause?.message].filter(Boolean).join(' · '), config, key)
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[地址已隐藏]')
    .replace(/((?:api[-_ ]?key|(?:access[_-]|refresh[_-])?token|authorization|password|secret|cookie)["']?\s*[:=]\s*["']?)[^"'\r\n,}]+/gi, '$1[redacted]');
  const failure = describeFailure(detail, (value as { httpStatus?: number }).httpStatus, fallback);
  if (value instanceof LoginError) failure.message = value.message;
  return failure;
}

export function connectionError({ message, httpStatus, detail }: ConnectionFailure) {
  return Error([httpStatus ? `HTTP ${httpStatus} · ${message}` : message, detail].filter(Boolean).join('\n'));
}
