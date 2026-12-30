import type { Immediacy, LimitReading, HarnessRecord, Session, SessionKind, SessionMode, SessionState, Severity, PermissionMode, Harness } from '../model.js';
import type { Field } from '@volant/shared/settings/field';
import type { ConversationHarness } from './conversation.js';
import type { LogLevel, RepeatedWarnings } from './log.js';
import type { HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessModels } from '@volant/shared/models';
import type { TerminalColorMap } from '@volant/shared/routes/sessionInputRoutes';
import type { HarnessSettings } from '@volant/shared/routes/settingsRoutes';
import type { FocusPage } from './source.js';
import type { CarriedEntry } from '../conversation/handoff.js';
import type { Subagent, SubagentConversation } from '../conversation/subagents.js';

/**
 * What a harness chooses for a new session before it starts: stored with the session and sent with its start, so a server restarted during the
 * start finds it. `harnessRecord` is the harness's own record of how it runs the session, which only the harness reads.
 */
export interface SessionLaunch {
  nativeSessionId?: string;
  launchId?: string;
  harnessRecord?: HarnessRecord;
}

/** What a harness's sessions are told beyond the shared conversation rules. */
export interface HarnessInstructions {
  /** Its line in the conversation rules, after the state rule; null for none. */
  view: string | null;
}

/** A harness's own settings: the value of each field it declares (`HarnessSettings.fields`), by the field's key. */
export type HarnessValues = Readonly<Record<string, unknown>>;

/** How a session's terminal looks and is reached, which the page and the server use without running harness code. */
export interface TerminalDescriptor {
  lightColors: TerminalColorMap;
  /**
   * The terminal is the session's own process, which the terminal holder holds under its Volant Code session ID: the page's Resume
   * resumes it when it has ended, and its tooltips and History name `mode`, such as `Code Mode`, or no mode; absent when its terminal is its CLI's own.
   */
  session?: { mode: string | null };
}

/** What a waiting session waits on: a prompt before it starts, a permission prompt or the operator's answer. */
export type WaitKind = 'start-prompt' | 'permission' | 'question';

/**
 * A prompt the session waits on in its terminal, which the page reads from its screen and answers key by key, or the operator answers
 * in the terminal.
 */
export interface TerminalPrompt {
  shape: 'terminal-prompt';
  /** The page's card heading, such as "Claude asks for permission". */
  title: string;
  /** Who asks what, naming the session's mode, for the row's tooltip. */
  asks: string;
}

/**
 * What a session waits on the operator to answer, from its stored state; questions and approvals a harness asks through its own protocol come
 * from its conversation adapter (`ConversationAdapter.requests`).
 */
export type PendingInteraction = TerminalPrompt;

/** The modes a harness's sessions run in. */
export type ModeSupport =
  /** Both at once on every session: structured drives it and the terminal is a second client. */
  | { run: 'together' }
  /** Both, one at a time per session; the operator switches. Its `settings.launch.mode` holds new sessions' mode. */
  | { run: 'switch' }
  /** Only this one. */
  | { run: 'only'; mode: SessionMode };

/** A session's modes as its view states them: one shape per kind of support, so no field combination is left for readers to decode. */
export type SessionModes =
  | { run: 'together' }
  | { run: 'only'; mode: SessionMode }
  /** `switchRefusal`: why the session cannot switch now; null when it can. */
  | { run: 'switch'; mode: SessionMode; switchRefusal: string | null };

/**
 * What the server shows and offers for a session that only its harness knows, from the stored session alone: rows, the read model, the console,
 * the conversation view and History read it instead of the harness's own fields.
 */
export interface HarnessSessionView {
  /** Its short ID as the page shows it. */
  displayId: string | null;
  /** Its console terminal, as its harness draws and reaches it; absent without one. */
  console?: TerminalDescriptor;
  /** A message sent to it once it has ended resumes it first. */
  messageResumes: boolean;
  /** What it waits on while `waiting`; null in any other state. */
  waitsOn: WaitKind | null;
  /** What it waits on the operator to answer now. */
  pending: readonly PendingInteraction[];
  /**
   * Volant Code holds it: it types into it, stops it in every active state and continues it after a usage limit, so
   * every send to it goes through `HeldSessions.reserve`. It has nothing to do with the terminal holder: a Codex app-server session is held too.
   */
  held: boolean;
  /** Why the page never sends it a message, such as one Volant Code never held; null when it takes messages. */
  noMessages: string | null;
  /** Why the page has no console for it; null when it has one. */
  noConsole: string | null;
  /** The modes it runs in; its `run` always equals its harness's `modes.run`, and `sessionViewOf` treats a mismatch as no harness. */
  modes: SessionModes;
  /**
   * Who continues it after a usage limit when its CLI waits for the reset itself (`LimitReading.cli`), as the row and History say it; null
   * when its CLI never waits.
   */
  limitContinues: string | null;
}

