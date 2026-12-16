import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { executableDirOnPath } from '@volant/core/exec';
import { goneFolders, isProfileFolder, missing, serverRunning, withSettingsLock } from '@volant/core/folders/hookFolders';
import type { LogLevel } from '@volant/domain/contract/log';
import type { Launch } from '@volant/domain/contract/harness';
import { codexHookCommand, planCodexHookRemoval, planCodexHooks, SESSION_START_HOOK_SOURCE } from './hooks.js';
import { CODEX_NOT_FOUND } from '../sessions/cliErrors.js';
import { trustHooks } from './trust.js';

export interface CodexHookDeps {
  /** How Codex runs, as detection last found it; read at each trust call. */
  launch(): Launch;
  /** The Volant Code folder, which holds the session-start hook's script. */
  volantFolder: string;
  /** Codex's home, `CODEX_HOME` or `~/.codex`, which holds hooks.json. */
  codexHome: string;
  /** Variables for every Codex process besides `CODEX_HOME`, which is always `codexHome`. */
  env: Record<string, string>;
  /** The Node.js the hooks run (`sessions.nodePath`). */
  nodePath(): string;
  trust?: (commands: ReadonlySet<string>) => Promise<string | null>;
  /** Whether another Volant Code folder's server runs, so its hook entries stay. */
  serverRunning?: (volantFolder: string) => Promise<boolean>;
  log?: (line: string, level?: LogLevel) => void;
}

/**
 * Writes the session-start hook's script and its entry in hooks.json, removing, and logging, the entries of other Volant Code folders whose
 * `contract.mjs` no longer exists, then has Codex trust it.
 */
export async function installCodexHooks(deps: CodexHookDeps): Promise<string | null> {
  const contractPath = join(deps.volantFolder, 'contract.mjs').replaceAll('\\', '/');
  const hooksPath = join(deps.codexHome, 'hooks.json');
  const nodePath = deps.nodePath();

  try {
    mkdirSync(deps.volantFolder, { recursive: true });

    if (readText(contractPath) !== SESSION_START_HOOK_SOURCE) {
      writeFileSync(contractPath, SESSION_START_HOOK_SOURCE);
    }

    const dead = (folder: string) => missing(join(folder, 'contract.mjs'));
    const gone = await goneFolders((stale) => planCodexHooks(readText(hooksPath) || null, contractPath, nodePath, stale), deps.serverRunning ?? serverRunning, undefined, dead);

    mkdirSync(deps.codexHome, { recursive: true });

    // Read again under the lock after the checks, so a change another server made meanwhile is kept, and check again that each folder is still gone.
    const error = withSettingsLock(hooksPath, () => {
      const removed = new Set<string>();
      const plan = planCodexHooks(readText(hooksPath) || null, contractPath, nodePath, (other) => gone.has(other) && dead(other) && (removed.add(other), true));

      if ('error' in plan) {
        return plan.error;
      }

      if ('text' in plan) {
        writeFileSync(hooksPath, plan.text);

        for (const folder of removed) {
          deps.log?.(`hooks: removed the hook entries of ${folder}, whose contract.mjs no longer exists, from ${hooksPath}`);
        }
      }

      return null;
    });

    if (error !== null) {
      return error;
    }
  } catch (error) {
    return `Volant Code could not add its hooks to ${hooksPath}: ${(error as Error).message}`;
  }

  const launch = deps.launch();
  const env = { ...deps.env, ...executableDirOnPath(launch.program), CODEX_HOME: deps.codexHome };
  const trust = deps.trust ?? ((wanted: ReadonlySet<string>) => trustHooks(launch, wanted, env));

  const trusted = await trust(new Set([codexHookCommand(contractPath, nodePath)]));

  if (trusted === CODEX_NOT_FOUND) {
    deps.log?.(`hooks: Codex was not found at ${launch.file}`, 'warn');
  }

  return trusted;
}

/**
 * Removes the session-start hook's entry of this Volant Code folder from hooks.json, for a server that stops for good, and logs what it did. The user's
 * own Volant Code folder (`~/.volant`) keeps its entry. Codex's trust of the command stays in its config, unused.
 */
export function removeCodexHooks(volantFolder: string, codexHome: string, log: (line: string, level?: LogLevel) => void, home?: string): void {
  if (isProfileFolder(volantFolder, home)) {
    return;
  }

  const hooksPath = join(codexHome, 'hooks.json');

  try {
    if (readText(hooksPath) === '') {
      return;
    }

    withSettingsLock(hooksPath, () => {
      const plan = planCodexHookRemoval(readText(hooksPath) || null, join(volantFolder, 'contract.mjs').replaceAll('\\', '/'));

      if ('error' in plan) {
        log(`hooks: ${plan.error} (${hooksPath})`, 'warn');
      } else if ('text' in plan) {
        writeFileSync(hooksPath, plan.text);
        log(`hooks: removed this server's hook entries from ${hooksPath}`);
      }
    });
  } catch (error) {
    log(`hooks: could not remove this server's hook entries from ${hooksPath}: ${(error as Error).message}`, 'warn');
  }
}

/** The file's text, or '' when it does not exist; any other failure throws, so a file that cannot be read is never taken as empty. */
function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return '';
    }

    throw error;
  }
}
