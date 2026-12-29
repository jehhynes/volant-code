import { render } from 'preact';
import { act } from 'preact/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { otherEnvironment } from '../../connection/environment.js';
import type { ConnectionView } from '../../connection/connectionView.js';
import type { PageEnvironments } from '../../connection/environments.js';
import { Store } from '../../shell/store.js';
import { OWN } from '../../test/pageKeys.js';
import type { EnvironmentsDialog, Relay, Unreached } from '../environmentsDialog.js';
import type { ProjectNotice } from '../listSlice.js';
import { HiddenWork, pageNotices } from '../pageNotices.js';

const view = (patch: Partial<ConnectionView>): ConnectionView => ({ state: 'live', since: 0, lastLiveAt: 0, nextAt: null, update: null, outdated: null, local: null, ...patch });
const LAPTOP = 'https://laptop.example.ts.net';
const DESK = 'https://desk.example.ts.net';

/** The page's environments, each in the state the test sets, the relays and the list the notices read, and the actions they call. */
function fixture() {
  const states: Record<string, ConnectionView> = { [OWN.address]: view({}), [LAPTOP]: view({ state: 'offline' }), [DESK]: view({ state: 'connecting' }) };
  const local = { on: true };
  const clients = [OWN, otherEnvironment(LAPTOP, 'id-l'), otherEnvironment(DESK, 'id-d')].map((environment) => ({ environment, link: { view: () => states[environment.address]!, local: () => local.on, icon: () => 'laptop' as const } }));
  const relays: Record<string, Relay> = {};
  let unreached: Unreached = { names: [], page: null };
  let projects: ProjectNotice[] = [];
  let hidden: string[] = [LAPTOP, DESK];
  let now = 1_000;
  const dialog = {
    get: () => ({ relays }),
    listed: () => false,
    unreached: { get: () => unreached, subscribe: () => () => {} },
    open: vi.fn(),
    openTailnet: vi.fn(async () => {}),
  } as unknown as Pick<EnvironmentsDialog, 'get' | 'listed' | 'unreached' | 'open' | 'openTailnet'>;
  const settings = { open: vi.fn() };
  const notices = pageNotices(new Store(), {
    environments: { all: () => clients } as unknown as Pick<PageEnvironments, 'all'>,
    dialog,
    list: { projectNotices: () => projects, hiddenEnvironments: () => hidden },
    settings,
    now: () => now,
  });

  return {
    notices,
    dialog,
    settings,
    states,
    relays,
    local,
    setUnreached: (next: Unreached) => void (unreached = next),
    setProjects: (next: ProjectNotice[]) => void (projects = next),
    setHidden: (next: string[]) => void (hidden = next),
    tick: (ms: number) => void (now += ms),
  };
}

