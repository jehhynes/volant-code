import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HarnessState } from '@volant/shared/routes/harnessRoutes';
import { HARNESS_STATUS } from '@volant/shared/routes/harnessRoutes';
import { HARNESS_LIST } from '@volant/shared/routes/newSessionRoutes';
import { SETUP_SKIP, SETUP_START } from '@volant/shared/routes/setupRoutes';
import type { HarnessStatus } from '@volant/shared/harnessStatus';
import { headerDialog } from '../../list/headerDialog.js';
import { Store } from '../../shell/store.js';
import { setupDialog, SetupDialogView } from '../setupDialog.js';

let host: HTMLElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  render(null, host);
  host.remove();
});

const LABELS: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', other: 'Other' };

const stateOf = (id: string, status: HarnessStatus, program: Partial<HarnessState['program']> = {}, reason: string | null = null): HarnessState => ({
  id, status, reason, version: null, minVersion: null, found: null, signIn: null, enabled: status !== 'off', checkedAt: 1, mark: { label: LABELS[id]!, icon: '' },
  program: { name: id, install: { url: `https://${id}.example/install` }, ...program },
});

/** The dialog over a server whose harnesses are `states`, which a test changes, recording the commands it got. */
function setup({ states = [stateOf('claude', 'ready'), stateOf('codex', 'signed-out')], local = true }: { states?: HarnessState[]; local?: boolean } = {}) {
  const server = { states, refuse: null as string | null };
  const sent: Array<{ path: string; input: Record<string, unknown> }> = [];
  const callRoute = async (route: { path: string }, input: Record<string, unknown>): Promise<unknown> => {
    sent.push({ path: route.path, input });
    if (route.path === HARNESS_STATUS.path) return { value: { harnesses: server.states } };

    if (route.path === HARNESS_LIST.path) {
      const offered = server.states.filter((one) => ['ready', 'signed-out', 'checking'].includes(one.status));

      return { value: { defaultHarness: 'codex', harnesses: offered.map((one) => ({ id: one.id, label: LABELS[one.id], icon: '', permissions: { modes: ['auto', 'acceptEdits'], default: one.id === 'other' ? 'acceptEdits' : 'auto' } })), models: {}, modelChoices: {}, modes: {}, defaults: Object.fromEntries(offered.map((one) => [one.id, { model: { id: `${one.id}-model` } }])), statuses: Object.fromEntries(server.states.map((one) => [one.id, one.status])) } };
    }

    return server.refuse !== null ? { failed: { status: 409, body: { error: server.refuse } } } : { value: route.path === SETUP_START.path ? { workItemId: 7 } : { done: true } };
  };
  const store = new Store();
  const dialogs = headerDialog(store);
  let ops = 0;
  const select = vi.fn();
  const openHarnesses = vi.fn();
  const dialog = setupDialog(store, { dialogs, client: { callRoute: callRoute as never, newOp: () => `op-${++ops}` }, local: () => local, select, openHarnesses });
  const draw = (): void => render(dialogs.shown() === 'setup' ? <SetupDialogView dialog={dialog} /> : null, host);

  store.changes([]).subscribe(draw);

  const settle = (run: () => void): Promise<void> => act(async () => {
    run();
    await new Promise((done) => setTimeout(done, 0));
  }) as unknown as Promise<void>;
  const press = (action: string): Promise<void> => settle(() => host.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!.click());

  return { dialog, dialogs, server, select, openHarnesses, settle, press, commands: () => sent.filter((one) => one.path === SETUP_START.path || one.path === SETUP_SKIP.path), title: () => host.querySelector('.dialog-title')?.textContent ?? null, go: () => host.querySelector<HTMLButtonElement>('[data-action="setup-start"]')! };
}

