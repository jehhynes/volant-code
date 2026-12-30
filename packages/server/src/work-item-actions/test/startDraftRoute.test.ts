import { describe, expect, it } from 'vitest';
import { Rig, issue, playbooks } from '../../flow/test/flowRig.js';
import { legacyPrompt } from '../../test/legacyPrompt.js';
import { poolStartDraft, startDraft, ticketTriage } from '../startDraftRoute.js';
import type { StartDraftDeps } from '../startDraftRoute.js';

const deps = (h: Rig): StartDraftDeps => ({
  config: () => ({ settings: h.settings, playbooks: h.playbooks }),
  workItem: (id) => h.store.work.workItem(id),
  ticket: (id) => h.store.work.ticket(id),
  triage: (workItemId) => h.store.work.triagesFor(workItemId).filter((entry) => entry.playbook !== null).at(-1) ?? null,
  poolTriage: (ticketId) => h.store.work.poolTriages(ticketId).filter((entry) => entry.playbook !== null).at(-1) ?? null,
  links: (ticketId) => h.store.work.linksFor(ticketId),
});

describe('start-draft', () => {
  it("offers the playbooks of triage's namespace with their Run as, and fills the asked playbook's prompt for the ticket", () => {
    const h = new Rig({ playbooks: playbooks(undefined, { 'dev:review': { description: 'Review', harness: 'codex', effort: 'high', template: 'Review {{ticket.ref}} with {{report}} in {{session.id}}' } }) });
    h.triaged(h.poll(issue('1'))[0], 'dev:question');
    const claude = h.settings.models.default.harness;

    const draft = startDraft(deps(h), 1, null);

    expect(draft).toMatchObject({ playbook: 'dev:question', own: null, mode: null, prompt: 'Answer Issue 1.\nContext 1' });
    expect('playbooks' in draft && draft.playbooks.find((one) => one.name === 'dev:question')).toEqual({ name: 'dev:question', runAs: { harness: claude, model: { id: 'opus' } } });
    expect('playbooks' in draft && draft.playbooks.find((one) => one.name === 'dev:review')).toEqual({ name: 'dev:review', runAs: { harness: 'codex', effort: 'high' } });
    // The session's ID and report command are filled only when it starts, in the environment it starts in.
    expect(startDraft(deps(h), 1, 'dev:review')).toMatchObject({ prompt: 'Review #1 with {{report}} in {{session.id}}' });
  });

  it("fills a pool ticket's prompt from its pool triage, as the session its pick starts would get it, and refuses one with no triage result or out of the pool", () => {
    const h = new Rig();
    const pooled = { ...issue('1', false), pool: true };
    const triage = h.poll(pooled)[0];

    expect(poolStartDraft(deps(h), 1, null)).toEqual({ refused: 'The ticket has no triage result yet.' });
    h.triaged(triage, 'dev:question');

    const draft = poolStartDraft(deps(h), 1, null);

    expect(draft).toMatchObject({ playbook: 'dev:question', own: null, mode: null, guidance: null, prompt: expect.stringContaining('Answer Issue 1.') });
    expect(poolStartDraft(deps(h), 1, 'other:thing')).toEqual({ refused: 'Volant Code cannot use the playbook other:thing for this ticket.' });

    const start = h.act({ type: 'pick', ticketId: 1 }).find((action) => action.type === 'start-session');

    expect('prompt' in draft && draft.prompt).toBe(start?.prompt);
    h.poll({ ...pooled, pool: false });
    expect(poolStartDraft(deps(h), 1, null)).toEqual({ refused: 'The ticket is no longer in the pool.' });
  });

  it("gives triage's result with the links of the ticket's text, for a start in another environment, and none without a triage", () => {
    const h = new Rig();
    const triage = h.poll(issue('1'))[0];

    expect(ticketTriage(deps(h), 1)).toBeNull();
    h.triaged(triage, 'dev:question');
    const ticketId = h.item(1).ticketId;

    h.store.work.addLink({ ticketId, label: '#9', target: 'https://github.test/9', reportedAt: h.now, mentioned: true });
    h.store.work.addLink({ ticketId, label: 'PR', target: 'https://github.test/10', reportedAt: h.now, mentioned: false });
    expect(ticketTriage(deps(h), 1)).toEqual({ playbook: 'dev:question', context: 'Context 1', immediacy: null, severity: null, focus: null, links: [{ label: '#9', target: 'https://github.test/9' }] });
  });

  it("gives an ad-hoc work item its own choice and mode and no playbook, refuses a playbook it cannot run, and answers a started work item for New session in this work item…", () => {
    const h = new Rig();
    h.store.work.updateWorkItem(legacyPrompt(h.store.work, { prompt: 'Write hello.txt', repoRoot: 'D:/scratch', harness: 'codex' }, h.now), { effort: 'low' });

    expect(h.item(1).status).toBe('unstarted');
    expect(startDraft(deps(h), 1, null)).toEqual({ playbook: null, playbooks: [], own: { harness: 'codex', effort: 'low' }, mode: null, startChoice: null, guidance: null, prompt: null });
    h.store.work.updateWorkItem(legacyPrompt(h.store.work, { prompt: 'Write bye.txt', repoRoot: 'D:/scratch', harness: 'claude' }, h.now), { mode: 'structured' });
    expect(startDraft(deps(h), 2, null)).toMatchObject({ own: { harness: 'claude' }, mode: 'structured' });

    const t = new Rig();
    t.triaged(t.poll(issue('1'))[0], 'dev:question');
    expect(startDraft(deps(t), 1, 'other:thing')).toEqual({ refused: 'Volant Code cannot use the playbook other:thing for this ticket.' });
    t.act({ type: 'start', workItemId: 1 });
    expect(startDraft(deps(t), 1, null)).toMatchObject({ playbook: 'dev:question', playbooks: expect.arrayContaining([{ name: 'dev:question', runAs: { harness: 'claude', model: { id: 'opus' } } }]), own: null });
    expect(startDraft(deps(t), 9, null)).toEqual({ refused: 'The work item no longer exists.' });
  });

  it("answers a queued work item with its pending choices, for Change start…", () => {
    const h = new Rig();
    h.triaged(h.poll(issue('1'))[0], 'dev:question');
    h.store.work.updateWorkItem(1, { status: 'queued', guidance: 'Be brief.', startChoice: { effort: 'high' }, mode: 'terminal' });

    expect(startDraft(deps(h), 1, null)).toMatchObject({ playbook: 'dev:question', guidance: 'Be brief.', startChoice: { effort: 'high' }, mode: 'terminal' });
  });

  it("shows a queued start's edited prompt for its playbook, which it runs, and another playbook's template", () => {
    const h = new Rig({ playbooks: playbooks(undefined, { 'dev:review': { description: 'Review', template: 'Review {{ticket.ref}}' } }) });
    h.triaged(h.poll(issue('1'))[0], 'dev:question');
    h.store.work.updateWorkItem(1, { status: 'queued', startPrompt: 'Answer it briefly.' });

    expect([startDraft(deps(h), 1, null), startDraft(deps(h), 1, 'dev:question'), startDraft(deps(h), 1, 'dev:review')]).toMatchObject([{ prompt: 'Answer it briefly.' }, { prompt: 'Answer it briefly.' }, { prompt: 'Review #1' }]);
  });

  it("offers the ticket's project's playbooks, with no prompt, once settings moved its playbook to another project", () => {
    const h = new Rig();
    h.triaged(h.poll(issue('1'))[0], 'dev:question');
    h.store.work.updateWorkItem(1, { status: 'queued', guidance: 'Be brief.' });
    h.playbooks.set('dev:question', { ...h.playbooks.get('dev:question')!, project: 'q' });

    const draft = startDraft(deps(h), 1, null);

    expect(draft).toMatchObject({ playbook: 'dev:question', guidance: 'Be brief.', prompt: null });
    expect('playbooks' in draft && draft.playbooks.map((one) => one.name)).toEqual(['dev:develop']);
  });
});
