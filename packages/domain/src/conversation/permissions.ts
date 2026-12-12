import type { PermissionAnswer, PermissionEnd, PermissionRequest } from '../contract/permission.js';

/** Control characters other than tabs and line breaks, which a provider whose field takes one line turns into spaces before it checks. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

/** Why the operator's answer cannot go to the request as it stands, or null when it can (design §8.2). */
export function answerRefusal(request: PermissionRequest | undefined, answer: PermissionAnswer): string | null {
  if (request === undefined) {
    return 'This prompt has changed; answer the card again.';
  }

  if (request.notNow !== null) {
    return request.notNow;
  }

  const decision = request.decisions.find((one) => one.id === answer.decision);

  if (decision === undefined) {
    return 'Choose one of the offered answers.';
  }

  if (answer.reason !== undefined && answer.reason.trim() !== '' && decision.reason === undefined) {
    return `${decision.label} takes no reason.`;
  }

  return answer.reason === undefined ? null : reasonRefusal(answer.reason);
}

/** Why the operator's words cannot go to an agent: they hold a control character other than a tab or a line break; else null. */
export function reasonRefusal(reason: string): string | null {
  return CONTROL.test(reason) ? 'The reason holds a control character.' : null;
}

/** The tool call a note names: the tool, and its summary when it has one. */
function call(request: PermissionRequest): string {
  return request.summary === '' ? request.tool : `${request.tool}: \`${request.summary.replaceAll('`', "'")}\``;
}

/** The one-line note an ended request leaves in the conversation (design §3.3). */
export function endNote(request: PermissionRequest, end: PermissionEnd): string {
  switch (end.how) {
    case 'answered':
      return `You ${end.kind === 'deny' ? 'denied' : end.kind === 'allow-always' ? 'always allowed' : 'allowed'} ${call(request)} (from ${end.from}).`;
    case 'answered-elsewhere':
      return `Answered in ${end.where}: ${call(request)}.`;
    case 'result':
      return `A result of ${call(request)} came without an answer from here.`;
    case 'denied':
      return `Denied by the agent: ${call(request)}${end.reason === null ? '' : ` (${end.reason})`}.`;
    case 'withdrawn':
      return `Withdrawn: ${call(request)}. ${end.why}`;
    case 'gone':
      return `Gone: ${call(request)}. ${end.why}`;
  }
}

/** The key an end's note is stored under, so the same end found again after a restart is noted once. */
export function endNoteKey(sessionId: string, requestId: string): string {
  return `permission:${sessionId}:${requestId}`;
}
