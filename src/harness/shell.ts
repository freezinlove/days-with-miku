import { existsSync } from 'node:fs';
import { win32 } from 'node:path';
import { getShellConfig, type SettingsManager } from '@earendil-works/pi-coding-agent';

type ShellFallback = { shellPath: string } | 'powershell' | undefined;

export function resolveShellFallback({ platform, shellPath, env, exists, piShell }: {
  platform: string; shellPath?: string; env: NodeJS.ProcessEnv;
  exists: (path: string) => boolean; piShell: () => { shell: string };
}): ShellFallback {
  if (platform !== 'win32' || shellPath) return;
  const vars = new Map(Object.entries(env).map(([key, value]) => [key.toLowerCase(), value]));
  const systemRoot = vars.get('systemroot'), localAppData = vars.get('localappdata');
  const normalize = (path: string) => win32.normalize(path).toLowerCase();
  try {
    const chosen = normalize(piShell().shell);
    const systemLauncher = systemRoot
      ? ['System32', 'Sysnative'].some(dir => chosen === normalize(win32.join(systemRoot, dir, 'bash.exe')))
      : /^[a-z]:\\windows\\(?:system32|sysnative)\\bash\.exe$/.test(chosen);
    const storeAlias = localAppData && chosen === normalize(win32.join(localAppData, 'Microsoft', 'WindowsApps', 'bash.exe'));
    if (!systemLauncher && !storeAlias) return;
  } catch { /* Pi did not find a usable shell. */ }

  for (const entry of (vars.get('path') ?? '').split(';')) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!dir || !exists(win32.join(dir, 'git.exe'))) continue;
    for (const parent of ['..', '../..']) {
      const shellPath = win32.join(dir, parent, 'bin', 'bash.exe');
      if (exists(shellPath)) return { shellPath };
    }
  }
  const programs = [vars.get('programw6432'), vars.get('programfiles'), vars.get('programfiles(x86)'),
    localAppData && win32.join(localAppData, 'Programs')];
  const candidates = programs.filter(Boolean).map(dir => win32.join(dir!, 'Git', 'bin', 'bash.exe'));
  const profile = vars.get('userprofile');
  if (profile) candidates.push(win32.join(profile, 'scoop', 'apps', 'git', 'current', 'bin', 'bash.exe'));
  const found = candidates.find(exists);
  return found ? { shellPath: found } : 'powershell';
}

let detected: { fallback: ShellFallback } | undefined;

/** Keep the override on this session's settings, including Pi's internal resource reloads. */
export function configureSessionShell(settings: SettingsManager): () => boolean {
  if (process.platform !== 'win32') return () => false;
  const fallback = () => {
    if (settings.getShellPath()) return;
    detected ??= { fallback: resolveShellFallback({
      platform: process.platform, env: process.env, exists: existsSync, piShell: getShellConfig,
    }) };
    return detected.fallback;
  };
  const apply = () => {
    const choice = fallback();
    if (choice && choice !== 'powershell') settings.applyOverrides(choice);
  };
  apply();
  const reload = settings.reload.bind(settings);
  settings.reload = async () => { await reload(); apply(); };
  return () => fallback() === 'powershell';
}
