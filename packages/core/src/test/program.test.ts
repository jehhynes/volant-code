import { readFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Exec, ExecResult } from '@volant/domain/contract/harness';
import { findProgram as findWith, programResolver, runLaunch, versionFailure } from '../program.js';
import type { ProgramFiles, ProgramLookup, ProgramQuery } from '../program.js';
import { shimScript } from '../program/windows.js';

/** The npm shim npm 11 wrote for `@openai/codex` on Windows, as recorded. */
const NPM_SHIM = readFileSync(join(import.meta.dirname, 'fixtures', 'npm-shim.cmd'), 'utf8');
const SHIM_SCRIPT = 'node_modules\\@openai\\codex\\bin\\codex.js';

/** A file system of the given runnable files and readable texts; any other file is neither. */
function files(runnable: readonly string[], texts: Record<string, string> = {}): ProgramFiles & { runnable: ReturnType<typeof vi.fn> } {
  const set = new Set(runnable.map((one) => one.toLowerCase()));

  return {
    runnable: vi.fn(async (path: string) => set.has(path.toLowerCase())),
    read: async (path) => {
      const text = texts[path];

      if (text === undefined) throw new Error(`ENOENT: ${path}`);

      return text;
    },
  };
}

const query = (override = '', candidates: readonly string[] = []): ProgramQuery & { candidates: ReturnType<typeof vi.fn> } => ({
  command: 'codex',
  override,
  candidates: vi.fn(() => candidates),
});

const WIN_ENV = { PATH: 'C:\\first;C:\\second', PATHEXT: '.COM;.EXE;.BAT;.CMD;.VBS;.JS' };
const LINUX_ENV = { PATH: '/first:/second' };

/** `findProgram` with the resolver `platform` picks, over `fs`. */
const findProgram = (query: ProgramQuery, env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform, fs: ProgramFiles): Promise<ProgramLookup> => findWith(query, env, programResolver(platform, fs));

/** Every text a lookup shows a paired device: its `missing` or `error`. */
function shownText(lookup: ProgramLookup): string {
  return 'missing' in lookup ? lookup.missing : 'error' in lookup ? lookup.error : '';
}

