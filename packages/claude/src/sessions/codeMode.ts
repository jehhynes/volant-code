import { t } from '@volant/shared/language/serverTexts';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, posix } from 'node:path';
import { ARTIFACTS_ENV } from '@volant/domain/conversation/conversationRules';
import { executableDirOnPath, executableFile } from '@volant/core/exec';
import type { CredentialPort, LiveState, StopReason, MarkerReading, IdentityChange, ObservedSession, Reconciled, SessionRunner, SessionTarget, StartAction, StartResult, Launch } from '@volant/domain/contract/harness';
import { CREDENTIAL_VARIABLE } from '@volant/domain/reports/credential';
import type { LogLevel } from '@volant/domain/contract/log';
import type { PermissionMode, Session } from '@volant/domain/model';
import { HolderError, processSystem } from '@volant/holder';
import type { ProcessSystem } from '@volant/holder';
import type { HolderAccess, HolderLookup, ProcessRow, SessionEntry, TerminalOwner } from '@volant/holder';
import { heldActivity, stopHeld } from '@volant/core/sessions/heldHost';
import { markerState, toolHookSettings } from '../hooks/hooks.js';
import type { Marker } from '../hooks/hooks.js';
import { readMarkers, scriptPaths } from '../hooks/install.js';
import { createPermissionLog } from '../terminal/permissions.js';
import { createToolsLog } from '../terminal/tools.js';
import type { TerminalPermissions } from '../terminal/permissions.js';
import { failureOf } from '../exec.js';
import { conversationRules } from './conversationRules.js';
import { START_PROMPT } from '../view.js';
import { heldOf } from './record.js';
import { permissionModeName } from '../settings.js';

/** The line Claude prints under its banner when Code Mode is on, the start's positive evidence. */
export const CODE_MODE_ON = 'Code Mode (experimental) is on';
/** The start of the line Claude prints when it starts without Code Mode, followed by the reason. */
export const CODE_MODE_OFF = "Code Mode (experimental) isn't available:";
/** The direct Anthropic API, which Code Mode requires in place of a gateway. */
export const DIRECT_API = 'https://api.anthropic.com';
/** How long a start waits for the evidence and its first marker. */
export const CODE_MODE_START_MS = 60_000;
/** A live process with no marker of its launch after this long waits on a prompt in its terminal. */
export const START_PROMPT_MS = 20_000;
/** A held session with no terminal attached and no input for this long after its turn ended is ended; opening it resumes it at once. */
export const CODE_MODE_IDLE_MS = 60 * 60_000;
const POLL_MS = 1_000;
const COLS = 120;
const ROWS = 40;

/** The credential variables only Code Mode must drop. */
const CREDENTIALS = /^(ANTHROPIC_AUTH_TOKEN|ANTHROPIC_CUSTOM_HEADERS|ANTHROPIC_API_KEY)$/i;
/** The variable that turns Code Mode on. */
const CODE_MODE_VARIABLE = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE';

/**
 * Removed from the server's environment: VS Code's runtime, Node.js options, credentials, a report credential the server inherited, and the
 * markers a parent Claude session leaves, which make a child think it is a subprocess. Other `CLAUDE_CODE_*` settings pass through.
 * `NO_COLOR` and `FORCE_COLOR` go too: a Claude session's Bash tool sets `NO_COLOR=1`, so a server started from one passes it on, and Claude Code
 * without color draws its suggested prompt as plain text, which typing then reads as a draft. `CLAUDE_CODE_EFFORT_LEVEL` goes, since it
 * overrides `--effort` and a typed `/effort` (M196).
 */
const REMOVED =
  /^(ELECTRON_.*|VSCODE_.*|NODE_OPTIONS|CLAUDECODE|CLAUDE_PID|CLAUDE_AGENT_SDK_VERSION|CLAUDE_EFFORT|AI_AGENT|CLAUDE_CODE_(CHILD_SESSION|SESSION_ID|ENTRYPOINT|EXECPATH|SSE_PORT|SESSION_ATTENDED|MESSAGING_\w+|EMIT_STARTUP_TIMING|STARTUP_FAILURE_RESULTS|ENABLE_SDK_FILE_CHECKPOINTING|QUESTION_PREVIEW_FORMAT|ENABLE_TASKS|NO_FLICKER|EFFORT_LEVEL)|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_CUSTOM_HEADERS|ANTHROPIC_API_KEY|NO_COLOR|FORCE_COLOR|VOLANT_SESSION_TOKEN)$/i;

/**
 * The environment of a Code Mode session's process, from the server's: Code Mode on, the direct API, the launch, the work item's artifact folder
 * (`CLAUDE_ARTIFACTS_DIR`), null outside a session, `TERM` for the holder's xterm, and an absolute `harnesses.claude.path`'s folder first on PATH. `CLAUDE_CONFIG_DIR`
 * passes through. A held session without Code Mode (`codeMode` false) gets neither Code Mode nor the direct API and keeps the credential
 * variables, so it runs as the operator's own `claude` does.
 */
export function codeModeEnvironment(base: NodeJS.ProcessEnv, launchId: string, claudePath: string, artifacts: string | null, codeMode = true, credential: string | null = null): Record<string, string> {
  const env: Record<string, string> = {};

  for (const [name, value] of Object.entries(base)) {
    // The session's own artifact folder, or none, never one the server inherited from a session that started it.
    if (value !== undefined && (!REMOVED.test(name) || (!codeMode && CREDENTIALS.test(name))) && (codeMode || name.toUpperCase() !== CODE_MODE_VARIABLE) && name.toUpperCase() !== ARTIFACTS_ENV) {
      env[name] = value;
    }
  }

  const mode = codeMode ? { [CODE_MODE_VARIABLE]: '1', ANTHROPIC_BASE_URL: DIRECT_API } : {};

  // The holder emulates an xterm; without TERM, as under VS Code on Windows, Claude Code draws its prompt as ">" and its warnings in ASCII.
  return { ...env, ...executableDirOnPath(claudePath, env), ...mode, TERM: 'xterm-256color', VOLANT_LAUNCH: launchId, ...(artifacts === null ? {} : { [ARTIFACTS_ENV]: artifacts }), ...(credential === null ? {} : { [CREDENTIAL_VARIABLE]: credential }) };
}

