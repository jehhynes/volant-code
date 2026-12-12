import { isNodeCommand } from '@volant/domain/settings/settings';
import { sameScript, scriptFolder } from '@volant/core/folders/hookFolders';

/** The contract hook's timeout. */
export const CONTRACT_TIMEOUT_SECONDS = 10;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hookEntry(command: string, timeout: number): Record<string, unknown> {
  return { type: 'command', command, timeout };
}

/** The contract hook's command, from its script's path. */
export function codexHookCommand(contractPath: string, nodePath: string): string {
  return `${nodePath} "${contractPath}"`;
}

/** The script of a hook shaped as Volant Code writes them: a command hook running Node.js on one quoted script and nothing else, or null. */
function nodeScript(hook: unknown): string | null {
  const parts = isRecord(hook) && hook['type'] === 'command' && typeof hook['command'] === 'string' ? /^(\S+) "([^"]+)"$/.exec(hook['command']) : null;

  return parts !== null && isNodeCommand(parts[1]!) ? parts[2]! : null;
}

/** Whether a hook entry is one Volant Code wrote for the script at `scriptPath`, whichever Node.js it names. */
function runsScript(hook: unknown, scriptPath: string): boolean {
  const script = nodeScript(hook);

  return script !== null && sameScript(script, scriptPath);
}

/** The Volant Code folder of an entry that runs a Volant Code script from a Volant Code folder other than this server's, or null. */
function otherFolder(hook: unknown, own: readonly string[]): string | null {
  const script = nodeScript(hook);

  return script === null || own.some((path) => sameScript(script, path)) ? null : scriptFolder(script);
}

type Plan = { text: string } | { unchanged: true } | { error: string };

/** The hooks.json object and a copy of its hooks, or what is wrong with it, such as an event that is not a list of groups with a `hooks` list; `text` null or blank is empty. */
function readHooks(text: string | null): { root: Record<string, unknown>; hooks: Record<string, unknown> } | { error: string } {
  let root: Record<string, unknown> = {};

  if (text !== null && text.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));

      if (!isRecord(parsed)) {
        return { error: 'Codex hooks.json is not a JSON object, so Volant Code left it alone.' };
      }

      root = parsed;
    } catch {
      return { error: 'Codex hooks.json is not valid JSON, so Volant Code left it alone.' };
    }
  }

  if (root['hooks'] !== undefined && !isRecord(root['hooks'])) {
    return { error: 'The hooks entry of Codex hooks.json is not an object, so Volant Code left it alone.' };
  }

  const hooks: Record<string, unknown> = { ...((root['hooks'] as Record<string, unknown> | undefined) ?? {}) };
  const odd = Object.keys(hooks).find((event) => {
    const groups = hooks[event];

    return !Array.isArray(groups) || !groups.every((group) => isRecord(group) && Array.isArray(group['hooks']));
  });

  return odd === undefined ? { root, hooks } : { error: `The ${odd} entry of Codex hooks.json is not a list of hook groups, so Volant Code left it alone.` };
}

/** Removes each entry `remove` picks from `hooks`, with its group when nothing else is left in it and its event when no group is; whether any did. */
function removeEntries(hooks: Record<string, unknown>, remove: (hook: unknown) => boolean): boolean {
  let changed = false;

  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups) || !groups.some((group) => isRecord(group) && Array.isArray(group['hooks']) && group['hooks'].some(remove))) {
      continue;
    }

    const kept = groups.flatMap((group) => {
      if (!isRecord(group) || !Array.isArray(group['hooks']) || !group['hooks'].some(remove)) {
        return [group];
      }

      const entries = group['hooks'].filter((hook) => !remove(hook));

      return entries.length === 0 ? [] : [{ ...group, hooks: entries }];
    });

    if (kept.length === 0) {
      delete hooks[event];
    } else {
      hooks[event] = kept;
    }

    changed = true;
  }

  return changed;
}

/**
 * The hooks.json text with Volant Code's contract hook added, `{unchanged: true}` when it is there, or why the file is left alone.
 * Other hooks are kept as they are; an earlier Volant Code entry, found by its script, with another Node.js or other settings is replaced in place.
 * An entry that runs a script of another Volant Code folder that is gone (`stale`) is removed, with its group when nothing else is left
 * in it.
 */
export function planCodexHooks(
  text: string | null,
  contractPath: string,
  nodePath: string,
  stale: (volantFolder: string) => boolean = () => false,
): Plan {
  const read = readHooks(text);

  if ('error' in read) {
    return read;
  }

  const { root, hooks } = read;
  const wanted: [string, string, string, number][] = [['SessionStart', contractPath, codexHookCommand(contractPath, nodePath), CONTRACT_TIMEOUT_SECONDS]];
  let changed = removeEntries(hooks, (hook) => {
    const volantFolder = otherFolder(hook, [contractPath]);

    return volantFolder !== null && stale(volantFolder);
  });

  for (const [event, scriptPath, command, timeout] of wanted) {
    const groups = hooks[event] === undefined ? [] : hooks[event];

    if (!Array.isArray(groups)) {
      return { error: `The ${event} entry of Codex hooks.json is not a list, so Volant Code left it alone.` };
    }

    const entry = hookEntry(command, timeout);
    const index = groups.findIndex((group) => isRecord(group) && Array.isArray(group['hooks']) && group['hooks'].some((hook) => runsScript(hook, scriptPath)));

    if (index === -1) {
      hooks[event] = [...groups, { hooks: [entry] }];
      changed = true;
      continue;
    }

    // Only Volant Code's entry is updated; the group's other entries and settings stay.
    const group = groups[index] as Record<string, unknown> & { hooks: unknown[] };
    const entries = group.hooks.map((hook) => (runsScript(hook, scriptPath) ? entry : hook));

    if (JSON.stringify(entries) !== JSON.stringify(group.hooks)) {
      hooks[event] = groups.map((other, at) => (at === index ? { ...group, hooks: entries } : other));
      changed = true;
    }
  }

  return changed ? { text: `${JSON.stringify({ ...root, hooks }, null, 2)}\n` } : { unchanged: true };
}

/** The hooks.json text without the entries that run this Volant Code folder's contract hook (`contractPath`), keeping every other hook. */
export function planCodexHookRemoval(text: string | null, contractPath: string): Plan {
  const read = readHooks(text);

  if ('error' in read) {
    return read;
  }

  const { root, hooks } = read;

  return removeEntries(hooks, (hook) => runsScript(hook, contractPath)) ? { text: `${JSON.stringify({ ...root, hooks }, null, 2)}\n` } : { unchanged: true };
}
