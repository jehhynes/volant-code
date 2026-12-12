import { isAbsolute, join, resolve } from 'node:path';

/** The Volant Code folder holds state, the server bundle and its log, and settings and playbooks unless a config folder is set. */
export function volantFolderOf(home: string): string {
  return join(home, '.volant');
}

export function serverRecordPath(home: string): string {
  return join(volantFolderOf(home), 'server.json');
}

export function serverLogPath(home: string): string {
  return join(volantFolderOf(home), 'server.log');
}

export function serverBundlePath(home: string): string {
  return join(volantFolderOf(home), 'server.js');
}


/**
 * The folder holding settings.json from a typed `configDir` path, with a leading `~` meaning `osHome`, or the Volant Code folder when the path is
 * empty. A relative path is an error.
 */
export function resolveConfigDir(setting: string, home: string, osHome: string): { dir: string } | { error: string } {
  const value = setting.trim();

  if (value === '') {
    return { dir: resolve(volantFolderOf(home)) };
  }

  const expanded = value === '~' || /^~[\\/]/.test(value) ? join(osHome, value.slice(1)) : value;

  return isAbsolute(expanded) ? { dir: resolve(expanded) } : { error: `configDir must be an absolute path or start with ~: ${value}` };
}
/**
 * A work item's artifact folder, the default place its sessions write an artifact nobody gave a place: `w<work item ID>` in `folder`, the
 * `sessions.artifactsFolder` setting, resolved against the session's folder `cwd` unless absolute, so a later work item that shares the worktree
 * writes in its own. Null when the setting is empty, as by default: each session then writes in its own scratch place.
 */
export function artifactsDir(cwd: string, workItemId: number, folder: string): string | null {
  const set = folder.trim();

  return set === '' ? null : isAbsolute(set) ? join(set, `w${workItemId}`) : join(cwd, set, `w${workItemId}`);
}

/** The artifact folder every work item had before it was a setting, `<session folder>/.wip/artifacts/w<work item ID>`, whose files were listed as written. */
export function legacyArtifactsDir(cwd: string, workItemId: number): string {
  return join(cwd, '.wip', 'artifacts', `w${workItemId}`);
}

/** Where a handoff writes the conversation it carries when no artifact folder is set: `<session folder>/.wip/handoffs/w<work item ID>`. */
export function handoffsDir(cwd: string, workItemId: number): string {
  return join(cwd, '.wip', 'handoffs', `w${workItemId}`);
}