/** How the server runs a harness's program: the executable and the arguments before the program's own, run without a shell. */
export interface Launch {
  file: string;
  args: readonly string[];
  /** The program found, such as an npm shim that `file`, Node.js, runs; an absolute one's folder goes first on the PATH its runs get. */
  program: string;
}

/** A harness's program as a lookup found it: where, the file found, and how to run it. */
export interface ProgramFound {
  /** `override`: the operator's `harnesses.<id>.path`; `path`: on the server's PATH; `location`: one of the module's known install locations. */
  found: 'override' | 'path' | 'location';
  /** The file found, such as an npm shim that `launch` runs through Node.js. */
  path: string;
  launch: Launch;
}

/**
 * What a harness's program says of itself: its version, and whether it is signed in where a local status command answers, with the sign-in's
 * method only, such as "Claude subscription", never an account, organization or token.
 */
export interface Detection {
  version: string | null;
  /** Null when the harness has no local status command or it did not answer. */
  signedIn: boolean | null;
  method?: string;
}

/** How a harness's program is found, run and checked, and the commands the operator runs to install, update and sign in to it. */
export interface HarnessProgram {
  /** Its name, such as `Claude Code`. */
  name: string;
  /** Its command, looked up on the server's PATH. */
  command: string;
  /** Its known install locations on `platform`, in the order looked in: absolute paths, from the operator's home and the server's variables. */
  candidates(platform: string, env: Readonly<Record<string, string | undefined>>, home: string): string[];
  /** The oldest version tested to have every feature Volant Code relies on; an older one is Outdated. */
  minVersion?: string;
  install: { url: string; command?: string };
  update?: readonly string[];
  signIn?: readonly string[];
  /**
   * Its version and sign-in, read through `launch` with `exec` in the environment its sessions get under `values`, its settings, from the server's
   * `env`; an error when it does not answer a version it can read.
   */
  detect(launch: Launch, ports: { exec: Exec; env: Readonly<Record<string, string | undefined>>; values: HarnessValues }): Promise<Detection | { error: string }>;
}

/** What the server knows of a harness without running it: enough to check settings.json and draw its settings and sessions. */
export interface HarnessDeclaration extends Omit<HarnessDescriptor, 'id'> {
  settings: HarnessSettings;
  /** Whether a model name is one of its models, so triage in another harness runs that harness's model in Settings instead. */
  ownsModel(model: string): boolean;
  /** A session of it as the server shows it; it reads the stored session only. */
  view(session: Session): HarnessSessionView;
  /** The modes its sessions run in, which the server checks against its members at startup (`checkModes`). */
  modes: ModeSupport;
  /** The variables of its sessions' shells that the report command sends to the server, by which it tells the copy that ran it; none when it tells none. */
  environment?: readonly string[];
  /** Its program; the server finds it, from `harnesses.<id>.path` or its own lookup, and gives every run of it the launch it found (`HarnessPorts.launch`). */
  program: HarnessProgram;
  /** The model provider its own sign-in serves, such as `anthropic`; another company's models it serves through a configured endpoint are hidden by default. */
  ownProvider?: string;
  /** Why triage cannot run in it, for a harness without `oneShot`: settings refuse it as triage's harness, and triage and grouping by intent fail with it. */
  noTriage?(): string;
  /**
   * Removes the hook entries `installHooks` added for a Volant Code folder from its CLI's settings, for a server that stops for good and for
   * `server.js uninstall`, which has no running harness; logs what it removed, or why it left the file alone.
   */
  removeHooks?(folders: HookFolders, log: (line: string, level?: LogLevel) => void): void;
}

/** Where a harness's hooks are: the Volant Code folder their scripts are in, and the home folder and variables that place its CLI's settings. */
export type HookFolders = Pick<HarnessPorts<unknown>, 'volantFolder' | 'osHome' | 'env'>;

/**
 * What a session's harness needs to stop it, which travels in the stop action because Delete removes the session's row before the stop runs.
 * Only the harness's own `stop` reads `data`.
 */
export interface StopTarget {
  sessionId: string;
  /** The registered harness's ID. */
  harness: string;
  shortId: string | null;
  /** The launch the stop was run under, which its writes to the session check again; set by the server. */
  launchId?: string | null;
  /** How the harness runs the session, in its own form; absent for its default. */
  data?: unknown;
}

