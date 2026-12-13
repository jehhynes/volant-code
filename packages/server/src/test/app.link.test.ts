import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Exec } from '@volant/domain/contract/harness';
import { LINK_CODE, LINK_PAIR_AT, LINK_PAIR_WITH, LINK_REVOKE, LINKS } from '@volant/shared/routes/linkRoutes';
import { DEVICE_ENABLE } from '@volant/shared/routes/deviceRoutes';
import { PAGE_PAIR_CODE } from '@volant/shared/routes/pageRoutes';
import { deviceRoutes } from '../access/deviceRoutes.js';
import { AUTO_START_SET } from '@volant/shared/routes/listHeaderRoutes';
import { START_TICKET } from '@volant/shared/routes/startTicketRoutes';
import { createServerApp } from '../root.js';
import type { Snapshot } from '../read-model/snapshot.js';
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
    writeSettings({ sessions: { installHooks: false }, sources: { github: { projectKey: 'acme' } }, projects: { acme: { name: 'ACME' } }, web: { allowedHosts: ['desk.example.ts.net'], allowedLogins: ['alex@example.com'] } });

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
    writeFileSync(join(laptopHome.home, '.volant', 'settings.json'), JSON.stringify({ sessions: { installHooks: false }, sources: { github: { projectKey: 'acme' } }, projects: { acme: { name: 'ACME', managedBy: { id: deskId, address: 'https://desk.example.ts.net' } } } }));

    const laptop = await createServerApp({ notifier, contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: laptopHome.home, log: () => {}, deps: { exec: noCli, makeSource: () => ({ source: source(false) }) }, linkPost: servePost(() => http.port) });

    closers.push(() => laptop.close());

    const laptopId = laptop.store.environment.get()!.id;

    expect(laptopId).not.toBe(deskId);
    expect(await routeOf(laptop, LINKS.path)({})).toEqual({ status: 200, body: { grants: [], peers: [{ project: 'acme', manager: deskId, address: 'https://desk.example.ts.net', paired: false, waiting: 0, waitingSince: null, lastError: null }], paired: [] } });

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

  it("start a desk ticket on the laptop through the page's start-ticket, whose notice removes the desk work item, answer a repeat with the same work item, and hold the desk's automatic start when the ticket returns", async () => {
    // Whether issue #7 is assigned, and the assignment's key.
    const assigned = { on: true, key: KEY };
    // The laptop's lookup finds the ticket blocked, so its queued work item starts no session in this test.
    const blocker = { url: 'https://github.com/o/r/issues/12', ref: '#12', title: 'Blocker' };
    const issue = { ...TICKET, sourceId: null, assigned: true, pool: false, sortAt: null, enteredAt: null, keyed: true };
    const source = (polls: boolean) => ({
      name: 'github',
      poll: async () => ({ tickets: polls && assigned.on ? [issue] : [] }),
      lookup: async (url: string) => (url === URL7 ? { ticket: { ...issue, assigned: assigned.on, blockers: [blocker] }, assignmentKey: assigned.on ? assigned.key : null } : null),
      keyOfBranch: () => null,
      context: async () => ({ context: 'Issue 7 text' }),
      // The desk reads the claimed ticket's assignment, which the notice claimed.
      assignmentAt: async () => ({ ticket: { ...TICKET, open: true }, assignmentKey: assigned.on ? assigned.key : null, assigned: assigned.on }),
    });
    const playbooks = { 'dev:triage': { projectKey: 'acme', description: 'Triage', kind: 'triage', template: 'Classify.' }, 'dev:develop': { projectKey: 'acme', description: 'Develop', autoStart: true, template: 'Develop {{ticket.ref}}.' } };
    const sources = { github: { projectKey: 'acme', repo: 'o/r', logins: ['alex'], project: { owner: 'o', number: 1 }, namespace: 'dev', triagePlaybook: 'dev:triage' } };
    // The desk's classifier chooses dev:develop.
    const classify: Exec = async (file, args, options) => (args[0] === '-p' ? { code: 0, stdout: JSON.stringify({ subtype: 'success', structured_output: { playbook: 'dev:develop' } }), stderr: '', missing: false, timedOut: false } : withWhois(file, args, options));

    // Auto-start is off at first, so the desk's own work item waits for Start.
    writeSettings({ sessions: { installHooks: false, autoStart: false }, sources, playbooks, projects: { acme: { name: 'ACME' } }, web: { allowedHosts: ['desk.example.ts.net'], allowedLogins: ['alex@example.com'] } });

    const desk = await createServerApp({ notifier, contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: classify, makeSource: () => ({ source: source(true) }) } });

    closers.push(() => desk.close());

    const http = await listenHttp({ identity: { server: 'volant', protocol: 1, version: 't', pid: 1 }, onShutdown: () => {}, routes: desk.routes, page: desk.page!, conversation: desk.conversation!, windowClosed: desk.windowClosed! });

    closers.push(() => http.close());
    await toggleSource(desk, { name: 'github', enabled: true });

    const deskId = desk.store.environment.get()!.id;
    const ticketId = await until(() => desk.store.work.findTicket('github', '7')?.id ?? null);
    const deskItem = await until(() => desk.store.work.workItemsForTicket(ticketId).find((one) => one.status === 'unstarted') ?? null);

    // The desk's row carries what another environment needs to start the ticket.
    expect((desk.services.snapshot() as Snapshot).workItems.find((one) => one.id === deskItem.id)?.startElsewhere).toEqual({ source: 'github', kind: 'github', sourceKey: '7', url: URL7, shown: 'dev:develop' });

    const laptopHome = tempHome();

    closers.push(() => laptopHome.remove());
    mkdirSync(join(laptopHome.home, '.volant'), { recursive: true });
    migrated.write(join(laptopHome.home, '.volant', 'volant.db'));
    writeFileSync(join(laptopHome.home, '.volant', 'settings.json'), JSON.stringify({ sessions: { installHooks: false }, sources, playbooks, projects: { acme: { name: 'ACME', managedBy: { id: deskId, address: 'https://desk.example.ts.net' } } } }));

    const laptop = await createServerApp({ notifier, contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: laptopHome.home, log: () => {}, deps: { exec: noCli, makeSource: () => ({ source: source(false) }) }, linkPost: servePost(() => http.port) });

    closers.push(() => laptop.close());
    await toggleSource(laptop, { name: 'github', enabled: true });

    const laptopId = laptop.store.environment.get()!.id;
    const code = (await routeOf(desk, LINK_CODE.path)({})) as { status: number; body: { code: string } };

    expect((await routeOf(laptop, LINK_PAIR_WITH.path)({ project: 'acme', code: code.body.code })).status).toBe(200);

    // The page sends the laptop the desk row's ticket with the playbook chosen; the laptop makes its work item and tells the desk.
    const start = { opId: 'r-1', project: 'acme', source: 'github', kind: 'github', sourceKey: '7', url: URL7, shown: 'dev:develop', playbook: 'dev:develop', guidance: 'Mind the cache' };
    const started = await routeOf(laptop, START_TICKET.path)({ pageKey: laptop.page!.opened(false, false, 'sign-in-a'), ...start });

    expect(started).toMatchObject({ status: 200, body: { workItemId: expect.any(Number) } });

    const laptopItem = (started.body as { workItemId: number }).workItemId;

    expect(laptop.store.work.workItem(laptopItem)).toMatchObject({ status: 'queued', playbook: 'dev:develop', guidance: 'Mind the cache' });
    await until(() => (desk.store.work.workItem(deskItem.id) === null ? true : null));
    expect(desk.store.link.ticketWork(ticketId)).toBe(laptopId);

    // The answer was lost: the page sends the same request again, from a reloaded page of the same sign-in, and gets the same work item.
    expect(await routeOf(laptop, START_TICKET.path)({ pageKey: laptop.page!.opened(false, false, 'sign-in-a'), ...start })).toEqual(started);
    expect(laptop.store.work.workItemsForTicket(laptop.store.work.findTicket('github', '7')!.id).map((one) => one.id)).toEqual([laptopItem]);

    // The ticket leaves and returns to the desk, auto-start now on: its playbook would start by itself, but the ticket was last worked on the laptop.
    expect(await routeOf(desk, AUTO_START_SET.path)({ enabled: true })).toEqual({ status: 200, body: { done: true } });
    await until(() => ((desk.services.snapshot() as Snapshot).autoStart ? true : null));
    assigned.on = false;
    await desk.services.sources.poll('github');
    await until(() => (desk.store.work.ticket(ticketId)?.assigned === false ? true : null));
    assigned.on = true;
    assigned.key = 'I:B';
    await desk.services.sources.poll('github');

    const held = await until(() => desk.store.work.workItemsForTicket(ticketId).find((one) => one.status === 'unstarted') ?? null);

    expect(held).toMatchObject({ playbook: 'dev:develop', error: expect.stringMatching(/^Would have started automatically; the ticket was last worked in laptop/) });
  });

  it("relays a pairing code from the desk for a device of the laptop's page, which the page redeems for an ordinary sign-in that keeps where it came from", async () => {
    // The desk is on Tailscale, so it serves another environment's page, and gives pairing codes to environments paired with it.
    const tailscale: Exec = async (file, args, options) =>
      file.endsWith('tailscale') && args.join(' ') === 'status --json'
        ? { code: 0, stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'desk.example.ts.net.', UserID: 1, TailscaleIPs: ['100.64.0.1'] }, User: { '1': { LoginName: 'alex@example.com' } } }), stderr: '', missing: false, timedOut: false }
        : withWhois(file, args, options);

    writeSettings({ sessions: { installHooks: false }, web: { tailscale: true, autoPair: true, allowedLogins: ['alex@example.com'] } });

    const desk = await createServerApp({ notifier, contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: tailscale } });

    closers.push(() => desk.close());

    const http = await listenHttp({ identity: { server: 'volant', protocol: 1, version: 't', pid: 1 }, onShutdown: () => {}, routes: desk.routes, page: desk.page!, conversation: desk.conversation!, windowClosed: desk.windowClosed! });

    closers.push(() => http.close());
    await until(() => desk.page!.remote!().machine ?? null);

    const deskId = desk.store.environment.get()!.id;
    const laptopHome = tempHome();

    closers.push(() => laptopHome.remove());
    mkdirSync(join(laptopHome.home, '.volant'), { recursive: true });
    migrated.write(join(laptopHome.home, '.volant', 'volant.db'));
    writeFileSync(join(laptopHome.home, '.volant', 'settings.json'), JSON.stringify({ sessions: { installHooks: false } }));

    const laptop = await createServerApp({ notifier, contributions: { harnesses: BUILT_IN_HARNESSES, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: laptopHome.home, log: () => {}, deps: { exec: noCli }, linkPost: servePost(() => http.port) });

    closers.push(() => laptop.close());

    const laptopId = laptop.store.environment.get()!.id;

    // The laptop pairs with the desk by its address, outside any project.
    const code = (await routeOf(desk, LINK_CODE.path)({})) as { status: number; body: { code: string; projects: string[] } };

    expect(code).toMatchObject({ status: 200, body: { projects: [] } });
    expect(await routeOf(laptop, LINK_PAIR_AT.path)({ address: 'desk.example.ts.net', code: code.body.code })).toMatchObject({ status: 200, body: { paired: [{ environment: deskId, address: 'https://desk.example.ts.net', projects: [] }] } });

    // A phone signed in to the laptop's page asks the laptop for a code from the desk.
    const at = { host: 'laptop.example.ts.net', login: 'alex@example.com', origin: 'https://laptop.example.ts.net' } as const;
    const phone = laptop.page!.access.exchangeCode(laptop.page!.access.pair('laptop.example.ts.net').code, undefined, at, 'Android · Chrome')!;
    const phoneHash = createHash('sha256').update(phone).digest('hex');
    const pageKey = laptop.page!.opened(false, true, phoneHash);
    const relayed = async (): Promise<string> => {
      const answer = await routeOf(laptop, PAGE_PAIR_CODE.path)({ pageKey, environment: deskId });

      expect(answer).toMatchObject({ status: 200 });
      return (answer.body as { code: string }).code;
    };

    // The page redeems it at the desk, as the Environments dialog's Add does.
    const pairPage = (body: unknown, cookie?: string) =>
      new Promise<{ status: number; cookie: string; body: { error?: string } }>((resolve, reject) => {
        const outgoing = request(
          {
            host: '127.0.0.1',
            port: http.port,
            method: 'POST',
            path: '/v1/page/pair-page',
            headers: { Host: 'desk.example.ts.net', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '100.64.0.7', 'X-Forwarded-Host': 'desk.example.ts.net', 'Tailscale-User-Login': 'alex@example.com', Origin: 'https://laptop.example.ts.net', 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Linux; Android 15) Chrome/141.0 Mobile Safari/537.36', ...(cookie === undefined ? {} : { Cookie: cookie }) },
          },
          (response) => {
            let text = '';

            response.setEncoding('utf8');
            response.on('data', (chunk: string) => (text += chunk));
            response.on('end', () => resolve({ status: response.statusCode ?? 0, cookie: String(response.headers['set-cookie'] ?? '').split(';')[0]!, body: JSON.parse(text) as { error?: string } }));
          },
        );

        outgoing.on('error', reject);
        outgoing.end(JSON.stringify(body));
      });
    const paired = await pairPage({ code: await relayed() });

    expect(paired.status).toBe(200);
    expect(paired.cookie).toMatch(/^vc_page_[0-9a-f]{16}=[0-9a-f]{64}$/);

    const signIn = createHash('sha256').update(paired.cookie.split('=')[1]!).digest('hex');

    expect(desk.store.access.pageSession(signIn)).toMatchObject({ label: 'Android · Chrome', pageOrigin: 'https://laptop.example.ts.net', via: { environment: laptopId, device: phoneHash.slice(0, 8) }, enabled: true });

    // The desk's Devices names the laptop for it, and its On switch there is read-only.
    const devices = deviceRoutes({ access: desk.page!.access, signInOf: () => null, endSignIn: () => {}, relayedBy: desk.page!.relayedBy! });
    const enable = devices.find((one) => one.route.path === DEVICE_ENABLE.path)!;

    expect(await enable.answer({ id: signIn.slice(0, 8), enabled: false }, { key: 'k', remote: false })).toEqual({ status: 409, body: { error: "Turned on or off in laptop's Devices list, checked every hour." } });

    // Turned off, as the laptop's Devices list says at the next check: a relayed code does not replace it, a code from Pair a device does.
    desk.page!.access.enable(signIn, false);

    const refused = await pairPage({ code: await relayed() }, paired.cookie);

    expect([refused.status, refused.body.error]).toEqual([403, 'This device is turned off on desk.']);
    expect(desk.store.access.pageSession(signIn)?.enabled).toBe(false);
    expect((await pairPage({ code: desk.page!.access.pair('desk.example.ts.net').code }, paired.cookie)).status).toBe(200);
    expect(desk.store.access.pageSession(signIn)).toBeNull();
  });
});
