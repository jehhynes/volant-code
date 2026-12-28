import { expect } from 'vitest';
import type { FlowAction } from '../flow.js';
import { REPORT } from './flowRig.js';
import { questionRules } from '@volant/domain/conversation/conversationRules';


/**
 * The report contract with the fixed lines `lines` names, in the contract's order, written out so a change to the contract shows here:
 * `done-after-review` is done's line while the review gate is closed, `review-in-new-session` review's where Approve runs the prompt in a new
 * session, and `finish` the closing line of a contract with neither done nor review. The question card rules end it, as every contract but a
 * child's.
 */
export const CONTRACT = (id: string, lines: string[] = ['stage', 'worktree', 'done', 'review', 'link']) => {
  const fixed: Record<string, string[]> = {
    stage: ["- `stage <headline>`, when you start a new phase of the work: it sets your state's headline, written as the `[state]` rule says."],
    title: ['- `title <title>`, at the start of your first turn and again when the operator redirects the work entirely: names this session with the whole goal in at most 8 words, such as `title Agent-written conversation titles`.'],
    worktree: ['- `worktree <path>`, when you create or move to a worktree.'],
    done: ['- `done`, when every part of the work item is complete and this session has nothing left to do.'],
    'done-after-review': ['- `done`, only after your `review` report, when every part of the work item is complete and this session has nothing left to do.'],
    review: [
      "- `review --summary <text> [--prompt <prompt>] [--caption <word>] [--report <absolute path>]`, when all the work asked for is done and checked, leaving only the operator's acceptance or approval to publish, and not after a plan or other step unless that step was all that was asked; then give your final reply and wait for the operator.",
      '  - The summary says what is ready in at most 8 words, without counts.',
      "  - To get the operator's decision before you go on, ask a question instead.",
      '  - Without --prompt, the operator replies in this session.',
      "  - Give --prompt only when posting, publishing or applying the work needs the operator's approval: Approve sends it to this session as the operator's next message, such as /review-pr pr:123 publish.",
      "  - The caption names the Approve button in one word of at most 20 letters for what the prompt does, such as ship or publish; give it only with --prompt.",
      '  - The report is the drafted text to review, written where you write artifacts; leave it out when nothing is drafted.',
    ],
    'review-in-new-session': [
      "- `review --summary <text> [--prompt <prompt>] [--caption <word>] [--report <absolute path>]`, when all the work asked for is done and checked, leaving only the operator's acceptance or approval to publish, and not after a plan or other step unless that step was all that was asked; then give your final reply and wait for the operator.",
      '  - The summary says what is ready in at most 8 words, without counts.',
      "  - To get the operator's decision before you go on, ask a question instead.",
      '  - Without --prompt, the operator replies in this session.',
      "  - Give --prompt only when posting, publishing or applying the work needs the operator's approval: Approve runs it in a new session with no memory of this one, so it names what it acts on, such as /review-pr pr:123 publish.",
      "  - The caption names the Approve button in one word of at most 20 letters for what the prompt does, such as ship or publish; give it only with --prompt.",
      '  - The report is the drafted text to review, written where you write artifacts; leave it out when nothing is drafted.',
    ],
    link: ['- `link --label <text> --target <url> [--own]`, for each GitHub issue or pull request that tracks or delivers this work, but not a related, base or parent one. Add `--own` only for the issue this work itself is for, such as one you created for its fix, never for a follow-up.'],
    playbook: ["- `playbook <name>`, when you hand the work to another playbook's skill, such as dev:review-pr."],
    finish: ['', 'When the work is finished, end your turn; the operator reviews it.'],
  };

  return [
    'Report to Volant Code with these commands:',
    `Run \`${REPORT} <command> ${id} <arguments>\`, where \`<command> <arguments>\` is one of:`,
    ...Object.keys(fixed).filter((line) => line !== 'finish' && lines.includes(line)).flatMap((line) => fixed[line]!),
    '',
    'Send reports before your final reply: a turn ends with your reply, never with a command.',
    ...(lines.includes('finish') ? fixed['finish']! : []),
    '',
    'Start and message other sessions with these commands:',
    `Run \`${REPORT.replace(/report$/, 'session')} <command> ${id} <arguments>\`, where \`<command> <arguments>\` is one of:`,
    '- `start [--name <text>] [--harness <id>] [--model <id>] [--folder <path> | --worktree] --text <text or @file>`: start a session in this work item with that message, in your harness and folder unless named; --name gives it a short name the operator sees, such as its role; prints its ID and returns. Its reply arrives later as a message from it.',
    "- `new --title <text> [--harness <id>] [--model <id>] [--folder <path>] [--environment <machine>] --text <text or @file>`: only when the operator asks for a new work item, start one in your project under that short title, with a session that gets that message, in your harness and folder unless named, or on that paired environment with --environment, its folder a path there; prints its session's ID, as `<machine>:<id>` on a paired environment, or that it waits for the operator's Allow, and returns. Its replies stay in that work item.",
    "- `send <id> --text <text or @file>`: send a message to your child session, or to any session `list` shows, as `<machine>:<id>` on a paired environment; to answer a session's message, send it a message.",
    "- `list [--environment <machine>]`: list the other live sessions on this environment, and your child sessions; with `--environment`, the sessions on that paired environment your project may message.",
    "- `stop <id>`: stop your child session; it sends you no result, and a later send resumes it.",
    "--worktree starts the session in a new worktree from your folder's last commit, without its uncommitted changes.",
    'Pass any text holding ", $, a backtick or a line break as a quoted "@<file>" naming a file that holds it.',
    '',
    questionRules('task'),
  ].join('\n');
};
/** dev:question's contract lines: Approve runs its review's prompt in a new session. */
export const QUESTION_REPORTS = ['stage', 'title', 'review-in-new-session', 'link'];
/** A playbook whose session may report done. */
export const FINISH = { 'dev:finish': { description: 'Finish it', reports: ['done'], template: 'Finish {{ticket.sourceKey}}.' } };
/** A playbook whose session may report review and done. */
export const BOTH = { 'dev:both': { description: 'Both', reports: ['done', 'review'], template: 'Do {{ticket.sourceKey}}.' } };
export const FINISHING_REPORTS = ['stage', 'worktree', 'done', 'link'];

export function only<T extends FlowAction['type']>(actions: FlowAction[], type: T): Extract<FlowAction, { type: T }> {
  expect(actions).toHaveLength(1);
  expect(actions[0]?.type).toBe(type);
  return actions[0] as Extract<FlowAction, { type: T }>;
}
