import type { Ignored } from '@volant/core/shapes';
import type { LiveState } from '@volant/domain/contract/harness';
import type { PermissionEnd } from '@volant/domain/contract/permission';
import { redactCredentials } from '@volant/domain/reports/credential';
import type { ClaudeRunning } from '../transcript/subagents.js';
import { RATE_LIMITED } from '../usage/limit.js';
import { PERMISSION_PROMPT } from '../view.js';

/**
 * What one launch of a structured Claude session has said on stdout, read from its numbered lines (`claude -p` stream-json, Claude Code
 * 2.1.346): its commands, its open `can_use_tool` requests, its turn state, its background work, its interrupt and its control answers. It
 * reads no time and writes nothing; `StructuredSessions` feeds it and acts on what it reports.
 */

type Json = Record<string, unknown>;

/** The stdout shapes the reader reads: a line's `type`, with its `subtype` for a `system` or `result` line or a control request. */
export const STREAM_READ: ReadonlySet<string> = new Set([
  'command_lifecycle',
  'control_request/can_use_tool',
  'control_cancel_request',
  'control_response',
  'user',
  'stream_event',
  'assistant',
  'rate_limit_event',
  'result/success',
  'result/error_during_execution',
  'result/error_max_turns',
  'result/error_max_budget_usd',
  'result/error_max_structured_output_retries',
  'system/status',
  'system/api_retry',
  'system/init',
  'system/task_started',
  'system/background_tasks_changed',
]);

/** The stdout shapes the reader does not read, each with why. A control request among them is answered as unsupported. */
export const STREAM_IGNORED: Ignored = {
  'system/compact_boundary': 'The context meter reads it from the transcript.',
  'system/informational': 'The conversation notes a warning from the transcript’s copy.',
  'system/task_updated': 'The background count comes from background_tasks_changed.',
  'system/task_progress': 'The background count comes from background_tasks_changed.',
  'system/task_notification': 'Not shown yet: a background task’s summary.',
  'system/hook_started': 'Hook progress, which the conversation does not show.',
  'system/hook_progress': 'Hook progress, which the conversation does not show.',
  'system/hook_response': 'Not shown yet: a hook’s failure.',
  'system/thinking_tokens': 'An estimate the page does not show.',
  'system/local_command_output': 'Not shown yet: a slash command’s output.',
  'system/files_persisted': 'File bookkeeping.',
  'system/elicitation_complete': 'Follows an elicitation, which Volant Code answers as unsupported.',
  tool_progress: 'Tool detail, which the conversation does not show.',
  tool_use_summary: 'Tool detail, which the conversation does not show.',
  auth_status: 'Sign-in is detected separately; a lapsed sign-in fails the turn.',
  prompt_suggestion: 'The page offers no suggested prompts.',
  keep_alive: 'Carries nothing.',
  'control_request/elicitation': 'Answered unsupported: Volant Code declares no MCP elicitation.',
  'control_request/request_user_dialog': 'Answered unsupported: Volant Code declares no dialogs.',
  'control_request/hook_callback': 'Answered unsupported: Volant Code registers no SDK hooks.',
  'control_request/mcp_message': 'Answered unsupported: Volant Code registers no SDK MCP servers.',
};

/** A line's shape as `STREAM_READ` names it. */
function shapeOf(line: Json): string {
  const subtype = line['type'] === 'system' || line['type'] === 'result' ? line['subtype'] : line['type'] === 'control_request' ? object(line['request'])['subtype'] : undefined;

  return subtype === undefined ? String(line['type']) : `${String(line['type'])}/${String(subtype)}`;
}

/** A command the CLI saw, by the UUID Volant Code gave its message line. */
export interface Command {
  /** The line of its `queued`; null when the replay started after it. */
  queuedSeq: number | null;
  /** The CLI took it: `started`, or its replayed user line. */
  consumed: boolean;
  end: 'completed' | 'cancelled' | null;
}

