import { describe, expect, it } from 'vitest';
import { registry } from '@volant/shared/registry';
import { reportTools } from '@volant/domain/reports/reports';
import type { FlowEvent } from '../../flow/flow.js';
import type { PolledTicket } from '@volant/domain/contract/source';
import type { HarnessKind, SessionOps } from '@volant/domain/contract/harness';
import type { Session, Ticket, WorkItem } from '@volant/domain/model';
import { REPORT_CHECK_MS } from '../../sources/service.js';
import { RECHECK_MS, ReportService } from '../reportService.js';
import type { ReportServiceDeps } from '../reportService.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));

  return { promise, resolve };
}

/**
 * The report service over one task session s1 of work item 1 on GitHub ticket #5, built from its declared ports alone: `ops` is what the
 * session's harness authorizes, `reads` answers each read of the ticket's source in turn, and `sleep` resolves a wait of REPORT_CHECK_MS or
 * RECHECK_MS only when the test releases it.
 */
function reporting(ops: SessionOps = {}) {
  const session = { id: 's1', workItemId: 1, kind: 'task', harness: 'acme', outcome: null, state: 'running', reports: ['done'], cwd: 'D:/git/widgets-5' } as unknown as Session;
  const item = { id: 1, ticketId: 1, status: 'running' } as WorkItem;
  const ticket = { id: 1, source: 'github', sourceKey: '5', ref: '#5' } as Ticket;
  const sent: FlowEvent[] = [];
  const refused: Array<{ event: FlowEvent; message: string }> = [];
  const logs: string[] = [];
  const reads: Array<Promise<PolledTicket[] | null>> = [];
  /** An environment that does not manage the project: each check's lookup answer in turn, or why it failed. */
  const lookups: Array<boolean | { failed: string }> = [];
  const waits = { [REPORT_CHECK_MS]: deferred<void>(), [RECHECK_MS]: deferred<void>() };
  const checks: Array<{ sessionId: string; attempt: number }> = [];
  const gitCalls: string[][] = [];
  const harnesses = registry<HarnessKind>();

  harnesses.add('acme', { session: () => ops, instructions: {} } as unknown as HarnessKind);
  const deps: ReportServiceDeps = {
    sessions: { session: (id) => (id === session.id ? session : null), sessionByNativeId: () => null, sessionsFor: () => [session], doneChecks: () => checks },
    work: { workItem: (id) => (id === item.id ? item : null), ticket: (id) => (id === ticket.id ? ticket : null), worktreesFor: () => [] },
    reports: reportTools(),
    harnesses,
    sources: {
      source: (name) => (name === 'github' ? ({} as never) : undefined),
      read: () => reads.shift() ?? Promise.resolve(null),
      withAssignment: async () => ({ error: 'unused' }),
      // The managing environment's check: a poll, false when it fails, late past REPORT_CHECK_MS (SourcesService.assignedNow).
      assignedNow: async (one) => {
        if (lookups.length > 0) return lookups.shift()!;
        const tickets = await Promise.race([reads.shift() ?? Promise.resolve(null), waits[REPORT_CHECK_MS].promise.then(() => 'late' as const)]);

        return tickets === 'late' ? tickets : (tickets?.some((entry) => entry.sourceKey === one.sourceKey && entry.assigned) ?? false);
      },
    },
    starts: { unsettled: () => false, reconcile: async () => [] },
    git: async (args) => (gitCalls.push(args), { code: 1, stdout: '', stderr: 'not a worktree' }) as never,
    nodePath: () => 'node',
    volantFolder: 'C:\\Users\\ada\\.volant',
    send: (event) => {
      sent.push(event);

      // A done report the first read found assigned leaves a pending check, as the flow records it.
      if (event.type === 'report' && event.report['kind'] === 'done' && (event.report['assigned'] === true || event.report['assigned'] === 'unchecked')) {
        session.outcome = 'done';
        checks.push({ sessionId: 's1', attempt: 7 });
      }

      return { actions: [], refused: null };
    },
    refuse: (event, message) => refused.push({ event, message }),
    stopped: () => false,
    sleep: (ms) => waits[ms as keyof typeof waits]?.promise ?? new Promise(() => {}),
    // The work item's artifacts: one in its artifact folder in the session's folder, and a file elsewhere, which becomes an external artifact.
    artifactNamed: (workItemId, cwd, path) =>
      workItemId === 1 && cwd === 'D:/git/widgets-5' && path === 'D:/git/widgets-5/.wip/artifacts/w1/review-pr/review.md'
        ? { name: 'review-pr/review.md' }
        : workItemId === 1 && path === 'D:/drafts/reply.md'
          ? { name: '@3/reply.md' }
          : { why: 'no such file' },
    log: (line) => logs.push(line),
  };

  return { service: new ReportService(deps), sent, refused, logs, reads, lookups, waits, gitCalls };
}

