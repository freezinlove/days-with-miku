import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface, clearLine, cursorTo } from 'node:readline';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig, readApiKey, redactError } from './config.js';
import { events, installSource, request } from './client.js';
import type { MessageReceipt, Snapshot } from './protocol.js';

const config = loadConfig();
const [command = 'help', ...args] = process.argv.slice(2);

async function skillCommand(args: string[]) {
  const [action, id] = args;
  if (!action || action === 'pending') {
    const data = await request<import('./protocol.js').SkillsOverview>(config.dataDir, '/skills');
    return action ? data.candidates.filter(item => item.status === 'pending') : data;
  }
  if (!id || !['diff','approve','reject','undo'].includes(action)) throw new Error('用法：skills [pending | diff/approve/reject/undo 候选ID]');
  return request(config.dataDir, '/skills/' + encodeURIComponent(id) + '/' + action, action === 'diff' ? undefined : {});
}

async function start(): Promise<void> {
  try { await request(config.dataDir, '/health'); console.log('后台已在运行。'); return; } catch { /* Try starting. */ }
  const log = resolve(config.dataDir, 'server.log');
  const fd = openSync(log, 'a');
  const child = spawn(process.execPath, [fileURLToPath(new URL('./server.js', import.meta.url))], {
    detached: true, windowsHide: true, stdio: ['ignore', fd, fd],
    env: { ...process.env, MIKU_HOME: config.dataDir },
  });
  closeSync(fd);
  let error: Error | undefined;
  child.once('error', value => { error = value; });
  child.unref();
  for (let i = 0; i < 100; i++) {
    if (error) throw error;
    await setTimeout(100);
    try { await request(config.dataDir, '/health'); console.log('后台已启动。运行 npm run cli -- chat 开始交流；退出聊天不会停止后台。'); return; } catch { /* Wait for readiness. */ }
  }
  throw new Error(`后台未就绪，请检查 ${log}`);
}

