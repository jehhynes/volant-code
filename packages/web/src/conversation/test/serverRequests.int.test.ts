import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionCard } from '@volant/shared/conversation/permission';
import type { ServerRequest, SessionView } from '@volant/shared/routes/sessionRoutes';
import { MESSAGE_APPROVAL_ANSWER } from '@volant/shared/routes/sessionInputRoutes';
import { startPage } from '../../main.js';
import { rendered } from '../../test/rendered.js';
import { FakeSource, serverAnswer } from '../../test/pageFixtures.js';
import { LINK_KINDS } from '../../test/linkKinds.js';

const session = (patch: Partial<SessionView> = {}): SessionView => ({ id: 's', title: 'Task session s', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: [], modes: { active: ['terminal'] }, background: null, context: null, limit: null, ...patch });
const scope = { kind: 'page' as const, key: 'pk', folder: 'D:/w', title: 'Fix it', scopeGen: 3, workItem: { workItemId: 1, title: 'Fix it', sessionId: 's', state: 'idle' as const, conversation: 'full' as const, unread: 0 }, workItemId: 1, cwd: 'D:/w', worktrees: ['D:/w'], sessionFolder: 'D:/w', sessionId: 's' };
const request: ServerRequest = { kind: 'message-approval', id: 7, machine: 'laptop', target: 's-51', summary: 'Run the Linux build.', detail: null, since: 9_000 };
const harnessCard: PermissionCard = { id: 'L:3', tool: 'Bash', summary: 'npm test', detail: null, asker: { kind: 'main' }, why: null, since: 9_000, expires: null, decisions: [{ id: 'once', kind: 'allow-once', label: 'Allow once' }], more: false, notNow: null };

describe("a message Volant Code holds for the operator's Allow, on the page", () => {
  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, '', '#w=1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it("shows beside the harness's permission card when the session's view brings it, answers through its own route, and goes when the view drops it", async () => {
    const root = document.createElement('div');
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });
      return { status: 200, ok: true, json: async () => serverAnswer(url, init, { answered: true }), text: async () => '' } as unknown as Response;
    });

    document.body.replaceChildren(root);

    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000 });
    const source = FakeSource.last!;
    const titles = () => [...root.querySelectorAll('.request.permission .permission-asker')].map((one) => one.textContent);

    source.emit('hello', { key: 'pk', groups: [], scope, sessions: [session({ permissions: [harnessCard] })], items: [], more: false, status: null, artifacts: [] });
    await rendered();
    expect(titles()).toEqual(['The session asks to use Bash']);

    // A new view of the session, as the stream sends it after the session's message is held: no reload.
    source.emit('session', { session: session({ permissions: [harnessCard], serverRequests: [request] }) });
    await rendered();
    expect(titles()).toEqual(['The session asks to use Bash', 'Let this work item message sessions on laptop?']);

    root.querySelector<HTMLButtonElement>('[data-key="permission-message-approval:7"] button[data-decision="deny"]')!.click();
    await rendered();
    expect(posts.filter((post) => post.url === MESSAGE_APPROVAL_ANSWER.path).map((post) => post.body)).toEqual([expect.objectContaining({ pageKey: 'pk', scopeGen: 3, sessionId: 's', approvalId: 7, decision: 'deny' })]);

    source.emit('session', { session: session({ permissions: [harnessCard] }) });
    await rendered();
    expect(titles()).toEqual(['The session asks to use Bash']);
    page.close();
  });
});
