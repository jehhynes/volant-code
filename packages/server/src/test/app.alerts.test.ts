import { PIPELESS } from './pipeless.js';
import { BUILT_IN_HARNESSES } from './harnesses.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Store } from '../db/store.js';
import type { SessionRunner } from '@volant/domain/contract/harness';
import { createServer as createNetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../root.js';
import { windowOf, windowsDir } from '../access/workspaces.js';
import { loadConfig } from '../settings/config.js';
import { postToServer } from '../lifecycle/client.js';
import { listenHttp } from '../routes/http.js';
import type { Snapshot } from '../read-model/snapshot.js';
import { gitBashRoot, reportBody } from '../sessions/report.js';
import { tempHome, until } from './helpers.js';
import type { ServerApp } from '../lifecycle/serve.js';
import type { ServiceParts } from '../root.js';
import { useAppHome, routeOf, temp, closers, noCli, writeSettings, start, needingIn } from './appFixtures.js';
import { NEW_SESSION } from '@volant/shared/routes/newSessionRoutes';
import { SELECT } from '@volant/shared/routes/selectionRoutes';
import { NOTICE_DISMISS, PAGE_LIST } from '@volant/shared/routes/listHeaderRoutes';
import { HELD_LIST, HELD_STOP, HOLDER_RESTART } from '@volant/shared/routes/heldRoutes';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';

useAppHome();

describe('createServerApp', () => {
  it('sends each needs-you message to every connected page, ignoring a retired alerts section with a warning', async () => {
    writeSettings({ repos: [{ name: 'scratch', folder: 'D:/scratch' }], alerts: { surface: 'system', needsYouSound: false } });
    const app = await start();
    const needing = needingIn(app);
    const tab: string[] = [];
    const phone: string[] = [];
    const needs = (frames: readonly string[]) => frames.filter((frame) => frame.includes('event: needs\n')).map((frame) => JSON.parse(frame.slice(frame.indexOf('data: ') + 6)) as Record<string, unknown>);

    expect(loadConfig(join(temp.home, '.volant'), BUILT_IN_HARNESSES).settingsWarnings).toEqual(["alerts is no longer a setting and is ignored: each device now chooses its alerts in the bell's panel, under \"This device\"."]);
    app.conversation!(app.page!.opened(), (frame) => tab.push(frame));
    app.conversation!(app.page!.opened(), (frame) => phone.push(frame));

    const first = await needing('Fix the badge');
    const sent = [{ type: 'needs', items: [{ workItemId: first, message: 'Volant Code: Fix the badge — Ready for review', icon: 'eye', tone: 'muted' }] }];

    await until(() => (needs(phone).length === 1 ? true : null));
    expect(needs(tab)).toEqual([expect.objectContaining(sent[0])]);
    expect(needs(phone)).toEqual([expect.objectContaining(sent[0])]);
    expect(needs(tab)[0]).not.toHaveProperty('sound');
  });

  it('shows no mic mark or voice notice and serves no voice routes when retired voice is enabled', async () => {
    writeSettings({ repos: [{ name: 'scratch', folder: 'D:/scratch' }], voice: { enabled: true } });
    const app = await start(() => {});

    app.services.flow.send({ type: 'new-session', prompt: 'Primary', repoRoot: 'D:/scratch' });
    await app.activity.settled();

    const key = app.page!.opened();
    const frames: string[] = [];

    app.conversation!(key, (frame) => frames.push(frame));
    expect(await routeOf(app, SELECT.path)({ pageKey: key, opId: 's', workItemId: 1 })).toMatchObject({ status: 200 });
    // The server runs no voice: no row has a mic mark, the header has no voice notice, and the voice's commands are gone.
    expect(((await routeOf(app, PAGE_LIST.path)({})).body as { groups: Array<{ rows: Array<Record<string, unknown>> }> }).groups.flatMap((group) => group.rows).map((row) => 'voice' in row)).toEqual([false]);
    expect(frames.join('\n')).not.toMatch(/Voice:|voiceDevice/);
    for (const path of ['/dock/select', '/dock/focus', '/dock/page', '/dock/click', '/dock/search', '/dock/show', '/v1/conversation/mic', '/v1/conversation/mic-timing', '/v1/conversation/composer', '/v1/conversation/page-voice-enroll', '/v1/conversation/page-voice-computer']) {
      expect(app.routes.find((one) => one.route.path === path)).toBeUndefined();
    }
  });

  it("sends the bell's notices with their times, and refuses to dismiss an error, a notice that is gone, and a bad body", async () => {
    writeSettings({});
    const app = await start(() => {});
    const key = app.page!.opened();
    const frames: string[] = [];
    const dismiss = routeOf(app, NOTICE_DISMISS.path);

    app.conversation!(key, (frame) => frames.push(frame));

    const hello = JSON.parse(frames[0]!.slice(frames[0]!.indexOf('data: ') + 6)) as { header: { notices: Array<Record<string, unknown>> } };

    // An unconfigured Volant Code folder: no source and no playbook, each an error the bell counts, which × cannot dismiss.
    expect(hello.header.notices.map((one) => one['id'])).toEqual(['setup:sources', 'setup:playbooks']);
    expect(hello.header.notices[0]).toMatchObject({ class: 'action', dismissible: false, at: expect.any(Number) });
    expect(await dismiss({ pageKey: key, id: 'setup:sources' })).toEqual({ status: 409, body: { error: 'This notice cannot be dismissed. The notice is removed when its cause is fixed.' } });
    expect(await dismiss({ pageKey: key, id: 'holder-older:x' })).toEqual({ status: 409, body: { error: 'This notice is no longer shown.' } });
    expect(await dismiss({ pageKey: key, all: true })).toEqual({ status: 409, body: { error: 'There is no notice to dismiss.' } });
    expect(await dismiss({ pageKey: key })).toEqual({ status: 400, body: { error: 'Expected {pageKey, id} or {pageKey, all}.', code: 'invalid-input' } });
    expect(await dismiss({ pageKey: key, id: '' })).toEqual({ status: 400, body: { error: 'Expected {pageKey, id} or {pageKey, all}.', code: 'invalid-input' } });
  });

  it('lists and stops held sessions through the server, refusing a request without the token, a bad body and an unknown ID', async () => {
    writeSettings({ repos: [{ name: 'scratch', folder: 'D:/scratch' }] });
    const kills: string[] = [];
    const entry = { session: 'orphan-1', label: 'volant · ad-hoc · adhoc 9 9273f594-1111', pid: 9, cwd: 'D:/scratch', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, owner: { session: 'orphan-1', workItemId: 9, key: 'adhoc 9', nativeSessionId: '9273f594-1111', role: 'agent' }, starting: false };
    const connection = {
      welcome: { protocol: 3, build: 'b', pid: 4243 },
      compatible: true,
      memoryBytes: null,
      spawn: async () => ({ session: 's', pid: 1 }),
      list: async () => (kills.length === 0 ? [entry] : []),
      kill: async (session: string) => {
        kills.push(session);
        return 0;
      },
      screen: async () => ({ head: '', text: '' }), ...PIPELESS,
      snapshot: async () => { throw new Error('Unexpected snapshot'); },
      write: async () => { throw new Error('Unexpected write'); },
      size: async () => { throw new Error('Unexpected resize'); },
      shutdown: async () => {
        lock = false;
      },
      onClose: () => {},
      close: () => {},
    };
    let lock = true;

    writeFileSync(join(temp.home, '.volant', 'holder.json'), JSON.stringify({ protocol: 1, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));
    mkdirSync(join(temp.home, '.volant', 'holder', 'cccccccccccccccc'), { recursive: true });
    writeFileSync(join(temp.home, '.volant', 'holder', 'cccccccccccccccc', 'holder.js'), '');
    writeFileSync(join(temp.home, '.volant', 'holder', 'current.json'), JSON.stringify({ build: 'cccccccccccccccc' }));
    const app = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli, holder: { connect: async () => (lock ? connection : Promise.reject(new Error('refused'))), lockHeld: async () => lock, killTree: async () => ({ error: 'not in tests' }), launch: () => {} } } });
    closers.push(() => app.close());
    const socketServer = await listenHttp({ identity: { server: 'volant', protocol: 1, version: 't', pid: 1 }, onShutdown: () => {}, routes: app.routes });
    closers.push(() => socketServer.close());
    const record = { protocol: 1, version: 't', build: 'b', configDir: 'C:/cfg', execPath: '', port: socketServer.port, token: socketServer.token, pid: 1, startedAt: '' };

    expect(await postToServer({ ...record, token: 'wrong' }, '/holder/list', {}, 5000)).toMatchObject({ status: 401 });
    expect(await postToServer(record, '/holder/list', {}, 5000)).toEqual({ status: 200, error: null, body: { held: [expect.objectContaining({ item: 'No work item', session: 'orphan-1', state: 'live', exited: false })], sessions: [expect.objectContaining({ session: 'orphan-1', key: 'adhoc 9', nativeSessionId: '9273f594-1111', state: 'live', orphan: true })], holder: connection.welcome, installed: 'cccccccccccccccc' } });
    expect(await postToServer({ ...record, token: 'wrong' }, '/holder/stop', { id: 'orphan-1' }, 5000)).toMatchObject({ status: 401 });
    expect(await postToServer(record, '/holder/stop', { id: '' }, 5000)).toMatchObject({ status: 400, error: 'Expected {id}.' });
    expect(await postToServer(record, '/holder/stop', { id: 'nope' }, 5000)).toMatchObject({ status: 404, error: 'No open session nope.' });
    expect(kills).toEqual([]);
    expect(await postToServer(record, '/holder/stop', { id: '9273f594' }, 5000)).toEqual({ status: 200, error: null, body: { stopped: 'orphan-1' } });
    expect(kills).toEqual(['orphan-1']);
    expect(await postToServer(record, '/holder/list', {}, 5000)).toEqual({ status: 200, error: null, body: { held: [], sessions: [], holder: connection.welcome, installed: 'cccccccccccccccc' } });
    // The holder's build b is not the installed one, so a restart starts; it ends the holder, whose installed build is incomplete here.
    expect(await postToServer({ ...record, token: 'wrong' }, '/holder/restart', {}, 5000)).toMatchObject({ status: 401 });
    // A confirmation the view no longer asks is refused, so no session is interrupted unnamed.
    expect(await postToServer(record, '/holder/restart', { detail: 'Restarting stops the open session.' }, 5000)).toMatchObject({ status: 409, error: 'The open sessions changed while this dialog was open. Read the updated list, then press "Restart and resume" only if you still want to restart them.' });
    expect(lock).toBe(true);
    expect(await postToServer(record, '/holder/restart', { detail: 'No open session is running.' }, 5000)).toEqual({ status: 200, error: null, body: { started: true } });
    expect(await postToServer(record, '/holder/restart', { detail: 'No open session is running.' }, 5000)).toMatchObject({ status: 409 });
    await vi.waitFor(() => expect((app.services.snapshot() as Snapshot).holder?.restart).toMatchObject({ state: 'done', resumed: 0, error: expect.stringContaining('The terminal host is not installed') as unknown }));
    expect(lock).toBe(false);
  });

  it("answers Held sessions' page routes as the holder routes do, listing only the rows, and refuses a stale or malformed restart confirmation", async () => {
    writeSettings({ repos: [{ name: 'scratch', folder: 'D:/scratch' }] });
    const kills: string[] = [];
    const entry = { session: 'orphan-1', label: 'volant · ad-hoc · adhoc 9 9273f594-1111', pid: 9, cwd: 'D:/scratch', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, owner: { session: 'orphan-1', workItemId: 9, key: 'adhoc 9', nativeSessionId: '9273f594-1111', role: 'agent' }, starting: false };
    const connection = {
      welcome: { protocol: 3, build: 'b', pid: 4243 },
      compatible: true,
      memoryBytes: null,
      spawn: async () => ({ session: 's', pid: 1 }),
      list: async () => (kills.length === 0 ? [entry] : []),
      kill: async (session: string) => {
        kills.push(session);
        return 0;
      },
      screen: async () => ({ head: '', text: '' }), ...PIPELESS,
      snapshot: async () => { throw new Error('Unexpected snapshot'); },
      write: async () => { throw new Error('Unexpected write'); },
      size: async () => { throw new Error('Unexpected resize'); },
      shutdown: async () => {
        lock = false;
      },
      onClose: () => {},
      close: () => {},
    };
    let lock = true;

    writeFileSync(join(temp.home, '.volant', 'holder.json'), JSON.stringify({ protocol: 1, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));
    mkdirSync(join(temp.home, '.volant', 'holder', 'cccccccccccccccc'), { recursive: true });
    writeFileSync(join(temp.home, '.volant', 'holder', 'cccccccccccccccc', 'holder.js'), '');
    writeFileSync(join(temp.home, '.volant', 'holder', 'current.json'), JSON.stringify({ build: 'cccccccccccccccc' }));
    const app = await createServerApp({ contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli, holder: { connect: async () => (lock ? connection : Promise.reject(new Error('refused'))), lockHeld: async () => lock, killTree: async () => ({ error: 'not in tests' }), launch: () => {} } } });
    closers.push(() => app.close());
    const page = { pageKey: 'page-1' };

    expect(await routeOf(app, HELD_LIST.path)(page)).toEqual({ status: 200, body: { held: [expect.objectContaining({ item: 'No work item', session: 'orphan-1', state: 'live', exited: false })] } });
    expect(await routeOf(app, HELD_STOP.path)({ ...page, id: '' })).toEqual({ status: 400, body: { error: 'Expected {pageKey, id}.', code: 'invalid-input' } });
    expect(await routeOf(app, HELD_STOP.path)({ ...page, id: 'nope' })).toEqual({ status: 404, body: { error: 'No open session nope.' } });
    expect(kills).toEqual([]);
    expect(await routeOf(app, HELD_STOP.path)({ ...page, id: '9273f594' })).toEqual({ status: 200, body: { stopped: 'orphan-1' } });
    expect(kills).toEqual(['orphan-1']);
    expect(await routeOf(app, HELD_LIST.path)(page)).toEqual({ status: 200, body: { held: [] } });
    // A confirmation the view no longer asks is refused, and so is one that is not text, which would otherwise skip the check.
    expect(await routeOf(app, HOLDER_RESTART.path)({ ...page, detail: 'Restarting stops the open session.' })).toEqual({ status: 409, body: { error: 'The open sessions changed while this dialog was open. Read the updated list, then press "Restart and resume" only if you still want to restart them.' } });
    expect(await routeOf(app, HOLDER_RESTART.path)({ ...page, detail: 5 })).toEqual({ status: 400, body: { error: 'Expected {pageKey, detail}.', code: 'invalid-input' } });
    expect(await routeOf(app, HOLDER_RESTART.path)(page)).toEqual({ status: 400, body: { error: 'Expected {pageKey, detail}.', code: 'invalid-input' } });
    expect(await routeOf(app, HOLDER_RESTART.path)({ ...page, detail: 'No open session is running.' })).toEqual({ status: 200, body: { started: true } });
    expect(await routeOf(app, HOLDER_RESTART.path)({ ...page, detail: 'No open session is running.' })).toMatchObject({ status: 409 });
    await vi.waitFor(() => expect((app.services.snapshot() as Snapshot).holder?.restart).toMatchObject({ state: 'done' }));
    expect(lock).toBe(false);
  });

  it('answers posts through the server', async () => {
    writeSettings({});
    const app = await start();
    const socketServer = await listenHttp({ identity: { server: 'volant', protocol: 1, version: 't', pid: 1 }, onShutdown: () => {}, routes: app.routes });
    closers.push(() => socketServer.close());
    const record = { protocol: 1, version: 't', build: 'b', configDir: 'C:/cfg', execPath: '', port: socketServer.port, token: socketServer.token, pid: 1, startedAt: '' };

    // The refusal names what it refused; its wording is the route's own.
    expect(await postToServer(record, '/report', { sessionId: 's1', kind: 'stage', stage: 'x' }, 5000)).toMatchObject({ status: 409, error: expect.stringContaining('s1') });
    expect(await postToServer(record, '/report', { sessionId: 's1', kind: 'nope' }, 5000)).toMatchObject({ status: 400, error: expect.stringContaining('kind') });

    // A server of this test's drops each connection unanswered, as a server that is gone does.
    const gone = createNetServer((socket) => socket.destroy());

    await new Promise<void>((done) => gone.listen(0, '127.0.0.1', done));
    closers.push(() => new Promise<void>((done) => gone.close(() => done())));
    expect(await postToServer({ ...record, port: (gone.address() as AddressInfo).port }, '/report', {}, 1000)).toBeNull();
  });
});