describe('findProgram', () => {
  it('finds an absolute override', async () => {
    const lookup = await findProgram(query('/opt/codex/bin/codex'), LINUX_ENV, 'linux', files(['/opt/codex/bin/codex', '/first/codex']));

    expect(lookup).toEqual({ found: 'override', path: '/opt/codex/bin/codex', launch: { file: '/opt/codex/bin/codex', args: [], program: '/opt/codex/bin/codex' } });
  });

  it('looks up a bare override on PATH', async () => {
    const lookup = await findProgram(query('codex-beta'), LINUX_ENV, 'linux', files(['/second/codex-beta', '/first/codex']));

    expect(lookup).toMatchObject({ found: 'override', path: '/second/codex-beta' });
  });

  it('treats an override equal to the command as no override', async () => {
    const lookup = await findProgram(query('codex'), LINUX_ENV, 'linux', files(['/second/codex']));

    expect(lookup).toMatchObject({ found: 'path', path: '/second/codex' });
  });

  it('refuses a relative override with a separator', async () => {
    const lookup = await findProgram(query('bin/codex'), LINUX_ENV, 'linux', files(['/first/codex', '/first/bin/codex']));

    expect(lookup).toEqual({ missing: expect.any(String), path: 'bin/codex' });
  });

  it('reports a missing override without falling back to PATH, naming no path', async () => {
    const lookup = await findProgram(query('/opt/gone/codex', ['/usr/local/bin/codex']), LINUX_ENV, 'linux', files(['/first/codex', '/usr/local/bin/codex']));

    expect(lookup).toEqual({ missing: expect.any(String), path: '/opt/gone/codex' });
    expect(shownText(lookup)).not.toContain('/opt/gone');
  });

  it('reports a bare override missing from PATH', async () => {
    const lookup = await findProgram(query('codex-beta'), LINUX_ENV, 'linux', files(['/first/codex']));

    expect(lookup).toEqual({ missing: expect.any(String), path: 'codex-beta' });
  });

  it('takes PATH before the known locations', async () => {
    const lookup = await findProgram(query('', ['/usr/local/bin/codex']), LINUX_ENV, 'linux', files(['/usr/local/bin/codex', '/second/codex']));

    expect(lookup).toMatchObject({ found: 'path', path: '/second/codex' });
  });

  it('uses the first known location for the platform when PATH has none', async () => {
    const lookupQuery = query('', ['/home/me/.local/bin/codex', '/usr/local/bin/codex']);
    const lookup = await findProgram(lookupQuery, LINUX_ENV, 'linux', files(['/usr/local/bin/codex']));

    expect(lookup).toMatchObject({ found: 'location', path: '/usr/local/bin/codex' });
    expect(lookupQuery.candidates).toHaveBeenCalledWith('linux');
  });

  it('reports a missing program with no path', async () => {
    const lookup = await findProgram(query('', ['/usr/local/bin/codex']), LINUX_ENV, 'linux', files([]));

    expect(lookup).toEqual({ missing: expect.any(String) });
    expect(shownText(lookup)).not.toMatch(/[\\/]/);
  });

  it('skips relative PATH entries', async () => {
    const fs = files(['bin/codex', '/second/codex']);
    const lookup = await findProgram(query(), { PATH: 'bin:/second' }, 'linux', fs);

    expect(lookup).toMatchObject({ path: '/second/codex' });
    expect(fs.runnable.mock.calls.map(([path]) => path)).not.toContain('bin/codex');
  });

  it('refuses a Windows override without a drive or a UNC share', async () => {
    const fs = files(['\\tools\\codex.exe', 'C:\\first\\codex.exe']);

    expect(await findProgram(query('\\tools\\codex.exe'), WIN_ENV, 'win32', fs)).toEqual({ missing: expect.any(String), path: '\\tools\\codex.exe' });
    expect(await findProgram(query('C:tools\\codex.exe'), WIN_ENV, 'win32', fs)).toEqual({ missing: expect.any(String), path: 'C:tools\\codex.exe' });
    expect(fs.runnable).not.toHaveBeenCalled();
  });

  it('finds a Windows override on a drive with forward slashes or on a UNC share', async () => {
    const fs = files(['C:/tools/codex.exe', '\\\\server\\share\\codex.exe']);

    expect(await findProgram(query('C:/tools/codex.exe'), WIN_ENV, 'win32', fs)).toMatchObject({ found: 'override', path: 'C:/tools/codex.exe' });
    expect(await findProgram(query('\\\\server\\share\\codex.exe'), WIN_ENV, 'win32', fs)).toMatchObject({ found: 'override', path: '\\\\server\\share\\codex.exe' });
  });

  it('skips Windows PATH entries without a drive', async () => {
    const fs = files(['\\tools\\codex.exe', 'C:\\second\\codex.exe']);
    const lookup = await findProgram(query(), { PATH: '\\tools;C:tools;C:\\second', PATHEXT: '.EXE' }, 'win32', fs);

    expect(lookup).toMatchObject({ found: 'path', path: 'C:\\second\\codex.exe' });
    expect(fs.runnable.mock.calls.map(([path]) => path)).toEqual(['C:\\second\\codex.exe']);
  });

  it('skips candidates that are not fully qualified', async () => {
    const fs = files(['\\tools\\codex.exe', 'local/codex', 'C:\\tools\\codex.exe', '/usr/local/bin/codex']);

    expect(await findProgram(query('', ['\\tools\\codex.exe', 'C:\\tools\\codex.exe']), { PATH: '' }, 'win32', fs)).toMatchObject({ found: 'location', path: 'C:\\tools\\codex.exe' });
    expect(await findProgram(query('', ['local/codex', '/usr/local/bin/codex']), { PATH: '' }, 'linux', fs)).toMatchObject({ found: 'location', path: '/usr/local/bin/codex' });
    expect(await findProgram(query('', ['\\tools\\codex.exe']), { PATH: '' }, 'win32', fs)).toEqual({ missing: expect.any(String) });
  });

  it('refuses an npm shim whose script climbs out of its folder with forward slashes', async () => {
    const shim = NPM_SHIM.replace(SHIM_SCRIPT, 'node_modules/../../elsewhere/codex.js');
    const lookup = await findProgram(query(), WIN_ENV, 'win32', files(['C:\\first\\codex.cmd', 'C:\\first\\node.exe', 'C:\\elsewhere\\codex.js'], { 'C:\\first\\codex.cmd': shim }));

    expect(lookup).toEqual({ error: expect.any(String), path: 'C:\\first\\codex.cmd' });
  });

  it("reads PATH under the environment's own spelling", async () => {
    const lookup = await findProgram(query(), { Path: 'C:\\tools', PATHEXT: '.EXE;.CMD' }, 'win32', files(['C:\\tools\\codex.exe']));

    expect(lookup).toMatchObject({ found: 'path', path: 'C:\\tools\\codex.exe' });
  });

  it('runs a .cmd file as itself outside Windows, reading no shim and trying no PATHEXT extension', async () => {
    const fs = files(['/opt/tools/codex.cmd', '/first/codex']);

    expect(await findProgram(query('/opt/tools/codex.cmd'), LINUX_ENV, 'darwin', fs)).toEqual({ found: 'override', path: '/opt/tools/codex.cmd', launch: { file: '/opt/tools/codex.cmd', args: [], program: '/opt/tools/codex.cmd' } });
    expect(await findProgram(query(), { ...LINUX_ENV, PATHEXT: '.EXE' }, 'linux', fs)).toMatchObject({ path: '/first/codex' });
    expect(fs.runnable.mock.calls.map(([path]) => path)).toEqual(['/opt/tools/codex.cmd', '/first/codex']);
  });

  it('prefers a native .exe in a later PATH folder over an earlier .cmd on win32', async () => {
    const lookup = await findProgram(query(), WIN_ENV, 'win32', files(['C:\\first\\codex.cmd', 'C:\\second\\codex.exe'], { 'C:\\first\\codex.cmd': NPM_SHIM }));

    expect(lookup).toEqual({ found: 'path', path: 'C:\\second\\codex.exe', launch: { file: 'C:\\second\\codex.exe', args: [], program: 'C:\\second\\codex.exe' } });
  });

  it("runs an npm shim as its folder's node.exe and the script it wraps", async () => {
    const script = `C:\\first\\${SHIM_SCRIPT}`;
    const lookup = await findProgram(query(), WIN_ENV, 'win32', files(['C:\\first\\codex.cmd', 'C:\\first\\node.exe', 'C:\\second\\node.exe', script], { 'C:\\first\\codex.cmd': NPM_SHIM }));

    expect(lookup).toEqual({ found: 'path', path: 'C:\\first\\codex.cmd', launch: { file: 'C:\\first\\node.exe', args: [script], program: 'C:\\first\\codex.cmd' } });
  });

  it("runs an npm shim with Node.js from PATH when its folder has none", async () => {
    const script = `C:\\first\\${SHIM_SCRIPT}`;
    const lookup = await findProgram(query(), WIN_ENV, 'win32', files(['C:\\first\\codex.cmd', 'C:\\second\\node.exe', script], { 'C:\\first\\codex.cmd': NPM_SHIM }));

    expect(lookup).toEqual({ found: 'path', path: 'C:\\first\\codex.cmd', launch: { file: 'C:\\second\\node.exe', args: [script], program: 'C:\\first\\codex.cmd' } });
  });

  it('resolves an npm shim found in a known location', async () => {
    const shim = 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd';
    const script = `C:\\Users\\me\\AppData\\Roaming\\npm\\${SHIM_SCRIPT}`;
    const lookup = await findProgram(query('', [shim]), WIN_ENV, 'win32', files([shim, script, 'C:\\second\\node.exe'], { [shim]: NPM_SHIM }));

    expect(lookup).toMatchObject({ found: 'location', path: shim, launch: { file: 'C:\\second\\node.exe', args: [script], program: shim } });
  });

  it('refuses an npm shim whose script is missing', async () => {
    const lookup = await findProgram(query(), WIN_ENV, 'win32', files(['C:\\first\\codex.cmd', 'C:\\first\\node.exe'], { 'C:\\first\\codex.cmd': NPM_SHIM }));

    expect(lookup).toEqual({ error: expect.any(String), path: 'C:\\first\\codex.cmd' });
    expect(shownText(lookup)).not.toMatch(/[\\/]/);
  });

  it('refuses a command script that is not an npm shim', async () => {
    const lookup = await findProgram(query(), WIN_ENV, 'win32', files(['C:\\first\\codex.cmd', 'C:\\first\\node.exe'], { 'C:\\first\\codex.cmd': '@echo off\r\n"C:\\tools\\codex.exe" %*\r\n' }));

    expect(lookup).toEqual({ error: expect.any(String), path: 'C:\\first\\codex.cmd' });
    expect(shownText(lookup)).not.toMatch(/[\\/]/);
  });

  it('refuses an npm shim when no Node.js can run it', async () => {
    const script = `C:\\first\\${SHIM_SCRIPT}`;
    const lookup = await findProgram(query(), WIN_ENV, 'win32', files(['C:\\first\\codex.cmd', script, 'C:\\second\\node.cmd'], { 'C:\\first\\codex.cmd': NPM_SHIM }));

    expect(lookup).toEqual({ error: expect.any(String), path: 'C:\\first\\codex.cmd' });
    expect(shownText(lookup)).not.toMatch(/[\\/]/);
  });
});

