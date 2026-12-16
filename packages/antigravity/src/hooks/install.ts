import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { caseKey, hostPlatform } from '@volant/domain/git/pathCase';
import { isNodeCommand } from '@volant/domain/settings/settings';
import { goneFolders, isProfileFolder, missing, sameScript, scriptFolder, serverRunning, withSettingsLock } from '@volant/core/folders/hookFolders';
import type { LogLevel } from '@volant/domain/contract/log';
import { HOOK_SOURCE, SCRIPT_NAME } from './script.js';

/** The events the script hears, and whether `agy` groups an event's handlers under a tool `matcher`. */
export const HOOK_EVENTS: readonly (readonly [event: string, grouped: boolean])[] = [
  ['SessionStart', false],
  ['PreInvocation', false],
  ['PostInvocation', false],
  ['PreToolUse', true],
  ['PostToolUse', true],
  ['Stop', false],
];

/** The script's timeout, in seconds; it reads a few small files. */
export const HOOK_TIMEOUT_SECONDS = 10;

type Json = Record<string, unknown>;
type Plan = { text: string } | { unchanged: true } | { error: string };

const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `agy`'s global hooks file, in its customization root under the operator's home (AG16); no variable moves it. */
export function agyHooksPath(home: string): string {
  return join(home, '.gemini', 'config', 'hooks.json');
}

/** The script's path in a Volant Code folder, with forward slashes. */
export function scriptPath(volantFolder: string): string {
  return join(volantFolder, SCRIPT_NAME).replaceAll('\\', '/');
}

/** The command a handler runs: Node.js on the quoted script. `agy` runs it through the shell (`cmd /c` on Windows). */
export function hookCommand(script: string, nodePath: string): string {
  return `${nodePath} "${script}"`;
}

/** The named hook's key for a Volant Code folder: one per installation, so two installations keep apart, in case only where the platform folds it. */
export function hookName(script: string, platform: string | undefined = hostPlatform()): string {
  return `volant-code-${createHash('sha256').update(caseKey(script, platform)).digest('hex').slice(0, 8)}`;
}

/** The scripts a named hook's handlers run as Volant Code writes them, Node.js on one quoted script, whichever Node.js. */
function scriptsOf(spec: unknown): string[] {
  if (!isRecord(spec)) return [];

  return Object.values(spec).flatMap((entries) =>
    (Array.isArray(entries) ? entries : []).flatMap((entry) => (isRecord(entry) && Array.isArray(entry['hooks']) ? entry['hooks'] : [entry])).flatMap((handler) => {
      const parts = isRecord(handler) && typeof handler['command'] === 'string' ? /^(\S+) "([^"]+)"$/.exec(handler['command']) : null;

      return parts !== null && isNodeCommand(parts[1]!) ? [parts[2]!] : [];
    }),
  );
}

/** The named hook this installation writes: one handler for each event. */
function ownSpec(script: string, nodePath: string): Json {
  const handler = { type: 'command', command: hookCommand(script, nodePath), timeout: HOOK_TIMEOUT_SECONDS };

  return Object.fromEntries(HOOK_EVENTS.map(([event, grouped]) => [event, grouped ? [{ matcher: '*', hooks: [handler] }] : [handler]]));
}

/**
 * The hooks file read as named hooks, or why it is left alone: `agy` drops a whole file it cannot read, so Volant Code never writes into one it
 * cannot parse, or whose named hooks are not objects.
 */
function readHooks(text: string | null): { root: Json } | { error: string } {
  if (text === null || text.trim() === '') return { root: {} };

  let parsed: unknown;

  try {
    parsed = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    return { error: 'Antigravity hooks.json is not valid JSON, so Volant Code left it alone.' };
  }

  if (!isRecord(parsed)) return { error: 'Antigravity hooks.json is not a JSON object, so Volant Code left it alone.' };

  const odd = Object.keys(parsed).find((name) => !isRecord(parsed[name]));

  return odd === undefined ? { root: parsed } : { error: `The ${odd} entry of Antigravity hooks.json is not an object, so Volant Code left it alone.` };
}

const written = (root: Json): string => `${JSON.stringify(root, null, 2)}\n`;

/**
 * The hooks file with this installation's named hook, `{unchanged: true}` when it is there as wanted, or why the file is left alone. Every other
 * named hook stays, another installation's too, except one whose Volant Code folder is gone (`stale`).
 */
