// Run with Electron. Use the real parser, table CSS and a local preview URL.
import { checkWindow } from '../phase-two/window.mjs';

async function check(root) {
  const { showResult } = await import(root + 'web/ui/results.js');
  const { localFilePanel } = await import(root + 'web/ui/tasks.js');
  const expect = (ok,reason) => { if (!ok) throw Error(reason); };
  const tick = () => new Promise(resolve => setTimeout(resolve,0));
  const until = async test => {
    const deadline = Date.now()+10000;
    while (!test()) { expect(Date.now() < deadline, 'preview timed out'); await tick(); }
  };
  const parser = document.createElement('script');
  const loaded = new Promise((resolve,reject) => { parser.onload = resolve; parser.onerror = reject; });
  parser.src = root + 'node_modules/papaparse/papaparse.min.js';
  document.head.append(parser);
  await loaded;
  const holder = document.createElement('div');
  holder.className = 'wb';
  holder.dataset.result = '';
  holder.style.cssText = 'height:420px;width:540px;position:fixed;top:0;left:0';
  document.body.append(holder);
  const csv = 'a,b,c,d,e,f,g,h\n' + '1,2,3,4,5,6,7,8\n'.repeat(10000);
  const url = URL.createObjectURL(new Blob([csv]));
  const preview = { open:async () => url, close() {} };
  const firstRows = new Promise(resolve => {
    const observer = new MutationObserver(() => {
      if (!holder.querySelector('td')) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(holder, { childList:true, subtree:true });
  });
  const start = performance.now();
  const close = showResult(holder, { file:'sample.csv', desktop:{preview}, onMissing() {} });
  await firstRows;
  const mounted = performance.now()-start;
  const height = holder.scrollHeight;
  const layout = performance.now()-start;
  const result = { mountMs:+mounted.toFixed(1), firstLayoutMs:+layout.toFixed(1),
    initialCells:holder.querySelectorAll('td').length, height };
  const body = holder.querySelector('tbody');
  const range = document.createRange();
  range.setStart(body.rows[0].cells[7].firstChild, 0);
  range.setEnd(body.rows[1].cells[0].firstChild, 1);
  getSelection().addRange(range);
  const selected = getSelection().toString();
  expect(selected.includes('8') && selected.includes('1'), 'cannot select cells across rows');
  await tick();
  const input = document.querySelector('#input');
  input.value = 'typing';
  input.dispatchEvent(new Event('input'));
  expect(body.rows.length < 10000, 'whole table blocked input');
  await until(() => body.rows.length === 10000);
  result.cells = holder.querySelectorAll('td').length;
  result.fullHeight = holder.scrollHeight;
  result.completeMs = Math.round(performance.now()-start);
  expect(result.cells === 80000 && input.value === 'typing' && getSelection().toString() === selected, 'lost rows, input or selection');
  getSelection().removeAllRanges();
  close();
  URL.revokeObjectURL(url);
  holder.remove();

  // Delay completed fetches even after abort, so stale replies must be ignored.
  const nativeFetch = window.fetch, responses = [];
  window.fetch = () => new Promise(resolve => responses.push(text => resolve({
    ok:!!text, status:text ? 200 : 500, text:async () => text,
  })));
  const panel = document.createElement('div');
  document.body.append(panel);
  let changed, reference;
  const desktop = {preview:{open:async () => 'https://test/sample.tsv', close() {}, onChanged(fn) { changed = fn; }}};
  const chat = { reference(value) { reference = value; }, focus() {} };
  const dispose = localFilePanel({desktop,chat}).render(panel,{file:'sample.tsv'},{});
  const view = panel.querySelector('[data-result]');
  view.style.cssText = holder.style.cssText;
  const table = title => title + '\tsecond\n' + 'abc\t<note>\n'.repeat(1200);
  await until(() => responses.length);
  responses[0](table('initial'));
  await until(() => view.querySelector('tbody')?.rows.length === 1200);
  view.scrollTop = 600;
  const top = view.scrollTop;
  changed('test'); changed('test');
  responses[2](table('latest')); await tick();
  responses[1](table('older')); await tick();
  const title = () => view.querySelector('th')?.textContent;
  expect(title() === 'latest' && top > 0 && view.scrollTop === top, 'stale reply or lost scroll');
  changed('test'); responses[3](null); await tick();
  expect(title() === 'latest' && panel.textContent.includes('仍显示上次'), 'silent reload failure');
  changed('test'); responses[4](table('recovered'));
  await until(() => title() === 'recovered' && view.querySelector('tbody').rows.length === 1200);
  expect(!panel.textContent.includes('仍显示上次'), 'stale warning');
  const rows = view.querySelector('tbody').rows;
  const across = document.createRange();
  across.setStart(rows[799].cells[1].firstChild,0);
  across.setEnd(rows[800].cells[0].firstChild,3);
  getSelection().addRange(across);
  rows[800].cells[0].dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
  panel.querySelector('.pop button').click();
  panel.querySelector('.quote .add').click();
  expect(reference.file === 'sample.tsv' && reference.quote.includes('<note>') && reference.quote.includes('abc'), 'cross-batch quote');
  changed('test'); dispose(); responses[5](table('late')); await tick();
  expect(title() === 'recovered', 'closed view changed');
  window.fetch = nativeFetch;
  return JSON.stringify(result);
}

checkWindow(check);
