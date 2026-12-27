import { parentPort, workerData } from 'node:worker_threads';
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent';
import load from 'pi-web-access/dist/index.js';

// A standalone, anonymous read. Never expose the parent session, model or
// browser credentials to this temporary instance.
const {entry,params} = workerData;
const name = entry ? 'get_search_content' : 'fetch_content';
let reader: ToolDefinition | undefined, saved: unknown;
let restore: ((event:unknown, ctx:ExtensionToolContext) => Promise<void>) | undefined;
await load({
  registerTool(tool: ToolDefinition) { if (tool.name === name) reader = tool; },
  registerCommand() {}, registerShortcut() {},
  on(kind:string, handler:typeof restore) { if (kind === 'session_tree') restore = handler; },
  appendEntry(kind:string, data:unknown) { if (kind === 'web-search-results') saved = data; },
} as unknown as ExtensionAPI);
if (!reader) throw new Error('网页工具不可用');
const ctx = {hasUI:false, cwd:process.env.PI_CODING_AGENT_DIR, sessionManager:{getBranch:()=>[entry]}} as unknown as ExtensionToolContext;
if (entry) await restore?.({},ctx);
const execute = (args: unknown) => reader!.execute('page',args,undefined,undefined,ctx);
let result = await execute(params);
// For a repository the plugin normally switches to a separate clone/API
// transport. Under same-origin policy, request just the public HTML instead.
const error = (result.details as {error?:string})?.error;
if (!entry && (!params.mode || params.mode === 'readable') && error?.startsWith('Extraction path GitHub') && error.includes('same-origin')) {
  result = await execute({...params, mode:'raw'});
}
parentPort!.postMessage({result,saved});
