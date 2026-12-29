import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../../db/store.js';
import { POOL_ACTION, ROW_ACTION, ROW_COMMAND, ROW_OPEN } from '@volant/shared/routes/workItemActionRoutes';
import type { ControlName, RowControl } from '@volant/shared/routes/workItemActionRoutes';
import { PageScopes } from '../../access/pageScopes.js';
import { declared } from '../../routes/test/declared.js';
import { dir, useTempDir, WINDOWS, stored, world } from '../../conversation/test/conversationFixtures.js';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { uploadFolder } from '../../conversation/uploads.js';
import { RowCommands, workItemActionRoutes } from '../rowCommands.js';
import type { Route } from '@volant/shared/routes/route';
import type { RowTarget } from '../../read-model/rowTarget.js';
import { migrated } from '../../test/migrated.js';

useTempDir();

describe("the web page's row commands in the window scope rule", () => {
  const stores: Store[] = [];
  /** The prompts the pool ticket's Starts with files gave. */
  const picked: string[] = [];

  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  function setup() {
    const store = migrated.open();
    const view = world();
    let keys = 0;
    const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => store.work.worktreesFor(ticketId), worktreePick: (workItemId) => store.pageState.worktreeView(workItemId).pick }, newKey: () => `k${++keys}` });
    const routes = workItemActionRoutes(new RowCommands({
      rowAction: (workItemId, name, snooze) => {
        actions.push([workItemId, name, snooze]);
        return 'id' in name && (name.id === 'approve' || snooze.prompt?.startsWith('Refuse') === true) ? { error: 'This action is no longer available for the work item.', code: 'not-offered' } : null;
      },
      now: () => Date.UTC(2026, 11, 20, 9, 30),
      get uploadDir() {
        return dir;
      },
      rowCommand: async (workItemId) => {
        commands.push(workItemId);
        return commands.length > 1 ? 'Could not start VS Code: Code.exe was not found beside code on PATH.' : null;
      },
      poolAction: (ticketId, name, extra) => {
        pools.push([ticketId, name, extra]);
        // The pick makes work item 7.
        if (extra.promptFor !== undefined) picked.push(extra.promptFor(7));
        if (extra.prompt?.startsWith('Refuse') === true) return 'The ticket is no longer in the pool.';
        return 'id' in name && name.id === 'start' ? null : 'This action is no longer available for the ticket.';
      },
      rowOpen: (target, url) => {
        opens.push([target, url]);
        return url === 'https://gone.test/' ? 'The work item no longer links to this.' : null;
      },
    }));
    /** The route's answer to the page `key`'s body, as the router gives it once the caller's checks pass. */
    const via = <I, O>(route: Route<I, O>) => async (key: string, body: Record<string, unknown>) =>
      declared(route, await routes.find((one) => one.route === route)!.answer({ pageKey: key, ...body }, { key, remote: false, scopes }));
    const rows = { rowAction: via(ROW_ACTION), poolAction: via(POOL_ACTION), rowCommand: via(ROW_COMMAND), rowOpen: via(ROW_OPEN) };
    const actions: Array<[number, ControlName, RowControl]> = [];
    const opens: Array<[RowTarget, string]> = [];
    const pools: Array<[number, ControlName, unknown]> = [];
    const commands: number[] = [];

    stores.push(store);
    stored(store, view);
    scopes.update(view.view);

    const openPage = () => ({ key: scopes.openPage() });

    return { store, view, scopes, rows, openPage, actions, opens, commands, pools };
  }

  it("runs a row action only on the page's selected work item, for a page key and its scope generation, once per opId", async () => {
    const { scopes, rows, openPage, view, actions } = setup();
    const page = openPage();
    const window = 'forged';

    expect((await rows.rowAction(page.key, { scopeGen: 0, opId: 'a', workItemId: 3, id: 'start' })).status).toBe(403);
    scopes.select(page.key, 3);

    expect((await rows.rowAction(page.key, { scopeGen: 1, opId: 'a', workItemId: 2, id: 'start' })).status).toBe(403);
    expect((await rows.rowAction(window, { scopeGen: 1, opId: 'a', workItemId: 2, id: 'start' })).status).toBe(403);
    expect(await rows.rowAction(page.key, { scopeGen: 0, opId: 'a', workItemId: 3, id: 'start' })).toEqual({ status: 409, body: { error: "You switched to another session, so that was not done. Try again.", code: 'scope-changed' } });
    expect(actions).toEqual([]);

    expect(await rows.rowAction(page.key, { scopeGen: 1, opId: 'a', workItemId: 3, id: 'snooze', until: 5 })).toEqual({ status: 200, body: { done: true } });
    expect(await rows.rowAction(page.key, { scopeGen: 1, opId: 'b', workItemId: 3, id: 'approve' })).toEqual({ status: 409, body: { error: 'This action is no longer available for the work item.', code: 'not-offered' } });
    expect((await rows.rowAction(page.key, { scopeGen: 1, opId: 'c', workItemId: 3, id: 'comment', text: 'Asked Ana', choice: null })).status).toBe(200);
    expect(actions).toEqual([
      [3, { id: 'snooze' }, { until: 5 }],
      [3, { id: 'approve' }, {}],
      [3, { id: 'comment' }, { text: 'Asked Ana', choice: null }],
    ]);
  });

  it("saves Start's files under the work item and appends their mentions to its prompt, deleting them when the start is refused", async () => {
    const { scopes, rows, openPage, actions } = setup();
    const page = openPage();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==', 'base64');
    const shot = { name: 'shot.png', base64: png.toString('base64') };
    const saved = () => (existsSync(uploadFolder(3, dir)) ? readdirSync(uploadFolder(3, dir)) : []);

    scopes.select(page.key, 3);
    expect(await rows.rowAction(page.key, { scopeGen: 1, opId: 'a', workItemId: 3, id: 'start', prompt: 'Fix the layout', files: [shot] })).toEqual({ status: 200, body: { done: true } });

    const [, , sent] = actions.splice(0)[0]!;
    const path = sent.prompt!.replace(/^Fix the layout @"?|"$/g, '');

    expect(sent.prompt).toMatch(/^Fix the layout @"?.*\.png"?$/);
    expect(path.startsWith(uploadFolder(3, dir).replaceAll('\\', '/') + '/')).toBe(true);
    expect(readFileSync(path)).toEqual(png);
    // A repeated opId answers the first result and saves nothing more.
    expect((await rows.rowAction(page.key, { scopeGen: 1, opId: 'a', workItemId: 3, id: 'start', prompt: 'Fix the layout', files: [shot] })).status).toBe(200);
    expect([actions.length, saved().length]).toEqual([0, 1]);

    // A refused start leaves no file of its own.
    expect((await rows.rowAction(page.key, { scopeGen: 1, opId: 'b', workItemId: 3, id: 'start', prompt: 'Refuse it', files: [shot] })).status).toBe(409);
    expect(saved()).toHaveLength(1);

    // A file not saved leaves none of the others: the second is not a PNG.
    expect(await rows.rowAction(page.key, { scopeGen: 1, opId: 'c', workItemId: 3, id: 'start', prompt: 'Two', files: [shot, { name: 'fake.png', base64: Buffer.from('text').toString('base64') }] })).toEqual({ status: 400, body: { error: 'fake.png is not a PNG, JPEG, GIF or WebP image.' } });
    expect(saved()).toHaveLength(1);

    // More than 10 files are refused before anything is saved.
    expect((await rows.rowAction(page.key, { scopeGen: 1, opId: 'f', workItemId: 3, id: 'start', prompt: 'Many', files: Array.from({ length: 11 }, () => shot) })).status).toBe(400);
    expect(saved()).toHaveLength(1);

    // Files go only with Start, and only with a prompt.
    expect(await rows.rowAction(page.key, { scopeGen: 1, opId: 'd', workItemId: 3, id: 'snooze', until: 5, files: [shot] })).toEqual({ status: 400, body: { error: 'Files can be sent only with "Start".' } });
    expect(await rows.rowAction(page.key, { scopeGen: 1, opId: 'e', workItemId: 3, id: 'start', files: [shot] })).toEqual({ status: 400, body: { error: 'Files can be sent only with a prompt.' } });
    expect(actions.splice(0).map(([, name, extra]) => [name.id, extra.prompt])).toEqual([['start', expect.stringMatching(/^Refuse it @/)]]);
    expect(saved()).toHaveLength(1);
  });

  it("gives a pool ticket's Start its files to save under the work item the pick makes, deleting them when the pick is refused", async () => {
    const { rows, openPage, pools } = setup();
    const page = openPage();
    const shot = { name: 'shot.png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==' };
    const saved = () => (existsSync(uploadFolder(7, dir)) ? readdirSync(uploadFolder(7, dir)) : []);

    expect((await rows.poolAction(page.key, { opId: 'a', ticketId: 9, id: 'start', prompt: 'Fix it', files: [shot] })).status).toBe(200);
    expect(pools.splice(0)).toEqual([[9, { id: 'start' }, { prompt: 'Fix it', promptFor: expect.any(Function) }]]);
    expect(picked.splice(0)).toEqual([expect.stringMatching(/^Fix it @.*\.png"?$/)]);
    expect(saved()).toHaveLength(1);

    expect((await rows.poolAction(page.key, { opId: 'b', ticketId: 9, id: 'start', prompt: 'Refuse it', files: [shot] })).status).toBe(409);
    expect(saved()).toHaveLength(1);
    expect(await rows.poolAction(page.key, { opId: 'c', ticketId: 9, id: 'start', files: [shot] })).toEqual({ status: 400, body: { error: 'Files can be sent only with a prompt.' } });
  });

  it("runs Open in VS Code only on the page's selected work item, for its scope generation, once per opId", async () => {
    const { scopes, rows, openPage, view, commands } = setup();
    const page = openPage();
    const window = 'forged';

    expect((await rows.rowCommand(page.key, { scopeGen: 0, opId: 'a', workItemId: 3 })).status).toBe(403);
    scopes.select(page.key, 3);
    expect((await rows.rowCommand(page.key, { scopeGen: 1, opId: 'a', workItemId: 2 })).status).toBe(403);
    expect((await rows.rowCommand(window, { scopeGen: 1, opId: 'a', workItemId: 2 })).status).toBe(403);
    expect((await rows.rowCommand(page.key, { scopeGen: 0, opId: 'a', workItemId: 3 })).status).toBe(409);
    expect(commands).toEqual([]);
    expect(await rows.rowCommand(page.key, { scopeGen: 1, opId: 'a', workItemId: 3 })).toEqual({ status: 200, body: { done: true } });
    expect(await rows.rowCommand(page.key, { scopeGen: 1, opId: 'a', workItemId: 3 })).toEqual({ status: 200, body: { done: true } });
    expect(await rows.rowCommand(page.key, { scopeGen: 1, opId: 'b', workItemId: 3 })).toEqual({ status: 409, body: { error: 'Could not start VS Code: Code.exe was not found beside code on PATH.' } });
    expect(commands).toEqual([3, 3]);
  });

  it("opens a listed row's link for a page key on any work item, not only the selected one, once per opId, and says why not", async () => {
    const { rows, openPage, opens } = setup();
    const page = openPage();

    // No select first: a pill opens on an unselected row.
    expect(await rows.rowOpen(page.key, { opId: 'a', workItemId: 2, url: 'https://x.test/' })).toEqual({ status: 200, body: { opened: true } });
    expect(await rows.rowOpen(page.key, { opId: 'a', workItemId: 2, url: 'https://x.test/' })).toEqual({ status: 200, body: { opened: true } });
    expect(await rows.rowOpen(page.key, { opId: 'b', workItemId: 3, url: 'https://gone.test/' })).toEqual({ status: 409, body: { error: 'The work item no longer links to this.' } });
    // A pool ticket's row, by its ticket.
    expect((await rows.rowOpen(page.key, { opId: 'c', ticketId: 9, url: 'https://x.test/9' })).status).toBe(200);
    expect(opens).toEqual([[{ workItemId: 2 }, 'https://x.test/'], [{ workItemId: 3 }, 'https://gone.test/'], [{ ticketId: 9 }, 'https://x.test/9']]);
  });

  it("runs a pool ticket's control for a page key without a selection, once per opId, and says why not", async () => {
    const { rows, openPage, pools } = setup();
    const page = openPage();

    expect(await rows.poolAction(page.key, { opId: 'a', ticketId: 9, id: 'start' })).toEqual({ status: 200, body: { done: true } });
    expect(await rows.poolAction(page.key, { opId: 'a', ticketId: 9, id: 'start' })).toEqual({ status: 200, body: { done: true } });
    expect(await rows.poolAction(page.key, { opId: 'b', ticketId: 9, id: 'triage-again' })).toEqual({ status: 409, body: { error: 'This action is no longer available for the ticket.' } });
    expect(pools).toEqual([
      [9, { id: 'start' }, {}],
      [9, { id: 'triage-again' }, {}],
    ]);
  });
});
