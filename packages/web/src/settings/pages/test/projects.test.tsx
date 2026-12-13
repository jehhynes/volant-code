import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { CHECK_DELAY_MS, settings } from '../../settings.js';
import type { SettingsDeps } from '../../settings.js';
import { projectJoins } from '../projects.js';
import { harnessSettings } from '../../test/harnessSettings.js';

type Answer = { status: number; body: Record<string, unknown> };

const config = (value: unknown, patch: Record<string, unknown> = {}) => ({
  settings: { path: 'C:/home/.volant/settings.json', version: 'v1', value, error: null },
  harnessSettings: harnessSettings({ claude: ['default', 'auto', 'plan', 'bypassPermissions'], codex: ['default', 'bypassPermissions'] }),
  harnesses: ['claude', 'codex'],
  harnessLabels: { claude: 'Claude', codex: 'Codex' },
  templateVariables: ['ticket.title'],
  sourceKinds: ['github', 'zoho', 'forum'],
  inUse: {},
  enabled: {},
  configDir: 'C:/home/.volant',
  ...patch,
});

const HERE = { id: '6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f', address: 'https://pc.example.ts.net', copiedFrom: null };
const OTHER = { id: 'b2e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b', address: 'https://laptop.example.ts.net' };

describe('Settings › Projects', () => {
  let host: HTMLElement;
  let posts: Array<{ name: string; body: Record<string, unknown> }>;
  // The link commands' answers, which a test sets.
  let links: Record<string, Answer>;

  beforeEach(() => {
    window.innerWidth = 1280;
    vi.useFakeTimers();
    posts = [];
    links = {};
    host = document.createElement('div');
    document.body.replaceChildren(host);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const open = async (file: Record<string, unknown>, environment: Record<string, unknown> = HERE, local = true, issues: unknown[] = [], extra: Partial<SettingsDeps> = {}) => {
    const answers: Record<string, Answer> = {
      'page-settings-read': { status: 200, body: config({ sessions: { installHooks: false }, ...file }, local ? { environment } : {}) },
      'page-settings-check': { status: 200, body: { issues } },
    };
    const ended = new AbortController();

    onTestFinished(() => ended.abort());

    const pane = settings(host, {
      signal: ended.signal,
      local: () => local,
      post: async (name, body) => {
        posts.push({ name, body });
        return answers[name] ?? links[name] ?? { status: 404, body: {} };
      },
      ...extra,
    });

    pane.open();
    await vi.advanceTimersByTimeAsync(0);
    return pane;
  };
  const texts = (selector: string) => [...host.querySelectorAll(selector)].map((node) => node.textContent);
  const entry = (label: string) => {
    const find = () => [...host.querySelectorAll<HTMLButtonElement>('.settings-nav-entry')].find((one) => one.querySelector('.settings-nav-label')?.textContent === label);
    let closed: HTMLButtonElement | null;

    while (find() === undefined && (closed = host.querySelector<HTMLButtonElement>('.settings-nav-entry.group[aria-expanded="false"]')) !== null) {
      closed.click();
    }

    return find()!;
  };
  const checked = () => posts.filter((one) => one.name === 'page-settings-check').at(-1)!.body['settings'] as { projects?: Record<string, unknown> };
  const press = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent?.trim() === label)!.click();
  const buttons = () => texts('.settings-page-title button, .settings-page-buttons button').map((one) => one?.trim());

  it('offers New project while there is none, and Create adds it named by its key and managed by this environment', async () => {
    await open({ sources: { github: { kind: 'github' } } });
    entry('+ New project').click();
    await vi.advanceTimersByTimeAsync(0);

    expect(texts('.settings-detail')).toEqual(['This environment: 6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f, https://pc.example.ts.net.']);
    expect(texts('.settings-note')).toEqual([]);

    const box = host.querySelector<HTMLInputElement>('#settings-new-name')!;

    box.value = 'acme-storefront';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    press('Create');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);

    expect(checked().projects).toEqual({ 'acme-storefront': { name: 'acme-storefront', managedBy: { id: HERE.id, address: HERE.address } } });
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('acme-storefront');
    expect(texts('.settings-detail')).toEqual(['Key: acme-storefront, fixed once created.', 'It holds every source: github.', 'This environment: 6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f, https://pc.example.ts.net.']);
    expect(texts('.settings-note')).toEqual(['Managed by this environment.']);
    expect(texts('.settings-nav-children[aria-label="Projects"] .settings-nav-label')).toEqual(['acme-storefront']);
    expect(buttons()).not.toContain('Use this environment');

    // Removing the project the file did not hold leaves nothing to save.
    press('Remove project');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(host.querySelector('.settings-bar')).toBeNull();
  });

  it("joins a project another environment runs on a machine with none: its key and name, managed by the environment its definition names", async () => {
    // The laptop runs ACME, which names the desk as its manager, and the build box runs Home lab, which names none, so the build box manages it.
    const header = (project: { key: string; name: string; managedBy: string | null }) => ({ notices: [], sources: [], repos: [], schedules: [], autoStart: true, harnesses: [], project });
    const reached = (address: string, id: string, own = false, connected = true) => ({ environment: { address, own }, link: { id: () => id, connected: () => connected } });
    const headers: Record<string, ReturnType<typeof header>> = {
      [OTHER.address]: header({ key: 'acme-storefront', name: 'ACME Storefront', managedBy: 'desk-id' }),
      'https://build.example.ts.net': header({ key: 'home-lab', name: 'Home lab', managedBy: null }),
      // A key in another form, which Join refuses.
      'https://odd.example.ts.net': header({ key: 'odd.key', name: 'Odd', managedBy: 'nas-id' }),
    };
    const catalog = projectJoins({ all: () => [reached('https://pc.example.ts.net', HERE.id, true), reached(OTHER.address, OTHER.id), reached('https://desk.example.ts.net', 'desk-id'), reached('https://build.example.ts.net', 'build-id'), reached('https://odd.example.ts.net', 'odd-id'), reached('https://nas.example.ts.net', 'nas-id', false, false)] }, (address) => headers[address] ?? null);

    await open({}, HERE, true, [], { catalog: () => catalog });
    entry('+ New project').click();
    await vi.advanceTimersByTimeAsync(0);

    // A manager the page does not reach is named by its ID alone, with no remembered address.
    expect(catalog.find((one) => one.key === 'odd.key')?.managedBy).toEqual({ id: 'nas-id' });
    expect(texts('.join-row .join-row-text')).toEqual(['ACME Storefrontacme-storefront, managed by desk', 'Home labhome-lab, managed by build', 'Oddodd.key, managed by environment nas-id']);
    host.querySelector<HTMLButtonElement>('.join-row[data-key="odd.key"] [data-action="join-project"]')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect([host.querySelector('.settings-page-title h2')?.textContent, host.querySelector('.settings-bar')]).toEqual(['New project', null]);
    host.querySelector<HTMLButtonElement>('.join-row[data-key="acme-storefront"] [data-action="join-project"]')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);

    expect(checked().projects).toEqual({ 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: 'desk-id', address: 'https://desk.example.ts.net' } } });
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('ACME Storefront');
    expect(texts('.settings-note')[0]).toBe("Managed by desk (environment desk-id). Add this project's sources here by hand, with the same names and kinds, so this machine can take its tickets.");
  });

  it("shows this environment's tailnet name and icon on Sessions, and keeps the icon chosen, or says why not", async () => {
    let icon: 'vm' | 'house' = 'vm';
    const setIcon = vi.fn(async (chosen: 'house') => (chosen === 'house' && setIcon.mock.calls.length > 1 ? 'The store is read-only.' : ((icon = chosen), null)));

    await open({}, HERE, true, [], { machine: { get: () => ({ name: 'This computer', icon }), setIcon: setIcon as never } });
    const row = () => host.querySelector('.environment-row')!;

    expect([row().querySelector('.environment-row-name')?.textContent, row().querySelector('[data-action="environment-icon"]')?.textContent]).toEqual(['pc', 'Computer']);
    (row().querySelector('[data-action="environment-icon"]') as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(0);
    expect(texts('.environment-row .menu-row .title')).toEqual(['Computer', 'Laptop', 'Desktop', 'Server', 'Cloud', 'Home']);
    host.querySelector<HTMLButtonElement>('.environment-row .menu-row[data-value="house"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(setIcon).toHaveBeenCalledWith('house');
    expect(row().querySelector('.settings-error')).toBeNull();

    // A refusal shows under the row.
    (row().querySelector('[data-action="environment-icon"]') as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(0);
    host.querySelector<HTMLButtonElement>('.environment-row .menu-row[data-value="house"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(row().querySelector('.settings-error')?.textContent).toBe('The store is read-only.');
  });

  it('shows a project managed elsewhere, and Use this environment names this one; a key stays fixed and Remove project takes it out', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: OTHER } } }, { id: HERE.id, address: null, copiedFrom: OTHER.id });
    entry('ACME Storefront').click();
    await vi.advanceTimersByTimeAsync(0);

    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('ACME Storefront');
    expect(texts('.settings-detail')).toEqual(['Key: acme-storefront, fixed once created.', 'It holds every source; none is set up.', `This environment: ${HERE.id}, with no tailnet address while Tailscale is off or has not answered.`]);
    expect(texts('.settings-note')).toEqual([
      `Managed by laptop (environment ${OTHER.id}). Add this project's sources here by hand, with the same names and kinds, so this machine can take its tickets.`,
      `This Volant Code folder was copied from environment ${OTHER.id} on another computer, so it has its own ID.`,
    ]);
    // The key is the page's own, not a field.
    expect([...host.querySelectorAll('[data-path]')].map((one) => one.getAttribute('data-path'))).toEqual(['projects.acme-storefront.name']);

    press('Use this environment');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().projects).toEqual({ 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id } } });
    expect(texts('.settings-note')[0]).toBe('Managed by this environment.');
    expect(buttons()).not.toContain('Use this environment');

    press('Remove project');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().projects).toEqual({});
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('Sessions');
  });

  it('says a project with no managing environment named is managed here, and Use this environment names it', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront' } } });
    entry('ACME Storefront').click();
    await vi.advanceTimersByTimeAsync(0);

    expect(texts('.settings-note')[0]).toBe('No managing environment is named, so this environment manages the project.');
    expect(texts('.settings-nav-children[aria-label="Projects"] .settings-nav-label')).toEqual(['ACME Storefront']);
    press('Use this environment');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().projects).toEqual({ 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id, address: HERE.address } } });
  });

  it('offers Use this environment for its own ID at an old address, which it brings up to date', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id, address: 'https://old-name.example.ts.net' } } } });
    entry('ACME Storefront').click();
    await vi.advanceTimersByTimeAsync(0);

    expect(texts('.settings-note')[0]).toBe('Managed by this environment.');
    press('Use this environment');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().projects).toEqual({ 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id, address: HERE.address } } });
  });

  it("shows the server's error on managedBy on the project's page, and gives a key in another form no page", async () => {
    const message = "projects.acme-storefront.managedBy.address must be an environment's page address.";

    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id, address: 'http://x' } }, 'Bad.Key': { name: 'Bad' } } }, HERE, true, [{ path: 'projects.acme-storefront.managedBy.address', message, scope: 'file' }]);
    entry('ACME Storefront').click();
    await vi.advanceTimersByTimeAsync(0);

    const name = host.querySelector<HTMLInputElement>('[data-path="projects.acme-storefront.name"] input')!;

    name.value = 'Storefront';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);

    expect(host.querySelector('[data-path="projects.acme-storefront.name"] .settings-field-error')?.textContent).toBe(message);
    expect(texts('.settings-page .settings-error')).toEqual([]);
    expect(texts('.settings-nav-children[aria-label="Projects"] .settings-nav-label')).toEqual(['Storefront']);
  });

  it('is not offered on a paired device', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront' } } }, HERE, false);

    expect(texts('.settings-nav-entry .settings-nav-label')).not.toContain('Projects');
  });

  it('pairs a project managed elsewhere by a code from its managing environment, shows its waiting notices, and forgets the pairing', async () => {
    const peer = { project: 'acme-storefront', manager: OTHER.id, address: OTHER.address, paired: false, waiting: 2, waitingSince: null, lastError: null };

    links['links'] = { status: 200, body: { grants: [], peers: [peer] } };
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: OTHER } } });
    entry('ACME Storefront').click();
    await vi.advanceTimersByTimeAsync(0);

    const block = () => host.querySelector('[data-key="settings-project-link"]')!;

    expect(posts.filter((one) => one.name === 'links')).toHaveLength(1);
    expect(block().closest('.settings-section')?.querySelector('.settings-section-heading')?.textContent).toBe('Managing environment');
    expect([...block().querySelectorAll('.settings-help')].map((one) => one.textContent)).toEqual([
      `Not paired with environment ${OTHER.id} at ${OTHER.address}. Work started here still runs; the notices that tell it wait for the pairing.`,
      '2 notices wait.',
    ]);

    // A refused code says why and keeps what was typed.
    const box = block().querySelector<HTMLInputElement>('input')!;

    box.value = 'abcd-efgh';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    links['link-pair'] = { status: 409, body: { error: 'That code is wrong or has expired.' } };
    press('Pair');
    await vi.advanceTimersByTimeAsync(0);
    expect(posts.filter((one) => one.name === 'link-pair').map((one) => one.body)).toEqual([{ project: 'acme-storefront', code: 'abcd-efgh' }]);
    expect(block().querySelector('.settings-error')?.textContent).toBe('That code is wrong or has expired.');
    expect(block().querySelector<HTMLInputElement>('input')?.value).toBe('abcd-efgh');

    links['link-pair'] = { status: 200, body: { grants: [], peers: [{ ...peer, paired: true, waiting: 0 }] } };
    links['links'] = { status: 200, body: { grants: [], peers: [{ ...peer, paired: true, waiting: 0 }] } };
    press('Pair');
    await vi.advanceTimersByTimeAsync(0);
    expect([...block().querySelectorAll('.settings-help')].map((one) => one.textContent)).toEqual([`Paired with environment ${OTHER.id} at ${OTHER.address}, which is told of the work started here.`]);
    expect(block().querySelector('.settings-error')).toBeNull();
    // Pairing changes nothing in settings.json.
    expect(host.querySelector('.settings-bar')).toBeNull();

    links['link-forget'] = { status: 200, body: { grants: [], peers: [peer] } };
    links['links'] = { status: 200, body: { grants: [], peers: [peer] } };
    press('Forget pairing');
    await vi.advanceTimersByTimeAsync(0);
    expect(posts.filter((one) => one.name === 'link-forget').map((one) => one.body)).toEqual([{ project: 'acme-storefront' }]);
    expect(block().querySelector('input')).not.toBeNull();
  });

  it('shows no pairing on a project this environment manages', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id } } } });
    entry('ACME Storefront').click();
    await vi.advanceTimersByTimeAsync(0);

    expect(host.querySelector('[data-key="settings-project-link"]')).toBeNull();
  });

  it('says why the pairing could not be read and reads it again on Try again', async () => {
    links['links'] = { status: 500, body: { error: 'The store is busy.' } };
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: OTHER } } });
    entry('ACME Storefront').click();
    await vi.advanceTimersByTimeAsync(0);

    const block = () => host.querySelector('[data-key="settings-project-link"]')!;

    expect(block().querySelector('.settings-error')?.textContent).toBe('The store is busy.');
    links['links'] = { status: 200, body: { grants: [], peers: [{ project: 'acme-storefront', manager: OTHER.id, address: OTHER.address, paired: true, waiting: 0, waitingSince: null, lastError: null }] } };
    press('Try again');
    await vi.advanceTimersByTimeAsync(0);
    expect(block().querySelector('.settings-help')?.textContent).toMatch(/^Paired with environment/);
  });
});

