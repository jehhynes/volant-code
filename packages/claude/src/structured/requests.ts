import { t } from '@volant/shared/language/serverTexts';
import type { PlainKey } from '@volant/shared/language/texts';
import type { DecisionKind, PermissionAnswer, PermissionRequest } from '@volant/domain/contract/permission';
import type { NativeRequest } from '@volant/shared/routes/sessionRoutes';
import type { PermissionDecision } from '@volant/shared/conversation/permission';
import { requestDetail, requestSummary } from '../terminal/permissions.js';
import type { ToolRequest } from './stream.js';

type Json = Record<string, unknown>;

/** The message a Deny sends, which Claude reads as the tool's result (§8). */
export const DENIED = 'The operator denied this in Volant Code.';
/** The message Keep planning sends. */
export const KEEP_PLANNING = 'The operator wants to keep planning.';
/** The only tool whose request is a question to the operator rather than a permission prompt. */
const QUESTION_TOOL = 'AskUserQuestion';
/** The key of where a suggestion's destination keeps its rules, as a card's label names it; a destination not here is never offered. */
const PLACES: Record<string, PlainKey> = {
  localSettings: 'claude.place.project.label',
  projectSettings: 'claude.place.shared.label',
  userSettings: 'claude.place.user.label',
  session: 'claude.place.session.label',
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
    title: questions.length === 1 ? t('claude.asks.label') : t('claude.asksSome.label'),
    kind: questions.length === 0 ? 'unsupported' : 'question',
    questions: questions.map((one, index) => ({ id: `q${index}`, question: one.question, options: one.options, ...(one.multiple ? { multiple: true as const } : {}) })),
    decisions: [],
  };
}

/** A rule a lasting answer keeps: a tool, with its content when Claude gave one. */
interface Rule {
  toolName: string;
  ruleContent?: string;
}

/**
 * A rule suggestion Claude offers to keep, checked member by member: `addRules` that allow, or `addDirectories`, at a destination a card can
 * name. Its label and the answer's `updatedPermissions` are both built from this value, so the answer sends exactly what the card says.
 */
type Lasting =
  | { type: 'addRules'; rules: Rule[]; behavior: 'allow'; destination: string }
  | { type: 'addDirectories'; directories: string[]; destination: string };

/** A label shows each rule and folder in a code span, which cannot hold a backtick: one with a backtick is not offered rather than shown altered. */
const spannable = (value: string): boolean => !value.includes('`');

/** A suggestion as a lasting change, or null when any of its members cannot be named on the card. */
function checked(suggestion: Json): Lasting | null {
  const destination = suggestion['destination'];

  if (typeof destination !== 'string' || !Object.hasOwn(PLACES, destination)) {
    return null;
  }

  if (suggestion['type'] === 'addDirectories') {
    const folders = Array.isArray(suggestion['directories']) ? suggestion['directories'] : [];

    return folders.length > 0 && folders.every((one) => text(one) !== null && spannable(one as string)) ? { type: 'addDirectories', directories: folders as string[], destination } : null;
  }

  const behavior = suggestion['behavior'];
  const rules = Array.isArray(suggestion['rules']) ? suggestion['rules'] : [];
  const parsed = rules.map((one): Rule | null => {
    const rule = object(one);
    const tool = text(rule['toolName']);
    const content = rule['ruleContent'];

    if (tool === null || !spannable(tool) || (content !== undefined && (text(content) === null || !spannable(content as string)))) {
      return null;
    }

    return content === undefined ? { toolName: tool } : { toolName: tool, ruleContent: content as string };
  });

  if ((behavior !== undefined && behavior !== 'allow') || parsed.length === 0 || parsed.some((one) => one === null)) {
    return null;
  }

  // Claude's PermissionUpdate requires a behavior; an absent one allows, as the card says.
  return { type: 'addRules', rules: parsed as Rule[], behavior: 'allow', destination };
}

/**
 * The suggestions an allow-always answer sends back as `updatedPermissions`, as one set; none when Claude asks not to offer them
 * (`suppress_always_allow_rule`, `auto_mode_unchecked`), or when any member of them names a rule or a place the card cannot say.
 */
