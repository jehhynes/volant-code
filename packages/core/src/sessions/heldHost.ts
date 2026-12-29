import { t } from '@volant/shared/language/serverTexts';
import type { StopFailure, SessionTarget } from '@volant/domain/contract/harness';

/** A program the terminal holder lists, as far as held sessions' mechanics read it. */
export interface HeldEntry {
  session: string;
  exitedAt: number | null;
  clients: number;
  lastInputAt: number | null;
  lastOutputAt: number | null;
}

/** The terminal holder, as far as held sessions' mechanics use it: the holder package's `HolderAccess` is one. */
export interface HeldHost {
  list(): Promise<HeldEntry[]>;
  /** Ends the session's program; with `launch`, only while its owner names that launch. */
  kill(session: string, launch?: string): Promise<unknown>;
}

/** The running holder, as the server finds it (the holder package's `HolderLookup`); `gone`: no holder runs, so every held session ended. */
export type HeldLookup = { holder: HeldHost } | { gone: true } | { error: string };

/**
 * Ends a held session's process tree in the holder; a session the holder does not hold has ended already. With `launchId`, the holder ends it only
 * while it runs under that launch, so a late stop never ends a later launch's process. A program the holder runs under another launch fails the
 * stop, since the session must not settle as stopped while it runs.
 */
export async function stopHeld(lookup: HeldLookup, target: Pick<SessionTarget, 'sessionId' | 'launchId'>): Promise<StopFailure | null> {
  if ('gone' in lookup) {
    return null;
  }

  if ('error' in lookup) {
    return lookup;
  }

  try {
    await lookup.holder.kill(target.sessionId, target.launchId ?? undefined);

    return null;
  } catch (error) {
    const message = (error as Error).message;

    // The terminal host's own words, which are English whatever the server's language.
    if (message === `No session ${target.sessionId} is held under launch ${target.launchId}.`) {
      return otherLaunch(lookup.holder, target);
    }

    return message === `No session ${target.sessionId} is held.` ? null : { error: message };
  }
}

/** Fails a stop while the holder runs the session's program under another launch than the stop's; nothing runs once it has exited. */
async function otherLaunch(holder: HeldHost, target: Pick<SessionTarget, 'sessionId' | 'launchId'>): Promise<StopFailure | null> {
  try {
    const runs = (await holder.list()).some((entry) => entry.session === target.sessionId && entry.exitedAt === null);

    return runs ? { error: t('harness.otherLaunch.error', { id: target.sessionId, launch: String(target.launchId) }) } : null;
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** The terminals attached to the held session and its last input and output; none when the holder does not hold it live. */
export async function heldActivity(lookup: HeldLookup, sessionId: string): Promise<{ clients: number; lastInputAt: number | null; lastOutputAt: number | null } | { error: string }> {
  if ('gone' in lookup) {
    return { clients: 0, lastInputAt: null, lastOutputAt: null };
  }

  if ('error' in lookup) {
    return lookup;
  }

  try {
    const entry = (await lookup.holder.list()).find((one) => one.session === sessionId && one.exitedAt === null);

    return { clients: entry?.clients ?? 0, lastInputAt: entry?.lastInputAt ?? null, lastOutputAt: entry?.lastOutputAt ?? null };
  } catch (error) {
    return { error: (error as Error).message };
  }
}
