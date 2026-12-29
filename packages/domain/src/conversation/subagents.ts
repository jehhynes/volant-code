// A session's harness-native subagents, as its harness's own files record them: what each is, and its conversation, read on demand and
// never stored. Pure: each harness reads its files into these shapes, and the page shows them read-only.

import { redactCredentials } from '../reports/credential.js';
import type { CarriedEntry } from './handoff.js';

/** What the harness observes of a subagent's work now: `running` only on positive evidence, `finished` on its record, else `unknown`. */
export type SubagentState = 'running' | 'finished' | 'unknown';

/** A subagent a session's agent started with its harness's own tool. */
export interface Subagent {
  /** The harness's own ID, checked against `isSubagentId`. */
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

/** An entry of a subagent's conversation, with when its harness's transcript recorded it, where the transcript says. */
export type SubagentEntry = CarriedEntry & { at?: number };

/**
 * A subagent's whole conversation as its harness holds it in memory: its entries so far, and `identity`, which changes whenever the harness
 * starts them over, as when its transcript was replaced or the harness dropped what it had read.
 */
export interface SubagentRead {
  subagent: Subagent;
  identity: string;
  entries: readonly SubagentEntry[];
}

/**
 * A subagent now and the part of its conversation the caller lacks: `entries` start at index `from` of the whole conversation, which replace
 * the caller's from there on (the last entry or tool calls the caller has may have changed); with `reset`, the caller's entries are dropped first.
 * `cursor` is what the next read names as `after`.
 */
export interface SubagentConversation {
  subagent: Subagent;
  cursor: string;
  from: number;
  reset: boolean;
  entries: SubagentEntry[];
}

/** A subagent ID a harness may give: letters, digits, `.`, `_` and `-`, at most 128, and never `.` or `..`. */
export function isSubagentId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(id) && id !== '.' && id !== '..';
}

/** The longest label or task, entry text and error a response carries, in characters. */
export const SUBAGENT_NAME_CHARS = 200;
export const SUBAGENT_ENTRY_CHARS = 16_000;
export const SUBAGENT_ERROR_CHARS = 500;
/** The most entries a first read carries; later reads carry what was added. */
export const SUBAGENT_FIRST_ENTRIES = 200;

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

const boundEntry = (entry: SubagentEntry): SubagentEntry => ({
  ...entry,
  text: clip(entry.text, SUBAGENT_ENTRY_CHARS),
  ...(entry.role === 'tool' && entry.error !== undefined ? { error: clip(entry.error, SUBAGENT_ERROR_CHARS) } : {}),
});

/**
 * The part of `read` a caller whose last cursor was `after` lacks, while the identity holds: from its last entry on, which may have grown, or from the
 * first of the tool calls it ends with, any of which may have failed since;
 * else the newest `SUBAGENT_FIRST_ENTRIES`, with `reset`. Each entry is clipped and redacted.
 */
export function entriesAfter(read: SubagentRead, after: string | null): SubagentConversation {
  const total = read.entries.length;
  const cut = after?.lastIndexOf(':') ?? -1;
  const had = cut < 0 || after!.slice(0, cut) !== read.identity ? null : Number(after!.slice(cut + 1));
  const continues = had !== null && Number.isInteger(had) && had >= 0 && had <= total;
  let from = continues ? Math.max(0, had - 1) : Math.max(0, total - SUBAGENT_FIRST_ENTRIES);

  while (continues && from > 0 && read.entries[from]?.role === 'tool' && read.entries[from - 1]!.role === 'tool') from--;

  return { subagent: boundSubagent(read.subagent), cursor: `${read.identity}:${total}`, from, reset: !continues, entries: read.entries.slice(from).map(boundEntry) };
}
