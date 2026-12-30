import { HOLDER_STOPPED } from '@volant/domain/transitions/observation';
import { observeRunners } from '@volant/domain/harnesses/runner';
import { QUESTION_CARD } from '@volant/domain/list/group';
import { waitsOnLimit } from '@volant/domain/transitions/limit';
import { UNREAD_LIMIT } from '@volant/domain/model';
import type { LimitReading, Session } from '@volant/domain/model';
import type { IdentityChange, ObservedSession, Observations, HarnessEvent, SessionRunner } from '@volant/domain/contract/harness';
import type { RepeatedWarnings } from '@volant/domain/contract/log';
import { markerPass } from '../hooks/install.js';
import { rateLimited, readTranscriptLimit } from '../usage/limit.js';
import type { ClaudeTranscripts } from '../transcript/file.js';
import { heldOf, isHeld, isStructured } from './record.js';

/** The launch an observation was read under, so the flow applies it only while the session still runs under it. */
function launchOf(session: Session): { launchId?: string } {
  return session.launchId == null ? {} : { launchId: session.launchId };
}

/** How long after a turn end each marker read still reads the transcript for a limit written after the turn's Stop. */
export const LIMIT_READ_MS = 120_000;

/** The ports reading Claude sessions' state, hook markers, transcript limits and the holder's loss use. */
export interface ClaudeSignalPorts {
  /** The started sessions, and those of them still active, of every harness, and one session as stored now. */
  started(): Session[];
  active(): Session[];
  session(id: string): Session | null;
  /** The Code Mode runner's reads and markers. */
  held: Pick<SessionRunner, 'markers' | 'observe'>;
  /** Warns once of a read that keeps failing, and says when it works again. */
  repeated: RepeatedWarnings;
  /** Claude's transcripts. */
  transcripts: Pick<ClaudeTranscripts, 'file'>;
  /** Reads every session's state again; only it can decide a session whose process may have ended or taken a new ID. */
  readRoster(): Promise<void>;
  /** Calls `listener` when no terminal holder holds the lock any more, as a lookup before a start finds. */
  onHolderGone(listener: () => void): void;
  /** The held session's screen, with when a terminal attached to it last typed a key, which the server's own typing never sets; null when the holder cannot tell. */
  screen(sessionId: string): Promise<{ data: string; cols: number; rows: number; keyAt: number | null } | null>;
  send(event: Extract<HarnessEvent, { type: 'state-observed' | 'limit-found' | 'session-ended' }>): void;
  now(): number;
  log(line: string): void;
}

/**
 * Reads Claude's sessions and turns its own signals into flow events: hook markers into states, the transcript's limit line into the
 * limit a turn ended at, and a gone terminal holder into the end of the sessions it held.
 */
export class ClaudeSignals {
  /** The marker time last checked per ended session, so each marker an ended session writes reads the roster once. */
  readonly #markerSeen = new Map<string, number>();
  /** The transcript size last read for a limit, per session, so an unchanged transcript is not read again. */
  readonly #limitReads = new Map<string, string>();
  /** The turn ends read for a limit since the server started, by session, launch and turn end time. */
  readonly #limitTurns = new Set<string>();

  /** The permission mode each terminal session's marker last said, with its launch: a session's next launch may start in another. */
  readonly #modes = new Map<string, { launch: string | null; mode: string }>();