/**
 * Sections of the system prompt the VS Code extension appends to its Claude panel, from its `extension.js`, version 2.1.327, so a Code Mode
 * session writes as the panel does: file references as relative Markdown links (copied word for word), and text between tool calls kept
 * visible in Focus view. The Focus view section is narrowed to override only the CLI's "Focus mode" guidance on what is seen between tool calls:
 * the panel's own also said not to repeat earlier text in the final message, which the conversation rules' standalone final reply contradicts.
 * The panel's "User Selection Context" and "Who you are writing for" sections are left out.
 */
export const PANEL_PROMPT = `## Code References in Text
IMPORTANT: When referencing files or code locations, use markdown link syntax to make them clickable:
- For files: [filename.ts](src/filename.ts)
- For specific lines: [filename.ts:42](src/filename.ts#L42)
- For a range of lines: [filename.ts:42-51](src/filename.ts#L42-L51)
- For folders: [src/utils/](src/utils/)
Unless explicitly asked for by the user, DO NOT USE backtickets \` or HTML tags like code for file references - always use markdown [text](link) format.
The URL links should be relative paths from the root of  the user's workspace.

## Focus view in this editor
When a section titled "Focus mode" appears earlier in this prompt, the user still sees every text message you write, including text between tool calls: this editor's Focus view collapses only tool calls, tool results and thinking into summary rows. So that section's guidance not to narrate between tool calls does not apply, and brief updates between tool calls are fine. End each turn with a text message rather than a tool call. If you are running as a subagent, ignore this section: only your final message is returned to your caller, so put everything it needs there.`;

/**
 * Volant Code's own section after the panel's: VS Code's terminal makes a relative path clickable only when it starts with "./". Its own heading keeps it out of the Focus view section, which applies only while the CLI's Focus mode section is present.
 */
export const LINK_PROMPT = `## Links in this terminal
Start each relative file link target with "./", as in [filename.ts:42](./src/filename.ts#L42), so VS Code's terminal makes it clickable.`;

/**
 * What a terminal leg appends to the system prompt at every start and resume: the session's report contract, the panel's sections, Volant
 * Code's link section and the conversation rules. A compaction keeps the system prompt, so nothing gives them again; a resume keeps the sections
 * its start recorded, not these (docs/research/claude-code.md M205).
 */
export function codeModePrompt(contract: string, artifacts: string): string {
  return `${contract}\n\n${PANEL_PROMPT}\n\n${LINK_PROMPT}\n\n${conversationRules(artifacts)}`;
}

/**
 * A terminal leg cannot ask with AskUserQuestion: its menu holds the session until it is answered in the terminal, so the operator's messages
 * wait behind it. The session asks in a reply instead, which the page draws as a card.
 */
export const NO_ASK_TOOL = ['--disallowedTools', 'AskUserQuestion'];

/**
 * `--settings` overrides user settings, so a gateway or credential there cannot apply; empty strings remove the credential variables, so the
 * session uses the subscription sign-in. A terminal leg (`terminal`) passes `viewMode: "focus"`, which starts it in Focus view, whose screen
 * the screen copy reads, and adds the CLI's "Focus mode" prompt section, which the panel's Focus view section qualifies; and `tui: "default"`,
 * which keeps the classic renderer, whose finished output scrolls into the scrollback the screen copy reads, over a user setting of
 * `fullscreen`; and `disableAgentView`, since ← on an empty input box, or `/background`, would move the conversation to a session of another ID in a
 * background process outside the held one, which Volant Code cannot follow (claude-code-terminal.md M213). A structured leg passes none of them: it has no screen, and the Focus mode section would tell it that only its final message is seen,
 * while the page shows every message. A held session without Code Mode
 * keeps the operator's API settings, gateway and credentials included. Code Mode's variable goes in the env block too: `claude -p` turns Code
 * Mode on only from there, and a Code Mode session resumed without it leaves Code Mode for good (research M, Claude Code 2.1.345), so every leg
 * of either mode passes it. A terminal leg adds `hooks`, its own tool hook entries (`toolHookSettings`), which run beside the global ones.
 * `artifacts`, a session's artifact folder, lets it write there and read every work item's beside it without a prompt (`artifactRules`).
 */
export function codeModeSettings(codeMode = true, terminal = true, hooks: ToolHooks | null = null, artifacts: string | null = null): string {
  const view = { ...(artifacts === null ? {} : { permissions: { allow: artifactRules(artifacts) } }), ...(terminal ? { viewMode: 'focus', tui: 'default', disableAgentView: true } : {}), ...(hooks === null ? {} : { hooks }) };

  return JSON.stringify(codeMode ? { env: { ANTHROPIC_BASE_URL: DIRECT_API, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_CUSTOM_HEADERS: '', [CODE_MODE_VARIABLE]: '1' }, ...view } : view);
}

/**
 * Claude's rules that let a session read each `w<ID>` folder beside its artifact folder `dir`, and nothing else there, and write in its own. An
 * absolute path starts with `//` in a rule, `C:\\a` is `//c/a`, and a pattern's characters in a folder's name are escaped. Not `--add-dir`, which
 * makes a terminal start ask whether to trust the folder.
 */
