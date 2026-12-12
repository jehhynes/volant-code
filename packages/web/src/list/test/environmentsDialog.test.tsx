import { render } from 'preact';
import { describe, expect, it, vi } from 'vitest';
import { PROTOCOL } from '@volant/shared/routes/pageRoutes';
import { ENVIRONMENTS_KEY } from '../../connection/deviceEnvironments.js';
import { otherEnvironment } from '../../connection/environment.js';
import type { Environment } from '../../connection/environment.js';
import type { ConnectionView } from '../../connection/connectionView.js';
import type { PageEnvironments } from '../../connection/environments.js';
import { Store } from '../../shell/store.js';
import { OWN } from '../../test/pageKeys.js';
import { headerDialog } from '../headerDialog.js';
import { EnvironmentNotices, environmentsDialog, EnvironmentsDialogView, environmentState } from '../environmentsDialog.js';

const view = (patch: Partial<ConnectionView>): ConnectionView => ({ state: 'live', since: 0, lastLiveAt: 0, nextAt: null, update: false, outdated: null, local: null, ...patch });

/** The page's environments as the dialog reads them: the own one and those added, each live. */
function environmentsOf() {
  const list: Environment[] = [OWN];
  const environments = {
    all: () => list.map((environment) => ({ environment, link: { view: () => view({}) } })),
    of: (address: string) => list.find((one) => one.address === address) ?? null,
    byId: (id: string) => {
      const found = list.find((one) => one.id === id);

      return found === undefined ? null : { environment: found };
    },
    add: vi.fn((environment: Environment) => void list.push(environment)),
    remove: vi.fn((address: string) => void list.splice(list.findIndex((one) => one.address === address), 1)),
  };

  return environments as typeof environments & PageEnvironments;
}

function build(answer: { status: number; body: unknown }) {
  const store = new Store();
  const kept = new Map<string, string>();
  const storage = { read: (key: string) => kept.get(key) ?? null, write: (key: string, value: string) => void kept.set(key, value) };
  const environments = environmentsOf();
  const posted: string[] = [];
  const fetch = (async (url: string) => (posted.push(url), new Response(JSON.stringify(answer.body), { status: answer.status }))) as typeof globalThis.fetch;
  const dialogs = headerDialog(store);
  const dialog = environmentsDialog(store, { environments, storage, requests: { fetch, setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>) }, dialogs });

  return { dialog, dialogs, environments, kept, posted };
}

describe('the Environments dialog', () => {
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
    expect([environments.add.mock.calls.length, dialog.get().error]).toEqual([1, 'https://laptop-2.example.ts.net is https://laptop.example.ts.net, which this page already reaches.']);

    dialog.remove('https://laptop.example.ts.net');
    expect(JSON.parse(kept.get(ENVIRONMENTS_KEY)!)).toEqual([]);
  });

  it("says why an environment was not added, a wrong address before asking, and draws each environment's state", async () => {
    const { dialog } = build({ status: 403, body: { error: 'That code is wrong or has expired.' } });
    const host = document.body.appendChild(document.createElement('div'));

    dialog.type('address', 'http://laptop.example.ts.net');
    dialog.type('code', 'X');
    await dialog.add();
    expect(dialog.get().error).toBe("Type the environment's page address, such as https://laptop.example.ts.net.");
    dialog.type('address', 'laptop.example.ts.net');
    await dialog.add();
    render(<EnvironmentsDialogView dialog={dialog} environments={environmentsOf()} />, host);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('That code is wrong or has expired.');
    expect(host.querySelector(`[data-environment="${OWN.address}"]`)?.textContent).toContain('(this page)Connected');
    expect(host.querySelector('[data-action="environment-remove"]')).toBeNull();
    render(null, host);
    host.remove();
  });

  it('names what fixes each state, and which computer to update', () => {
    expect([environmentState(view({ state: 'incompatible', outdated: 'environment' })), environmentState(view({ state: 'incompatible', outdated: 'page' })), environmentState(view({ state: 'otherEnvironment' }))]).toEqual([
      'Runs an older Volant Code: update Volant Code on that computer.',
      'Runs a newer Volant Code: update Volant Code on this computer.',
      'Another environment answers at this address: remove it and add the one there with a new code.',
    ]);
  });

  it('shows a notice in the list for each added environment that is not live, and none for the page\'s own', () => {
    const host = document.body.appendChild(document.createElement('div'));
    const open = vi.fn();
    const environments = { all: () => [
      { environment: OWN, link: { view: () => view({ state: 'offline' }) } },
      { environment: otherEnvironment('https://laptop.example.ts.net', 'id-1'), link: { view: () => view({ state: 'incompatible', outdated: 'environment' }) } },
      { environment: otherEnvironment('https://desk.example.ts.net', 'id-2'), link: { view: () => view({}) } },
    ] } as unknown as PageEnvironments;

    render(<EnvironmentNotices environments={environments} open={open} />, host);
    expect([...host.querySelectorAll('.environment-notice')].map((one) => one.textContent)).toEqual(['https://laptop.example.ts.net: its work items are not shown. Runs an older Volant Code: update Volant Code on that computer.']);
    host.querySelector<HTMLElement>('[data-action="environment-notice"]')!.click();
    expect(open).toHaveBeenCalled();
    render(null, host);
    host.remove();
  });
});