/**
 * The terminal the web page's Console shows for a session, held in the terminal holder under its own ID, `id`: the session's own
 * process, which ends with the session and starts again only when it resumes, or a second client of the session, which ends without it. A client
 * starts when a console asks for it (`open`, which rejects with why not) and `close` ends it, if the holder holds it.
 */
export type SessionTerminal = { kind: 'session'; id: string } | { kind: 'client'; id: string; open(): Promise<void>; close(): Promise<void> };

/** What the server can do with one session through its harness; an operation the session cannot do is left out. */
export interface SessionOps {
  /** Resumes the ended session without a terminal: why not, or null. */
  resume?(): Promise<string | null>;
  /** A client outside Volant Code resumed the ended session, so Volant Code follows it. */
  resumedElsewhere?(): void;
  /** The terminal the Console shows for the session; none for a session the terminal holder never holds. */
  terminal?(): SessionTerminal;
  /**
   * Why a report from the caller whose variables `environment` holds is refused, beyond its credential, such as one from a copy that is not the
   * session's current one; null to take it. `reread`: a read that may settle it, after which the server asks again once.
   */
  authorizeReport?(environment: Readonly<Record<string, string>>): { refused: string; reread?(): Promise<void> } | null;
  /** Whether background tasks the session's agent started, such as a CI watch, still run now though its turn may have ended; left out where the harness cannot tell. */
  backgroundWork?(): boolean;
}

/** The sessions' report credentials, which a harness delivers into the process or thread it starts for a session. */
export interface CredentialPort {
  /**
   * A new credential for the session's launch `pendingLaunchId`, kept pending until the transition that confirms that launch, while the session
   * runs under `expectedLaunchId`; null when it does not. `value` gives one already sent, as a request sent again must carry the same.
   */
  issue(sessionId: string, expectedLaunchId: string, pendingLaunchId: string, value?: string): string | null;
  /** Makes the session's pending credential `value` current, for a delivery under the launch it already runs under. */
  settle(sessionId: string, value: string): void;
}

/** An agent a session can run in. The server registers each by its ID; what knows the agent's CLI stays in its package. */
export interface HarnessKind extends HarnessDeclaration {
  /** The operations the session's harness can run on it now, from the stored session. */
  session(session: Session): SessionOps;
  /** Extra folders this session may read through local file links; paired devices never use them. None when absent. */
  localRoots?(session: Session): Promise<readonly string[]>;
  /**
   * What stops the session, read before Delete removes its row, so a session still starting is ended too; null when nothing of it runs
   * that Volant Code ends.
   */
  stopTarget(session: Session): StopTarget | null;
  /**
   * Stops or releases the session the action names, whose row Delete may have removed, and passes the result to
   * `settle`, which reports it to the flow. A release the harness puts off or skips, as while a terminal is attached, settles nothing.
   */
  stop(action: StopAction, settle: (failure: StopFailure | null) => Promise<void>): Promise<void>;
  /**
   * Ends the session's process at its quiet point and starts it in `to` under `nextLaunchId`: with `run: 'switch'` the other mode or its own,
   * with `run: 'only'` its one mode, a restart. Reports each step to the flow through `settle`, which answers why the flow refused it, or null. `operation` is its place in the session's lane, which
   * a Stop, Delete or the lane's deadline invalidates. Why not, or null once switched; `background` when only background work the operator
   * has not agreed to end refused it.
   */
  switchMode?(action: SwitchAction, settle: (step: SwitchStep) => Promise<string | null>, operation: SessionOperation): Promise<{ error: string; background?: true } | null>;
  /** Its own work on the server's minute timer, such as releasing sessions idle past the limit; absent with none. */
  wake?(): void;
  /**
   * Reads the given started sessions of its own, from the server's roster timer and for a session whose usage limit's next attempt is due; a
   * failed read leaves its sessions as they are. A turn end carries the limit it ended at.
   */
  observe(sessions: Session[]): Promise<Observations>;
  /** Stops the timers and watches it started and closes its connections, once no operation of the server uses them; never ends a session. */
  close(): void;
  /**
   * Its models, read through its program or from its own catalog, under its settings `values`; each family newest first. Rejects when the list
   * cannot be read.
   */
  models(values: HarnessValues): Promise<HarnessModels>;
  /** One model call in its CLI with the caller's prompt and answer schema, as triage makes; absent for a harness with none, whose declaration says why (`noTriage`). */
  oneShot?(input: OneShotInput, settings: HarnessValues): Promise<OneShotResult>;
  /** Its choices for a new session in `mode`, with `newUuid` for the IDs it picks; no side effect. */
  prepare(settings: HarnessValues, newUuid: () => string, mode: SessionMode): SessionLaunch;
  /**
   * Starts a session with what `prepare` chose and resolves once it runs. A start that may have run without confirmation resolves `pending` and never
   * an error, so it is not retried while it may run; the server fails a start that throws.
   */
  start(action: StartAction): Promise<StartResult>;
  /**
   * Settles its sessions a server that stopped left in flight, without sending a prompt again: a `starting` one, and an ended one a read
   * found running again under its stored launch, which it holds again before it first awaits, since the roster read that found it does not wait.
   * It answers for the starting ones only.
   */
  reconcile(sessions: Session[]): Promise<Reconciled[]>;
  /** Installs Volant Code's hooks for it, and has its CLI trust them where it must; the error to show, or null. */
  installHooks(): Promise<string | null>;
  instructions: HarnessInstructions;
  /**
   * The user and assistant messages and the tool calls of a session of it, oldest first, as text, read from its CLI's own transcript, for
   * a handoff to another harness; none for a session that never started; why not when the transcript cannot be read.
   */
  exportConversation(session: Session): Promise<CarriedEntry[] | { error: string }>;
  /**
   * The subagents the session's agent started with its CLI's own tool, oldest first, read from its CLI's records and what the launch shows of
   * them working; none for a session that never started; why not when the records cannot be read.
   */
  subagents(session: Session): Promise<Subagent[] | { error: string }>;
  /**
   * One of those subagents now, with the part of its conversation a caller whose last cursor was `after` lacks (`entriesAfter`), read only
   * past what the harness already read; the ID is taken only as one the session's records list.
   */
  subagentConversation(session: Session, id: string, after: string | null): Promise<SubagentConversation | { error: string }>;
  /** The context window of its model `model`, in tokens, as its CLI gives it; null when it gives none. */
  contextWindow(model: string): Promise<number | null>;
}

