import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { request } from '../dist/client.js';

const items = async () => (await request(process.env.MIKU_HOME, '/resources')).items;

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

  await until("document.querySelector('#ws .wh b')?.textContent.trim() === '设置'");
  await click('[data-page=ext]');
  await until("!!document.querySelector('.res-head [data-add]') && !!document.querySelector('[data-res]')");
  assert.equal(await read("!!document.querySelector('#res-source')"), false, '列表页不再常驻输入框');
  await shot('resources-list');

  // Add through the panel.
  await click('.res-head [data-add]');
  await until("document.querySelector('#ws .wh b')?.textContent.trim() === '添加' && document.activeElement?.id === 'res-source'");
  await click('#ws [data-nav=back]');
  await until("!!document.querySelector('.res-head')");
  await click('.res-head [data-add]');
  await until("document.activeElement?.id === 'res-source'");
  await read(`document.querySelector('#ws .res-drop [data-add]').click()`);
  await until("document.querySelector('#ws .res-add-note').classList.contains('bad')");
  await read(`(() => { const t = document.querySelector('#res-source'); t.value = ${JSON.stringify(skill)}; t.dispatchEvent(new Event('input')); })()`);
  await shot('resources-add');
  await read(`document.querySelector('#ws .res-drop [data-add]').click()`);
  await until("!!document.querySelector('.res-head') && document.querySelector('.res-note')?.textContent.includes('desk-fixture')");
  const id = (await items()).find(item => item.name === 'desk-fixture')?.id;
  assert.ok(id, '新 Skill 出现在清单里');
  const toggle = `[data-toggle=${JSON.stringify(id)}]`;
  await until(`!!document.querySelector(${JSON.stringify(toggle)})?.checked`);
  assert.ok(await fits('.set .pg, .rs-open, .rs .tx'), '列表没有横向溢出');
  const icon = await read("(() => { const r = document.querySelector('.rs-ic').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })()");
  assert.equal(icon[0], icon[1], '行首图标是正方形');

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
  await shot('resources-detail');
  await click('[data-remove]');
  await until("document.querySelector('[data-remove]')?.textContent === '确认移除'");
  await click('[data-remove]');
  await until("!!document.querySelector('.res-head')");
  assert.equal((await items()).some(item => item.id === id), false, '移除后清单里没有了');
  await until(`!document.querySelector(${JSON.stringify(toggle)})`);

  // MCP detail: check row.
  await click('[data-res="mcp:local"]');
  await until("!!document.querySelector('[data-check-now]')");
  await click('[data-check-now]');
  await until("/已连接|连接失败/.test(document.querySelector('[data-check-text]').textContent)", 60000);
  await shot('resources-mcp');
  await click('#ws [data-nav=back]');
  await until("!!document.querySelector('.res-head')");
  await click('[data-nav=close]');
}
