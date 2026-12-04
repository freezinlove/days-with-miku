import { VERSION, type InlineExtension, type ProjectTrustContext, type ProjectTrustStore, type DefaultProjectTrust, type LoadExtensionsResult, type SessionBeforeCompactEvent } from '@earendil-works/pi-coding-agent';

// Pi 1.5.2's CLI bootstrap and file preprocessing are not public SDK exports.
// Keep this version-bound compatibility seam here; never fork those implementations.
export async function piNative() {
  if (VERSION !== '1.5.2') throw new Error(`Pi ${VERSION} 尚未通过 CLI 对照验收；请更新 harness/native.ts 的兼容检查。`);
  const base = import.meta.resolve('@earendil-works/pi-coding-agent');
  const [http, files, shell, trust, extensions, compaction, settings, toolPaths] = await Promise.all([
    import(new URL('./core/http-dispatcher.js', base).href),
    import(new URL('./cli/file-processor.js', base).href),
    import(new URL('./utils/shell.js', base).href),
    import(new URL('./core/project-trust.js', base).href),
    import(new URL('./extensions/index.js', base).href),
    import(new URL('./core/compaction/compaction.js', base).href),
    import(new URL('./core/settings-manager.js', base).href),
    import(new URL('./core/tools/path-utils.js', base).href),
  ]);
  return { prepareCompaction: compaction.prepareCompaction as (entries: import('@earendil-works/pi-coding-agent').SessionEntry[],
      settings: ReturnType<import('@earendil-works/pi-coding-agent').SettingsManager['getCompactionSettings']>) => SessionBeforeCompactEvent['preparation'] | undefined,
    defaultTools: settings.DEFAULT_TOOL_NAMES as readonly string[],
    http: http as { applyHttpProxySettings(proxy?: string): void; configureHttpDispatcher(timeout?: number): void },
    files: files as { processFileArguments(paths: string[], options?: { autoResizeImages?: boolean }): Promise<{
      text: string; images: { type: 'image'; data: string; mimeType: string }[];
    }> },
    resolveToolPath: toolPaths.resolveToCwd as (path: string, cwd: string) => string,
    shell: shell as { killTrackedDetachedChildren(): void },
    extensions: extensions.builtInExtensions as InlineExtension[],
    trust: trust as { resolveProjectTrusted(options: { cwd: string; trustStore: ProjectTrustStore; defaultProjectTrust?: DefaultProjectTrust;
      extensionsResult?: LoadExtensionsResult; projectTrustContext: ProjectTrustContext; onExtensionError?(message: string): void }): Promise<boolean> },
  };
}
