// Settings → 模型: her model, the model for new work, and the services they come from.
import { modelLimit } from '../../dist/model-limits.js';
import { escapeHtml as esc } from './markdown.js';
import { icon } from './panel.js';
import { orderedModels, thinkingLabels } from './models.js';
import { modelDirectory, modelDirectoryFields } from './model-directory.js';
import { accountFields, bindAccount } from './provider-login.js';
import { helpIcon } from './tooltips.js';
import { feedback } from './settings-feedback.js';

const compatible = { 'openai-completions': 'OpenAI 兼容', 'anthropic-messages': 'Anthropic 兼容' };
// The first eight available entries are visible. Unlisted SDK providers follow alphabetically.
const providerLabels = new Map([
  ['openai-codex', 'Codex'], ['deepseek', 'DeepSeek'],
  ['moonshotai-cn', 'Kimi（国内）'], ['qwen-token-plan-individual-cn', '千问 Token Plan（国内个人版）'],
  ['zai-coding-cn', '智谱 Coding（国内）'], ['minimax-cn', 'MiniMax（国内）'],
  ['anthropic', 'Anthropic Claude'], ['google', 'Google Gemini'],

  ['openai', 'OpenAI'], ['openrouter', 'OpenRouter'],
  ['google-ai-ultra', 'Google AI Ultra'], ['google-vertex', 'Google Vertex AI'],
  ['github-copilot', 'GitHub Copilot'], ['xai', 'xAI Grok'],
  ['moonshotai', 'Kimi（国际）'], ['kimi-coding', 'Kimi Coding'],
  ['qwen-token-plan-cn', '千问 Token Plan（国内团队版）'],
  ['qwen-token-plan-individual', '千问 Token Plan（国际个人版）'],
  ['qwen-token-plan', '千问 Token Plan（国际团队版）'],
  ['zai', '智谱 Coding（国际）'], ['minimax', 'MiniMax（国际）'],
  ['xiaomi', '小米 MiMo'], ['xiaomi-token-plan-cn', '小米 Token Plan（国内）'],
  ['xiaomi-token-plan-sgp', '小米 Token Plan（新加坡）'],
  ['xiaomi-token-plan-ams', '小米 Token Plan（阿姆斯特丹）'],
  ['ant-ling', '蚂蚁百灵'], ['azure', 'Azure OpenAI'],
]);

function cloudFields(p) {
  const fields = p.id === 'azure' ? [['resource','Azure 资源名称','例如 my-resource']]
    : p.id === 'cloudflare-workers-ai' || p.id === 'cloudflare-ai-gateway'
      ? [['account','Cloudflare 账户 ID','32 位 Account ID']] : [];
  if (p.id === 'cloudflare-ai-gateway') fields.push(['gateway','网关 ID','Gateway ID']);
  return fields.map(([id, label, hint]) => `<div class="fld"><label>${label}
    <input data-cloud="${id}" autocomplete="off" value="${esc(p.cloud?.[id] ?? '')}"
      placeholder="${p.cloudDefaults && !p.cloud ? '留空沿用已有配置' : hint}"></label></div>`).join('');
}

