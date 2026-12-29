import { t } from '@volant/shared/language/serverTexts';
import type { Exec } from '../exec.js';
import type { Launch } from '@volant/domain/contract/harness';
import { claudeEnvironment, failureOf } from '../exec.js';

/** One `claude agents --json` entry: a live Claude session, with its process when it has one. */
export interface RosterEntry {
  sessionId: string;
  pid?: number;
}

const ROSTER_TIMEOUT_MS = 15_000;

export type RosterResult = { entries: RosterEntry[] } | { error: string };

/** `claude agents --json`, which confirms a held process's new session ID after `/clear`, `/branch` or `/resume`. */
export async function readRoster(launch: Launch, exec: Exec): Promise<RosterResult> {
  const result = await exec(launch.file, [...launch.args, 'agents', '--json'], { timeoutMs: ROSTER_TIMEOUT_MS, env: claudeEnvironment(launch.program) });

  if (result.code !== 0) {
    return { error: failureOf(result, ROSTER_TIMEOUT_MS) };
  }

  try {
    const entries: unknown = JSON.parse(result.stdout);

    // Every entry names its session, and its pid is a number when given: an entry that does not could hide another writer of a session (§10.3).
    const valid = (entry: unknown): entry is RosterEntry => {
      const one = entry as Partial<RosterEntry> | null;

      return typeof one === 'object' && one !== null && typeof one.sessionId === 'string' && (one.pid === undefined || typeof one.pid === 'number');
    };

    return Array.isArray(entries) && entries.every(valid) ? { entries } : { error: t('claude.agents.badShape.error') };
  } catch {
    return { error: t('claude.agents.notJson.error') };
  }
}
