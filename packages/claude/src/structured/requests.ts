import type { NativeRequest } from '@volant/shared/routes/sessionRoutes';
import type { ToolRequest } from './stream.js';

type Json = Record<string, unknown>;

/** The message a Deny sends, which Claude reads as the tool's result (§8). */
export const DENIED = 'The operator denied this in Volant Code.';
/** The message Keep planning sends. */
export const KEEP_PLANNING = 'The operator wants to keep planning.';
// Deny and Keep planning take the operator's words for Claude in the card's field (§16 q7).
const PERMISSION_DECISIONS = [
  { id: 'allow', label: 'Allow' },
  { id: 'deny', label: 'Deny', reason: 'Reason for Deny (optional)' },
];
const PLAN_DECISIONS = [
  { id: 'allow', label: 'Approve plan' },
  { id: 'deny', label: 'Keep planning', reason: 'What to change in the plan (optional)' },
];

function object(value: unknown): Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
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

/** What a permission card says the tool would do: its command, file or edit, else Claude's description of it. */
function permissionTitle(request: Json): string {
  const input = object(request['input']);
  const name = text(request['display_name']) ?? text(request['tool_name']) ?? 'A tool';
  const what = text(input['command']) ?? text(input['file_path']) ?? text(input['path']) ?? text(input['url']) ?? text(request['description']) ?? text(input['description']);

  return what === null ? `Claude asks to use ${name}.` : `${name}: ${what}`;
}

/**
 * A `can_use_tool` request as the page's card (§8): AskUserQuestion as questions, ExitPlanMode as the plan with Approve plan and Keep planning,
 * any other tool as a permission with Allow and Deny. `uncertain` names why it cannot be answered, as after a reattach whose `initialize` failed.
 */
export function nativeRequest(request: ToolRequest, uncertain: string | null): NativeRequest {
  const body = request.request;
  const input = object(body['input']);
  const base = { shape: 'request' as const, id: request.requestId, ...(uncertain === null ? {} : { uncertain }) };

  if (request.toolName === 'AskUserQuestion') {
    const questions = questionsOf(input);

    return {
      ...base,
      title: questions.length === 1 ? 'Claude asks you' : 'Claude asks you some questions',
      kind: questions.length === 0 ? 'unsupported' : 'question',
      questions: questions.map((one, index) => ({ id: `q${index}`, question: one.question, options: one.options, ...(one.multiple ? { multiple: true as const } : {}) })),
      decisions: [],
    };
  }

  if (request.toolName === 'ExitPlanMode') {
    return { ...base, title: text(input['plan']) ?? 'Claude asks to leave plan mode.', kind: 'permission', questions: [], decisions: uncertain === null ? PLAN_DECISIONS : [] };
  }

  return { ...base, title: permissionTitle(body), kind: 'permission', questions: [], decisions: uncertain === null ? PERMISSION_DECISIONS : [] };
}

/**
 * The `control_response` answering a request with the operator's `answer`: a decision's ID for a permission or a plan, or each question's
 * answer by its ID for AskUserQuestion, given to Claude as `updatedInput.answers` by question text (§8). Throws for an answer of another shape.
 */
export function answerLine(request: ToolRequest, answer: unknown): object {
  const input = object(request.request['input']);
  const respond = (response: Json) => ({ type: 'control_response', response: { subtype: 'success', request_id: request.requestId, response } });

  if (request.toolName === 'AskUserQuestion') {
    const given = object(answer);
    const answers: Record<string, string> = {};

    questionsOf(input).forEach((one, index) => {
      const value = text(given[`q${index}`]);

      if (value === null) {
        throw new Error(`Answer "${one.question}" first.`);
      }

      answers[one.question] = value;
    });

    return respond({ behavior: 'allow', updatedInput: { ...input, answers } });
  }

  if (answer === 'allow') {
    return respond({ behavior: 'allow', updatedInput: input });
  }

  // A Deny with the operator's reason, `{ decision: 'deny', reason }` (§16 q7): Claude reads them after the fixed message's opening, which says the
  // operator denied it; Haiku read the words alone as a failed call and asked again with another command. Blank words send the fixed message.
  const given = typeof answer === 'object' && answer !== null && !Array.isArray(answer) ? object(answer) : null;
  const words = given !== null && given['decision'] === 'deny' && Object.keys(given).every((key) => key === 'decision' || key === 'reason') && (given['reason'] === undefined || typeof given['reason'] === 'string') ? (text(given['reason'])?.trim() ?? null) : undefined;

  if (answer === 'deny' || words !== undefined) {
    const fixed = request.toolName === 'ExitPlanMode' ? KEEP_PLANNING : DENIED;

    return respond({ behavior: 'deny', message: words == null || words === '' ? fixed : `${fixed.slice(0, -1)}: ${words}` });
  }

  throw new Error('Expected Allow or Deny.');
}
