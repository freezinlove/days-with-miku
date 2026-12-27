import { icon } from './panel.js';
import { escapeHtml as esc } from './markdown.js';
import { feedback } from './settings-feedback.js';

// Only expose shortcuts for login choices the SDK actually offers.
const deviceChoice = new Map([['openai-codex', 'device_code'], ['radius', 'device-code']]);
const accountName = new Map([['openai-codex', 'ChatGPT'], ['openai', 'ChatGPT'],
  ['google-ai-ultra', 'Google'], ['github-copilot', 'GitHub']]);

export function accountFields(p) {
  const name = accountName.get(p.id);
  const description = p.id === 'openai-codex'
    ? '连接你的 ChatGPT 账号，使用订阅中的 Codex 额度。'
    : '在浏览器中完成授权后，就可以选择模型。';
  return `<div class="account-login">
    <div class="account-actions">
      <div class="account-intro">
        <strong>使用 ${esc(name || p.name)} 账号登录</strong>
        <span>${description}</span>
      </div>
      <button type="button" class="b1" data-oauth>${icon('ext')}在浏览器中登录</button>
      ${deviceChoice.has(p.id) ? '<button type="button" class="b2" data-alternate>使用设备码登录</button>' : ''}
      ${p.id === 'github-copilot' ? '<button type="button" class="b2" data-alternate>企业账号登录</button>' : ''}
    </div>
    <div data-auth-flow role="status"></div>
    <button type="button" class="b2" data-stop-login hidden>取消登录</button>
  </div>`;
}

