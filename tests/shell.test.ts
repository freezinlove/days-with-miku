import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveShellFallback } from '../src/harness/shell.js';

const env = { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' };
const wsl = () => ({ shell: 'c:/WINDOWS/System32/./bash.exe' });
const unexpected = () => assert.fail('shell detection must not run');
const files = (...paths: string[]) => (path: string) => paths.includes(path);

test('shell fallback is bypassed off Windows and when the user set shellPath', () => {
  const input = { env, exists: unexpected, piShell: unexpected };
  assert.equal(resolveShellFallback({ ...input, platform: 'linux' }), undefined);
  assert.equal(resolveShellFallback({ ...input, platform: 'win32', shellPath: 'E:\\shell\\bash.exe' }), undefined);
});

for (const shell of ['C:\\Program Files\\Git\\bin\\bash.exe', 'D:\\msys64\\usr\\bin\\bash.exe']) {
  test(`leaves Pi's choice unchanged for ${shell}`, () => {
    assert.equal(resolveShellFallback({ platform: 'win32', env, exists: unexpected, piShell: () => ({ shell }) }), undefined);
  });
}

test('replaces System32 bash with the first Git Bash alongside git.exe on PATH', () => {
  const shellPath = 'D:\\Program Files\\Git\\bin\\bash.exe';
  assert.deepEqual(resolveShellFallback({ platform: 'win32', piShell: wsl,
    env: { ...env, Path: 'C:\\Windows\\System32;"D:\\Program Files\\Git\\cmd";E:\\Git\\cmd' },
    exists: files('D:\\Program Files\\Git\\cmd\\git.exe', shellPath, 'E:\\Git\\cmd\\git.exe', 'E:\\Git\\bin\\bash.exe',
      'C:\\Program Files\\Git\\bin\\bash.exe'),
  }), { shellPath });
});

test('replaces the WindowsApps alias using a Git installation with mingw64 on PATH', () => {
  const shellPath = 'D:\\Git\\bin\\bash.exe';
  assert.deepEqual(resolveShellFallback({ platform: 'win32', env: { ...env, PATH: 'D:\\Git\\mingw64\\bin' },
    piShell: () => ({ shell: `${env.LOCALAPPDATA}/Microsoft/WindowsApps/BASH.exe` }),
    exists: files('D:\\Git\\mingw64\\bin\\git.exe', shellPath),
  }), { shellPath });
});

test('checks the usual Git install locations when Pi chose Sysnative bash', () => {
  const shellPath = 'D:\\Programs64\\Git\\bin\\bash.exe';
  assert.deepEqual(resolveShellFallback({ platform: 'win32',
    env: { ...env, ProgramW6432: 'D:\\Programs64', USERPROFILE: 'C:\\Users\\test' },
    piShell: () => ({ shell: 'C:\\Windows\\Sysnative\\bash.exe' }),
    exists: files(shellPath, 'C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Users\\test\\scoop\\apps\\git\\current\\bin\\bash.exe'),
  }), { shellPath });
});

test('falls back to PowerShell if Pi throws and no Git Bash is found', () => {
  assert.equal(resolveShellFallback({ platform: 'win32', env, exists: () => false,
    piShell: () => { throw new Error('No bash shell found'); },
  }), 'powershell');
});
