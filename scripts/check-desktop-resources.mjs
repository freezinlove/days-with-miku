import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { request } from '../dist/client.js';

const items = async () => (await request(process.env.MIKU_HOME, '/resources')).items;

/** Local Git repositories standing in for GitHub: one with two Skills, one with none. Only Git
 *  processes the backend starts see the redirect; nothing contacts GitHub. Call before the
 *  backend starts so it inherits the environment. */
export function prepareResourcesFixture(profile) {
  const repos = { skills: { 'skills/pick-one/SKILL.md': 'pick-one', 'skills/pick-two/SKILL.md': 'pick-two', 'README.md': '' }, empty: { 'README.md': 'nothing' } };
  const env = { GIT_CONFIG_COUNT: String(Object.keys(repos).length), GIT_ALLOW_PROTOCOL: 'file' };
  Object.entries(repos).forEach(([name, files], i) => {
    const cwd = join(profile, 'repos', name);
    for (const [file, skill] of Object.entries(files)) {
      mkdirSync(join(cwd, file, '..'), { recursive: true });
      writeFileSync(join(cwd, file), skill && file.endsWith('SKILL.md') ? '---\nname: ' + skill + '\ndescription: Fixture Skill ' + skill + '.\n---\nBody\n' : skill);
    }
    const git = (...args) => execFileSync('git', args, { cwd, stdio: 'ignore' });
    git('init', '--quiet', '-b', 'main'); git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
    env['GIT_CONFIG_KEY_' + i] = 'url.' + pathToFileURL(cwd).href + '.insteadOf';
    env['GIT_CONFIG_VALUE_' + i] = 'https://github.com/fixture/' + name + '.git';
  });
  Object.assign(process.env, env);
}

/** 「工具与扩展」: the list with switches, adding a local Skill through the add panel, switching it
 *  off and on from the row and the detail, the MCP check row, and removing it. `shot(name)` saves
 *  a screenshot. Layout checks: nothing overflows sideways and the row icons keep their size. */
