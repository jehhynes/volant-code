import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { TicketLookup } from '@volant/domain/contract/source';
import type { ProjectSettings } from '@volant/domain/settings/settings';
import { startTicketRoutes } from '../startTicket.js';
import type { StartTicketDeps } from '../startTicket.js';
import { declared } from '../../routes/test/declared.js';
import { migrated } from '../../test/migrated.js';
import type { Store } from '../../db/store.js';
import type { FlowEvent } from '../../flow/flow.js';

const MANAGER = '6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f';
const HERE = 'b2e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b';
const stores: Store[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const INPUT = { opId: 'op-1', project: 'acme', source: 'github', kind: 'github', sourceKey: '4', url: 'https://github.com/acme/widgets/issues/4', shown: 'dev:develop', playbook: 'dev:develop', triage: null, prompt: 'Fix it.' };
const ASSIGNED: Extract<TicketLookup, { assignmentKey: string | null }> = { ticket: { sourceKey: '4', ref: '#4', repo: '', sourceId: null, title: 'Issue 4', url: INPUT.url, assigned: true, pool: false, sortAt: null, enteredAt: null, keyed: true }, assignmentKey: 'I4:a1' };

/** The route on environment HERE, whose project names MANAGER, with a lookup answer and a flow that makes work item 9 unless told to refuse. */
function setup(over: { project?: ProjectSettings; lookup?: TicketLookup | { error: string; retry: boolean }; refuse?: string; owner?: string; sourceProject?: string; uploadDir?: string } = {}) {
  const store = migrated.open();
  stores.push(store);
  const events: FlowEvent[] = [];
  const prompts: string[] = [];
  const notices: unknown[] = [];
  let sends = 0;
  const lookup = over.lookup ?? ASSIGNED;
  const current = { lookup };
  const deps: StartTicketDeps = {
    settings: () => ({ projects: { acme: over.project ?? { name: 'Acme', managedBy: { id: MANAGER, address: null } } }, sources: { github: { kind: 'github', project: over.sourceProject ?? 'acme' } as never } }),
    environment: () => HERE,
    withLookup: async (_source, _url, apply, settled) => (settled?.() != null ? { value: settled()! } : 'retry' in current.lookup ? (current.lookup as { error: string; retry: boolean }) : { value: apply(current.lookup as Exclude<TicketLookup, { error: string }>) }),
    ticketByUrl: () => (over.owner === undefined ? null : { source: over.owner }),
    send: (event, done) => {
      events.push(event);
      if (event.type === 'start-ticket') prompts.push(event.prompt(9));
      if (over.refuse !== undefined) return { actions: [], refused: over.refuse };
      store.transaction(() => done({ actions: [], refused: null, made: { workItemId: 9 } }));
      return { actions: [], refused: null, made: { workItemId: 9 } };
    },
    enqueue: (fields) => notices.push(fields),
    sent: () => void sends++,
    operations: store.operations,
    actor: (key) => (key === 'gone' ? null : 'sign-in-a'),
    now: () => 1_000,
    ...(over.uploadDir === undefined ? {} : { uploadDir: over.uploadDir }),
  };
  const [handler] = startTicketRoutes(deps);
  const answer = (body: Record<string, unknown> = {}, key = 'k1') => handler!.answer({ pageKey: key, ...INPUT, ...body }, { key, remote: true }).then((reply) => declared(handler!.route, reply));

  return { answer, events, prompts, notices, current, sends: () => sends };
}

describe('start-ticket on an environment that does not manage the project', () => {
  it('starts an assigned ticket, queues the notice with its assignment key, and answers a repeat with the same work item', async () => {
    const r = setup();

    expect(await r.answer()).toEqual({ status: 200, body: { workItemId: 9 } });
    expect(r.events).toEqual([{ type: 'start-ticket', project: 'acme', source: 'github', ticket: ASSIGNED.ticket, playbook: 'dev:develop', triage: null, shown: 'dev:develop', choice: null, prompt: expect.any(Function) }]);
    expect(r.notices).toEqual([{ project: 'acme', source: 'github', sourceKey: '4', url: INPUT.url, key: 'I4:a1' }]);
    expect(r.sends()).toBe(1);

    expect(await r.answer({}, 'k2')).toEqual({ status: 200, body: { workItemId: 9 } });
    expect(r.events).toHaveLength(1);
    expect(await r.answer({ prompt: 'Other.' })).toMatchObject({ status: 409 });
  });

  it('passes a model choice on, and keys the request with it', async () => {
    const r = setup();
    const model = { harness: 'codex', effort: 'high' };

    expect(await r.answer()).toEqual({ status: 200, body: { workItemId: 9 } });
    // No model, a null one and an empty one are the same request.
    expect(await r.answer({ model: null })).toEqual({ status: 200, body: { workItemId: 9 } });
    expect(await r.answer({ model: {} })).toEqual({ status: 200, body: { workItemId: 9 } });
    expect(await r.answer({ model })).toMatchObject({ status: 409 });

    const chose = setup();

    expect(await chose.answer({ opId: 'op-2', model })).toEqual({ status: 200, body: { workItemId: 9 } });
    expect(chose.events).toEqual([expect.objectContaining({ type: 'start-ticket', choice: model })]);
  });

  it("passes the managing environment's triage on, and keys the request with it", async () => {
    const r = setup();
    const triage = { playbook: 'dev:develop', context: 'Context 4', immediacy: 'URGENT', severity: null, focus: null, links: [] };

    expect(await r.answer({ playbook: 'dev:develop', triage })).toEqual({ status: 200, body: { workItemId: 9 } });
    expect(r.events).toEqual([expect.objectContaining({ type: 'start-ticket', playbook: 'dev:develop', triage })]);
    expect(await r.answer({ playbook: 'dev:develop', triage: { ...triage, context: 'Other' } })).toMatchObject({ status: 409 });
  });

  it('saves files under the work item with their mentions after the prompt, and deletes them when the start is refused', async () => {
    const uploadDir = mkdtempSync(join(tmpdir(), 'volant-start-ticket-'));
    const files = [{ name: 'image.png', base64: 'iVBORw0KGgo=' }];

    try {
      const r = setup({ uploadDir });

      expect(await r.answer({ files })).toEqual({ status: 200, body: { workItemId: 9 } });
      expect(r.prompts).toEqual([expect.stringMatching(/^Fix it\. @.*pasted-.*\.png/)]);
      const saved = readdirSync(uploadDir, { recursive: true }).length;

      expect(saved).toBeGreaterThan(0);
      expect(await setup({ uploadDir, refuse: 'No.' }).answer({ files })).toEqual({ status: 409, body: { error: 'No.' } });
      expect(readdirSync(uploadDir, { recursive: true })).toHaveLength(saved);
      expect(await setup({ uploadDir }).answer({ files: [{ name: 'a.png', base64: '!' }] })).toEqual({ status: 409, body: { error: 'a.png is not a valid attachment.' } });
    } finally {
      rmSync(uploadDir, { recursive: true, force: true });
    }
  });

  it('refuses a project managed here or left without managedBy, another source kind, and a ticket not assigned, keyless, missing or owned by another source', async () => {
    const refused = async (over: Parameters<typeof setup>[0], body: Record<string, unknown> = {}) => {
      const r = setup(over);
      const reply = await r.answer(body);

      expect(r.notices).toEqual([]);
      return reply;
    };

    expect(await refused({ project: { name: 'Acme', managedBy: null } })).toMatchObject({ status: 409, body: { error: expect.stringContaining('First select the managing environment') } });
    expect(await refused({ project: { name: 'Acme', managedBy: { id: HERE, address: null } } })).toMatchObject({ status: 409, body: { error: expect.stringContaining('manages Acme') } });
    expect(await refused({}, { kind: 'zoho' })).toMatchObject({ status: 409 });
    // A source of the name and kind in another project here is not the project's source.
    expect(await refused({ sourceProject: 'contoso' })).toMatchObject({ status: 409, body: { error: "The source github of this environment is in contoso, not acme, so this environment cannot start work on the ticket." } });
    expect(await refused({ lookup: { ...ASSIGNED, ticket: { ...ASSIGNED.ticket, assigned: false } } })).toMatchObject({ status: 409, body: { error: '#4 is not assigned to you, so Volant Code cannot start work on the ticket.' } });
    expect(await refused({ lookup: { ...ASSIGNED, assignmentKey: null } })).toMatchObject({ status: 409, body: { error: expect.stringContaining('does not provide an assignment key') } });
    expect(await refused({ lookup: { missing: true } })).toMatchObject({ status: 409 });
    expect(await refused({ owner: 'other' })).toMatchObject({ status: 409, body: { error: '#4 belongs to the other source on this environment.' } });
    expect(await refused({ refuse: 'The ticket already has an open work item in this environment.' })).toEqual({ status: 409, body: { error: 'The ticket already has an open work item in this environment.' } });
  });

  it('keeps no refusal, so a repeat of the request looks the ticket up again', async () => {
    const r = setup({ lookup: { ...ASSIGNED, ticket: { ...ASSIGNED.ticket, assigned: false } } });

    expect(await r.answer()).toMatchObject({ status: 409 });
    r.current.lookup = ASSIGNED;
    expect(await r.answer({}, 'k2')).toEqual({ status: 200, body: { workItemId: 9 } });
    expect(r.events).toHaveLength(1);
  });

  it('refuses with the reason when the lookup failed, and keeps nothing, so the same request runs again', async () => {
    const r = setup({ lookup: { error: 'GitHub is not reachable.', retry: true } });

    expect(await r.answer()).toEqual({ status: 409, body: { error: 'Volant Code did not start the work, because it could not look up the ticket: GitHub is not reachable.' } });
    expect(await r.answer()).toMatchObject({ status: 409 });
    expect(r.notices).toEqual([]);
  });
});