/** A one-shot call: no tools, settings, project instructions or saved transcript. */
export interface OneShotInput {
  systemPrompt: string;
  /** The user message, sent on stdin. */
  message: string;
  /** The answer's JSON schema; Codex's strict mode gets every top-level property required. */
  schema: { properties: Record<string, unknown>; required?: string[] } & Record<string, unknown>;
  model: string | null;
  /** The effort the model takes, or null for none. */
  effort: string | null;
  timeoutSeconds: number;
  /** A directory with no project instructions, such as the Volant Code folder. */
  cwd: string;
  /** What the call is for, as its failures name it, such as `triage`. */
  task: string;
  /** Ends the call early, as a timeout does. */
  signal?: AbortSignal;
}

/** The answer as the schema shaped it, unchecked, or why there is none. */
export type OneShotResult = { value: unknown } | { error: string };

export type ClassifyResult = { playbook: string; immediacy: Immediacy | null; severity: Severity | null; focus: string | null } | { error: string };

export type LiveState = Exclude<SessionState, 'starting' | 'ended'>;

/** A Volant Code session on a successful read of its harness's sessions, with the state its harness's fast signal gives, or the read's. */
export interface ObservedSession {
  sessionId: string;
  state: LiveState;
  detail: string | null;
  /** A held session's process tree as the read found it, which the resume guard checks. */
  tree?: Array<{ pid: number; created: string }>;
  /** The usage or rate limit the turn the read found ended at. */
  limit?: LimitReading;
  /** The ended session runs again under this new launch, as when a client outside Volant Code resumed it. */
  launchId?: string;
  /** The state is only the session's start, as a held Claude session's SessionStart says, not the end of a turn. */
  started?: true;
}

/** A held process's session under a new native ID, as after `/clear`, `/branch` or `/resume` in its terminal, with its own state. */
export interface IdentityChange {
  sessionId: string;
  nativeSessionId: string;
  shortId: string;
  state: LiveState;
  detail: string | null;
  /** The state is only the new ID's start, as `ObservedSession.started`. */
  started?: true;
  /** The limit the new ID's turn ended at, as `ObservedSession.limit`. */
  limit?: LimitReading;
}