function artifactRules(dir: string): string[] {
  const own = dir.replaceAll('\\', '/').replace(/^([A-Za-z]):/, (_match, drive: string) => `/${drive.toLowerCase()}`).replace(/[*?[\]]/g, '\\$&');

  return [`Read(/${posix.dirname(own)}/w*/**)`, `Edit(/${own}/**)`];
}

/** A terminal leg's own tool hook entries for its `--settings` (`toolHookSettings`). */
export type ToolHooks = ReturnType<typeof toolHookSettings>;

/**
 * An interactive `claude` with a known session ID; the prompt is one argument and runs as the first turn. An empty prompt is left
 * out, so the session waits for the operator's first message. `codeMode` false starts it without Code Mode, with the operator's
 * own API settings. `hooks`: its tool hook entries.
 */
export function codeModeStartArgs(
  action: Pick<StartAction, 'permissionMode' | 'name' | 'model' | 'contract' | 'prompt'> & { effort?: string | null; artifacts: string },
  nativeSessionId: string,
  codeMode = true,
  hooks: ToolHooks | null = null,
): string[] {
  return [
    '--session-id',
    nativeSessionId,
    '--permission-mode',
    action.permissionMode,
    ...(action.name === '' ? [] : ['-n', action.name]),
    ...(action.model === null ? [] : ['--model', action.model]),
    ...effortArgs(action.effort),
    '--append-system-prompt',
    codeModePrompt(action.contract, action.artifacts),
    ...NO_ASK_TOOL,
    '--settings',
    codeModeSettings(codeMode, true, hooks, action.artifacts),
    ...(action.prompt === '' ? [] : [action.prompt]),
  ];
}

/** Claude's `--effort` for an effort, or none for a model that takes none. */
export function effortArgs(effort: string | null | undefined): string[] {
  return effort == null || effort === '' ? [] : ['--effort', effort];
}

/**
 * The model a resume passes: the one the session recorded, at its start or by its latest switch, since Claude starts a resumed process on its
 * flags and a switch does not survive `--resume` (claude-code.md M192). For a session an older build started on Claude's own model, `ClaudeRunner`
 * fills in the model its transcript shows; none where that names none either.
 */
export function resumeModel(session: Pick<Session, 'launched'>): string | null {
  return session.launched ?? null;
}

/**
 * A promptless resume, which reads as idle until the operator types. It appends `codeModePrompt` with the session's current `contract`, as a
 * start does, but Claude Code 2.1.353 sends the sections the session's start recorded, so a changed contract does not reach it
 * (docs/research/claude-code.md M205). It passes the model and effort the session recorded
 * (`resumeModel`), which Claude takes from each process's flags. `codeMode` false resumes one that ran without Code Mode.
 */
export function codeModeResumeArgs(nativeSessionId: string, permissionMode: PermissionMode, contract: string, artifacts: string, codeMode = true, effort: string | null = null, model: string | null = null, hooks: ToolHooks | null = null): string[] {
  return [
    '--resume',
    nativeSessionId,
    '--permission-mode',
    permissionMode,
    ...(model === null ? [] : ['--model', model]),
    ...effortArgs(effort),
    '--append-system-prompt',
    codeModePrompt(contract, artifacts),
    ...NO_ASK_TOOL,
    '--settings',
    codeModeSettings(codeMode, true, hooks, artifacts),
  ];
}

/**
 * Makes a work item's artifact folder, the default place for its artifacts, with a `.gitignore` that ignores everything in it, so
 * an artifact is never committed with the worktree's work. A folder that cannot be made fails nothing: the session makes it when it writes.
 */
export function makeArtifactsDir(dir: string): void {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.gitignore'), '*\n', { flag: 'wx' });
  } catch {
    // Made before, or not writable.
  }
}

/**
 * A cursor move forward, to a column, or to a row and column (ESC[r;cH) reads as a space. Other escape sequences are removed.
 * Runs of whitespace, including wrapped line ends, read as one space.
 */