export function planAgyHooks(text: string | null, script: string, nodePath: string, stale: (volantFolder: string) => boolean = () => false): Plan {
  const read = readHooks(text);

  if ('error' in read) return read;

  const root: Json = {};
  const name = hookName(script);
  const wanted = ownSpec(script, nodePath);

  for (const [key, spec] of Object.entries(read.root)) {
    const scripts = scriptsOf(spec);
    const own = scripts.some((one) => sameScript(one, script));
    const gone = !own && scripts.length > 0 && scripts.every((one) => { const folder = scriptFolder(one); return folder !== null && stale(folder); });

    if (!own && !gone) root[key] = spec;
  }

  root[name] = wanted;

  return JSON.stringify(root) === JSON.stringify(read.root) ? { unchanged: true } : { text: written(root) };
}

/** The hooks file without this installation's named hook, keeping every other. */
export function planAgyHookRemoval(text: string | null, script: string): Plan {
  const read = readHooks(text);

  if ('error' in read) return read;

  const root = Object.fromEntries(Object.entries(read.root).filter(([, spec]) => !scriptsOf(spec).some((one) => sameScript(one, script))));

  return Object.keys(root).length === Object.keys(read.root).length ? { unchanged: true } : { text: written(root) };
}

/** The file's text, or '' when it does not exist; any other failure throws. */
function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';

    throw error;
  }
}

export interface AgyHookDeps {
  volantFolder: string;
  /** The operator's home, whose `.gemini/config/hooks.json` `agy` reads. */
  home: string;
  /** The Node.js the hook runs (`sessions.nodePath`). */
  nodePath(): string;
  serverRunning?: (volantFolder: string) => Promise<boolean>;
  log?: (line: string, level?: LogLevel) => void;
}

/**
 * Writes the hook script and this installation's named hook in `agy`'s hooks file, under `withSettingsLock`, removing and logging the named hooks of
 * other Volant Code folders whose `agy.mjs` no longer exists, as after a test home was deleted, even in part; the error to show, or null.
 */
export async function installAgyHooks(deps: AgyHookDeps): Promise<string | null> {
  const script = scriptPath(deps.volantFolder);
  const hooksPath = agyHooksPath(deps.home);
  const nodePath = deps.nodePath();

  try {
    mkdirSync(deps.volantFolder, { recursive: true });

    if (readText(script) !== HOOK_SOURCE) {
      writeFileSync(script, HOOK_SOURCE);
    }

    const dead = (folder: string) => missing(scriptPath(folder));
    const gone = await goneFolders((stale) => planAgyHooks(readText(hooksPath) || null, script, nodePath, stale), deps.serverRunning ?? serverRunning, undefined, dead);

    mkdirSync(join(deps.home, '.gemini', 'config'), { recursive: true });

    // Read again under the lock, so a change another server made meanwhile is kept.
    return withSettingsLock(hooksPath, () => {
      const removed = new Set<string>();
      const plan = planAgyHooks(readText(hooksPath) || null, script, nodePath, (other) => gone.has(other) && dead(other) && (removed.add(other), true));

      if ('error' in plan) return plan.error;

      if ('text' in plan) {
        writeFileSync(hooksPath, plan.text);

        for (const folder of removed) {
          deps.log?.(`hooks: removed the hook entries of ${folder}, whose agy.mjs no longer exists, from ${hooksPath}`);
        }
      }

      return null;
    });
  } catch (error) {
    return `Volant Code could not add its hooks to ${hooksPath}: ${(error as Error).message}`;
  }
}

/**
 * Removes this installation's named hook from `agy`'s hooks file, for a server that stops for good, and logs what it did; the user's own Volant
 * Code folder (`~/.volant`) keeps it.
 */
export function removeAgyHooks(volantFolder: string, home: string, log: (line: string, level?: LogLevel) => void, profileHome?: string): void {
  if (isProfileFolder(volantFolder, profileHome)) return;

  const hooksPath = agyHooksPath(home);

  try {
    if (readText(hooksPath) === '') return;

    withSettingsLock(hooksPath, () => {
      const plan = planAgyHookRemoval(readText(hooksPath) || null, scriptPath(volantFolder));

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
