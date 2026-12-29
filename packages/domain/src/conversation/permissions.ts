import { t } from '@volant/shared/language/serverTexts';
import type { PermissionAnswer, PermissionEnd, PermissionRequest } from '../contract/permission.js';

/** Control characters other than tabs and line breaks, which a harness whose field takes one line turns into spaces before it checks. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

/** Why the operator's answer cannot go to the request as it stands, or null when it can (design §8.2). */
export function answerRefusal(request: PermissionRequest | undefined, answer: PermissionAnswer): string | null {
  if (request === undefined) {
    return t('conversation.answer.promptChanged.error');
  }

  if (request.notNow !== null) {
    return request.notNow;
  }

  const decision = request.decisions.find((one) => one.id === answer.decision);

  if (decision === undefined) {
    return t('harness.chooseOfferedAnswer.error');
  }

  if (answer.reason !== undefined && answer.reason.trim() !== '' && decision.reason === undefined) {
    return t('harness.noReason.error', { decision: decision.label });
  }

  return answer.reason === undefined ? null : reasonRefusal(answer.reason);
}

/** Why the operator's words cannot go to an agent: they hold a control character other than a tab or a line break; else null. */
export function reasonRefusal(reason: string): string | null {
  return CONTROL.test(reason) ? t('harness.reasonControl.error') : null;
}

/** The tool call a note names: the tool, and its summary when it has one. */
function call(request: PermissionRequest): string {
  return request.summary === '' ? request.tool : `${request.tool}: \`${request.summary.replaceAll('`', "'")}\``;
}

/** The one-line note an ended request leaves in the conversation (design §3.3). */
export function endNote(request: PermissionRequest, end: PermissionEnd): string {
  switch (end.how) {
    case 'answered':
      return t(end.kind === 'deny' ? 'harness.note.denied.note' : end.kind === 'allow-always' ? 'harness.note.alwaysAllowed.note' : 'harness.note.allowed.note', { call: call(request), from: end.from });
    case 'answered-elsewhere':
      return t('harness.note.answered.note', { where: end.where, call: call(request) });
    case 'result':
      return t('harness.note.result.note', { call: call(request) });
    case 'denied':
      return end.reason === null ? t('harness.note.agentDenied.note', { call: call(request) }) : t('harness.note.agentDeniedWhy.note', { call: call(request), why: end.reason });
    case 'withdrawn':
      return t('harness.note.withdrawn.note', { call: call(request), why: end.why });
    case 'gone':
      return t('harness.note.gone.note', { call: call(request), why: end.why });
  }
}

/** The key an end's note is stored under, so the same end found again after a restart is noted once. */
export function endNoteKey(sessionId: string, requestId: string): string {
  return `permission:${sessionId}:${requestId}`;
}