const assigned = (yes: boolean): PolledTicket[] => [{ sourceKey: '5', assigned: yes } as PolledTicket];

describe('session reports', () => {
  it('refuses a report its harness does not authorize for the caller before its check reads git, recording only the fields History keeps', async () => {
    const r = reporting({ authorizeReport: (environment) => (environment['AGENT'] === 'other' ? 'This copy of the session may not report.' : null) });

    expect(await r.service.report({ sessionId: 's1', kind: 'worktree', path: 'D:/git/widgets-5' }, { AGENT: 'other' })).toEqual({ refused: 'This copy of the session may not report.' });
    expect(await r.service.report({ sessionId: 's1', kind: 'approval', prompt: 'Ship it to production' }, { AGENT: 'other' })).toEqual({ refused: 'This copy of the session may not report.' });
    expect(r.gitCalls).toEqual([]);
    expect(r.refused).toEqual([
      { event: { type: 'report', sessionId: 's1', report: { kind: 'worktree', path: 'D:/git/widgets-5' } }, message: 'This copy of the session may not report.' },
      { event: { type: 'report', sessionId: 's1', report: { kind: 'approval' } }, message: 'This copy of the session may not report.' },
    ]);
    expect(r.sent).toEqual([]);
  });

  it("sends an approval report with its draft's artifact, in the artifact folder or elsewhere, and refuses one whose draft is no artifact", async () => {
    const r = reporting();
    const approval = { sessionId: 's1', kind: 'approval', prompt: '/publish', summary: 'post the reply' };

    expect(await r.service.report({ ...approval, report: 'D:/git/widgets-5/.wip/artifacts/w1/review-pr/review.md' })).toEqual({ refused: null });
    expect(await r.service.report({ ...approval, report: 'D:/drafts/reply.md' })).toEqual({ refused: null });
    expect(await r.service.report({ ...approval, report: null })).toEqual({ refused: null });
    expect(r.sent.map((event) => event.type === 'report' && event.report['artifact'])).toEqual(['review-pr/review.md', '@3/reply.md', null]);
    expect(await r.service.report({ ...approval, report: 'D:/drafts/gone.md' })).toEqual({ refused: 'D:/drafts/gone.md is not an artifact: no such file.' });
    expect(r.sent).toHaveLength(3);
    expect(r.refused.map((one) => one.message)).toEqual(['D:/drafts/gone.md is not an artifact: no such file.']);
  });

  it('refuses a worktree report naming a folder git does not list, after the caller passes', async () => {
    const r = reporting({ authorizeReport: () => null });

    expect(await r.service.report({ sessionId: 's1', kind: 'worktree', path: 'D:/git/widgets-5' })).toEqual({ refused: 'D:/git/widgets-5 is not a git worktree.' });
    expect(r.gitCalls.length).toBeGreaterThan(0);
    expect(r.sent).toEqual([]);
  });

  it('reads the source again after a done report it found assigned, and sends what the second read finds', async () => {
    const r = reporting();

    r.reads.push(Promise.resolve(assigned(true)), Promise.resolve(assigned(false)));
    expect(await r.service.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: null });
    expect(r.sent).toEqual([{ type: 'report', sessionId: 's1', report: { kind: 'done', assigned: true } }]);

    r.waits[RECHECK_MS].resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(r.sent.at(-1)).toEqual({ type: 'done-checked', sessionId: 's1', attempt: 7, assigned: false });
  });

  it('leaves a done report whose lookup failed to the second read, and sends why a second failed lookup failed, reading no more', async () => {
    const r = reporting();
    const failed = { failed: 'Could not look up #5: GitHub is not reachable.' };

    r.lookups.push(failed);
    expect(await r.service.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: null });
    expect(r.sent).toEqual([{ type: 'report', sessionId: 's1', report: { kind: 'done', assigned: 'unchecked' } }]);

    r.lookups.push(failed, false);
    r.waits[RECHECK_MS].resolve();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(r.sent.at(-1)).toEqual({ type: 'done-checked', sessionId: 's1', attempt: 7, ...failed });
    expect(r.lookups).toEqual([false]);
  });

  it('accepts a done report when the source takes longer than REPORT_CHECK_MS to answer, and logs it', async () => {
    const r = reporting();

    r.reads.push(new Promise(() => {}));
    r.waits[REPORT_CHECK_MS].resolve();
    expect(await r.service.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: null });
    expect(r.sent).toEqual([{ type: 'report', sessionId: 's1', report: { kind: 'done', assigned: false } }]);
    expect(r.logs).toEqual([`session s1: accepted its done report for #5 without checking github, which took over ${REPORT_CHECK_MS / 1000} s to answer`]);
  });

  it('names the report command with the Node.js the settings give and the Volant Code folder in forward slashes', () => {
    expect(reporting().service.reportCommand()).toBe('node "C:/Users/ada/.volant/server.js" report');
  });
});
