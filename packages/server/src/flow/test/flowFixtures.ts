import { expect } from 'vitest';
import type { FlowAction } from '../flow.js';
import { REPORT } from './flowRig.js';


/** The report contract offering `reports`, written out so a change to the contract shows here. */
export const CONTRACT = (id: string, reports: string[] = ['stage', 'worktree', 'done', 'approval', 'link']) => {
  const lines: Record<string, string[]> = {
    stage: ["- `stage <headline>`, when you start a new phase of the work: it sets your state's headline, written as the `[state]` rule says."],
    worktree: ['- `worktree <path>`, when you create or move to a worktree.'],
    done: ['- `done`, when every part of the work item is complete and this session has nothing left to do.'],
    approval: [
      "- `approval --prompt <prompt> --summary <text> [--report <absolute path>]`, when the work is ready but posting or publishing it needs the operator's approval; then end your turn.",
      '  - The prompt runs in a new session with no memory of this one, so it names what it acts on, such as /review-pr pr:123 publish.',
      '  - The summary says what Approve publishes in at most 8 words, without counts.',
      '  - The report is the drafted text Approve publishes, written where you write artifacts; leave it out when nothing is drafted.',
    ],
    link: ['- `link --label <text> --target <url>`, for each GitHub issue or pull request that tracks or delivers this work, but not a related, base or parent one.'],
    playbook: ["- `playbook <name>`, when you hand the work to another playbook's skill, such as dev:review-pr."],
  };
  const finish = reports.includes('done') || reports.includes('approval') ? [] : ['', 'When the work is finished, end your turn; the operator reviews it.'];

  return [
    'Report to Volant Code with these commands:',
    `Run \`${REPORT} <command> ${id} <arguments>\`, where \`<command> <arguments>\` is one of:`,
    ...Object.keys(lines).filter((kind) => reports.includes(kind)).flatMap((kind) => lines[kind]!),
    ...finish,
    '',
    'Start and message other sessions with these commands:',
    `Run \`${REPORT.replace(/report$/, 'session')} <command> ${id} <arguments>\`, where \`<command> <arguments>\` is one of:`,
    '- `start [--name <text>] [--harness <id>] [--model <id>] [--folder <path> | --worktree] --text <text or @file>`: start a session in this work item with that message, in your harness and folder unless named; --name gives it a short name the operator sees, such as its role; prints its ID and returns. Its reply arrives later as a message from it.',
    "- `send <id> --text <text or @file>`: send a message to your child session, or to any session `list` shows, as `<machine>:<id>` on a paired environment; to answer a session's message, send it a message.",
    "- `list [--environment <machine>]`: list the other live sessions on this environment, and your child sessions; with `--environment`, your project's sessions on that paired environment.",
    "- `stop <id>`: stop your child session; it sends you no result, and a later send resumes it.",
    "--worktree starts the session in a new worktree from your folder's last commit, without its uncommitted changes.",
    'Pass any text holding ", $, a backtick or a line break as a quoted "@<file>" naming a file that holds it.',
  ].join('\n');
};
export const QUESTION_REPORTS = ['stage', 'approval', 'link'];
/** A playbook whose session may report done. */
export const FINISH = { 'dev:finish': { description: 'Finish it', reports: ['done'], template: 'Finish {{ticket.sourceKey}}.' } };
/** A playbook whose session may report approval and done. */
export const BOTH = { 'dev:both': { description: 'Both', reports: ['done', 'approval'], template: 'Do {{ticket.sourceKey}}.' } };
export const FINISHING_REPORTS = ['stage', 'worktree', 'done', 'link'];

export function only<T extends FlowAction['type']>(actions: FlowAction[], type: T): Extract<FlowAction, { type: T }> {
  expect(actions).toHaveLength(1);
  expect(actions[0]?.type).toBe(type);
  return actions[0] as Extract<FlowAction, { type: T }>;
}
