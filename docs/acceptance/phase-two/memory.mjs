// HTTP and Pi races run in tests/server.test.ts and tests/memory.test.ts.
import { checkWindow } from './window.mjs';

async function checkMemory(root) {
  const { settingsPanel } = await import(root + 'web/ui/settings.js');
  const panel = document.getElementById('ws');
  panel.hidden = false;
  const $ = selector => panel.querySelector(selector);
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const expect = (ok, name) => { if (!ok) throw Error(name); };
  let current = '- old\n- tea\n', notify, writes = 0;
  const api = async (path, edit) => {
    if (path !== '/about-you') throw Error('Unexpected route ' + path);
    if (edit) {
      if (edit.expected !== current) throw Error('Conflict');
      current = edit.text;
      writes++;
    }
    return { text: current };
  };
  const store = { subscribe(fn) { notify = fn; return () => {}; } };
  const close = settingsPanel({ api, store }).render(panel, { page: 'me' });
  await tick();
  $('[data-edit-about]').click();
  const draft = $('[data-long]');
  draft.value = '- old\n- oolong\n';
  current = '- fresh\n- tea\n';
  notify(null, [{ type: 'about-you' }]);
  $('[data-long-save]').click(); await tick();
  expect(!writes && $('[data-latest]').value === current && draft.value === '- old\n- oolong\n'
    && document.activeElement === draft && $('[data-long-save]').disabled, 'stale draft was lost or silently applied');
  draft.value = '- fresh\n- oolong\n'; draft.dispatchEvent(new Event('input'));
  $('[data-long-save]').click(); await tick();
  expect(writes === 1 && current === draft.value, 'reviewed draft');
  current = '- same\r\n- new\r\n- same\r\n';
  $('[data-forget="1"]').click(); await tick();
  expect(writes === 1 && $('[data-note]').textContent.includes('手记') && $('.memory-list').children.length === 3, 'stale index');
  $('[data-forget="2"]').click(); await tick();
  expect(writes === 2 && current === '- same\r\n- new\r\n', 'wrong duplicate deleted or line endings changed');
  close();
  return 'PASS memory conflicts, retained draft, stale delete, duplicate rows and CRLF';
}

checkWindow(checkMemory);