/** A `can_use_tool` request the CLI sent, by `request_id`. */
export interface ToolRequest {
  requestId: string;
  seq: number;
  toolName: string;
  toolUseId: string | null;
  /** The request as the CLI sent it. */
  request: Json;
  /** A `tool_result` for its `tool_use_id`, or a `control_cancel_request`, followed. */
  settled: boolean;
  /** The reattach `initialize` did not list it, so the CLI has its answer (§5.1 step 5). */
  answered: boolean;
  /** Why it cannot be answered again: an answer's write whose outcome is unknown. */
  unknown?: string;
  /** When Volant Code first read it, for the card; absent until the reader's owner sets it. */
  at?: number;
  /** Its end was reported (`ended`), or Volant Code wrote its answer, so no later line reports one. */
  ended?: boolean;
  /** Volant Code is writing its answer: an end read meanwhile waits in `deferred` until the write's outcome is known. */
  answering?: boolean;
  deferred?: PermissionEnd;
}

/** A tool call of the main agent that runs: its name, the input JSON read so far, and its input once known. */
interface RunningTool {
  name: string;
  json: string;
  input: Json | null;
}

/** The input fields that say what a running tool does, in the order they are looked for. */
const TOOL_INPUTS = ['command', 'file_path', 'notebook_path', 'path', 'pattern', 'url', 'query', 'description', 'skill'];
const PATH_INPUTS = new Set(['file_path', 'notebook_path', 'path']);
/** The most characters of a running tool's input the activity shows, enough to fill the page's one line; a path keeps its end, with the file's name. */
export const ACTIVITY_INPUT_CHARS = 120;

/**
 * What a running tool does, as the turn row shows it (§7): `Bash: npm test`, its input's first line cut at `ACTIVITY_INPUT_CHARS`, a long path by
 * its end; with no report credential.
 */
export function toolActivity(name: string, input: Json | null): string {
  const key = TOOL_INPUTS.find((one) => typeof input?.[one] === 'string' && (input[one] as string).trim() !== '');
  const value = key === undefined ? '' : redactCredentials((input![key] as string).trim().split(/\r?\n/)[0]!.trim());
  const short = value.length <= ACTIVITY_INPUT_CHARS ? value : PATH_INPUTS.has(key!) ? `…${value.slice(-(ACTIVITY_INPUT_CHARS - 1))}` : `${value.slice(0, ACTIVITY_INPUT_CHARS - 1)}…`;

  return short === '' ? name : `${name}: ${short}`;
}

/** The tool whose request is a question to the operator; every other tool's is a permission prompt, ExitPlanMode's included (design §6.1). */
const QUESTION_TOOL = 'AskUserQuestion';
/** Why a request ended that Claude canceled, as an interrupt does. */
export const WITHDRAWN = 'Claude withdrew it, as an interrupt does.';
/** Why a request ended that the reattach found answered while no server followed the session. */
export const ANSWERED_UNSEEN = 'Claude no longer lists this request as pending.';

/** What a line changed that the caller acts on. */
export type StreamChange =
  /** The CLI took or queued the command; `consumed` once it started or was replayed. */
  | { type: 'accepted'; uuid: string; consumed: boolean }
  /** The command was canceled before the CLI consumed it (G-D): its message was not sent. */
  | { type: 'dropped'; uuid: string }
  | { type: 'requests' }
  | { type: 'control'; requestId: string; envelope: Json }
  /**
   * A turn ended; `limit` when it ended at a usage or rate limit, `failure` when it failed otherwise. `marker`: the UUID of the turn's
   * `[Request interrupted by user…]` line, which its transcript line shares and no conversation entry has; null when it had none.
   */
  | { type: 'result'; interrupted: boolean; limit: boolean; failure: string | null; marker: string | null }
  /** A user line the CLI wrote to its transcript, by UUID. */
  | { type: 'replayed'; uuid: string }
  /**
   * The text Claude has written so far of an API message: each text block's, in order. `command`: the command its turn runs for, null in a turn
   * no command started. Only for a message whose every text block was read from its start.
   */
  | { type: 'text'; messageId: string; blocks: string[]; command: string | null }
  /** A text block of an API message ended with this text. */
  | { type: 'block'; messageId: string; text: string }
  /** The running tool changed (`activity`). */
  | { type: 'activity' }
  /** A permission request ended by Claude's own evidence: canceled, its result read without an answer, or answered unseen (design §3.3). */
  | { type: 'ended'; requestId: string; end: PermissionEnd }
  /** A line whose shape is neither in `STREAM_READ` nor in `STREAM_IGNORED`. */
  | { type: 'unknown'; shape: string }
  /** A control request other than `can_use_tool`, which the caller answers as unsupported so the CLI does not wait on it. */
  | { type: 'unsupported'; requestId: string; subtype: string };