describe('Connect your process', () => {
  it('opens by itself where setup is offered, starts the first mode in a Ready harness, and opens the work item', async () => {
    const { dialog, settle, press, commands, select, title } = setup();

    await settle(() => dialog.offer(true));
    expect(title()).toBe('Connect your process');
    await press('setup-start');
    // The default harness is signed out, so the Ready one runs it.
    expect(commands()).toEqual([{ path: SETUP_START.path, input: { opId: 'op-1', mode: 'suggest', harness: 'claude', permissionMode: 'auto' } }]);
    expect(select).toHaveBeenCalledWith(7);
    expect(title()).toBeNull();
  });

  it("does not open on a paired device's page, where nothing is offered, or over another dialog", async () => {
    const device = setup({ local: false });
    const none = setup();
    const other = setup();

    await device.settle(() => device.dialog.offer(true));
    await none.settle(() => none.dialog.offer(false));
    other.dialogs.open('holder');
    other.dialog.offer(true);
    expect([device.dialogs.shown(), none.dialogs.shown(), other.dialogs.shown()]).toEqual([null, null, 'holder']);
  });

  it('asks before it skips, by Set it up myself, × and Escape alike, and goes back with the mode kept', async () => {
    const { dialog, settle, press, commands, title } = setup();
    const ways: Array<() => Promise<void>> = [
      () => press('setup-myself'),
      () => settle(() => host.querySelector<HTMLButtonElement>('.dialog-close')!.click()),
      () => settle(() => host.querySelector('.dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))),
    ];

    await settle(() => dialog.offer(true));
    await settle(() => host.querySelector<HTMLInputElement>('input[value="steps"]')!.click());

    for (const way of ways) {
      await way();
      expect(title()).toBe('Skip setup for now?');
      expect(commands()).toEqual([]);
      await press('setup-back');
      expect(host.querySelector<HTMLInputElement>('input:checked')!.value).toBe('steps');
    }

    await press('setup-myself');
    await press('setup-skip');
    expect(commands().map((one) => one.path)).toEqual([SETUP_SKIP.path]);
    expect(title()).toBeNull();
  });

  it('closes without asking when Settings opened it', async () => {
    const { dialog, settle, press, commands, title } = setup();

    await settle(dialog.open);
    await press('setup-myself');
    expect([title(), commands()]).toEqual([null, []]);
  });

  it('closes when another page answers the offer, but not one opened from Settings', async () => {
    const { dialog, settle, title } = setup();

    await settle(() => dialog.offer(true));
    await settle(() => dialog.offer(false));
    expect(title()).toBeNull();
    await settle(dialog.open);
    await settle(() => dialog.offer(false));
    expect(title()).toBe('Connect your process');
  });

  it('gives each harness that is not Ready its way there, and goes on once Check again finds one', async () => {
    const states = [
      stateOf('claude', 'signed-out', { signIn: 'claude auth login' }),
      stateOf('codex', 'outdated', { update: 'codex update' }),
      stateOf('other', 'not-found', { install: { url: 'https://other.example/install', command: 'npm i -g other' } }),
    ];
    const { dialog, server, settle, press, go } = setup({ states });
    const rows = () => [...host.querySelectorAll('.setup-harnesses li')].map((row) => row.textContent);

    await settle(() => dialog.offer(true));
    expect(rows()).toEqual([expect.stringMatching(/Claude Code.*Signed out.*claude auth login/), expect.stringMatching(/Codex.*Outdated.*codex update/), expect.stringMatching(/Other.*Not found.*Install.*npm i -g other/)]);
    expect(host.querySelector<HTMLAnchorElement>('.setup-harnesses a')!.href).toBe('https://other.example/install');
    expect(go().disabled).toBe(true);
    expect(host.querySelector('#setup-run-with')).toBeNull();

    server.states = [stateOf('claude', 'ready'), ...states.slice(1)];
    await press('setup-check');
    expect(go().disabled).toBe(false);
    expect(host.querySelector('.setup-harnesses')).toBeNull();
    expect(host.querySelector('#setup-run-with')).not.toBeNull();
  });

  it('links a harness that is off or in error to its settings, with an install link alone where it has no command', async () => {
    const { dialog, settle, openHarnesses, title } = setup({ states: [stateOf('claude', 'off'), stateOf('codex', 'error', {}, 'Codex did not answer.'), stateOf('other', 'not-found')] });

    await settle(() => dialog.offer(true));

    const rows = [...host.querySelectorAll('.setup-harnesses li')];

    expect(rows.map((row) => row.querySelectorAll('button').length)).toEqual([1, 1, 0]);
    expect(rows[1]!.textContent).toContain('Codex did not answer.');
    expect(rows[2]!.textContent).toBe('OtherNot foundInstall');
    await settle(() => rows[0]!.querySelector('button')!.click());
    expect(openHarnesses).toHaveBeenCalledTimes(1);
    expect(title()).toBeNull();
  });

  it("starts another harness in that harness's own permission mode, not the one shown for the first", async () => {
    const { dialog, settle, press, commands } = setup({ states: [stateOf('claude', 'ready'), stateOf('other', 'ready')] });

    await settle(() => dialog.offer(true));
    await settle(() => host.querySelector<HTMLButtonElement>('#setup-run-with')!.click());
    await settle(() => [...document.querySelectorAll<HTMLButtonElement>('.mp-rail button')].at(-1)!.click());
    await press('setup-start');
    expect(commands()[0]!.input).toMatchObject({ harness: 'other', permissionMode: 'acceptEdits' });
  });

  it('stays with the reason when the start is refused', async () => {
    const { dialog, server, settle, press, select, commands, go } = setup();

    server.refuse = 'Claude Code is signed out.';
    await settle(() => dialog.offer(true));
    await press('setup-start');
    expect(host.querySelector('.dialog-error')!.textContent).toBe('Claude Code is signed out.');
    expect(go().disabled).toBe(false);
    expect(select).not.toHaveBeenCalled();

    // The start may have been made though its answer was lost, so the same start keeps its ID; another choice is another start.
    await press('setup-start');
    await settle(() => host.querySelector<HTMLInputElement>('input[value="steps"]')!.click());
    await press('setup-start');

    const [first, again, other] = commands().map((one) => one.input['opId']);

    expect(again).toBe(first);
    expect(other).not.toBe(first);
  });
});
