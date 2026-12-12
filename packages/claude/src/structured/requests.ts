import type { DecisionKind, PermissionAnswer, PermissionRequest } from '@volant/domain/contract/permission';
import type { NativeRequest, PermissionDecision } from '@volant/shared/routes/sessionRoutes';
import { requestDetail, requestSummary } from '../terminal/permissions.js';
import type { ToolRequest } from './stream.js';

type Json = Record<string, unknown>;

/** The message a Deny sends, which Claude reads as the tool's result (§8). */
export const DENIED = 'The operator denied this in Volant Code.';
/** The message Keep planning sends. */
export const KEEP_PLANNING = 'The operator wants to keep planning.';
/**
 * Whether a permission card whose rules Claude would keep in a file also offers them for this session only, written nowhere (design open
 * question 5, built as its recommendation until the operator decides).
 */
export const SESSION_ALLOW = true;
/** The note on another open card of the same tool and suggestions after the operator saved their rules. */
export const MAY_COVER = 'The rule you just saved may cover this.';
/** Why a request may have been asked when auto mode could not check the call itself. */
const AUTO_UNCHECKED = 'Auto mode could not check this call.';
/** The only tool whose request is a question to the operator rather than a permission prompt. */
const QUESTION_TOOL = 'AskUserQuestion';
/** Where a suggestion's destination keeps its rules, as a card's label names it; a destination not here is never offered. */
const PLACES: Record<string, string> = {
  localSettings: 'in this project',
  projectSettings: "in this project's shared settings",
  userSettings: 'in your user settings',
  session: 'for this session',
};

function object(value: unknown): Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** A label's code span. */
const code = (value: string): string => `\`${value}\``;

/** Whether a request is AskUserQuestion's questions, which stay a native request; every other tool's is a permission request. */
export function isQuestion(request: ToolRequest): boolean {
  return request.toolName === QUESTION_TOOL;
}

/** AskUserQuestion's questions, each with its option labels. */
function questionsOf(input: Json): Array<{ question: string; options: string[]; multiple: boolean }> {
  const questions = Array.isArray(input['questions']) ? input['questions'].map(object) : [];

  return questions.flatMap((one) => {
    const question = text(one['question']);
    const options = (Array.isArray(one['options']) ? one['options'] : []).map((option) => text(object(option)['label']) ?? text(option)).filter((label): label is string => label !== null);

    return question === null ? [] : [{ question, options, multiple: one['multiSelect'] === true }];
  });
}

/**
 * AskUserQuestion's `can_use_tool` request as the page's question card (§8). `uncertain` names why it cannot be answered, as after a reattach
 * whose `initialize` failed.
 */
export function nativeRequest(request: ToolRequest, uncertain: string | null): NativeRequest {
  const questions = questionsOf(object(request.request['input']));

  return {
    shape: 'request',
    id: request.requestId,
    ...(uncertain === null ? {} : { uncertain }),
    title: questions.length === 1 ? 'Claude asks you' : 'Claude asks you some questions',
    kind: questions.length === 0 ? 'unsupported' : 'question',
    questions: questions.map((one, index) => ({ id: `q${index}`, question: one.question, options: one.options, ...(one.multiple ? { multiple: true as const } : {}) })),
    decisions: [],
  };
}

/** A rule suggestion Claude offers to keep: `addRules` that allow, or `addDirectories`, at a destination a card can name. */
type Lasting = Json & { destination: string };

/**
 * The suggestions an allow-always answer sends back as `updatedPermissions`, as one set; none when Claude asks not to offer them
 * (`suppress_always_allow_rule`, `auto_mode_unchecked`), or when any of them names a rule or a place the card cannot say.
 */
function lasting(request: ToolRequest): Lasting[] {
  const body = request.request;
  const suggestions = Array.isArray(body['permission_suggestions']) ? body['permission_suggestions'].map(object) : [];

  if (body['suppress_always_allow_rule'] === true || body['auto_mode_unchecked'] === true) {
    return [];
  }

  // A mode change is never offered (design §3.2); other suggestions go back as Claude gave them.
  const kept = suggestions.filter((one) => one['type'] === 'addRules' || one['type'] === 'addDirectories');
  // A label shows each rule in a code span, which cannot hold a backtick: a rule with one is not offered rather than shown altered.
  const named = kept.every((one) => typeof one['destination'] === 'string' && PLACES[one['destination']] !== undefined && items(one).length > 0 && !items(one).some((item) => item.slice(item.indexOf('`') + 1, -1).includes('`')) && (one['type'] !== 'addRules' || (one['behavior'] ?? 'allow') === 'allow'));

  return named ? (kept as Lasting[]) : [];
}