/** What a harness tells the flow about its sessions (`HarnessPorts.send`). */
export type HarnessEvent =
  /**
   * A live session's state from its harness's fast signal; `limit`: what the harness read about the limit a turn ended at. `launchId`: the
   * launch it was read from, so one from a launch the session no longer runs under changes nothing.
   */
  | { type: 'state-observed'; sessionId: string; state: LiveState; detail: string | null; limit?: LimitReading | null; launchId?: string }
  /** A limit read after the turn end's state, such as one its CLI writes just after the turn ends; `launchId` as for `state-observed`. */
  | { type: 'limit-found'; sessionId: string; limit: LimitReading; launchId?: string }
  /** The process the server held for the session is gone, with why, such as its terminal holder stopping; `launchId` as for `state-observed`. */
  | { type: 'session-ended'; sessionId: string; cause: string; launchId?: string }
  /** The held session has been idle past its harness's idle limit, so the server ends it. */
  | { type: 'idle-release'; sessionId: string }
  /**
   * A resume of this ended session is about to start under this launch, stored first so a server restart during the spawn can recognize it.
   */
  | { type: 'resuming'; sessionId: string; launchId: string }
  /**
   * The ended session runs again under this launch, resumed by the server or found live under its stored launch. `confirmed: false`: the terminal
   * host has not confirmed the process, so the roster read that finds it running confirms its credential.
   */
  | { type: 'resumed'; sessionId: string; launchId: string; confirmed?: false }
  /** A step of a switch of the session's mode that a restarted server's recovery settles (§10.2); applied only on its expected launch and record. */
  | { type: 'mode-switch'; sessionId: string; step: SwitchStep };

/** A session's start as its harness runs it, with the harness's choices for it (`prepare`). */
export type StartAction = {
  sessionId: string;
  workItemId: number;
  /** A child asks its parent in its reply, so a harness turns off its own question tool for one where it can. */
  kind: SessionKind;
  /** The harness that starts it. */
  harness: Harness;
  cwd: string;
  /** The first message. */
  prompt: string;
  /** The report contract, appended to the system prompt. */
  contract: string;
  name: string;
  permissionMode: PermissionMode;
  /** The model ID it starts with; null only for a resume of a session an older build started on its harness's own model. */
  model: string | null;
  /** The effort and speed it starts with, from the harness model's own lists; null where it takes none. A `standard` speed asks for no faster tier. */
  effort: string | null;
  speed: string | null;
  /** The mode it starts in: one of its harness's modes, and for `together`, `structured`, which drives it. */
  mode: SessionMode;
} & SessionLaunch;

/** A switch of one session's mode, or with `to` its mode now a restart in it, which travels like `StopAction`. */
export interface SwitchAction {
  sessionId: string;
  to: SessionMode;
  /** The launch the session runs under, which the switch ends. */
  launchId: string;
  /** A permission mode for the replacement process. */
  permissionMode?: string;
  /** The launch the switch starts, chosen by the server so a restarted server can tell it. */
  nextLaunchId: string;
  /** The operator agreed, in the authorized request, to end the background work the session runs (§10.1). */
  endsBackgroundWork: boolean;
}

/**
 * A step of a switch (§10.2), with the record the harness built for it. The flow applies it in one transaction only while the session's launch
 * is `expectedLaunch` and its stored record is `previousRecord`, so a step of a switch that recovery or another operation moved on changes
 * nothing. `done` moves the session to `launchId`; `failed` with `ended` ends the session, whose old process is gone and new one never ran.
 */
export type SwitchStep =
  | { step: 'begun'; to: SessionMode; expectedLaunch: string; previousRecord: HarnessRecord | null; harnessRecord: HarnessRecord }
  | { step: 'ended-old'; to: SessionMode; expectedLaunch: string; previousRecord: HarnessRecord | null; harnessRecord: HarnessRecord }
  /** `startPrompt`: the new leg waits on a prompt before it starts; the session waits with this state detail, as a start's `startPrompt`. */
  /** `restart`: the session resumed in the mode it ran in, so no mode changed. */
  | { step: 'done'; to: SessionMode; expectedLaunch: string; previousRecord: HarnessRecord | null; launchId: string; harnessRecord: HarnessRecord; startPrompt?: string; restart?: true; permissionMode?: string | undefined }
  | { step: 'failed'; to: SessionMode; expectedLaunch: string; previousRecord: HarnessRecord | null; error: string; ended?: true; harnessRecord: HarnessRecord };

export type StopReason = 'operator' | 'release';

/**
 * A session's stop or release. The stop target travels with it, because Delete removes the session's row before its stop runs. `leftovers`: ends
 * the processes of an ended Code Mode session's last process tree that still run. `now`: a release whose end does not wait for the idle limit,
 * as for a setup session whose usage-limit wait timed out; an attached terminal or recent input still defers it.
 */
export type StopAction = { reason: StopReason; leftovers?: true; now?: true } & StopTarget;
export interface StopFailure { error: string; canceled?: true }

