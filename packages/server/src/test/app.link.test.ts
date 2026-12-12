import { mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Exec } from '@volant/domain/contract/harness';
import { LINK_CODE, LINK_PAIR_WITH, LINK_REVOKE, LINKS } from '@volant/shared/routes/linkRoutes';
import { createServerApp } from '../root.js';
import { listenHttp } from '../routes/http.js';
import type { LinkPost, LinkResponse } from '../link/linkSender.js';
import { BUILT_IN_HARNESSES } from './harnesses.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { closers, noCli, notifier, routeOf, temp, toggleSource, useAppHome, writeSettings } from './appFixtures.js';
import { tempHome, until } from './helpers.js';
import { migrated } from './migrated.js';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';

useAppHome();

const URL7 = 'https://github.com/o/r/issues/7';
const KEY = 'I:A';
const TICKET = { sourceKey: '7', ref: '#7', repo: '', title: 'Fix', url: URL7 };

/** Answers the server's Node.js check and `tailscale whois` on the laptop's address. */
const withWhois: Exec = async (file, args, options) =>
  file.endsWith('tailscale') && args.join(' ') === 'whois --json 100.64.0.2'
    ? { code: 0, stdout: JSON.stringify({ Node: { Name: 'laptop.example.ts.net.', Tags: [] }, UserProfile: { LoginName: 'alex@example.com' } }), stderr: '', missing: false, timedOut: false }
    : noCli(file, args, options);

/** Posts as `tailscale serve` on the desk would deliver a call from the laptop, to the managing environment's page port. */
function servePost(port: () => number): LinkPost {
  return (url, body) =>
    new Promise<LinkResponse>((resolve, reject) => {
      const target = new URL(url);
      const outgoing = request(
        { host: '127.0.0.1', port: port(), method: 'POST', path: target.pathname, headers: { Host: target.host, 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.2', 'X-Forwarded-Host': target.host, 'Tailscale-User-Login': 'alex@example.com' } },
        (response) => {
          let text = '';

          response.setEncoding('utf8');
          response.on('data', (chunk: string) => (text += chunk));
          response.on('end', () => resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) as unknown }));
        },
      );

      outgoing.on('error', reject);
      outgoing.end(JSON.stringify(body));
    });
}

describe('two environments', () => {
  it('pair through the page commands, and a notice from the laptop removes the desk work item that never started', async () => {
    const source = (assigned: boolean) => ({ name: 'github', poll: async () => ({ tickets: assigned ? [{ ...TICKET, sourceId: null, assigned: true, pool: false, sortAt: null, enteredAt: null }] : [] }), keyOfBranch: () => null, context: async () => ({ context: '' }), assignmentAt: async () => ({ ticket: { ...TICKET, open: true }, assignmentKey: KEY, assigned: true }) });

    // The desk manages the project and polls issue #7, which is assigned.
    writeSettings({ sessions: { installHooks: false }, sources: { github: { repoRoot: '' } }, projects: { acme: { name: 'ACME' } }, web: { allowedHosts: ['desk.example.ts.net'], allowedLogins: ['alex@example.com'] } });

    const desk = await createServerApp({ notifier, contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: withWhois, makeSource: () => ({ source: source(true) }) } });

    closers.push(() => desk.close());

    const http = await listenHttp({ identity: { server: 'volant', protocol: 1, version: 't', pid: 1 }, onShutdown: () => {}, routes: desk.routes, page: desk.page!, conversation: desk.conversation!, windowClosed: desk.windowClosed! });

    closers.push(() => http.close());
    await toggleSource(desk, { name: 'github', enabled: true });

    const deskId = desk.store.environment.get()!.id;
    const ticketId = await until(() => desk.store.work.findTicket('github', '7')?.id ?? null);

    await until(() => (desk.store.work.workItemsForTicket(ticketId).length === 1 ? true : null));

    // The laptop runs the project, which the desk manages.
    const laptopHome = tempHome();

    closers.push(() => laptopHome.remove());
    mkdirSync(join(laptopHome.home, '.volant'), { recursive: true });
    migrated.write(join(laptopHome.home, '.volant', 'volant.db'));
    writeFileSync(join(laptopHome.home, '.volant', 'settings.json'), JSON.stringify({ sessions: { installHooks: false }, sources: { github: { repoRoot: '' } }, projects: { acme: { name: 'ACME', managedBy: { id: deskId, address: 'https://desk.example.ts.net' } } } }));

    const laptop = await createServerApp({ notifier, contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: laptopHome.home, log: () => {}, deps: { exec: noCli, makeSource: () => ({ source: source(false) }) }, linkPost: servePost(() => http.port) });

    closers.push(() => laptop.close());

    const laptopId = laptop.store.environment.get()!.id;

    expect(laptopId).not.toBe(deskId);
    expect(await routeOf(laptop, LINKS.path)({})).toEqual({ status: 200, body: { grants: [], peers: [{ project: 'acme', manager: deskId, address: 'https://desk.example.ts.net', paired: false, waiting: 0, waitingSince: null, lastError: null }] } });

    // A notice queued before the pairing waits for it.
    const requestId = 'r-7';

    laptop.store.link.enqueue({ requestId, self: laptopId, project: 'acme', source: 'github', sourceKey: '7', url: URL7, key: KEY, createdAt: Date.now() });

    const code = (await routeOf(desk, LINK_CODE.path)({})) as { status: number; body: { code: string } };

    expect(code.status).toBe(200);
    expect(await routeOf(laptop, LINK_PAIR_WITH.path)({ project: 'acme', code: code.body.code })).toMatchObject({ status: 200, body: { peers: [expect.objectContaining({ project: 'acme', manager: deskId, paired: true })] } });

    // Pairing sends the waiting notice, which the desk applies.
    await until(() => laptop.store.link.notice(requestId)?.answer ?? null);
    expect(JSON.parse(laptop.store.link.notice(requestId)!.answer!)).toEqual({ answer: 'applied' });
    expect([desk.store.work.workItemsForTicket(ticketId), desk.store.link.ticketWork(ticketId), desk.store.work.ticket(ticketId)?.claimKey]).toEqual([[], laptopId, KEY]);

    // The desk lists the laptop's grant beside its devices and revokes it.
    expect(await routeOf(desk, LINKS.path)({})).toMatchObject({ status: 200, body: { grants: [expect.objectContaining({ environment: laptopId, machine: 'laptop.example.ts.net' })] } });
    expect(await routeOf(desk, LINK_REVOKE.path)({ environment: laptopId })).toEqual({ status: 200, body: { revoked: 1 } });
    expect(await routeOf(desk, LINKS.path)({})).toMatchObject({ status: 200, body: { grants: [] } });
  });
});
