import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FOLDERS, NEW_SESSION, PAGE_SESSION, SCHEDULE_RUN } from '@volant/shared/routes/newSessionRoutes';
import { PAGE_GONE, PageScopes } from '../../access/pageScopes.js';
import { stored, world } from '../../conversation/test/conversationFixtures.js';
import { folderPlaces } from '../folders.js';
import { harnessChoiceError, newSessionRoutes } from '../newSession.js';
import type { NewSessionDeps } from '../newSession.js';
import type { ModelRef } from '@volant/shared/models';
import type { RouteContext } from '../../routes/routeHandler.js';
import { OPERATION_REUSED, operationKey, record } from '../../routes/operations.js';
import { declared } from '../../routes/test/declared.js';
import { HARNESSES } from '../../test/helpers.js';
import { migrated } from '../../test/migrated.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'server-new-session-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('folderPlaces', () => {
  it("offers the home folder and the computer's places on this computer's page, and neither on a paired device's", async () => {
    const roots = { recent: [], repos: [], worktrees: [] };
    const places = async () => ['/', '/Volumes'];

    expect((await folderPlaces(roots, true, places)).computer).toEqual([homedir(), '/', '/Volumes']);
    expect((await folderPlaces(roots, false, places)).computer).toEqual([]);
  });
});

/** The New session form's routes, built from their declared inputs alone, with what each was asked to do; `extra` replaces deps. */
function setup(extra: Partial<NewSessionDeps> = {}) {
  const events: Array<Record<string, unknown>> = [];
  const created: Array<Record<string, unknown>> = [];
  const remembered: string[] = [];
  const asked: string[] = [];
  const shown: Array<[string, number]> = [];
  const roots = { recent: [] as string[], repos: [] as Array<{ name: string; folder: string }>, worktrees: [] as string[] };
  let changed = 0;
  const store = migrated.open();
  const routes = newSessionRoutes({
    harnesses: () => HARNESSES,
    folderRoots: (project) => {
      asked.push(project);
      return roots;
    },
    computerPlaces: async () => ['/'],
    rememberFolder: (project, folder) => remembered.push(`${project} ${folder}`),
    operations: store.operations,
    // Page keys k1 and k2 are one sign-in's, as a page reconnected under a new key is; no open page holds `gone`.
    actor: (key) => (key === 'gone' ? null : key === 'k3' ? 'sign-in-b' : 'sign-in-a'),
    now: () => 1_000,
    project: (key) => (key === 'k2' ? 'contoso' : 'acme'),
    newStandalone: (project, folder, harness, model, prompt, made) => {
      created.push({ kind: 'session', project, folder, harness, model, prompt });

      if (prompt === 'refuse') {
        return { refused: 'Code Mode sessions need hooks.' };
      }

      made(50 + created.length);
      return { workItemId: 50 + created.length };
    },
    schedules: () => ['nightly', 'refused'],
    runSchedule: (name) => {
      events.push({ type: 'run-schedule', name });
      return name === 'refused' ? { refused: 'nightly already has an open work item.' } : { workItemId: 70 + events.length };
    },
    newItemSession: async () => ({ refused: 'No work item session here.' }),
    show: (key, workItemId) => shown.push([key, workItemId]),
    shown: () => null,
    workItemChanged: () => void changed++,
    ...extra,
  });
  const page = 'k1';
  /** Answers `path` as the router does once the caller passed its checks: the page `key`, from this computer unless `remote`. */
  const answer = (path: string, body: Record<string, unknown>, context: Partial<RouteContext> = {}) => {
    const handler = routes.find((one) => one.route.path === path)!;

    return handler.answer({ pageKey: page, ...body }, { key: page, remote: false, ...context }).then((reply) => declared(handler.route, reply));
  };

  return { answer, page, events, created, remembered, asked, shown, roots, store, changed: () => changed };
}

