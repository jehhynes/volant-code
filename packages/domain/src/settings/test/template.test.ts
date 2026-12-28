import { describe, expect, it } from 'vitest';
import { reportTools } from '../../reports/reports.js';
import { questionRules } from '../../conversation/conversationRules.js';
import { REPORT_ORDER, TRIAGE_VARIABLES, render, renderTaskPrompt, sessionContract, sessionPrompt, templateError, triagePrompt } from '../template.js';

describe('render', () => {
  it('replaces variables, with or without inner spaces, and does not re-scan values', () => {
    expect(render('Fix {{ticket.sourceKey}}: {{ ticket.title }}', { 'ticket.sourceKey': '15619', 'ticket.title': 'Uses {{report}}' })).toEqual({ text: 'Fix 15619: Uses {{report}}' });
  });

  it('fails on unknown variables and names each once', () => {
    expect(render('{{a}} {{b}} {{a}} {{known}}', { known: 'x' })).toEqual({ error: 'Unknown template variable: a, b.' });
  });
});

const TOOLS = reportTools();
/** The question card rules as every session but a child gets them, written out so a change to them shows here. */
const CARD_RULES = [
  "## Questions",
  "Ask with a card only for a real decision between known alternatives that blocks or shapes your work. Ask for a description in a plain sentence, never ask while the operator is mid-thought, and when the choice is low-stakes and easy to undo, act on your recommendation and say what you chose. Ask only in a reply, never in a file: at its end, before any `[state]`, at most four questions, in this shape, which the view draws as a card answered one question at a time, often on a phone:",
  "",
  "  ```markdown",
  "  [questions]",
  "  1. **New sources.** Register a source as soon as you save it, or only after its connection check passes? {#source-registered}",
  "     Today Save registers it at once, so a source whose credentials are wrong can be picked and then finds nothing. I keep building the phone layout whichever you pick.",
  "     - A) Register on save (recommended) — keeps today's behavior; wrong credentials show an error at the first poll.",
  "     - B) Register after the connection check — a new source can't be picked until its check passes; Save takes about 2 s longer.",
  "  [/questions]",
  "  ```",
  "",
  "- Put all the questions between one `[questions]` line and one `[/questions]` line, with no other text between them and no code fence around them: the view shows only what they hold as a card, once the reply is whole.",
  "- Start each question with its topic in bold, one or two words of at most 16 characters: it names the question's tab on the card.",
  "- End each question's line with `{#slug}`, a lowercase hyphenated name of the decision, not its position; without it the question is not on the card. Asking with the same slug again replaces the open question.",
  "- Give each question the context it needs to be answered alone, and two to four options that each say what choosing it does, one marked `(recommended)`; no bare Yes or No, and no Other option, since the card has a Comment field.",
  "- Add \"Select all that apply.\" when several options can go together.",
  "- Withdraw an open question that no longer matters with a line `[withdraw: <slug>]`.",
  "- Answers arrive as an `[answers]` message, one line per question by slug; a Comment there qualifies or replaces the option beside it.",
].join('\n');