/** An interrupt Volant Code sent and the evidence of its settlement (D3). */
interface Interrupt {
  requestId: string;
  answered: boolean;
  result: boolean;
  /** The command it interrupted, whose `cancelled` settles it; null when no command ran, as in a turn a task started. */
  command: string | null;
  canceled: boolean;
}

function object(value: unknown): Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** The tool results a user line carries, by `tool_use_id`. */
function toolResults(line: Json): string[] {
  const content = object(line['message'])['content'];

  return Array.isArray(content) ? content.map(object).filter((part) => part['type'] === 'tool_result').flatMap((part) => (typeof part['tool_use_id'] === 'string' ? [part['tool_use_id']] : [])) : [];
}

/** The UUID of a user line that is Claude Code's interrupt marker, `[Request interrupted by user]` or `… for tool use]`; else null. */
function interruptMarker(line: Json): string | null {
  const content = object(line['message'])['content'];
  const first = Array.isArray(content) ? object(content[0]) : {};

  return first['type'] === 'text' && typeof first['text'] === 'string' && first['text'].startsWith('[Request interrupted by user') ? text(line['uuid']) : null;
}

/** A background task's kind as the terminal's Stop marker names it. */
function taskKind(type: unknown): string {
  return typeof type === 'string' && /agent/i.test(type) ? 'subagent' : typeof type === 'string' && /bash|shell/i.test(type) ? 'shell' : 'other';
}

/**
 * A successful `initialize` answer (D1): `pending_permission_requests` sits on the `response` object beside the inner `response`. Null for an
 * error answer, or one without the list, which recovery takes as no evidence.
 */
export function initializeAnswer(envelope: Json): { pid: number | null; state: unknown; background: number; crons: number; pending: Json[] } | null {
  const response = object(envelope['response']);
  const answer = object(response['response']);
  const work = object(answer['work_in_flight']);

  if (response['subtype'] !== 'success' || !Array.isArray(response['pending_permission_requests'])) {
    return null;
  }

  return {
    pid: typeof answer['pid'] === 'number' ? answer['pid'] : null,
    state: answer['session_state'],
    background: typeof work['background_tasks'] === 'number' ? work['background_tasks'] : 0,
    crons: typeof work['session_crons'] === 'number' ? work['session_crons'] : 0,
    pending: response['pending_permission_requests'].map(object),
  };
}

export class StreamReader {
  readonly commands = new Map<string, Command>();
  readonly requests = new Map<string, ToolRequest>();
  /** The highest seq read, and the floor acked so far. */
  last = 0;
  acked = 0;
  state: { state: LiveState; detail: string | null } | null = null;
  /** The kinds of the background tasks the last `background_tasks_changed` listed. */
  background: string[] = [];
  /** The task IDs of the background subagents the last `background_tasks_changed` listed. */
  #backgroundAgents = new Set<string>();
  /** `session_crons` from the latest `initialize` answer. */
  crons = 0;
  pid: number | null = null;
  /**
   * Each subagent's label by its task ID, from the Agent call its `task_started` names, which a `can_use_tool` request's `agent_id` is taken to
   * equal, as the terminal's background task IDs equal the hooks' `agent_id` (unmeasured for structured legs).
   */
  readonly agents = new Map<string, string>();
  /** `system/init`'s slash commands and skills, from the latest turn. */
  init: { commands: string[]; skills: string[] } | null = null;
  permissionMode: string | null = null;
  /** `system/init`'s Claude Code version. */
  version: string | null = null;
  /**
   * Lines were lost (`gap`) or the replay started after the floor: no quiet point counts until a fresh `initialize` answers idle with nothing
   * pending, or a `result` follows it.
   */
  needsEvidence = false;
  #evidence: 'none' | 'initialized' = 'none';
  /** The command a turn started for, so an interrupt knows which `cancelled` settles it. */
  #running: string | null = null;
  #inTurn = false;
  #limit = false;
  #failure: string | null = null;
  interrupt: Interrupt | null = null;
  /** Messages the CLI replayed, so took, by UUID. */
  readonly #taken = new Set<string>();
  /** The UUID of the interrupt marker line since the last `result`. */
  #marker: string | null = null;
  /**
   * The main agent's text of each API message of the turn, by message ID and block index; `whole` while every block was read from its start, so
   * a replay that starts inside a message, or a gap, never shows a reply cut short.
   */
  readonly #texts = new Map<string, { blocks: Map<number, string>; whole: boolean }>();
  /** The main agent's running tool calls by `tool_use_id`, oldest first, and the tool call of each block that is being written. */
  readonly #tools = new Map<string, RunningTool>();
  readonly #toolBlocks = new Map<string, string>();

