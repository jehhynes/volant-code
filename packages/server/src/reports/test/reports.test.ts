import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contractLines, playbookOptions, reportLine, reportTool, reportTools, reportUsage } from '../../../../domain/src/reports/reports.js';
import { reportInput } from '@volant/shared/reports/reportArgs';
import type { ReportRecords, ReportTool } from '../../../../domain/src/reports/reports.js';
import { sessionContract } from '../../../../domain/src/settings/template.js';
import { reviewGateRefusal } from '../../../../domain/src/transitions/approval.js';
import { Rig, issue, playbooks } from '../../flow/test/flowRig.js';

const fixture = <T>(name: string): T => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')) as T;

const tools = reportTools();

/** The built-in transitions, which the registry holds. */
function transition(kind: string): NonNullable<ReportTool['apply']> {
  return tools.get(kind)!.apply!;
}

const RECORDS: ReportRecords = {
  session: { id: 's1', workItemId: 3, kind: 'task', state: 'running', released: false, releasing: false, outcome: null, reports: ['stage', 'done', 'review', 'link'] },
  ticketId: 7,
  latest: { id: 3, playbook: 'dev:fix', status: 'running', readyAt: null },
  item: { id: 3, playbook: 'dev:fix', status: 'running' },
  playbooks: new Map([['dev:fix', { kind: 'task' }], ['dev:gated', { kind: 'task', reviewBeforeDone: true }], ['dev:review-pr', { kind: 'task' }], ['dev:triage', { kind: 'triage' }], ['ops:deploy', { kind: 'task' }]]),
  approval: null,
  doneCheck: null,
};
const SUPERSEDED: ReportRecords = { ...RECORDS, latest: null };

