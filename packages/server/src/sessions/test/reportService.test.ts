import { afterEach, describe, expect, it } from 'vitest';
import { registry } from '@volant/shared/registry';
import { reportTools } from '@volant/domain/reports/reports';
import type { FlowEvent } from '../../flow/flow.js';
import type { PolledTicket } from '@volant/domain/contract/source';
import type { HarnessKind, SessionOps } from '@volant/domain/contract/harness';
import type { Approval, Session, Ticket, WorkItem } from '@volant/domain/model';
import { REPORT_CHECK_MS } from '../../sources/service.js';
import { RECHECK_MS, REPORT_DEADLINE_MS, ReportService } from '../reportService.js';
import type { ReportServiceDeps } from '../reportService.js';
import type { Store } from '../../db/store.js';
import { migrated } from '../../test/migrated.js';
import { storeOwners } from '../../test/owners.js';

const stores: Store[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));

  return { promise, resolve };
}

/**
 * The report service over one task session s1 of work item 1 on GitHub ticket #5, running under launch L1, and another session s2 under L2,
 * each with a current credential (`own`, `other`) in a store at the current schema, built from its declared ports alone: `ops` is what the
 * session's harness authorizes, `reads` answers each read of the ticket's source in turn, and `sleep` resolves a wait of REPORT_CHECK_MS or
 * RECHECK_MS only when the test releases it, and any other wait when the test resolves `timeout`.
 */
function reporting(ops: SessionOps = {}) {
  const session = { id: 's1', workItemId: 1, kind: 'task', harness: 'acme', outcome: null, state: 'running', reports: ['done'], cwd: 'D:/git/widgets-5', launchId: 'L1' } as unknown as Session;
  const store = migrated.open();

  stores.push(store);
  storeOwners(store, [1, 2], { s1: 1, s2: 2 });
  store.sessions.updateSession('s1', { launchId: 'L1' });
  store.sessions.updateSession('s2', { launchId: 'L2' });

  const current = (sessionId: string, launchId: string): string => {
    const value = store.credentials.issue(sessionId, launchId, launchId)!;

    store.credentials.promote(sessionId, launchId);
    return value;
  };
  const own = current('s1', 'L1');
  const other = current('s2', 'L2');
  const clock = { now: 0 };
  const slept: number[] = [];
  let timeout = deferred<void>();
  const item = { id: 1, ticketId: 1, status: 'running', playbook: 'dev:fix' } as WorkItem;
  // The work item's playbook, which a test can make ask for a review before done, and its approval.
  const playbooks = new Map<string, { kind: 'task'; reviewBeforeDone?: true }>([['dev:fix', { kind: 'task' }]]);
  const gate: { approval: Approval | null } = { approval: null };
  // The work item's child sessions, which a test can add.
  const children: Session[] = [];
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
    sessions: { session: (id) => (id === session.id ? session : null), sessionsFor: () => [session, ...children], doneChecks: () => checks },
    work: { workItem: (id) => (id === item.id ? item : null), ticket: (id) => (id === ticket.id ? ticket : null), worktreesFor: () => [], approval: () => gate.approval },
    playbooks: () => playbooks,
    reports: reportTools(),
    harnesses,
    credentials: store.credentials,
    sources: {
      source: (name) => (name === 'github' ? ({} as never) : undefined),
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
    now: () => clock.now,
    sleep: (ms) => {
      if (ms in waits) return waits[ms as keyof typeof waits].promise;
      slept.push(ms);
      return timeout.promise;
    },
    // The work item's artifacts: one in its artifact folder in the session's folder, and a file elsewhere, which becomes an external artifact.
    artifactNamed: (workItemId, cwd, path) =>
      workItemId === 1 && cwd === 'D:/git/widgets-5' && path === 'D:/git/widgets-5/.wip/artifacts/w1/review-pr/review.md'
        ? { name: 'review-pr/review.md' }
        : workItemId === 1 && path === 'D:/drafts/reply.md'
          ? { name: '@3/reply.md' }
          : { why: 'no such file' },
    log: (line) => logs.push(line),
  };

  const service = new ReportService(deps);

  return {
    service,
    /** Reports `body` with s1's own credential, or `credential`. */
    report: (body: Parameters<ReportService['report']>[0], environment: Record<string, string> = {}, credential: string | null = own) => service.report(body, environment, credential),
    session,
    store,
    own,
    other,
    clock,
    slept,
    timeout: () => {
      timeout.resolve();
      timeout = deferred<void>();
    },
    sent,
    refused,
    logs,
    reads,
    lookups,
    waits,
    gitCalls,
    playbooks,
    gate,
    children,
  };
}

