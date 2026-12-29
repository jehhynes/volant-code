import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../flow.js';
import { MESSAGES } from '../flow.js';
import { playbookChoices } from '../../../../domain/src/settings/playbook.js';
import { Rig, issue, playbooks, settings } from './flowRig.js';
import { legacyPrompt } from '../../test/legacyPrompt.js';

const OTHER = { 'dev:other': { description: 'Work out what the ticket needs', reports: ['playbook'], template: '/route-ticket {{ticket.sourceKey}}' } };

function triage(action: FlowAction | undefined): Extract<FlowAction, { type: 'triage' }> {
  if (action?.type !== 'triage') {
    throw new Error(`Expected a triage action, got ${JSON.stringify(action)}`);
  }

  return action;
}

/** Triages issue 1 to dev:question, which waits for Start. */
function unstarted(h: Rig): void {
  h.triaged(h.poll(issue('1'))[0], 'dev:question');
  expect(h.status(1)).toBe('unstarted');
}

describe('Start with guidance… chooses the playbook', () => {
  it("starts with the chosen playbook in place of triage's, and logs it with the start", () => {
    const h = new Rig();
    unstarted(h);

    // dev:develop requires a worktree, which the ticket lacks, so the start runs setup first.
    expect(h.act({ type: 'start', workItemId: 1, guidance: '', playbook: 'dev:develop' })).toMatchObject([{ type: 'start-session', kind: 'setup', prompt: expect.stringMatching(/^\/init-worktree 1/) }]);
    expect(h.item(1)).toMatchObject({ status: 'setup', playbook: 'dev:develop', guidance: null });
    expect(h.store.ticketHistory(1)!.events.find((event) => event.type === 'start')).toMatchObject({ actor: 'operator', fact: { type: 'started', playbook: 'dev:develop' } });
  });

  it("keeps triage's playbook for a start without one or with the same one, and logs no playbook for the first", () => {
    for (const playbook of [undefined, null, 'dev:question']) {
      const h = new Rig();
      unstarted(h);

      expect(h.act({ type: 'start', workItemId: 1, ...(playbook === undefined ? {} : { playbook }) })).toMatchObject([{ type: 'start-session', kind: 'task' }]);
      expect(h.item(1).playbook).toBe('dev:question');
    }

    const h = new Rig();
    unstarted(h);
    h.act({ type: 'start', workItemId: 1 });
    expect(h.store.ticketHistory(1)!.events.find((event) => event.type === 'start')!.fact).toEqual({ type: 'started', playbook: null, guidance: null, prompt: null });
  });

  it('clears the Nothing is newer reason when it starts with another playbook', () => {
    const h = new Rig();
    const action = triage(h.poll(issue('1'))[0]);
    h.act({ type: 'triage-succeeded', triageId: action.triageId, context: 'Context 1', playbook: 'dev:question', immediacy: null, severity: null, model: null, stale: true });
    expect(h.item(1)).toMatchObject({ status: 'unstarted', error: MESSAGES.nothingNew });

    h.act({ type: 'start', workItemId: 1, playbook: 'dev:develop' });
    expect(h.item(1)).toMatchObject({ playbook: 'dev:develop', error: null });
  });

  it('refuses another namespace, a triage playbook and an unknown name, and neither starts nor changes the work item', () => {
    for (const playbook of ['support:defect', 'triage:github', 'dev:missing']) {
      const h = new Rig();
      unstarted(h);

      expect(h.send({ type: 'start', workItemId: 1, guidance: 'Be brief.', playbook }).refused).toBe(`${playbook} is not a task playbook in the dev namespace.`);
      expect(h.item(1)).toMatchObject({ status: 'unstarted', playbook: 'dev:question', guidance: null });
    }
  });

  it('starts a pool pick with the chosen playbook, and refuses one outside the namespace', () => {
    const h = new Rig();
    const action = triage(h.act({ type: 'poll', source: 'github', tickets: [{ ...issue('1', false), pool: true }] })[0]);
    h.act({ type: 'triage-succeeded', triageId: action.triageId, context: 'Context 1', playbook: 'dev:question', immediacy: null, severity: null, model: null });

    expect(h.send({ type: 'pick', ticketId: 1, playbook: 'support:defect' }).refused).toBe('support:defect is not a task playbook in the dev namespace.');
    expect(h.store.work.workItemsForTicket(1)).toEqual([]);

    h.act({ type: 'pick', ticketId: 1, playbook: 'dev:develop' });
    expect(h.store.work.workItemsForTicket(1)).toMatchObject([{ playbook: 'dev:develop' }]);
  });

  it("offers the namespace's task playbooks in settings order, and none without a playbook or for a scheduled run", () => {
    const all = playbooks(undefined, OTHER);

    expect(playbookChoices('dev:question', 'github', 'p', all)).toEqual(['dev:develop', 'dev:question', 'dev:other']);
    expect(playbookChoices('support:defect', 'zoho', 'p', all)).toEqual(['support:defect']);
    expect(playbookChoices(null, 'adhoc', 'p', all)).toEqual([]);
    expect(playbookChoices('ops:review', 'schedule', 'p', all)).toEqual([]);
  });

  it("refuses another playbook for an ad-hoc work item and a scheduled run, which keeps its schedule's", () => {
    const adhoc = new Rig();
    legacyPrompt(adhoc.store.work, { prompt: 'Write hello.txt', repoRoot: 'D:/scratch' }, adhoc.now);

    expect(adhoc.send({ type: 'start', workItemId: 1, playbook: 'dev:question' }).refused).toBe('The playbook of this work item cannot change.');
    expect(adhoc.item(1)).toMatchObject({ status: 'unstarted', playbook: null });

    const ops = { 'ops:review': { description: 'Measure review outcomes', reports: ['done'], template: '/performance-self-review' }, 'ops:other': { description: 'Other', template: 'x' } };
    const scheduled = new Rig({ settings: settings({ schedules: { review: { project: 'p', playbook: 'ops:review', repo: 'research', every: 'day', day: null, at: 9 * 60 } } }), playbooks: playbooks(undefined, ops) });
    // ops:review does not start automatically, so its 09:00 run waits for Start.
    scheduled.now = new Date(2026, 9, 15, 8).getTime();
    scheduled.act({ type: 'tick' });
    scheduled.now = new Date(2026, 9, 15, 9, 1).getTime();
    scheduled.act({ type: 'tick' });
    const run = scheduled.store.work.workItemsForTicket(scheduled.store.work.findTicket('schedule', 'review')!.id)[0]!;
    expect(run.status).toBe('unstarted');

    expect(scheduled.send({ type: 'start', workItemId: run.id, playbook: 'ops:other' }).refused).toBe('The playbook of this work item cannot change.');
    expect(scheduled.item(run.id)).toMatchObject({ status: 'unstarted', playbook: 'ops:review' });
  });
});

