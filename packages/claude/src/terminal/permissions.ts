import { t } from '@volant/shared/language/serverTexts';
import { closeSync, constants, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { LiveState } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import type { Marker } from '../hooks/hooks.js';
import { PERMISSION_PROMPT } from '../view.js';
import type { DecisionKind, PermissionAnswer, PermissionEnd, PermissionRequest } from '@volant/domain/contract/permission';
import type { StagedOutcome, StagedScreen, StagedStep } from '@volant/domain/harnesses/sessionWrites';
import { answerRefusal } from '@volant/domain/conversation/permissions';
import type { PermissionDecision } from '@volant/shared/conversation/permission';
import { decisionIdOf, dialogSteps, readDialog, readPermissionDialog, readPrompt, screenRows } from './prompt.js';
import type { PermissionDialog, ReadDialog } from './prompt.js';

/**
 * Tools whose permission request keeps today's question handling: AskUserQuestion's form, which the hook writer does not log, and ExitPlanMode's,
 * until the permission card takes it.
 */
const QUESTION_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
/** How long a request the screen showed must be gone from it, over two reads, before it counts as answered or gone. */
export const LEFT_MS = 1_000;
/**
 * How long a request never seen on the screen waits while no permission dialog shows at all before it counts as gone: Claude Code drew its
 * dialogs within 0.25 s of the request, and shows the next as soon as one is answered, so an open request it does not show is not waiting.
 */
export const UNSEEN_MS = 3_000;
/** How often the screen is read while a request is open. */
export const PERMISSION_READ_MS = 1_000;
/** How long a permission log of a launch no active session runs is kept after its last write. */
export const PERMISSION_LOG_KEEP_MS = 60 * 60 * 1000;

type Json = Record<string, unknown>;

/** A terminal launch's permission log, beside the hook markers. */
export function permissionLogPath(volantFolder: string, launch: string): string {
  return join(volantFolder, 'activity', `${launch}.permissions.jsonl`);
}

/** Creates a terminal launch's empty permission log before its process starts; the hook writer appends only to a log that exists. */
export function createPermissionLog(volantFolder: string, launch: string): void {
  mkdirSync(join(volantFolder, 'activity'), { recursive: true });
  // Its first line says the requests after it get notes when they end.
  writeFileSync(permissionLogPath(volantFolder, launch), `${JSON.stringify({ e: 'notes' })}\n`, { flag: 'a' });
}

/** The per-launch files a terminal launch's hooks append to: its permission log and its tools log (terminal/tools.ts). */
const LAUNCH_LOGS = ['.permissions.jsonl', '.tools.jsonl'];

/**
 * Deletes the permission and tools logs of launches no active session runs, last written more than `PERMISSION_LOG_KEEP_MS` before `now`, so a log created
 * for a launch the store does not record yet is kept. Returns how many it deleted and how many it could not.
 */
export function prunePermissionLogs(volantFolder: string, running: ReadonlySet<string>, now: number): { removed: number; failed: number } {
  const dir = join(volantFolder, 'activity');
  const result = { removed: 0, failed: 0 };
  let files: string[];

  try {
    files = readdirSync(dir).filter((file) => LAUNCH_LOGS.some((suffix) => file.endsWith(suffix)));
  } catch {
    return result;
  }

  for (const file of files) {
    try {
      const stat = statSync(join(dir, file), { throwIfNoEntry: false });

      const launch = file.slice(0, -LAUNCH_LOGS.find((suffix) => file.endsWith(suffix))!.length);

      if (stat === undefined || running.has(launch) || now - stat.mtimeMs <= PERMISSION_LOG_KEEP_MS) {
        continue;
      }

      rmSync(join(dir, file));
      result.removed++;
    } catch {
      result.failed++;
    }
  }

  return result;
}

/** How a request left the screen: answered by this server's keys or in the terminal, withdrawn as its agent was stopped, or gone with no evidence of either. */
export type LeftHow = 'answered' | 'answered-elsewhere' | 'withdrawn' | 'gone';

/** Why a card cannot be answered from the page now (design §5.2). */
export const NOT_NOW = {
  get later() {
    return t('claude.prompt.later.note');
  },
  get unrecognized() {
    return t('harness.prompt.unrecognized.note');
  },
  get twice() {
    return t('claude.prompt.twice.note');
  },
  get unreadable() {
    return t('harness.prompt.unreadable.note');
  },
  get reading() {
    return t('claude.prompt.reading.status');
  },
  get answering() {
    return t('harness.prompt.answering.status');
  },
  get stalled() {
    return t('harness.prompt.stalled.note');
  },
  get unmatched() {
    return t('claude.prompt.unmatched.note');
  },
};

/** A permission request of a terminal launch, from its `ask` line. */
export interface TrackedRequest {
  /** `<launch>:<line index>`. */
  id: string;
  agent: string | null;
  agentType: string | null;
  tool: string;
  input: unknown;
  hash: string;
  at: number;
  /** Whether it is of the session ID the launch runs now, rather than one before a `/clear`. */
  current: boolean;
  /** Open while Claude waits on it; answered once it left the screen after a key, until its call's result; ended once over. */
  status: 'open' | 'answered' | 'ended';
  /** How it ended, for the conversation's note; null while none is known. */
  end: PermissionEnd | null;
  /** Whether the server has written its end's note. */
  noted: boolean;
  /** Whether an answer of this server's claimed it and has not said how its keys went. */
  claimed: boolean;
  /** Whether an answer of this server's stopped partway, so it is never pressed again. */
  stalled: boolean;
  /** This server's answer whose keys all took, until the dialog stays gone; null for none. */
  sent: { kind: DecisionKind; from: string; at: number } | null;
  /** Whether its end gets a note: asked after the log took notes, so a log from before never notes its old requests. */
  notes: boolean;
}

/** A launch's permission requests, and when the main thread's last request was answered No or Esc in the terminal, if one was. */
export interface LaunchPermissions {
  requests: TrackedRequest[];
  idleSince: number | null;
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const decisionKind = (value: unknown): DecisionKind => (value === 'deny' || value === 'allow-always' ? value : 'allow-once');
const time = (value: unknown): number => (typeof value === 'number' ? value : 0);

/** The log's lines that parse as JSON objects; a torn or unreadable line is skipped. */
function parseLog(log: string): Json[] {
  return log.split('\n').flatMap((line) => {
    try {
      const value: unknown = JSON.parse(line);

      return typeof value === 'object' && value !== null && !Array.isArray(value) ? [value as Json] : [];
    } catch {
      return [];
    }
  });
}

/**
 * A launch's requests from its permission log, under the session ID it runs now. Hooks run as separate processes, so lines can land out of order,
 * and none is ordered by its time or place: an `ask` opens a request; the tracker's `left` line answers or ends it; a `denied` line ends it; a
 * `done` call of the same agent, tool and input ends an answered one, each call at most one. A request of an earlier session ID, as before a
 * `/clear`, has ended.
 */
export function launchPermissions(launch: string, sessionId: string | null, lines: readonly Json[]): LaunchPermissions {
  const requests: TrackedRequest[] = [];
  const byId = new Map<string, TrackedRequest>();
  let idleSince: number | null = null;

  const notesFrom = lines.findIndex((line) => line['e'] === 'notes');

  lines.forEach((line, index) => {
    const tool = text(line['tool']);
    const hash = text(line['hash']);

    if (line['e'] === 'ask' && tool !== null && hash !== null && !QUESTION_TOOLS.has(tool)) {
      const current = line['sid'] === sessionId;
      const request: TrackedRequest = {
        id: `${launch}:${index}`,
        agent: text(line['agent']),
        agentType: text(line['agentType']),
        tool,
        input: line['input'] ?? null,
        hash,
        at: time(line['at']),
        current,
        status: current ? 'open' : 'ended',
        end: current ? null : { how: 'gone', why: t('claude.cleared.note') },
        noted: false,
        claimed: false,
        stalled: false,
        sent: null,
        notes: notesFrom !== -1 && index > notesFrom,
      };

      requests.push(request);
      byId.set(request.id, request);
    }
  });

  // The server's own lines, in the order it wrote them: a claim, then how its keys went, and each end's note.
  for (const line of lines) {
    const request = byId.get(text(line['id']) ?? '');

    if (request === undefined) continue;
    if (line['e'] === 'claim') request.claimed = true;
    if (line['e'] === 'release') request.claimed = false;
    if (line['e'] === 'stalled') [request.claimed, request.stalled] = [false, true];
    if (line['e'] === 'noted') request.noted = true;
    if (line['e'] === 'sent') [request.claimed, request.sent] = [false, { kind: decisionKind(line['kind']), from: text(line['from']) ?? t('common.product.label'), at: time(line['at']) }];
  }

  for (const line of lines.filter((one) => one['e'] === 'left')) {
    const request = byId.get(text(line['id']) ?? '');

    if (request !== undefined && request.status === 'open') {
      const how = line['how'];

      request.status = how === 'answered-elsewhere' || how === 'answered' ? 'answered' : 'ended';
      request.claimed = false;
      request.end =
        how === 'answered'
          ? { how: 'answered', kind: decisionKind(line['kind']), from: text(line['from']) ?? t('common.product.label') }
          : how === 'answered-elsewhere'
            ? { how: 'answered-elsewhere', where: t('harness.theConsole.note') }
            : how === 'withdrawn'
              ? { how: 'withdrawn', why: t('claude.agentStopped.note') }
              : { how: 'gone', why: t('claude.promptLeft.note') };

      if (line['idle'] === true) {
        idleSince = Math.max(idleSince ?? 0, time(line['at']));
      }
    }
  }

  const same = (request: TrackedRequest, agent: unknown, tool: unknown, hash: unknown) => request.agent === text(agent) && request.tool === tool && request.hash === hash;

  // Only the current session ID's denials and batches end its requests, as an old one's could match a request it repeats.
  const current = (one: Json) => one['sid'] === sessionId;

  // A denial is of the latest such request asked before it, which may have ended already; a retry asked after it keeps its own wait.
  for (const line of lines.filter((one) => one['e'] === 'denied' && current(one))) {
    const request = requests.filter((one) => one.current && one.at <= time(line['at']) && same(one, line['agent'], line['tool'], line['hash'])).at(-1);

    if (request !== undefined) {
      request.status = 'ended';
      request.end ??= { how: 'denied', reason: text(line['reason']) };
    }
  }

  for (const line of lines.filter((one) => one['e'] === 'done' && current(one))) {
    for (const call of Array.isArray(line['calls']) ? (line['calls'] as unknown[]) : []) {
      const { tool, hash } = (typeof call === 'object' && call !== null ? call : {}) as Json;
      const request = requests.find((one) => one.status === 'answered' && same(one, line['agent'], tool, hash));

      if (request !== undefined) {
        request.status = 'ended';
      }
    }
  }

  return { requests, idleSince };
}

/** A dialog's row without the " │ " Claude Code draws before each row of a long or multi-line command (seen in 2.1.354 to 2.1.356 and 2.1.358). */
const ungutter = (row: string): string => row.replace(/^ │ ?/, '');

/** The text a dialog shows of a request's input, by which the two are matched: a command, a file's name, a URL's host. */
function shownInput(request: TrackedRequest): string | null {
  const input = (typeof request.input === 'object' && request.input !== null ? request.input : {}) as Json;
  const path = text(input['file_path']) ?? text(input['notebook_path']);

  switch (request.tool) {
    case 'Bash':
    case 'PowerShell':
      return text(input['command'])?.slice(0, 200) ?? null;
    case 'Write':
    case 'Edit':
    case 'Read':
    case 'NotebookEdit':
      return path === null ? null : (path.split(/[\\/]/).at(-1) ?? null);
    case 'WebFetch':
      try {
        return new URL(text(input['url']) ?? '').host;
      } catch {
        return null;
      }
    default:
      return null;
  }
}

/** Whether the dialog on the screen is the request's: the same tool, the same asker and, where the dialog shows it, its input. */
export function shows(dialog: PermissionDialog, request: TrackedRequest): boolean {
  const [, server, name] = request.tool.split('__');
  const named = (part: string | undefined) => part !== undefined && dialog.text.replace(/[\s_]+/g, '').toLowerCase().includes(part.replace(/_/g, '').toLowerCase());
  const tool = dialog.tool === 'mcp' ? request.tool.startsWith('mcp__') && named(server) && named(name) : dialog.tool === request.tool;
  const asker = request.agent === null ? dialog.agentType === null : dialog.agentType === request.agentType;
  const input = shownInput(request);
  const bare = (value: string) => value.replace(/\s+/g, '');
  const shown = dialog.text.split('\n').map(ungutter).join('');

  return tool && asker && (input === null || bare(shown).includes(bare(input)));
}

/** The call's body as a dialog draws it between its two dotted rules ("╌╌╌"); null when it shows no such block. */
function callBody(dialog: PermissionDialog): string[] | null {
  const lines = dialog.text.split('\n');
  const rules = lines.flatMap((line, index) => (/^\s*╌{10,}/.test(line) ? [index] : []));

  return rules.length < 2 ? null : lines.slice(rules[0]! + 1, rules[1]).map((line) => ungutter(line).trim()).filter((line) => line !== '');
}

/** Whether the rows draw this whole command, tabs as spaces to 8-column stops: only where a row ends can its whitespace differ, as a wrap hides it. */
function drawsCommand(rows: readonly string[], command: string): boolean {
  let rest = command.split('\n').map((line) => line.split('\t').reduce((drawn, part) => drawn.padEnd(drawn.length + 8 - (drawn.length % 8)) + part)).join('\n');

  for (const row of rows) {
    rest = rest.trimStart();
    if (!rest.startsWith(row)) return false;
    rest = rest.slice(row.length);
  }

  return rest.trim() === '';
}

/**
 * Whether the dialog shows this request's own call in full, so an answer to its card can only reach that call: a Bash or PowerShell command
 * equal to the dialog's call body, or a fetch's whole URL. Any other tool, or a request whose input the log lacks, is never identified, so its
 * card stays Console-only (Write, Edit, NotebookEdit and Read show a file, MCP its arguments only in part).
 */
export function identifies(dialog: PermissionDialog, request: TrackedRequest): boolean {
  const body = callBody(dialog);
  const input = inputOf(request);

  if (!shows(dialog, request) || body === null || request.input === null) return false;

  switch (request.tool) {
    case 'Bash':
    case 'PowerShell':
      return text(input['command']) !== null && drawsCommand(body, text(input['command'])!);
    case 'WebFetch':
      return text(input['url']) !== null && body.some((line) => line === `url: ${text(input['url'])}`);
    default:
      return false;
  }
}

const inputOf = (request: Pick<TrackedRequest, 'input'>): Json => (typeof request.input === 'object' && request.input !== null && !Array.isArray(request.input) ? (request.input as Json) : {});

/** The call's one line for the card: a command, a file's path, a URL, or the tool's name. */
export function requestSummary(request: Pick<TrackedRequest, 'tool' | 'input'>): string {
  const input = inputOf(request);

  return text(input['command']) ?? text(input['file_path']) ?? text(input['notebook_path']) ?? text(input['url']) ?? request.tool;
}

/** The call's whole input for the card's Details: an edit's change, a file's content, a fetch's prompt, else its JSON; null when the summary says it all. */
export function requestDetail(request: Pick<TrackedRequest, 'input'>): string | null {
  const input = inputOf(request);
  const old = text(input['old_string']);
  const next = text(input['new_string']);

  if (old !== null && next !== null) return `- ${old}\n+ ${next}`;
  const shown = text(input['content']) ?? text(input['description']) ?? text(input['prompt']);

  if (shown !== null) return shown;
  const rest = Object.fromEntries(Object.entries(input).filter(([key]) => !['command', 'file_path', 'url'].includes(key)));

  return Object.keys(rest).length === 0 ? null : JSON.stringify(rest, null, 2);
}

/** A request as its card shows it, answerable with `decisions` from the dialog on screen, or not now with why. */
export function requestCard(request: TrackedRequest, answerable: { dialog: ReadDialog } | { notNow: string; screen?: string | null }): PermissionRequest {
  const dialog = 'dialog' in answerable ? answerable.dialog : null;
  const options = dialog?.options ?? [];
  const decisions: PermissionDecision[] = options.flatMap((option) =>
    option.kind === 'left-out'
      ? []
      : [{
      id: decisionIdOf(option, dialog!),
      kind: option.kind === 'deny-field' ? ('deny' as const) : option.kind,
      label: option.label,
      // A Deny's words go through a field: Tab-amend on a plain No.
      ...(option.kind === 'deny-field' || (option.kind === 'deny' && dialog?.amend === true) ? { reason: { placeholder: t('harness.denyReason.placeholder') } } : {}),
    }],
  );

  return {
    id: request.id,
    tool: request.tool,
    summary: requestSummary(request),
    detail: 'dialog' in answerable ? requestDetail(request) : (answerable.screen ?? requestDetail(request)),
    asker: request.agent === null ? { kind: 'main' } : { kind: 'agent', label: t('claude.agent.label', { type: request.agentType || 'background' }) },
    why: null,
    since: request.at,
    expires: dialog?.expires ?? null,
    decisions,
    more: options.some((option) => option.kind === 'left-out'),
    notNow: 'dialog' in answerable ? null : answerable.notNow,
  };
}

/**
 * Whether a marker stands for a tool's permission prompt, which the tracker decides once the launch has a log: a permission request, or a
 * permission notification, of a tool other than a question or a plan. A notification that names no tool, as one written after a later event, counts.
 */
function permissionMarker(marker: Marker): boolean {
  return (
    (marker.event === 'PermissionRequest' && marker.toolName !== null && !QUESTION_TOOLS.has(marker.toolName)) ||
    (marker.event === 'Notification' && ((marker.notificationType === 'permission_prompt' && !QUESTION_TOOLS.has(marker.promptTool ?? '')) || marker.notificationType === 'worker_permission_prompt'))
  );
}

/**
 * A terminal launch's state from its permission requests, given its marker and the state it shows: waiting on a permission while any request
 * is open, whatever the marker says, so another agent's events do not end a subagent's wait. A marker of a permission prompt the tracker has
 * seen end shows running, or idle when that request was answered No or Esc in the terminal (Claude's "Interrupted" line) and no hook came since.
 * A permission marker with no request in the log at or before it keeps the wait it shows.
 */
export function permissionState(observed: { state: LiveState; detail: string | null } | null, marker: Marker | undefined, view: LaunchPermissions | null): { state: LiveState; detail: string | null } | null {
  if (view === null) {
    return observed;
  }

  // A question or a start prompt in the foreground keeps its own wait, so its prompt shows; the open request still holds messages.
  if (observed?.state === 'waiting' && observed.detail !== null && observed.detail !== PERMISSION_PROMPT) {
    return observed;
  }

  if (view.requests.some((request) => request.status === 'open')) {
    return { state: 'waiting', detail: PERMISSION_PROMPT };
  }

  // Only a marker whose request the log holds, by the time its hook ran: one whose hook wrote no line, as when the log could not be written,
  // keeps its wait. A notification that carries no request, as a subagent's or one written after a later event, takes any earlier request.
  const markerAt = marker?.at ?? 0;
  const promptAt = marker?.event === 'PermissionRequest' ? markerAt : (marker?.promptAt ?? null);
  const logged = view.requests.some((request) => request.current && (promptAt === null ? request.at <= markerAt : request.at === promptAt && (marker?.event !== 'PermissionRequest' || request.agent === null)));

  if (marker !== undefined && permissionMarker(marker) && logged) {
    return view.idleSince !== null && markerAt <= view.idleSince ? { state: 'idle', detail: null } : { state: 'running', detail: null };
  }

  return observed;
}

/** What the permission tracker reads and tells. */
export interface TerminalPermissionPorts {
  volantFolder: string;
  session(id: string): Session | null;
  /** The held session's screen, with when a terminal attached to it last typed a key; null when the holder cannot show it. */
  screen(sessionId: string): Promise<{ data: string; cols: number; rows: number; keyAt: number | null } | null>;
  now(): number;
  /** A request left the screen, so the session's state is read again. */
  changed(): void;
}

/** A screen as an answer's keys are checked against it, with the identity of the dialog it shows; null when none. */
export interface AnswerScreen extends StagedScreen {
  promptId: string | null;
}

/**
 * A claimed request's answer as keys: the dialog it was claimed on, the steps that give it, and where the outcome of writing them is reported;
 * only `confirmed` records the page's answer.
 */
export interface TerminalAnswer {
  promptId: string;
  steps: StagedStep[];
  wrote(outcome: StagedOutcome): void;
}

/** A screen read for an answer: its rows, its revision, and the permission dialog it shows. */
interface AnswerRead {
  rows: string[];
  rev: number;
  keyAt: number | null;
  dialog: ReadDialog | null;
}

/** What a read of the screen kept of a request it showed: the last line above its dialog but its status line, after which fresh evidence of its answer appears. */
interface Shown {
  above: string | null;
}

/**
 * The permission requests of Claude's terminal launches (design §5): read from each launch's permission log, and ended from the screen while
 * one is open. It decides only from what it observed, and writes each decision to the log as a `left` line, so a server restart reads the same.
 */
export class TerminalPermissions {
  /** The requests the screen has shown, by ID. */
  readonly #shown = new Map<string, Shown>();
  /** When each open request was first read off the screen, by ID. */
  readonly #absent = new Map<string, number>();
  /** Each launch's screen read in flight, which a second call waits for rather than reading again. */
  readonly #reading = new Map<string, Promise<void>>();
  readonly #timers = new Map<string, NodeJS.Timeout>();
  /** The last screen read of each launch: the dialog it showed, or that it could not be read. */
  readonly #screens = new Map<string, { dialog: ReadDialog | null; rows: string[] } | 'unreadable'>();
  /** The requests an answer of this server's holds now, by ID; a claim in the log that none holds stopped partway. */
  readonly #claims = new Set<string>();
  /** Hears each request's end once, to write its note; set by the conversation adapter. */
  #ended: ((sessionId: string, request: PermissionRequest, end: PermissionEnd) => void) | null = null;
  /** Tells the conversation view its cards changed. */
  #viewChanged: (() => void) | null = null;
  #closed = false;

  constructor(private readonly ports: TerminalPermissionPorts) {}

  /** The background subagents the launch's last `Stop` of its own conversation listed, by agent ID; none without a log. */
  backgroundAgents(session: Session): ReadonlySet<string> {
    if (session.launchId == null) return new Set();

    try {
      const tasks = parseLog(readFileSync(permissionLogPath(this.ports.volantFolder, session.launchId), 'utf8')).filter((line) => line['e'] === 'tasks' && line['sid'] === session.nativeSessionId);
      const agents = tasks.at(-1)?.['agents'];

      return new Set(Array.isArray(agents) ? agents.filter((one): one is string => typeof one === 'string') : []);
    } catch {
      return new Set();
    }
  }

  /** The session's launch's requests; null for a launch with no permission log, as a structured one or one started before the log existed. */
  view(session: Session): LaunchPermissions | null {
    if (session.launchId == null) {
      return null;
    }

    let log: string;

    try {
      log = readFileSync(permissionLogPath(this.ports.volantFolder, session.launchId), 'utf8');
    } catch (error) {
      // No log: a launch from before the tracker. Any other failure might hide an open request, so the caller decides.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }

    const lines = parseLog(log);

    // A log the hooks wrote before notes existed takes them from here on; its requests from before get none.
    if (!lines.some((line) => line['e'] === 'notes') && appendLine(permissionLogPath(this.ports.volantFolder, session.launchId), { e: 'notes' })) {
      lines.push({ e: 'notes' });
    }

    const view = launchPermissions(session.launchId, session.nativeSessionId, lines);

    // A claim no answer of this server's holds now, as one a restart cut off, stopped partway.
    for (const request of view.requests) {
      if (request.claimed && !this.#claims.has(request.id)) [request.claimed, request.stalled] = [false, true];
    }

    return view;
  }

  /** Hears each request's end once, after which the tracker records that its note was written. */
  listen(ended: (sessionId: string, request: PermissionRequest, end: PermissionEnd) => void, viewChanged?: () => void): void {
    this.#ended = ended;
    this.#viewChanged = viewChanged ?? null;
  }

  /** The open requests of a launch that still runs; none once the session ended, whose requests no screen read ends. */
  #open(session: Session): TrackedRequest[] {
    return session.state === 'ended' ? [] : (this.view(session)?.requests.filter((request) => request.status === 'open') ?? []);
  }

  /** The session's open requests as cards: the one the dialog on screen shows is answerable when the card can offer its options. */
  cards(session: Session): PermissionRequest[] {
    let open: TrackedRequest[];

    try {
      open = this.#open(session);
    } catch {
      return [];
    }

    const screen = session.launchId == null ? undefined : this.#screens.get(session.launchId);
    const dialog = screen === undefined || screen === 'unreadable' ? null : screen.dialog;
    const shownBy = open.filter((request) => dialog !== null && shows(dialog, request));

    return open.map((request) => {
      const lines = dialog?.lines.join('\n') ?? null;

      if (request.stalled) return requestCard(request, { notNow: NOT_NOW.stalled, screen: lines });
      if (request.claimed || request.sent !== null) return requestCard(request, { notNow: NOT_NOW.answering });
      if (screen === undefined) return { ...requestCard(request, { notNow: NOT_NOW.reading }), reading: true };
      if (screen === 'unreadable') return requestCard(request, { notNow: NOT_NOW.unreadable });
      if (!shownBy.includes(request)) return requestCard(request, { notNow: NOT_NOW.later });
      if (shownBy.length > 1) return requestCard(request, { notNow: NOT_NOW.twice, screen: lines });

      if (dialog!.options === null) return requestCard(request, { notNow: NOT_NOW.unrecognized, screen: lines });

      return identifies(dialog!, request) ? requestCard(request, { dialog: dialog! }) : requestCard(request, { notNow: NOT_NOW.unmatched, screen: lines });
    });
  }

  /** The request that holds the session's messages back: any open one, claimed or not. */
  blocker(session: Session): { requestId: string } | null {
    const open = this.#open(session)[0];

    return open === undefined ? null : { requestId: open.id };
  }

  /**
   * Claims an open request for the page's answer and returns the keys that give it, after checking the decision against the card and the dialog
   * on a fresh read of the screen: it must show the request, and no other open one, with every option known (design §6.2). How the keys went
   * is recorded in the log, so a restart never presses a request again whose answer stopped partway.
   */
  async answer(session: Session, id: string, answer: PermissionAnswer, from: string, read: () => Promise<AnswerRead | null>): Promise<TerminalAnswer> {
    const launch = session.launchId;
    const request = this.view(session)?.requests.find((one) => one.id === id);

    if (launch == null || request === undefined || request.status !== 'open') {
      throw new Error(request === undefined ? t('conversation.answer.promptChanged.error') : t('harness.alreadyAnswered.error'));
    }

    const refusal = answerRefusal(this.cards(session).find((one) => one.id === id), answer);

    if (refusal !== null) throw new Error(refusal);

    const now = await read();
    const open = this.#open(session);
    const dialog = now?.dialog ?? null;
    // The decision names its option by what it does, so a digit that now shows another option is no match.
    const option = dialog?.options?.find((one) => one.kind !== 'left-out' && decisionIdOf(one, dialog) === answer.decision);

    if (
      now === null ||
      dialog === null ||
      option === undefined ||
      !open.some((one) => one.id === id && !one.claimed && !one.stalled && one.sent === null) ||
      open.filter((one) => shows(dialog, one)).map((one) => one.id).join() !== id ||
      !identifies(dialog, request)
    ) {
      throw new Error(t('conversation.answer.promptChanged.error'));
    }

    if (this.#claims.has(id) || !appendLine(permissionLogPath(this.ports.volantFolder, launch), { e: 'claim', id })) {
      throw new Error(t('claude.prompt.notClaimed.error'));
    }

    this.#claims.add(id);
    this.#viewChanged?.();

    const kind = option.kind === 'deny-field' ? 'deny' : option.kind === 'left-out' ? 'allow-once' : option.kind;
    const steps = dialogSteps(dialog, option, answer.reason ?? '', (shown) => shows(shown, request));
    const wrote = (outcome: StagedOutcome): void => {
      const log = permissionLogPath(this.ports.volantFolder, launch);

      // Keys that all took are this server's answer once the dialog stays gone, which the screen reads decide.
      appendLine(log, outcome === 'none' ? { e: 'release', id } : outcome === 'partial' ? { e: 'stalled', id } : { e: 'sent', id, kind, from, at: this.ports.now() });
      this.#claims.delete(id);
      this.#viewChanged?.();
      this.ports.changed();
      void this.refresh(session.id);
    };

    return { promptId: dialog.identity, steps, wrote };
  }

  /** The screen as an answer's keys are checked against it: its rows, revision, the last key typed in a terminal, and the dialog's identity. */
  async screen(read: () => Promise<AnswerRead | null>): Promise<AnswerScreen | null> {
    const now = await read();

    return now === null ? null : { rows: now.rows, rev: now.rev, keyAt: now.keyAt, promptId: now.dialog?.identity ?? null };
  }

  /** Tells each ended request's end once, and records that its note was written, so a rebuild does not tell it again. */
  #report(session: Session): void {
    const ended = this.#ended;
    const launch = session.launchId;

    if (ended === null || launch == null) return;
    let requests: TrackedRequest[];

    try {
      requests = this.view(session)?.requests ?? [];
    } catch {
      return;
    }

    for (const request of requests) {
      if (request.end === null || request.noted || !request.notes) continue;

      try {
        ended(session.id, requestCard(request, { notNow: '' }), request.end);
      } catch {
        continue;
      }

      appendLine(permissionLogPath(this.ports.volantFolder, launch), { e: 'noted', id: request.id });
    }
  }

  /** The held terminal session's state (`permissionState`), starting the screen reads that end its open requests. */
  state(session: Session, marker: Marker | undefined, observed: { state: LiveState; detail: string | null } | null): { state: LiveState; detail: string | null } | null {
    let view: LaunchPermissions | null;

    try {
      view = this.view(session);
    } catch {
      // An unreadable log may hold an open request; the screen and the marker decide meanwhile.
      return observed;
    }

    if (view !== null) {
      this.#report(session);
      void this.refresh(session.id);
    }

    return permissionState(observed, marker, view);
  }

  /**
   * Reads the session's screen while one of its requests is open, and every `PERMISSION_READ_MS` after, until none is or the session ended or
   * runs another launch. A request the screen showed and no longer shows over `LEFT_MS`, or one it never showed while it showed no menu at all over
   * `UNSEEN_MS`, has left: withdrawn when the screen says, below the request's dialog, that its background agent was stopped; answered in the
   * terminal when a key was typed there after the request; else gone. A menu the reader does not take for a permission dialog, as one cut off at
   * the top of a short terminal, might be the request's, so it ends nothing; nor does an unreadable screen.
   */
  async refresh(sessionId: string): Promise<void> {
    const session = this.#live(sessionId);
    const launch = session?.launchId;

    if (session == null || launch == null) {
      return;
    }

    const reading = this.#reading.get(launch);

    if (reading !== undefined) {
      return reading;
    }

    let open: TrackedRequest[];

    try {
      open = this.#open(session);
    } catch {
      // The log is read again in a second.
      this.#again(sessionId, launch);
      return;
    }

    if (open.length === 0) {
      return;
    }

    let finish = (): void => {};

    this.#reading.set(launch, new Promise((resolve) => (finish = resolve)));

    try {
      const snapshot = await this.ports.screen(session.id).catch(() => null);
      const rows = snapshot === null ? null : await screenRows(snapshot);

      // The session may have ended or moved to another launch during the read; its log may be gone.
      if (this.#live(sessionId)?.launchId !== launch) {
        return;
      }

      if (snapshot === null || rows === null) {
        if (this.#screens.get(launch) !== 'unreadable') {
          this.#screens.set(launch, 'unreadable');
          this.#viewChanged?.();
        }

        return;
      }

      const now = this.ports.now();
      const dialog = readDialog(rows);
      const earlier = this.#screens.get(launch);
      const read = readPermissionDialog(rows, now);

      this.#screens.set(launch, { dialog: read, rows });
      // The cards follow the dialog on screen, not the rest of it.
      const redrawn = earlier === undefined || earlier === 'unreadable' || earlier.dialog?.identity !== read?.identity;
      let left = false;
      const shown = dialog === null ? undefined : open.find((request) => shows(dialog, request));
      // A menu whose first option is a Yes may be the request's dialog with its header cut off; a question form is not.
      const menu = dialog === null && /^Yes\b/.test(readPrompt(rows)?.options[0]?.label ?? '');

      for (const request of open) {
        // An answer of this server's decides how its request left.
        if (this.#claims.has(request.id)) {
          continue;
        }

        // Keys of this server's that all took: its answer once the dialog stays gone, stopped partway if it stays.
        if (request.sent !== null && !request.stalled) {
          // A menu that may be its dialog with the header cut off is not its leaving.
          const since = request === shown || menu ? undefined : (this.#absent.get(request.id) ?? now);

          if (since === undefined) {
            this.#absent.delete(request.id);

            if (request === shown && now - request.sent.at >= UNSEEN_MS && appendLine(permissionLogPath(this.ports.volantFolder, launch), { e: 'stalled', id: request.id })) left = true;
            continue;
          }

          this.#absent.set(request.id, since);

          if (now - since >= LEFT_MS && appendLine(permissionLogPath(this.ports.volantFolder, launch), { e: 'left', id: request.id, how: 'answered', kind: request.sent.kind, from: request.sent.from, at: now })) {
            this.#absent.delete(request.id);
            left = true;
          }

          continue;
        }

        if (request === shown) {
          // The call's own line, "● Bash(…)", above its status line ("⎿  Waiting…"), which the answer replaces.
          this.#shown.set(request.id, { above: rows.slice(0, dialog!.top).filter((row) => row.trim() !== '' && !row.trim().startsWith('⎿')).at(-1) ?? null });
          this.#absent.delete(request.id);
          continue;
        }

        const seen = this.#shown.get(request.id);

        // A request queued behind another dialog waits its turn; a menu that may be its dialog keeps it.
        if (menu || (seen === undefined && dialog !== null)) {
          this.#absent.delete(request.id);
          continue;
        }

        const since = this.#absent.get(request.id) ?? now;

        this.#absent.set(request.id, since);

        if (now - since < (seen === undefined ? UNSEEN_MS : LEFT_MS)) {
          continue;
        }

        // A dialog answered before any read showed it leaves only its call's line to read the answer under.
        const below = after(rows, seen?.above ?? callLine(rows, request));
        const how: LeftHow = request.agent !== null && below.some((row) => /Background agents stopped|was stopped by the user/.test(row)) ? 'withdrawn' : snapshot.keyAt !== null && snapshot.keyAt > request.at ? 'answered-elsewhere' : 'gone';
        const idle = request.agent === null && how !== 'withdrawn' && below.some((row) => row.includes('What should Claude do instead?'));

        if (!appendLine(permissionLogPath(this.ports.volantFolder, launch), { e: 'left', id: request.id, how, at: now, ...(idle ? { idle: true } : {}) })) {
          return;
        }

        this.#shown.delete(request.id);
        this.#absent.delete(request.id);
        left = true;
      }

      if (left) {
        this.#report(session);
        this.ports.changed();
      }

      if (left || redrawn) {
        this.#viewChanged?.();
      }
    } catch {
      // A screen that cannot be read ends nothing; the next read tries again.
    } finally {
      this.#reading.delete(launch);
      finish();
      this.#again(sessionId, launch);
    }
  }

  /** The session while it runs and the tracker is open; null once it ended. */
  #live(sessionId: string): Session | null {
    const session = this.ports.session(sessionId);

    return this.#closed || session === null || session.state === 'ended' ? null : session;
  }

  /** Reads the session's screen again after `PERMISSION_READ_MS` while its launch runs and has an open request. */
  #again(sessionId: string, launch: string): void {
    const session = this.#live(sessionId);

    clearTimeout(this.#timers.get(launch));
    this.#timers.delete(launch);

    let open = false;

    try {
      open = session !== null && this.#open(session).length > 0;
    } catch {
      // An unreadable log is read again next time.
      open = true;
    }

    if (session?.launchId !== launch || !open) {
      return;
    }

    this.#timers.set(launch, setTimeout(() => {
      this.#timers.delete(launch);
      void this.refresh(sessionId);
    }, PERMISSION_READ_MS));
  }

  /** Stops the screen reads. */
  close(): void {
    this.#closed = true;

    for (const timer of this.#timers.values()) {
      clearTimeout(timer);
    }

    this.#timers.clear();
  }
}

/**
 * The rows below the line kept above a request's dialog, where the evidence of its answer appears; none when that line is not on the
 * screen any more or was never read, so an older "Interrupted" or "stopped" line counts for nothing.
 */
function after(rows: readonly string[], above: string | null): readonly string[] {
  const index = above === null ? -1 : rows.lastIndexOf(above);

  return index === -1 ? [] : rows.slice(index + 1);
}

/** The last line on the screen of a call of the request's tool, as Claude draws it ("● Bash(…)"); null when none shows. */
function callLine(rows: readonly string[], request: TrackedRequest): string | null {
  return rows.filter((row) => row.trimStart().startsWith(`● ${request.tool}(`)).at(-1) ?? null;
}

/** Appends a line to a log that exists, never creating one a prune deleted; false when it could not. */
function appendLine(path: string, line: object): boolean {
  try {
    const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND);

    try {
      writeSync(fd, `${JSON.stringify(line)}\n`);
    } finally {
      closeSync(fd);
    }

    return true;
  } catch {
    return false;
  }
}
