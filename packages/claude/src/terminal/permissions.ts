import { closeSync, constants, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { LiveState } from '@volant/domain/contract/provider';
import type { Session } from '@volant/domain/model';
import type { Marker } from '../hooks/hooks.js';
import { PERMISSION_PROMPT } from '../view.js';
import { readDialog, readPrompt, screenRows } from './prompt.js';
import type { PermissionDialog } from './prompt.js';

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
  writeFileSync(permissionLogPath(volantFolder, launch), '', { flag: 'a' });
}

/**
 * Deletes the permission logs of launches no active session runs, last written more than `PERMISSION_LOG_KEEP_MS` before `now`, so a log created
 * for a launch the store does not record yet is kept. Returns how many it deleted and how many it could not.
 */
export function prunePermissionLogs(volantFolder: string, running: ReadonlySet<string>, now: number): { removed: number; failed: number } {
  const dir = join(volantFolder, 'activity');
  const result = { removed: 0, failed: 0 };
  let files: string[];

  try {
    files = readdirSync(dir).filter((file) => file.endsWith('.permissions.jsonl'));
  } catch {
    return result;
  }

  for (const file of files) {
    try {
      const stat = statSync(join(dir, file), { throwIfNoEntry: false });

      if (stat === undefined || running.has(file.slice(0, -'.permissions.jsonl'.length)) || now - stat.mtimeMs <= PERMISSION_LOG_KEEP_MS) {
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

/** How a request left the screen: answered in the terminal, withdrawn as its agent was stopped, or gone with no evidence of either. */
export type LeftHow = 'answered-elsewhere' | 'withdrawn' | 'gone';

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
}

/** A launch's permission requests, and when the main thread's last request was answered No or Esc in the terminal, if one was. */
export interface LaunchPermissions {
  requests: TrackedRequest[];
  idleSince: number | null;
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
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

  lines.forEach((line, index) => {
    const tool = text(line['tool']);
    const hash = text(line['hash']);

    if (line['e'] === 'ask' && tool !== null && hash !== null && !QUESTION_TOOLS.has(tool)) {
      const request: TrackedRequest = { id: `${launch}:${index}`, agent: text(line['agent']), agentType: text(line['agentType']), tool, input: line['input'] ?? null, hash, at: time(line['at']), current: line['sid'] === sessionId, status: line['sid'] === sessionId ? 'open' : 'ended' };

      requests.push(request);
      byId.set(request.id, request);
    }
  });

  for (const line of lines.filter((one) => one['e'] === 'left')) {
    const request = byId.get(text(line['id']) ?? '');

    if (request !== undefined && request.status === 'open') {
      request.status = line['how'] === 'answered-elsewhere' ? 'answered' : 'ended';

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

/** The text a dialog shows of a request's input, by which the two are matched: a command, a file's name, a URL's host. */
function shownInput(request: TrackedRequest): string | null {
  const input = (typeof request.input === 'object' && request.input !== null ? request.input : {}) as Json;
  const path = text(input['file_path']);

  switch (request.tool) {
    case 'Bash':
      return text(input['command'])?.slice(0, 200) ?? null;
    case 'Write':
    case 'Edit':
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
  const tool = dialog.tool === 'mcp' ? request.tool.startsWith('mcp__') : dialog.tool === request.tool;
  const asker = request.agent === null ? dialog.agentType === null : dialog.agentType === request.agentType;
  const input = shownInput(request);
  const bare = (value: string) => value.replace(/\s+/g, '');

  return tool && asker && (input === null || bare(dialog.text).includes(bare(input)));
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
  readonly #reading = new Set<string>();
  readonly #timers = new Map<string, NodeJS.Timeout>();
  #closed = false;

  constructor(private readonly ports: TerminalPermissionPorts) {}

  /** The session's launch's requests; null for a launch with no permission log, as a structured one or one started before the log existed. */
  view(session: Session): LaunchPermissions | null {
    if (session.launchId == null) {
      return null;
    }

    let log: string;

    try {
      log = readFileSync(permissionLogPath(this.ports.volantFolder, session.launchId), 'utf8');
    } catch {
      return null;
    }

    return launchPermissions(session.launchId, session.nativeSessionId, parseLog(log));
  }

  /** The held terminal session's state (`permissionState`), starting the screen reads that end its open requests. */
  state(session: Session, marker: Marker | undefined, observed: { state: LiveState; detail: string | null } | null): { state: LiveState; detail: string | null } | null {
    const view = this.view(session);

    if (view !== null) {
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

    if (session == null || launch == null || this.#reading.has(launch)) {
      return;
    }

    const open = this.view(session)?.requests.filter((request) => request.status === 'open') ?? [];

    if (open.length === 0) {
      return;
    }

    this.#reading.add(launch);

    try {
      const snapshot = await this.ports.screen(session.id).catch(() => null);
      const rows = snapshot === null ? null : await screenRows(snapshot);

      // The session may have ended or moved to another launch during the read; its log may be gone.
      if (snapshot === null || rows === null || this.#live(sessionId)?.launchId !== launch) {
        return;
      }

      const now = this.ports.now();
      const dialog = readDialog(rows);
      const shown = dialog === null ? undefined : open.find((request) => shows(dialog, request));
      // A menu whose first option is a Yes may be the request's dialog with its header cut off; a question form is not.
      const menu = dialog === null && /^Yes\b/.test(readPrompt(rows)?.options[0]?.label ?? '');
      let left = false;

      for (const request of open) {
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
        this.ports.changed();
      }
    } catch {
      // A screen that cannot be read ends nothing; the next read tries again.
    } finally {
      this.#reading.delete(launch);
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

    if (session?.launchId !== launch || !(this.view(session)?.requests.some((request) => request.status === 'open') ?? false)) {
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
