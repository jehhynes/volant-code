import { render } from 'preact';
import { act } from 'preact/test-utils';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { PROTOCOL } from '@volant/shared/routes/pageRoutes';
import { ENVIRONMENTS_KEY } from '../../connection/deviceEnvironments.js';
import { environmentName, otherEnvironment, ownEnvironment } from '../../connection/environment.js';
import type { Environment } from '../../connection/environment.js';
import type { ConnectionView } from '../../connection/connectionView.js';
import type { PageEnvironments } from '../../connection/environments.js';
import { Store } from '../../shell/store.js';
import { OWN } from '../../test/pageKeys.js';
import { headerDialog } from '../headerDialog.js';
import { environmentsDialog, EnvironmentsDialogView, environmentState } from '../environmentsDialog.js';
import type { Camera } from '../qrScan.js';

const view = (patch: Partial<ConnectionView>): ConnectionView => ({ state: 'live', since: 0, lastLiveAt: 0, nextAt: null, update: null, outdated: null, local: null, ...patch });

/** One environment's connection as the dialog reads it, which a test changes. */
interface FakeLink {
  view: () => ConnectionView;
  state: () => ConnectionView['state'];
  id: () => string | null;
  build: () => string | null;
  icon: () => 'laptop';
  capabilities: () => readonly string[];
  retryNow: ReturnType<typeof vi.fn<() => void>>;
  shown: ConnectionView;
  caps: string[];
}

const fakeLink = (environment: Environment, patch: Partial<ConnectionView> = {}): FakeLink => {
  const link: FakeLink = {
    shown: view(patch),
    caps: [...PROTOCOL.capabilities],
    view: () => link.shown,
    state: () => link.shown.state,
    id: () => environment.id,
    icon: () => 'laptop',
    build: () => (environment.own ? '1.2.0' : 'Built from source · 38f952d2c'),
    capabilities: () => link.caps,
    retryNow: vi.fn<() => void>(),
  };

  return link;
};

/**
 * The page's environments as the dialog reads them: the own one and those added, each live; `own` is the page's own environment, whose
 * `PAGE_PAIR_CODE` answers `relayed`.
 */
function environmentsOf(own: Environment = OWN, relayed: () => unknown = () => ({ failed: { status: 409, body: { error: 'No.' } } })) {
  const clients: Array<{ environment: Environment; link: FakeLink }> = [{ environment: own, link: fakeLink(own) }];
  const listeners = new Set<() => void>();
  const changed = (): void => listeners.forEach((listener) => listener());
  const environments = {
    clients,
    changed,
    own: { environment: own, get link() { return clients[0]!.link; }, callRoute: vi.fn(async (_route: unknown, _input: unknown) => relayed()) },
    all: () => [...clients],
    of: (address: string) => clients.find((one) => one.environment.address === address) ?? null,
    byId: (id: string) => clients.find((one) => one.environment.id === id) ?? null,
    add: vi.fn((environment: Environment) => {
      const client = { environment, link: fakeLink(environment) };

      clients.push(client);
      changed();
      return client;
    }),
    remove: vi.fn((address: string) => {
      const at = clients.findIndex((one) => one.environment.address === address);

      if (at !== -1) {
        clients.splice(at, 1);
        changed();
      }
    }),
    subscribe: (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener)),
  };

  return environments as typeof environments & PageEnvironments;
}

/** A camera that the page finds or not, and whose picture shows whatever QR code the test reads, or fails to start with `refusal`. */
function fakeCamera(present: boolean, refusal: unknown = null) {
  const camera: { present: () => Promise<boolean>; stop: ReturnType<typeof vi.fn<() => void>>; read: (text: string) => void; start: ReturnType<typeof vi.fn<Camera['start']>> } = {
    present: vi.fn(async () => present),
    stop: vi.fn<() => void>(),
    read: (text: string): void => void text,
    start: vi.fn<Camera['start']>(async (_video, read) => {
      if (refusal !== null) {
        throw refusal;
      }

      camera.read = read;
      return camera.stop;
    }),
  };

  return camera;
}

/** The page at this computer's tailnet name, which adds environments; the 127.0.0.1 page does not. */
const TAILNET_OWN = ownEnvironment({ origin: 'https://pc.example.ts.net', hostname: 'pc.example.ts.net' });

