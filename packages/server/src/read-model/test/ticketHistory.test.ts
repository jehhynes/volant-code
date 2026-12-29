import { describe, expect, it } from 'vitest';
import { sessionViewOf } from '@volant/domain/harnesses/harness';
import { TICKET_HISTORY } from '@volant/shared/routes/historyRoutes';
import { declared } from '../../routes/test/declared.js';
import { migrated } from '../../test/migrated.js';
import { BUILT_IN_HARNESSES } from '../../test/harnesses.js';
import { SERVICE_HARNESSES } from '../../test/helpers.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';
import { NOW, item } from '../../test/viewFixtures.js';
import { ticketHistoryRoute } from '../ticketHistory.js';

function setup(gone: readonly string[] = []) {
  const store = migrated.open();
  const ticket = store.work.insertTicket({ ...item(1).ticket, adhocKey: null } as never);
  const route = ticketHistoryRoute({
    isWorktree: (path) => !gone.includes(path),
    history: (ticketId) => store.ticketHistory(ticketId),
    now: () => NOW,
    harnessView: (session) => sessionViewOf(BUILT_IN_HARNESSES, session),
    harnesses: () => SERVICE_HARNESSES,
    keyLabels: () => BUILT_IN_KEY_LABELS,
  });
  const ask = async (key: string, ticketId: number) => declared(TICKET_HISTORY, await route.answer({ pageKey: key, ticketId }, { key, remote: false }));

  return { store, ticket, ask };
}

describe('ticketHistoryRoute', () => {
  it("answers a page's History of a ticket the store knows, with the chips' categories", async () => {
    const { store, ticket, ask } = setup();
    const answer = await ask('p1', ticket.id);

    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ view: { key: expect.any(String), title: store.work.ticket(ticket.id)!.title, sections: expect.any(Array) }, categories: expect.arrayContaining([{ key: 'you', label: 'You', icon: 'account' }]) });
  });

  it("links in its head only the worktrees whose folder is still a git worktree, newest first", async () => {
    const { store, ticket, ask } = setup(['D:/wt/removed']);

    store.work.linkWorktree({ ticketId: ticket.id, path: 'D:/wt/kept', branch: 'kept', linkedBy: 'report', linkedAt: 10 });
    store.work.linkWorktree({ ticketId: ticket.id, path: 'D:/wt/removed', branch: 'removed', linkedBy: 'report', linkedAt: 20 });
    store.work.linkWorktree({ ticketId: ticket.id, path: 'D:/wt/newest', branch: 'newest', linkedBy: 'report', linkedAt: 30 });
    const answer = await ask('p1', ticket.id);
    const view = (answer.body as { view: { links: Array<{ label: string; open: { type: string } }> } }).view;

    expect(view.links.filter((link) => link.open.type === 'openFolder').map((link) => link.label)).toEqual(['newest', 'kept']);
  });

  it('refuses a ticket the store does not know with 409', async () => {
    const { ask } = setup();

    expect(await ask('p1', 999)).toEqual({ status: 409, body: { error: 'This environment does not have this ticket.' } });
  });
});