/**
 * `startPrompt`: the session runs but waits on a prompt before it starts, which the operator answers on the page or in its Console tab; its value
 * is the state detail the session waits with, which its harness's view reads.
 */
/**
 * `launchId`: the launch of a Code Mode session's process. `missing`: the start failed because its program was not found. `unconfirmed`: the
 * process may run under `launchId` but its harness gave no native ID yet, with why; the server treats it as `pending`, and `reconcile` gives the
 * ID once the harness learns it.
 */
export type StartResult =
  | { shortId: string; nativeSessionId: string; startPrompt?: string; launchId?: string; pending?: string }
  | { launchId: string; unconfirmed: string }
  | { error: string; missing?: true };

/** The session a runner's stop acts on; a deleted session's row is gone, so the harness passes what the runner needs. */
export interface SessionTarget {
  sessionId: string;
  shortId: string | null;
  /** The launch the target was read under: the end's writes to the session are checked against it, so a late one never ends a later launch. */
  launchId?: string | null;
  /** The Code Mode runner only: ends these processes of the ended session's last tree that still run, instead of the session. */
  lastTree?: Array<{ pid: number; created: string }>;
}

/**
 * What a session's hook marker, or the harness's other fast signals, say without starting a process: when it was last written, and the live
 * state it gives, or null when it sets none.
 */
export interface MarkerReading {
  at: number;
  observed: { state: LiveState; detail: string | null } | null;
  /** A held session's compaction, which says nothing about whether a turn runs: a manual `/compact` ends with no Stop. */
  compacted?: true;
  /** The permission mode the marker says the session is in, by the name Volant Code gives it. */
  permissionMode?: string;
}

/** What a restarted server learns about a session it left starting; `pending` says why it cannot tell yet, and the server asks again at its next roster read. */
export type Reconciled =
  | { sessionId: string; started: { shortId: string; nativeSessionId: string; startPrompt?: string } }
  | { sessionId: string; failed: string }
  | { sessionId: string; pending: string; attention?: true; clearable?: true };

/** Starts, observes and stops the sessions of one agent harness. */
export interface SessionRunner {
  /**
   * Starts a session and resolves once it runs. A start that may have run without confirmation, such as one whose request's answer was lost,
   * resolves `pending` and never an error, so it is not retried while it may run; the server fails a start that throws.
   */
  start(action: StartAction): Promise<StartResult>;
  /**
   * Liveness and state of the given started sessions; a session left out has ended. `identities` holds held processes' new IDs, which replace
   * their sessions'. `unobserved` names sessions the read found but could not tell the state of; they stay as they are. A failed read changes nothing.
   */
  observe(sessions: Session[]): Promise<{ sessions: ObservedSession[]; identities?: IdentityChange[]; gone?: true; idle?: string[]; idleSince?: Record<string, number>; unobserved?: string[] } | { error: string }>;
  /** Fast readings of the given started sessions by native session ID, read without starting a process. */
  markers(sessions: Session[]): Map<string, MarkerReading>;
  /**
   * The Code Mode runner only: the terminals attached to a held session and its last input, which defer its end. Its observation adds `gone` when
   * the terminal holder is gone, so its sessions end through `session-ended`, `idle` for held sessions past the idle limit, and `idleSince`, when each live held session's idle time started.
   */
  heldActivity?(sessionId: string): Promise<{ clients: number; lastInputAt: number | null; lastOutputAt?: number | null } | { error: string }>;
  /**
   * The Code Mode runner only: resumes an ended session in the holder under a new launch, with its current report `contract` in the system
   * prompt. `fresh` names a session started with no prompt, which starts again under that name when it has no transcript. `unconfirmed` says
   * why the holder did not confirm the spawn, which may have run. The session's `launchId` is the launch stored now, which the spawn's report
   * credential is issued against.
   */
  resumeHeld?(
    session: Pick<Session, 'id' | 'kind' | 'harness' | 'nativeSessionId' | 'cwd' | 'workItemId' | 'harnessRecord' | 'effort' | 'launched' | 'launchId'>,
    permissionMode: PermissionMode,
    label: string,
    launchId: string | undefined,
    contract: string,
    fresh?: { name: string },
  ): Promise<{ launchId: string; unconfirmed?: string } | { error: string }>;
  /** The Code Mode runner only: a new launch ID for a resume, which the server stores before the spawn. */
  newLaunchId?(): string;
  /** The Code Mode runner only: the members of a process tree that still run, matched by pid and creation time. */
  leftovers?(tree: Array<{ pid: number; created: string }>): Promise<Array<{ pid: number; created: string }> | { error: string }>;
  stop(target: SessionTarget, reason: StopReason): Promise<StopFailure | null>;
  /** Settles the sessions a server that stopped left `starting`, after a restart. */
  reconcile(sessions: Session[]): Promise<Reconciled[]>;
  /** Installs Volant Code's hooks for the harness, and has the harness trust them when it must; returns the error to show, or null. */
  installHooks(): Promise<string | null>;
}