describe('the report tools', () => {
  it('write the command once with the session ID, then a line for each offered report, and the finish line only without done or review', () => {
    const command = 'node "C:/h/server.js" report';

    expect(sessionContract('s-1', command, ['stage', 'worktree', 'done', 'review', 'link', 'playbook'], tools, 'child')).toBe(`Report to Volant Code with these commands:
Run \`node "C:/h/server.js" report <command> s-1 <arguments>\`, where \`<command> <arguments>\` is one of:
- \`stage <headline>\`, when you start a new phase of the work: it sets your state's headline, written as the \`[state]\` rule says.
- \`worktree <path>\`, when you create or move to a worktree.
- \`done\`, when every part of the work item is complete and this session has nothing left to do.
- \`review --summary <text> [--prompt <prompt>] [--caption <word>] [--report <absolute path>]\`, when all the work asked for is done and checked, leaving only the operator's acceptance or approval to publish, and not after a plan or other step unless that step was all that was asked; then give your final reply and wait for the operator.
  - The summary says what is ready in at most 8 words, without counts.
  - To get the operator's decision before you go on, ask a question instead.
  - Without --prompt, the operator replies in this session.
  - Give --prompt only when posting, publishing or applying the work needs the operator's approval: Approve sends it to this session as the operator's next message, such as /review-pr pr:123 publish.
  - The caption names the Approve button in one word of at most 20 letters for what the prompt does, such as ship or publish; give it only with --prompt.
  - The report is the drafted text to review, written where you write artifacts; leave it out when nothing is drafted.
- \`link --label <text> --target <url> [--own]\`, for each GitHub issue or pull request that tracks or delivers this work, but not a related, base or parent one. Add \`--own\` only for the issue this work itself is for, such as one you created for its fix, never for a follow-up.
- \`playbook <name>\`, when you hand the work to another playbook's skill, such as dev:review-pr.

Send reports before your final reply: a turn ends with your reply, never with a command.

## Questions
When you need a decision, end your turn with the question in your reply, not with your harness's question tool; your reply goes to the session that started you, which answers it or asks the operator.`);
    expect(sessionContract('s-1', command, ['done', 'review'], tools, 'task', { gate: 'closed', approveInNewSession: false })).toContain('\n- `done`, only after your `review` report, when every part of the work item is complete and this session has nothing left to do.\n');
    // A session that cannot report review keeps the usual line; the server refuses its done report.
    expect(sessionContract('s-1', command, ['done'], tools, 'task', { gate: 'closed', approveInNewSession: false })).toContain('\n- `done`, when every part of the work item is complete and this session has nothing left to do.');
    expect(sessionContract('s-1', command, ['done', 'review'], tools, 'task', { gate: 'open', approveInNewSession: false })).toContain('\n- `done`, when every part of the work item is complete and this session has nothing left to do.\n');
    // A playbook with approveInNewSession: Approve runs the prompt in a new session, whatever the gate.
    expect(sessionContract('s-1', command, ['done', 'review'], tools, 'task', { gate: 'closed', approveInNewSession: true })).toContain(
      "\n  - Give --prompt only when posting, publishing or applying the work needs the operator's approval: Approve runs it in a new session with no memory of this one, so it names what it acts on, such as /review-pr pr:123 publish.\n",
    );
    expect(sessionContract('s-1', command, ['done', 'review'], tools, 'task', { gate: 'closed', approveInNewSession: true })).toContain('\n- `done`, only after your `review` report,');
    expect(sessionContract('s-1', command, ['stage', 'link'], tools, 'task')).toMatch(/\n- `link [^\n]*\n\nSend reports before your final reply[^\n]*\n\nWhen the work is finished, end your turn; the operator reviews it\.\n\nStart and message other sessions/);
  });

  it('give the usage text of the reports the CLI sends', () => {
    expect(reportUsage(tools)).toBe(fixture<{ all: string }>('reportUsage.json').all);
  });

  it("list a playbook's report options in the editor's order", () => {
    expect(playbookOptions(tools).map((option) => option.kind)).toEqual(['done', 'review', 'worktree', 'playbook']);
  });

  it('name the session with a title report, its spaces joined and a long title cut at a word, and offer its line only to a session that names itself', () => {
    expect(transition('title')(RECORDS, { title: 'Fix  the\nplug icon' }, 1000)).toEqual({ changes: { sessionTitle: { sessionId: 's1', workItemId: 3, title: 'Fix the plug icon' } } });
    const long = (transition('title')(RECORDS, { title: 'word '.repeat(30) }, 1000) as { changes: { sessionTitle: { title: string } } }).changes.sessionTitle.title;

    expect(long.length).toBeLessThanOrEqual(80);
    expect(long.endsWith('word')).toBe(true);
    expect(reportInput(tools.get('title')!, { title: '  ' })).toBeNull();
    expect(contractLines(tools, ['stage', 'title'])).toHaveLength(2);
    expect(reportLine(tools.get('title'), { kind: 'title', title: 'Fix the plug icon' }, 7)).toMatchObject({ category: 'report', text: 'Named the session Fix the plug icon' });
    expect(reportLine(tools.get('title'), { kind: 'title', title: 'word '.repeat(30) }, 7).text).toBe(`Named the session ${long}`);
  });

  it('set a stage as the latest session state, and change nothing for a blank stage or a superseded session', () => {
    expect(transition('stage')(RECORDS, { stage: ' Fixing tests ' }, 1000)).toEqual({
      changes: { state: { id: 'stage-s1-1000', sessionId: 's1', workItemId: 3, replyId: null, at: 1000, headline: 'Fixing tests' } },
    });
    expect(transition('stage')(RECORDS, { stage: '  ' }, 1000)).toEqual({ changes: {} });
    expect(transition('stage')(SUPERSEDED, { stage: 'Fixing tests' }, 1000)).toEqual({ changes: {} });
  });

  it("link a worktree and a link to the session's ticket, also from a superseded session", () => {
    expect(transition('worktree')(SUPERSEDED, { path: 'D:/wt/1', branch: 'fix-1' }, 1000)).toEqual({ changes: { worktree: { ticketId: 7, path: 'D:/wt/1', branch: 'fix-1', linkedBy: 'report', linkedAt: 1000 } } });
    expect(transition('link')(SUPERSEDED, { label: 'PR', target: 'https://example.com/pull/2' }, 1000)).toEqual({
      changes: { link: { ticketId: 7, label: 'PR', target: 'https://example.com/pull/2', reportedAt: 1000, mentioned: false }, linkOwner: { ticketId: 7, target: 'https://example.com/pull/2', workItemId: null } },
    });
    // With `--own`, the link is the issue the session's work item is for.
    expect(transition('link')(SUPERSEDED, { label: 'Issue', target: 'https://example.com/issues/2', own: 'yes' }, 1000)).toMatchObject({ changes: { linkOwner: { ticketId: 7, target: 'https://example.com/issues/2', workItemId: 3 } } });
  });

  it("hand the work item to a task playbook in its namespace, refuse any other, and change nothing for a superseded or setup session", () => {
    expect(transition('playbook')(RECORDS, { playbook: 'dev:review-pr' }, 1000)).toEqual({ changes: { playbook: { workItemId: 3, playbook: 'dev:review-pr' } } });
    expect(transition('playbook')(RECORDS, { playbook: 'ops:deploy' }, 1000)).toEqual({ refused: 'ops:deploy is not a task playbook in the dev namespace.' });
    expect(transition('playbook')(RECORDS, { playbook: 'dev:triage' }, 1000)).toEqual({ refused: 'dev:triage is not a task playbook in the dev namespace.' });
    expect(transition('playbook')(RECORDS, { playbook: 'dev:missing' }, 1000)).toEqual({ refused: 'dev:missing is not a task playbook in the dev namespace.' });
    expect(transition('playbook')(SUPERSEDED, { playbook: 'ops:deploy' }, 1000)).toEqual({ changes: {} });
    expect(transition('playbook')({ ...RECORDS, session: { ...RECORDS.session, kind: 'setup' } }, { playbook: 'ops:deploy' }, 1000)).toEqual({ changes: {} });
  });

  it("word an earlier server's task report as the follow-up it queued, on the reporting ticket and on the follow-up's own, and take no new one", () => {
    const report = { kind: 'task', title: 'Fix the flaky test', childTicketId: 9, childRef: '#4', childTitle: 'Fix the flaky test' };

    expect(reportLine(tools.get('task'), report, 7)).toEqual({ category: 'report', icon: 'tasklist', text: 'Queued a follow-up: Fix the flaky test', detail: 'Ad-hoc #4' });
    expect(reportLine(tools.get('task'), report, 9)).toEqual({ category: 'report', icon: 'tasklist', text: 'A session queued this follow-up', detail: null });
    expect(tools.get('task')).toBeUndefined();
  });

  it('word any other report no tool has as reported, even one named like an object property', () => {
    expect(reportLine(undefined, { kind: 'constructor' }, 7)).toEqual({ category: 'report', icon: 'comment', text: 'Reported constructor' });
  });

  it("leave the session's approval for the operator, replacing an unconfirmed done report, and change nothing for a superseded or setup session", () => {
    const approval = transition('review');
    const input = { prompt: '/publish', summary: 'Post the reply', report: 'D:/case/reply.md', artifact: '@4/reply.md' };
    const asked = { approval: { workItemId: 3, prompt: '/publish', caption: null, summary: 'Post the reply', draft: '@4/reply.md', state: 'none', approved: false, sessionId: 's1', sending: null }, state: { id: 'review-s1-1000', sessionId: 's1', workItemId: 3, replyId: null, at: 1000, headline: 'Post the reply' } };

    expect(approval(RECORDS, input, 1000)).toEqual({ changes: { ...asked, workItem: { id: 3, patch: { status: 'in-review', error: null, statusAt: 1000, readyAt: 1000 } } } });
    // Ready for review keeps its first time; an approval while already awaiting one changes no status time.
    expect(approval({ ...RECORDS, latest: { ...RECORDS.latest!, readyAt: 500 } }, input, 1000)).toEqual({ changes: { ...asked, workItem: { id: 3, patch: { status: 'in-review', error: null, statusAt: 1000 } } } });
    expect(approval({ ...RECORDS, latest: { ...RECORDS.latest!, status: 'in-review', readyAt: 500 } }, input, 1000)).toEqual({ changes: { ...asked, workItem: { id: 3, patch: { status: 'in-review', error: null } } } });
    expect(approval(RECORDS, { ...input, summary: null }, 1000)).not.toHaveProperty('changes.state');
    const unconfirmed = { ...RECORDS, session: { ...RECORDS.session, outcome: 'done' as const }, doneCheck: { sessionId: 's1', attempt: 4 } };
    expect(approval(unconfirmed, input, 1000)).toMatchObject({ changes: { ...asked, doneCheckDropped: 's1' } });
    // A check left from before the session was resumed, whose outcome no longer says done, is not the session's report.
    expect(approval({ ...unconfirmed, session: RECORDS.session }, input, 1000)).not.toHaveProperty('changes.doneCheckDropped');
    expect(approval(SUPERSEDED, input, 1000)).toEqual({ changes: {} });
    expect(approval({ ...RECORDS, session: { ...RECORDS.session, kind: 'setup' } }, input, 1000)).toEqual({ changes: {} });
    // The caption names Approve, so a review without a prompt drops it.
    expect(approval(RECORDS, { ...input, caption: 'ship' }, 1000)).toMatchObject({ changes: { approval: { prompt: '/publish', caption: 'ship' } } });
    expect(approval(RECORDS, { ...input, prompt: null, caption: 'ship' }, 1000)).toMatchObject({ changes: { approval: { prompt: null, caption: null } } });
  });

  it("word an earlier Codex session's question report as what it asked, and take no new one", () => {
    expect(reportLine(tools.get('question'), { kind: 'question', text: 'Which branch?' }, 7)).toEqual({ category: 'report', icon: 'question', text: 'Asked: Which branch?' });
    expect(tools.get('question')).toBeUndefined();
    expect(tools.get('claim')).toBeUndefined();
  });

  it("set a done report's outcome and make its work item done, or start a done check while a fresh read still lists the ticket; a superseded or setup session's report sets only its outcome", () => {
    const done = transition('done');

    expect(done(RECORDS, { assigned: false }, 1000)).toEqual({ changes: { reportedDone: 's1', done: 3 } });
    expect(done(RECORDS, { assigned: true }, 1000)).toEqual({ changes: { reportedDone: 's1', doneCheck: 's1' } });
    expect(done(RECORDS, { assigned: 'unchecked' }, 1000)).toEqual({ changes: { reportedDone: 's1', doneCheck: 's1' } });
    // History says a failed lookup left the assignment unchecked, never that the ticket is still assigned.
    expect(tools.get('done')!.history!({ assigned: 'unchecked' }, 1)).toMatchObject({ text: "Reported done; the ticket's assignment could not be checked yet" });
    expect(tools.get('done')!.history!({ assigned: true }, 1)).toMatchObject({ text: 'Reported done, but the ticket is still assigned to you' });
    expect(done(SUPERSEDED, { assigned: true }, 1000)).toEqual({ changes: { reportedDone: 's1' } });
    expect(done({ ...RECORDS, session: { ...RECORDS.session, kind: 'setup' } }, { assigned: false }, 1000)).toEqual({ changes: { reportedDone: 's1' } });
  });

  it("refuse a task session's done report, writing nothing, while its work item has no playbook or a reviewBeforeDone one and no review, and take it after", () => {
    const done = transition('done');
    const FIRST = "Report `review` first; `done` follows the operator's review.";
    const gated = (item: { playbook: string | null }, change: Partial<ReportRecords> = {}): ReportRecords => ({ ...RECORDS, latest: { ...RECORDS.latest!, ...item }, item: { ...RECORDS.item, ...item }, ...change });

    expect(done(gated({ playbook: 'dev:gated' }), { assigned: false }, 1000)).toEqual({ refused: FIRST });
    expect(done(gated({ playbook: null }), { assigned: false }, 1000)).toEqual({ refused: FIRST });
    // A superseded session of an open work item is held as well, so its outcome never settles the work item.
    expect(done(gated({ playbook: null }, { latest: null }), { assigned: false }, 1000)).toEqual({ refused: FIRST });
    // A session that cannot report review, as after a settings change, is told to leave done to the operator.
    expect(done(gated({ playbook: 'dev:gated' }, { session: { ...RECORDS.session, reports: ['stage', 'done', 'link'] } }), { assigned: false }, 1000)).toEqual({
      refused: "`done` needs a `review` report first, which this session's contract does not offer; Mark done instead.",
    });
    // A contract without done refuses the report before its transition, as for any report it does not offer.
    expect(reviewGateRefusal({ kind: 'task', reports: ['stage', 'link'] }, { playbook: null, status: 'running' }, RECORDS.playbooks, null)).toBeNull();
    // A review, or Approve's follow-up, opens the gate.
    expect(done(gated({ playbook: 'dev:gated' }, { approval: { state: 'none' } }), { assigned: false }, 1000)).toEqual({ changes: { reportedDone: 's1', done: 3 } });
    expect(done(gated({ playbook: null }, { approval: { state: 'pending' } }), { assigned: true }, 1000)).toEqual({ changes: { reportedDone: 's1', doneCheck: 's1' } });
    // A playbook without reviewBeforeDone, and setup and child sessions, are never gated.
    expect(done(RECORDS, { assigned: false }, 1000)).toEqual({ changes: { reportedDone: 's1', done: 3 } });
    expect(done(gated({ playbook: null }, { session: { ...RECORDS.session, kind: 'setup' } }), { assigned: false }, 1000)).toEqual({ changes: { reportedDone: 's1' } });
    expect(done(gated({ playbook: null }, { session: { ...RECORDS.session, kind: 'child' } }), { assigned: false }, 1000)).toEqual({ changes: { reportedDone: 's1' } });
  });

  it("refuse a worktree that git does not list, a link the ticket's source refuses and a draft that is no artifact, and complete a done report with the second read and an approval with its draft's artifact", async () => {
    const read = {
      worktree: async (path: string) => (path === 'D:/wt/1' || path === 'D:/wt/2' ? { path, branch: 'fix-1' } : null),
      worktreeLinked: (_sessionId: string, path: string) => path === 'D:/wt/2',
      linkRefusal: async () => 'Not this repository.',
      reviewGateRefusal: (sessionId: string) => (sessionId === 'gated' ? 'Report `review` first.' : null),
      stillAssigned: async () => true,
      artifact: (_sessionId: string, path: string) => (path === 'D:/case/reply.md' ? { name: '@4/reply.md' } : { refused: `${path} is not an artifact: no such file.` }),
    };
    const approval = { prompt: '/publish', summary: null };

    expect(await tools.get('worktree')!.check!({ path: 'D:/wt/1' }, 's1', read)).toEqual({ input: { path: 'D:/wt/1', branch: 'fix-1' } });
    expect(await tools.get('worktree')!.check!({ path: 'D:/other' }, 's1', read)).toEqual({ refused: 'D:/other is not a git worktree.' });
    // A worktree the ticket lists already is a report again, which History says.
    expect(await tools.get('worktree')!.check!({ path: 'D:/wt/2' }, 's1', read)).toEqual({ input: { path: 'D:/wt/2', branch: 'fix-1', again: true } });
    expect(await tools.get('link')!.check!({ label: 'PR', target: 'https://example.com/pull/2' }, 's1', read)).toEqual({ refused: 'Not this repository.' });
    expect(await tools.get('done')!.check!({}, 's1', read)).toEqual({ input: { assigned: true } });
    expect(await tools.get('done')!.check!({}, 'gated', { ...read, stillAssigned: () => Promise.reject(new Error('A refused done report reads no source.')) })).toEqual({ refused: 'Report `review` first.' });
    expect(await tools.get('review')!.check!({ ...approval, report: 'D:/case/reply.md' }, 's1', read)).toEqual({ input: { ...approval, report: 'D:/case/reply.md', artifact: '@4/reply.md' } });
    expect(await tools.get('review')!.check!({ ...approval, report: 'D:/case/gone.md' }, 's1', read)).toEqual({ refused: 'D:/case/gone.md is not an artifact: no such file.' });
    expect(await tools.get('review')!.check!({ ...approval, report: null }, 's1', read)).toEqual({ input: { ...approval, report: null, artifact: null } });
  });
});

describe('a report tool added by registration alone', () => {
  const ACME = reportTool({
    args: [{ key: 'note', flag: 'note', meta: 'text', type: 'trimmed', kept: true }],
    offer: 'always',
    contract: '- `acme --note <text>`, when acme asks for a note.',
    reads: ['ticketId'],
    apply: ({ ticketId }, input, now) => ({ changes: { link: { ticketId, label: input.note, target: 'https://example.com/note', reportedAt: now, mentioned: false } } }),
    history: (detail) => ({ icon: 'note', text: `Noted ${String(detail['note'])}` }),
  });

  it('types its input from its arguments and its records from its reads, so a mistyped key fails the build', () => {
    const noted = reportTool({
      args: [
        { key: 'note', flag: 'note', meta: 'text', type: 'trimmed' },
        { key: 'by', flag: 'by', meta: 'name', type: 'text', optional: true },
      ],
      offer: 'always',
      contract: '- `noted --note <text>`, when you note something.',
      check: async (input) => ({ input: { ...input, seen: true } }),
      reads: ['latest'],
      apply: (records, input) => {
        // @ts-expect-error The tool has no `notes` argument.
        void input.notes;
        // @ts-expect-error An optional argument left out is null.
        void input.by.length;
        // @ts-expect-error The tool does not read the ticket.
        void records.ticketId;

        return { changes: input.seen && records.latest !== null ? { playbook: { workItemId: records.latest.id, playbook: `${input.note} ${input.by ?? ''}` } } : {} };
      },
    });

    expect(reportInput(noted, { note: ' Ready ' })).toEqual({ note: 'Ready', by: null });
  });

  it('parses, shows in the usage text and in the contract of a session started after it', () => {
    const h = new Rig({ playbooks: playbooks(undefined, { 'dev:finish': { description: 'Finish it', reports: ['done'], template: 'Finish it.' } }) });

    h.reports.add('acme', ACME);

    expect(reportInput(ACME, { note: ' Ready ' })).toEqual({ note: 'Ready' });
    expect(reportInput(ACME, { note: ' ' })).toBeNull();
    expect(reportUsage(h.reports)).toContain('  report acme <sessionId> --note <text>\n');
    expect(contractLines(h.reports, ['acme'])).toContain(ACME.contract);

    const [triage] = h.poll(issue('1'));
    h.triaged(triage, 'dev:finish');
    const [start] = h.act({ type: 'start', workItemId: 1 });

    expect(start).toMatchObject({ type: 'start-session', contract: expect.stringContaining('/server.js" report <command> s1 <arguments>`, where') });
    expect(start).toMatchObject({ contract: expect.stringContaining('\n- `acme --note <text>`, when acme asks for a note.') });
  });

  it('applies its transition and records the report in History; a session that started before it was registered is refused', () => {
    const h = new Rig({ playbooks: playbooks(undefined, { 'dev:finish': { description: 'Finish it', reports: ['done'], template: 'Finish it.' } }) });
    const [first] = h.poll(issue('1'));
    h.triaged(first, 'dev:finish');
    const before = h.started(h.act({ type: 'start', workItemId: 1 })[0]);

    h.reports.add('acme', ACME);

    expect(h.report(before, { kind: 'acme', note: 'Ready' }).refused).toBe("This session's report contract does not offer the acme report.");

    const [second] = h.poll(issue('1'), issue('2'));
    h.triaged(second, 'dev:finish');
    const session = h.started(h.act({ type: 'start', workItemId: 2 })[0]);

    // A prompt is never kept in History.
    expect(h.report(session, { kind: 'acme', note: 'Ready', prompt: 'Not kept.' } as never).refused).toBeNull();
    expect(h.store.work.linksFor(2)).toMatchObject([{ label: 'Ready', target: 'https://example.com/note' }]);
    expect(h.store.ticketHistory(2)!.events.filter((event) => event.type === 'report')).toEqual([
      expect.objectContaining({ actor: 'session', sessionId: session, fact: { type: 'report', report: { kind: 'acme', note: 'Ready' } } }),
    ]);
  });
});