describe('renderTaskPrompt, sessionPrompt and sessionContract', () => {
  it("fills the session ID and the report command in the template when the session starts, and the ID in the contract's report command, which is not part of the prompt", () => {
    const task = renderTaskPrompt('Work on {{ticket.sourceKey}} as {{session.id}} with {{report}}.\n\n', { 'ticket.sourceKey': '7' });

    expect(task).toEqual({ text: 'Work on 7 as {{session.id}} with {{report}}.\n\n' });
    expect(sessionPrompt((task as { text: string }).text, 's-1', 'node "C:/$&/server.js" report')).toBe('Work on 7 as s-1 with node "C:/$&/server.js" report.');
    expect(sessionContract('s-1', 'node "C:/h/server.js" report', ['done'], TOOLS, 'task').split('\n').slice(0, 2)).toEqual([
      'Report to Volant Code with these commands:',
      'Run `node "C:/h/server.js" report <command> s-1 <arguments>`, where `<command> <arguments>` is one of:',
    ]);
  });

  it('lists the offered reports in registry order, and tells a session with neither done nor review to end its turn', () => {
    const lines = (contract: string) => contract.split('\n').filter((line) => line.startsWith('- `')).map((line) => line.slice(3, line.indexOf('`', 3)));

    expect(lines(sessionContract('s-2', 'R', ['link', 'review', 'done', 'worktree', 'stage'], TOOLS, 'child'))).toEqual(['stage <headline>', 'worktree <path>', 'done', 'review --summary <text> [--prompt <prompt>] [--caption <word>] [--report <absolute path>]', 'link --label <text> --target <url> [--own]']);
    expect(sessionContract('s-2', 'R', ['stage', 'link'], TOOLS, 'task')).toContain('\n\nWhen the work is finished, end your turn; the operator reviews it.\n\n');
    expect(sessionContract('s-3', 'R', ['stage', 'review', 'link'], TOOLS, 'task')).not.toContain('end your turn; the operator reviews it');
  });

  it('tells every session to report before its final reply, and the review report to end with a reply that waits for the operator', () => {
    for (const kind of ['task', 'setup', 'child'] as const) {
      expect(sessionContract('s-2', 'R', ['stage', 'review'], TOOLS, kind)).toContain(`\n\n${REPORT_ORDER}`);
    }

    expect(REPORT_ORDER).toBe('Send reports before your final reply: a turn ends with your reply, never with a command.');
    expect(sessionContract('s-2', 'R', ['review'], TOOLS, 'task')).toContain("was all that was asked; then give your final reply and wait for the operator.\n");
    expect(sessionContract('s-2', 'R', ['review'], TOOLS, 'task')).not.toContain('then end your turn');
  });

  it('asks a session that offers the title report to name itself with it', () => {
    const terms = { gate: 'off', approveInNewSession: false } as const;
    const line = '\n- `title <title>`, at the start of your first turn and again when the operator redirects the work entirely: names this session with the whole goal in at most 8 words, such as `title Agent-written conversation titles`.\n';

    expect(sessionContract('s-2', 'R', ['stage', 'title'], TOOLS, 'task', terms)).toContain(line);
    expect(sessionContract('s-2', 'R', ['stage'], TOOLS, 'child')).not.toContain('`title ');
    expect(sessionContract('s-2', 'R', ['stage', 'title'], TOOLS, 'task', terms)).not.toContain('[title:');
  });

  it('lists nothing for a report an earlier server offered a session, such as the task, claim and question reports', () => {
    const contract = sessionContract('s-4', 'R', ['stage', 'link', 'task', 'claim', 'question'], TOOLS, 'child');

    const reports = contract.slice(0, contract.indexOf('\n\n## Questions'));

    expect(reports.split('\n').filter((line) => line.startsWith('- '))).toHaveLength(2);
    expect(reports).not.toMatch(/task|claim|question/);
  });

  it('gives every session that is not a child the session commands, as the same program as its reports, and a child none', () => {
    const contract = sessionContract('s-5', 'node "C:/h/server.js" report', ['stage', 'done'], TOOLS, 'setup');
    const child = sessionContract('c-6', 'node "C:/h/server.js" report', ['stage', 'link'], TOOLS, 'child');

    expect(contract.slice(0, contract.indexOf('\n\n## Questions')).split('\n').slice(-10)).toEqual([
      '',
      'Start and message other sessions with these commands:',
      'Run `node "C:/h/server.js" session <command> s-5 <arguments>`, where `<command> <arguments>` is one of:',
      '- `start [--name <text>] [--harness <id>] [--model <id>] [--folder <path> | --worktree] --text <text or @file>`: start a session in this work item with that message, in your harness and folder unless named; --name gives it a short name the operator sees, such as its role; prints its ID and returns. Its reply arrives later as a message from it.',
      "- `new --title <text> [--harness <id>] [--model <id>] [--folder <path>] [--environment <machine>] --text <text or @file>`: only when the operator asks for a new work item, start one in your project under that short title, with a session that gets that message, in your harness and folder unless named, or on that paired environment with --environment, its folder a path there; prints its session's ID, as `<machine>:<id>` on a paired environment, or that it waits for the operator's Allow, and returns. Its replies stay in that work item.",
      "- `send <id> --text <text or @file>`: send a message to your child session, or to any session `list` shows, as `<machine>:<id>` on a paired environment; to answer a session's message, send it a message.",
      "- `list [--environment <machine>]`: list the other live sessions on this environment, and your child sessions; with `--environment`, the sessions on that paired environment your project may message.",
      "- `stop <id>`: stop your child session; it sends you no result, and a later send resumes it.",
      "--worktree starts the session in a new worktree from your folder's last commit, without its uncommitted changes.",
      'Pass any text holding ", $, a backtick or a line break as a quoted "@<file>" naming a file that holds it.',
    ]);
    expect(child).not.toContain('session <command>');
    expect(child).toContain('\n\nWhen the work is finished, end your turn; your last reply goes to the session that started you.\n\n## Questions');
  });

  it('ends with the question card rules for every session but a child, which asks in the reply its parent gets', () => {
    const card = ['## Questions', 'Ask with a card only for a real decision', '{#slug}', '[withdraw: <slug>]', '[answers]', '{#source-registered}'];

    for (const kind of ['task', 'setup'] as const) {
      const contract = sessionContract('s-7', 'R', ['stage'], TOOLS, kind);

      expect(contract.endsWith(`\n\n${CARD_RULES}`)).toBe(true);
      expect(questionRules(kind)).toBe(CARD_RULES);
      for (const part of card) expect(contract).toContain(part);
    }

    const child = sessionContract('c-8', 'R', ['stage', 'link'], TOOLS, 'child');

    expect(child.endsWith('\n\n## Questions\nWhen you need a decision, end your turn with the question in your reply, not with your harness\'s question tool; your reply goes to the session that started you, which answers it or asks the operator.')).toBe(true);
    for (const marker of ['card', '{#', '[withdraw', '[answers]', '(recommended)']) expect(child).not.toContain(marker);
  });
});
describe('templateError', () => {
  it('accepts the known variables and names each unknown one once', () => {
    expect(templateError('/init-worktree {{ ticket.sourceKey }} {{session.id}} {{report}}')).toBeNull();
    expect(templateError('{{triage.summary}}')).toBe('Unknown template variable: triage.summary.');
    expect(templateError('{{ticket.key}} {{ticket.key}} {{issue}} {{ticket.ref}}')).toBe('Unknown template variable: ticket.key, issue.');
  });

  it('allows only {{playbooks}} in classifier instructions', () => {
    expect(templateError('{{playbooks}}', TRIAGE_VARIABLES)).toBeNull();
    expect(templateError('{{playbooks}} {{ticket.title}}', TRIAGE_VARIABLES)).toBe('Unknown template variable: ticket.title.');
    expect(templateError('{{playbooks}}')).toBe('Unknown template variable: playbooks.');
  });
});

