import { describe, expect, it } from 'vitest';
import type { PolledTicket } from '../../../../domain/src/contract/source.js';
import { MINUTE, Rig, issue, settings } from './flowRig.js';

const ISSUE = issue('7');

/** A case of another source, whose session works in it. */
const CASE: PolledTicket = { ...issue('T1'), ref: 'T1', url: 'https://desk.example.com/T1' };

function setup(options: ConstructorParameters<typeof Rig>[0] = {}) {
  const h = new Rig(options);
  const pollCase = (...tickets: PolledTicket[]) => h.act({ type: 'poll', source: 'zoho', tickets });
  const session = h.started(h.triaged(pollCase(CASE)[0], 'support:defect')[0]);
  const work = h.store.sessions.session(session)!.workItemId;

  return {
    h,
    pollCase,
    session,
    work,
    link: (target = ISSUE.url, own: string | null = 'yes', from = session) => h.send({ type: 'report', sessionId: from, report: { kind: 'link', label: 'Issue #7', target, own } }),
    /** The issue's work items by status, oldest first; none when its ticket is not stored. */
    items: () => h.store.work.workItemsForTicket(h.store.work.findTicket('github', '7')?.id ?? -1).map((item) => item.status).reverse(),
  };
}

describe("an issue another open work item's session reported as its own", () => {
  it('gets no work item while that work item is open, whether it was linked before it was stored or before it was assigned', () => {
    const unseen = setup();
    expect(unseen.link().refused).toBeNull();
    expect([unseen.h.poll(ISSUE), unseen.h.poll(ISSUE), unseen.items()]).toEqual([[], [], []]);

    const unassigned = setup();
    unassigned.h.poll(issue('7', false));
    unassigned.link();
    expect([unassigned.h.poll(ISSUE), unassigned.h.poll(ISSUE), unassigned.items()]).toEqual([[], [], []]);
  });

  it('gets its work item and triage at the next poll after that work item is done', () => {
    const { h, link, work, items } = setup();
    link();
    h.poll(ISSUE);
    expect(h.act({ type: 'mark-done', workItemId: work }).filter((action) => action.type === 'triage')).toEqual([]);
    expect(h.poll(ISSUE).map((action) => action.type)).toEqual(['triage']);
    expect(items()).toEqual(['triaging']);
  });

  it('gets its work item and triage at the next poll after that work item is deleted, whether or not the issue was stored', () => {
    for (const seen of [false, true]) {
      const { h, link, work, items } = setup();
      if (seen) h.triaged(h.poll(ISSUE)[0], 'dev:question');
      link();
      expect([h.poll(ISSUE), items()]).toEqual([[], []]);
      h.act({ type: 'delete', workItemId: work });
      expect(h.store.work.workItem(work)).toBeNull();
      expect(h.poll(ISSUE).map((action) => action.type)).toEqual(['triage']);
      expect(items()).toEqual(['triaging']);
    }
  });

  it('loses its unstarted or queued work item at the report, which then never starts', () => {
    const unstarted = setup();
    unstarted.h.triaged(unstarted.h.poll(ISSUE)[0], 'dev:question');
    expect(unstarted.items()).toEqual(['unstarted']);
    unstarted.link();
    expect(unstarted.items()).toEqual([]);

    // The case's session holds the only slot, so the issue's work item queues.
    const queued = setup({ settings: settings({ sessions: { concurrency: 1 } }) });
    queued.h.triaged(queued.h.poll(ISSUE)[0], 'support:defect');
    expect(queued.items()).toEqual(['queued']);
    queued.link();
    expect(queued.items()).toEqual([]);
    queued.h.settings = settings({ sessions: { concurrency: 5 } });
    expect([queued.h.act({ type: 'tick' }), queued.h.poll(ISSUE), queued.items()]).toEqual([[], [], []]);
  });

  it('loses a work item whose triage runs once the triage ends, which starts nothing', () => {
    const { h, link, items } = setup();
    const triage = h.poll(ISSUE)[0];
    link();
    h.poll(ISSUE);
    expect(h.triaged(triage, 'support:defect')).toEqual([]);
    expect([h.poll(ISSUE), items()]).toEqual([[], []]);
  });

  it('keeps a work item that has a session', () => {
    const { h, link, items } = setup();
    const issueSession = h.started(h.triaged(h.poll(ISSUE)[0], 'support:defect')[0]);
    expect(link().refused).toBeNull();
    h.poll(ISSUE);
    expect(items()).toEqual(['running']);
    expect(h.store.work.workItem(h.store.sessions.session(issueSession)!.workItemId)?.unassignedAt).toBeNull();
  });

  it('does not return as new work when its own work item was already done', () => {
    const { h, link, work, items } = setup();
    h.poll(ISSUE);
    h.act({ type: 'mark-done', workItemId: h.store.work.workItemsForTicket(h.store.work.findTicket('github', '7')!.id)[0]!.id });
    link();
    h.poll(ISSUE);
    h.act({ type: 'mark-done', workItemId: work });
    expect([h.poll(ISSUE), items()]).toEqual([[], ['done']]);
  });

  it('is matched by its link key, whatever the case or the comment anchor of the link', () => {
    const target = 'https://github.com/Acme/Widgets/issues/7#issuecomment-123';
    const first = setup();
    first.link(target);
    expect([first.h.poll(ISSUE), first.items()]).toEqual([[], []]);

    const stored = setup();
    stored.h.triaged(stored.h.poll(ISSUE)[0], 'dev:question');
    stored.link(target);
    expect(stored.items()).toEqual([]);
  });

  it('keeps its work item when the link comes from a work item already done', () => {
    const { h, link, work, items } = setup();
    h.triaged(h.poll(ISSUE)[0], 'dev:question');
    h.act({ type: 'mark-done', workItemId: work });
    link();
    h.poll(ISSUE);
    expect(items()).toEqual(['unstarted']);
  });

  it("is not left out for an earlier work item's link when the reporting ticket returns", () => {
    const { h, pollCase, link, work, items } = setup();
    link();
    h.act({ type: 'mark-done', workItemId: work });
    pollCase();
    h.now += MINUTE;
    const again = h.started(h.triaged(pollCase(CASE)[0], 'support:defect')[0]);
    expect(h.store.sessions.session(again)!.workItemId).not.toBe(work);
    expect(h.poll(ISSUE).map((action) => action.type)).toEqual(['triage']);
    expect(items()).toEqual(['triaging']);
  });

  it('gets its work item as usual when the link is plain, only mentioned, or reported by a session of the issue itself', () => {
    const plain = setup();
    plain.link(ISSUE.url, null);
    expect(plain.h.poll(ISSUE).map((action) => action.type)).toEqual(['triage']);

    const mentioned = setup();
    mentioned.h.store.work.addLink({ ticketId: mentioned.h.store.work.findTicket('zoho', 'T1')!.id, label: 'Issue #7', target: ISSUE.url, reportedAt: mentioned.h.now, mentioned: true });
    expect(mentioned.h.poll(ISSUE).map((action) => action.type)).toEqual(['triage']);

    const itself = setup();
    const issueSession = itself.h.started(itself.h.triaged(itself.h.poll(ISSUE)[0], 'support:defect')[0]);
    itself.link(ISSUE.url, 'yes', issueSession);
    itself.h.poll(ISSUE);
    expect(itself.items()).toEqual(['running']);
  });

  it('stays left out when triage links it again, and returns once a session reports it again without --own', () => {
    const { h, link, items } = setup();
    const ticketId = h.store.work.findTicket('zoho', 'T1')!.id;
    link();

    for (const mentioned of [true, false]) {
      h.store.work.addLink({ ticketId, label: 'Issue', target: ISSUE.url, reportedAt: h.now, mentioned });
      expect(h.poll(ISSUE)).toEqual([]);
    }

    link(ISSUE.url, null);
    expect(h.poll(ISSUE).map((action) => action.type)).toEqual(['triage']);
    expect(items()).toEqual(['triaging']);
  });

  it('keeps its work item where another environment manages the project, as the operator started it there', () => {
    const { h, link, items } = setup();
    h.triaged(h.poll(ISSUE)[0], 'dev:question');
    h.environment = 'env-here';
    h.settings = { ...h.settings, projects: { p: { name: 'P', managedBy: { id: 'env-other' } } as never } };
    link();
    h.act({ type: 'poll', source: 'github', tickets: [ISSUE], lookup: true });
    expect(items()).toEqual(['unstarted']);
  });
});
