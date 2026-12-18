import type { HarnessRecord, Session, SessionMode } from '@volant/domain/model';
import { SESSION_MODES } from '@volant/shared/sessionMode';

/**
 * A switch of the session's mode in progress (§10.2): from launch `from` to launch `next` in mode `to`; `phase` `ending` until `from` has
 * exited, then `starting`; `tree`: `from`'s process tree when the switch began, which the leftovers check after its end reads.
 */
export interface Switching {
  permissionMode?: string | undefined;
  to: SessionMode;
  from: string;
  next: string;
  phase: 'ending' | 'starting';
  tree: Array<{ pid: number; created: string }>;
}

/**
 * Claude's record of a session it holds in the terminal holder: whether it runs in Code Mode, as `harnesses.claude.codeMode` said at its start (its
 * resumes keep it, unless Claude reported that it left Code Mode), the mode it runs in, and a switch in progress.
 */
export interface HeldRecord {
  codeMode: boolean;
  mode: SessionMode;
  switching?: Switching;
}

const VERSION = 2;

/** The record a held session is stored with. */
export function heldRecord(codeMode: boolean, mode: SessionMode = 'terminal', switching?: Switching): HarnessRecord {
  return { version: VERSION, data: { codeMode, mode, ...(switching === undefined ? {} : { switching }) } satisfies HeldRecord };
}

/** The record with `patch` applied. */
export function withRecord(record: HeldRecord, patch: Partial<Omit<HeldRecord, 'switching'>> & { switching?: Switching | undefined }): HarnessRecord {
  const next = { ...record, ...patch };

  return heldRecord(next.codeMode, next.mode, 'switching' in patch && patch.switching === undefined ? undefined : next.switching);
}

function switchingOf(value: unknown): Switching | undefined {
  const s = value as Partial<Switching> | undefined;

  return typeof s === 'object' && s !== null && SESSION_MODES.includes(s.to as SessionMode) && typeof s.from === 'string' && typeof s.next === 'string' && (s.phase === 'ending' || s.phase === 'starting') && Array.isArray(s.tree)
    ? { to: s.to as SessionMode, from: s.from, next: s.next, phase: s.phase, tree: s.tree, ...(typeof s.permissionMode === 'string' ? { permissionMode: s.permissionMode } : {}) }
    : undefined;
}

/**
 * The session's held record; null for another harness's session, one Volant Code did not hold, as an earlier server's, or a record of another
 * version. A version 1 record, from before structured mode, runs in the terminal.
 */
export function heldOf(session: Pick<Session, 'harness' | 'harnessRecord'>): HeldRecord | null {
  const record = session.harness === 'claude' ? session.harnessRecord : null;
  const data = (record?.version === VERSION || record?.version === 1 ? record.data : null) as Partial<HeldRecord> | null;

  if (typeof data !== 'object' || data === null || typeof data.codeMode !== 'boolean') {
    return null;
  }

  const mode = record!.version === 1 ? 'terminal' : SESSION_MODES.find((one) => one === data.mode);

  if (mode === undefined) {
    return null;
  }

  const switching = switchingOf(data.switching);

  return { codeMode: data.codeMode, mode, ...(switching === undefined ? {} : { switching }) };
}

/** Whether the session runs structured: held, and its record's mode is `structured`. */
export function isStructured(session: Pick<Session, 'harness' | 'harnessRecord'>): boolean {
  return heldOf(session)?.mode === 'structured';
}

/** Whether Volant Code holds the session in the terminal holder. */
export function isHeld(session: Pick<Session, 'harness' | 'harnessRecord'>): boolean {
  return heldOf(session) !== null;
}