  /** Reads one line of the launch's stdout; returns what changed. */
  line(seq: number, raw: string): StreamChange[] {
    this.last = Math.max(this.last, seq);

    let line: Json;

    try {
      line = object(JSON.parse(raw));
    } catch {
      return [];
    }

    const changes: StreamChange[] = [];
    const shape = shapeOf(line);

    if (!STREAM_READ.has(shape) && !Object.hasOwn(STREAM_IGNORED, shape)) {
      changes.push({ type: 'unknown', shape });
    }

    switch (line['type']) {
      case 'command_lifecycle':
        this.#lifecycle(seq, line, changes);
        break;
      case 'control_request':
        this.#request(seq, line, changes);
        break;
      case 'control_cancel_request': {
        const request = this.requests.get(String(line['request_id']));

        if (request !== undefined && !request.settled) {
          request.settled = true;
          this.#end(request, { how: 'withdrawn', why: WITHDRAWN }, changes);
          changes.push({ type: 'requests' });
          this.#afterRequest();
        }

        break;
      }
      case 'control_response': {
        const response = object(line['response']);
        const requestId = text(response['request_id']);

        if (requestId !== null) {
          if (this.interrupt?.requestId === requestId) {
            this.interrupt.answered = true;
          }

          const answer = object(response['response']);

          if (typeof answer['pid'] === 'number') {
            this.pid = answer['pid'];
            this.crons = typeof object(answer['work_in_flight'])['session_crons'] === 'number' ? (object(answer['work_in_flight'])['session_crons'] as number) : 0;
          }

          if (this.#recovery === requestId) {
            this.#recovery = null;
            this.recovered = this.initialized(line, changes);
            changes.push({ type: 'requests' });
          }

          changes.push({ type: 'control', requestId, envelope: line });
        }

        break;
      }
      case 'user':
        this.#marker = interruptMarker(line) ?? this.#marker;
        this.#user(line, changes);
        break;
      case 'stream_event':
        this.#streamEvent(line, changes);
        break;
      case 'assistant':
        if (line['parent_tool_use_id'] == null) this.#begin();
        this.#toolCalls(line, changes);

        if (text(line['error']) === 'rate_limit') {
          this.#limit = true;
        } else if (text(line['error']) !== null) {
          this.#failure = String(line['error']);
        }

        break;
      case 'rate_limit_event':
        if (object(line['rate_limit_info'])['status'] === 'rejected') {
          this.#limit = true;
        }

        break;
      case 'result':
        this.#result(line, changes);
        break;
      case 'system':
        this.#system(line, changes);
        break;
    }

    return changes;
  }

