import { win32 } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bashFinder, findBash } from '../bash.js';
import { linuxBash } from '../bash/linux.js';
import { macBash } from '../bash/macos.js';
import { windowsBash } from '../bash/windows.js';

const files = (...paths: string[]) => (path: string) => paths.includes(path);

describe('findBash', () => {
  it('uses bash on PATH outside Windows', () => {
    expect(findBash('linux', { PATH: '/usr/bin' }, files())).toBe('bash');
  });

  it('on Windows, prefers CLAUDE_CODE_GIT_BASH_PATH, then the Git Bash beside git.exe on PATH, skipping WSL bash', () => {
    const configured = 'D:\\Tools\\bash.exe';
    const gitBash = win32.join('C:\\Git\\cmd', '..', 'bin', 'bash.exe');
    const env = { PATH: ['C:\\Windows\\System32', 'C:\\Git\\cmd'].join(';'), CLAUDE_CODE_GIT_BASH_PATH: configured };
    const exists = files(configured, 'C:\\Windows\\System32\\bash.exe', win32.join('C:\\Git\\cmd', 'git.exe'), gitBash);

    expect(findBash('win32', env, exists)).toBe(configured);
    expect(findBash('win32', { ...env, CLAUDE_CODE_GIT_BASH_PATH: 'D:\\missing.exe' }, exists)).toBe(gitBash);
  });

  it('finds Git Bash from git.exe in mingw64\\bin, and falls back to bash when no git.exe is on PATH', () => {
    const gitBash = win32.join('C:\\Git\\mingw64\\bin', '..', '..', 'bin', 'bash.exe');

    expect(findBash('win32', { Path: 'C:\\Git\\mingw64\\bin' }, files(win32.join('C:\\Git\\mingw64\\bin', 'git.exe'), gitBash))).toBe(gitBash);
    expect(findBash('win32', { PATH: 'C:\\Windows\\System32' }, files('C:\\Windows\\System32\\bash.exe'))).toBe('bash');
  });
});

describe('bashFinder', () => {
  it("picks Git Bash's finder on Windows, macOS's on darwin and Linux's elsewhere", () => {
    expect(bashFinder('win32')).toBe(windowsBash);
    expect(bashFinder('darwin')).toBe(macBash);
    expect(bashFinder('linux')).toBe(linuxBash);
    expect(bashFinder('freebsd')).toBe(linuxBash);
  });
});

describe('windowsBash', () => {
  it('ignores an empty CLAUDE_CODE_GIT_BASH_PATH and an empty PATH entry', () => {
    const gitBash = win32.join('C:\\Git\\bin', '..', 'bin', 'bash.exe');

    const found = files(win32.join('C:\\Git\\bin', 'git.exe'), gitBash);
    // Probing the empty setting or the empty entry's bare git.exe fails the test.
    const exists = (path: string) => {
      if (path === '' || path === 'git.exe') {
        throw new Error(`probed ${path === '' ? 'an empty path' : path}`);
      }

      return found(path);
    };

    expect(windowsBash({ CLAUDE_CODE_GIT_BASH_PATH: '', PATH: ';C:\\Git\\bin' }, exists)).toBe(gitBash);
    expect(windowsBash({}, files())).toBe('bash');
  });
});

describe('linuxBash and macBash', () => {
  it('use bash on PATH, whatever CLAUDE_CODE_GIT_BASH_PATH names', () => {
    const env = { PATH: '/usr/bin', CLAUDE_CODE_GIT_BASH_PATH: '/opt/bash' };

    expect(linuxBash(env, files('/opt/bash'))).toBe('bash');
    expect(macBash(env, files('/opt/bash'))).toBe('bash');
  });
});