async function chat(id?: string): Promise<void> {
  const snapshot = await request<Snapshot>(config.dataDir, '/snapshot');
  let selected = id ?? snapshot.companionId;
  if (!snapshot.sessions.some(session => session.id === selected)) throw new Error('session 不存在');
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });
  const abort = new AbortController();
  const seen = new Set<string>();
  const reviews = new Set<string>();
  const print = (value: string) => {
    if (process.stdout.isTTY) { clearLine(process.stdout, 0); cursorTo(process.stdout, 0); }
    console.log(value);
    rl.prompt(true);
  };
  const stream = events(config.dataDir, event => {
    if (event.type === 'snapshot') for (const run of event.runs) { if (run.source === 'review') reviews.add(run.id); }
    if (event.type === 'run' && event.run?.source === 'review') reviews.add(event.run.id);
    if ('runId' in event && event.runId && reviews.has(event.runId) && event.type !== 'run') return;
    const main = selected === snapshot.companionId;
    if (event.type === 'notice' && event.sessionId === selected && !(main && /^(work_|session_)\w+：/.test(event.text ?? ''))) print(`[${event.level}] ${event.text}`);
    if (event.type === 'status' && event.sessionId === selected && event.text) print(`[状态] ${event.text}`);
    if (!main && event.type === 'tool-end' && event.sessionId === selected && event.text) print(`[${event.name}${event.isError ? ' · 工具报错' : ''}]\n${event.text}`);
    if (event.type === 'next-reply' && main && event.sessionId === selected && event.text) print(event.text);
    if (event.type === 'run' && event.run) {
      const run = event.run;
      if (run.status === 'running' || run.status === 'queued' || run.status === 'steered' || seen.has(run.id)) return;
      seen.add(run.id);
      if (run.source === 'review' && !run.result && !run.error) return;
      if (run.sessionId === selected && main) {
        const reply = [run.result, run.error ?? (run.status === 'returned' ? '' : run.status)].filter(Boolean).join('\n');
        if (reply) print(reply);
      } else if (run.sessionId === selected) print(`\n${run.result ?? ''}${run.error ? `\n${run.error}` : ''}\n[${run.status}]`);
      else if (!main) print(`\n[其他会话 ${run.sessionId}：${run.status}]`);
    }
  }, abort.signal);
  console.log('已连接。/help 查看命令，/quit 仅离开前台。回复在回合结束时显示。');
  rl.prompt();
  try {
    for await (const line of rl) {
      const value = line.trim();
      try {
        if (value === '/quit') break;
        if (value === '/help') console.log('主对话可直接插话，工作会话忙时默认排队。/sessions  /tasks  /rename 新名称  /use ID  /main  /stop [ID]  /steer 新要求  /queue [下一轮要求]  /guide 排队消息ID  /cancel 排队消息ID  /resume [ID]  /result 任务ID  /skills  /refine  /resources  /mcp  /quit；其他命令交给 Pi。');
        else if (value === '/sessions' || value === '/tasks') {
          const state = await request<Snapshot>(config.dataDir, '/snapshot');
          console.log(JSON.stringify(value === '/sessions' ? state.sessions : state.tasks.map(task => ({ ...task, status: state.runs.find(run => run.id === task.runId)?.status })), null, 2));
        } else if (value.startsWith('/rename ')) {
          await request(config.dataDir, `/sessions/${selected}/title`, { title: value.slice(8).trim() });
        } else if (value.startsWith('/use ')) {
          const target = value.slice(5).trim();
          const state = await request<Snapshot>(config.dataDir, '/snapshot');
          if (!state.sessions.some(session => session.id === target)) throw new Error('session 不存在');
          selected = target; console.log(`已进入 ${selected}`);
        } else if (value === '/main') selected = snapshot.companionId;
        else if (value === '/stop' || value.startsWith('/stop ')) console.log(await request(config.dataDir, `/sessions/${value.slice(5).trim() || selected}/stop`, {}));
        else if (value.startsWith('/queue ')) console.log(await request(config.dataDir, '/messages', { sessionId: selected, text: value.slice(7), mode: 'followUp' }));
        else if (value === '/queue') console.log((await request<Snapshot>(config.dataDir, '/snapshot')).runs.filter(run => run.sessionId === selected && run.status === 'queued'));
        else if (value.startsWith('/guide ')) console.log(await request(config.dataDir, '/messages', { sessionId: selected, queuedRunId: value.slice(7).trim(), mode: 'steer' }));
        else if (value.startsWith('/cancel ')) console.log(await request(config.dataDir, `/sessions/${selected}/queue/${encodeURIComponent(value.slice(8).trim())}/cancel`, {}));
        else if (value === '/refine' || value.startsWith('/refine ')) {
          let sessionId = selected, focus = value.slice(7).trim();
          if (selected === snapshot.companionId) {
            const choices = await request<{id: string; title: string}[]>(config.dataDir, '/skills/sources');
            const [id, ...rest] = focus.split(/\s+/);
            const source = choices.find(item => item.id === id);
            if (!source) {
              console.log(choices.length ? '使用 /refine 会话ID [关注点]\n' + choices.map(s => s.id + '  ' + s.title).join('\n') : '当前还没有可复盘的工作会话。');
              continue;
            }
            sessionId = source.id; focus = rest.join(' ');
          }
          console.log(await request(config.dataDir, '/skills/review', { sessionId, focus: focus || undefined }));
        }
        else if (value === '/skills' || value.startsWith('/skills ')) console.log(JSON.stringify(await skillCommand(value.split(/\s+/).slice(1)), null, 2));
        else if (value === '/resources') console.log(await request(config.dataDir, '/resources'));
        else if (value === '/schedules') console.log(await request(config.dataDir, '/schedules'));
        else if (value.startsWith('/steer ')) console.log(await request(config.dataDir, '/messages', { sessionId: selected, text: value.slice(7), mode: 'steer' }));
        else if (value === '/resume' || value.startsWith('/resume ')) console.log(await request(config.dataDir, `/sessions/${value.slice(7).trim() || selected}/resume`, {}));
        else if (value.startsWith('/result ')) console.log(JSON.stringify(await request(config.dataDir, `/tasks/${value.slice(8).trim()}`), null, 2));
        else if (value === '/deliveries') console.log(JSON.stringify(await request(config.dataDir, '/deliveries'), null, 2));
        else if (value === '/checkpoint') console.log(await request(config.dataDir, `/sessions/${selected}/checkpoint`, {}));
        else if (value) {
          const receipt = await request<MessageReceipt>(config.dataDir, '/messages', { sessionId: selected, text: value });
          if (selected !== snapshot.companionId) console.log(`[已接收 ${receipt.runId} · ${receipt.delivery}]`);
        }
      } catch (error) { console.error(redactError(error, config)); }
      rl.prompt();
    }
  } finally { rl.close(); abort.abort(); await stream; }
}

