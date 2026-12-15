import assert from 'node:assert/strict';
import test from 'node:test';
import { createHerNow } from '../web/ui/her-now.js';

test('room hints show one familiar activity, keeping task names, tools and arguments private', () => {
  let notify!: (state:unknown, events:unknown[]) => void;
  const tasks = [{runId:'job',title:'R2 worker'}];
  const state = {activity:{running:true, step:{tool:'web_search', detail:'private query'}}};
  const line = createHerNow({
    subscribe(fn:typeof notify) { notify = fn; }, state, activeTasks:() => tasks,
  });
  assert.equal(line(), '在忙你交给她的事');
  const step = (name:string, detail:string) => notify(state,[{type:'tool-start',runId:'job',name,detail}]);
  step('edit','X:/Code/private-project/worker.ts');
  assert.equal(line(), '在帮你改代码');
  step('write','worker.md');
  assert.equal(line(), '在帮你写文档');
  step('bash','sensitive command');
  assert.equal(line(), '在忙你交给她的事');
  step('unknown-extension','sensitive argument');
  assert.equal(line(), '在忙你交给她的事');
  tasks.pop(); notify(state,[]);
  assert.equal(line(), '在网上闲逛');
  state.activity.step = {tool:'edit',detail:'studio/private/index.html'};
  assert.equal(line(), '在捣鼓之前做的东西');
  state.activity.running = false;
  assert.equal(line(), '');
});