/** What one read of a harness's started sessions found; a session the read looked at and lists nowhere has ended. */
export interface Observations {
  sessions: ObservedSession[];
  /** Held processes' new native IDs, which replace their sessions'. */
  identities: IdentityChange[];
  /** Sessions whose terminal holder is gone, which end with that cause rather than through the read. */
  lost: string[];
  /** Held sessions past the idle limit, and when each live held session's idle time started. */
  idle: string[];
  idleSince: Record<string, number>;
  /** Sessions the read could not decide, as when it failed; they stay as they are. */
  unobserved: string[];
  /**
   * When the operator last typed in the own terminal of each listed session that waits on its usage limit, which the server's own typing never
   * sets: null for never. Absent when the harness's sessions have no terminal of their own; a session whose terminal could not be read is left out.
   */
  typedAt?: Record<string, number | null>;
}

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** The executable was not found. */
  missing: boolean;
  timedOut: boolean;
}

export interface ExecOptions {
  cwd?: string;
  stdin?: string;
  timeoutMs: number;
  /** Variables added to the CLI environment. */
  env?: Record<string, string>;
  /** `env` is the whole environment, not added to the server's, so a variable it leaves out is not set. */
  replaceEnv?: true;
  /** Ends the process, reported as a timeout. */
  signal?: AbortSignal;
}

/** Runs a CLI without a shell, so a prompt's leading slash command reaches it unchanged. */
export type Exec = (file: string, args: string[], options: ExecOptions) => Promise<ExecResult>;

/** Reads the name the operator gave a session in its harness's CLI, from the files the CLI keeps; null while it has none. */
export interface TitleReader {
  title(session: Pick<Session, 'nativeSessionId' | 'retiredIds' | 'cwd'>): string | null;
}

/** What a resume of a session starts with from its work item, as its start had them. */
export interface ResumeLaunch {
  permissionMode: PermissionMode;
  /** The holder's label for the session. */
  label: string;
  /** The session's report contract. */
  contract: string;
  /** The session's name, which a promptless session's fresh start takes; empty for a session work item. */
  name: string;
}

/** An operation running in its session's lane. */
export interface SessionOperation {
  /** Whether its result still applies: it has not passed its deadline, or no later operation of the session has started since. */
  current(): boolean;
}

/** The server's lane per session, which orders every operation the server issues on it. */
export interface SessionLanesPort {
  /**
   * Runs a resume of the session once the operations admitted before it end. Past its deadline the call answers with `late(deadline)`, and with
   * `stopped()` when a Stop of the session, asked for while the resume waits or runs, ends it; `work` applies its own result only while `current()`.
   */
  resume<T>(sessionId: string, work: (operation: SessionOperation) => Promise<T>, late: (deadlineMs: number) => T, stopped: () => T): Promise<T>;
  /** Runs a start of a second terminal of the session, such as a console's, in its lane, as `resume` runs a resume. */
  terminal<T>(sessionId: string, work: (operation: SessionOperation) => Promise<T>, late: (deadlineMs: number) => T, stopped: () => T): Promise<T>;
  /** Whether a stop or release of the session runs or waits. */
  ending(sessionId: string): boolean;
  /** Whether a resume of the session runs or waits in its lane. */
  resuming(sessionId: string): boolean;
  /** Whether a resume of the session runs now, or one a Stop took the lane from still runs and ends what it started itself. */
  resumeInFlight(sessionId: string): boolean;
}

/**
 * What the server gives a harness when it registers it, the same for every harness: the settings, the store's
 * sessions, the terminal holder, the session lanes and the flow, each as the narrow call its parts use. `Holder` is what a lookup of the terminal
 * holder answers, the holder package's `HolderLookup`, a parameter so this package needs none of the holder's types.
 */