describe('shimScript', () => {
  it("reads the script of npm's recorded shim", () => {
    expect(shimScript(NPM_SHIM)).toBe(SHIM_SCRIPT);
  });

  it('reads the shim with LF line endings', () => {
    expect(shimScript(NPM_SHIM.replace(/\r\n/g, '\n'))).toBe(SHIM_SCRIPT);
  });

  it('refuses the shim with a line added after its run line', () => {
    expect(shimScript(`${NPM_SHIM.trimEnd()}\r\ncalc.exe\r\n`)).toBeNull();
  });

  it('refuses the shim with a command chained onto its run line', () => {
    expect(shimScript(NPM_SHIM.replace('%*', '%* & calc.exe'))).toBeNull();
  });

  it('refuses a script outside the shim folder', () => {
    expect(shimScript(NPM_SHIM.replace(SHIM_SCRIPT, '..\\elsewhere\\codex.js'))).toBeNull();
  });

  it('refuses a script outside the shim folder by forward slashes', () => {
    expect(shimScript(NPM_SHIM.replace(SHIM_SCRIPT, 'node_modules/../../elsewhere/codex.js'))).toBeNull();
  });

  it('refuses the shim without its node.exe choice', () => {
    expect(shimScript(NPM_SHIM.replace('SET "_prog=%dp0%\\node.exe"', 'SET "_prog=C:\\other\\node.exe"'))).toBeNull();
  });

  it('refuses a batch file that is not an npm shim', () => {
    expect(shimScript('@echo off\r\nsetlocal\r\n"%~dp0\\codex.exe" %*\r\n')).toBeNull();
  });
});

