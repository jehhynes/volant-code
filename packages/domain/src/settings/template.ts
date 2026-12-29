import { t } from '@volant/shared/language/serverTexts';
import { contractLines } from '../reports/reports.js';
import type { ReportTool } from '../reports/reports.js';
import type { ContractTerms } from '../transitions/approval.js';
import type { Registry } from '@volant/shared/registry';
import type { FocusPage } from '../contract/source.js';
import type { PlaybookChoice } from '../contract/harness.js';
import type { SessionKind } from '../model.js';
import { questionRules } from '../conversation/conversationRules.js';

export type TemplateResult = { text: string } | { error: string };

/** The variables a playbook template or `setupPrompt` can use. */
export const TEMPLATE_VARIABLES = [
  'ticket.source',
  'ticket.sourceKey',
  'ticket.ref',
  'ticket.repo',
  'ticket.number',
  'ticket.title',
  'ticket.url',
  'ticket.context',
  'session.id',
  'report',
] as const;

export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];

/** The variables a triage playbook's classifier instructions can use. */
export const TRIAGE_VARIABLES = ['playbooks'] as const;

const VARIABLE = /\{\{\s*([A-Za-z][\w.]*)\s*\}\}/g;

/** Why a template would fail to render, or null. */
export function templateError(template: string, variables: readonly string[] = TEMPLATE_VARIABLES): string | null {
  const unknown = new Set([...template.matchAll(VARIABLE)].map((match) => match[1]!).filter((name) => !variables.includes(name)));

  return unknown.size > 0 ? t('settings.check.template.error', { names: [...unknown].join(', ') }) : null;
}
const SESSION_ID = /\{\{\s*session\.id\s*\}\}/g;
const REPORT = /\{\{\s*report\s*\}\}/g;

/** Replaces `{{name}}` with `values[name]`. An unknown variable fails the whole render. Values are not re-scanned. */
export function render(template: string, values: Readonly<Record<string, string>>): TemplateResult {
  const unknown = new Set<string>();
  const text = template.replace(VARIABLE, (match, name: string) => {
    const value = values[name];

    if (value === undefined) {
      unknown.add(name);
      return match;
    }

    return value;
  });

  return unknown.size > 0 ? { error: t('settings.check.template.error', { names: [...unknown].join(', ') }) } : { text };
}

/**
 * Renders a playbook template, leaving `{{session.id}}` and `{{report}}` for {@link sessionPrompt}, which knows the new session's ID and its
 * environment's report command, so the text can start a session in any environment.
 */
export function renderTaskPrompt(template: string, values: Readonly<Record<string, string>>): TemplateResult {
  return render(template, { ...values, 'session.id': '{{session.id}}', report: '{{report}}' });
}

const PAGE_NAMES: Record<FocusPage, string> = { ticket: 'ticket', pr: 'pull request' };

const PLAYBOOKS = /\{\{\s*playbooks\s*\}\}/;

/**
 * The classifier's instructions: the triage playbook with `{{playbooks}}` replaced by the choices as `- name: description` lines,
 * or, when it has no `{{playbooks}}`, with the choices appended under "Choose one playbook:".
 */
export function triagePrompt(template: string, choices: readonly PlaybookChoice[]): TemplateResult {
  const error = templateError(template, TRIAGE_VARIABLES);

  if (error !== null) {
    return { error };
  }

  const list = choices.map((choice) => `- ${choice.name}: ${choice.description}${choice.focus === null ? '' : ` (page: ${PAGE_NAMES[choice.focus]})`}`).join('\n');

  return PLAYBOOKS.test(template) ? render(template, { playbooks: list }) : { text: `${template.trimEnd()}\n\nChoose one playbook:\n${list}` };
}

/**
 * The report contract, which every process of the session gets in its system prompt, because a skill does not know its session ID or the
 * report commands: the command `report`, the session ID, then one line for each report the session may send; then, for a session that is not a
 * child, the session commands; then how it asks the operator (`questionRules`), which a child does in its reply rather than on a card. Its headings are the text the operator's skills look for. `terms` are the session's review gate and what Approve
 * does with a review's prompt (`contractTerms`), read at each start and resume.
 */
export function sessionContract(sessionId: string, report: string, reports: readonly string[], tools: Registry<ReportTool>, kind: SessionKind, terms?: ContractTerms): string {
  const finish = reports.includes('done') || reports.includes('review') ? '' : kind === 'child' ? '\n\nWhen the work is finished, end your turn; your last reply goes to the session that started you.' : '\n\nWhen the work is finished, end your turn; the operator reviews it.';
  // The report command is `<node> "<folder>/server.js" report`, so the session command is the same program's.
  const session = report.replace(/ report$/, ' session');
  const commands =
    kind === 'child'
      ? ''
      : `\n\nStart and message other sessions with these commands:
Run \`${session} <command> ${sessionId} <arguments>\`, where \`<command> <arguments>\` is one of:
- \`start [--name <text>] [--harness <id>] [--model <id>] [--folder <path> | --worktree] --text <text or @file>\`: start a session in this work item with that message, in your harness and folder unless named; --name gives it a short name the operator sees, such as its role; prints its ID and returns. Its reply arrives later as a message from it.
- \`new --title <text> [--harness <id>] [--model <id>] [--folder <path>] [--environment <machine>] --text <text or @file>\`: only when the operator asks for a new work item, start one in your project under that short title, with a session that gets that message, in your harness and folder unless named, or on that paired environment with --environment, its folder a path there; prints its session's ID, as \`<machine>:<id>\` on a paired environment, or that it waits for the operator's Allow, and returns. Its replies stay in that work item.
- \`send <id> --text <text or @file>\`: send a message to your child session, or to any session \`list\` shows, as \`<machine>:<id>\` on a paired environment; to answer a session's message, send it a message.
- \`list [--environment <machine>]\`: list the other live sessions on this environment, and your child sessions; with \`--environment\`, the sessions on that paired environment your project may message.
- \`stop <id>\`: stop your child session; it sends you no result, and a later send resumes it.
--worktree starts the session in a new worktree from your folder's last commit, without its uncommitted changes.
Pass any text holding ", $, a backtick or a line break as a quoted "@<file>" naming a file that holds it.`;

  return `Report to Volant Code with these commands:
Run \`${report} <command> ${sessionId} <arguments>\`, where \`<command> <arguments>\` is one of:
${contractLines(tools, reports, terms).join('\n')}\n\n${REPORT_ORDER}${finish}${commands}\n\n${questionRules(kind)}`;
}

/** Every session's rule for when it reports: a turn that ends on a tool call makes Claude Code ask for a reply again, which repeats the last one. */
export const REPORT_ORDER = 'Send reports before your final reply: a turn ends with your reply, never with a command.';


/**
 * The first message of one session: the task prompt with its session ID and report command filled in, then the operator's guidance from Start.
 * The guidance follows the prompt after a blank line, so a leading `/<skill>` still runs the skill, and is not rendered.
 */
export function sessionPrompt(taskPrompt: string, sessionId: string, report: string, guidance: string | null = null): string {
  const prompt = taskPrompt.trimEnd().replace(SESSION_ID, sessionId).replace(REPORT, () => report);

  return guidance === null ? prompt : `${prompt}\n\n${guidance}`;
}