export interface HarnessPorts<Holder> {
  /** The operator's home folder, where a CLI keeps its own files unless `env` moves them. */
  osHome: string;
  /** The server's environment variables, such as one that moves a CLI's own folder. */
  env: Readonly<Record<string, string | undefined>>;
  volantFolder: string;
  exec: Exec;
  /** The harness's own settings, as settings.json holds them now. */
  values(): HarnessValues;
  /**
   * How every run of its program starts: the launch detection last found, else its path override, else its bare command; read at each run, so
   * a change applies to the next one.
   */
  launch(): Launch;
  /** The Node.js the hooks run (`sessions.nodePath`). */
  nodePath(): string;
  /** A work item's artifact folder for a session in `cwd`, from `sessions.artifactsFolder` (`artifactsDir`). */
  artifactsDir(cwd: string, workItemId: number): string;
  /** Whether the server has finished its startup and not begun to stop; a harness's timers and watches act only then. */
  running(): boolean;
  /** How long a session the server keeps may stay idle before it is released; a start flag can set a shorter limit for tests and live acceptance. */
  idleMs: number;
  sessions: {
    session(id: string): Session | null;
    /** The started sessions, and those of them that have not ended, of every harness. */
    started(): Session[];
    active(): Session[];
    /** The latest session of this harness with the native ID. */
    byNativeId(nativeSessionId: string): Session | null;
    /** The native session IDs of every session the store holds, retired ones included. */
    nativeIds(): Set<string>;
    /** Whether the session is its work item's latest, which alone continues the work, or a child session, which continues its own. */
    latest(session: Session): boolean;
    /** Whether the session is its work item's latest and the work item is not done, so a client outside Volant Code may continue it. */
    revivable(session: Session): boolean;
    /** Stores the native IDs a running session gave and the harness's own record of it; nothing for a deleted session. */
    update(id: string, fields: Partial<Pick<Session, 'nativeSessionId' | 'shortId' | 'harnessRecord'>>): void;
  };
  /** The work item's key, `<source> <source key>`, which the holder lists with a terminal; null for a work item that is gone. */
  workItemKey(workItemId: number): string | null;
  /** What a resume of the session starts with; null when no work item holds it. */
  resumeLaunch(session: Session): ResumeLaunch | null;
  /** The session's report contract and its conversation rules. */
  contract(session: Session): string;
  rules(session: Session): string;
  /** The running holder; with `start`, one is started when none runs. */
  holder(start: boolean): Promise<Holder>;
  /** Calls `listener` when no terminal holder holds the lock any more, as a lookup before a start finds. */
  onHolderGone(listener: () => void): void;
  /** The holder's terminals as the server last listed them. */
  terminals: {
    /** The session's screen, with when a terminal attached to it last typed a key; null when the holder cannot tell. */
    screen(sessionId: string): Promise<{ data: string; cols: number; rows: number; keyAt: number | null } | null>;
    /** When a key was last typed in the session's live terminal; undefined while the holder lists none. */
    typedAt(sessionId: string): number | null | undefined;
    /** Lists the holder's terminals again. */
    read(): Promise<void>;
  };
  lanes: SessionLanesPort;
  /** Records the leftover pids a resume was refused for, or clears them with null. */
  guard(sessionId: string, pids: number[] | null): void;
  credentials: CredentialPort;
  /** Reads every session's state again. */
  readRoster(): Promise<void>;
  /** Applies an event to the flow. */
  send(event: HarnessEvent): void;
  /** Runs `work` as an operation the server's restart waits for, named by `reason`. */
  run<T>(reason: string, work: () => Promise<T>): Promise<T>;
  /** Runs `work` as such an operation that no caller waits for; its failure is logged. */
  track(reason: string, work: () => Promise<void>): void;
  /** Warns once of a read that keeps failing, and says when it works again. */
  repeated: RepeatedWarnings;
  now(): number;
  log(line: string, level?: LogLevel): void;
}

/** A registered harness as it runs: its operations, its conversation adapter, and, for a CLI where the operator can name a session, the reader of those names. */
export interface HarnessRuntime extends Omit<HarnessKind, keyof HarnessDeclaration>, ConversationHarness {
  titles?: TitleReader;
}

/** A harness as the composition root registers it: its declaration, and what builds it from the server's ports. */
export interface HarnessContribution<Holder> extends HarnessDeclaration {
  create(ports: HarnessPorts<Holder>): HarnessRuntime;
}

/** The registered harnesses' declarations, by ID, in registration order; the first is the default `models.default.harness`. */
export type HarnessDeclarations = readonly (readonly [string, HarnessDeclaration])[];

/** The harnesses the composition root registers, by ID, in registration order. */
export type HarnessContributions<Holder> = readonly (readonly [string, HarnessContribution<Holder>])[];

export interface PlaybookChoice {
  name: string;
  description: string;
  /** The page the playbook's work is done on, named beside it so triage chooses a comment there. */
  focus: FocusPage | null;
}