/** What a suggestion keeps, as the label names it: each rule, or each folder. */
function items(suggestion: Json): string[] {
  if (suggestion['type'] === 'addDirectories') {
    const folders = Array.isArray(suggestion['directories']) ? suggestion['directories'].filter((one): one is string => text(one) !== null) : [];

    return folders.map((one) => `the folder ${code(one)}`);
  }

  const rules = Array.isArray(suggestion['rules']) ? suggestion['rules'].map(object) : [];

  return rules.flatMap((rule) => {
    const tool = text(rule['toolName']);
    const content = text(rule['ruleContent']);

    // A Bash rule is its command pattern, as Claude Code's terminal names it; another tool's rule names the tool.
    return tool === null ? [] : [code(content === null ? tool : tool === 'Bash' ? content : `${tool}(${content})`)];
  });
}

/** `a`, `a and b`, `a, b and c`. */
function list(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)!}`;
}

/** An allow-always button: each rule and folder with where it is kept, "Allow `echo a *` in this project and the folder `C:\repo` for this session". */
function lastingLabel(suggestions: readonly Lasting[]): string {
  const places = new Map<string, string[]>();

  for (const one of suggestions) places.set(one.destination, [...(places.get(one.destination) ?? []), ...items(one)]);

  return `Allow ${list([...places].map(([place, kept]) => `${list(kept)} ${PLACES[place]!}`))}`;
}

/** The suggestions with every destination made the session, so Claude keeps them for this session and writes no file. */
const forSession = (suggestions: readonly Lasting[]): Lasting[] => suggestions.map((one) => ({ ...one, destination: 'session' }));

/** A request's suggestion set, so other open requests with the same tool and set are known when its rules are saved. */
export function lastingKey(request: ToolRequest): string | null {
  const offered = lasting(request);

  return offered.length === 0 ? null : JSON.stringify([request.toolName, offered]);
}

/** The answers a permission request offers: allow once, its suggestions kept (for the session too, by `SESSION_ALLOW`), and Deny with words. */
function decisions(request: ToolRequest): PermissionDecision[] {
  if (request.toolName === 'ExitPlanMode') {
    return [
      { id: 'allow', kind: 'allow-once', label: 'Approve plan' },
      { id: 'deny', kind: 'deny', label: 'Keep planning', reason: { placeholder: 'What to change in the plan (optional)' } },
    ];
  }

  const offered = lasting(request);
  const always: PermissionDecision[] = offered.length === 0 ? [] : [{ id: 'always', kind: 'allow-always', label: lastingLabel(offered) }];
  // One button when Claude already keeps every rule for the session only.
  const session: PermissionDecision[] = SESSION_ALLOW && offered.some((one) => one.destination !== 'session') ? [{ id: 'session', kind: 'allow-always', label: lastingLabel(forSession(offered)) }] : [];

  return [{ id: 'allow', kind: 'allow-once', label: 'Allow once' }, ...session, ...always, { id: 'deny', kind: 'deny', label: 'Deny', reason: { placeholder: 'Reason for Deny (optional)' } }];
}

/** A structured request's permission ID: unique in the session, since a launch's request IDs are never reused. */
export function permissionId(launch: string, requestId: string): string {
  return `${launch}:${requestId}`;
}

/** What the page's card knows of a structured leg beyond the request: its subagents' labels, the requests a saved rule may cover, and why it cannot answer. */
export interface CardContext {
  /** Each subagent's label by its `agent_id`, as its task named it. */
  agents: ReadonlyMap<string, string>;
  /** The request IDs that were open when the operator saved another request's same suggestion set. */
  covered: ReadonlySet<string>;
  /** Why the request cannot be answered now, as while a reattach checks it; null while it can. */
  uncertain: string | null;
}

/**
 * A `can_use_tool` request of any tool but AskUserQuestion as the page's permission card (design §3, §6.1): who asks, from `agent_id`; why, from
 * `decision_reason`; allow-always from Claude's suggestions; ExitPlanMode's plan with Approve plan and Keep planning.
 */
export function permissionRequest(request: ToolRequest, launch: string, since: number, context: CardContext): PermissionRequest {
  const body = request.request;
  const input = body['input'];
  const plan = request.toolName === 'ExitPlanMode' ? text(object(input)['plan']) : null;
  const agent = text(body['agent_id']);
  const why = [body['auto_mode_unchecked'] === true ? AUTO_UNCHECKED : text(body['decision_reason']), context.covered.has(request.requestId) ? MAY_COVER : null].filter((one) => one !== null).join(' ');

  return {
    id: permissionId(launch, request.requestId),
    tool: text(body['display_name']) ?? (request.toolName || 'a tool'),
    summary: request.toolName === 'ExitPlanMode' ? (plan?.split('\n').map((line) => line.replace(/^#+\s*/, '').trim()).find((line) => line !== '') ?? 'Leave plan mode') : requestSummary({ tool: request.toolName, input }),
    detail: plan ?? requestDetail({ input }),
    asker: agent === null ? { kind: 'main' } : { kind: 'agent', label: context.agents.get(agent) ?? 'subagent' },
    why: why === '' ? null : why,
    since,
    expires: null,
    decisions: context.uncertain === null ? decisions(request) : [],
    // A structured session has no Console, and its mode changes are never offered.
    more: false,
    notNow: context.uncertain,
  };
}

/** The kind of the answer a decision ID gives a permission request; throws for an ID it does not offer. */
export function decisionKind(request: ToolRequest, decision: string): DecisionKind {
  const offered = decisions(request).find((one) => one.id === decision);

  if (offered === undefined) {
    throw new Error('Choose one of the offered answers.');
  }

  return offered.kind;
}

function respond(request: ToolRequest, response: Json): object {
  return { type: 'control_response', response: { subtype: 'success', request_id: request.requestId, response } };
}

/**
 * The `control_response` answering AskUserQuestion with each question's answer by its ID, given to Claude as `updatedInput.answers` by
 * question text (§8). Throws for an answer of another shape, and for a permission request, which a page of an older build answers this way.
 */
export function answerLine(request: ToolRequest, answer: unknown): object {
  const input = object(request.request['input']);
  const given = object(answer);
  const answers: Record<string, string> = {};

  if (!isQuestion(request)) {
    throw new Error('Reload the page to answer this prompt.');
  }

  questionsOf(input).forEach((one, index) => {
    const value = text(given[`q${index}`]);

    if (value === null) {
      throw new Error(`Answer "${one.question}" first.`);
    }

    answers[one.question] = value;
  });

  return respond(request, { behavior: 'allow', updatedInput: { ...input, answers } });
}

/**
 * The `control_response` giving a permission request the operator's answer (design §6.1): Allow once; its suggestions as `updatedPermissions`,
 * the whole set, never a mode change, kept where Claude offered or for the session only; or Deny with the operator's words after the fixed
 * message's opening (§16 q7). Throws for a decision it does not offer.
 */
export function permissionLine(request: ToolRequest, answer: PermissionAnswer): object {
  const input = object(request.request['input']);
  const kind = decisionKind(request, answer.decision);

  if (kind === 'deny') {
    // Claude reads the words after the fixed message's opening, which says the operator denied it; Haiku read the words alone as a failed call
    // and asked again with another command. Blank words send the fixed message.
    const fixed = request.toolName === 'ExitPlanMode' ? KEEP_PLANNING : DENIED;
    const words = answer.reason?.trim() ?? '';

    return respond(request, { behavior: 'deny', message: words === '' ? fixed : `${fixed.slice(0, -1)}: ${words}` });
  }

  if (kind === 'allow-once') {
    return respond(request, { behavior: 'allow', updatedInput: input });
  }

  const offered = lasting(request);

  return respond(request, { behavior: 'allow', updatedInput: input, updatedPermissions: answer.decision === 'session' ? forSession(offered) : offered });
}