export function plainText(output: string): string {
  return output
    .replace(/\u001b\[\d*;\d*[Hf]/g, ' ')
    .replace(/\u001b\[(\d*)[CG]/g, (_match, count: string) => ' '.repeat(Math.min(Number(count || '1'), 200)))
    .replace(/\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[()][A-Za-z0-9]/g, '')
    .replace(/\u001b./g, '')
    .replace(/\s+/g, ' ');
}

/** What the start of a session's output says about Code Mode: on, off with Claude's reason, or nothing yet. */
export function codeModeEvidence(head: string): { on: true } | { off: string } | null {
  const text = plainText(head);
  const off = text.indexOf(CODE_MODE_OFF);
  const on = text.indexOf(CODE_MODE_ON);

  // The first of the two is Claude's own line under the banner; a later one may be output quoting it.
  if (off !== -1 && (on === -1 || off < on)) {
    const rest = text.slice(off);
    const prompt = rest.indexOf('❯');
    if (prompt !== -1) return { off: rest.slice(0, Math.min(prompt, 400)).trim() };
    const end = rest.indexOf('Starting with the ordinary tools.');

    return { off: (end === -1 ? rest.slice(0, 400) : rest.slice(0, end + 'Starting with the ordinary tools.'.length)).trim() };
  }

  return on === -1 ? null : { on: true };
}

/** A dialog Claude shows before the session starts, such as folder trust or the first Code Mode confirmation. */
export function showsStartPrompt(screen: string): boolean {
  return /Enter to confirm/i.test(screen);
}

/** The screen's last non-empty lines, which say why a process exited. */
function lastLines(screen: string, count = 5): string {
  return screen
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
    .slice(-count)
    .join('\n');
}

export interface CodeModeRunnerDeps {
  /** How Claude Code runs, as detection last found it; read at each use, so a change applies to the next start. */
  launch(): Launch;
  /** The Volant Code folder, which holds the activity markers. */
  volantFolder: string;
  /** The running holder; with `start`, one is started when none runs. */
  holder(start: boolean): Promise<HolderLookup>;
  now(): number;
  sleep(ms: number): Promise<void>;
  newId?(): string;
  /**
   * The roster's live entries, which confirm a held process's new session ID after `/clear`, `/branch` or `/resume`; without
   * it no ID change is followed.
   */
  roster?(): Promise<Array<{ sessionId: string; pid?: number }> | { error: string }>;
  /** The environment a session's is built from; the server's by default. */
  environment?: NodeJS.ProcessEnv;
  /** The server log, which may name local paths that session errors leave out. */
  log?(line: string, level?: LogLevel): void;
  platform?: NodeJS.Platform;
  /** The idle limit; `CODE_MODE_IDLE_MS` by default, shorter for tests and live acceptance. */
  idleMs?: number;
  /** The process table, which the resume guard reads; this platform's (`processSystem`) by default. */
  processes?(): Promise<ProcessRow[] | { error: string }>;
  /** Ends a process and its descendants; this platform's (`processSystem`) by default. */
  killTree?(pid: number): Promise<{ error: string } | null>;
  /**
   * Decides a terminal launch's state from its permission requests, given its marker and the state the marker shows
   * (`TerminalPermissions.state`); without it the marker decides.
   */
  permissions?: Pick<TerminalPermissions, 'state'>;
  /**
   * Whether a structured session is at a quiet point its idle time may end it at: no turn, request, queued message or background work its stream
   * shows. Structured sessions count as busy without it.
   */
  structuredQuiet?(sessionId: string): boolean;
  /** When the session's transcript ends at an interruption, which no hook reports; none is read when left out. */
  interruptedAt?(session: Session): number | null;
  /** Whether Claude keeps a transcript of the session, which a resume needs; a session is resumed whenever this is left out. */
  transcriptExists?(cwd: string, nativeSessionId: string): boolean;
  /** Makes a work item's artifact folder before its session starts; `makeArtifactsDir` by default. */
  makeArtifactsDir?(dir: string): void;
  /** A work item's artifact folder for a session in `cwd` (`sessions.artifactsFolder`). */
  artifactsDir(cwd: string, workItemId: number): string;
  /** The work item's key, `<source> <source key>`, which the holder lists with the session (`TerminalOwner`); none when left out. */
  workItemKey?(workItemId: number): string | null;
  /** Issues each spawn's report credential. */
  credentials: Pick<CredentialPort, 'issue'>;
  /** The Node.js the hooks run (`sessions.nodePath`), which a terminal leg's own tool hook entries name; with none, a terminal leg has none. */
  nodePath?(): string;
}

/** Kills a session under `launch`, so a later launch is left running, returning what to add to a failure's message when that fails too, since Claude may still run. */
async function end(holder: HolderAccess, session: string, launch: string | null | undefined): Promise<string> {
  return holder.kill(session, launch ?? undefined).then(
    () => '',
    (error: Error) => ` ${t('claude.endFailedToo.error', { why: error.message })}`,
  );
}

/** The session's marker: one of its current session ID and launch. */
function ownMarker(markers: ReadonlyMap<string, Marker>, session: Pick<Session, 'nativeSessionId' | 'launchId'>): Marker | undefined {
  const marker = session.nativeSessionId === null ? undefined : markers.get(session.nativeSessionId);

  return marker !== undefined && session.launchId != null && marker.launch === session.launchId ? marker : undefined;
}

/**
 * A marker's state for a held process. A start runs its prompt; a resume, `/clear` or `/branch` waits for input; a
 * compaction says nothing, because a manual `/compact` ends with no Stop while an automatic one runs mid-turn. A start with no
 * prompt waits for input too.
 */
export function heldState(marker: Marker, promptless = false): { state: LiveState; detail: string | null } | null {
  if (marker.event !== 'SessionStart') {
    return markerState(marker);
  }

  return marker.source === 'startup' ? { state: promptless ? 'idle' : 'running', detail: null } : marker.source === 'compact' ? null : { state: 'idle', detail: null };
}

/**
 * When a held session's idle time starts: its start, its last input, and the time of its marker when that marker is a turn end.
 * Output counts only without such a marker, as after a compaction, because an idle Claude repaints its status line on its
 * own, such as for its update check, often enough that no observed idle session reached the limit. `state` is the state the session's marker shows, as
 * its permission requests decide it.
 */
export function heldIdleSince(entry: Pick<SessionEntry, 'startedAt' | 'lastInputAt' | 'lastOutputAt'>, marker: Marker | undefined, promptless = false, state = marker === undefined ? null : heldState(marker, promptless)?.state): number {
  const since = Math.max(entry.startedAt, entry.lastInputAt ?? 0);

  return (state === 'idle' || state === 'failed') && marker?.at !== undefined ? Math.max(since, marker.at) : Math.max(since, entry.lastOutputAt ?? 0);
}

/** Claude sessions held in the terminal holder, with or without Code Mode. */
export class CodeModeRunner implements SessionRunner {
  /** This computer's process table and tree kill, picked once. */
  readonly #processes: ProcessSystem;

  constructor(private readonly deps: CodeModeRunnerDeps) {
    this.#processes = processSystem(deps.platform);
  }

  private newId(): string {
    return this.deps.newId?.() ?? randomUUID();
  }

  /**
   * A held terminal session's state from its marker, decided by its launch's permission requests where it has a permission log. A running turn
   * the transcript shows interrupted after the marker was written has ended, since Esc in the terminal fires no Stop (M198), also after an
   * answered permission prompt, whose marker still shows the wait.
   */
  private state(session: Session, marker: Marker | undefined): { state: LiveState; detail: string | null } | null {
    const read = marker === undefined ? null : heldState(marker, session.promptless === true);
    const observed = this.deps.permissions === undefined ? read : this.deps.permissions.state(session, marker, read);

    return observed?.state === 'running' && marker?.at !== undefined && (this.deps.interruptedAt?.(session) ?? -Infinity) >= marker.at ? { state: 'idle', detail: null } : observed;
  }

  private markerMap(): Map<string, Marker> {
    return readMarkers(this.deps.volantFolder);
  }

  async start(action: StartAction): Promise<StartResult> {
    const nativeSessionId = action.nativeSessionId ?? this.newId();
    const launchId = action.launchId ?? this.newId();
    const codeMode = heldOf(action)?.codeMode !== false;
    const artifacts = this.artifactsDir(action.cwd, action.workItemId);
    const args = codeModeStartArgs({ ...action, artifacts }, nativeSessionId, codeMode, this.toolHooks());
    const owner = this.owner(action.sessionId, action.workItemId, nativeSessionId);
    const spawned = await this.spawn(owner, `${action.name} ${nativeSessionId}`, args, action.cwd, { launchId, expected: launchId }, artifacts, codeMode);
    // The process may run, so the start stays unconfirmed until the server's next check with the holder (reconcile).
    const unconfirmed = (why: string): StartResult => ({ shortId: nativeSessionId.slice(0, 8), nativeSessionId, launchId, pending: t('harness.startUnconfirmed.error', { why }) });

    if ('error' in spawned) {
      return spawned.mayRun === true ? unconfirmed(spawned.error) : { error: spawned.error, ...(spawned.missing === true ? { missing: true as const } : {}) };
    }

    return this.check(spawned.holder, action.sessionId, nativeSessionId, launchId, this.deps.now(), codeMode).catch((error: unknown) => unconfirmed((error as Error).message));
  }

  newLaunchId(): string {
    return this.newId();
  }

  /**
   * Resumes an ended session in the holder with a new launch; the session keeps the mode and permission mode it started with, and the model and
   * effort it recorded, and its current `contract`. A session started with no prompt that ended before its first message has no transcript, which
   * `claude --resume` refuses, so with `fresh`, its name, it starts again on its recorded model under its session ID with no prompt. One whose
   * record says it ran without Code Mode resumes without it. A spawn whose answer was lost resumes `unconfirmed`, since the process may run; the
   * next roster read finds it or ends the session.
   */
  async resumeHeld(
    session: Pick<Session, 'id' | 'harness' | 'nativeSessionId' | 'cwd' | 'workItemId' | 'harnessRecord' | 'effort' | 'launched' | 'launchId'>,
    permissionMode: PermissionMode,
    label: string,
    launch: string | undefined,
    contract: string,
    fresh?: { name: string },
  ): Promise<{ launchId: string; unconfirmed?: string } | { error: string }> {
    if (session.nativeSessionId === null) {
      return { error: t('claude.neverStarted.error') };
    }

    const launchId = launch ?? this.newId();
    const artifacts = this.artifactsDir(session.cwd, session.workItemId);
    const again = fresh !== undefined && this.deps.transcriptExists?.(session.cwd, session.nativeSessionId) === false;
    const codeMode = heldOf(session)?.codeMode !== false;
    const args = again
      ? codeModeStartArgs({ permissionMode, name: fresh.name, model: resumeModel(session), effort: session.effort ?? null, contract, prompt: '', artifacts }, session.nativeSessionId, codeMode, this.toolHooks())
      : codeModeResumeArgs(session.nativeSessionId, permissionMode, contract, artifacts, codeMode, session.effort ?? null, resumeModel(session), this.toolHooks());
    const spawned = await this.spawn(this.owner(session.id, session.workItemId, session.nativeSessionId), label, args, session.cwd, { launchId, expected: session.launchId ?? null }, artifacts, codeMode);

    if ('error' in spawned) {
      return spawned.mayRun === true ? { launchId, unconfirmed: spawned.error } : { error: spawned.error };
    }

    return { launchId };
  }

  /** A terminal leg's own tool hook entries, which write its tools log; null without `nodePath`. */
  toolHooks(): ToolHooks | null {
    return this.deps.nodePath === undefined ? null : toolHookSettings(this.deps.nodePath(), scriptPaths(this.deps.volantFolder).hookPath);
  }

  /** A work item's artifact folder for a session in `cwd`. */
  artifactsDir(cwd: string, workItemId: number): string {
    return this.deps.artifactsDir(cwd, workItemId);
  }

  owner(session: string, workItemId: number, nativeSessionId: string): TerminalOwner {
    return { session, workItemId, key: this.deps.workItemKey?.(workItemId) ?? null, nativeSessionId, role: 'agent' };
  }

  /**
   * Spawns a Claude process in the holder under `launchId`, with a report credential issued for it while the session runs under `expected`: in a
   * pseudo-terminal, or with `io` `'pipe'` as a structured leg that reads and writes JSON lines. `mayRun`: the spawn failed without the holder
   * refusing it, as when its answer was lost, so the process may run.
   */
  async spawn(owner: TerminalOwner, label: string, args: string[], cwd: string, { launchId, expected }: { launchId: string; expected: string | null }, artifacts: string, codeMode = true, io: 'pty' | 'pipe' = 'pty'): Promise<{ holder: HolderAccess } | { error: string; mayRun?: true; missing?: true }> {
    const found = await this.deps.holder(true);

    if (!('holder' in found)) {
      return { error: 'error' in found ? found.error : t('session.host.didNotStart.error') };
    }

    if (io === 'pipe' && !found.holder.pipes()) {
      return { error: t('claude.noPipes.error') };
    }

    const launch = this.deps.launch();
    const file = executableFile(launch.file, this.deps.platform);

    if (isAbsolute(file) && !existsSync(file)) {
      this.deps.log?.(`Claude Code was not found at ${launch.file}.`, 'warn');

      return { error: t('claude.notFound.error'), missing: true };
    }

    (this.deps.makeArtifactsDir ?? makeArtifactsDir)(artifacts);

    // A terminal launch's permission and tools logs exist before its first hook, which only appends to one that does; a launch without a
    // permission log keeps the marker's state rule, and one without a tools log shows no running calls.
    if (io === 'pty') {
      for (const create of [createPermissionLog, createToolsLog]) {
        try {
          create(this.deps.volantFolder, launchId);
        } catch {
          // The launch runs without it.
        }
      }
    }

    const credential = expected === null ? null : this.deps.credentials.issue(owner.session, expected, launchId);

    if (credential === null) {
      return { error: t('harness.changedWhileStarting.error') };
    }

    try {
      const env = codeModeEnvironment(this.deps.environment ?? process.env, launchId, launch.program, artifacts, codeMode, credential);

      await found.holder.spawn({ session: owner.session, label, owner: { ...owner, launch: launchId }, file, args: [...launch.args, ...args], cwd, env, ...(io === 'pipe' ? { io } : { cols: COLS, rows: ROWS }) });
    } catch (error) {
      return { error: (error as Error).message, ...(error instanceof HolderError && !error.refused && !error.notSent ? { mayRun: true as const } : {}) };
    }

    return found;
  }

  /**
   * The start check: Claude's refusal line, or a marker of the launch without the `is on` line, fails
   * the start and ends the process; an exit fails it with the screen's last lines; a dialog on screen, or no marker past the start-prompt wait,
   * starts it waiting on that prompt. A session without Code Mode (`codeMode` false) has no line to look for, so its launch's first marker
   * starts it.
   */
  private async check(holder: HolderAccess, sessionId: string, nativeSessionId: string, launchId: string, startedAt: number, codeMode: boolean): Promise<StartResult> {
    let markedAt: number | null = null;
    let unread: string | null = null;

    for (;;) {
      const verdict = await this.verdict(holder, sessionId, { nativeSessionId, launchId }, startedAt, markedAt, codeMode);

      if (verdict !== null && 'marked' in verdict) {
        markedAt ??= this.deps.now();
      } else if (verdict !== null && 'unread' in verdict) {
        // A holder read that failed says nothing about the session; it is tried again until the deadline, unless the connection is closed, when
        // `start` leaves the start unconfirmed for the next check with the holder.
        if (verdict.closed === true) {
          throw new Error(verdict.unread);
        }

        unread = verdict.unread;
      } else if (verdict !== null) {
        return 'error' in verdict ? verdict : { shortId: nativeSessionId.slice(0, 8), nativeSessionId, launchId, ...(verdict.startPrompt ? { startPrompt: START_PROMPT } : {}) };
      }

      if (this.deps.now() - startedAt >= CODE_MODE_START_MS) {
        const ended = await end(holder, sessionId, launchId);

        return { error: `${unread === null ? t('claude.codeModeSlow.error', { seconds: CODE_MODE_START_MS / 1000 }) : t('claude.codeModeSlowWhy.error', { seconds: CODE_MODE_START_MS / 1000, why: unread })}${ended}` };
      }

      await this.deps.sleep(POLL_MS);
    }
  }

  /** One look at a starting session; null to look again, `marked` when a marker came before the evidence, which gets one more look. */
  private async verdict(
    holder: HolderAccess,
    sessionId: string,
    session: { nativeSessionId: string; launchId: string },
    startedAt: number,
    markedAt: number | null,
    codeMode: boolean,
  ): Promise<{ error: string } | { startPrompt: boolean } | { marked: true } | { unread: string; closed?: true } | null> {
    let screen: { head: string; text: string };
    let entry: SessionEntry | undefined;

    try {
      entry = (await holder.list()).find((one) => one.session === sessionId);

      // A program still starting has no screen yet.
      if (entry?.starting === true) {
        return null;
      }

      screen = entry === undefined ? { head: '', text: '' } : await holder.screen(sessionId);
    } catch (error) {
      // A request never sent, as on a closed connection, fails again at every look on this connection.
      return { unread: (error as Error).message, ...(error instanceof HolderError && error.notSent ? { closed: true as const } : {}) };
    }

    const evidence = codeMode ? codeModeEvidence(screen.head) : null;

    if (evidence !== null && 'off' in evidence) {
      return { error: `${evidence.off}${await end(holder, sessionId, session.launchId)}` };
    }

    if (entry === undefined || entry.exitedAt !== null) {
      const lines = lastLines(screen.text);

      if (entry !== undefined && /execvp\(3\) failed[\s\S]*No such file or directory/.test(lines)) {
        return { error: failureOf({ code: entry.exitCode, stdout: '', stderr: lines, missing: true, timedOut: false }, 0, { cwd: entry.cwd }) };
      }

      return { error: lines === '' ? t('claude.exitedBefore.error', { code: String(entry?.exitCode ?? null) }) : t('claude.exitedBeforeTail.error', { code: String(entry?.exitCode ?? null), tail: lines }) };
    }

    const marked = ownMarker(this.markerMap(), session) !== undefined;

    if (marked && (evidence !== null || !codeMode)) {
      return { startPrompt: false };
    }

    if (marked) {
      // The banner is drawn before the first hook runs; one more look covers output still on its way.
      if (markedAt !== null && this.deps.now() - markedAt >= POLL_MS) {
        return { error: `${t('claude.noCodeMode.error', { line: CODE_MODE_ON })}${await end(holder, sessionId, session.launchId)}` };
      }

      return { marked: true };
    }

    return showsStartPrompt(screen.text) || this.deps.now() - startedAt >= START_PROMPT_MS ? { startPrompt: true } : null;
  }

  /**
   * Liveness from the holder's list, state from markers of the current launch; a session the holder no longer holds live has ended. A launch's
   * SessionStart with source clear, fork or resume under another session ID is the held process changing its ID, reported as an
   * identity change. A Code Mode session started waiting on a prompt is checked for Code Mode when its first marker arrives.
   */
  async observe(sessions: Session[]): Promise<{ sessions: ObservedSession[]; identities: IdentityChange[]; gone?: true; idle: string[]; idleSince?: Record<string, number>; unobserved?: string[] } | { error: string }> {
    const found = await this.deps.holder(false);

    if ('gone' in found) {
      return { sessions: [], identities: [], gone: true, idle: [] };
    }

    if ('error' in found) {
      return found;
    }

    let entries: SessionEntry[];

    try {
      entries = await found.holder.list();
    } catch (error) {
      return { error: (error as Error).message };
    }

    const markers = this.markerMap();
    const observed: ObservedSession[] = [];
    const identities: IdentityChange[] = [];
    const unobserved: string[] = [];
    const idle: string[] = [];
    const idleSinces: Record<string, number> = {};
    const now = this.deps.now();

    for (const session of sessions) {
      const entry = entries.find((one) => one.session === session.id);

      // A switch, or its recovery, decides the session, also while neither leg runs; its old launch's state and exit say nothing.
      if (heldOf(session)?.switching !== undefined) {
        unobserved.push(session.id);
        continue;
      }

      if (entry === undefined || entry.exitedAt !== null) {
        continue;
      }

      const tree = entry.tree === undefined ? {} : { tree: entry.tree };
      const record = heldOf(session);

      // A structured session's state comes from its stream, never from hook markers (§9); the holder says only that it runs. Its idle time
      // starts at its turn end, since Volant Code's own `initialize` writes stamp its pipes; a running turn's output counts as activity.
      if (record?.mode === 'structured') {
        const since = Math.max(entry.startedAt, session.stateAt, session.state === 'running' ? (entry.lastOutputAt ?? 0) : 0);

        idleSinces[session.id] = since;

        if (entry.clients === 0 && now - since >= (this.deps.idleMs ?? CODE_MODE_IDLE_MS) && this.deps.structuredQuiet?.(session.id) === true) {
          idle.push(session.id);
        }

        observed.push({ sessionId: session.id, state: session.state === 'starting' || session.state === 'ended' ? 'idle' : session.state, detail: session.stateDetail, ...tree });
        continue;
      }

      const marker = ownMarker(markers, session);
      const state = this.state(session, marker);
      // Read with this roster's markers, so a turn that ended during the read starts its idle time now rather than from an older state.
      const idleSince = heldIdleSince(entry, marker, session.promptless === true, state?.state);

      idleSinces[session.id] = idleSince;

      if (entry.clients === 0 && now - idleSince >= (this.deps.idleMs ?? CODE_MODE_IDLE_MS)) {
        idle.push(session.id);
      }

      // The old ID's marker goes with its SessionEnd; while it stays, another ID with the launch is a nested run, such as `claude -p --resume`.
      const candidates =
        marker === undefined
          ? [...markers.values()].filter((other) => other.launch === session.launchId && session.launchId != null && other.sessionId !== session.nativeSessionId && ['clear', 'fork', 'resume'].includes(other.startSource ?? ''))
          : [];
      const moved = candidates.length === 0 ? undefined : await this.confirmed(candidates, entry);

      if (moved !== undefined) {
        identities.push({ sessionId: session.id, nativeSessionId: moved.sessionId, shortId: moved.sessionId.slice(0, 8), ...(heldState(moved, session.promptless === true) ?? { state: 'running', detail: null }), ...(moved.event === 'SessionStart' && heldState(moved, session.promptless === true) !== null ? { started: true as const } : {}) });
      }

      if (marker !== undefined && session.stateDetail === START_PROMPT && heldOf(session)?.codeMode !== false) {
        const screen = await found.holder.screen(session.id).catch(() => null);
        const evidence = screen === null ? null : codeModeEvidence(screen.head);

        // A failed read is no evidence either way; the next observation looks again.
        if (screen === null) {
          observed.push({ sessionId: session.id, state: session.state === 'starting' || session.state === 'ended' ? 'waiting' : session.state, detail: session.stateDetail, ...tree });
          continue;
        }

        if (evidence === null || 'off' in evidence) {
          const ended = await end(found.holder, session.id, session.launchId);

          observed.push({ sessionId: session.id, state: 'failed', detail: `${evidence === null ? t('claude.noCodeMode.error', { line: CODE_MODE_ON }) : evidence.off}${ended}`, ...tree });
          continue;
        }
      }

      observed.push({ sessionId: session.id, ...(state ?? { state: session.state === 'starting' || session.state === 'ended' ? 'running' : session.state, detail: session.stateDetail }), ...(state !== null && marker?.event === 'SessionStart' ? { started: true as const } : {}), ...tree });
    }

    // The idle limit ends a session after its turn, which must be one the flow has applied, since a limit it reads first keeps the session, and
    // one this read moved to a new ID waits for the next read, whose state is the new ID's.
    const ended = (state: string | undefined) => state === 'idle' || state === 'failed';
    const turnEnded = (sessionId: string) =>
      ended(sessions.find((one) => one.id === sessionId)?.state) && ended(observed.find((one) => one.sessionId === sessionId)?.state) && !identities.some((change) => change.sessionId === sessionId);

    // A structured session's idle time already waited for its stream's quiet point.
    const structured = (sessionId: string) => sessions.some((one) => one.id === sessionId && heldOf(one)?.mode === 'structured');

    return { sessions: observed, identities, idle: idle.filter((sessionId) => structured(sessionId) || turnEnded(sessionId)), idleSince: idleSinces, unobserved };
  }

  /**
   * The candidate the roster lists for the held process, which a nested run with the same launch is not. No roster, or one
   * that lists none, follows no change; the next observation asks again.
   */
  private async confirmed(candidates: Marker[], entry: SessionEntry): Promise<Marker | undefined> {
    const roster = await this.deps.roster?.().catch((error: Error) => ({ error: error.message }));

    if (roster === undefined || !Array.isArray(roster)) {
      return undefined;
    }

    const pids = new Set([entry.pid, ...(entry.tree ?? []).map((member) => member.pid)]);
    const held = new Set(roster.filter((one) => one.pid !== undefined && pids.has(one.pid)).map((one) => one.sessionId));

    return candidates.find((candidate) => held.has(candidate.sessionId));
  }

  markers(sessions: Session[]): Map<string, MarkerReading> {
    const readings = new Map<string, MarkerReading>();
    const markers = this.markerMap();

    for (const session of sessions) {
      // A structured session's hook markers set nothing (§9).
      const marker = heldOf(session)?.mode === 'structured' ? undefined : ownMarker(markers, session);

      if (marker !== undefined) {
        readings.set(marker.sessionId, { at: marker.at ?? 0, observed: this.state(session, marker), ...(marker.event === 'SessionStart' && marker.source === 'compact' ? { compacted: true as const } : {}), ...(marker.permissionMode == null ? {} : { permissionMode: permissionModeName(marker.permissionMode) }) });
      }
    }

    return readings;
  }

  /** The terminals attached to the held session and its last input; none when the holder does not hold it live. */
  async heldActivity(sessionId: string): Promise<{ clients: number; lastInputAt: number | null; lastOutputAt: number | null } | { error: string }> {
    return heldActivity(await this.deps.holder(false), sessionId);
  }

  /**
   * The program of a session's last process tree, its first member, while it still runs: its pid listed with the same creation time, so a
   * reused pid does not match. Only the program counts: a process it started that outlives it, such as an MCP server's shared daemon, is no
   * longer the session's, and would refuse every resume for as long as it runs.
   */
  async leftovers(tree: Array<{ pid: number; created: string }>): Promise<Array<{ pid: number; created: string }> | { error: string }> {
    const program = tree[0];

    if (program === undefined || program.created === '') {
      return [];
    }

    const rows = await (this.deps.processes ?? (() => this.#processes.table()))();

    if (!Array.isArray(rows)) {
      return { error: t('claude.processesUnread.error', { why: rows.error }) };
    }

    return rows.some((row) => row.pid === program.pid && row.created === program.created) ? [program] : [];
  }

  /**
   * Ends the session's process tree in the holder; a session the holder does not hold has ended already. With `launchId`, the holder ends it only
   * while it runs under that launch, so a late stop never ends a later launch's process. A program the holder runs under another launch fails the
   * stop, since the session must not settle as stopped while it runs; the server ignores the result of a stop that no longer holds the session's
   * lane. With `lastTree`, ends instead that tree's program, with its tree, while it still runs (`leftovers`).
   */
  async stop(target: SessionTarget, _reason?: StopReason): Promise<{ error: string } | null> {
    if (target.lastTree === undefined) {
      return stopHeld(await this.deps.holder(false), target);
    }

    const left = await this.leftovers(target.lastTree);

    if (!Array.isArray(left)) {
      return left;
    }

    if (left.length === 0) {
      return null;
    }

    const failure = await (this.deps.killTree ?? ((pid: number) => this.#processes.killTree(pid)))(left[0]!.pid);

    return failure === null ? null : { error: t('claude.processNotEnded.error', { pid: String(left[0]!.pid), why: failure.error }) };
  }

  /** A session a stopped server left starting is checked once with the holder; one it no longer holds failed to start. */
  async reconcile(sessions: Session[]): Promise<Reconciled[]> {
    const found = await this.deps.holder(false);

    return Promise.all(
      sessions.map(async (session): Promise<Reconciled> => {
        if (!('holder' in found)) {
          return 'error' in found ? { sessionId: session.id, pending: found.error } : { sessionId: session.id, failed: t('harness.serverStoppedStarting.error') };
        }

        const held = await found.holder.list().then((entries) => entries.some((one) => one.session === session.id), () => null);

        if (held === null) {
          return { sessionId: session.id, pending: t('harness.hostNoAnswer.error') };
        }

        if (!held || session.nativeSessionId === null || session.launchId == null) {
          return { sessionId: session.id, failed: t('harness.serverStoppedStarting.error') };
        }

        // The banner came long before a restarted server looks, so a marker without the evidence fails at once.
        const verdict = await this.verdict(found.holder, session.id, { nativeSessionId: session.nativeSessionId, launchId: session.launchId }, session.startedAt, session.startedAt - POLL_MS, heldOf(session)?.codeMode !== false);

        if (verdict !== null && 'unread' in verdict) {
          return { sessionId: session.id, pending: verdict.unread };
        }

        if (verdict === null || 'marked' in verdict) {
          return { sessionId: session.id, pending: t('harness.stillStarting.error') };
        }

        if ('error' in verdict) {
          return { sessionId: session.id, failed: verdict.error };
        }

        return { sessionId: session.id, started: { shortId: session.nativeSessionId.slice(0, 8), nativeSessionId: session.nativeSessionId, ...(verdict.startPrompt ? { startPrompt: START_PROMPT } : {}) } };
      }),
    );
  }

  /** The Claude runner installs the hooks both runners read. */
  installHooks(): Promise<string | null> {
    return Promise.resolve(null);
  }
}
