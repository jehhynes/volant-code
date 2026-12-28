import { reportTools, reportUsage } from '@volant/domain/reports/reports';
import type { ReportTool } from '@volant/domain/reports/reports';
import { describe, expect, it, vi } from 'vitest';
import { parseReport, reportRoute } from '@volant/shared/routes/controlRoutes';
import { historyView } from '../../read-model/history.js';
import { reportBody, reportProblem } from '../report.js';
import { deferred, useServicesHome, T0, issue, setup, caller } from '../../test/servicesFixtures.js';
import { HISTORY_HARNESSES } from '../../test/viewFixtures.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

useServicesHome();

/** A report no built-in code knows: its descriptor alone parses it, offers it, checks it, applies it and words it in History. */
const ACME: ReportTool = {
  args: [{ key: 'note', flag: 'note', meta: 'text', type: 'trimmed', kept: true }],
  offer: 'always',
  contract: '- `acme --note <text>`, when acme asks for a note.',
  check: async (input) => (input['note'] === 'Nope' ? { refused: 'acme refuses Nope.' } : { input }),
  reads: ['ticketId'],
  apply: ({ ticketId }, input, now) => ({ changes: { link: { ticketId, label: String(input['note']), target: 'https://example.com/note', reportedAt: now, mentioned: false } } }),
  history: (detail) => ({ icon: 'note', text: `Noted ${String(detail['note'])} for ${String(detail['kind'])}`, says: ['*'] }),
};

function withAcme() {
  const tools = reportTools();

  tools.add('acme', ACME);
  return tools;
}

describe('the built-in report tools', () => {
  it('take the report forms the server and the CLI took before the registry', () => {
    expect(parseReport({ sessionId: 's1', kind: 'review', prompt: ' ' }, reportTools())).toMatchObject({ prompt: ' ' });
    expect(parseReport({ sessionId: 's1', kind: 'worktree', path: 'wt/1' }, reportTools())).toEqual({ sessionId: 's1', kind: 'worktree', path: 'wt/1' });
    expect(reportBody(['review', 's1', '--prompt', '/publish', '--summary'])).toEqual({ sessionId: 's1', kind: 'review', prompt: '/publish', summary: null, caption: null, report: null });
    expect(reportBody(['review', 's1', '--prompt', ' '])).toMatchObject({ prompt: ' ' });
    expect(parseReport({ sessionId: 's1', kind: 'link', label: 'PR', target: 'https://example.com/a b' }, reportTools())).toBeNull();
  });

  it("take the link's --own as a flag without a value, in any place, null when it is left out", () => {
    const link = { sessionId: 's1', kind: 'link', label: 'Issue', target: 'https://example.com/7' };

    for (const args of [['--own', '--label', 'Issue', '--target', link.target], ['--label', 'Issue', '--target', link.target, '--own']]) {
      expect(reportBody(['link', 's1', ...args])).toEqual({ ...link, own: 'yes' });
      expect(reportProblem(['link', 's1', ...args])).toBeNull();
    }

    expect(reportBody(['link', 's1', '--label', 'Issue', '--target', link.target])).toEqual({ ...link, own: null });
    for (const own of [['--own=false'], ['--own', 'false']]) {
      expect(reportBody(['link', 's1', '--label', 'Issue', '--target', link.target, ...own])).toBeNull();
      expect(reportProblem(['link', 's1', '--label', 'Issue', '--target', link.target, ...own])).toBe('--own takes no value.');
    }

    expect(parseReport({ ...link, own: 'false' }, reportTools())).toBeNull();
    // A session started by an earlier build sends no `own`.
    expect(parseReport(link, reportTools())).toEqual({ ...link, own: null });
    expect(reportUsage(reportTools())).toContain('  report link <sessionId> --label <text> --target <http(s) url> [--own]\n');
  });

  it("take the review's caption as one word of at most 20 letters, trimmed, in the CLI and at /report", () => {
    expect(reportBody(['review', 's1', '--prompt', '/volant-ship', '--caption', ' ship '])).toMatchObject({ prompt: '/volant-ship', caption: 'ship' });
    expect(parseReport({ sessionId: 's1', kind: 'review', prompt: '/publish', caption: 'Veröffentlichen' }, reportTools())).toMatchObject({ caption: 'Veröffentlichen' });

    for (const caption of ['ship it', 'ship!', '', ' ', 'a'.repeat(21), 'v2']) {
      expect(reportBody(['review', 's1', '--prompt', '/volant-ship', '--caption', caption])).toBeNull();
      expect(parseReport({ sessionId: 's1', kind: 'review', prompt: '/publish', caption }, reportTools())).toBeNull();
    }

    // The CLI names the refused argument and its rule.
    expect(reportProblem(['review', 's1', '--prompt', '/volant-ship', '--caption', 'a'.repeat(21)])).toBe('--caption takes one word of at most 20 letters.');
    expect(reportProblem(['link', 's1', '--label', 'PR', '--target', 'https://example.com/a b'])).toBe('--target takes an http(s) URL with no space.');
    expect(reportProblem(['review', 's1', '--prompt', '/volant-ship', '--caption', 'ship'])).toBeNull();
    expect(reportProblem(['review', 's1', '--prompt', '/publish', '--caption'])).toBe('--caption takes one word of at most 20 letters.');
    // --summary given bare is taken as left out.
    expect(reportProblem(['review', 's1', '--prompt', '/publish', '--summary'])).toBeNull();
  });

  it('take the review report by its earlier name, approval, in the CLI and at /report, and send it as review', () => {
    const review = { sessionId: 's1', kind: 'review', prompt: '/publish', summary: 'Ready', caption: null, report: null };

    for (const kind of ['review', 'approval']) {
      expect(reportBody([kind, 's1', '--prompt', '/publish', '--summary', 'Ready'])).toEqual(review);
      expect(parseReport({ sessionId: 's1', kind, prompt: '/publish', summary: 'Ready' }, reportTools())).toEqual(review);
      expect(reportRoute(reportTools()).input.parse({ sessionId: 's1', kind, prompt: '/publish', summary: 'Ready', credential: 'c' })).toEqual({ value: { report: review, environment: {}, credential: 'c' } });
      // The prompt is optional by either name: without it the operator replies in the session.
      expect(reportBody([kind, 's1', '--summary', 'Ready'])).toEqual({ ...review, prompt: null });
      expect(parseReport({ sessionId: 's1', kind, summary: 'Ready' }, reportTools())).toEqual({ ...review, prompt: null });
    }

    expect(reportUsage(reportTools())).not.toContain('approval');
  });
});

