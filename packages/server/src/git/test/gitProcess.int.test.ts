import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { gitProcess } from '../gitProcess.js';
import { isolateGit, makeRepo, removeRepos } from '../../changes/test/gitFixture.js';

const BUILT = pathToFileURL(resolve(import.meta.dirname, '../../../dist/git/gitProcess.js')).href;
const gitTimeout = { timeout: process.platform === 'win32' ? 30_000 : 10_000 };
const open: Array<{ close(): void }> = [];
let script = '';

beforeAll(() => {
  isolateGit();
  // The server bundle's entry, with the built module in the bundle's place, which also says when it ended.
  script = join(mkdtempSync(join(tmpdir(), 'vc-git-process-')), 'entry.mjs');
  writeFileSync(script, `import { writeFileSync } from 'node:fs';\nimport { isGitProcess, runGitProcess } from ${JSON.stringify(BUILT)};\nif (isGitProcess()) runGitProcess();\nwriteFileSync(new URL('./pid', import.meta.url), String(process.pid));\n`);
});
afterEach(() => open.splice(0).forEach((one) => one.close()));
afterAll(() => removeRepos());

const started = (log: string[] = []) => {
  const runner = gitProcess(script, (line) => log.push(line));

  open.push(runner);
  return runner;
};
const pid = (): number => Number(readFileSync(join(script, '../pid'), 'utf8'));
const runs = (id: number): boolean => {
  try {
    process.kill(id, 0);
    return true;
  } catch {
    return false;
  }
};

describe('gitProcess', () => {
  it("answers git's output byte for byte, its failures, its deadline and its size limit", gitTimeout, async () => {
    const bytes = Buffer.from([0xff, 0x00, 0xfe, 0x0a]);
    const repo = makeRepo({ 'a.bin': bytes });
    const { git } = started();
    const [whole, cut, missing, late] = await Promise.all([
      git(['show', 'HEAD:a.bin'], repo.root),
      git(['show', 'HEAD:a.bin'], repo.root, { maxBytes: 2 }),
      git(['rev-parse', '--verify', 'nowhere'], repo.root),
      // Not in the repository: the sleep outlives its git, and Windows deletes no folder a process runs in.
      git(['-c', 'alias.wait=!sleep 5', 'wait'], tmpdir(), { timeoutMs: 300 }),
    ]);

    expect(Buffer.isBuffer(whole.stdout)).toBe(true);
    expect(whole).toEqual({ code: 0, stdout: bytes, stderr: '', tooLarge: false });
    expect(cut).toMatchObject({ code: null, stdout: bytes.subarray(0, 2), tooLarge: true });
    expect(missing.code).toBe(128);
    expect(late).toMatchObject({ code: null, stderr: 'git timed out after 300 ms.' });
  });

  it('answers a command git cannot be started for as failed, and runs the next', gitTimeout, async () => {
    const { git } = started();

    expect(await git(['log\0'], tmpdir())).toMatchObject({ code: null, stderr: expect.stringContaining('null bytes') });
    expect(await git(['--version'], tmpdir())).toMatchObject({ code: 0 });
  });

  it('fails the commands of a git process that died, and starts another for the next command', gitTimeout, async () => {
    const log: string[] = [];
    const { git } = started(log);

    await git(['--version'], tmpdir());
    const first = pid();
    const cut = git(['-c', 'alias.wait=!sleep 5', 'wait'], tmpdir());

    process.kill(first, 'SIGKILL');
    expect(await cut).toMatchObject({ code: null, tooLarge: false });
    expect(log).toHaveLength(1);
    expect(await git(['--version'], tmpdir())).toMatchObject({ code: 0 });
    expect(pid()).not.toBe(first);
  });

  it('ends the git process as it closes, and answers a later command as failed', gitTimeout, async () => {
    const runner = started();

    await runner.git(['--version'], tmpdir());
    const id = pid();

    runner.close();
    await expect.poll(() => runs(id)).toBe(false);
    expect(await runner.git(['--version'], tmpdir())).toMatchObject({ code: null });
  });
});
