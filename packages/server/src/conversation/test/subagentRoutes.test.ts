// The subagent routes as the router answers a page: only for a session of the work item the page shows, with the list's names bounded and
// redacted, the page's cursor passed to the harness, and each 200 answer held to its route's declared response.
import { describe, expect, it, vi } from 'vitest';
import type { HarnessKind } from '@volant/domain/contract/harness';
import type { SubagentConversation } from '@volant/domain/conversation/subagents';
import { entriesAfter, SUBAGENT_NAME_CHARS } from '@volant/domain/conversation/subagents';
import type { Session } from '@volant/domain/model';
import { SUBAGENT_CONVERSATION, SUBAGENTS } from '@volant/shared/routes/subagentRoutes';
import type { PageScope, ScopeSource } from '../../access/pageScopes.js';
import { declared } from '../../routes/test/declared.js';
import type { Reply, RouteHandler } from '../../routes/routeHandler.js';
import { subagentRoutes } from '../subagentRoutes.js';

const CREDENTIAL = `vsc_${'a'.repeat(43)}`;
const session = (id: string, workItemId: number): Session => ({ id, workItemId, harness: 'stub', state: 'running' }) as unknown as Session;
const SESSIONS = new Map([
  [1, [session('s1', 1), session('c1', 1)]],
  [2, [session('s2', 2)]],
]);
const shown = (workItemId: number, scopeGen = 3): ScopeSource => {
  const scope = { kind: 'page', key: 'pk', folder: 'D:/w', title: 'Fix it', scopeGen, workItemId, cwd: 'D:/w', sessionId: `s${workItemId}` } as PageScope;

  return { isPage: (key) => key === 'pk', scope: () => scope, storedSession: () => 'current' };
};

type Harness = Pick<HarnessKind, 'subagents' | 'subagentConversation'>;
const harness = (patch: Partial<Harness> = {}): Harness => ({
  subagents: vi.fn(async () => [{ id: 'a1', label: `Explore agent ${CREDENTIAL}`, task: 'x'.repeat(500), parent: null, startedAt: 1, state: 'running' as const }]),
  subagentConversation: vi.fn(async (_session: Session, id: string, after: string | null): Promise<SubagentConversation | { error: string }> =>
    id !== 'a1'
      ? { error: 'No such subagent.' }
      : entriesAfter({ subagent: { id, label: 'Explore agent', task: null, parent: null, startedAt: 1, state: 'running' }, identity: 'r', entries: [{ role: 'user', text: `Use ${CREDENTIAL}` }, { role: 'tool', text: 'Bash: npm test', error: 'exit 1', at: 7 }, { role: 'assistant', text: 'Done' }] }, after),
  ),
  ...patch,
});

async function call(one: Harness, route: typeof SUBAGENTS | typeof SUBAGENT_CONVERSATION, body: Record<string, unknown>, scopes = shown(1)): Promise<Reply> {
  const handlers: RouteHandler[] = subagentRoutes({ sessionsFor: (workItemId) => SESSIONS.get(workItemId) ?? [], harness: (id) => (id === 'stub' ? one : undefined) });
  const reply = await handlers.find((handler) => handler.route === route)!.answer({ pageKey: 'pk', scopeGen: 3, workItemId: 1, ...body }, { key: 'pk', remote: false, scopes });

  return declared(route, reply);
}

describe('the subagent routes', () => {
  it("list a session's subagents of the shown work item, child sessions too, bounded and redacted", async () => {
    const one = harness();

    for (const of of ['s1', 'c1']) {
      const reply = await call(one, SUBAGENTS, { of });
      const [listed] = (reply.body as { subagents: Array<{ label: string; task: string }> }).subagents;

      expect(reply.status).toBe(200);
      expect(listed!.label).not.toContain(CREDENTIAL);
      expect(listed!.task.length).toBe(SUBAGENT_NAME_CHARS);
    }
  });

  it("refuse a session of another work item, a work item the page does not show and a stale scope, before the harness reads", async () => {
    const one = harness();

    expect((await call(one, SUBAGENTS, { of: 's2' })).status).toBe(409);
    expect((await call(one, SUBAGENTS, { of: 's2', workItemId: 2 })).status).toBe(403);
    expect((await call(one, SUBAGENT_CONVERSATION, { of: 's1', id: 'a1', after: null, scopeGen: 2 })).status).toBe(409);
    expect(one.subagents).not.toHaveBeenCalled();
    expect(one.subagentConversation).not.toHaveBeenCalled();
  });

  it("pass the page's cursor to the harness and answer what the page lacks, its refusal as 409", async () => {
    const one = harness();
    const first = await call(one, SUBAGENT_CONVERSATION, { of: 's1', id: 'a1', after: null });
    const body = first.body as { cursor: string; from: number; reset: boolean; entries: Array<{ role: string; text: string; error?: string }> };

    expect(first.status).toBe(200);
    expect([body.from, body.reset, body.cursor, body.entries.length]).toEqual([0, true, 'r:3', 3]);
    expect(body.entries[0]!.text).not.toContain(CREDENTIAL);
    expect(body.entries[1]).toEqual({ role: 'tool', text: 'Bash: npm test', error: 'exit 1', at: 7 });

    const next = await call(one, SUBAGENT_CONVERSATION, { of: 's1', id: 'a1', after: 'r:3' });

    expect(one.subagentConversation).toHaveBeenLastCalledWith(expect.objectContaining({ id: 's1' }), 'a1', 'r:3');
    expect(next.body).toMatchObject({ from: 2, reset: false, entries: [{ role: 'assistant', text: 'Done' }] });
    expect((await call(one, SUBAGENT_CONVERSATION, { of: 's1', id: '../a1', after: null })).status).toBe(409);
  });

  it('refuse an answer once the page moved to another work item while the harness read', async () => {
    let workItemId = 1;
    const scopes: ScopeSource = { isPage: () => true, scope: () => ({ kind: 'page', key: 'pk', folder: 'D:/w', title: 'Fix it', scopeGen: 3, workItemId, cwd: 'D:/w', sessionId: `s${workItemId}` }) as PageScope, storedSession: () => 'current' };
    const one = harness({
      subagents: async () => {
        workItemId = 2;
        return [];
      },
    });

    expect((await call(one, SUBAGENTS, { of: 's1' }, scopes)).status).not.toBe(200);
  });
});