describe('triagePrompt', () => {
  const choices = [
    { name: 'support:defect', description: 'Something is broken.', focus: null },
    { name: 'support:how-to', description: 'A usage question.', focus: null },
  ];

  it('replaces {{playbooks}} with the choices and appends nothing', () => {
    expect(triagePrompt('Pick one of:\n{{ playbooks }}\nThen rate it.\n', choices)).toEqual({ text: 'Pick one of:\n- support:defect: Something is broken.\n- support:how-to: A usage question.\nThen rate it.\n' });
  });

  it('appends the choices when the instructions have no {{playbooks}}', () => {
    expect(triagePrompt('Classify it.\n\n', choices)).toEqual({ text: 'Classify it.\n\nChoose one playbook:\n- support:defect: Something is broken.\n- support:how-to: A usage question.' });
  });

  it('names the page of a playbook that sets one', () => {
    const paged = [
      { name: 'dev:review-pr', description: 'Review a pull request.', focus: 'pr' as const },
      { name: 'dev:qa-failure', description: 'Fix a QA failure.', focus: 'ticket' as const },
    ];

    expect(triagePrompt('{{playbooks}}', paged)).toEqual({ text: '- dev:review-pr: Review a pull request. (page: pull request)\n- dev:qa-failure: Fix a QA failure. (page: ticket)' });
  });

  it('fails on another variable, with or without {{playbooks}}', () => {
    expect(triagePrompt('{{playbooks}} {{ticket.title}}', choices)).toEqual({ error: 'Unknown template variable: ticket.title.' });
    expect(triagePrompt('{{ticket.title}}', choices)).toEqual({ error: 'Unknown template variable: ticket.title.' });
  });
});