const LINES = {
  missing: 'This shell has no Volant Code credential for session s1, so the report was not recorded. Ask the operator to stop and resume the session from Volant Code, then report again; if another Codex window or terminal has this session open, close it first.',
  pending: 'Volant Code is still confirming this run of session s1, so the report was not recorded. Retry in a few seconds.',
  invalid: "This report's credential is not session s1's current one, so it was not recorded. Ask the operator to close any other window that has this session open, then stop and resume it from Volant Code.",
  foreign: "This report carries another session's credential, so it was not recorded for session s1. Report only for your own session, with the session ID in your instructions.",
  ended: 'Session s1 has ended in Volant Code, so the report was not recorded. If you were just resumed, retry in a few seconds; otherwise ask the operator to resume the session.',
};

const assigned = (yes: boolean): PolledTicket[] => [{ sourceKey: '5', assigned: yes } as PolledTicket];

describe('session reports', () => {
  it('refuses a report its harness does not authorize for the caller before its check reads git, recording only the fields History keeps', async () => {
    const r = reporting({ authorizeReport: (environment) => (environment['AGENT'] === 'other' ? { refused: 'This copy of the session may not report.' } : null) });

    expect(await r.report({ sessionId: 's1', kind: 'worktree', path: 'D:/git/widgets-5' }, { AGENT: 'other' })).toEqual({ refused: 'This copy of the session may not report.' });
    expect(await r.report({ sessionId: 's1', kind: 'review', prompt: 'Ship it to production' }, { AGENT: 'other' })).toEqual({ refused: 'This copy of the session may not report.' });
    expect(r.gitCalls).toEqual([]);
    expect(r.refused).toEqual([
      { event: { type: 'report', sessionId: 's1', report: { kind: 'worktree', path: 'D:/git/widgets-5' } }, message: 'This copy of the session may not report.' },
      { event: { type: 'report', sessionId: 's1', report: { kind: 'review' } }, message: 'This copy of the session may not report.' },
    ]);
    expect(r.sent).toEqual([]);
  });

  it("sends a review report with its draft's artifact, in the artifact folder or elsewhere, and refuses one whose draft is no artifact", async () => {
    const r = reporting();
    const approval = { sessionId: 's1', kind: 'review', prompt: '/publish', caption: null, summary: 'post the reply' };

    expect(await r.report({ ...approval, report: 'D:/git/widgets-5/.wip/artifacts/w1/review-pr/review.md' })).toEqual({ refused: null });
    expect(await r.report({ ...approval, report: 'D:/drafts/reply.md' })).toEqual({ refused: null });
    expect(await r.report({ ...approval, report: null })).toEqual({ refused: null });
    expect(r.sent.map((event) => event.type === 'report' && event.report['artifact'])).toEqual(['review-pr/review.md', '@3/reply.md', null]);
    expect(await r.report({ ...approval, report: 'D:/drafts/gone.md' })).toEqual({ refused: 'D:/drafts/gone.md is not an artifact: no such file.' });
    expect(r.sent).toHaveLength(3);
    expect(r.refused.map((one) => one.message)).toEqual(['D:/drafts/gone.md is not an artifact: no such file.']);
  });

  it('refuses a worktree report naming a folder git does not list, after the caller passes', async () => {
    const r = reporting({ authorizeReport: () => null });

    expect(await r.report({ sessionId: 's1', kind: 'worktree', path: 'D:/git/widgets-5' })).toEqual({ refused: 'D:/git/widgets-5 is not a git worktree.' });
    expect(r.gitCalls.length).toBeGreaterThan(0);
    expect(r.sent).toEqual([]);
  });

  it('reads the source again after a done report it found assigned, and sends what the second read finds', async () => {
    const r = reporting();

    r.reads.push(Promise.resolve(assigned(true)), Promise.resolve(assigned(false)));
    expect(await r.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: null });
    expect(r.sent).toEqual([{ type: 'report', sessionId: 's1', report: { kind: 'done', assigned: true } }]);

    r.waits[RECHECK_MS].resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(r.sent.at(-1)).toEqual({ type: 'done-checked', sessionId: 's1', attempt: 7, assigned: false });
  });

  it('leaves a done report whose lookup failed to the second read, and sends why a second failed lookup failed, reading no more', async () => {
    const r = reporting();
    const failed = { failed: 'Could not look up #5: GitHub is not reachable.' };

    r.lookups.push(failed);
    expect(await r.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: null });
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
    expect(await r.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: null });
    expect(r.sent).toEqual([{ type: 'report', sessionId: 's1', report: { kind: 'done', assigned: false } }]);
    expect(r.logs).toEqual([`session s1: accepted its done report for #5 without checking github, which took over ${REPORT_CHECK_MS / 1000} s to answer`]);
  });

  it("refuses a done report before a review where the playbook asks for one, without reading the source, and words the contract's done line for it", async () => {
    const r = reporting();
    const done = (contract: string) => contract.split('\n').find((line) => line.startsWith('- `done`'));

    r.session.reports = ['done', 'review'];
    expect(done(r.service.sessionContract(r.session))).toBe('- `done`, when every part of the work item is complete and this session has nothing left to do.');
    r.playbooks.get('dev:fix')!.reviewBeforeDone = true;
    expect(done(r.service.sessionContract(r.session))).toBe('- `done`, only after your `review` report, when every part of the work item is complete and this session has nothing left to do.');

    r.reads.push(Promise.resolve(assigned(false)));
    expect(await r.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: "Report `review` first; `done` follows the operator's review." });
    expect(r.reads).toHaveLength(1);
    expect(r.sent).toEqual([]);
    expect(r.refused).toEqual([{ event: { type: 'report', sessionId: 's1', report: { kind: 'done' } }, message: "Report `review` first; `done` follows the operator's review." }]);

    // Once reviewed, as an approved follow-up is, the gate is open: the done line is the usual one and the source is read.
    r.gate.approval = { workItemId: 1, prompt: '/publish', caption: null, summary: null, draft: null, state: 'none', approved: true, sessionId: null, sending: null, taken: false };
    expect(done(r.service.sessionContract(r.session))).toBe('- `done`, when every part of the work item is complete and this session has nothing left to do.');
    expect(await r.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: null });
    expect(r.sent).toEqual([{ type: 'report', sessionId: 's1', report: { kind: 'done', assigned: false } }]);
  });

  it('refuses done and review for an active child before the closed review gate, without reading the source, then done for the gate once the child idles', async () => {
    const r = reporting();
    const child = { id: 'c1', workItemId: 1, kind: 'child', state: 'running', stateDetail: null } as Session;

    r.session.reports = ['done', 'review'];
    r.playbooks.get('dev:fix')!.reviewBeforeDone = true;
    r.children.push(child);
    r.reads.push(Promise.resolve(assigned(false)));

    expect(await r.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: 'Stop c1 or let it finish first.' });
    expect(await r.report({ sessionId: 's1', kind: 'review', summary: 'Fixed' })).toEqual({ refused: 'Stop c1 or let it finish first.' });
    expect(r.reads).toHaveLength(1);
    expect(r.sent).toEqual([]);

    child.state = 'idle';
    expect(await r.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: "Report `review` first; `done` follows the operator's review." });
    expect(r.reads).toHaveLength(1);
    expect(r.sent).toEqual([]);
  });

  it('names the report command with the Node.js the settings give and the Volant Code folder in forward slashes', () => {
    expect(reporting().service.reportCommand()).toBe('node "C:/Users/ada/.volant/server.js" report');
  });
});