export function bindAccount(form, p, api, desktop, note, connected) {
  const find = selector => form.querySelector(selector);
  const login = find('[data-oauth]'), alternate = find('[data-alternate]');
  const flow = find('[data-auth-flow]'), stop = find('[data-stop-login]');
  const accountOnly = !find('[data-secret]');
  let active;
  function signedIn() {
    form.classList.remove('login-required');
    login.className = 'b2';
    login.textContent = '切换账号';
    feedback(flow, '已登录 · 重新授权后立即切换账号', 'ok');
  }
  if (p.loginExpired) {
    login.textContent = '重新登录';
    feedback(flow, '登录已失效，请重新登录。', 'bad');
  }
  else if (p.sharedAuth === 'oauth' || (accountOnly && p.authenticated)) signedIn();
  else if (accountOnly) form.classList.add('login-required');

  function pending(value) {
    find('.account-actions').hidden = value;
    for (const button of form.querySelectorAll('[data-auth-method]')) button.disabled = value;
    stop.hidden = !value;
    for (const button of form.querySelectorAll('[type=submit]')) button.disabled = value;
  }
  function cancel() {
    const id = active?.id;
    active = undefined;
    if (id) void api('/auth/cancel', { flowId: id }).catch(() => {});
  }
  stop.onclick = () => {
    cancel();
    pending(false);
    flow.replaceChildren();
    login.focus();
  };
  login.onclick = () => start(false);
  if (alternate) alternate.onclick = () => start(true);

  async function start(other) {
    if (active) return;
    const attempt = active = {};
    pending(true);
    note('', '');
    feedback(flow, '');
    flow.innerHTML = '<span class="auth-wait">正在连接…</span>';
    try {
      const { flowId } = await api('/auth/login', { provider: p.id, method: 'oauth' });
      if (active !== attempt) return void api('/auth/cancel', { flowId }).catch(() => {});
      attempt.id = flowId;
      let previous, answered;
      while (active === attempt) {
        const state = await api('/auth');
        if (active !== attempt) return;
        if (state.flowId !== flowId || (state.provider && state.provider !== p.id)) throw Error('登录会话已结束，请重新登录。');
        if (state.status !== 'running') {
          attempt.id = undefined;
          if (state.error || state.status !== 'done') throw Error(state.error || '登录未完成');
          const keyFirst = await connected();
          if (active !== attempt) return;
          signedIn();
          if (keyFirst) feedback(flow, '已登录，保存后使用账号。', 'ok');
          if (accountOnly) find('[data-picked]:not([hidden]), [data-model]')?.focus({ preventScroll: true });
          return;
        }
        const prompt = state.request;
        if (prompt && !answered) {
          const method = other ? deviceChoice.get(p.id) : 'browser';
          const select = deviceChoice.has(p.id) && prompt.options?.some(o => o.value === method);
          const personal = p.id === 'github-copilot' && !other && prompt.kind === 'input' && !prompt.secret;
          if (select || personal) {
            answered = prompt.id;
            await api('/auth/answer', { id: prompt.id, value: personal ? '' : method });
            continue;
          }
        }
        const signature = JSON.stringify([state.link ?? state.messages, prompt?.id]);
        if (signature !== previous && (!prompt || prompt.id !== answered)) {
          previous = signature;
          render(state, attempt);
        }
        await new Promise(resolve => setTimeout(resolve, 400));
      }
    } catch (error) {
      if (active !== attempt) return;
      if (attempt.id) void api('/auth/cancel', { flowId: attempt.id }).catch(() => {});
      feedback(flow, error.message, 'bad');
    } finally {
      if (active === attempt) { active = undefined; pending(false); }
    }
  }

  function render(state, attempt) {
    const { link, request } = state;
    flow.replaceChildren();
    // Only a typed link from this login may open automatically. Never launch
    // a URL scraped from free-form messages, errors or another login.
    const legacy = link ? undefined : state.messages?.find(line => line.includes('https://'));
    const url = URL.parse(link?.url ?? legacy?.match(/https:\/\/[^\s]+/)?.[0] ?? '');
    if (url?.protocol === 'https:' && !url.username && !url.password) {
      const open = async () => {
        try { await desktop.shell.open(url.href); }
        catch { if (active === attempt) note('浏览器未打开，请重新打开。'); }
      };
      flow.innerHTML = '<span class="auth-wait">请在浏览器中完成登录。</span>';
      const deviceCode = link?.code ?? (legacy && legacy.match(/验证码：([^\s]+)/)?.[1]);
      if (deviceCode) {
        const code = document.createElement('button');
        code.type = 'button';
        code.className = 'b2';
        code.title = '复制设备码';
        code.innerHTML = icon('copy');
        code.append(document.createTextNode('设备码：' + deviceCode));
        code.onclick = async () => {
          try {
            await navigator.clipboard.writeText(deviceCode);
            code.firstElementChild?.remove();
            code.insertAdjacentHTML('afterbegin', icon('check'));
          } catch { if (active === attempt) note('复制失败，请手动输入设备码。'); }
        };
        flow.append(code);
      }
      const reopen = document.createElement('button');
      reopen.type = 'button'; reopen.className = 'b2'; reopen.textContent = link ? '重新打开浏览器' : '打开登录网页';
      reopen.onclick = open;
      flow.append(reopen);
      if (link && !attempt.opened) { attempt.opened = true; void open(); }
    } else if (!request) flow.innerHTML = '<span class="auth-wait">正在连接…</span>';
    if (!request) return;
    const input = document.createElement(request.options ? 'select' : 'input');
    input.setAttribute('aria-label', request.title);
    if (request.options) {
      for (const o of request.options) input.add(new Option(o.label, o.value));
    } else {
      input.type = request.secret ? 'password' : 'text';
      input.placeholder = request.title;
      input.autocomplete = 'off';
    }
    const send = document.createElement('button');
    send.type = 'button'; send.className = 'b2'; send.textContent = '确认';
    send.onclick = async () => {
      send.disabled = true;
      try { await api('/auth/answer', { id: request.id, value: input.value }); }
      catch (error) { if (active === attempt) { send.disabled = false; note(error.message); } }
    };
    input.onkeydown = event => {
      if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); send.click(); }
    };
    if (link && request.secret) {
      const fallback = document.createElement('details');
      fallback.innerHTML = '<summary class="b2 setting-expand">手动完成登录' + icon('back') + '</summary>';
      fallback.append(input, send);
      flow.append(fallback);
    } else {
      if (request.options) {
        const label = document.createElement('span');
        label.textContent = request.title;
        flow.append(label);
      }
      flow.append(input, send);
    }
  }
  return cancel;
}