  /**
   * A lost stretch of lines (`gap`), or a reattach after the server went away: what the CLI did meanwhile is known only from a fresh `initialize`,
   * so no quiet point counts before it answers idle with nothing pending, or a `result` follows it (§5.1 step 6, G-R).
   */
  gap(lost = true): void {
    this.needsEvidence = true;
    this.#evidence = 'none';

    // Lines were lost from the texts and the tool calls read so far: the texts wait for their transcript copies, and the running tool is no
    // longer known. A reattach that reads on after the last line read loses none.
    if (lost) {
      for (const text of this.#texts.values()) text.whole = false;
      this.#toolBlocks.clear();
      this.#tools.clear();
    }
  }

  /**
   * The reattach or post-gap `initialize` answer: its pending requests are the open ones; a request read but not listed and not settled was
   * answered before the server went away (§5.1 step 5). Its `session_state` gives the turn state when no line has.
   */
  initialized(envelope: Json, changes: StreamChange[] = []): boolean {
    const answer = initializeAnswer(envelope);

    if (answer === null) {
      return false;
    }

    const listed = new Set(answer.pending.map((one) => text(one['request_id'])).filter((id): id is string => id !== null));

    for (const one of answer.pending) {
      this.#request(this.last, one, []);
    }

    for (const request of this.requests.values()) {
      if (!request.settled && !request.answered && !listed.has(request.requestId)) {
        request.answered = true;
        this.#end(request, { how: 'gone', why: ANSWERED_UNSEEN }, changes);
      }
    }

    this.crons = answer.crons;

    if (answer.background === 0) {
      this.background = [];
    }

    const session = answer.state;

    if (this.state === null || this.needsEvidence) {
      this.state = session === 'running' ? { state: 'running', detail: null } : session === 'requires_action' || this.open().length > 0 ? this.#waiting() : session === 'idle' ? this.#ended() : this.state;
    }

    // Claude answers `requires_action` also when only a background agent's request is open, after the main turn ended.
    this.#inTurn = session === 'running' || (session === 'requires_action' && answer.pending.some((one) => object(one['request'])['agent_id'] == null));

    // An idle answer with nothing pending is the turn end a `result` would give, which an idle session never writes.
    if (this.needsEvidence && session === 'idle' && answer.pending.length === 0 && answer.background === 0 && answer.crons === 0) {
      this.needsEvidence = false;
      this.#evidence = 'none';
    } else if (this.needsEvidence) {
      this.#evidence = 'initialized';
    }

    return true;
  }

  /** Reads the answer to the `initialize` request `requestId` as recovery's snapshot, in stream order with the lines around it (§5.1 step 5). */
  recovering(requestId: string): void {
    this.#recovery = requestId;
  }

  /** Whether the snapshot `recovering` names was read and valid; null while it has not come. */
  recovered: boolean | null = null;
  #recovery: string | null = null;
  /** The open requests: unsettled and not answered. */
  open(): ToolRequest[] {
    return [...this.requests.values()].filter((request) => !request.settled && !request.answered).sort((a, b) => a.seq - b.seq);
  }

  /** Requests Volant Code answered or the CLI has the answer to, whose tool has not run yet. */
  unsettled(): ToolRequest[] {
    return [...this.requests.values()].filter((request) => !request.settled);
  }

  /** Commands that have neither completed nor been canceled. */
  unfinished(): Array<[string, Command]> {
    return [...this.commands].filter(([, command]) => command.end === null);
  }

  /**
   * The highest seq the holder may drop through (§5.1 step 2): below the `queued` line of the oldest unfinished command and every unsettled
   * request, never below what was acked.
   */
  floor(): number {
    const held = [...this.unfinished().map(([, command]) => command.queuedSeq ?? this.acked + 1), ...this.unsettled().map((request) => request.seq)];
    const below = held.length === 0 ? this.last : Math.min(...held) - 1;

    return Math.max(this.acked, below);
  }

  /** Why the launch is not at a quiet point a switch may end it at (§10.1), from its lines alone; null at one. */
  busy(): string | null {
    if (this.needsEvidence) {
      return 'Volant Code may have missed part of the session’s output; wait for its next turn to end.';
    }

    if (this.interrupt !== null) {
      return 'An interrupt has not settled yet.';
    }

    if (this.open().length > 0 || this.unsettled().length > 0) {
      return 'Claude waits on a request, or a tool call it allowed still runs.';
    }

    if (this.#inTurn) {
      return 'A turn runs.';
    }

    if (this.unfinished().length > 0) {
      return 'A message is still queued.';
    }

    return null;
  }

  /** Whether a turn runs now. */
  get inTurn(): boolean {
    return this.#inTurn;
  }

  /** The command running now, which an interrupt ends. */
  get running(): string | null {
    return this.#running;
  }

  /** Starts tracking an interrupt Volant Code sent. */
  interrupting(requestId: string): void {
    // With no turn running, as while only a background agent's request is open, no `result` follows.
    this.interrupt = { requestId, answered: false, result: !this.#inTurn, command: this.#running, canceled: this.#running === null };
  }

  /** Whether the interrupt is settled: its answer, the interrupted turn's `result` and its command's `cancelled` (D3). */
  settled(): boolean {
    const interrupt = this.interrupt;

    return interrupt !== null && interrupt.answered && interrupt.result && interrupt.canceled;
  }

  #lifecycle(seq: number, line: Json, changes: StreamChange[]): void {
    const uuid = text(line['command_uuid']);

    if (uuid === null) {
      return;
    }

    const command = this.commands.get(uuid) ?? { queuedSeq: null, consumed: false, end: null };

    this.commands.set(uuid, command);

    switch (line['state']) {
      case 'queued':
        command.queuedSeq ??= seq;
        changes.push({ type: 'accepted', uuid, consumed: command.consumed });
        break;
      case 'started':
        command.consumed = true;
        this.#running = uuid;
        this.#begin();
        changes.push({ type: 'accepted', uuid, consumed: true });
        break;
      case 'completed':
        command.end = 'completed';
        break;
      case 'cancelled':
        command.end = 'cancelled';

        if (this.interrupt?.command === uuid) {
          this.interrupt.canceled = true;
        }

        // Only on evidence that the CLI queued it and never took it, read without a gap since (G-D); anything less leaves its delivery as it is.
        if (command.queuedSeq !== null && !command.consumed && !this.#taken.has(uuid) && !this.needsEvidence) {
          changes.push({ type: 'dropped', uuid });
        }

        break;
    }

    if (command.end !== null && this.#running === uuid) {
      this.#running = null;
    }
  }

  #request(seq: number, line: Json, changes: StreamChange[]): void {
    const requestId = text(line['request_id']);
    const request = object(line['request']);

    if (requestId !== null && request['subtype'] !== 'can_use_tool') {
      changes.push({ type: 'unsupported', requestId, subtype: String(request['subtype']) });
    }

    if (requestId === null || request['subtype'] !== 'can_use_tool' || this.requests.has(requestId)) {
      return;
    }

    this.requests.set(requestId, { requestId, seq, toolName: text(request['tool_name']) ?? '', toolUseId: text(request['tool_use_id']), request, settled: false, answered: false });
    if (request['agent_id'] == null) this.#begin();
    this.state = this.#waiting();
    changes.push({ type: 'requests' });
  }

