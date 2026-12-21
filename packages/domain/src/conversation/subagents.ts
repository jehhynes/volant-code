// A session's harness-native subagents, as its harness's own files record them: what each is, and its conversation, read on demand and
// never stored. Pure: each harness reads its files into these shapes, the server bounds them, and the page shows them read-only.

import { redactCredentials } from '../reports/credential.js';
import type { CarriedEntry } from './handoff.js';

/** What the harness observes of a subagent's work now: `running` only on positive evidence, `finished` on its record, else `unknown`. */
export type SubagentState = 'running' | 'finished' | 'unknown';

/** A subagent a session's agent started with its harness's own tool. */
export interface Subagent {
  /** The harness's own ID, checked against `SUBAGENT_ID`. */
  id: string;
  /** Its harness's name for it, such as `Explore agent` or a Codex thread's nickname and role. */
  label: string;
  /** What it was asked to do, as its harness names it, such as Claude's description or a Codex thread's path. */
  task: string | null;
  /** The listed subagent that started it; null for the session's own agent. */
  parent: string | null;
  startedAt: number | null;
  state: SubagentState;
}

/** One subagent now, and its conversation unless it still matches the revision the caller has. */
export interface SubagentConversation {
  subagent: Subagent;
  /** Its conversation's content revision: its own files' sizes and modification times. */
  revision: string;
  /** Its messages, replies and tool calls, oldest first; absent when the caller's revision is current. */
  entries?: CarriedEntry[];
  /** How many earlier entries the bounds left out. */
  omitted?: number;
}

/** A subagent ID a harness may give: letters, digits, `.`, `_` and `-`, at most 128, and never `.` or `..`. */
export function isSubagentId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(id) && id !== '.' && id !== '..';
}

/** The longest label or task, entry text and error a response carries, in characters. */
export const SUBAGENT_NAME_CHARS = 200;
export const SUBAGENT_ENTRY_CHARS = 16_000;
export const SUBAGENT_ERROR_CHARS = 500;
/** The most subagents a list carries, and the most entries a conversation carries. */
export const SUBAGENTS_MAX = 500;
export const SUBAGENT_ENTRIES_MAX = 400;
/** The most characters of entry text a conversation response carries, about 1 MB of JSON. */
export const SUBAGENT_TEXT_BUDGET = 1_000_000;

const CLIPPED = ' … [clipped]';

/** A text at most `limit` characters, with no report credential; a longer one cut with a marker. */
export function clip(text: string, limit: number): string {
  const clean = redactCredentials(text);

  return clean.length <= limit ? clean : `${clean.slice(0, limit - CLIPPED.length)}${CLIPPED}`;
}

/** A subagent with its display strings bounded and redacted. */
export function boundSubagent(subagent: Subagent): Subagent {
  return { ...subagent, label: clip(subagent.label, SUBAGENT_NAME_CHARS), task: subagent.task === null ? null : clip(subagent.task, SUBAGENT_NAME_CHARS) };
}

/** A list bounded to `SUBAGENTS_MAX`, the newest kept, and how many were left out. */
export function boundList(subagents: readonly Subagent[]): { subagents: Subagent[]; omitted: number } {
  const kept = subagents.slice(-SUBAGENTS_MAX).map(boundSubagent);

  return { subagents: kept, omitted: subagents.length - kept.length };
}

/** Entries bounded: each text clipped, the newest `SUBAGENT_ENTRIES_MAX` kept, then the oldest dropped until the text fits the budget. */
export function boundEntries(entries: readonly CarriedEntry[]): { entries: CarriedEntry[]; omitted: number } {
  const clipped = entries.slice(-SUBAGENT_ENTRIES_MAX).map((entry): CarriedEntry => (entry.role === 'tool' ? { role: 'tool', text: clip(entry.text, SUBAGENT_ENTRY_CHARS), ...(entry.error === undefined ? {} : { error: clip(entry.error, SUBAGENT_ERROR_CHARS) }) } : { role: entry.role, text: clip(entry.text, SUBAGENT_ENTRY_CHARS) }));
  let size = clipped.reduce((sum, entry) => sum + entry.text.length + (entry.role === 'tool' ? (entry.error?.length ?? 0) : 0), 0);
  let start = 0;

  while (size > SUBAGENT_TEXT_BUDGET && start < clipped.length - 1) {
    const dropped = clipped[start]!;

    size -= dropped.text.length + (dropped.role === 'tool' ? (dropped.error?.length ?? 0) : 0);
    start++;
  }

  return { entries: clipped.slice(start), omitted: entries.length - clipped.length + start };
}

/** A revision of files from their sizes and modification times; a missing file counts as `-`. */
export function revisionOf(stats: ReadonlyArray<{ size: number; mtimeMs: number } | null>): string {
  return stats.map((one) => (one === null ? '-' : `${one.size}:${Math.trunc(one.mtimeMs)}`)).join('|');
}
