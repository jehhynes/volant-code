// A handoff to another harness: reads the work item's sessions through their harnesses' exporters, sizes the conversation against each
// harness and model it may continue on, and continues it: writes the file, then stops the session and starts the new one through the flow.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { handoffsDir } from '@volant/core/folders/paths';
import { carriedCount, fitText, fits, handoffFile, handoffPrompt, readBudget, tokensOf } from '@volant/domain/conversation/handoff';
import type { CarriedSession, HandoffFile } from '@volant/domain/conversation/handoff';
import type { HarnessKind } from '@volant/domain/contract/harness';
import { inTurn, launchedId, pickable, TURN_LOCK } from '@volant/domain/harnesses/models';
import { backgroundCounts } from '@volant/domain/list/group';
import { shownName } from '@volant/domain/conversation/sender';
import type { Session, SessionMode } from '@volant/domain/model';
import type { Carried } from '@volant/domain/transitions/workItemCommands';
import type { Registry } from '@volant/shared/registry';
import type { HandoffPreview, HandoffStop, HandoffTarget } from '@volant/shared/routes/handoffRoutes';
import type { InstalledHarness } from '../new-session/harnessList.js';

export interface HandoffDeps {
  /** The work item's sessions, oldest first. */
  sessionsFor(workItemId: number): Session[];
  harnesses: Pick<Registry<HarnessKind>, 'get'>;
  /** The harnesses a new session can start in, with their models. */
  installed(): Promise<InstalledHarness[]>;
  /**
   * Stops the work item's session and starts the new one with `prompt`, as the flow's New session in this work item… does with `carried`: the
   * session, or why not. `made` runs with the session in the transaction that makes it.
   */
  start(workItemId: number, prompt: string, harness: string, model: string, made: (sessionId: string) => void, carried: Carried, levels: HandoffLevels): Promise<{ sessionId: string } | { refused: string }>;
  /** The permission mode a session of the work item started in `harness` with no mode named takes; null where none is known. */
  permissionMode(workItemId: number, harness: string): string | null;
  /** The work item's artifact folder for a session in `cwd` (`sessions.artifactsFolder`); null while the setting is empty. */
  artifactsDir(cwd: string, workItemId: number): string | null;
  /** A session's conversation revision, which changes with each message, reply or dismissal it stores. */
  conversationRevision(sessionId: string): string;
  now(): number;
}

/** The effort, speed, mode and permission mode the new session starts with; each absent for the one it inherits. */
export type HandoffLevels = { effort?: string; speed?: string; mode?: SessionMode; permissionMode?: string };

/** What the work item carries: its sessions' entries, the size of all of them, how many messages they hold, and the session it continues from. */
interface Conversation {
  carried: CarriedSession[];
  tokens: number;
  messages: number;
  latest: Session;
}

/** A target with the window its model takes, before it is worded. */
type Sized = Omit<HandoffTarget, 'fits' | 'text' | 'readTokens'> & { window: number | null };

const NOTHING = 'The work item has no session to continue from.';

/** The operator's note in tokens, which the new session reads first with the file. */
const noteTokens = (note: string | null): number => (note === null || note.trim() === '' ? 0 : tokensOf(note.trim()));
/** The file's part read first for a window, less what the note takes of it. */
const budgetFor = (window: number, note: number): number => Math.max(0, readBudget(window) - note);
/** Why a handoff sent without the preview it stops by is refused. */
export const UNSHOWN = 'Show what this handoff stops first, then send again.';
export const CHANGED = 'The conversation or its sessions changed since this handoff was shown. Check them, then send again.';

/**
 * Why the work item's sessions cannot be handed off now: a session in a turn, whose work the handoff would end (`inTurn`); an ended session, an
 * idle one and one whose background work alone runs may stop.
 */
function busy(sessions: readonly Session[]): string | null {
  return sessions.some((one) => one.state !== 'ended' && inTurn(one.state, backgroundCounts(one) !== null)) ? TURN_LOCK : null;
}

/** The file name of a handoff written at `at`, such as `handoff-2026-12-11-1020.md`, and `handoff-2026-12-11-1020-2.md` for its second `copy`. */
function fileName(at: number, copy: number): string {
  return `handoff-${new Date(at).toISOString().slice(0, 16).replace('T', '-').replace(':', '')}${copy === 1 ? '' : `-${copy}`}.md`;
}