  constructor(private readonly ports: ClaudeSignalPorts) {
    ports.onHolderGone(() => this.#holderGone());
  }

  /** The permission mode a terminal session's launch is in, as its hooks last said; null while none did. */
  permissionMode(session: Session): string | null {
    const known = this.#modes.get(session.id);

    return known !== undefined && known.launch === (session.launchId ?? null) ? known.mode : null;
  }

  /** Sends the state of each live session whose marker shows another state. */
  read(): void {
    markerPass(() => this.#read());
  }

  #read(): void {
    const started = this.ports.started().filter(claude);
    const markers = this.ports.held.markers(started.filter(isHeld));

    for (const session of started) {
      const mode = session.nativeSessionId === null ? undefined : markers.get(session.nativeSessionId)?.permissionMode;

      if (mode !== undefined) {
        this.#modes.set(session.id, { launch: session.launchId ?? null, mode });
      }
    }

    // A new marker from an ended session can mean a client outside Volant Code resumed it; only the roster can revive it.
    const changed = started.filter((session) => {
      const at = session.state === 'ended' && session.nativeSessionId !== null ? markers.get(session.nativeSessionId)?.at : undefined;

      if (at === undefined || this.#markerSeen.get(session.nativeSessionId!) === at) {
        return false;
      }

      this.#markerSeen.set(session.nativeSessionId!, at);

      return true;
    });

    if (changed.length > 0) {
      void this.ports.readRoster();
    }

    // Only a held session's transcript is read: one an earlier server did not hold takes nothing from the flow.
    // A session in a switch takes nothing from its old leg's markers or transcript; the switch decides it.
    for (const session of this.ports.active().filter((one) => claude(one) && isHeld(one) && heldOf(one)?.switching === undefined)) {
      const observed = session.nativeSessionId === null ? null : (markers.get(session.nativeSessionId)?.observed ?? null);

      // A turn that ended waiting on a question card's answer reads idle from its marker until its next turn.
      const card = observed?.state === 'idle' && observed.detail === null && session.state === 'idle' && session.stateDetail === QUESTION_CARD;

      if (observed !== null && !card && session.state !== 'starting' && (observed.state !== session.state || observed.detail !== session.stateDetail)) {
        const limit = observed.state === 'idle' ? this.#transcriptLimit(session, true) : rateLimited(observed) ? (this.#transcriptLimit(session, true) ?? UNREAD_LIMIT) : null;

        this.ports.send({ type: 'state-observed', sessionId: session.id, ...observed, ...(limit === null ? {} : { limit }), ...launchOf(session) });
      } else if (session.state === 'idle' || session.state === 'failed') {
        // Each turn end is read at least once after a server start, so a limit a stopped server had not read yet is found.
        const turn = `${session.id} ${session.launchId ?? ''} ${session.stateAt}`;

        if (this.ports.now() - session.stateAt < LIMIT_READ_MS || !this.#limitTurns.has(turn)) {
          this.#limitTurns.add(turn);
          this.#limitAfterTurn(session);
        }
      }
    }
  }

  /**
   * Reads the given Claude sessions' held ones from the terminal holder's list; any other has ended, since nothing runs it. A turn end the read
   * finds carries the limit its transcript shows, as a marker's does, and a held session that waits on its usage limit carries when a terminal
   * attached to it last typed a key.
   */
  async observe(sessions: Session[]): Promise<Observations> {
    const held = sessions.filter(isHeld);
    // Only a resume through the holder revives an ended held session, so ended ones need no holder read.
    const holderRead = held.some((session) => session.state !== 'ended');
    const read = await observeRunners([{ name: 'Code Mode', runner: this.ports.held, sessions: holderRead ? held : [] }], this.ports.repeated);
    const typedAt: Record<string, number | null> = {};

    for (const session of held.filter(waitsOnLimit)) {
      // Nobody types into a structured leg: the page's messages go through the server's own lane (§9).
      const at = isStructured(session) ? null : await this.#typedAt(session);

      if (at !== undefined) {
        typedAt[session.id] = at;
      }
    }

    return {
      ...read,
      sessions: read.sessions.map((entry) => this.#withLimit(entry)),
      identities: read.identities.map((change) => this.#identityLimit(change)),
      unobserved: [...read.unobserved, ...(holderRead ? [] : held.map((session) => session.id))], typedAt };
  }

  /** A held session's new ID whose turn ended at a limit, with the limit the new ID's transcript shows, or none read. */
  #identityLimit(change: IdentityChange): IdentityChange {
    const session = this.ports.session(change.sessionId);

    if (!rateLimited(change) || change.limit !== undefined || session === null) {
      return change;
    }

    return { ...change, limit: this.#transcriptLimit({ ...session, nativeSessionId: change.nativeSessionId }, true) ?? UNREAD_LIMIT };
  }

  /**
   * A read's entry that ends a session's turn, with the limit its transcript shows, so a turn end the read decides first is settled with it as a
   * marker's would be.
   */
  #withLimit(entry: ObservedSession): ObservedSession {
    const session = this.ports.session(entry.sessionId);
    const ends = entry.state === 'idle' || rateLimited(entry);

    if (entry.limit !== undefined || !ends || session === null || (session.state === entry.state && session.stateDetail === entry.detail)) {
      return entry;
    }

    const limit = rateLimited(entry) ? (this.#transcriptLimit(session, true) ?? UNREAD_LIMIT) : this.#transcriptLimit(session, true);

    return limit === null ? entry : { ...entry, limit };
  }

  /** When a terminal attached to the held session last typed a key: null for never, undefined when the holder cannot tell. */
  async #typedAt(session: Session): Promise<number | null | undefined> {
    try {
      const screen = await this.ports.screen(session.id);

      return screen === null ? undefined : screen.keyAt;
    } catch {
      return undefined;
    }
  }

  /** The limit the session's transcript shows its current turn ended at, or null. Unless `always`, an unchanged transcript is not read again. */
  #transcriptLimit(session: Session, always: boolean): LimitReading | null {
    if (session.nativeSessionId === null) {
      return null;
    }

    const file = this.ports.transcripts.file(session.cwd, session.nativeSessionId);

    if (file === null) {
      return null;
    }

    const key = `${file.path} ${file.size()}`;

    if (!always && this.#limitReads.get(session.id) === key) {
      return null;
    }

    this.#limitReads.set(session.id, key);

    return readTranscriptLimit(file, this.ports.now());
  }

  /** A limit line written after a turn end's marker, such as Claude Code's own wait just after its Stop, or a new reset time. */
  #limitAfterTurn(session: Session): void {
    const reading = this.#transcriptLimit(session, false);
    const known = session.rateLimit;

    if (reading !== null && (known == null || known.cli !== reading.cli || known.resetsAt !== reading.resetsAt || known.kind !== reading.kind)) {
      this.ports.send({ type: 'limit-found', sessionId: session.id, limit: reading, ...launchOf(session) });
    }
  }

  /**
   * No holder holds the lock, so the held sessions the last one held have ended. Found here, before a start replaces it, as well as at a
   * roster read; a session still starting is settled by its own start check.
   */
  #holderGone(): void {
    for (const session of this.ports.active()) {
      if (isHeld(session) && session.state !== 'starting') {
        this.ports.log(`session ${session.id} ended: the terminal host stopped`);
        this.ports.send({ type: 'session-ended', sessionId: session.id, cause: HOLDER_STOPPED, ...launchOf(session) });
      }
    }
  }
}

/** Whether the session is Claude's, by the ID the server registers Claude under. */
function claude(session: Session): boolean {
  return session.harness === 'claude';
}
