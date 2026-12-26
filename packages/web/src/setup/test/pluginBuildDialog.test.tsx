import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HARNESS_STATUS } from '@volant/shared/routes/harnessRoutes';
import { HARNESS_LIST } from '@volant/shared/routes/newSessionRoutes';
import { PLUGIN_BUILD } from '@volant/shared/routes/setupRoutes';
import { headerDialog } from '../../list/headerDialog.js';
import { Store } from '../../shell/store.js';
import { pluginBuildDialog, PluginBuildView } from '../pluginBuildDialog.js';

let host: HTMLElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  render(null, host);
  host.remove();
});

/** The dialog over a server with one harness of `status`, and the page's `projects`. */
function setup({ status = 'ready', projects = [{ key: 'acme', name: 'Acme' }, { key: 'contoso', name: 'Contoso' }] } = {}) {
  const built: unknown[] = [];
  const callRoute = async (route: { path: string }, input: unknown): Promise<unknown> => {
    if (route.path === HARNESS_STATUS.path) return { value: { harnesses: [{ id: 'one', status, reason: null, program: { name: 'one', install: { url: 'https://one.example' }, signIn: 'one login' } }] } };
    if (route.path === HARNESS_LIST.path) return { value: { defaultHarness: 'one', harnesses: [{ id: 'one', label: 'One', icon: '' }], models: {}, modelChoices: {}, modes: {}, statuses: { one: status } } };

    expect(route.path).toBe(PLUGIN_BUILD.path);
    built.push(input);
    return { value: { workItemId: 9 } };
  };
  const store = new Store();
  const dialogs = headerDialog(store);
  const select = vi.fn();
  const dialog = pluginBuildDialog(store, { dialogs, client: { callRoute: callRoute as never, newOp: () => 'op-1' }, select, openHarnesses: vi.fn(), projects: () => projects });

  store.changes([]).subscribe(() => render(dialogs.shown() === 'plugin-build' ? <PluginBuildView dialog={dialog} /> : null, host));

  const settle = (run: () => void): Promise<void> => act(async () => {
    run();
    await new Promise((done) => setTimeout(done, 0));
  }) as unknown as Promise<void>;
  const type = (text: string): Promise<void> => settle(() => {
    const input = host.querySelector<HTMLInputElement>('#plugin-build-service')!;

    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

  return { dialog, dialogs, built, select, settle, type, go: () => host.querySelector<HTMLButtonElement>('[data-action="plugin-build-start"]')! };
}

describe('Build a plugin', () => {
  it('starts a session for the named service in the chosen project and opens its work item', async () => {
    const { dialog, dialogs, built, select, settle, type, go } = setup();

    await settle(dialog.open);
    expect(go().disabled).toBe(true);
    await type('Linear');
    await settle(() => {
      const project = host.querySelector<HTMLSelectElement>('#plugin-build-project')!;

      project.value = 'contoso';
      project.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle(() => go().click());
    expect(built).toEqual([{ opId: 'op-1', service: 'Linear', project: 'contoso', harness: 'one' }]);
    expect(select).toHaveBeenCalledWith(9);
    expect(dialogs.shown()).toBeNull();
  });

  it('asks for no project where the page shows one, and starts nothing until a harness is Ready', async () => {
    const { dialog, built, settle, type, go } = setup({ status: 'signed-out', projects: [{ key: 'acme', name: 'Acme' }] });

    await settle(dialog.open);
    await type('Linear');
    expect(host.querySelector('#plugin-build-project')).toBeNull();
    expect(host.querySelector('.setup-harnesses')!.textContent).toContain('one login');
    expect(go().disabled).toBe(true);
    expect(built).toEqual([]);
  });

  it('says why it cannot start where this computer runs none of the projects the page shows', async () => {
    const { dialog, settle, type, go } = setup({ projects: [] });

    await settle(dialog.open);
    await type('Linear');
    expect(host.querySelector('.dialog-error')!.textContent).toContain('runs none of the projects');
    expect(go().disabled).toBe(true);
  });
});
