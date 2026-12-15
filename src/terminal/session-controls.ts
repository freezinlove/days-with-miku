import { request } from '../client.js';
import type { LoginProvider, LoginState, SessionDetails, Snapshot } from '../protocol.js';
import type { TerminalView } from './view.js';

export async function login(dataDir: string, view: TerminalView, disposed: () => boolean, logout = false) {
  let state = await request<LoginState>(dataDir, '/auth');
  if (logout || state.status !== 'running') {
    const providers = (await request<LoginProvider[]>(dataDir, '/auth/providers')).filter(provider => provider.methods.length);
    const provider = await view.choose(logout ? '全局登出' : '全局登录 · 所有会话共享凭据', providers.map(item => ({ value: item.id, label: item.name })));
    if (!provider || disposed()) return;
    if (logout) { await request(dataDir, '/auth/logout', { provider }); view.show('已登出', 'Pi 已移除该服务商的保存凭据；环境变量和自定义接口的独立密钥仍由对应配置管理。'); return; }
    const methods = providers.find(item => item.id === provider)!.methods;
    const method = methods.length === 1 ? methods[0] : await view.choose('登录方式', methods.map(value => ({ value, label: value === 'oauth' ? '浏览器 / OAuth 登录' : 'API Key' })));
    if (!method || disposed()) return;
    state = await request<LoginState>(dataDir, '/auth/login', { provider, method });
  }
  const flowId = state.flowId;
  let waiting: ReturnType<TerminalView['show']> | undefined, shown = '';
  while (!disposed()) {
    if (state.flowId !== flowId) return;
    if (state.status !== 'running') { view.show(state.status === 'done' ? '登录完成' : '登录未完成', state.error ?? '凭据已保存到共享 Pi 目录。使用 /model 选择模型。'); return; }
    if (waiting && !waiting.isOpen()) { await request(dataDir, '/auth/cancel', { flowId }); return; }
    if (state.request) {
      waiting = undefined;
      const value = await view.interact({ ...state.request, message: [...state.messages, state.request.message].filter(Boolean).join('\n') });
      if (disposed()) return;
      state = await request<LoginState>(dataDir, value === undefined ? '/auth/cancel' : '/auth/answer', value === undefined ? { flowId } : { id: state.request.id, value });
    } else {
      const content = state.messages.join('\n\n') || '正在等待服务商响应。';
      if (!waiting || content !== shown) { waiting = view.show('全局登录 · Esc 取消', content); shown = content; }
      await new Promise(resolve => setTimeout(resolve, 500));
      if (!disposed()) state = await request<LoginState>(dataDir, '/auth');
    }
  }
}

export async function thinking(dataDir: string, id: string, view: TerminalView) {
  const details = await request<SessionDetails>(dataDir, `/sessions/${id}/details`);
  const value = await view.choose(`推理级别 · 当前 ${details.thinking}`, details.thinkingLevels.map(value => ({ value, label: value })));
  if (value !== undefined) await request(dataDir, `/sessions/${id}/thinking`, { thinking: value });
}

export async function history(dataDir: string, id: string, view: TerminalView, fork: boolean) {
  const history = await request<SessionDetails['entries']>(dataDir, `/sessions/${id}/entries`);
  const entries = history.filter(entry => entry.role === 'user' || entry.role === 'assistant');
  if (!entries.length) { view.show('历史', '当前还没有可查看的对话节点。'); return; }
  const selected = await view.choose(fork ? '从此节点之后新开工作 session（文件不会回档）' : '会话历史', entries.map(entry => ({ value: entry.id, label: `${entry.role} · ${entry.text.replace(/\s+/g, ' ').slice(0, 160)}` })));
  if (!selected) return;
  if (fork) {
    await request(dataDir, '/messages', { sessionId: id, text: `/fork ${selected}`, mode: 'followUp' });
    view.show('分支请求已接收', '通过当前会话的执行队列建立分支，完成后可按记录中的会话 ID 核对；原会话与文件保留。');
  } else view.show('会话历史', entries.find(entry => entry.id === selected)!.text);
}

export async function respond(dataDir: string, view: TerminalView) {
  const snapshot = await request<Snapshot>(dataDir, '/snapshot');
  const pending = snapshot.interactions ?? [];
  if (!pending.length) { view.show('扩展交互', '当前没有待答复的交互。'); return; }
  const selected = pending.length === 1 ? pending[0]!.request.id : await view.choose('等待答复的扩展', pending.map(item => ({ value: item.request.id,
    label: `${snapshot.sessions.find(session => session.id === item.sessionId)?.title} · ${item.request.title}` })));
  const item = pending.find(item => item.request.id === selected);
  if (!item) return;
  const value = await view.interact(item.request);
  await request(dataDir, `/sessions/${item.sessionId}/answer`, { id: item.request.id, value });
}