const option = (value, label, selected = false) => `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;
const selectedContent = '<button type="button"><selectedcontent></selectedcontent></button>';
const optionsFor = (ids, selected) => selectedContent + ids.map(id => option(id, id, id === selected)).join('');
const formNote = form => (text, tone = 'bad') => feedback(form.querySelector('[data-note]'), text, tone);
const same = (a, b) => !!a && !!b && a.provider === b.provider && a.id === b.id;

export function connectModel(dialog, options) {
  const pg = dialog.querySelector('.pg'), controller = new AbortController();
  dialog.querySelector('[data-close]').onclick = () => { controller.abort(); dialog.close(); };
  dialog.oncancel = () => controller.abort();
  dialog.onclose = () => {
    if (dialog.open) return;
    controller.abort();
    pg.replaceChildren();
    if (options.models.ready()) document.getElementById('input').focus();
  };
  pg.textContent = '正在读取服务商…';
  dialog.showModal();
  void connectionForm(pg, { ...options, signal: controller.signal, dialog })
    .catch(error => {
      if (!controller.signal.aborted) {
        pg.innerHTML = '<div role="alert"></div>';
        feedback(pg.firstElementChild, error.message, 'bad');
      }
    });
}

export async function connectionForm(pg, { api, desktop, models, edit, signal, dialog, onStep, onDraft }) {
  const readProviders = async () => {
    const data = await api('/desktop-providers');
    for (const p of data.native ?? []) {
      p.originalName = p.name;
      p.name = providerLabels.get(p.id) ?? p.name;
    }
    return data;
  };
  let providers = await readProviders();
  const nativeName = id => providers.native.find(p => p.id === id)?.name;
  if (signal.aborted) return;
  if (!providers.supportsModelDirectory) {
    pg.textContent = '当前后台不支持新版模型设置。请等任务结束后重启后台，再打开模型设置。';
    return;
  }
  await models.refresh();
  if (signal.aborted) return;
  let cleanup = [];
  const back = dialog?.querySelector('[data-back]');
  const title = dialog?.querySelector('#connection-title');
  const heading = title?.textContent;
  if (dialog) back.onclick = () => home();
  signal.addEventListener('abort', () => {
    for (const fn of cleanup) fn();
    if (dialog) {
      title.title = title.textContent = heading;
      back.hidden = true;
      back.disabled = false;
      back.onclick = null;
    }
  }, { once: true });
  let listTop = 0;
  const replace = (html, name) => {
    for (const fn of cleanup) fn();
    cleanup = [];
    const scroller = pg.closest('.pg') ?? pg;
    if (pg.querySelector('.model-settings')) listTop = scroller.scrollTop;
    scroller.scrollTop = 0;
    pg.innerHTML = html;
    if (dialog) {
      title.title = title.textContent = name || heading;
      back.hidden = !name;
    }
  };
  const $ = s => pg.querySelector(s);
  const reload = async () => { [providers] = await Promise.all([readProviders(), models.refresh()]); };
  const pinned = '已创建的工作（包括排队中和之后续做的工作）仍会使用原来的模型。';
  function impact(provider, keep = []) {
    const { companion, worker } = models.get();
    const removed = model => model && model.provider === provider && !keep.includes(model.id);
    const slots = [];
    if (removed(companion.model)) slots.push('Miku 用的模型');
    if (removed(worker.model ?? companion.model)) slots.push(worker.model ? '工作用的模型' : '工作用的模型（跟随 Miku）');
    return slots.length ? slots.join('、') + '需重新选择。' : '';
  }

  // ---- home: two model slots and the service list ----
  function home(message = '') {
    if (dialog) return chooser();
    const list = [...providers.relays, ...providers.native.filter(p => p.configured)];
    replace(`<div class="model-settings">
      <div class="model-slots">
        <div class="slot" data-role="companion"><span class="slot-label">Miku 用的模型</span><div class="slot-row" data-slot></div></div>
        <div class="slot" data-role="worker"><div class="help-label"><span class="slot-label">工作用的模型</span>${helpIcon('工作模型说明', '此设置只影响之后新开始的工作。')}</div><div class="slot-row" data-slot></div></div>
        <small data-slot-note role="status"></small>
      </div>
      <div class="provider-head"><b>服务商</b><button class="b1" data-add-provider>${icon('plus')}添加服务商</button></div>
      <div data-provider-note role="status" class="ok">${esc(message)}</div>
      <div class="provider-list">${list.length ? list.map((p, index) => `<div class="provider-row">
        <div class="provider-description"><b>${esc(p.name)}</b><div data-provider-status aria-live="polite"></div></div>
        <div class="provider-actions">
          <button type="button" class="b2" data-provider-check popovertarget="provider-check-${index}" aria-label="检测 ${esc(p.name)}">检测</button>
          <button type="button" class="ib" data-provider-edit="${esc(p.id)}" aria-label="编辑服务商 ${esc(p.name)}">${icon('edit')}</button>
          <button type="button" class="ib danger" data-provider-delete="${esc(p.id)}" aria-label="删除服务商 ${esc(p.name)}">${icon('trash')}</button>
        </div>
        <div class="provider-check" id="provider-check-${index}" popover aria-label="检测 ${esc(p.name)}"></div>
      </div>`).join('')
        : '<p class="from">还没有服务商，点击「添加服务商」开始配置。</p>'}</div>
      </div>`);
    const renderSlots = () => {
      for (const slot of pg.querySelectorAll('.slot')) renderSlot(slot.querySelector('[data-slot]'), slot.dataset.role);
    };
    renderSlots();
    cleanup.push(models.subscribe(renderSlots));
    const outside = event => {
      for (const combo of pg.querySelectorAll('.combo[open]')) if (!combo.contains(event.target)) combo.open = false;
    };
    document.addEventListener('pointerdown', outside);
    cleanup.push(() => document.removeEventListener('pointerdown', outside));
    pg.querySelectorAll('.provider-row').forEach((row, index) => providerActions(row, list[index]));
    $('[data-add-provider]').onclick = chooser;
    if (listTop) (pg.closest('.pg') ?? pg).scrollTop = listTop;
    onStep?.();
  }

  // A saved login stays on file after the service rejects it; only matters while the account is what we use.
  const loginExpired = p => !!p.loginExpired && p.sharedAuth === 'oauth' && (!p.hasKey || !!p.preferAccount);

  function credentialsLabel(p) {
    if (p.preferAccount && p.sharedAuth !== 'oauth') return '需要登录';
    return p.sharedAuth === 'oauth' && (!p.hasKey || p.preferAccount) ? '已登录' : p.hasKey || p.authenticated ? '已配置' : '待配置';
  }

  function networkStatus({ state, httpStatus: code, message }) {
    if (state === 'unavailable') return { text: '无法确定服务地址' };
    if (state === 'unreachable') return { text: message, tone: 'failed' };
    // The probe sends no credentials. A response alone cannot establish model access.
    if (code >= 500) return { text: '服务暂时异常', tone: 'slow' };
    if (code === 429) return { text: '服务有响应，请求受限', tone: 'slow' };
    if (code === 401 || code === 403) return { text: '服务有响应，尚未验证授权' };
    if (code >= 400) return { text: '服务有响应，尚未验证接口' };
    if (code >= 300) return { text: '服务地址发生跳转', tone: 'slow' };
    return state === 'slow' ? { text: '响应较慢', tone: 'slow' } : { text: '服务地址可达', tone: 'ready' };
  }

  function checkModel(p) {
    const choices = orderedModels(p.models.map(m => typeof m === 'string' ? m : m.id));
    const { companion, worker } = models.get();
    const selected = [companion.model, worker.model].filter(m => m?.provider === p.id).map(m => m.id);
    const available = choices.find(id => models.find({ provider: p.id, id })?.available);
    return [choices, [...selected, p.tested, available, choices[0]].find(id => choices.includes(id))];
  }

  function providerActions(row, p) {
    const find = s => row.querySelector(s);
    const panel = find('.provider-check'), trigger = find('[data-provider-check]');
    const editButton = find('[data-provider-edit]'), del = find('[data-provider-delete]');
    const status = find('[data-provider-status]');
    let pending = '', chosen;
    const current = () => row.isConnected && !signal.aborted;
    const position = () => {
      if (!panel.matches(':popover-open')) return;
      const anchor = trigger.getBoundingClientRect();
      const gap = parseFloat(getComputedStyle(panel).paddingTop) / 2;
      const { width, height } = panel.getBoundingClientRect();
      const below = anchor.bottom + gap, above = anchor.top - height - gap;
      const top = below + height <= innerHeight - gap ? below : above;
      panel.style.left = Math.max(gap, Math.min(anchor.right - width, innerWidth - width - gap)) + 'px';
      panel.style.top = Math.max(gap, Math.min(top, innerHeight - height - gap)) + 'px';
    };
    const size = new ResizeObserver(position);
    const stopPositioning = () => {
      size.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
    cleanup.push(stopPositioning);
    const renderStatus = () => {
      const { network, modelCheck, tested } = p;
      const { text, tone = '' } = pending === 'network' || pending === 'model' ? { text: '检测中…', tone: 'loading' }
        : loginExpired(p) ? { text: '登录已失效，需要重新登录', tone: 'failed' }
        : modelCheck && !modelCheck.ok ? { text: '测试失败 · ' + modelCheck.id, tone: 'failed' }
        : modelCheck || tested ? { text: '测试通过 · ' + (modelCheck?.id ?? tested), tone: 'ready' }
        : network ? networkStatus(network) : { text: credentialsLabel(p) + ' · 尚未检测' };
      status.innerHTML = `<span><i class="provider-dot ${tone}"></i>${esc(text)}</span>`;
    };
    const busyRow = kind => {
      pending = kind;
      editButton.disabled = del.disabled = !!kind;
      renderStatus();
    };
    const networkResult = () => {
      const result = p.network;
      if (!result) return '';
      if (result.state === 'unavailable') return `<p>${esc(result.message)}</p>`;
      if (result.state === 'unreachable') return failure(result);
      return `<details><summary class="b2 setting-expand">${esc(networkStatus(result).text)}${icon('back')}</summary>
          <p>HTTP ${esc(result.httpStatus)} · ${esc(result.ms)} ms</p></details>`;
    };
    const failure = (result, prefix = '') => `<p class="bad">${prefix}${esc(result.message)}</p>` +
      (result.detail || result.httpStatus ? `<details><summary class="b2 setting-expand">错误详情${icon('back')}</summary>
        <pre>${esc([result.httpStatus && 'HTTP ' + result.httpStatus, result.detail].filter(Boolean).join('\\n'))}</pre>
        <button type="button" class="ib" data-copy aria-label="复制检测错误">${icon('copy')}</button> <small data-copy-status role="status"></small></details>` : '');
    const modelResult = () => {
      const result = p.modelCheck;
      if (result?.id !== select.value) return p.tested === select.value ? '<p>上次测试通过</p>' : '';
      if (!result.ok) return failure(result, '模型调用失败 · ');
      return `<p class="provider-result ok">${icon('check')}模型调用正常 · ${result.ms} ms</p>`;
    };
    const drawResults = () => {
      const failed = p.modelCheck?.id === select.value && !p.modelCheck.ok;
      test.textContent = failed ? '重新测试' : '测试';
      find('[data-fix]').hidden = !failed;
      for (const [name, markup] of [['network', networkResult()], ['model', modelResult()]]) {
        const output = find('[data-' + name + '-result]');
        output.innerHTML = markup;
        const copy = output.querySelector('[data-copy]');
        if (copy) copy.onclick = async () => {
          const status = copy.parentElement.querySelector('[data-copy-status]');
          try {
            const result = name === 'network' ? p.network : p.modelCheck;
            await navigator.clipboard.writeText([result.httpStatus ? 'HTTP ' + result.httpStatus : '', result.message, result.detail].filter(Boolean).join('\n'));
            status.textContent = '已复制';
          } catch { status.textContent = '复制失败'; }
        };
      }
    };
    const choices = checkModel(p)[0];
    panel.innerHTML = `<div class="provider-check-line"><b>连接检测</b>
        <button type="button" class="ib" data-close-check aria-label="关闭检测">${icon('x')}</button></div>
      <div class="provider-check-line"><div class="help-label"><strong>网络连通性</strong>${helpIcon('网络连通性说明', '检查服务地址能否访问。模型和凭据的权限可通过下方的模型测试确认。')}</div>
        <button type="button" class="b2" data-network autofocus>检测</button></div>
      <div data-network-result aria-live="polite"></div>
      <label class="fld">测试模型<select aria-label="测试模型">${optionsFor(choices)}</select></label>
      <div data-model-result aria-live="polite"></div><div data-check-note role="status"></div>
      <small>发送一次测试请求，可能计费</small>
      <div class="provider-check-line"><button type="button" class="b2" data-fix hidden>编辑配置</button>
        <button type="button" class="b1" data-model>测试</button></div>`;
    find('[data-close-check]').onclick = () => panel.hidePopover();
    find('[data-fix]').onclick = () => { if (!pending) openProvider(p.id, p.modelCheck.id); };
    const select = panel.querySelector('select'), network = find('[data-network]'), test = find('[data-model]');
    const run = async kind => {
      if (pending || !select.value) return;
      busyRow(kind);
      const trigger = kind === 'network' ? network : test;
      trigger.setAttribute('aria-busy', 'true');
      const note = find('[data-check-note]');
      feedback(note, '检测中…');
      find(`[data-${kind}-result]`).replaceChildren();
      network.disabled = test.disabled = select.disabled = true;
      const fix = find('[data-fix]');
      if (fix) fix.disabled = true;
      try {
        const result = await api(kind === 'network' ? '/connections/check' : '/desktop-model/test', {
          provider: p.id, id: select.value, ...(kind === 'model' ? { detailed: true } : {}),
        });
        if (!current()) return;
        if (kind === 'network') p.network = result;
        else {
          p.modelCheck = result;
          if (result.ok) p.tested = result.id;
          else if (p.tested === result.id) delete p.tested;
          // The test may have been what found out, or what proved the login works again.
          if (p.sharedAuth === 'oauth') {
            const latest = await readProviders().catch(() => undefined);
            if (!current()) return;
            if (latest) p.loginExpired = latest.native.find(item => item.id === p.id)?.loginExpired;
          }
        }
        note.textContent = '';
        drawResults();
      } catch (error) { if (current()) feedback(note, error.message, 'bad'); }
      finally {
        if (current()) {
          trigger.removeAttribute('aria-busy');
          busyRow('');
          network.disabled = test.disabled = select.disabled = false;
          if (fix) fix.disabled = false;
          if (panel.matches(':popover-open') && document.activeElement === document.body) (kind === 'network' ? network : test).focus();
        }
      }
    };
    renderStatus();
    panel.addEventListener('beforetoggle', event => {
      if (event.newState !== 'open' || !current()) return stopPositioning();
      size.observe(panel);
      window.addEventListener('resize', position);
      window.addEventListener('scroll', position, true);
      if (pending) return;
      select.value = chosen ?? checkModel(p)[1] ?? '';
      drawResults();
      network.disabled = test.disabled = !choices.length;
    });
    select.onchange = () => { chosen = select.value; feedback(find('[data-check-note]'), ''); drawResults(); };
    network.onclick = () => void run('network');
    test.onclick = () => void run('model');
    editButton.onclick = () => { if (!pending) openProvider(p.id); };
    del.onclick = async () => {
      if (pending) return;
      busyRow('delete');
      try {
        const plan = await api('/connections/removal', { provider: p.id });
        if (!current() || !await confirmRemoval(row, { ...plan, name: p.name })) return;
        const result = await api('/connections/delete', { provider: p.id, sharedAuth: plan.sharedAuth });
        if (!current()) return;
        await reload();
        if (current()) {
          home(result.external ? '已移除。外部凭据仍可用，可从「添加服务商」重新启用。' : '已删除 ' + p.name);
          const next = plan.slots[0];
          (next ? $(`[data-role="${next}"] summary`) : $('[data-add-provider]')).focus();
        }
      } catch (error) { if (current()) feedback($('[data-provider-note]'), error.message, 'bad'); }
      finally { if (current()) { busyRow(''); del.focus({ preventScroll: true }); } }
    };
  }

  function confirmRemoval(row, plan) {
    const modal = document.createElement('dialog');
    modal.className = 'provider-removal';
    modal.setAttribute('aria-labelledby', 'provider-removal-title');
    const slots = plan.slots.map(role => role === 'companion' ? 'Miku 用的模型' : plan.follows ? '工作用的模型（跟随 Miku）' : '工作用的模型');
    const count = plan.active + plan.history;
    modal.innerHTML = `<form method="dialog">
      <h3 id="provider-removal-title"><span class="provider-removal-icon">${icon('trash')}</span>删除 ${esc(plan.name)}？</h3>
      <p>${plan.relay ? '将从模型设置移除此服务商。' : '将移除该服务商的本地配置和应用保存的凭据。'}之后仍可重新添加。</p>
      ${slots.length ? '<p>以下模型需重新选择：</p><ul>' + slots.map(slot => '<li>' + slot + '</li>').join('') + '</ul>' : ''}
      ${plan.sharedAuth ? '<p>将' + (plan.sharedAuth === 'oauth' ? '退出账号登录' : '清除该服务商的 Pi 共享密钥') + '，其他使用同一份 Pi 认证的会话也会失去此凭据。</p>' : ''}
      ${plan.external ? '<p>' + (plan.external === 'environment' ? '环境变量' : '外部配置文件') + '提供的凭据仍可用，重新添加时可继续使用。</p>' : ''}
      ${plan.relay ? count ? '<p>' + pinned + '</p>' : ''
        : (plan.active ? '<p class="bad">有 ' + plan.active + ' 个运行中或排队中的会话，请等待结束或停止后再删除。</p>' : '') +
          (plan.history ? '<p>有 ' + plan.history + ' 个已有工作会话使用该服务商。再次续做前需重新添加服务商及凭据，原模型归属会保留。</p>' : '')}
      <div class="connection-actions"><button class="b2" value="cancel" autofocus>取消</button>
        <button class="b2 danger provider-confirm-delete" value="delete" ${plan.active && !plan.relay ? 'disabled' : ''}>${icon('trash')}确认删除</button></div>
    </form>`;
    return new Promise(resolve => {
      const close = () => modal.close('cancel');
      modal.addEventListener('close', () => {
        signal.removeEventListener('abort', close);
        modal.remove();
        resolve(modal.returnValue === 'delete');
      }, { once: true });
      signal.addEventListener('abort', close, { once: true });
      row.append(modal);
      modal.showModal();
    });
  }

  // One model choice plus its thinking level. The worker slot can follow her model.
  function renderSlot(row, role) {
    const data = models.get(), slot = data[role] ?? {};
    const follows = role === 'worker' && !slot.model;
    const effective = follows ? data.companion.model : slot.model;
    const chosen = models.find(effective);
    const label = effective && !chosen ? '需重新选择 · ' + (follows ? '跟 Miku 一样' : effective.id)
      : follows ? '跟 Miku 一样' : chosen?.id ?? '请选择模型';
    const providerName = nativeName(effective?.provider) ?? data.groups.find(group => group.provider === effective?.provider)?.name;
    const fullLabel = [providerName, follows && chosen ? chosen.id : label].filter(Boolean).join(' · ');
    if (!row.firstElementChild) row.innerHTML = `<details class="combo"><summary><span></span></summary><div class="menu combo-pop">
      <input type="search" placeholder="搜索模型" aria-label="搜索模型"><div class="combo-list"></div></div></details>
      <div class="think" data-thinking hidden><span>思考</span><div class="seg" role="radiogroup" aria-label="思考强度"></div></div>`;
    const combo = row.querySelector('.combo'), search = row.querySelector('input'), list = row.querySelector('.combo-list');
    const summary = combo.querySelector('summary');
    summary.title = fullLabel;
    summary.setAttribute('aria-label', fullLabel);
    summary.firstElementChild.textContent = follows || !chosen ? label : fullLabel;
    const status = $('[data-slot-note]');
    const pick = async (model, thinking) => {
      if (row.inert) return;
      combo.open = false;
      row.inert = true;
      feedback(status, '正在切换…');
      try {
        const result = await models.choose(role, model, thinking);
        feedback(status, result.pending && role === 'companion' ? '她这一轮说完后换用' : '');
      } catch (error) { feedback(status, error.message, 'bad'); }
      finally {
        row.inert = false;
        if (row.isConnected && document.activeElement === document.body) row.querySelector('summary').focus({ preventScroll: true });
      }
    };
    const draw = (refresh = false) => {
      const focused = list.contains(document.activeElement) ? document.activeElement : null;
      const top = refresh ? list.scrollTop : 0;
      const needle = search.value.trim().toLowerCase();
      const fragment = document.createDocumentFragment();
      if (role === 'worker' && !needle) fragment.append(item('跟 Miku 一样', follows, () => pick(undefined, slot.thinking)));
      for (const group of data.groups) {
        const name = nativeName(group.provider) ?? group.name;
        const shown = group.models.filter(m => [name, group.name, group.provider, m.id, m.name].join(' ').toLowerCase().includes(needle));
        if (!shown.length) continue;
        const heading = document.createElement('small');
        heading.textContent = name;
        fragment.append(heading);
        for (const m of shown) {
          const button = item(m.id, !follows && same(m, slot.model), () => pick(m, slot.thinking), m.available ? '' : '需要 API Key');
          button.dataset.choice = JSON.stringify([m.provider, m.id]);
          button.disabled = !m.available;
          fragment.append(button);
        }
      }
      if (!fragment.childNodes.length) fragment.append(needle ? '没有匹配的模型' : '先在下面添加服务商');
      list.replaceChildren(fragment);
      list.scrollTop = top;
      if (focused) {
        const next = [...list.querySelectorAll('button:enabled')].find(button => button.dataset.choice === focused.dataset.choice);
        (next ?? search).focus({ preventScroll: true });
      }
    };
    if (combo.open) draw(true);
    search.oninput = () => draw();
    combo.ontoggle = () => {
      if (!combo.open || !combo.isConnected) return;
      search.value = ''; draw(); search.focus({ preventScroll: true });
      combo.querySelector('.combo-pop').scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    combo.onfocusout = event => { if (event.relatedTarget && !combo.contains(event.relatedTarget)) combo.open = false; };
    combo.onkeydown = event => {
      if (event.isComposing || !combo.open) return;
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); combo.open = false; combo.querySelector('summary').focus();
      } else if (event.key === 'Enter' && event.target === search) {
        event.preventDefault(); list.querySelector('button:enabled')?.click();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const choices = [search, ...list.querySelectorAll('button:enabled')];
        const index = choices.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1);
        choices[Math.max(0, Math.min(index, choices.length - 1))].focus();
      }
    };

    const levels = chosen?.levels ?? [];
    // Thinking is one row of the levels this model has; it is hidden when there is nothing to choose.
    const think = row.querySelector('[data-thinking]'), seg = think.querySelector('.seg');
    think.hidden = levels.length < 2;
    seg.innerHTML = levels.map(level => `<button type="button" role="radio" aria-checked="${level === slot.thinking}" data-level="${esc(level)}">${esc(thinkingLabels[level] ?? level)}</button>`).join('');
    seg.onclick = event => {
      const level = event.target.closest('[data-level]')?.dataset.level;
      if (level && level !== slot.thinking) pick(follows ? undefined : slot.model, level);
    };
  }

  function item(text, pressed, onClick, hint = '') {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = button.textContent = text;
    button.setAttribute('aria-pressed', String(pressed));
    if (hint) { const span = document.createElement('span'); span.textContent = hint; button.append(span); }
    button.onclick = onClick;
    return button;
  }

  // ---- adding a service ----
  const testAction = label => `<div class="connection-actions">
    <button type="submit" class="b1">${label}</button></div>`;

  function chooser() {
    const known = new Map(providers.native.map(p => [p.id, p]));
    const ordered = [...providerLabels.keys()].map(id => known.get(id)).filter(Boolean);
    ordered.push(...providers.native.filter(p => !providerLabels.has(p.id)).sort((a, b) => a.name.localeCompare(b.name)));
    const first = ordered.slice(0, 8), rest = ordered.slice(8);
    const card = (p, kind) => {
      const oauth = p.methods?.includes('oauth');
      const method = oauth ? (p.methods.includes('api_key') ? 'API/账号登录' : '账号登录')
        : kind === 'relay' || p.methods?.includes('api_key') ? 'API' : '外部凭据';
      const status = p.preferAccount && p.sharedAuth !== 'oauth' ? '<span>需要登录</span>'
        : loginExpired(p) ? '<span>需要重新登录</span>' : p.configured
        ? `<span class="provider-configured" role="img" aria-label="已配置" title="已配置">${icon('check')}</span>`
        : `<span>${method}</span>`;
      return `<button type="button" data-${kind}="${esc(p.id)}"><strong title="${esc(p.originalName ?? p.name)}">${esc(p.name)}</strong>${status}${icon('back')}</button>`;
    };
    const available = dialog ? models.get().groups.flatMap(g => g.models.filter(m => m.available).map(m => ({ provider: g.provider, id: m.id }))) : [];
    replace(`<div class="provider-chooser">
      ${available.length ? `<form class="connection-form"><div class="fld"><label>已有连接<select>${selectedContent}${available.map((m,i) => option(i, (nativeName(m.provider) ?? m.provider)+' / '+m.id)).join('')}</select></label></div>
        ${testAction('测试并使用')}<div data-note role="status"></div></form>` : ''}
      <div class="fld"><input type="search" data-provider-search aria-label="搜索服务商" placeholder="搜索服务商"></div>
      <div class="provider-choices">${first.map(provider => card(provider, 'native')).join('')}</div>
      ${rest.length ? `<details class="more-providers"><summary class="b2 setting-expand">更多服务商${icon('back')}</summary><div class="provider-choices">${rest.map(p => card(p, 'native')).join('')}</div></details>` : ''}
      <p class="from">中转站或自建服务</p>
      <div class="provider-choices">${Object.entries(compatible).map(([api, name]) => card({ id: api, name }, 'relay')).join('')}</div>
    </div>`);
    const search = $('[data-provider-search]'), more = $('.more-providers');
    const groups = [...pg.querySelectorAll('.provider-choices')];
    const empty = document.createElement('p');
    empty.textContent = '没有匹配的服务商';
    empty.hidden = true;
    $('.provider-chooser').append(empty);
    let expanded;
    search.oninput = () => {
      const needle = search.value.trim().toLowerCase().replaceAll('z.ai', 'zai');
      if (more) {
        if (needle && expanded === undefined) expanded = more.open;
        more.open = needle ? true : expanded ?? more.open;
        more.querySelector('summary').hidden = !!needle;
        if (!needle) expanded = undefined;
      }
      for (const group of groups) {
        for (const button of group.children) {
          const text = [button.dataset.native, button.dataset.relay, button.firstElementChild.title, button.firstElementChild.textContent,
            button.dataset.relay && '中转站 自建服务'].join(' ').toLowerCase();
          button.hidden = !text.includes(needle);
        }
        group.hidden = !group.querySelector('button:not([hidden])');
        if (group.parentElement === more) more.hidden = group.hidden;
        if (group.previousElementSibling?.matches('.from')) group.previousElementSibling.hidden = group.hidden;
      }
      empty.hidden = groups.some(group => !group.hidden);
    };
    if (!dialog) onStep?.('添加服务商', () => { home(); $('[data-add-provider]').focus({preventScroll:true}); });
    if (available.length) $('form').onsubmit = event => {
      event.preventDefault();
      const {provider,id} = available[Number($('select').value)];
      const note = formNote($('form'));
      void busy($('.provider-chooser'), note, () => saveAndTest(note, null, provider, id));
    };
    for (const button of pg.querySelectorAll('[data-native]')) button.onclick = () => nativeEditor(known.get(button.dataset.native));
    for (const button of pg.querySelectorAll('[data-relay]')) button.onclick = () => relayEditor({ api: button.dataset.relay });
  }

  function openProvider(id, model) {
    const relay = providers.relays.find(p => p.id === id);
    const native = providers.native.find(p => p.id === id);
    if (relay) relayEditor(relay, model); else if (native) nativeEditor(native, model);
  }

  // The server tests a draft before publishing it. Existing connections only need a test.
  async function saveAndTest(note, data, provider, id, draft) {
    if (dialog && !id) return note('请选择模型');
    note(id ? '正在测试连接…' : '正在保存…', '');
    let saved;
    try {
      if (data) {
        const path = id ? '/connections/test-and-save' : data.provider ? '/connections/preset' : '/connections';
        saved = await api(path, { ...data, testModel: id });
      }
      else await api('/desktop-model/test', { provider, id });
    } catch (error) {
      if (!signal.aborted) note((id ? '连接未完成：' : '保存未完成：') + error.message);
      return;
    }
    if (signal.aborted) return;
    const target = saved?.id ?? provider;
    if (draft && saved?.id) draft.id = saved.id;
    try {
      if (dialog) {
        await models.choose('companion', { provider: target, id });
        if (!signal.aborted) dialog.close();
        return;
      }
      await reload();
      if (signal.aborted) return;
      if (id && !models.get().companion.model) await models.choose('companion', { provider: target, id });
      if (!signal.aborted) home(id ? '已保存，连接测试通过 · ' + id : '已保存，未测试连接');
    } catch (error) {
      if (!signal.aborted) note((data ? '已保存，' : '') + '更新模型选择失败：' + error.message);
    }
  }

  function editor(name, fields) {
    const adding = !!$('.provider-chooser');
    replace(`<form class="connection-form">
      ${fields}
      ${dialog ? testAction('测试并保存') : `<div class="connection-submit">
        <div class="fld" hidden><label for="settings-test-model">测试模型</label><select id="settings-test-model" data-test-model></select>
          <small>仅测试此模型，保存全部已选模型。</small></div>
        </div>
        <div class="connection-actions"><button type="submit" class="b1">测试并保存</button><button type="submit" class="b2" data-save-only>仅保存</button><button type="button" class="b2" data-cancel>取消</button></div>`}
      <div data-note role="status"></div></form>`, name);
    $('form').addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229 && event.target.matches('input')) event.preventDefault();
    });
    if (!dialog) {
      $('[data-cancel]').onclick = () => { home(); $('[data-add-provider]').focus({ preventScroll:true }); };
    }
    $('[data-secret], [data-endpoint], [data-oauth]')?.focus({ preventScroll:true });
    // Compare only saved fields. A filter, test target or expanded section is
    // not an edit. Never copy the credential into a snapshot or web storage.
    return (directory, overrides, id) => {
      if (!onStep) return;
      const form = $('form');
      const fields = [...form.querySelectorAll('[data-name],[data-endpoint],[data-cloud],[data-secret]')];
      const protocol = $('[data-protocol]'), original = protocol?.value;
      const method = () => form.querySelector('[data-auth-method][aria-pressed=true]')?.dataset.authMethod;
      const originalMethod = method();
      const dirty = () => fields.some(f => f.value !== f.defaultValue) || protocol?.value !== original ||
        method() !== originalMethod || directory.changed() || overrides.changed(directory.ids());
      onStep(name, adding ? chooser : $('[data-cancel]').onclick, dirty, id);
    };
  }

  function nativeEditor(p, focusModel) {
    const key = p.methods.includes('api_key'), login = p.methods.includes('oauth');
    const inherited = !dialog && p.configured && !p.selected ? new Set(p.models.map(model => model.id)) : null;
    const initial = p.selected ?? (inherited ? [...inherited] : []);
    if (dialog && p.configured && !p.selected) {
      const { companion, worker } = models.get();
      const choices = [companion.model, worker.model].filter(model => model?.provider === p.id).map(model => model.id);
      const previous = [...choices, p.tested, ...p.overrides.map(entry => entry.id)].find(id => p.models.some(model => model.id === id));
      if (previous) initial.push(previous);
    }
    const dual = key && login;
    let account = dual && (!!p.preferAccount || (p.sharedAuth === 'oauth' && !p.hasKey));
    const keyId = dialog ? 'connect-key' : 'preset-key';
    const placeholder = p.hasKey ? '输入新密钥可更换，留空沿用' : p.external ? '留空使用外部凭据'
      : p.sharedAuth === 'api_key' ? '留空使用 Pi 共享密钥' : '从服务商控制台复制 API Key';
    const track = editor(p.name, `
      <div class="fld provider-auth">
        ${dual ? `<div class="seg" role="group" aria-label="连接方式">
          <button type="button" data-auth-method="api_key">API Key</button>
          <button type="button" data-auth-method="oauth">账号登录</button></div>` : ''}
        ${key ? `<label data-key-field for="${keyId}">API Key${p.hasKey ? ' · 已配置' : ''}
          <input id="${keyId}" data-secret type="password" autocomplete="off" placeholder="${placeholder}"></label>` : ''}
        ${login ? accountFields(p) : ''}
      </div>
      ${cloudFields(p)}
      ${!key && !login && !p.authenticated ? '<small>此服务商需要外部凭据，请先在 Pi 或环境变量中配置。</small>' : ''}
      ${modelDirectoryFields}
      ${dialog ? '' : advanced(initial, focusModel, '', true)}`);
    const form = $('form'), note = formNote(form);
    const overrides = dialog ? null : overrideEditor(form, p.overrides, focusModel ?? checkModel(p)[1]);
    if (focusModel && !dialog) form.querySelector('.advanced').open = true;
    const draft = () => {
      const fields = [...form.querySelectorAll('[data-cloud]')];
      const cloud = fields.length && (p.cloud || !p.cloudDefaults || fields.some(el => el.value.trim()))
        ? Object.fromEntries(fields.map(el => [el.dataset.cloud,el.value.trim()])) : undefined;
      return { provider:p.id, authMethod: dual ? (account ? 'oauth' : 'api_key') : undefined,
        apiKey:account ? '' : form.querySelector('[data-secret]')?.value.trim() ?? '', cloud };
    };
    const methods = form.querySelectorAll('[data-auth-method]');
    function showMethod() {
      for (const button of methods) button.setAttribute('aria-pressed', String(account === (button.dataset.authMethod === 'oauth')));
      form.querySelector('[data-key-field]').hidden = account;
      form.querySelector('.account-login').hidden = !account;
      form.classList.toggle('login-required', account && p.sharedAuth !== 'oauth');
    }
    if (dual) {
      showMethod();
      if (account) form.querySelector('[data-oauth]').focus({ preventScroll:true });
    }
    const directory = modelDirectory(form, { api, draft, signal, cancelDiscovery: desktop?.cancelDiscovery, initial: dialog ? initial.slice(0, 1) : initial,
      presets: p.presets ?? p.models, single: !!dialog, hasKey: p.hasKey || p.external || p.sharedAuth === 'api_key',
      canDiscover: p.canDiscover, canAddModel: p.canAddModel,
      accountOnly: () => account || (!key && p.sharedAuth === 'oauth'),
      onChange(ids, metadata) {
        const warning = !dialog && p.configured && impact(p.id, ids);
        $('[data-model-impact]').textContent = warning ? '保存后，' + warning + pinned : '';
        overrides?.setIds(orderedModels(ids, metadata));
        onDraft?.();
      },
    });
    track(directory, overrides, p.id);
    for (const button of methods) button.onclick = () => {
      if (button.getAttribute('aria-pressed') === 'true') return;
      account = button.dataset.authMethod === 'oauth';
      showMethod();
      note('', '');
      directory.refreshAccess();
      onDraft?.();
    };
    if (login) cleanup.push(bindAccount(form, p, api, desktop, note, async () => {
      await reload();
      if (!form.isConnected || signal.aborted) return;
      p = providers.native.find(item => item.id === p.id) ?? p;
      directory.refreshAccess();
      return account && p.hasKey;
    }));
    form.onsubmit = event => {
      event.preventDefault();
      const ids = directory.ids();
      if (!ids.length) return directory.requireSelection();
      if (account && p.sharedAuth !== 'oauth') return note('请先完成账号登录。');
      const hasCredentials = p.hasKey || p.external || p.sharedAuth === 'api_key' || (!dual && (p.authenticated || p.sharedAuth || p.configured));
      if (!account && !draft().apiKey && !hasCredentials) {
        note(key ? '请填写 API Key。' : '请先完成账号登录。');
        form.querySelector('[data-secret], [data-oauth]')?.focus();
        return;
      }
      void busy(form, note, async () => {
        const keepInherited = inherited && inherited.size === ids.length && ids.every(id => inherited.has(id));
        const body = { ...draft(), models: keepInherited ? undefined : ids, catalog: directory.catalog(),
          ...(dialog ? { appendModels: true } : { overrides: overrides.read().filter(o => ids.includes(o.id)) }) };
        const testId = overrides?.testId() ?? ids[0];
        await saveAndTest(note, body, p.id,
          event.submitter?.hasAttribute('data-save-only') ? undefined : testId);
      }, event.submitter);
    };
  }

  function relayEditor(p, focusModel) {
    const editing = Boolean(p.id), openai = p.api !== 'anthropic-messages';
    const ids = [...(p.models ?? [])];
    const format = openai ? `<div class="fld"><label>接口格式<select data-protocol>
      ${selectedContent}${option('openai-completions', dialog ? 'Chat Completions' : 'Chat Completions（大多数服务）', p.api !== 'openai-responses')}${option('openai-responses', 'Responses', p.api === 'openai-responses')}</select></label></div>` : '';
    const track = editor(editing ? p.name : compatible[p.api], `
      <div class="fld"><label>接口地址<input required data-endpoint value="${esc(p.baseUrl ?? '')}" placeholder="${openai ? 'https://…/v1' : 'https://…'}" spellcheck="false"></label></div>
      <div class="fld"><label>API Key${p.hasKey ? ' · 已配置' : ''}<input data-secret type="password" autocomplete="off" placeholder="${p.hasKey ? '输入新密钥可更换，留空沿用' : '粘贴服务商提供的密钥'}"></label></div>
      ${modelDirectoryFields}
      ${dialog ? format : `<div class="fld"><label>名称<input data-name value="${esc(p.name ?? '')}" placeholder="留空按地址自动命名"></label></div>
        ${advanced(ids, focusModel, format)}`}`);
    const form = $('form'), note = formNote(form);
    const overrides = dialog ? null : overrideEditor(form, p.overrides, focusModel ?? (editing ? checkModel(p)[1] : undefined));
    if (focusModel && !dialog) form.querySelector('.advanced').open = true;
    const protocol = () => openai ? form.querySelector('[data-protocol]').value : 'anthropic-messages';
    const draft = () => ({ id: p.id, api: protocol(), baseUrl: $('[data-endpoint]').value.trim(), apiKey: $('[data-secret]').value.trim() });

    const directory = modelDirectory(form, { api, draft, signal, cancelDiscovery: desktop?.cancelDiscovery, initial: dialog ? ids.slice(0, 1) : ids, single: !!dialog,
      hasKey: p.hasKey,
      onChange(ids, metadata) {
        const warning = editing && impact(p.id, ids);
        $('[data-model-impact]').textContent = warning ? '保存后，' + warning + pinned : '';
        overrides?.setIds(orderedModels(ids, metadata));
        onDraft?.();
      },
    });
    track(directory, overrides, p.id);

    form.onsubmit = event => {
      event.preventDefault();
      const ids = directory.ids();
      if (!ids.length) return directory.requireSelection();
      void busy(form, note, () => saveAndTest(note, {
        ...draft(), name: $('[data-name]')?.value.trim(), models: ids, catalog: directory.catalog(), overrides: overrides?.read().filter(o => ids.includes(o.id)),
      }, p.id, event.submitter?.hasAttribute('data-save-only') ? undefined : overrides?.testId() ?? ids[0], p), event.submitter);
    };
  }

  // ---- 高级: per-model corrections. Empty fields use the catalog, the service, then defaults. ----
  function advanced(ids, focusModel, extra = '', native = false) {
    const format = '支持整数及缩写，例如 128K、1M。';
    return `<details class="advanced"><summary class="b2 setting-expand">${icon('sliders')}高级${icon('back')}</summary>${extra}
      <div class="fld"><div class="help-label"><label for="settings-override-model">模型参数</label>${helpIcon('高级参数说明', '留空时沿用 Pi 模型配置与服务商可提供的信息。可分别为每个模型设定参数。')}</div>
        <select id="settings-override-model" data-override-model>${optionsFor(ids, focusModel)}</select></div>
      <div class="model-limit-fields">
        <div class="fld"><div class="help-label"><label for="settings-context">上下文窗口</label>${helpIcon('上下文窗口说明', '自动沿用已知的上下文容量，缺少该信息时为 272K。' + format)}</div><input id="settings-context" data-context placeholder="自动"></div>
        <div class="fld"><div class="help-label"><label for="settings-max-output">最大输出</label>${helpIcon('最大输出说明', '自动沿用已知的输出上限，缺少该信息时为 32K，并受上下文窗口限制。' + format)}</div><input id="settings-max-output" data-max placeholder="自动"></div>
        <div class="fld"><div class="help-label"><label for="settings-image-input">图片输入</label>${helpIcon('图片输入说明', `自动按模型已知能力判断，缺少该信息时${native ? '仅接受文本' : '允许图片输入'}。选择支持或不支持可覆盖自动配置。`)}</div><select id="settings-image-input" data-image>${option('', '自动')}${option('on', '支持')}${option('off', '不支持')}</select></div>
        <div class="fld"><div class="help-label"><label for="settings-reasoning">推理</label>${helpIcon('推理能力说明', '自动沿用模型的已知推理能力，缺少该信息时关闭。选择支持或不支持可覆盖自动配置。')}</div><select id="settings-reasoning" data-reason>${option('', '自动')}${option('on', '支持')}${option('off', '不支持')}</select></div>
      </div>
      <small id="settings-limit-error" data-limit-error class="bad" role="status"></small></details>`;
  }

  function overrideEditor(form, saved = [], preferred) {
    const values = new Map(saved.map(o => [o.id, { ...o }]));
    const initial = new Map(values);
    const select = form.querySelector('[data-override-model]');
    const test = form.querySelector('[data-test-model]');
    const field = s => form.querySelector(s);
    const flag = value => value === undefined ? '' : value ? 'on' : 'off';
    const context = field('[data-context]'), maximum = field('[data-max]'), error = field('[data-limit-error]');
    const clearError = () => {
      error.textContent = '';
      for (const input of [context, maximum]) {
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-describedby');
      }
    };
    context.oninput = maximum.oninput = clearError;
    let current = select.value;
    const show = () => {
      clearError();
      const o = values.get(current) ?? {};
      field('[data-context]').value = o.contextWindow ?? '';
      field('[data-max]').value = o.maxTokens ?? '';
      field('[data-image]').value = o.input ? flag(o.input.includes('image')) : '';
      field('[data-reason]').value = flag(o.reasoning);
    };
    let input;
    const readFields = () => {
      input = context;
      const contextWindow = modelLimit(context.value);
      input = maximum;
      const maxTokens = modelLimit(maximum.value);
      if (contextWindow && maxTokens && maxTokens > contextWindow) throw Error('不能超过上下文窗口');
      const image = field('[data-image]').value, reason = field('[data-reason]').value;
      const savedInput = values.get(current)?.input;
      const withImages = savedInput?.includes('image') ? savedInput : ['text', 'image'];
      const entry = { id: current, contextWindow, maxTokens,
        input: image === 'on' ? withImages : image === 'off' ? ['text'] : undefined,
        reasoning: reason ? reason === 'on' : undefined };
      return Object.values(entry).filter(v => v !== undefined).length > 1 ? entry : undefined;
    };
    const store = (removing = false) => {
      if (!current) return;
      clearError();
      try {
        const entry = readFields();
        if (entry) values.set(current, entry); else values.delete(current);
      } catch (problem) {
        if (removing) return;
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', error.id);
        error.textContent = (input === context ? '上下文窗口：' : '最大输出：') + problem.message;
        form.querySelector('.advanced').open = true;
        form.querySelector('.model-limit-fields').scrollIntoView({ block: 'center', inline: 'nearest' });
        input.focus({ preventScroll: true });
        throw problem;
      }
    };
    select.onchange = () => {
      try { store(); } catch { select.value = current; return; }
      current = select.value; show();
    };
    show();
    return {
      testId: () => test.value,
      changed(ids) {
        const same = (a,b) => a?.contextWindow === b?.contextWindow && a?.maxTokens === b?.maxTokens &&
          a?.reasoning === b?.reasoning && a?.input?.join() === b?.input?.join();
        try {
          return ids.some(id => !same(initial.get(id), id === current ? readFields() : values.get(id)));
        } catch { return true; } // Incomplete or invalid text is still a draft.
      },
      read() { store(); return [...values.values()]; },
      setIds(ids) {
        const chosen = ids.includes(test.value) ? test.value : preferred;
        test.innerHTML = optionsFor(ids, chosen);
        test.parentElement.hidden = ids.length < 2;
        if (current && !ids.includes(current)) store(true);
        select.innerHTML = optionsFor(ids, current);
        if (current !== select.value) { current = select.value; show(); }
        select.disabled = !ids.length;
        for (const field of form.querySelectorAll('.model-limit-fields input, .model-limit-fields select')) field.disabled = !ids.length;
      },
    };
  }

  async function busy(form, note, fn, button = form.querySelector('[type=submit]')) {
    if (form.inert) return;
    const previous = document.activeElement;
    note('', '');
    form.inert = true;
    button?.setAttribute('aria-busy', 'true');
    if (back) back.disabled = true;
    try { await fn(); }
    catch (error) { if (!form.querySelector('[aria-invalid=true]')) note(error.message); }
    finally {
      form.inert = false;
      button?.removeAttribute('aria-busy');
      if (back && !signal.aborted) back.disabled = false;
      if (form.isConnected && !signal.aborted) {
        const invalid = form.querySelector('[aria-invalid=true]');
        if (invalid) invalid.focus({ preventScroll: true });
        else if (form.querySelector('[data-note].bad')) form.querySelector('[data-note]').scrollIntoView({ block:'nearest' });
        else if (form.contains(previous) && document.activeElement === document.body) previous.focus({ preventScroll: true });
      }
    }
  }

  if (edit) openProvider(edit.provider, edit.id); else home();
}