describe("a link report of the work's own issue", () => {
  const OWN = { sessionId: 's1', kind: 'link', label: 'Issue #7', target: issue('7').url, own: 'yes' };

  async function working() {
    const context = setup();
    context.services.flow.send({ type: 'new-session', prompt: 'Fix it', repoRoot: 'D:/git/widgets' });
    await context.activity.settled();
    return { ...context, items: () => context.store.work.workItemsForTicket(context.store.work.findTicket('github', '7')?.id ?? -1) };
  }

  it('is recorded while a poll runs, and that poll, which read the issue before the link arrived, leaves the issue out', async () => {
    const { store, source, services, items } = await working();
    const gate = deferred();
    source.gate = gate.promise;
    source.result = { tickets: [issue('7')] };
    const polling = services.sources.read('github');
    await vi.waitFor(() => expect(source.polls).toBe(1));

    expect(await services.reports.report(OWN, ...caller(store, 's1'))).toEqual({ refused: null });
    expect(store.work.linksFor(1)).toMatchObject([{ target: OWN.target }]);

    gate.resolve();
    // The read did list the issue.
    expect(await polling).toMatchObject([{ sourceKey: '7', assigned: true }]);
    expect(items()).toEqual([]);
  });

  it('is recorded when the source cannot be read, and holds at the next poll that can', async () => {
    const { store, source, services, items } = await working();
    source.result = { error: 'GitHub is down' };
    expect(await services.reports.report(OWN, ...caller(store, 's1'))).toEqual({ refused: null });
    expect(await services.sources.read('github')).toBeNull();

    source.result = { tickets: [issue('7')] };
    await services.sources.read('github');
    expect(items()).toEqual([]);
  });
});

describe('a report tool added by registration alone', () => {
  it('is parsed by the CLI and the server, and listed in the usage text, only once it is registered', () => {
    const tools = withAcme();
    const body = reportBody(['acme', 's1', '--note', ' Ready '], null, tools);

    expect(body).toEqual({ sessionId: 's1', kind: 'acme', note: 'Ready' });
    expect(parseReport(body, tools)).toEqual({ sessionId: 's1', kind: 'acme', note: 'Ready' });
    expect(reportBody(['acme', 's1', '--note'], null, tools)).toBeNull();
    expect(parseReport({ sessionId: 's1', kind: 'acme', note: ' ' }, tools)).toBeNull();
    expect(reportUsage(tools)).toContain('  report acme <sessionId> --note <text>\n');

    expect(reportBody(['acme', 's1', '--note', 'Ready'])).toBeNull();
    expect(parseReport({ sessionId: 's1', kind: 'acme', note: 'Ready' }, reportTools())).toBeNull();
  });

  it("is offered in a session's contract, checked, applied and shown in History", async () => {
    const tools = withAcme();
    const { store, source, services, activity } = setup(undefined, undefined, undefined, undefined, undefined, { reports: tools });
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();

    expect(store.sessions.session('s1')?.reports).toContain('acme');
    expect(services.reports.sessionContract(store.sessions.session('s1')!)).toContain('\n- `acme --note <text>`, when acme asks for a note.');

    expect(await services.reports.report({ sessionId: 's1', kind: 'acme', note: 'Nope' }, ...caller(store, 's1'))).toEqual({ refused: 'acme refuses Nope.' });
    expect(await services.reports.report({ sessionId: 's1', kind: 'acme', note: 'Ready' }, ...caller(store, 's1'))).toEqual({ refused: null });
    expect(store.work.linksFor(1)).toMatchObject([{ label: 'Ready', target: 'https://example.com/note' }]);

    const entries = historyView(store.ticketHistory(1)!, T0, HISTORY_HARNESSES, BUILT_IN_KEY_LABELS, tools).sections.flatMap((section) => section.entries);

    // Both reports came at T0, so History may list them in either order.
    expect(entries.filter((entry) => entry.category === 'report').map((entry) => [entry.text, entry.refused, entry.lines]).sort()).toEqual([
      ['Noted Nope for acme', 'acme refuses Nope.', []],
      ['Noted Ready for acme', null, []],
    ]);
  });
});