describe('runLaunch', () => {
  const ok: ExecResult = { code: 0, stdout: '', stderr: '', missing: false, timedOut: false };
  const program = resolve('/opt/tools/codex.cmd');
  const launch = { file: resolve('/opt/tools/node'), args: ['script.js'], program };

  it("runs the launch's file and arguments, then its own, with the program's folder first on PATH", async () => {
    const exec = vi.fn<Exec>(async () => ok);

    await runLaunch(exec, launch, ['--version']);

    const [file, args, options] = exec.mock.calls[0]!;
    const pathKey = Object.keys(options.env ?? {}).find((key) => key.toUpperCase() === 'PATH');

    expect([file, args]).toEqual([launch.file, ['script.js', '--version']]);
    expect(options.timeoutMs).toBe(5_000);
    expect(options.replaceEnv).toBeUndefined();
    expect(options.env?.[pathKey!]?.split(delimiter)[0]).toBe(dirname(program));
  });

  it('runs with a whole environment it is given', async () => {
    const exec = vi.fn<Exec>(async () => ok);
    const env = { PATH: '/only', HOME: '/home/me' };

    await runLaunch(exec, launch, ['login', 'status'], env);

    expect(exec).toHaveBeenCalledWith(launch.file, ['script.js', 'login', 'status'], { timeoutMs: 5_000, env, replaceEnv: true });
  });
});

describe('versionFailure', () => {
  const result = (change: Partial<ExecResult>): ExecResult => ({ code: 1, stdout: '', stderr: '', missing: false, timedOut: false, ...change });

  it('says why the program did not answer, naming it', () => {
    const texts = [versionFailure('Codex', result({ missing: true, code: null })), versionFailure('Codex', result({ timedOut: true, code: null })), versionFailure('Codex', result({}))];

    expect(new Set(texts).size).toBe(3);
    for (const text of texts) expect(text).toContain('Codex');
  });
});
