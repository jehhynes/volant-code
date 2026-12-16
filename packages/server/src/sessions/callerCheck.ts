import type { HarnessKind } from '@volant/domain/contract/harness';
import type { Registry } from '@volant/shared/registry';
import type { SessionQueries } from '../db/sessions.js';
import type { CredentialQueries } from '../db/credentials.js';
import { sessionOpsOf } from './sessionOps.js';

/** What the caller check reads. */
export interface CallerCheckDeps {
  sessions: Pick<SessionQueries, 'session'>;
  harnesses: Pick<Registry<Pick<HarnessKind, 'session'>>, 'get'>;
  credentials: Pick<CredentialQueries, 'owner'>;
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** How a refusal names what the caller ran: a report, or a session command. */
export interface CallerWords {
  /** `This ${noun} carries…`. */
  noun: string;
  /** `…so the ${noun} was not ${done}`. */
  done: string;
  /** `…then ${again}`. */
  again: string;
  /** What a caller with another session's credential does instead. */
  own: string;
}

export const REPORT_WORDS: CallerWords = { noun: 'report', done: 'recorded', again: 'report again', own: 'Report only for your own session, with the session ID in your instructions.' };

export const COMMAND_WORDS: CallerWords = { noun: 'command', done: 'run', again: 'run it again', own: 'Run session commands only as your own session, with the session ID in your instructions.' };

/**
 * Why the caller holding `credential`, with the variables `environment` holds, may not act as `sessionId`: it must carry the session's current
 * credential, under the session's current launch, while the session has not ended, and pass its harness's check. A harness check that asks for a
 * read gets it once, until `until`, and is asked again. Null for an unknown session, which its caller refuses in its own words.
 */
export async function callerRefused(deps: CallerCheckDeps, words: CallerWords, sessionId: string, credential: string | null, environment: Readonly<Record<string, string>>, until: number): Promise<string | null> {
  const session = deps.sessions.session(sessionId);

  if (session === null) {
    return null;
  }

  const short = sessionId.slice(0, 8);
  const owner = credential === null ? null : deps.credentials.owner(credential);
  const not = `so the ${words.noun} was not ${words.done}`;

  if (credential === null) {
    return `This shell has no Volant Code credential for session ${short}, ${not}. Ask the operator to stop and resume the session from Volant Code, then ${words.again}; if another Codex window or terminal has this session open, close it first.`;
  }

  if (owner !== null && owner.sessionId !== sessionId) {
    return `This ${words.noun} carries another session's credential, so it was not ${words.done} for session ${short}. ${words.own}`;
  }

  if (owner?.pending === true) {
    return `Volant Code is still confirming this run of session ${short}, ${not}. Retry in a few seconds.`;
  }

  if (owner === null || owner.launchId !== session.launchId) {
    return `This ${words.noun}'s credential is not session ${short}'s current one, so it was not ${words.done}. Ask the operator to close any other window that has this session open, then stop and resume it from Volant Code.`;
  }

  if (session.state === 'ended') {
    return `Session ${short} has ended in Volant Code, ${not}. If you were just resumed, retry in a few seconds; otherwise ask the operator to resume the session.`;
  }

  const harness = sessionOpsOf(deps.harnesses, session).authorizeReport?.(environment) ?? null;
  const wait = until - deps.now();

  if (harness?.reread === undefined || wait <= 0) {
    return harness?.refused ?? null;
  }

  await Promise.race([harness.reread().catch(() => undefined), deps.sleep(wait)]);

  return callerRefused(deps, words, sessionId, credential, environment, -Infinity);
}
