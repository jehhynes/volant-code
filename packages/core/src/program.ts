import { constants } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import type { Exec, ExecResult, Launch, ProgramFound } from '@volant/domain/contract/harness';
import { executableDirOnPath } from './exec.js';

/** What a lookup reads of the file system; a test gives its own. */
export interface ProgramFiles {
  /** Whether `path` is a file the server may run: any file on Windows, an executable one elsewhere. */
  runnable(path: string, platform: NodeJS.Platform): Promise<boolean>;
  read(path: string): Promise<string>;
}

export const programFiles: ProgramFiles = {
  runnable: async (path, platform) => {
    try {
      await access(path, platform === 'win32' ? constants.F_OK : constants.X_OK);
      return (await stat(path)).isFile();
    } catch {
      return false;
    }
  },
  read: (path) => readFile(path, 'utf8'),
};

/** Where a harness's program is looked for: the operator's path, else its command on PATH, else its known install locations. */
export interface ProgramQuery {
  command: string;
  /** `harnesses.<id>.path`: empty, or the bare command, for none. */
  override: string;
  /** The module's known install locations on a platform, in order. */
  candidates(platform: string): readonly string[];
}

/**
 * A lookup's result: the program and how to run it; or why not, in words a paired device may read, with the local path tried or found, which
 * only this computer's page shows.
 */
export type ProgramLookup = ProgramFound | { missing: string; path?: string } | { error: string; path: string };

const SHIMS = ['.cmd', '.bat'];
const NATIVE = ['.exe', '.com'];

/**
 * Finds a harness's program and resolves how to run it without a shell, as absolute paths, so a session's working folder cannot change what
 * runs. An override that names a missing file is missing, with no fallback; one that is a relative path is refused. Relative PATH entries are
 * skipped. On Windows a native `.exe` wins over a `.cmd` or `.bat` on PATH; an npm shim runs as Node.js and the script it wraps, and any other
 * command script is an error. Every path found is fully qualified: other overrides are refused, and other PATH entries and candidates skipped.
 */
export async function findProgram(query: ProgramQuery, env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform = process.platform, files: ProgramFiles = programFiles): Promise<ProgramLookup> {
  const path = platform === 'win32' ? win32 : posix;
  const override = query.override.trim();
  const pathDirs = (pathValue(env) ?? '').split(path.delimiter).filter((dir) => qualified(dir, platform));
  const extensions = platform === 'win32' ? (env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD').split(';').map((one) => one.toLowerCase()).filter((one) => [...NATIVE, ...SHIMS].includes(one)) : [''];

  // The files a name stands for in one folder, native ones first.
  const named = (full: string): string[] => {
    if (platform !== 'win32' || /\.[A-Za-z0-9]+$/.test(path.basename(full))) return [full];

    return [...extensions.filter((one) => NATIVE.includes(one)), ...extensions.filter((one) => SHIMS.includes(one))].map((extension) => full + extension);
  };
  const first = async (candidates: readonly string[]): Promise<string | null> => {
    for (const candidate of candidates) {
      if (await files.runnable(candidate, platform)) return candidate;
    }

    return null;
  };
  const onPathFirst = async (name: string): Promise<string | null> => {
    const all = pathDirs.flatMap((dir) => named(path.join(dir, name)));

    return (await first(all.filter((one) => !isShim(one)))) ?? first(all.filter(isShim));
  };
  const resolve = async (found: string, how: ProgramFound['found']): Promise<ProgramLookup> => {
    if (platform !== 'win32' || !isShim(found)) return { found: how, path: found, launch: { file: found, args: [], program: found } };

    const dir = path.dirname(found);
    const relative = shimScript(await files.read(found).catch(() => ''));
    const script = relative === null ? null : path.join(dir, relative);

    if (script === null || !inside(path, dir, script) || !(await files.runnable(script, platform))) {
      return { error: `${query.command}'s command script cannot be run without a shell. Set the path of its .exe instead.`, path: found };
    }

    const node = (await first([path.join(dir, 'node.exe')])) ?? (await onPathFirst('node'));

    return node === null || isShim(node)
      ? { error: `${query.command}'s command script runs Node.js, which is not on Volant Code's PATH.`, path: found }
      : { found: how, path: found, launch: { file: node, args: [script], program: found } };
  };

  if (override !== '' && override !== query.command) {
    const bare = !/[\\/]/.test(override);

    if (!bare && !qualified(override, platform)) {
      return { missing: `The path set for ${query.command} is not a full path.`, path: override };
    }

    const found = bare ? await onPathFirst(override) : await first(named(override));

    return found === null ? { missing: bare ? `The command set for ${query.command} is not on Volant Code's PATH.` : `Nothing runnable is at the path set for ${query.command}.`, path: override } : resolve(found, 'override');
  }

  const onPath = await onPathFirst(query.command);

  if (onPath !== null) return resolve(onPath, 'path');

  const located = await first(query.candidates(platform).filter((candidate) => qualified(candidate, platform)));

  return located === null ? { missing: `${query.command} is not on Volant Code's PATH or in a known location.` } : resolve(located, 'location');
}

/** How long a detection probe, such as `--version`, may run. */
export const PROBE_MS = 5_000;

/**
 * Runs a program through its launch with its own arguments after the launch's, without a shell: with its folder first on the server's PATH, or in
 * `env`, a whole environment the caller built.
 */
export function runLaunch(exec: Exec, launch: Launch, args: readonly string[], env?: Record<string, string>): Promise<ExecResult> {
  return exec(launch.file, [...launch.args, ...args], { timeoutMs: PROBE_MS, ...(env === undefined ? { env: executableDirOnPath(launch.program) } : { env, replaceEnv: true }) });
}

/** Why a program did not answer `--version`, naming it. */
export function versionFailure(name: string, result: ExecResult): string {
  if (result.missing) return `${name} could not be run.`;
  if (result.timedOut) return `${name} did not answer --version within ${PROBE_MS / 1000} seconds.`;

  return `${name} did not answer --version.`;
}

/**
 * Whether `file` names one file wherever the server runs: on Windows a drive path (`C:\` or `C:/`) or a UNC path, as `\tools\x.exe` and `C:x.exe`
 * depend on the current drive or folder; elsewhere a path from `/`.
 */
function qualified(file: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(file) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(file) : file.startsWith('/');
}

/** Whether `file`, a normalized path, is within `dir`. */
function inside(path: typeof posix, dir: string, file: string): boolean {
  const relative = path.relative(dir, file);

  return relative !== '' && !path.isAbsolute(relative) && relative.split(/[\\/]/)[0] !== '..';
}

function isShim(file: string): boolean {
  return SHIMS.some((extension) => file.toLowerCase().endsWith(extension));
}

/** PATH under the environment's own spelling, such as Windows' `Path`. */
function pathValue(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');

  return key === undefined ? undefined : env[key];
}

/**
 * The script an npm command shim (cmd-shim) runs with Node.js, relative to the shim's folder: its last line runs `"%_prog%"` with
 * `"%dp0%\<script>.js" %*`, where `_prog` is the folder's node.exe or `node`. Null for any other command script.
 */
export function shimScript(text: string): string | null {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const prog = lines.some((line) => /^SET "_prog=%dp0%\\node\.exe"$/i.test(line)) && lines.some((line) => /^SET "_prog=node"$/i.test(line));
  const run = /^endLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & "%_prog%" +"%dp0%\\([^"%&|<>^]+\.(?:c|m)?js)" %\*$/i.exec(lines.at(-1) ?? '');

  return prog && run !== null && !run[1]!.split(/[\\/]/).includes('..') ? run[1]! : null;
}
