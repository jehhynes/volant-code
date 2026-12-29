import { t } from '@volant/shared/language/serverTexts';
import type { Exec, ExecResult, Launch, ProgramFound } from '@volant/domain/contract/harness';
import { executableDirOnPath } from './exec.js';
import { posixResolver } from './program/posix.js';
import type { ProgramFiles, ProgramResolver } from './program/resolver.js';
import { windowsResolver } from './program/windows.js';

export type { ProgramFiles, ProgramResolver } from './program/resolver.js';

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

/** How `platform` finds and runs a program (`ProgramResolver`): Windows' executables and npm shims, else POSIX executables; `files` for a test. */
export function programResolver(platform: NodeJS.Platform = process.platform, files?: ProgramFiles): ProgramResolver {
  return platform === 'win32' ? windowsResolver(files) : posixResolver(platform, files);
}

/**
 * Finds a harness's program with `resolver`, picked once for the OS, and resolves how to run it without a shell, as absolute paths, so a
 * session's working folder cannot change what runs. An override that names a missing file is missing, with no fallback; one that is a relative
 * path is refused. Relative PATH entries are skipped. Every path found is fully qualified: other overrides are refused, and other PATH entries
 * and candidates skipped.
 */
export async function findProgram(query: ProgramQuery, env: Readonly<Record<string, string | undefined>>, resolver: ProgramResolver): Promise<ProgramLookup> {
  const { path } = resolver;
  const override = query.override.trim();
  const pathDirs = (pathValue(env) ?? '').split(path.delimiter).filter((dir) => resolver.qualified(dir));
  const first = async (candidates: readonly string[]): Promise<string | null> => {
    for (const candidate of candidates) {
      if (await resolver.runnable(candidate)) return candidate;
    }

    return null;
  };
  const onPath = (name: string): Promise<string | null> => first(resolver.order(pathDirs.flatMap((dir) => resolver.named(path.join(dir, name), env))));
  const resolve = async (found: string, how: ProgramFound['found']): Promise<ProgramLookup> => {
    const run = await resolver.launch(found, query.command, onPath);

    return 'error' in run ? { error: run.error, path: found } : { found: how, path: found, launch: run.launch };
  };

  if (override !== '' && override !== query.command) {
    const bare = !/[\\/]/.test(override);

    if (!bare && !resolver.qualified(override)) {
      return { missing: t('harness.program.notFull.error', { program: query.command }), path: override };
    }

    const found = bare ? await onPath(override) : await first(resolver.named(override, env));

    return found === null ? { missing: bare ? t('harness.program.notOnPath.error', { program: query.command }) : t('harness.program.nothingThere.error', { program: query.command }), path: override } : resolve(found, 'override');
  }

  const onPathFound = await onPath(query.command);

  if (onPathFound !== null) return resolve(onPathFound, 'path');

  const located = await first(query.candidates(resolver.platform).filter((candidate) => resolver.qualified(candidate)));

  return located === null ? { missing: t('harness.program.unknownPlace.error', { program: query.command }) } : resolve(located, 'location');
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
  if (result.missing) return t('harness.program.notRun.error', { program: name });
  if (result.timedOut) return t('harness.program.slow.error', { program: name, seconds: String(PROBE_MS / 1000) });

  return t('harness.program.noVersion.error', { program: name });
}

/** PATH under the environment's own spelling, such as Windows' `Path`. */
function pathValue(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');

  return key === undefined ? undefined : env[key];
}