describe("the page's own notices", () => {
  it('lists each added environment that is not reached and not still connecting or pairing, with Open "Your environments", keeping when it first showed', () => {
    const one = fixture();
    const shown = () => one.notices.notices().map(({ id, text, at, machine, action }) => [id, text, at, machine?.name ?? null, action?.label ?? null]);

    expect(shown()).toEqual([[`environment:${LAPTOP}`, "laptop's work items are not shown. Not reachable. Check that the computer is on and that Volant Code runs on the computer.", 1_000, 'laptop', 'Open "Your environments"']]);
    // Unrelated updates keep its time; once it clears and comes back, it counts from its return.
    one.tick(5_000);
    expect(shown()[0]![2]).toBe(1_000);
    one.states[LAPTOP] = view({});
    expect(shown()).toEqual([]);
    one.states[LAPTOP] = view({ state: 'incompatible', outdated: 'page' });
    expect(shown()).toEqual([[`environment:${LAPTOP}`, "laptop's work items are not shown. Newer version. That environment runs a newer version of Volant Code. Update Volant Code on the computer that serves this page.", 6_000, 'laptop', 'Open "Your environments"']]);

    // Pairing through the page's own environment is no notice; its refusal, auto pairing off there included, is one, saying why.
    one.relays[LAPTOP] = { asking: true };
    expect(shown()).toEqual([]);
    one.relays[LAPTOP] = { error: 'Auto pairing is off on laptop.', off: true };
    expect(shown()[0]![1]).toBe("laptop's work items are not shown. Auto pairing is off on laptop.");

    one.notices.act({ kind: 'environments', label: 'Open "Your environments"' });
    expect(one.dialog.open).toHaveBeenCalled();
  });

  it('lists the 127.0.0.1 page\'s paired environments first, with Open while its own environment has a tailnet name', () => {
    const one = fixture();

    one.states[LAPTOP] = view({});
    one.setUnreached({ names: ['liberty', 'desk'], page: 'https://pc.example.ts.net/page/' });
    expect(one.notices.notices().map(({ id, text, action }) => [id, text, action])).toEqual([['unreached', `liberty and desk are not reachable from this page at ${OWN.address}, so their work items are not shown. Open https://pc.example.ts.net/page/ to see the work items.`, { kind: 'tailnet', label: 'Open' }]]);
    one.notices.act({ kind: 'tailnet', label: 'Open' });
    expect(one.dialog.openTailnet).toHaveBeenCalled();

    one.setUnreached({ names: ['liberty'], page: null });
    expect(one.notices.notices().map(({ text, action }) => [text, action])).toEqual([[`liberty is not reachable from this page at ${OWN.address}, so its work items are not shown. This computer's page has no tailnet name now. Check that Tailscale runs on this computer and is on in Settings › Devices, then reload this page.`, null]]);
  });

  it("lists the checked projects' manager notices, with this computer's Settings only where its definition is one to change", () => {
    const one = fixture();

    one.states[LAPTOP] = view({});
    one.setProjects([{ key: 'acme', name: 'ACME', managedTwice: true, managerLeftOut: ['laptop'], unmanaged: false, managers: ['This computer', 'laptop'], unreachedManagers: [], ownDeclares: true }, { key: 'contoso', name: 'CONTOSO', managedTwice: false, managerLeftOut: [], unmanaged: true, managers: [], unreachedManagers: ['desk', 'laptop'], ownDeclares: true }]);
    expect(one.notices.notices().map(({ text }) => text).filter((text) => text.includes('more than one managing environment') || text.includes('managing environments,') || text.startsWith('CONTOSO'))).toEqual([
      'ACME has more than one managing environment set: This computer and laptop. Choose one managing environment on ACME\'s "General" page in Settings.',
      "CONTOSO's managing environments, desk and laptop, are not reachable, so the project's sources cannot be changed now.",
    ]);
    expect(one.notices.notices().map(({ id, action }) => [id, action?.kind ?? null])).toEqual([
      ['project:acme:managers', 'project-settings'],
      // The laptop leaves it out, which the choice in this computer's Settings sets there too.
      ['project:acme:left-out', 'project-settings'],
      ['project:contoso:unmanaged', 'environments'],
    ]);
    one.notices.act({ kind: 'project-settings', label: 'Open project settings', project: 'acme' });
    expect(one.settings.open).toHaveBeenCalledWith('project:acme');

    // A paired device's page has no Settings to change this computer's definition.
    one.local.on = false;
    expect(one.notices.notices().map(({ action }) => action?.kind ?? null)).toEqual([null, null, 'environments']);
    one.local.on = true;
    one.setProjects([{ key: 'acme', name: 'ACME', managedTwice: false, managerLeftOut: ['This computer'], unmanaged: false, managers: [], unreachedManagers: [], ownDeclares: true }]);
    expect(one.notices.notices().map(({ action }) => action?.kind ?? null)).toEqual(['project-settings']);
  });
});

describe("the list's line", () => {
  it('names the hidden environments with a notice, with Why?, then those still connecting or pairing; none while nothing is hidden', () => {
    const one = fixture();
    const host = document.body.appendChild(document.createElement('div'));
    const draw = () => act(() => render(<HiddenWork notices={one.notices} unreached={one.dialog.unreached} />, host));

    draw();
    expect(host.querySelector('.hidden-work')?.textContent).toBe('Work items from laptop are not shown. Why? Connecting to desk…');
    act(() => host.querySelector<HTMLElement>('[data-action="hidden-work-why"]')!.click());
    expect(one.notices.asked.get()).toEqual({ asked: 1, focus: `environment:${LAPTOP}` });

    one.relays[DESK] = { asking: true };
    one.states[LAPTOP] = view({ state: 'reconnecting' });
    draw();
    expect([host.querySelector('.hidden-work')?.textContent, host.querySelector('[data-action="hidden-work-why"]')]).toEqual(['Connecting to laptop… Pairing with desk…', null]);

    // The 127.0.0.1 page's paired environments come first.
    one.setHidden([]);
    one.setUnreached({ names: ['liberty'], page: null });
    draw();
    expect(host.querySelector('.hidden-work')?.textContent).toBe('Work items from liberty are not shown. Why?');
    one.setUnreached({ names: [], page: null });
    draw();
    expect(host.querySelector('.hidden-work')).toBeNull();
    render(null, host);
    host.remove();
  });
});