export async function checkResourcesFlow(window, profile, capture = async () => {}) {
  // Let the last change paint before capturing.
  const shot = async name => { await wait(200); await capture(name); };
  const read = code => window.webContents.executeJavaScript(code).catch(error => { throw Error(error.message + '\n' + code); });
  const until = async (code, ms = 15000) => {
    const deadline = Date.now() + ms;
    while (!await read(code)) {
      if (Date.now() > deadline) throw Error('等待「工具与扩展」界面超时：' + code);
      await wait(50);
    }
  };
  const click = async selector => {
    if (!await read(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el?.click(); return !!el; })()`)) throw Error('找不到 ' + selector);
  };
  const fits = selector => read(`[...document.querySelectorAll(${JSON.stringify(selector)})].every(el => el.scrollWidth <= el.clientWidth + 1)`);

  const skill = join(profile, 'fixture skill');
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: desk-fixture\ndescription: A fixture Skill with a long description that should be cut with an ellipsis instead of pushing the switch out of the row.\n---\n# Fixture\n\nBody.\n');
  await request(process.env.MIKU_HOME, '/resources', { action: 'add', source: JSON.stringify({ mcpServers: { local: { command: 'node', args: ['-e', ''] } } }) });

  await click('[data-open=settings]');
  await until("document.querySelector('#ws .wh b')?.textContent.trim() === '设置'");
  await click('[data-page=ext]');
  await until("!!document.querySelector('.res-head [data-add]') && !!document.querySelector('[data-res]')");
  assert.equal(await read("!!document.querySelector('#res-source')"), false, '列表页不再常驻输入框');
  assert.deepEqual(await read("[...document.querySelectorAll('.res-head button')].map(b=>b.ariaLabel || b.textContent.trim())"),
    ['打开工具配置文件夹', '添加']);
  await until("!document.querySelector('[data-config-folder]').hidden");
  await shot('resources-list');

  // Add through the panel.
  await click('.res-head [data-add]');
  await until("document.querySelector('#ws .wh b')?.textContent.trim() === '添加' && document.activeElement?.id === 'res-source'");
  await click('#ws [data-nav=back]');
  await until("!!document.querySelector('.res-head')");
  await click('.res-head [data-add]');
  await until("document.activeElement?.id === 'res-source'");
  await read(`document.querySelector('#ws .res-actions [data-add]').click()`);
  await until("document.querySelector('#ws .res-add-note').classList.contains('bad')");
  await read(`(() => { const t = document.querySelector('#res-source'); t.value = ${JSON.stringify(skill)}; t.dispatchEvent(new Event('input')); })()`);
  await shot('resources-add');
  await read(`document.querySelector('#ws .res-actions [data-add]').click()`);
  await until("!!document.querySelector('.res-head') && document.querySelector('.res-note')?.textContent.includes('desk-fixture')");
  const id = (await items()).find(item => item.name === 'desk-fixture')?.id;
  assert.ok(id, '新 Skill 出现在清单里');
  const toggle = `[data-toggle=${JSON.stringify(id)}]`;
  await until(`!!document.querySelector(${JSON.stringify(toggle)})?.checked`);
  assert.ok(await fits('.set .pg, .rs-open, .rs .tx'), '列表没有横向溢出');
  const icon = await read("(() => { const r = document.querySelector('.rs-ic').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })()");
  assert.equal(icon[0], icon[1], '行首图标是正方形');

  assert.ok(await read(`document.querySelector(${JSON.stringify('[data-res=' + JSON.stringify(id) + ']')}).closest('.rs').classList.contains('fresh')`), '新加的行有标记');

  // Switch off and on from the row.
  await click(toggle);
  await until(`!document.querySelector(${JSON.stringify(toggle)})?.checked && document.querySelector(${JSON.stringify(toggle)}).closest('.rs').classList.contains('disabled')`);
  assert.equal((await items()).find(item => item.id === id).status, 'disabled');
  await shot('resources-disabled');
  await click(toggle);
  await until(`document.querySelector(${JSON.stringify(toggle)})?.closest('.rs').classList.contains('ok')`);
  assert.equal((await items()).find(item => item.id === id).status, 'ok');

  // Detail: switch in the header, body, remove at the bottom.
  await click(`[data-res=${JSON.stringify(id)}]`);
  await until("document.querySelector('#ws .wh b')?.textContent.trim() === 'desk-fixture' && !!document.querySelector('.res-body')");
  await click(`#ws .wh ${toggle}`);
  const head = JSON.stringify('#ws .wh ' + toggle);
  await until(`!document.querySelector(${head})?.checked && !document.querySelector(${head}).disabled`);
  assert.equal((await items()).find(item => item.id === id).status, 'disabled');
  await click(`#ws .wh ${toggle}`);
  await until(`!!document.querySelector(${head})?.checked && !document.querySelector(${head}).disabled`);
  await until("document.querySelector('#ws .wf .res-note')?.textContent.includes('下一轮')");
  await shot('resources-detail');
  await click('[data-remove]');
  await until("document.querySelector('[data-remove]')?.textContent === '确认移除'");
  await click('[data-remove]');
  await until("!!document.querySelector('.res-head')");
  assert.equal((await items()).some(item => item.id === id), false, '移除后清单里没有了');
  await until(`!document.querySelector(${JSON.stringify(toggle)})`);

  // A GitHub repository with two Skills: pick one of them.
  const setSource = value => read(`(() => { const t = document.querySelector('#res-source'); t.value = ${JSON.stringify(value)}; t.dispatchEvent(new Event('input')); })()`);
  await click('.res-head [data-add]');
  await until("document.activeElement?.id === 'res-source'");
  await setSource('https://github.com/fixture/empty');
  await click('#ws .res-actions [data-add]');
  await until("document.querySelector('#ws .res-add-note').classList.contains('bad')", 30000);
  assert.match(await read("document.querySelector('#ws .res-add-note').textContent"), /没有找到 Skill/);
  assert.equal(await read("document.querySelector('#ws .wh b')?.textContent.trim()"), '添加', '出错时留在添加面板');
  await shot('resources-error');
  await setSource('https://github.com/fixture/skills');
  await click('#ws .res-actions [data-add]');
  await until("document.querySelectorAll('[data-choose] input').length === 2", 30000);
  assert.equal(await read("document.querySelector('[data-add-picked]').textContent"), '添加选中的 2 个');
  await read("document.querySelector('[data-choose] input[value=\"skills/pick-two\"]').click()");
  await until("document.querySelector('[data-add-picked]').textContent === '添加选中的 1 个'");
  await shot('resources-choose');
  await click('[data-add-picked]');
  await until("!!document.querySelector('.res-head') && document.querySelector('.res-note')?.textContent.includes('pick-one')", 30000);
  const names = (await items()).map(item => item.name);
  assert.ok(names.includes('pick-one') && !names.includes('pick-two'), '只添加了选中的 Skill');
  await until("!!document.querySelector('.rs.fresh')");
  await shot('resources-picked');

  // MCP detail: check row.
  await click('[data-res="mcp:local"]');
  await until("!!document.querySelector('[data-check-now]')");
  await click('[data-check-now]');
  await until("/已连接|连接失败/.test(document.querySelector('[data-check-text]').textContent)", 60000);
  await shot('resources-mcp');
  await click('#ws [data-nav=back]');
  await until("!!document.querySelector('.res-head')");
  await click('[data-nav=close]');

  const latest = await read(`(async () => {
    const { mountResources, resourcePanel } = await import('./ui/resources.js');
    const results = [];
    for (const detail of [false, true]) {
      const root = document.createElement('div'), pending = [];
      const controller = new AbortController();
      let notify;
      const options = {
        api: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
        store: { subscribe(handler) { notify = handler; return () => {}; } },
        signal: controller.signal,
      };
      let close;
      if (detail) close = resourcePanel(options).render(root, { id: 'fixture' });
      else void mountResources(root, options);
      notify({}, [{ type: 'snapshot' }]);
      notify({}, [{ type: 'resources' }]);
      const response = name => {
        const item = { id: 'fixture', kind: 'skill', name, status: 'ok', source: 'fixture' };
        return detail ? item : { items: [item] };
      };
      pending[2].resolve(response('latest'));
      pending[1].resolve(response('obsolete'));
      pending[0].reject(Error('late error'));
      await Promise.resolve();
      results.push(root.textContent.includes('latest') && !/obsolete|late error/.test(root.textContent));
      controller.abort();
      close?.();
    }
    return results;
  })()`);
  assert.deepEqual(latest, [true, true], '列表和详情都应忽略迟到的旧响应及错误');
}