describe("a report's credential", () => {
  it('takes the current credential under the current launch, and refuses one missing for every session, a running one included', async () => {
    const r = reporting();

    expect(await r.report({ sessionId: 's1', kind: 'stage', stage: 'Reading' })).toEqual({ refused: null });
    expect(await r.report({ sessionId: 's1', kind: 'stage', stage: 'Reading' }, {}, null)).toEqual({ refused: LINES.missing });
    expect(r.sent).toHaveLength(1);
  });

  it("asks the session's own pending credential to retry, and takes it once its launch is confirmed", async () => {
    const r = reporting();
    const next = r.store.credentials.issue('s1', 'L1', 'L1')!;

    expect(await r.report({ sessionId: 's1', kind: 'stage', stage: 'Reading' }, {}, next)).toEqual({ refused: LINES.pending });
    r.store.credentials.promote('s1', 'L1');
    expect(await r.report({ sessionId: 's1', kind: 'stage', stage: 'Reading' }, {}, next)).toEqual({ refused: null });
    // The credential it replaced is taken no more.
    expect(await r.report({ sessionId: 's1', kind: 'stage', stage: 'Reading' }, {}, r.own)).toEqual({ refused: LINES.invalid });
  });

  it("refuses an unknown value, and another session's current or pending credential, naming no other session", async () => {
    const r = reporting();
    const otherPending = r.store.credentials.issue('s2', 'L2', 'L3')!;

    expect(await r.report({ sessionId: 's1', kind: 'stage', stage: 'Reading' }, {}, 'vsc_unknown')).toEqual({ refused: LINES.invalid });
    expect(await r.report({ sessionId: 's1', kind: 'stage', stage: 'Reading' }, {}, r.other)).toEqual({ refused: LINES.foreign });
    expect(await r.report({ sessionId: 's1', kind: 'stage', stage: 'Reading' }, {}, otherPending)).toEqual({ refused: LINES.foreign });
    expect(r.refused.map((one) => one.message).join(' ')).not.toContain('s2');
  });

  it('refuses an ended session, whatever its credential, until a confirmed resume makes a new one current', async () => {
    const r = reporting();

    r.session.state = 'ended';
    expect(await r.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: LINES.ended });

    // A resume stores its launch first, then issues for it; the resumed process asks to retry until its resume is confirmed.
    r.store.sessions.updateSession('s1', { launchId: 'L2' });
    const resumed = r.store.credentials.issue('s1', 'L2', 'L2')!;

    expect(await r.report({ sessionId: 's1', kind: 'stage', stage: 'Back' }, {}, resumed)).toEqual({ refused: LINES.pending });
    r.store.credentials.promote('s1', 'L2');
    Object.assign(r.session, { state: 'idle', launchId: 'L2' });
    expect(await r.report({ sessionId: 's1', kind: 'stage', stage: 'Back' }, {}, resumed)).toEqual({ refused: null });
    expect(await r.report({ sessionId: 's1', kind: 'stage', stage: 'Back' }, {}, r.own)).toEqual({ refused: LINES.invalid });
  });

  it('refuses at the late check when the launch moved during the report tool’s check, and sends nothing', async () => {
    const r = reporting();
    const read = deferred<PolledTicket[] | null>();

    r.reads.push(read.promise);
    const answer = r.report({ sessionId: 's1', kind: 'done' });

    await new Promise((resolve) => setImmediate(resolve));
    r.session.launchId = 'L9';
    read.resolve(assigned(false));
    expect(await answer).toEqual({ refused: LINES.invalid });
    expect(r.sent).toEqual([]);
  });

  it('applies no report once the shared deadline has passed, so the command never fails a report the server then records', async () => {
    const r = reporting();
    const read = deferred<PolledTicket[] | null>();

    r.reads.push(read.promise);
    const answer = r.report({ sessionId: 's1', kind: 'done' });

    await new Promise((resolve) => setImmediate(resolve));
    r.clock.now = REPORT_DEADLINE_MS + 1;
    read.resolve(assigned(false));
    expect((await answer).refused).toContain('took too long');
    expect(r.sent).toEqual([]);
  });

  it("gives a harness's read only what the deadline leaves the report tool's check, asks once more after it, and takes the report the read settles", async () => {
    let adopted = false;
    const reads: number[] = [];
    const r = reporting({ authorizeReport: () => (adopted ? null : { refused: 'Not yet known.', reread: () => (reads.push(1), new Promise<void>(() => {})) }) });

    r.clock.now = 1_000;
    const late = r.report({ sessionId: 's1', kind: 'stage', stage: 'Reading' });

    await new Promise((resolve) => setImmediate(resolve));
    expect(r.slept).toEqual([REPORT_DEADLINE_MS - REPORT_CHECK_MS - 500]);
    r.timeout();
    expect(await late).toEqual({ refused: 'Not yet known.' });
    expect(reads).toEqual([1]);

    // A read that adopts the caller's conversation lets the report through on the second ask.
    const settling = reporting({ authorizeReport: () => (adopted ? null : { refused: 'Not yet known.', reread: async () => void (adopted = true) }) });

    expect(await settling.report({ sessionId: 's1', kind: 'stage', stage: 'Reading' })).toEqual({ refused: null });
  });

  it('keeps no credential in a refusal, the flow event or a log line, and redacts one a report field carries', async () => {
    const r = reporting();
    const sentinel = `vsc_${'S'.repeat(43)}`;

    expect(await r.report({ sessionId: 's1', kind: 'stage', stage: `Printed ${sentinel}` }, {}, 'vsc_wrong')).toEqual({ refused: LINES.invalid });
    expect(await r.report({ sessionId: 's1', kind: 'stage', stage: `Printed ${sentinel}` })).toEqual({ refused: null });
    expect(r.refused[0]!.event).toEqual({ type: 'report', sessionId: 's1', report: { kind: 'stage', stage: 'Printed vsc_[redacted]' } });
    // The flow redacts what it applies (flow.ts `handle`); the service sends the report as checked.
    expect(JSON.stringify([r.refused, r.logs])).not.toMatch(new RegExp(`${r.own}|${sentinel}|vsc_wrong`));
    expect(JSON.stringify(r.sent)).not.toContain(r.own);

    // A report tool's refusal that quotes a field is redacted in History and in the answer.
    const quoted = await r.report({ sessionId: 's1', kind: 'worktree', path: `D:/git/${sentinel}` });

    expect(quoted.refused).toBe('D:/git/vsc_[redacted] is not a git worktree.');
    expect(r.refused.at(-1)!.message).toBe(quoted.refused);
  });
});