describe('a playbook settings moved to another project', () => {
  const MOVED = 'Playbook dev:question has moved to another project. Choose another playbook.';

  it("refuses Start and Change start… keeping it, and starts with a playbook of the ticket's project", () => {
    const h = new Rig({ settings: settings({ sessions: { concurrency: 0 } }), playbooks: playbooks(undefined, OTHER) });
    unstarted(h);
    h.playbooks.set('dev:question', { ...h.playbooks.get('dev:question')!, project: 'q' });

    expect(h.send({ type: 'start', workItemId: 1 }).refused).toBe(MOVED);
    expect(h.send({ type: 'start', workItemId: 1, playbook: 'dev:question' }).refused).toBe(MOVED);
    expect(h.item(1).status).toBe('unstarted');

    h.act({ type: 'start', workItemId: 1, playbook: 'dev:other' });
    expect(h.item(1)).toMatchObject({ status: 'queued', playbook: 'dev:other' });
    h.playbooks.set('dev:other', { ...h.playbooks.get('dev:other')!, project: 'q' });
    expect(h.send({ type: 'change-start', workItemId: 1, playbook: 'dev:other', guidance: null, choice: null, mode: null }).refused).toBe('Playbook dev:other has moved to another project. Choose another playbook.');
  });

  it('fails a queued start whose playbook moved before it launched', () => {
    const h = new Rig({ settings: settings({ sessions: { concurrency: 0 } }) });
    unstarted(h);
    h.act({ type: 'start', workItemId: 1 });
    h.playbooks.set('dev:question', { ...h.playbooks.get('dev:question')!, project: 'q' });

    h.settings = settings({ sessions: { concurrency: 1 } });
    expect(h.act({ type: 'tick' })).toEqual([]);
    expect(h.item(1)).toMatchObject({ status: 'failed', error: 'Playbook dev:question has moved to another project. Move the playbook back in Settings and select "Retry", or mark the work item done.' });
  });
});

describe("Change start… and Start's edited prompt", () => {
  it("runs the new playbook's template after a playbook change, and the edited prompt after a model change alone", () => {
    for (const [playbook, choice, prompt] of [['dev:other', null, /^\/route-ticket 1/], ['dev:question', { effort: 'high' }, /^Edited\./]] as const) {
      const h = new Rig({ settings: settings({ sessions: { concurrency: 0 } }), playbooks: playbooks(undefined, OTHER) });
      unstarted(h);
      h.act({ type: 'start', workItemId: 1, prompt: 'Edited.' });
      h.act({ type: 'change-start', workItemId: 1, playbook, guidance: null, choice, mode: null });

      h.settings = settings({ sessions: { concurrency: 1 } });
      expect(h.act({ type: 'tick' })).toMatchObject([{ type: 'start-session', prompt: expect.stringMatching(prompt) }]);
    }
  });
});