function lasting(request: ToolRequest): Lasting[] {
  const body = request.request;
  const suggestions = Array.isArray(body['permission_suggestions']) ? body['permission_suggestions'].map(object) : [];

  if (body['suppress_always_allow_rule'] === true || body['auto_mode_unchecked'] === true) {
    return [];
  }

  // A mode change is never offered (design §3.2), nor sent.
  const kept = suggestions.filter((one) => one['type'] === 'addRules' || one['type'] === 'addDirectories').map(checked);

  return kept.every((one) => one !== null) ? kept : [];
}

/** What a suggestion keeps, as the label names it: each rule, or each folder. */
function items(suggestion: Lasting): string[] {
  if (suggestion.type === 'addDirectories') {
    return suggestion.directories.map((one) => t('claude.folder.label', { folder: code(one) }));
  }

  // A Bash rule is its command pattern, as Claude Code's terminal names it; another tool's rule names the tool.
  return suggestion.rules.map(({ toolName, ruleContent }) => code(ruleContent === undefined ? toolName : toolName === 'Bash' ? ruleContent : `${toolName}(${ruleContent})`));
}

/** `a`, `a and b`, `a, b and c`. */
function list(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join('') : t('common.namesAnd.label', { first: parts.slice(0, -1).join(', '), last: parts.at(-1)! });
}

/** An allow-always button: each rule and folder with where it is kept, "Allow `echo a *` in this project and the folder `C:\repo` for this session". */
function lastingLabel(suggestions: readonly Lasting[]): string {
  const places = new Map<string, string[]>();

  for (const one of suggestions) places.set(one.destination, [...(places.get(one.destination) ?? []), ...items(one)]);

  return t('claude.allow.label', { what: list([...places].map(([place, kept]) => `${list(kept)} ${t(PLACES[place]!)}`)) });
}

/** A request's suggestion set, so other open requests with the same tool and set are known when its rules are saved. */
export function lastingKey(request: ToolRequest): string | null {
  const offered = lasting(request);

  return offered.length === 0 ? null : JSON.stringify([request.toolName, offered]);
}

/** The answers a permission request offers: allow once, its suggestions kept where Claude says, and Deny with words. */
function decisions(request: ToolRequest): PermissionDecision[] {
  if (request.toolName === 'ExitPlanMode') {
    return [
      { id: 'allow', kind: 'allow-once', label: t('claude.plan.approve.label') },
      { id: 'deny', kind: 'deny', label: t('claude.plan.keep.label'), reason: { placeholder: t('claude.plan.change.placeholder') } },
    ];
  }

  const offered = lasting(request);
  const always: PermissionDecision[] = offered.length === 0 ? [] : [{ id: 'always', kind: 'allow-always', label: lastingLabel(offered) }];

  return [{ id: 'allow', kind: 'allow-once', label: t('harness.allowOnce.label') }, ...always, { id: 'deny', kind: 'deny', label: t('harness.deny.label'), reason: { placeholder: t('harness.denyReason.placeholder') } }];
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
  const why = [body['auto_mode_unchecked'] === true ? t('claude.autoUncheckedCall.note') : text(body['decision_reason']), context.covered.has(request.requestId) ? t('claude.mayCover.note') : null].filter((one) => one !== null).join(' ');

  return {
    id: permissionId(launch, request.requestId),
    tool: text(body['display_name']) ?? (request.toolName || 'a tool'),
    summary: request.toolName === 'ExitPlanMode' ? (plan?.split('\n').map((line) => line.replace(/^#+\s*/, '').trim()).find((line) => line !== '') ?? t('claude.plan.leave.label')) : requestSummary({ tool: request.toolName, input }),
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
    throw new Error(t('harness.chooseOfferedAnswer.error'));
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
    throw new Error(t('session.reloadToAnswer.error'));
  }

  questionsOf(input).forEach((one, index) => {
    const value = text(given[`q${index}`]);

    if (value === null) {
      throw new Error(t('conversation.answer.first.note', { question: one.question }));
    }

    answers[one.question] = value;
  });

  return respond(request, { behavior: 'allow', updatedInput: { ...input, answers } });
}

/**
 * The `control_response` giving a permission request the operator's answer (design §6.1): Allow once; its suggestions as `updatedPermissions`,
 * the whole set as Claude offered it, never a mode change; or Deny with the operator's words after the fixed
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

  return respond(request, { behavior: 'allow', updatedInput: input, updatedPermissions: lasting(request) });
}