function build(answer: { status: number; body: unknown }, camera: Camera = fakeCamera(false), environments = environmentsOf(), extra: Pick<Parameters<typeof environmentsDialog>[1], 'openTab' | 'refused'> = {}) {
  const store = new Store();
  const kept = new Map<string, string>();
  const storage = { read: (key: string) => kept.get(key) ?? null, write: (key: string, value: string) => void kept.set(key, value) };
  const posted: string[] = [];
  const fetch = (async (url: string) => (posted.push(url), new Response(JSON.stringify(answer.body), { status: answer.status }))) as typeof globalThis.fetch;
  const dialogs = headerDialog(store);
  const dialog = environmentsDialog(store, { environments, storage, requests: { fetch, setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>) }, dialogs, camera, ...extra });

  return { dialog, dialogs, environments, kept, posted };
}

describe('the Your environments dialog', () => {
  it('adds an environment by its address and a pairing code, keeps it on the device, and removes it', async () => {
    const { dialog, dialogs, environments, kept, posted } = build({ status: 200, body: { environment: 'id-1', protocol: PROTOCOL } });

    dialog.open();
    expect(dialogs.shown()).toBe('environments');
    dialog.type('address', 'laptop.example.ts.net');
    dialog.type('code', 'ABCD-EFGH');
    await dialog.add();
    expect(posted).toEqual(['https://laptop.example.ts.net/v1/page/pair-page']);
    expect(environments.add).toHaveBeenCalledWith(otherEnvironment('https://laptop.example.ts.net', 'id-1'));
    expect(JSON.parse(kept.get(ENVIRONMENTS_KEY)!)).toEqual([{ address: 'https://laptop.example.ts.net', id: 'id-1' }]);
    expect(dialog.get()).toMatchObject({ address: '', code: '', error: null });

    // The same address again is refused before any request.
    dialog.type('address', 'https://laptop.example.ts.net');
    dialog.type('code', 'X');
    await dialog.add();
    expect([posted.length, dialog.get().error]).toEqual([1, 'This page already reaches https://laptop.example.ts.net.']);

    // Another address of an environment the page reaches is refused once it answers with that environment's ID.
    dialog.type('address', 'https://laptop-2.example.ts.net');
    dialog.type('code', 'Y');
    await dialog.add();
    expect([environments.add.mock.calls.length, dialog.get().error]).toEqual([1, 'https://laptop-2.example.ts.net is the same environment as https://laptop.example.ts.net, which this page already reaches.']);

    dialog.remove('https://laptop.example.ts.net');
    expect(JSON.parse(kept.get(ENVIRONMENTS_KEY)!)).toEqual([]);
  });

  it("says why an environment was not added, a wrong address before asking, and draws each environment's state", async () => {
    const { dialog } = build({ status: 403, body: { error: 'That code is wrong or has expired.' } });
    const host = document.body.appendChild(document.createElement('div'));

    dialog.showForm();
    dialog.type('address', 'http://laptop.example.ts.net');
    dialog.type('code', 'X');
    await dialog.add();
    expect(dialog.get().error).toBe("Type the environment's page address, such as https://laptop.example.ts.net.");
    dialog.type('address', 'laptop.example.ts.net');
    await dialog.add();
    const draw = () => render(<EnvironmentsDialogView dialog={dialog} environments={environmentsOf(TAILNET_OWN)} />, host);

    draw();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('That code is wrong or has expired.');
    dialog.back();
    draw();
    expect([...host.querySelectorAll(`[data-environment="${TAILNET_OWN.address}"] > span`)].map((one) => one.textContent)).toEqual(['pcthis page', 'Connected', '1.2.0', 'pc.example.ts.net']);
    expect(host.querySelector('[data-action="environment-remove"]')).toBeNull();
    render(null, host);
    host.remove();
  });

  it('names the build of each connected environment, and none for one not connected or an older server', () => {
    const { dialog } = build({ status: 200, body: {} });
    const environments = environmentsOf(TAILNET_OWN);
    const host = document.body.appendChild(document.createElement('div'));
    const states = () => [...host.querySelectorAll('.environment')].map((one) => [one.querySelector('.environment-state')?.textContent, one.querySelector('.environment-detail')?.textContent]);

    environments.add(otherEnvironment('https://laptop.example.ts.net', 'id-1'));
    render(<EnvironmentsDialogView dialog={dialog} environments={environments} />, host);
    expect(states()).toEqual([['Connected', '1.2.0'], ['Connected', 'Built from source · 38f952d2c']]);

    environments.clients[0]!.link.build = () => null;
    environments.clients[1]!.link.shown = view({ state: 'offline' });
    render(<EnvironmentsDialogView dialog={dialog} environments={environments} />, host);
    expect(states()).toEqual([['Connected', undefined], ['Not reachable', 'Check that the computer is on and that Volant Code runs on the computer.']]);
    render(null, host);
    host.remove();
  });

  it('signs in again to an environment it is signed out of, with its address filled in, and keeps the environment', async () => {
    const LAPTOP = 'https://laptop.example.ts.net';
    const { dialog, environments, posted } = build({ status: 200, body: { environment: 'id-1', protocol: PROTOCOL } }, fakeCamera(false), environmentsOf(TAILNET_OWN));
    const host = document.body.appendChild(document.createElement('div'));
    const draw = () => act(() => render(<EnvironmentsDialogView dialog={dialog} environments={environments} />, host));
    const buttons = () => [...host.querySelectorAll('.environment-actions button')].map((one) => one.textContent);

    environments.add(otherEnvironment(LAPTOP, 'id-1'));
    environments.add.mockClear();
    const link = environments.clients[1]!.link;

    dialog.open();
    draw();
    expect(buttons()).toEqual(['Remove']);
    // Turned off on that computer, a new code does not help.
    link.shown = view({ state: 'signedOut', deviceOff: true });
    draw();
    expect(buttons()).toEqual(['Remove']);
    link.shown = view({ state: 'signedOut' });
    draw();
    expect(buttons()).toEqual(['Sign in…', 'Remove']);

    act(() => host.querySelector<HTMLElement>('[data-action="environment-sign-in"]')!.click());
    draw();
    expect([host.querySelector('.dialog-title')?.textContent, host.querySelector<HTMLInputElement>('[data-field="environment-address"]')?.value, (document.activeElement as HTMLElement).dataset['field']]).toEqual(['Sign in to laptop', LAPTOP, 'environment-code']);
    // Another computer's code adds nothing in its place.
    await dialog.scanned(`https://other.example.ts.net/page?t=${'a'.repeat(64)}&c=KX4P-9TQM`);
    draw();
    expect([posted, host.querySelector('[role="alert"]')?.textContent, host.querySelector<HTMLInputElement>('[data-field="environment-address"]')!.value, host.querySelector<HTMLInputElement>('[data-field="environment-address"]')!.disabled]).toEqual([[], 'This QR code is from https://other.example.ts.net. Scan the QR code in "Pair a device" on laptop.', LAPTOP, true]);
    dialog.type('code', 'ABCD-EFGH');
    await dialog.add();
    draw();
    expect([posted, link.retryNow.mock.calls.length, environments.add.mock.calls.length, host.querySelector('.dialog-title')?.textContent]).toEqual([[`${LAPTOP}/v1/page/pair-page`], 1, 0, 'Your environments']);
    render(null, host);
    host.remove();
  });

  it('shows the form that adds an environment only after Add an environment…, and goes back to the list on Back, Escape or opening again', () => {
    const { dialog, environments } = build({ status: 200, body: {} }, fakeCamera(false), environmentsOf(TAILNET_OWN));
    const host = document.body.appendChild(document.createElement('div'));
    const draw = () => act(() => render(<EnvironmentsDialogView dialog={dialog} environments={environments} />, host));
    const address = () => host.querySelector('[data-field="environment-address"]');
    const add = () => host.querySelector('[data-action="environment-add"]');
    const show = () => host.querySelector<HTMLElement>('[data-action="environment-show-form"]');

    dialog.open();
    draw();
    expect([address(), add(), document.activeElement === show()]).toEqual([null, null, true]);
    act(() => show()!.click());
    draw();
    expect([show(), add() !== null, document.activeElement === address()]).toEqual([null, true, true]);
    act(() => void address()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    draw();
    expect([address(), show() !== null]).toEqual([null, true]);
    act(() => show()!.click());
    draw();
    act(() => host.querySelector<HTMLElement>('[data-action="environment-back"]')!.click());
    draw();
    expect([address(), show() !== null]).toEqual([null, true]);
    act(() => show()!.click());
    draw();
    dialog.close();
    dialog.open();
    draw();
    expect([address(), show() !== null]).toEqual([null, true]);
    render(null, host);
    host.remove();
  });

  it('says the 127.0.0.1 page adds no environment, in place of the form', () => {
    const { dialog } = build({ status: 200, body: {} });
    const host = document.body.appendChild(document.createElement('div'));

    render(<EnvironmentsDialogView dialog={dialog} environments={environmentsOf()} />, host);
    expect([
      host.querySelector('.dialog-detail')?.textContent,
      host.querySelector('[data-field="environment-address"]'),
      host.querySelector('[data-action="environment-add"]'),
    ]).toEqual([`At ${OWN.address}, this page reaches only this computer's environment. To add another environment, open this page at this computer's tailnet name.`, null, null]);
    render(null, host);
    host.remove();
  });

  it("opens this computer's tailnet page from the 127.0.0.1 page with nothing paired, and says why it does not open", async () => {
    const tab = { location: { href: '' }, close: vi.fn(), opener: null };
    let answer: unknown = { failed: { status: 409, body: { error: 'Run tailscale serve --bg 47616' } } };
    const environments = environmentsOf(OWN, () => answer);
    const refused = vi.fn<(text: string) => void>();
    const { dialog } = build({ status: 200, body: {} }, fakeCamera(false), environments, { openTab: () => tab as unknown as Window, refused });
    const host = document.body.appendChild(document.createElement('div'));
    const button = () => host.querySelector<HTMLButtonElement>('[data-action="environment-open-tailnet"]');

    dialog.paired([], null);
    render(<EnvironmentsDialogView dialog={dialog} environments={environments} />, host);
    expect(button()).toBeNull();

    dialog.paired([], 'https://pc.example.ts.net');
    render(<EnvironmentsDialogView dialog={dialog} environments={environments} />, host);
    button()!.click();
    await vi.waitFor(() => expect(refused).toHaveBeenCalledWith('Run tailscale serve --bg 47616'));

    // Once it is served, the same button opens it.
    answer = { value: { url: 'https://pc.example.ts.net/page?t=abc' } };
    button()!.click();
    await vi.waitFor(() => expect(tab.location.href).toBe('https://pc.example.ts.net/page?t=abc'));
    render(null, host);
    host.remove();
  });

  describe('Scan QR code…', () => {
    const LINK = `https://laptop.example.ts.net/page?t=${'a'.repeat(64)}&c=KX4P-9TQM`;

    /** The dialog drawn in a page, drawn again by `draw` after each step. */
    async function shown(answer: { status: number; body: unknown }, camera: ReturnType<typeof fakeCamera>) {
      const built = build(answer, camera, environmentsOf(TAILNET_OWN));
      const host = document.body.appendChild(document.createElement('div'));
      const draw = (): void => void act(() => render(<EnvironmentsDialogView dialog={built.dialog} environments={built.environments} />, host));
      // The camera starts once its promise settles, after the press.
      const press = async (selector: string): Promise<void> => {
        act(() => host.querySelector<HTMLElement>(selector)!.click());
        await act(() => new Promise((settled) => setTimeout(settled, 0)));
        draw();
      };

      built.dialog.open();
      built.dialog.showForm();
      await vi.waitFor(() => expect(camera.present).toHaveBeenCalled());
      await Promise.resolve();
      draw();
      onTestFinished(() => {
        render(null, host);
        host.remove();
      });
      return { ...built, host, draw, press, buttons: () => [...host.querySelectorAll('.dialog-foot button')].map((one) => one.textContent) };
    }

    it("shows only where the page finds a camera, the Address field's help saying how to add one either way", async () => {
      const { host } = await shown({ status: 200, body: {} }, fakeCamera(false));

      expect([host.querySelector('[data-action="environment-scan"]'), host.querySelector('.settings-help-popover')?.textContent]).toEqual([null, "On that computer, select \"Pair a device…\" in Settings › Devices. Then type the address and code here."]);

      const found = await shown({ status: 200, body: {} }, fakeCamera(true));

      expect([found.host.querySelector('[data-action="environment-scan"]')!.textContent, found.host.querySelector('.settings-help-popover')?.textContent]).toEqual(['Scan QR code…', "On that computer, select \"Pair a device…\" in Settings › Devices. Then scan the QR code, or type the address and code here."]);
    });

    it('shows the camera in place of the form until Cancel, Escape or the backdrop, each of which stops it', async () => {
      const camera = fakeCamera(true);
      const { host, dialogs, draw, press, buttons } = await shown({ status: 200, body: {} }, camera);

      await press('[data-action="environment-scan"]');
      expect(camera.start).toHaveBeenCalledWith(host.querySelector('.scan-view video'), expect.any(Function));
      expect([host.querySelector('.scan-help')?.textContent, host.querySelector('[data-field="environment-address"]'), buttons()]).toEqual(['Scan the QR code in "Pair a device".', null, ['Cancel']]);
      await press('[data-action="environment-scan-cancel"]');
      expect([camera.stop.mock.calls.length, host.querySelector('.scan-view'), buttons()]).toEqual([1, null, ['Back', 'Add']]);

      await press('[data-action="environment-scan"]');
      act(() => void host.querySelector('.scan-view')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      draw();
      expect([camera.stop.mock.calls.length, host.querySelector('.scan-view'), dialogs.shown()]).toEqual([2, null, 'environments']);

      await press('[data-action="environment-scan"]');
      await press('.dialog-backdrop');
      expect([camera.stop.mock.calls.length, host.querySelector('.scan-view'), dialogs.shown()]).toEqual([3, null, 'environments']);

      // The dialog closing while scanning stops it too.
      await press('[data-action="environment-scan"]');
      act(() => render(null, host));
      expect(camera.stop).toHaveBeenCalledTimes(4);
    });

    it('adds the environment a pairing QR code names at once, and refuses any other code', async () => {
      const camera = fakeCamera(true);
      const { host, environments, posted, draw, press } = await shown({ status: 200, body: { environment: 'id-1', protocol: PROTOCOL } }, camera);
      const field = (name: string) => host.querySelector<HTMLInputElement>(`[data-field="environment-${name}"]`)!;

      await press('[data-action="environment-scan"]');
      act(() => camera.read('https://example.com/menu'));
      draw();
      expect([camera.stop.mock.calls.length, host.querySelector('[role="alert"]')?.textContent, posted]).toEqual([1, 'This QR code is not a pairing code from Volant Code. Scan the QR code in "Pair a device".', []]);

      await press('[data-action="environment-scan"]');
      act(() => camera.read(LINK));
      draw();
      // The camera stops, the fields fill, and pairing starts as after Add.
      expect([camera.stop.mock.calls.length, field('address').value, field('code').value, field('address').disabled, host.querySelector('[role="status"]')?.textContent]).toEqual([2, 'https://laptop.example.ts.net', 'KX4P-9TQM', true, 'Read the QR code. Adding https://laptop.example.ts.net…']);
      await vi.waitFor(() => expect(environments.add).toHaveBeenCalledWith(otherEnvironment('https://laptop.example.ts.net', 'id-1')));
      draw();
      // Added: the list shows it, and the form is behind its button again, empty.
      expect([posted, field('address'), host.querySelector('[role="status"]'), host.querySelector('[data-environment="https://laptop.example.ts.net"]') !== null]).toEqual([['https://laptop.example.ts.net/v1/page/pair-page'], null, null, true]);
      await press('[data-action="environment-show-form"]');
      expect([field('address').value, field('code').value]).toEqual(['', '']);
    });

    it('keeps the fields read with why pairing failed, and says why the camera did not start', async () => {
      const camera = fakeCamera(true);
      const failing = await shown({ status: 403, body: { error: 'That code is wrong or has expired.' } }, camera);

      await failing.press('[data-action="environment-scan"]');
      act(() => camera.read(LINK));
      await vi.waitFor(() => expect(failing.dialog.get().busy).toBe(false));
      failing.draw();
      expect([failing.host.querySelector<HTMLInputElement>('[data-field="environment-code"]')!.value, failing.host.querySelector('[role="alert"]')?.textContent, failing.buttons()]).toEqual(['KX4P-9TQM', 'That code is wrong or has expired.', ['Back', 'Add']]);

      const refused = await shown({ status: 200, body: {} }, fakeCamera(true, new DOMException('Permission denied', 'NotAllowedError')));

      await refused.press('[data-action="environment-scan"]');
      await vi.waitFor(() => expect(refused.dialog.get().scanning).toBe(false));
      refused.draw();
      expect([refused.host.querySelector('.scan-view'), refused.host.querySelector('[role="alert"]')?.textContent]).toEqual([null, "The browser did not allow the camera. Allow the camera in the browser's settings for this site and scan again, or type the address and code."]);
    });
  });

  it('names what fixes each state, and which computer to update', () => {
    expect([environmentState(view({ state: 'incompatible', outdated: 'environment' })), environmentState(view({ state: 'incompatible', outdated: 'page' })), environmentState(view({ state: 'otherEnvironment' }))]).toEqual([
      { label: 'Older version', tone: 'problem', fix: 'That environment runs an older version of Volant Code. Update Volant Code on that computer.' },
      { label: 'Newer version', tone: 'problem', fix: 'That environment runs a newer version of Volant Code. Update Volant Code on the computer that serves this page.' },
      { label: 'Wrong environment', tone: 'problem', fix: 'Another environment answers at this address. Remove this environment, then add the other environment with a new code.' },
    ]);
  });

  describe('the environments the page\'s own environment lists', () => {
    const DESKTOP = otherEnvironment('https://desktop.example.ts.net');
    const own = { ...DESKTOP, own: true };
    const LAPTOP = 'https://laptop.example.ts.net';

    /** The dialog on the desktop's page, whose own environment relays with `relayed`; the laptop's pairing page answers `answer`. */
    function listing(relayed: () => unknown, answer: { status: number; body: unknown } = { status: 200, body: { environment: 'id-n', protocol: PROTOCOL } }) {
      const environments = environmentsOf(own, relayed);
      const built = build(answer, fakeCamera(false), environments);

      built.dialog.paired([{ id: 'id-n', address: LAPTOP }]);
      return { ...built, environments, laptop: () => environments.of(LAPTOP) as unknown as { link: FakeLink } };
    }

    const signedOut = (link: FakeLink, patch: Partial<ConnectionView> = {}) => {
      link.shown = view({ state: 'signedOut', since: link.shown.since + 1, ...patch });
    };

    it('reaches each one, keeps none on the device, names the environment it is reached through, and stops reaching one the list drops', () => {
      const { dialog, environments, kept } = listing(() => ({ value: { code: 'C' } }));
      const host = document.body.appendChild(document.createElement('div'));

      expect(environments.add).toHaveBeenCalledWith(otherEnvironment(LAPTOP, 'id-n'));
      render(<EnvironmentsDialogView dialog={dialog} environments={environments} />, host);
      expect(host.querySelector(`[data-environment="${LAPTOP}"] .environment-name`)?.textContent).toBe('laptopthrough desktop');
      expect(host.querySelector(`[data-environment="${LAPTOP}"] [data-action="environment-remove"]`)).toBeNull();

      // Listed again, it is not added twice; a device-added environment keeps its place in storage.
      dialog.paired([{ id: 'id-n', address: LAPTOP }]);
      expect(environments.add).toHaveBeenCalledTimes(1);
      dialog.remove('none');
      expect(JSON.parse(kept.get(ENVIRONMENTS_KEY)!)).toEqual([]);

      dialog.paired([]);
      expect(environments.remove).toHaveBeenCalledWith(LAPTOP);
      render(null, host);
      host.remove();
    });

    it('is not listed on the 127.0.0.1 page, which reaches no other environment', () => {
      const environments = environmentsOf();
      const { dialog } = build({ status: 200, body: {} }, fakeCamera(false), environments);

      dialog.paired([{ id: 'id-n', address: LAPTOP }]);
      expect(environments.add).not.toHaveBeenCalled();
    });

    it("keeps on the 127.0.0.1 page the environments it does not reach, and its page at its tailnet name, through opening the dialog, as the last hello says", () => {
      const environments = environmentsOf();
      const { dialog } = build({ status: 200, body: {} }, fakeCamera(false), environments);

      expect(dialog.unreached.get()).toEqual({ names: [], page: null });
      dialog.paired([{ id: 'id-n', address: LAPTOP }], 'https://pc.example.ts.net');
      expect(dialog.unreached.get()).toEqual({ names: ['laptop'], page: 'https://pc.example.ts.net/page/' });
      expect(environments.add).not.toHaveBeenCalled();

      // Opening and closing the dialog keeps them.
      dialog.open();
      dialog.close();
      expect(dialog.unreached.get().names).toEqual(['laptop']);

      // A hello without the tailnet name, or with one that is not a page origin: no page.
      dialog.paired([{ id: 'id-n', address: LAPTOP }, { id: 'id-d', address: 'https://desk.example.ts.net' }], null);
      expect(dialog.unreached.get()).toEqual({ names: ['laptop', 'desk'], page: null });
      dialog.paired([{ id: 'id-n', address: LAPTOP }], 'javascript:alert(1)');
      expect(dialog.unreached.get().page).toBeNull();
      dialog.paired([], 'https://pc.example.ts.net');
      expect(dialog.unreached.get()).toEqual({ names: [], page: 'https://pc.example.ts.net/page/' });
    });

    it("opens the tailnet page in a tab opened on the press, through the one-time link the page's own environment gives", async () => {
      const tab = { location: { href: '' }, close: vi.fn(), opener: {} as unknown };
      let answer: unknown = { value: { url: 'https://pc.example.ts.net/page?t=abc' } };
      const environments = environmentsOf(OWN, () => answer);
      const refused = vi.fn<(text: string) => void>();
      let opened: typeof tab | null = tab;
      const { dialog } = build({ status: 200, body: {} }, fakeCamera(false), environments, { openTab: () => opened as unknown as Window, refused });

      dialog.paired([{ id: 'id-n', address: LAPTOP }], 'https://pc.example.ts.net');
      const first = dialog.openTailnet();
      // A second press while the first waits asks for no second link.
      await dialog.openTailnet();
      await first;
      expect(environments.own.callRoute).toHaveBeenCalledTimes(1);
      expect(environments.own.callRoute).toHaveBeenCalledWith(expect.objectContaining({ path: '/v1/conversation/page-tailnet-link' }), {});
      expect([tab.location.href, tab.opener]).toEqual(['https://pc.example.ts.net/page?t=abc', null]);
      expect(refused).not.toHaveBeenCalled();

      // A link to another origin than the notice names, and a refusal, close the tab and say why.
      answer = { value: { url: 'https://other.example.com/page?t=abc' } };
      await dialog.openTailnet();
      expect(tab.close).toHaveBeenCalledTimes(1);
      expect(refused).toHaveBeenLastCalledWith("This computer's tailnet name changed. Reload this page.");
      answer = { value: { url: 'not a url' } };
      await dialog.openTailnet();
      expect([tab.close.mock.calls.length, refused.mock.lastCall]).toEqual([2, ["This computer's tailnet name changed. Reload this page."]]);
      answer = { failed: { status: 409, body: { error: 'This computer has no tailnet name now.' } } };
      await dialog.openTailnet();
      expect([tab.close.mock.calls.length, refused.mock.lastCall]).toEqual([3, ['This computer has no tailnet name now.']]);
      answer = { failed: { status: 0, body: {} } };
      await dialog.openTailnet();
      expect(refused).toHaveBeenLastCalledWith(`${environmentName(OWN)} did not answer.`);

      // A blocked pop-up asks for nothing.
      opened = null;
      environments.own.callRoute.mockClear();
      await dialog.openTailnet();
      expect([environments.own.callRoute.mock.calls.length, refused.mock.lastCall]).toEqual([0, ['Allow pop-ups for this page, or open https://pc.example.ts.net/page/.']]);
    });

    it('keeps none on the page at a tailnet name, which reaches them', () => {
      const { dialog } = listing(() => ({ value: { code: 'C' } }));

      dialog.paired([{ id: 'id-n', address: LAPTOP }], 'https://desktop.example.ts.net');
      expect(dialog.unreached.get().names).toEqual([]);
    });

    it("asks the page's own environment for a code once per signed-out state, in either order of the pings, and connects again", async () => {
      const { dialog, environments, laptop, posted } = listing(() => ({ value: { code: 'KX4P-9TQM' } }));

      // The own environment does not name auto-pair yet.
      environments.own.link.caps = ['notice'];
      signedOut(laptop().link);
      environments.changed();
      expect(environments.own.callRoute).not.toHaveBeenCalled();
      environments.own.link.caps = [...PROTOCOL.capabilities];
      environments.changed();
      expect(environments.own.callRoute).toHaveBeenCalledWith(expect.objectContaining({ path: '/v1/conversation/page-pair-code' }), { environment: 'id-n' });
      expect(dialog.get().relays[LAPTOP]).toEqual({ asking: true });
      await vi.waitFor(() => expect(laptop().link.retryNow).toHaveBeenCalled());
      expect([posted, dialog.get().relays]).toEqual([[`${LAPTOP}/v1/page/pair-page`], {}]);

      // The same signed-out state asks no more; once live, a new one asks again.
      environments.changed();
      expect(environments.own.callRoute).toHaveBeenCalledTimes(1);
      laptop().link.shown = view({});
      environments.changed();
      signedOut(laptop().link);
      environments.changed();
      expect(environments.own.callRoute).toHaveBeenCalledTimes(2);
    });

    it('asks nothing for a device turned off, an environment without auto-pair, or one the device added itself', () => {
      const { environments, laptop } = listing(() => ({ value: { code: 'C' } }));

      signedOut(laptop().link, { deviceOff: true });
      environments.changed();
      signedOut(laptop().link);
      laptop().link.caps = ['notice'];
      environments.changed();
      expect(environments.own.callRoute).not.toHaveBeenCalled();

      const added = environmentsOf(own, () => ({ value: { code: 'C' } }));

      build({ status: 200, body: {} }, fakeCamera(false), added);
      added.add(otherEnvironment(LAPTOP, 'id-n'));
      signedOut((added.of(LAPTOP) as unknown as { link: FakeLink }).link);
      added.changed();
      expect(added.own.callRoute).not.toHaveBeenCalled();
    });

    it('shows a refusal with Try again, and keeps whether it says auto pairing is off', async () => {
      let answer: unknown = { failed: { status: 409, body: { error: '"Auto pairing" is off on laptop. Pair with a code, or turn on "Auto pairing" in Settings › Devices on laptop.', code: 'auto-pair-off' } } };
      const { dialog, environments, laptop } = listing(() => answer);
      const host = document.body.appendChild(document.createElement('div'));
      const draw = () => render(<EnvironmentsDialogView dialog={dialog} environments={environments} />, host);

      signedOut(laptop().link);
      environments.changed();
      await vi.waitFor(() => expect(dialog.get().relays[LAPTOP]).toMatchObject({ off: true }));
      draw();
      expect(host.querySelector(`[data-environment="${LAPTOP}"] .environment-detail`)?.textContent).toBe('"Auto pairing" is off on laptop. Pair with a code, or turn on "Auto pairing" in Settings › Devices on laptop.');

      answer = { failed: { status: 409, body: { error: 'laptop.example.ts.net could not be reached.' } } };
      host.querySelector<HTMLElement>('[data-action="environment-relay-retry"]')!.click();
      await vi.waitFor(() => expect(dialog.get().relays[LAPTOP]).toMatchObject({ off: false }));
      expect(dialog.get().relays[LAPTOP]).toEqual({ error: 'laptop.example.ts.net could not be reached.', off: false });
      render(null, host);
      host.remove();
    });

    it('sends no code to an address other than the one listed, and asks again once an environment is unlisted and listed again', async () => {
      const environments = environmentsOf(own, () => ({ failed: { status: 409, body: { error: 'Auto pairing is off on laptop.', code: 'auto-pair-off' } } }));
      const { dialog } = build({ status: 200, body: {} }, fakeCamera(false), environments);

      // The device added this environment at another address than the one listed.
      environments.add(otherEnvironment('https://laptop-old.example.ts.net', 'id-n'));
      dialog.paired([{ id: 'id-n', address: LAPTOP }]);
      signedOut((environments.of('https://laptop-old.example.ts.net') as unknown as { link: FakeLink }).link);
      environments.changed();
      expect(environments.own.callRoute).not.toHaveBeenCalled();

      const listed = listing(() => ({ failed: { status: 409, body: { error: 'Auto pairing is off on laptop.', code: 'auto-pair-off' } } }));

      signedOut(listed.laptop().link);
      listed.environments.changed();
      await vi.waitFor(() => expect(listed.dialog.get().relays[LAPTOP]).toMatchObject({ off: true }));
      listed.dialog.paired([]);
      expect(listed.dialog.get().relays).toEqual({});
      listed.dialog.paired([{ id: 'id-n', address: LAPTOP }]);
      signedOut(listed.laptop().link);
      listed.environments.changed();
      expect(listed.environments.own.callRoute).toHaveBeenCalledTimes(2);
    });

    it('pairs a listed environment by a typed code with Add, and keeps it nowhere on the device', async () => {
      const { dialog, laptop, kept, posted } = listing(() => ({ failed: { status: 409, body: { error: 'No.' } } }));

      signedOut(laptop().link);
      dialog.type('address', LAPTOP);
      dialog.type('code', 'ABCD-EFGH');
      await dialog.add();
      expect([posted.at(-1), laptop().link.retryNow.mock.calls.length, dialog.get().error, kept.get(ENVIRONMENTS_KEY)]).toEqual([`${LAPTOP}/v1/page/pair-page`, 1, null, '[]']);
    });
  });
});