try {
  switch (command) {
    case 'init': {
      const path = resolve(config.dataDir, 'config.json');
      if (existsSync(path)) { console.log(`配置已存在：${path}`); break; }
      writeFileSync(path, JSON.stringify({ maxWorkers: 4, model: { provider: '', model: '', apiKeyEnv: 'MIKU_API_KEY', apiKeyFile: 'api-key' } }, null, 2), { flag: 'wx', mode: 0o600 });
      console.log(`已创建 ${path}。填写模型；密钥存入 MIKU_API_KEY 或同目录 api-key 文件，勿提交 Git。`); break;
    }
    case 'doctor':
      console.log(JSON.stringify({ node: process.version, dataDir: config.dataDir, personaExists: existsSync(config.personaPath), provider: config.model.provider || '(未配置)', model: config.model.model || '(未配置)', projectKeyPresent: Boolean(readApiKey(config)) }, null, 2)); break;
    case 'start': await start(); break;
    case 'shutdown': console.log(await request(config.dataDir, '/shutdown', {})); break;
    case 'status': console.log(JSON.stringify(await request(config.dataDir, '/snapshot'), null, 2)); break;
    case 'chat':
    case 'tui': {
      if (command === 'chat' && (args.includes('--plain') || !process.stdin.isTTY || !process.stdout.isTTY)) {
        await chat(args.find(arg => arg !== '--plain')); break;
      }
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('TUI 需要交互式终端；脚本请使用 message/status 或 chat --plain。');
      const { openTerminal } = await import('./terminal/index.js');
      const terminal = await openTerminal({ dataDir: config.dataDir, sessionId: args[0], formatError: error => redactError(error, config) });
      await terminal.closed;
      console.log('已离开前台，后台工作继续。'); break;
    }
    case 'send': {
      const state = await request<Snapshot>(config.dataDir, '/snapshot');
      console.log(await request(config.dataDir, '/messages', { sessionId: state.companionId, text: args.join(' ') })); break;
    }
    case 'rename': console.log(await request(config.dataDir, `/sessions/${args[0]}/title`, { title: args.slice(1).join(' ') })); break;
    case 'deliveries': console.log(JSON.stringify(await request(config.dataDir, '/deliveries'), null, 2)); break;
    case 'checkpoint': console.log(await request(config.dataDir, `/sessions/${args[0]}/checkpoint`, {})); break;
    case 'diff': console.log(JSON.stringify(await request(config.dataDir, `/revisions/${args[0]}/diff`), null, 2)); break;
    case 'apply': console.log(await request(config.dataDir, `/revisions/${args[0]}/apply`, {})); break;
    case 'undo': console.log(await request(config.dataDir, `/operations/${args[0]}/undo`, {})); break;
    case 'recover': console.log(await request(config.dataDir, `/operations/${args[0]}/recover`, { action: args[1] })); break;
    case 'skills': console.log(JSON.stringify(await skillCommand(args), null, 2)); break;
    case 'refine': console.log(await request(config.dataDir, '/skills/review', { sessionId: args[0], focus: args.slice(1).join(' ') || undefined })); break;
    case 'resources': console.log(JSON.stringify(await request(config.dataDir, '/resources'), null, 2)); break;
    case 'schedules': console.log(JSON.stringify(await request(config.dataDir, '/schedules'), null, 2)); break;
    case 'schedule':
      if (!args[1] || !args[2] || !args[3]) throw new Error('用法：schedule <名称> <工作目录> <when> <目标> [时区]');
      console.log(await request(config.dataDir, '/schedules', { title: args[0], cwd: resolve(args[1]), when: args[2], goal: args[3], timezone: args[4] })); break;
    case 'schedule-control':
      if (!args[0] || !['pause', 'resume', 'remove'].includes(args[1] ?? '')) throw new Error('用法：schedule-control <ID> pause|resume|remove');
      console.log(await request(config.dataDir, `/schedules/${encodeURIComponent(args[0])}/${args[1]}`, {})); break;
    case 'install':
    case 'uninstall': console.log(await request(config.dataDir, '/resources', { action: command === 'install' ? 'install' : 'remove', source: command === 'install' ? installSource(args.join(' ')) : args.join(' ') }, 300000)); break;
    case 'queue':
      console.log(args.length > 1 ? await request(config.dataDir, '/messages', { sessionId: args[0], text: args.slice(1).join(' '), mode: 'followUp' })
        : (await request<Snapshot>(config.dataDir, '/snapshot')).runs.filter(run => (!args[0] || run.sessionId === args[0]) && run.status === 'queued')); break;
    case 'guide': console.log(await request(config.dataDir, '/messages', { sessionId: args[0], queuedRunId: args[1], mode: 'steer' })); break;
    case 'cancel': console.log(await request(config.dataDir, `/sessions/${args[0]}/queue/${args[1]}/cancel`, {})); break;
    case 'message': console.log(await request(config.dataDir, '/messages', { sessionId: args[0], text: args.slice(1).join(' ') })); break;
    case 'steer': console.log(await request(config.dataDir, '/messages', { sessionId: args[0], text: args.slice(1).join(' '), mode: 'steer' })); break;
    case 'stop': console.log(await request(config.dataDir, `/sessions/${args[0]}/stop`, {})); break;
    case 'resume': console.log(await request(config.dataDir, `/sessions/${args[0]}/resume`, {})); break;
    case 'run': console.log(JSON.stringify(await request(config.dataDir, `/runs/${args[0]}`), null, 2)); break;
    case 'task': console.log(JSON.stringify(await request(config.dataDir, `/tasks/${args[0]}`), null, 2)); break;
    case 'history': console.log(JSON.stringify(await request(config.dataDir, `/sessions/${args[0]}/history?offset=${Number(args[1] ?? 0)}`), null, 2)); break;
    default:
      console.log('技能：skills | skills diff|approve|reject|undo <候选ID> | refine <sessionId> [关注点]');
      console.log('定时：schedules | schedule <名称> <工作目录> <when> <目标> [时区] | schedule-control <ID> pause|resume|remove');
      console.log('资源：resources | install <Skill、MCP JSON 或 Pi 包来源> | uninstall <资源列表中的包来源>\n待发送：queue <sessionId> 查看；guide <sessionId> <消息ID> 立即引导；cancel <sessionId> <消息ID> 取消。主对话可直接插话，工作会话忙时默认排队。');
      console.log('Days with Miku\n先 npm run build，然后 npm run cli -- <命令>\ninit | doctor | start | chat [sessionId] [--plain] | tui [sessionId] | status | shutdown\nsend <主对话输入> | rename <sessionId> <新名称> | message <sessionId> <输入>\nsteer <sessionId> <要求> | queue <sessionId> <下一轮要求> | stop <sessionId> | resume <sessionId>\nrun <runId> | task <taskId> | history <sessionId> [offset]\ndeliveries | checkpoint <sessionId> | diff <revisionId> | apply <revisionId>\nundo <operationId> | recover <operationId> finish|rollback');
  }
} catch (error) { console.error(redactError(error, config)); process.exitCode = 1; }
