import { VERSION, type DefaultPackageManager, type InlineExtension, type ProjectTrustContext, type ProjectTrustStore, type DefaultProjectTrust, type LoadExtensionsResult, type SessionBeforeCompactEvent } from '@earendil-works/pi-coding-agent';
import type { McpCheck } from '../protocol.js';
import { prepareWebCache } from '../cache.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { withWebNetwork } from './web-tools.js';
import type { ShareTarget } from './web-images.js';

export const webAccessName = 'web-access';
export const webAccessId = `builtin:${webAccessName}`;
const defaultWebSearch = {
  searchRouting: {
    providers: ['exa', 'parallel-mcp'],
    fallbackOn: ['quota', 'transient', 'network', 'invalid-response', 'empty'],
  },
};

// 0.49 removed these built-ins. Keep the pre-upgrade extension only for
// routes that still use them. Never translate keys or send them to another service.
const removedSearch = new Set(['serper', 'serpapi', 'serply', 'searchapi', 'serpbase', 'autom', 'cloro',
  'xcrawl', 'serpdive', 'search1api', 'outcrawl', 'sofya', 'specstream', 'brightdata']);
export function needsLegacyWeb(config: {
  provider?: unknown; searchProvider?: unknown; searchRouting?: { providers?: unknown };
  webSearch?: { allowedProviders?: unknown }; fetchRouting?: { providers?: unknown };
  customSearchProviders?: object; customFetchProviders?: object;
  search1apiApiKey?: unknown; serpdiveApiKey?: unknown;
}, env: NodeJS.ProcessEnv = process.env) {
  const normalize = (id: unknown) => typeof id === 'string' ? id.trim().toLowerCase() : undefined;
  const provider = config?.searchProvider ?? config?.provider;
  const search = [config?.provider, config?.searchProvider, config?.searchRouting?.providers, config?.webSearch?.allowedProviders].flat().map(normalize);
  // 0.48 also tried these two services automatically. A fixed routing list
  // (including Miku's default) or allowlist takes unused keys out of scope.
  if (!config?.webSearch?.allowedProviders && (normalize(provider) === 'auto' || normalize(provider) === 'all' ||
      (provider == null && !config?.searchRouting))) {
    if (config?.search1apiApiKey || env.SEARCH1API_KEY) search.push('search1api');
    if (config?.serpdiveApiKey || env.SERPDIVE_API_KEY) search.push('serpdive');
  }
  return search.some(id => typeof id === 'string' && removedSearch.has(id) && !Object.hasOwn(config?.customSearchProviders ?? {}, id)) ||
    [config?.fetchRouting?.providers].flat().map(normalize).some(id => (id === 'specstream' || id === 'search1api') &&
      !Object.hasOwn(config.customFetchProviders ?? {}, id));
}

// The opt-in network checker compares both factories without exposing a
// route override to the model.
export const originalWebPlugin = async () => (await import('pi-web-access/dist/index.js')).default;