/** Writes `text` to a new file at `path`: false when a file is there already. */
async function createdWith(path: string, text: string): Promise<boolean> {
  try {
    await writeFile(path, text, { encoding: 'utf8', flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return false;
    }

    throw error;
  }
}

export class Handoffs {
  constructor(private readonly deps: HandoffDeps) {}

  /**
   * What the page was shown of the work item, as a key that changes when a session starts, ends, relaunches or changes state or background
   * work, a `/clear` or `/resume` makes a new copy, or a conversation stores a message or reply, as a turn that started and ended does.
   */
  #revision(workItemId: number): string {
    return this.deps
      .sessionsFor(workItemId)
      .map((one) => [one.id, one.launchId ?? '', one.state, one.stateDetail ?? '', one.nativeSessionId ?? '', one.retiredIds.length, this.deps.conversationRevision(one.id)].join(':'))
      .join(' ');
  }

  /** The sessions a handoff stops, as the composer names them, each with the background work it ends. */
  #stops(workItemId: number): HandoffStop[] {
    return this.deps
      .sessionsFor(workItemId)
      .filter((one) => one.state !== 'ended')
      .map((one) => ({ sessionId: one.id, name: shownName(one, this.deps.harnesses.get(one.harness)?.label ?? one.harness), background: backgroundCounts(one) }));
  }

  /**
   * The work item's sessions as the file carries them, each read by its own harness. Why not when it has none, or when the latest session that
   * started cannot be read; an earlier one that cannot be read is carried with why.
   */
  async #conversation(workItemId: number): Promise<Conversation | { refused: string }> {
    const sessions = this.deps.sessionsFor(workItemId);
    const latest = sessions.at(-1);
    const current = [...sessions].reverse().find((one) => one.nativeSessionId !== null);

    if (latest === undefined || current === undefined) {
      return { refused: NOTHING };
    }

    const carried: CarriedSession[] = [];

    // Oldest first by start, as the file reads, whichever session is current.
    for (const session of [...sessions].sort((a, b) => a.startedAt - b.startedAt)) {
      const kind = this.deps.harnesses.get(session.harness);
      const read = kind === undefined ? { error: `${session.harness} is not a registered harness.` } : await kind.exportConversation(session);

      if (session === current && !Array.isArray(read)) {
        return { refused: `The messages of the ${kind?.label ?? session.harness} session could not be read: ${read.error}` };
      }

      carried.push({ harness: kind?.label ?? session.harness, startedAt: session.startedAt, carried: read });
    }

    return { carried, tokens: tokensOf(handoffFile(carried, Infinity).markdown), messages: carriedCount(carried), latest };
  }

  /**
   * Each installed harness but the latest session's, with each model its selector lists (`pickable`), by the listed IDs the chip shows and
   * sends, the one Settings names first, and the window each model takes; none for a harness whose list detection has not read.
   */
  async #targets(latest: Session): Promise<Sized[]> {
    const installed = (await this.deps.installed()).filter((one) => one.id !== latest.harness);
    const targets = installed.flatMap(({ id, kind, list, defaults }) => {
      const models = pickable(list?.models ?? []);
      const configured = defaults.model === undefined ? null : launchedId(defaults.model, list?.models ?? []);
      const ordered = [...models.filter((one) => one.id === configured), ...models.filter((one) => one.id !== configured)];

      return ordered.map((model) => ({ id: `${id} ${model.id}`, harness: id, harnessLabel: kind.label, model: model.id, modelLabel: model.label, kind }));
    });
    const windows = await Promise.all(targets.map((one) => one.kind.contextWindow(one.model)));

    return targets.map(({ kind: _kind, ...one }, index) => ({ ...one, window: windows[index]! }));
  }

  /**
   * What a handoff would carry from the work item and where it fits, with `note` counted in the part the new session reads
   * first; the first target that fits is chosen. Each target harness's permission mode is the one a handoff that names none starts in.
   */
  async preview(workItemId: number, note: string | null = null): Promise<HandoffPreview | { refused: string }> {
    const revision = this.#revision(workItemId);
    const stops = this.#stops(workItemId);
    const conversation = await this.#conversation(workItemId);

    if ('refused' in conversation) {
      return conversation;
    }

    const extra = noteTokens(note);
    // Targets whose windows take the same budget share a file.
    const files = new Map<number, HandoffFile>();
    const fileFor = (window: number | null) => {
      const budget = window === null ? null : budgetFor(window, extra);

      return budget === null ? null : (files.get(budget) ?? files.set(budget, handoffFile(conversation.carried, budget)).get(budget)!);
    };
    const targets = (await this.#targets(conversation.latest)).map(({ window, ...one }): HandoffTarget => {
      const readTokens = (fileFor(window)?.readTokens ?? conversation.tokens) + extra;

      return { ...one, readTokens, fits: fits(readTokens, window), text: fitText(conversation.tokens, readTokens, one.harnessLabel, one.modelLabel, window, extra) };
    });

    const permissionModes = Object.fromEntries([...new Set(targets.map((one) => one.harness))].flatMap((harness) => {
      const mode = this.deps.permissionMode(workItemId, harness);

      return mode === null ? [] : [[harness, mode]];
    }));

    // Read before the transcripts: a change while they were read leaves a revision a handoff from this preview is refused under.
    return { messages: conversation.messages, tokens: conversation.tokens, targets, chosen: (targets.find((one) => one.fits) ?? targets[0])?.id ?? null, permissionModes, revision, stops };
  }

  /**
   * Continues the work item on `harness` with `model`, from what the page was shown (`revision`, from the preview): refuses a work item that
   * changed since, one with a turn running, a target not offered now, or one the part read first does not fit; writes the file, its part read first sized for the target's window, to its artifact folder; checks the revision again with no wait
   * before the flow stops every session it named; then starts the new one, whose first message reads the file and adds `note`. The session, or
   * why not.
   */
  async continue(workItemId: number, harness: string, model: string, note: string | null, made: (sessionId: string) => void, levels: HandoffLevels = {}, revision?: string): Promise<{ sessionId: string } | { refused: string }> {
    // A handoff stops only what its preview showed: with none read, nothing was shown.
    if (revision === undefined) {
      return { refused: UNSHOWN };
    }

    const shown = revision;
    const refused = (this.#revision(workItemId) !== shown ? CHANGED : null) ?? busy(this.deps.sessionsFor(workItemId));

    if (refused !== null) {
      return { refused };
    }

    const conversation = await this.#conversation(workItemId);

    if ('refused' in conversation) {
      return conversation;
    }

    // The target is checked against the harnesses offered now; its levels and permission mode are checked by the start, before it stops anything.
    const target = (await this.#targets(conversation.latest)).find((one) => one.harness === harness && one.model === model);

    if (target === undefined) {
      return { refused: 'Choose a model and harness this work item may continue on.' };
    }

    // The note is read first too, so it takes from the file's part read first and counts in the final fit check.
    const extra = noteTokens(note);
    const file = target.window === null ? null : handoffFile(conversation.carried, budgetFor(target.window, extra));

    if (file === null || !fits(file.readTokens + extra, target.window)) {
      return { refused: fitText(conversation.tokens, (file?.readTokens ?? conversation.tokens) + extra, target.harnessLabel, target.modelLabel, target.window, extra) };
    }

    // In the artifact folder when the operator set one, else in a folder of the session's own that ignores itself in git, so no repository
    // needs a .gitignore entry for it.
    const folder = this.deps.artifactsDir(conversation.latest.cwd, workItemId) ?? handoffsDir(conversation.latest.cwd, workItemId);
    let path = join(folder, fileName(this.deps.now(), 1));

    try {
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, '.gitignore'), '*\n', { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error;
      });

      // A file already written, by a handoff in the same minute, is kept: the session that file's prompt names reads it.
      for (let copy = 2; !(await createdWith(path, file.markdown)); copy++) {
        path = join(folder, fileName(this.deps.now(), copy));
      }
    } catch (error) {
      return { refused: `The conversation could not be written to ${path}: ${(error as Error).message}` };
    }

    // A session started, a turn run or a message stored while the sessions were read would be stopped without being carried. Checked with no
    // wait before the flow stops the sessions; one that starts during that stop refuses the new session.
    if (this.#revision(workItemId) !== shown) {
      return { refused: CHANGED };
    }

    return this.deps.start(workItemId, handoffPrompt(path, file.readThrough, note), harness, model, made, { label: target.harnessLabel, messages: conversation.messages, tokens: conversation.tokens }, levels);
  }
}