describe("the New session form's routes", () => {
  it("runs More Actions' Run a schedule now, in schedules the header offers only, and opens the run on the page", async () => {
    const { answer, events, shown, page } = setup();

    expect(await answer(SCHEDULE_RUN.path, { opId: 'a7', schedule: 'nightly' })).toEqual({ status: 200, body: { done: true, workItemId: 71 } });
    expect(events.at(-1)).toEqual({ type: 'run-schedule', name: 'nightly' });
    expect(shown).toEqual([[page, 71]]);
    // A retry runs nothing more.
    expect(await answer(SCHEDULE_RUN.path, { opId: 'a7', schedule: 'nightly' })).toEqual({ status: 200, body: { done: true, workItemId: 71 } });
    // The same opId from another page key is that page's own.
    expect(await answer(SCHEDULE_RUN.path, { opId: 'a7', schedule: 'nightly' }, { key: 'k2' })).toEqual({ status: 200, body: { done: true, workItemId: 72 } });
    expect(await answer(SCHEDULE_RUN.path, { opId: 'a8', schedule: 'weekly' })).toEqual({ status: 400, body: { error: 'No schedule is named weekly.' } });
    // The flow's refusal is passed on and not kept, so a retry runs again.
    expect(await answer(SCHEDULE_RUN.path, { opId: 'a9', schedule: 'refused' })).toEqual({ status: 409, body: { error: 'nightly already has an open work item.' } });
    expect(await answer(SCHEDULE_RUN.path, { opId: 'a9', schedule: 'refused' })).toEqual({ status: 409, body: { error: 'nightly already has an open work item.' } });
    // A prompt is the New session form's, no longer page-adhoc's.
    expect(await answer(SCHEDULE_RUN.path, { opId: 'a10', prompt: 'Look around', repoRoot: 'D:/w1', start: true, harness: 'codex' })).toEqual({ status: 400, body: { error: 'Expected {pageKey, opId, schedule}.', code: 'invalid-input' } });
    expect(events).toHaveLength(4);
    expect(shown).toEqual([[page, 71], ['k2', 72]]);
  });

  it("makes the New session form's session in a folder the server checks, once per opId, and remembers the folder", async () => {
    const { answer, created, remembered, shown, page, changed } = setup();
    const folder = join(dir, 'work');

    mkdirSync(folder, { recursive: true });

    // Empty: a session now; the page shows it.
    expect(await answer(NEW_SESSION.path, { opId: 's1', folder, harness: 'codex', model: ' gpt-6.2-sol ' })).toEqual({ status: 200, body: { workItemId: 51, folder: realpathSync.native(folder) } });
    expect(created.at(-1)).toEqual({ kind: 'session', project: 'acme', folder: realpathSync.native(folder), harness: 'codex', model: { id: 'gpt-6.2-sol' }, prompt: null });
    expect(remembered).toEqual([`acme ${realpathSync.native(folder)}`]);
    expect(shown).toEqual([[page, 51]]);
    expect(changed()).toBe(1);
    // A repeat, from the page reconnected under a new key too, answers the first; with other details it is refused; another sign-in's is its own.
    expect(await answer(NEW_SESSION.path, { opId: 's1', folder, harness: 'codex', model: ' gpt-6.2-sol ' }, { key: 'k2' })).toEqual({ status: 200, body: { workItemId: 51, folder: realpathSync.native(folder) } });
    expect(await answer(NEW_SESSION.path, { opId: 's1', folder, harness: 'claude' })).toEqual({ status: 409, body: { error: 'This form was already sent with other details. Open it again to send these.' } });
    expect(created).toHaveLength(1);
    expect(await answer(NEW_SESSION.path, { opId: 's1', folder, harness: 'claude' }, { key: 'k3' })).toMatchObject({ status: 200, body: { workItemId: 52 } });
    // A page key with no sign-in is refused, not kept under the key.
    expect(await answer(NEW_SESSION.path, { opId: 's9', folder, harness: 'claude' }, { key: 'gone' })).toEqual({ status: 403, body: { error: PAGE_GONE, code: 'page-closed' } });
    expect(created).toHaveLength(2);
    // A first message as the conversation's first turn.
    expect(await answer(NEW_SESSION.path, { opId: 's2', folder, harness: 'claude', prompt: '  Find the bug  ' })).toMatchObject({ status: 200 });
    expect(created.at(-1)).toMatchObject({ kind: 'session', prompt: 'Find the bug' });
    // A model reference wins over the model ID an earlier page sends with it, and keys a repeat.
    expect(await answer(NEW_SESSION.path, { opId: 's7', folder, harness: 'claude', prompt: 'Newest', model: 'opus-9', modelRef: { follow: 'opus' } })).toMatchObject({ status: 200 });
    expect(created.at(-1)).toMatchObject({ kind: 'session', prompt: 'Newest', model: { follow: 'opus' } });
    expect((await answer(NEW_SESSION.path, { opId: 's7', folder, harness: 'claude', prompt: 'Newest', model: 'opus-9', modelRef: { id: 'opus-9' } })).status).toBe(409);
    expect((await answer(NEW_SESSION.path, { opId: 's7', folder, harness: 'claude', prompt: 'Newest', model: 'opus-9' })).status).toBe(409);
    // Bad fields, a harness that is not registered, a missing or relative folder and the flow's refusal create nothing.
    for (const bad of [{ model: ' ' }, { model: 'm'.repeat(201) }, { modelRef: { id: ' ' } }, { modelRef: 'opus' }, { modelRef: 'default' }, { modelRef: { follow: 'f'.repeat(201) } }, { effort: ' ' }, { effort: 'e'.repeat(41) }, { speed: 7 }, { prompt: 7 }, { prompt: 'x'.repeat(10_001) }, { opId: '' }, { opId: 'o'.repeat(201) }, { folder: 7 }]) {
      expect(await answer(NEW_SESSION.path, { opId: 's6', folder, harness: 'claude', ...bad })).toEqual({ status: 400, body: { error: 'Expected {opId, folder, harness, model?, modelRef?, effort?, speed?, prompt?, mode?, permissionMode?, files?, project?}.', code: 'invalid-input' } });
    }
    expect(await answer(NEW_SESSION.path, { opId: 's6', folder, harness: 'gpt' })).toEqual({ status: 400, body: { error: 'Choose Claude or Codex.' } });
    // A folder deleted after the form listed it, and a file, are each refused in the words a start and a resume use.
    const gone = join(dir, 'gone');
    const file = join(dir, 'notes.txt');

    mkdirSync(gone);
    rmSync(gone, { recursive: true });
    writeFileSync(file, 'notes');
    expect(await answer(NEW_SESSION.path, { opId: 's8', folder: gone, harness: 'claude' })).toEqual({ status: 400, body: { error: "The session's folder does not exist." } });
    expect(await answer(NEW_SESSION.path, { opId: 's8', folder: file, harness: 'claude' })).toEqual({ status: 400, body: { error: "The session's folder is a file, not a folder." } });
    expect((await answer(NEW_SESSION.path, { opId: 's9', folder: 'work', harness: 'claude' })).status).toBe(400);
    expect(await answer(NEW_SESSION.path, { opId: 's10', folder, harness: 'claude', prompt: 'refuse' })).toEqual({ status: 409, body: { error: 'Code Mode sessions need hooks.' } });
    expect(created).toHaveLength(5);
    expect(shown).toHaveLength(4);
    expect([harnessChoiceError([]), harnessChoiceError(['Claude']), harnessChoiceError(['Ada', 'Ben', 'Claude'])]).toEqual(['No harness is registered.', 'Choose Claude.', 'Choose Ada, Ben or Claude.']);
  });

  it("passes the form's effort and speed to the session, and keys a repeat by them only when sent", async () => {
    const levels: unknown[] = [];
    const { answer, store } = setup({
      newStandalone: (_project, _folder, _harness, _model, _prompt, made, _mode, chosen) => {
        levels.push(chosen);
        made(60 + levels.length);
        return { workItemId: 60 + levels.length };
      },
    });
    const folder = join(dir, 'work');

    mkdirSync(folder, { recursive: true });

    const real = realpathSync.native(folder);

    expect(await answer(NEW_SESSION.path, { opId: 'e1', folder, harness: 'codex', model: 'gpt-5.5', effort: ' high ', speed: 'fast' })).toMatchObject({ status: 200, body: { workItemId: 61 } });
    expect(await answer(NEW_SESSION.path, { opId: 'e2', folder, harness: 'codex', prompt: 'Sweep', effort: 'low', speed: null })).toMatchObject({ status: 200, body: { workItemId: 62 } });
    expect(levels).toEqual([{ effort: 'high', speed: 'fast' }, { effort: 'low' }]);
    // The same opId with another effort, or without it, is another request.
    expect((await answer(NEW_SESSION.path, { opId: 'e1', folder, harness: 'codex', model: 'gpt-5.5', effort: 'low', speed: 'fast' })).status).toBe(409);
    expect((await answer(NEW_SESSION.path, { opId: 'e1', folder, harness: 'codex', model: 'gpt-5.5' })).status).toBe(409);
    expect(await answer(NEW_SESSION.path, { opId: 'e1', folder, harness: 'codex', model: 'gpt-5.5', effort: 'high', speed: 'fast' })).toMatchObject({ status: 200, body: { workItemId: 61 } });
    // A send from a page that sends neither, stored under the key it had before they could be chosen, answers a retry with its work item.
    record(store.operations, operationKey('sign-in-a', 'new-session', 'old', [folder, 'codex', null, null, 'now']), { workItemId: 9, folder: real }, 1);
    expect(await answer(NEW_SESSION.path, { opId: 'old', folder, harness: 'codex' })).toEqual({ status: 200, body: { workItemId: 9, folder: real } });
    expect(levels).toHaveLength(2);
  });

  it('makes the work, reads the folders and remembers the folder in the project the form names, else the page\'s first', async () => {
    const { answer, created, remembered, asked } = setup();
    const folder = join(dir, 'named');

    mkdirSync(folder, { recursive: true });
    expect(await answer(NEW_SESSION.path, { opId: 'p1', folder, harness: 'codex', project: 'contoso' })).toMatchObject({ status: 200 });
    expect(created.at(-1)).toMatchObject({ kind: 'session', project: 'contoso' });
    expect(remembered).toEqual([`contoso ${realpathSync.native(folder)}`]);
    // The project keys a repeat, so the same opId with another project is another form's.
    expect((await answer(NEW_SESSION.path, { opId: 'p1', folder, harness: 'codex', project: 'acme' })).status).toBe(409);

    expect((await answer(FOLDERS.path, { project: 'contoso' })).status).toBe(200);
    expect((await answer(FOLDERS.path, {})).status).toBe(200);
    expect(asked).toEqual(['contoso', 'acme']);
  });

  it('keeps a paired device to folders in the recent folders, repo roots and worktrees, and lists folders without dot folders, build output or links out', async () => {
    const { answer, created, roots } = setup();
    const root = join(dir, 'repo');
    const outside = join(dir, 'outside');

    for (const one of [join(root, 'src'), join(root, 'Docs'), join(root, '.git'), join(root, 'node_modules'), join(root, 'inner'), outside]) {
      mkdirSync(one, { recursive: true });
    }

    writeFileSync(join(root, 'README.md'), '');
    symlinkSync(outside, join(root, 'away'), 'junction');
    symlinkSync(join(root, 'inner'), join(root, 'near'), 'junction');
    roots.repos = [
      { name: 'root', folder: root },
      { name: 'missing', folder: join(dir, 'missing') },
    ];

    // This computer's page may use any folder; a paired device's only those under the roots, and no link out of them, whatever the body says.
    const remote = { remote: true };

    expect((await answer(NEW_SESSION.path, { opId: 'r1', folder: outside, harness: 'claude', remote: true })).status).toBe(200);
    expect(await answer(NEW_SESSION.path, { opId: 'r2', folder: outside, harness: 'claude', remote: false }, remote)).toMatchObject({ status: 400, body: { error: expect.stringContaining('is not in a recent folder, a listed repository or a worktree') } });
    expect((await answer(NEW_SESSION.path, { opId: 'r3', folder: join(root, 'away'), harness: 'claude' }, remote)).status).toBe(400);
    expect((await answer(NEW_SESSION.path, { opId: 'r4', folder: join(root, 'src'), harness: 'claude' }, remote)).status).toBe(200);
    // A paired device gets one text for a missing folder and a file, so it cannot learn which exists.
    for (const [opId, path] of [['r5', join(dir, 'missing')], ['r6', join(root, 'README.md')]] as const) {
      expect(await answer(NEW_SESSION.path, { opId, folder: path, harness: 'claude' }, remote)).toEqual({ status: 400, body: { error: `${path} is not a folder a session can run in.` } });
    }
    expect(created).toHaveLength(2);

    // The starting places: folders that exist, and the home folder and drives on this computer's page only.
    const local = (await answer(FOLDERS.path, {})).body as { repos: Array<{ name: string; folder: string }>; computer: string[] };
    expect(local.repos).toEqual([{ name: 'root', folder: root }]);
    expect(local.computer).toEqual([homedir(), '/']);
    expect(((await answer(FOLDERS.path, { path: null }, remote)).body as { computer: string[] }).computer).toEqual([]);
    expect(((await answer(FOLDERS.path, { path: ' ' })).body as { computer: string[] }).computer[0]).toBe(homedir());

    // A listing: subfolders by name, links in only where they stay inside on a paired device, and no parent above a root there.
    const listed = (await answer(FOLDERS.path, { path: root })).body as { path: string; parent: string | null; folders: { name: string }[] };
    expect(listed.folders.map((one) => one.name)).toEqual(['away', 'Docs', 'inner', 'near', 'src']);
    expect(listed.parent).toBe(realpathSync.native(dir));
    const paired = (await answer(FOLDERS.path, { path: root }, remote)).body as { parent: string | null; folders: { name: string }[] };
    expect(paired.folders.map((one) => one.name)).toEqual(['Docs', 'inner', 'near', 'src']);
    expect(paired.parent).toBeNull();
    expect(((await answer(FOLDERS.path, { path: join(root, 'src') }, remote)).body as { parent: string }).parent).toBe(realpathSync.native(root));
    expect(await answer(FOLDERS.path, { path: outside }, remote)).toMatchObject({ status: 400 });
    expect(await answer(FOLDERS.path, { path: join(root, 'README.md') })).toMatchObject({ status: 400, body: { error: expect.stringContaining('not a folder') } });
    expect(await answer(FOLDERS.path, { path: 7 })).toEqual({ status: 400, body: { error: 'Expected {pageKey, path?, project?}.', code: 'invalid-input' } });
  });

  it("starts New session in this work item…'s session in the work item the page shows, with the draft's first message, once per opId", async () => {
    const made: Array<[number, string, string | undefined, ModelRef | null]> = [];
    let refuse: string | null = null;
    let signIn: string | null = 'sign-in';
    let keys = 0;
    let scopes: PageScopes | null = null;
    const { answer, store, changed } = setup({
      newItemSession: async (workItemId, prompt, harness, model, recorded) => {
        if (refuse !== null) return { refused: refuse };
        made.push([workItemId, prompt, harness, model]);
        recorded(`new-${made.length}`);
        return { sessionId: `new-${made.length}` };
      },
      // Every page is one sign-in's, as a page reconnected under a new key is.
      actor: () => signIn,
      show: (key, workItemId) => void scopes!.select(key, workItemId),
    });
    const view = world();

    scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => store.work.worktreesFor(ticketId), worktreePick: (workItemId) => store.pageState.worktreeView(workItemId).pick }, newKey: () => `pk${++keys}` });
    stored(store, view);
    scopes.update(view.view);

    const page = scopes.openPage();
    const ask = (body: Record<string, unknown>) => answer(PAGE_SESSION.path, body, { key: String(body['pageKey']), scopes: scopes! });

    expect((await ask({ pageKey: page, scopeGen: 0, opId: 'n', text: 'Hi' })).status).toBe(403);
    scopes.select(page, 3);
    expect((await ask({ pageKey: page, scopeGen: 0, opId: 'n', text: 'Hi' })).status).toBe(409);
    expect((await ask({ pageKey: page, scopeGen: 1, opId: 'n', text: 'Hi', harness: 'gpt' })).status).toBe(400);
    expect((await ask({ pageKey: page, scopeGen: 1, opId: 'n' })).status).toBe(400);
    expect(await ask({ pageKey: page, scopeGen: 1, opId: 'n', text: '  ' })).toEqual({ status: 400, body: { error: 'Write the first message of the new conversation.' } });
    expect(made).toEqual([]);

    // The work item is the page's, never one it names; the flow's refusal comes back as it is.
    refuse = 'A session of this work item is in a turn.';
    expect(await ask({ pageKey: page, scopeGen: 1, opId: 'r', text: 'Hi', workItemId: 2 })).toEqual({ status: 409, body: { error: refuse } });
    refuse = null;
    expect(await ask({ pageKey: page, scopeGen: 1, opId: 'n', text: 'Why did it fail?', harness: 'codex', workItemId: 2 })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-1' } });
    expect(made).toEqual([[3, 'Why did it fail?', 'codex', null]]);
    // The page shows the new session, its work item's current one, with a new scope generation, and each page gets its entry again.
    expect(scopes.scope(page)).toMatchObject({ workItemId: 3, scopeGen: 2 });
    expect(scopes.scope(page)!.earlier).not.toBe(true);
    expect(changed()).toBe(1);

    // A retry of the same send starts nothing more, even after the scope moved on.
    expect(await ask({ pageKey: page, scopeGen: 1, opId: 'n', text: 'Why did it fail?', harness: 'codex' })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-1' } });
    // A harness it does not know is refused before the repeat is looked up.
    expect((await ask({ pageKey: page, scopeGen: 1, opId: 'n', text: 'Why did it fail?', harness: 'gpt' })).status).toBe(400);
    expect(made).toHaveLength(1);

    // So does one from the page reconnected under a new key and scope generation, while it shows the same work item.
    const again = scopes.openPage();

    scopes.select(again, 3);
    expect(await ask({ pageKey: again, scopeGen: scopes.scope(again)!.scopeGen, opId: 'n', text: 'Why did it fail?', harness: 'codex' })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-1' } });
    expect(made).toHaveLength(1);
    // The same opId with another message or harness, or from a page showing another work item, is refused.
    const reused = { status: 409, body: { error: 'This form was already sent with other details. Open it again to send these.' } };
    expect(await ask({ pageKey: again, scopeGen: scopes.scope(again)!.scopeGen, opId: 'n', text: 'Why did it pass?', harness: 'codex' })).toEqual(reused);
    expect(await ask({ pageKey: again, scopeGen: scopes.scope(again)!.scopeGen, opId: 'n', text: 'Why did it fail?' })).toEqual(reused);
    scopes.select(again, 2);
    expect(await ask({ pageKey: again, scopeGen: scopes.scope(again)!.scopeGen, opId: 'n', text: 'Why did it fail?', harness: 'codex' })).toEqual(reused);
    // A page with no selection is refused as before, not answered.
    expect((await ask({ pageKey: scopes.openPage(), scopeGen: 0, opId: 'n', text: 'Why did it fail?', harness: 'codex' })).status).toBe(403);
    // A page key with no sign-in is refused, not kept under the key.
    const unsigned = scopes.openPage();

    scopes.select(unsigned, 3);
    signIn = null;
    expect(await ask({ pageKey: unsigned, scopeGen: scopes.scope(unsigned)!.scopeGen, opId: 'u', text: 'Why did it fail?', harness: 'codex' })).toEqual({ status: 403, body: { error: PAGE_GONE, code: 'page-closed' } });
    expect(made).toHaveLength(1);
  });

  it("starts New session in this work item…'s session with the draft's model, only with its harness, once per opId and model", async () => {
    const made: Array<[string | undefined, ModelRef | null]> = [];
    let scopes: PageScopes | null = null;
    const { answer, store } = setup({
      newItemSession: async (_workItemId, _prompt, harness, model, recorded) => {
        made.push([harness, model]);
        recorded(`new-${made.length}`);
        return { sessionId: `new-${made.length}` };
      },
      actor: () => 'sign-in',
      show: (key, workItemId) => void scopes!.select(key, workItemId),
    });
    const view = world();

    scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => store.work.worktreesFor(ticketId), worktreePick: (workItemId) => store.pageState.worktreeView(workItemId).pick }, newKey: () => 'pk' });
    stored(store, view);
    scopes.update(view.view);

    const page = scopes.openPage();

    scopes.select(page, 3);

    const ask = (body: Record<string, unknown>) => answer(PAGE_SESSION.path, { pageKey: page, scopeGen: scopes!.scope(page)!.scopeGen, text: 'Hi', ...body }, { key: page, scopes: scopes! });

    // A model needs the harness it was chosen for; a blank or overlong one is no model.
    expect(await ask({ opId: 'm', model: 'gpt-5.5' })).toEqual({ status: 400, body: { error: 'Choose a harness for the model.' } });
    expect((await ask({ opId: 'm', harness: 'codex', model: '  ' })).status).toBe(400);
    expect((await ask({ opId: 'm', harness: 'codex', model: 'x'.repeat(201) })).status).toBe(400);
    expect(made).toEqual([]);

    expect(await ask({ opId: 'm', harness: 'codex', model: 'gpt-5.5' })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-1' } });
    // Left out or null, the model is the one the session would start with otherwise.
    expect(await ask({ opId: 'd', harness: 'codex', model: null })).toMatchObject({ status: 200 });
    expect(made).toEqual([['codex', { id: 'gpt-5.5' }], ['codex', null]]);

    // A retry with the same model answers the first session; another model under the same opId is refused.
    expect(await ask({ opId: 'm', harness: 'codex', model: 'gpt-5.5' })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-1' } });
    expect((await ask({ opId: 'm', harness: 'codex', model: 'gpt-5.4' })).status).toBe(409);
    expect((await ask({ opId: 'm', harness: 'codex' })).status).toBe(409);
    expect(made).toHaveLength(2);

    // A model reference needs a harness too, wins over the model ID sent with it, and keys a repeat.
    expect(await ask({ opId: 'r', modelRef: { follow: 'gpt' } })).toEqual({ status: 400, body: { error: 'Choose a harness for the model.' } });
    expect(await ask({ opId: 'r', harness: 'codex', model: 'gpt-5.5', modelRef: { follow: 'gpt' } })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-3' } });
    expect(made.at(-1)).toEqual(['codex', { follow: 'gpt' }]);
    expect(await ask({ opId: 'r', harness: 'codex', model: 'gpt-5.5', modelRef: { follow: 'gpt' } })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-3' } });
    expect((await ask({ opId: 'r', harness: 'codex', model: 'gpt-5.5', modelRef: { id: 'gpt-5.5' } })).status).toBe(409);
    expect((await ask({ opId: 'r', harness: 'codex', model: 'gpt-5.5' })).status).toBe(409);
    expect(made).toHaveLength(3);

    // A Default send stored before a model could be chosen, under the key of its text and harness alone, answers a retry with its session.
    record(store.operations, operationKey('sign-in', 'new-conversation', 'old', [3, 'Hi', 'codex']), { workItemId: 3, sessionId: 'old-1' }, 1);
    expect(await ask({ opId: 'old', harness: 'codex' })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'old-1' } });
    expect(made).toHaveLength(3);
  });

  it("starts New session in this work item…'s session with the draft's effort and speed, once per opId and choice", async () => {
    const made: unknown[] = [];
    let scopes: PageScopes | null = null;
    const { answer, store } = setup({
      newItemSession: async (_workItemId, _prompt, _harness, _model, recorded, _mode, levels) => {
        made.push(levels);
        recorded(`new-${made.length}`);
        return { sessionId: `new-${made.length}` };
      },
      actor: () => 'sign-in',
      show: (key, workItemId) => void scopes!.select(key, workItemId),
    });
    const view = world();

    scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => store.work.worktreesFor(ticketId), worktreePick: (workItemId) => store.pageState.worktreeView(workItemId).pick }, newKey: () => 'pk' });
    stored(store, view);
    scopes.update(view.view);

    const page = scopes.openPage();

    scopes.select(page, 3);

    const ask = (body: Record<string, unknown>) => answer(PAGE_SESSION.path, { pageKey: page, scopeGen: scopes!.scope(page)!.scopeGen, text: 'Hi', harness: 'codex', ...body }, { key: page, scopes: scopes! });

    expect((await ask({ opId: 'e', effort: 'x'.repeat(41) })).status).toBe(400);
    expect((await ask({ opId: 'e', speed: '' })).status).toBe(400);
    expect(await ask({ opId: 'e', effort: 'xhigh' })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-1' } });
    expect(await ask({ opId: 'f', model: 'gpt-5.5', speed: 'fast' })).toMatchObject({ status: 200 });
    expect(await ask({ opId: 'g' })).toMatchObject({ status: 200 });
    expect(made).toEqual([{ effort: 'xhigh' }, { speed: 'fast' }, {}]);
    // A retry with the same effort answers the first session; another effort, or none, under the same opId is refused.
    expect(await ask({ opId: 'e', effort: 'xhigh' })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-1' } });
    expect((await ask({ opId: 'e', effort: 'low' })).status).toBe(409);
    expect((await ask({ opId: 'e' })).status).toBe(409);
    expect(made).toHaveLength(3);
  });

  it('discards a first attachment if the permission choice is refused', async () => {
    let path = '';
    const { answer } = setup({
      uploadDir: join(dir, 'uploads'),
      newStandalone: (_project, _folder, _harness, _model, _prompt, _made, _mode, levels, attach) => {
        expect(levels?.permissionMode).toBe('unsupported');
        path = attach!(9).replace(/^@"?|"$/g, '');
        expect(existsSync(path)).toBe(true);
        return { refused: 'Unsupported mode' };
      },
    });
    const files = [{ name: 'note.txt', base64: 'aGk=' }];
    expect(await answer(NEW_SESSION.path, { opId: 'refused', folder: dir, harness: 'claude', permissionMode: 'unsupported', files })).toMatchObject({ status: 409, body: { error: 'Unsupported mode' } });
    expect(existsSync(path)).toBe(false);
  });

  it('saves the first prompt attachment once when the start is retried while a session stops', async () => {
    const uploadDir = join(dir, 'uploads');
    let prompt: string | undefined;
    let finish: (() => void) | null = null;
    let starts = 0;
    let scopes: PageScopes | null = null;
    const { answer, store } = setup({
      uploadDir,
      newItemSession: async (_workItemId, message, _harness, _model, recorded, _mode, levels) => {
        prompt = message;
        if (levels?.permissionMode === 'unsupported') return { refused: 'Unsupported mode' };
        return new Promise((resolve) => {
          starts++;
          finish = () => {
            recorded('new-1');
            resolve({ sessionId: 'new-1' });
          };
        });
      },
      actor: () => 'sign-in',
      show: (key, workItemId) => void scopes!.select(key, workItemId),
    });
    const view = world();

    scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => store.work.worktreesFor(ticketId), worktreePick: (workItemId) => store.pageState.worktreeView(workItemId).pick }, newKey: () => 'pk' });
    stored(store, view);
    scopes.update(view.view);

    const page = scopes.openPage();

    scopes.select(page, 3);

    const ask = (base64: string, permissionMode = 'plan') => answer(PAGE_SESSION.path, { permissionMode, pageKey: page, scopeGen: scopes!.scope(page)!.scopeGen, opId: 'w', text: '', harness: 'codex', files: [{ name: 'image.png', base64 }] }, { key: page, scopes: scopes! });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==', 'base64');
    expect(await ask(png.toString('base64'), 'unsupported')).toMatchObject({ status: 409, body: { error: 'Unsupported mode' } });
    expect(existsSync(prompt!.replace(/^@"?|"$/g, ''))).toBe(false);
    const first = ask(png.toString('base64'));
    const retry = ask(png.toString('base64'));

    expect(await ask(png.toString('base64'), 'auto')).toEqual({ status: 409, body: { error: OPERATION_REUSED } });
    expect(await ask('b3RoZXI=')).toEqual({ status: 409, body: { error: OPERATION_REUSED } });
    finish!();
    expect(await first).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-1' } });
    expect(await retry).toEqual(await first);
    expect(starts).toBe(1);
    expect(prompt).toMatch(/^@"?.*pasted-.*\.png"?$/);
    expect(readFileSync(prompt!.replace(/^@"?|"$/g, ''))).toEqual(png);
  });

  it('leaves the page on what it chose while the start waited, and shows the new session otherwise', async () => {
    let finish: (() => void) | null = null;
    let showing = 'work item 3';
    const shows: number[] = [];
    let scopes: PageScopes | null = null;
    const { answer, store } = setup({
      newItemSession: () => new Promise((resolve) => (finish = () => resolve({ sessionId: 'new-1' }))),
      actor: () => 'sign-in',
      show: (_key, workItemId) => void shows.push(workItemId),
      shown: () => showing,
    });
    const view = world();

    scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => store.work.worktreesFor(ticketId), worktreePick: (workItemId) => store.pageState.worktreeView(workItemId).pick }, newKey: () => 'pk' });
    stored(store, view);
    scopes.update(view.view);

    const page = scopes.openPage();

    scopes.select(page, 3);

    const ask = (opId: string) => answer(PAGE_SESSION.path, { pageKey: page, scopeGen: scopes!.scope(page)!.scopeGen, opId, text: 'Hi', harness: 'codex' }, { key: page, scopes: scopes! });
    const kept = ask('a');

    finish!();
    expect(await kept).toMatchObject({ status: 200 });
    expect(shows).toEqual([3]);

    const moved = ask('b');

    showing = 'work item 5';
    finish!();
    expect(await moved).toMatchObject({ status: 200 });
    expect(shows).toEqual([3]);
  });
});