export const webAccessExtension = {
  name: webAccessName, builtin: true,
  // The package reads PI_CODING_AGENT_DIR on import. Wait until Pi enables the factory.
  factory: async (pi, target?:ShareTarget) => {
    // Keep Pi's self-hosted search preference. Concurrent sessions must never replace a user file.
    const directory = process.env.PI_CODING_AGENT_DIR;
    if (directory && !process.env.SEARXNG_BASE_URL) {
      try {
        writeFileSync(join(directory, 'web-search.json'), JSON.stringify(defaultWebSearch, null, 2) + '\n', {
          flag: 'wx', mode: 0o600,
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    let legacy = false;
    if (directory) {
      try { legacy = needsLegacyWeb(JSON.parse(readFileSync(join(directory, 'web-search.json'), 'utf8'))); }
      catch { /* Missing or malformed settings are handled by the extension. */ }
    }
    if (!directory) throw new Error('未初始化联网扩展目录。');
    prepareWebCache();
    const guard=()=>{ prepareWebCache(); };
    pi.on('session_start',guard);
    pi.on('session_tree',guard);
    pi.on('session_shutdown',guard);
    const factory = legacy ? (await import('pi-web-access-legacy/dist/index.js')).default : await originalWebPlugin();
    await factory(withWebNetwork(pi,directory,undefined,target,legacy || process.platform!=='win32',prepareWebCache));
  },
} satisfies InlineExtension;

export function webExtension(target?:ShareTarget): InlineExtension {
  return target ? {...webAccessExtension,factory:pi=>webAccessExtension.factory(pi,target)} : webAccessExtension;
}

// Pi's CLI bootstrap and file preprocessing are not public SDK exports.
// Keep this version-bound compatibility seam here; never fork those implementations.
function piBase() {
  if (VERSION !== '1.11.0') throw new Error(`Pi ${VERSION} 尚未通过 CLI 对照验收；请更新 harness/native.ts 的兼容检查。`);
  return import.meta.resolve('@earendil-works/pi-coding-agent');
}

export async function loadPhoton(): Promise<typeof import('@silvia-odwyer/photon-node') | null> {
  // Share Pi's lazy loader and its packaged WASM lookup.
  const photon = await import(new URL('./utils/photon.js', piBase()).href);
  return photon.loadPhoton();
}

/** Match the original prompt behind Pi's native @file prefix without reading the files again. */
export function matchQuoteInput(text: string, inputs: Pick<ReadonlySet<string>, 'has'>) {
  if (text.startsWith('<file name="')) {
    for (const end of text.matchAll(/<\/file>\n/g)) {
      const offset = end.index + end[0].length;
      const prompt = text.slice(offset);
      if (inputs.has(prompt)) {
        const files = text.slice(0, offset).matchAll(/(?:^|<\/file>\n)<file name="([^"]+)">/g);
        return { prompt, paths: new Set(Array.from(files, file => file[1]!)) };
      }
    }
  }
  if (inputs.has(text)) return { prompt: text, paths: new Set<string>() };
}

export async function piResourceHelpers() {
  const base = piBase();
  const mcpPackage = findPackageJSON('@earendil-works/pi-mcp', base);
  if (!mcpPackage) throw new Error('找不到 Pi 的 MCP 组件，请检查依赖安装。');
  const [paths, git, mcp, schema] = await Promise.all([
    import(new URL('./utils/paths.js', base).href),
    import(new URL('./utils/git.js', base).href),
    import(new URL('./core/mcp-servers.js', base).href),
    import(new URL('./dist/index.js', pathToFileURL(mcpPackage)).href),
  ]);
  return {
    resolvePath: paths.resolvePath as (path: string, cwd: string, options?: { trim?: boolean; homeDir?: string }) => string,
    isLocalPath: paths.isLocalPath as (source: string) => boolean,
    parseGitUrl: git.parseGitUrl as (source: string) => { host: string; path: string } | null,
    validateMcp: mcp.validateMcpServerConfig as (name: string, value: unknown) => string | Record<string, unknown>,
    mcpNamespace: schema.mcpNamespace as (name: string) => string,
  };
}

// Pi's install/remove use an inherited stdio runner. Use its own capturing
// runner for these HTTP actions so raw process output never reaches logs.
export function capturePiPackageOutput(manager: DefaultPackageManager) {
  piBase();
  type Runner = (command: string, ...args: unknown[]) => Promise<string>;
  const commands = manager as unknown as { runCommand: Runner; runCommandCapture: Runner };
  commands.runCommand = async (command, ...args) => {
    try { return await commands.runCommandCapture(command, ...args); }
    catch (error) {
      // On Windows cross-spawn may report the missing cmd.exe wrapper instead of the requested executable.
      if (command === 'git' && (error as NodeJS.ErrnoException).code === 'ENOENT')
        throw new Error('spawn git ENOENT', { cause: error });
      throw error;
    }
  };
}

export async function piCredentials(path: string): Promise<import('@earendil-works/pi-ai').CredentialStore> {
  const { AuthStorage } = await import(new URL('./core/auth-storage.js', piBase()).href);
  return AuthStorage.create(path);
}

export async function checkPiMcp(directory: string, name: string): Promise<McpCheck> {
  const base = piBase();
  const [{ runMcpCommand }, { McpOAuthCredentialStore }, { FileAuthStorageBackend }] = await Promise.all([
    import(new URL('./extensions/mcp/cli.js', base).href),
    import(new URL('./extensions/mcp/oauth.js', base).href),
    import(new URL('./core/auth-storage.js', base).href),
  ]);
  let output = '';
  try {
    await runMcpCommand(['list', '--json'], {
      cwd: directory, agentDir: directory, log: (line: string) => { output = line; }, error: () => {},
      credentials: new McpOAuthCredentialStore(new FileAuthStorageBackend(join(directory, 'mcp-auth.json')), directory),
    });
    const report = (JSON.parse(output) as { servers: { name: string; state: string; tools: string[]; error?: string }[] })
      .servers.find(server => server.name === name);
    if (report?.state === 'connected') return { status: 'connected', tools: report.tools };
    if (report?.state === 'disabled') return { status: 'disabled', tools: [] };
    // Error bodies may echo headers, environment variables, or the command line.
    const error = report?.state === 'needs-auth' ? '此服务需要登录，请用 /mcp 登录后再检查。'
      : !report ? 'Pi 无法读取此服务，请检查 MCP 配置。'
      : /timeout|timed out/i.test(report.error ?? '') ? 'MCP 连接超时，请检查服务是否可达。'
      : 'MCP 连接失败，请检查服务地址、启动命令或凭据。';
    return { status: 'failed', tools: [], error };
  } catch {
    return { status: 'failed', tools: [], error: '未能检查 MCP，请核对配置后重试。' };
  }
}

export async function piNative() {
  const base = piBase();
  const [http, files, shell, trust, extensions, compaction, toolPaths] = await Promise.all([
    import(new URL('./core/http-dispatcher.js', base).href),
    import(new URL('./cli/file-processor.js', base).href),
    import(new URL('./utils/shell.js', base).href),
    import(new URL('./core/project-trust.js', base).href),
    import(new URL('./extensions/index.js', base).href),
    import(new URL('./core/compaction/compaction.js', base).href),
    import(new URL('./core/tools/path-utils.js', base).href),
  ]);
  return { prepareCompaction: compaction.prepareCompaction as (entries: import('@earendil-works/pi-coding-agent').SessionEntry[],
      settings: ReturnType<import('@earendil-works/pi-coding-agent').SettingsManager['getCompactionSettings']>) => SessionBeforeCompactEvent['preparation'] | undefined,
    http: http as { applyHttpProxySettings(proxy?: string): void; configureHttpDispatcher(timeout?: number): void },
    files: files as { processFileArguments(paths: string[], options?: { autoResizeImages?: boolean }): Promise<{
      text: string; images: { type: 'image'; data: string; mimeType: string }[];
    }> },
    resolveToolPath: toolPaths.resolveToCwd as (path: string, cwd: string) => string,
    resolveReadPath: toolPaths.resolveReadPath as (path: string, cwd: string) => string,
    shell: shell as { killTrackedDetachedChildren(): void },
    extensions: extensions.builtInExtensions as InlineExtension[],
    trust: trust as { resolveProjectTrusted(options: { cwd: string; trustStore: ProjectTrustStore; defaultProjectTrust?: DefaultProjectTrust;
      extensionsResult?: LoadExtensionsResult; projectTrustContext: ProjectTrustContext; onExtensionError?(message: string): void }): Promise<boolean> },
  };
}