  #user(line: Json, changes: StreamChange[]): void {
    const uuid = text(line['uuid']);

    if (line['isReplay'] === true && uuid !== null) {
      const command = this.commands.get(uuid);

      // Taken whether or not its lifecycle lines were read.
      this.#taken.add(uuid);

      if (command !== undefined && !command.consumed) {
        command.consumed = true;
        changes.push({ type: 'accepted', uuid, consumed: true });
      }

      changes.push({ type: 'replayed', uuid });
    }

    const settledNow = toolResults(line);

    if (settledNow.length > 0 && line['parent_tool_use_id'] == null) {
      this.#untrack(changes, () => {
        for (const id of settledNow) this.#tools.delete(id);
      });
    }

    if (settledNow.length > 0) {
      let any = false;

      for (const request of this.requests.values()) {
        if (!request.settled && request.toolUseId !== null && settledNow.includes(request.toolUseId)) {
          request.settled = true;
          any = true;
          this.#end(request, { how: 'result' }, changes);
        }
      }

      if (any) {
        changes.push({ type: 'requests' });
        this.#afterRequest();
      }
    }
  }

  #system(line: Json, changes: StreamChange[]): void {
    if (line['subtype'] === 'init' || line['subtype'] === 'status') this.permissionMode = text(line['permissionMode']) ?? this.permissionMode;
    switch (line['subtype']) {
      case 'status':
        if (line['status'] === 'requesting') {
          this.#begin();

          if (this.open().length === 0) {
            this.state = { state: 'running', detail: null };
          }
        }

        break;
      case 'api_retry':
        // The CLI's own retries, shown as the state detail; Volant Code retries nothing (§9).
        this.#begin();

        if (this.open().length === 0) {
          this.state = { state: 'running', detail: `Retrying the API request (${String(line['attempt'] ?? '?')} of ${String(line['max_retries'] ?? '?')})` };
        }

        break;
      case 'init':
        this.version = text(line['claude_code_version']) ?? this.version;
        this.init = {
          commands: Array.isArray(line['slash_commands']) ? line['slash_commands'].filter((one): one is string => typeof one === 'string') : [],
          skills: Array.isArray(line['skills']) ? line['skills'].filter((one): one is string => typeof one === 'string') : [],
        };
        break;
      case 'task_started':
        this.#agent(line);
        break;
      case 'background_tasks_changed':
        // A level signal: the set is replaced on each event (D4).
        this.background = Array.isArray(line['tasks']) ? line['tasks'].map((task) => taskKind(object(task)['task_type'])) : [];
        this.#backgroundAgents = new Set((Array.isArray(line['tasks']) ? line['tasks'] : []).map(object).flatMap((task) => (taskKind(task['task_type']) === 'subagent' && typeof task['task_id'] === 'string' ? [task['task_id']] : [])));
        break;
    }
  }

  #result(line: Json, changes: StreamChange[]): void {
    const interrupted = this.interrupt !== null && line['subtype'] === 'error_during_execution';
    const limit = this.#limit || line['terminal_reason'] === 'blocking_limit';
    const errors = Array.isArray(line['errors']) ? line['errors'].filter((one): one is string => typeof one === 'string') : [];
    const failed = line['is_error'] === true && !interrupted && !limit;
    const failure = failed ? ([this.#failure, errors[0] ?? (typeof line['api_error_status'] === 'number' ? `API error ${line['api_error_status']}` : null)].filter(Boolean).join(': ') || 'error') : null;

    if (this.interrupt !== null) {
      this.interrupt.result = true;
    }

    this.#inTurn = false;
    // A background agent's open permission request keeps the session waiting after the main turn ends.
    this.state = limit ? { state: 'failed', detail: RATE_LIMITED } : this.open().some((one) => one.toolName !== QUESTION_TOOL) ? this.#waiting() : failure !== null ? { state: 'failed', detail: failure } : this.#ended();
    this.#limit = false;
    this.#failure = null;

    if (this.#evidence === 'initialized') {
      this.needsEvidence = false;
      this.#evidence = 'none';
    }

    changes.push({ type: 'result', interrupted, limit, failure, marker: this.#marker });
    this.#marker = null;
    this.#texts.clear();
    this.#toolBlocks.clear();
    this.#untrack(changes, () => this.#tools.clear());
  }

  /** What the running turn does now: its newest running tool call, or null. */
  activity(): string | null {
    const tool = [...this.#tools.values()].at(-1);

    return tool === undefined ? null : toolActivity(tool.name, tool.input);
  }

  /** Changes the running tools and reports `activity` when what the turn row shows changed. */
  #untrack(changes: StreamChange[], change: () => void): void {
    const before = this.activity();

    change();

    if (this.activity() !== before) {
      changes.push({ type: 'activity' });
    }
  }

  /** A partial message event of the main agent (`--include-partial-messages`): text deltas and tool calls; a subagent's events are not this session's replies. */
  #streamEvent(line: Json, changes: StreamChange[]): void {
    const event = object(line['event']);
    const messageId = text(line['api_message_id']) ?? text(object(event['message'])['id']);
    const index = typeof event['index'] === 'number' ? event['index'] : null;

    if (line['parent_tool_use_id'] != null || messageId === null) {
      return;
    }

    const block = `${messageId}:${String(index)}`;

    switch (event['type']) {
      case 'message_start':
        // Only a message read from its start shows its text: a replay that starts at a later block would show that block as the whole reply.
        this.#texts.set(messageId, { blocks: new Map<number, string>(), whole: true });
        break;
      case 'content_block_start': {
        const content = object(event['content_block']);

        if (content['type'] === 'tool_use' && typeof content['id'] === 'string') {
          const id = content['id'];

          this.#toolBlocks.set(block, id);
          this.#untrack(changes, () => this.#tools.set(id, { name: text(content['name']) ?? 'a tool', json: '', input: null }));
        } else if (content['type'] === 'text' && index !== null) {
          const message = this.#texts.get(messageId) ?? { blocks: new Map<number, string>(), whole: false };

          this.#texts.set(messageId, message);
          message.blocks.set(index, typeof content['text'] === 'string' ? content['text'] : '');
        }

        break;
      }
      case 'content_block_delta': {
        const delta = object(event['delta']);

        if (delta['type'] === 'text_delta' && typeof delta['text'] === 'string' && index !== null) {
          const message = this.#texts.get(messageId) ?? { blocks: new Map<number, string>(), whole: false };

          this.#texts.set(messageId, message);
          // A block whose start was not read is missing its beginning.
          message.whole &&= message.blocks.has(index);
          message.blocks.set(index, (message.blocks.get(index) ?? '') + delta['text']);

          if (message.whole) {
            changes.push({ type: 'text', messageId, blocks: [...message.blocks.keys()].sort((a, b) => a - b).map((one) => message.blocks.get(one)!), command: this.#running });
          }
        } else if (delta['type'] === 'input_json_delta' && typeof delta['partial_json'] === 'string') {
          const tool = this.#tools.get(this.#toolBlocks.get(block) ?? '');

          if (tool !== undefined) tool.json += delta['partial_json'];
        }

        break;
      }
      case 'content_block_stop': {
        const id = this.#toolBlocks.get(block);
        const tool = id === undefined ? undefined : this.#tools.get(id);

        this.#toolBlocks.delete(block);

        // A finished text block, which Claude Code's terminal draws as it stands, whatever the page was last shown.
        const finished = index === null ? undefined : this.#texts.get(messageId);

        if (finished?.whole === true && finished.blocks.has(index!)) {
          changes.push({ type: 'block', messageId, text: finished.blocks.get(index!)! });
        }

        if (tool !== undefined && tool.input === null) {
          this.#untrack(changes, () => {
            try {
              tool.input = object(JSON.parse(tool.json));
            } catch {
              tool.input = {};
            }
          });
        }

        break;
      }
    }
  }

  /** The tool calls an `assistant` line of the main agent finished, with their whole input. */
  #toolCalls(line: Json, changes: StreamChange[]): void {
    const content = object(line['message'])['content'];

    if (line['parent_tool_use_id'] != null || !Array.isArray(content)) {
      return;
    }

    for (const part of content.map(object)) {
      if (part['type'] === 'tool_use' && typeof part['id'] === 'string') {
        const id = part['id'];
        const known = this.#tools.get(id);

        this.#untrack(changes, () => this.#tools.set(id, { name: text(part['name']) ?? known?.name ?? 'a tool', json: known?.json ?? '', input: object(part['input']) }));
      }
    }
  }

  /**
   * A turn begins: on `started`, `status requesting`, or the main agent's first `assistant` or request, since a task's end starts a turn with no
   * command (D4). A subagent's lines start none: a background agent writes on after the main turn's `result`, and an interrupt then gets no `result`.
   */
  #begin(): void {
    if (!this.#inTurn || this.state?.state !== 'running') {
      this.#inTurn = true;

      if (this.open().length === 0) {
        this.state = { state: 'running', detail: null };
      }
    }
  }

  #afterRequest(): void {
    this.state = this.open().length > 0 ? this.#waiting() : this.#inTurn ? { state: 'running', detail: null } : this.state?.state === 'waiting' ? this.#ended() : this.state;
  }

  /** The waiting state of the open requests: a permission prompt while any is one, else a question for AskUserQuestion. */
  #waiting(): { state: LiveState; detail: string | null } {
    return { state: 'waiting', detail: this.open().some((one) => one.toolName !== QUESTION_TOOL) ? PERMISSION_PROMPT : null };
  }

  /** Reports a permission request's end once; a question's end and one Volant Code answered are not reported, and one read during an answer's write waits for it. */
  #end(request: ToolRequest, end: PermissionEnd, changes: StreamChange[]): void {
    if (request.ended === true || request.toolName === QUESTION_TOOL) {
      return;
    }

    if (request.answering === true) {
      request.deferred ??= end;
      return;
    }

    request.ended = true;
    changes.push({ type: 'ended', requestId: request.requestId, end });
  }

  /** The subagents the leg shows working: its background subagents, and its Agent calls not yet answered. */
  runningAgents(): ClaudeRunning {
    return { tasks: this.#backgroundAgents, agentCalls: new Set([...this.#tools].flatMap(([id, tool]) => (tool.name === 'Agent' || tool.name === 'Task' ? [id] : []))), recent: null };
  }

  /** A subagent's task: its label from the Agent call that started it, by the call's `subagent_type`. */
  #agent(line: Json): void {
    const task = text(line['task_id']);
    const type = this.#tools.get(text(line['tool_use_id']) ?? '')?.input?.['subagent_type'];

    if (task !== null && /agent/i.test(String(line['task_type'] ?? ''))) {
      this.agents.set(task, typeof type === 'string' && type.trim() !== '' ? `${type.trim()} agent` : 'subagent');
    }
  }

  /** The state after a turn: idle, whatever background work still runs (§9, D4), which `background` counts apart. */
  #ended(): { state: LiveState; detail: string | null } {
    return { state: 'idle', detail: null };
  }

  /** Volant Code wrote the operator's answer to the request: its card closes and the turn runs on until its tool's result settles it. */
  answer(requestId: string): void {
    const request = this.requests.get(requestId);

    if (request !== undefined) {
      request.answered = true;
      request.ended = true;
      this.#afterRequest();
    }
  }

  /** Forgets a settled or abandoned interrupt. */
  clearInterrupt(): void {
    this.interrupt = null;
  }
}
