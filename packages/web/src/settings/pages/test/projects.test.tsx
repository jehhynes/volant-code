import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { CHECK_DELAY_MS, settings } from '../../settings.js';
import type { SettingsDeps } from '../../settings.js';
import { joinable, projectJoins } from '../projects.js';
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
    shown = pane;
    return pane;
  };
  /** The Settings pane `open` opened last. */
  let shown: ReturnType<typeof settings> | null = null;
  /** Shows a project's page. */
  const projectPage = async (key: string) => {
    shown!.open(`project:${key}`);
    await vi.advanceTimersByTimeAsync(0);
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
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('Project settings');
    expect(texts('.settings-detail')).toEqual(['Key: acme-storefront. Rename key changes it on this machine only.', 'This environment: 6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f, https://pc.example.ts.net.']);
    expect(texts('.settings-note')).toEqual(['Managed by this environment.']);
    // Once a project exists, Work starts with its Project entry, and New project moves to the picker's menu.
    expect(texts('.settings-nav-entry .settings-nav-label')[0]).toBe('Project');
    expect(texts('.settings-nav-entry .settings-nav-label')).not.toContain('Projects');
    expect(host.querySelector('.settings-nav-entry.current .settings-nav-label')?.textContent).toBe('Project');
    expect(buttons()).not.toContain('Use this environment');
    // Rename key waits for the unsaved project to be saved; Remove project is not offered yet.
    expect(host.querySelector<HTMLButtonElement>('[data-command="rename-project"]')?.disabled).toBe(true);
    expect(buttons()).not.toContain('Remove project');
  });

  it("joins a project another environment runs on a machine with none: its key and name, managed by the environment its definition names", async () => {
    // The laptop runs ACME, which names the desk as its manager, and the build box runs Home lab, which names none, so the build box manages it.
    const header = (project: { key: string; name: string; managedBy: string | null; color?: string; abbreviation?: string }) => ({ notices: [], sources: [], repos: [], schedules: [], autoStart: true, harnesses: [], project });
    const reached = (address: string, id: string, own = false, connected = true) => ({ environment: { address, own }, link: { id: () => id, connected: () => connected } });
    const headers: Record<string, ReturnType<typeof header>> = {
      [OTHER.address]: header({ key: 'acme-storefront', name: 'ACME Storefront', managedBy: 'desk-id', color: 'pink', abbreviation: 'AS' }),
      'https://build.example.ts.net': header({ key: 'home-lab', name: 'Home lab', managedBy: null }),
      // A colour this build does not know, as from a newer server, which Join leaves out.
      'https://desk.example.ts.net': header({ key: 'harbor', name: 'BlueHarbor', managedBy: 'desk-id', color: 'orange' }),
      // A key in another form, which Join refuses.
      'https://odd.example.ts.net': header({ key: 'odd.key', name: 'Odd', managedBy: 'nas-id' }),
    };
    const catalog = projectJoins({ all: () => [reached('https://pc.example.ts.net', HERE.id, true), reached(OTHER.address, OTHER.id), reached('https://desk.example.ts.net', 'desk-id'), reached('https://build.example.ts.net', 'build-id'), reached('https://odd.example.ts.net', 'odd-id'), reached('https://nas.example.ts.net', 'nas-id', false, false)] }, (address) => headers[address] ?? null);

    await open({}, HERE, true, [], { catalog: () => catalog });
    entry('+ New project').click();
    await vi.advanceTimersByTimeAsync(0);

    // A manager the page does not reach is named by its ID alone, with no remembered address.
    expect(catalog.find((one) => one.key === 'odd.key')?.managedBy).toEqual({ id: 'nas-id' });
    expect(catalog.find((one) => one.key === 'harbor')).not.toHaveProperty('color');
    expect(texts('.join-row .join-row-text')).toEqual(['ACME Storefrontacme-storefront, managed by desk', 'BlueHarborharbor, managed by desk', 'Home labhome-lab, managed by build', 'Oddodd.key, managed by environment nas-id']);
    host.querySelector<HTMLButtonElement>('.join-row[data-key="odd.key"] [data-action="join-project"]')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect([host.querySelector('.settings-page-title h2')?.textContent, host.querySelector('.settings-bar')]).toEqual(['New project', null]);
    host.querySelector<HTMLButtonElement>('.join-row[data-key="acme-storefront"] [data-action="join-project"]')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);

    // Join copies the tile's colour and abbreviation with the name.
    expect(checked().projects).toEqual({ 'acme-storefront': { name: 'ACME Storefront', color: 'pink', abbreviation: 'AS', managedBy: { id: 'desk-id', address: 'https://desk.example.ts.net' } } });
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('Project settings');
    expect(texts('.settings-note')[0]).toBe("Managed by desk (environment desk-id). Add this project's sources here by hand, with the same names and kinds, so this machine can take its tickets.");
  });

  it('offers to join, beside the projects this machine runs, only those it does not run', () => {
    const join = (key: string) => ({ key, name: key, managedBy: { id: 'desk-id' }, machine: 'desk' });
    const state = { catalog: () => [join('acme-storefront'), join('contoso')], projectKeys: ['contoso'] };

    expect(joinable(state).map((one) => one.key)).toEqual(['acme-storefront']);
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

  it("sets the tile's colour from the swatches, back to Auto, and its abbreviation as the tile keeps it, which the picker's tile shows before Save", async () => {
    await open({ projects: { 'blue-harbor': { name: 'BlueHarbor' }, contoso: { name: 'Contoso' } } });
    await projectPage('blue-harbor');

    const tile = () => host.querySelector('[data-action="settings-project"] .project-tile')!;
    const swatches = () => [...host.querySelectorAll<HTMLButtonElement>('[data-path="projects.blue-harbor.color"] .color-swatch')];
    const box = host.querySelector<HTMLInputElement>('[data-path="projects.blue-harbor.abbreviation"] input')!;

    // Unset: Auto is chosen in the key's colour, and the box shows the name's initials as its default.
    expect(swatches().filter((one) => one.getAttribute('aria-checked') === 'true').map((one) => one.dataset['color'])).toEqual(['']);
    expect([tile().textContent, box.placeholder]).toEqual(['BH', 'Default: BH']);

    swatches().find((one) => one.dataset['color'] === 'purple')!.click();
    box.value = 'b h7';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);

    expect(box.value).toBe('BH');
    expect(checked().projects?.['blue-harbor']).toEqual({ name: 'BlueHarbor', color: 'purple', abbreviation: 'BH' });
    expect([tile().textContent, tile().classList.contains('tile-purple')]).toEqual(['BH', true]);

    swatches().find((one) => one.dataset['color'] === '')!.click();
    box.value = '';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().projects?.['blue-harbor']).toEqual({ name: 'BlueHarbor' });
  });

  it('shows a project managed elsewhere, and Use this environment names this one', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: OTHER } } }, { id: HERE.id, address: null, copiedFrom: OTHER.id });
    await projectPage('acme-storefront');

    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('Project settings');
    expect(texts('.settings-detail')).toEqual(['Key: acme-storefront. Rename key changes it on this machine only.', `This environment: ${HERE.id}, with no tailnet address while Tailscale is off or has not answered.`]);
    expect(texts('.settings-note')).toEqual([
      `Managed by laptop (environment ${OTHER.id}). Add this project's sources here by hand, with the same names and kinds, so this machine can take its tickets.`,
      `This Volant Code folder was copied from environment ${OTHER.id} on another computer, so it has its own ID.`,
    ]);
    // The key is the page's own, not a field.
    expect([...host.querySelectorAll('[data-path]')].map((one) => one.getAttribute('data-path'))).toEqual(['projects.acme-storefront.name', 'projects.acme-storefront.color', 'projects.acme-storefront.abbreviation']);

    // Taking over a joined project is a quiet button.
    expect(host.querySelector('[data-command="manage-here"]')?.classList.contains('primary')).toBe(false);
    press('Use this environment');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().projects).toEqual({ 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id } } });
    expect(texts('.settings-note')[0]).toBe('Managed by this environment.');
    expect(buttons()).not.toContain('Use this environment');
  });

  it('says a project with no managing environment named is managed here, and Use this environment names it', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront' } } });
    await projectPage('acme-storefront');

    expect(texts('.settings-note')[0]).toBe('No managing environment is named, so this environment manages the project.');
    expect(host.querySelector('[data-command="manage-here"]')?.classList.contains('primary')).toBe(true);
    press('Use this environment');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().projects).toEqual({ 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id, address: HERE.address } } });
  });

  it('offers Use this environment for its own ID at an old address, which it brings up to date', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id, address: 'https://old-name.example.ts.net' } } } });
    await projectPage('acme-storefront');

    expect(texts('.settings-note')[0]).toBe('Managed by this environment.');
    press('Use this environment');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().projects).toEqual({ 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id, address: HERE.address } } });
  });

  it("shows the server's error on managedBy on the project's page, and gives a key in another form no page", async () => {
    const message = "projects.acme-storefront.managedBy.address must be an environment's page address.";

    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id, address: 'http://x' } }, 'Bad.Key': { name: 'Bad' } } }, HERE, true, [{ path: 'projects.acme-storefront.managedBy.address', message, scope: 'file' }]);
    await projectPage('acme-storefront');

    const name = host.querySelector<HTMLInputElement>('[data-path="projects.acme-storefront.name"] input')!;

    name.value = 'Storefront';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);

    expect(host.querySelector('[data-path="projects.acme-storefront.name"] .settings-field-error')?.textContent).toBe(message);
    expect(texts('.settings-page .settings-error')).toEqual([]);
  });

  it('is not offered on a paired device', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront' } } }, HERE, false);

    expect(texts('.settings-nav-entry .settings-nav-label')).not.toContain('Projects');
  });

  it('pairs a project managed elsewhere by a code from its managing environment, shows its waiting notices, and forgets the pairing', async () => {
    const peer = { project: 'acme-storefront', manager: OTHER.id, address: OTHER.address, paired: false, waiting: 2, waitingSince: null, lastError: null };

    links['links'] = { status: 200, body: { grants: [], peers: [peer], paired: [] } };
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: OTHER } } });
    await projectPage('acme-storefront');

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

    links['link-pair'] = { status: 200, body: { grants: [], peers: [{ ...peer, paired: true, waiting: 0 }], paired: [] } };
    links['links'] = { status: 200, body: { grants: [], peers: [{ ...peer, paired: true, waiting: 0 }], paired: [] } };
    press('Pair');
    await vi.advanceTimersByTimeAsync(0);
    expect([...block().querySelectorAll('.settings-help')].map((one) => one.textContent)).toEqual([`Paired with environment ${OTHER.id} at ${OTHER.address}, which is told of the work started here.`]);
    expect(block().querySelector('.settings-error')).toBeNull();
    // Pairing changes nothing in settings.json.
    expect(host.querySelector('.settings-bar')).toBeNull();

    links['link-forget'] = { status: 200, body: { grants: [], peers: [peer], paired: [] } };
    links['links'] = { status: 200, body: { grants: [], peers: [peer], paired: [] } };
    press('Forget pairing');
    await vi.advanceTimersByTimeAsync(0);
    expect(posts.filter((one) => one.name === 'link-forget').map((one) => one.body)).toEqual([{ project: 'acme-storefront' }]);
    expect(block().querySelector('input')).not.toBeNull();
  });

  it('shows no pairing on a project this environment manages', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id } } } });
    await projectPage('acme-storefront');

    expect(host.querySelector('[data-key="settings-project-link"]')).toBeNull();
  });

  it('says why the pairing could not be read and reads it again on Try again', async () => {
    links['links'] = { status: 500, body: { error: 'The store is busy.' } };
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: OTHER } } });
    await projectPage('acme-storefront');

    const block = () => host.querySelector('[data-key="settings-project-link"]')!;

    expect(block().querySelector('.settings-error')?.textContent).toBe('The store is busy.');
    links['links'] = { status: 200, body: { grants: [], peers: [{ project: 'acme-storefront', manager: OTHER.id, address: OTHER.address, paired: true, waiting: 0, waitingSince: null, lastError: null }], paired: [] } };
    press('Try again');
    await vi.advanceTimersByTimeAsync(0);
    expect(block().querySelector('.settings-help')?.textContent).toMatch(/^Paired with environment/);
  });

  it("gives a new repository and a new playbook the project, and keeps a playbook's project through an edit", async () => {
    await open({ projects: { 'acme-shop': { name: 'ACME Shop' } }, playbooks: { 'dev:fix': { description: 'Fixes it.', template: 'Fix it.', projectKey: 'acme-shop' } } });
    shown!.open('repos');
    await vi.advanceTimersByTimeAsync(0);
    press('Add repository');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect((checked() as { repos?: unknown }).repos).toEqual([{ projectKey: 'acme-shop', name: '', folder: '' }]);

    shown!.open('playbook:dev:fix');
    await vi.advanceTimersByTimeAsync(0);

    const description = host.querySelector<HTMLInputElement>('[data-path="description"] input')!;

    description.value = 'Fixes it well.';
    description.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect((checked() as { playbooks?: Record<string, unknown> }).playbooks?.['dev:fix']).toEqual({ projectKey: 'acme-shop', description: 'Fixes it well.', autoStart: false, requiresWorktree: false, template: 'Fix it.' });
  });

  it('gives a new entry on a paired device the project the list shows', async () => {
    await open({}, HERE, false, [], { shownProjects: () => ['acme-shop'] });
    shown!.open('new-schedule');
    await vi.advanceTimersByTimeAsync(0);

    const name = host.querySelector<HTMLInputElement>('#settings-new-name')!;

    name.value = 'nightly';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    press('Create');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect((checked() as { schedules?: unknown }).schedules).toEqual({ nightly: { projectKey: 'acme-shop' } });
  });

  it('renames the key after a confirm that says machines sharing it stop sharing it, shows a refusal in the dialog, and opens the renamed project', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront' } } });
    await projectPage('acme-storefront');
    press('Rename key…');
    await vi.advanceTimersByTimeAsync(0);

    const dialog = () => document.querySelector('.settings-ask, [role="dialog"]');
    const key = () => document.querySelector<HTMLInputElement>('[data-action="rename-project-key"]')!;
    const typeKey = (text: string) => {
      key().value = text;
      key().dispatchEvent(new Event('input', { bubbles: true }));
    };

    expect(dialog()?.textContent).toContain('Machines that share this key stop sharing it.');
    expect(document.querySelector<HTMLButtonElement>('[data-action="rename-project-confirm"]')!.disabled).toBe(true);
    links['settings-project-rename'] = { status: 409, body: { errors: ['A pairing another machine made with this one names acme-storefront, so its key cannot change.'] } };
    typeKey('acme-shop');
    document.querySelector<HTMLButtonElement>('[data-action="rename-project-confirm"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.dialog-error')?.textContent).toBe('A pairing another machine made with this one names acme-storefront, so its key cannot change.');
    expect(posts.filter((one) => one.name === 'settings-project-rename').map((one) => [one.body['from'], one.body['to'], one.body['version']])).toEqual([['acme-storefront', 'acme-shop', 'v1']]);

    links['settings-project-rename'] = { status: 200, body: { saved: true, version: 'v2' } };
    document.querySelector<HTMLButtonElement>('[data-action="rename-project-confirm"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('[data-action="rename-project-key"]')).toBeNull();
    // The file is read again; this test's server still answers with the old key, whose page then says so.
    expect(posts.filter((one) => one.name === 'page-settings-read')).toHaveLength(2);
  });

  it('removes a project after a confirm, shows the refusal in the dialog, and reads the file again', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront' }, contoso: { name: 'Contoso' } } });
    await projectPage('contoso');
    press('Remove project…');
    await vi.advanceTimersByTimeAsync(0);

    const confirm = () => document.querySelector<HTMLButtonElement>('[data-action="remove-project-confirm"]');

    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('Remove project Contoso?');
    links['settings-project-remove'] = { status: 409, body: { errors: ['A work item of this project is not done. Mark it done or delete it first.'] } };
    confirm()!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.dialog-error')?.textContent).toBe('A work item of this project is not done. Mark it done or delete it first.');
    expect(posts.filter((one) => one.name === 'settings-project-remove').map((one) => [one.body['key'], one.body['version']])).toEqual([['contoso', 'v1']]);

    links['settings-project-remove'] = { status: 200, body: { saved: true, version: 'v2' } };
    confirm()!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(confirm()).toBeNull();
    expect(posts.filter((one) => one.name === 'page-settings-read')).toHaveLength(2);
  });

  describe("Settings' project picker", () => {
    const two = {
      projects: { 'acme-shop': { name: 'ACME Shop' }, contoso: { name: 'Contoso' } },
      repos: [
        { name: 'acme/app', folder: 'D:/git/app', projectKey: 'acme-shop' },
        { name: 'contoso/site', folder: 'D:/git/site', projectKey: 'contoso' },
      ],
      sources: { board: { kind: 'github', projectKey: 'acme-shop' }, desk: { kind: 'zoho', projectKey: 'contoso' } },
      playbooks: {
        'acme:triage': { description: 'Sorts it.', kind: 'triage', template: 'Sort it.', projectKey: 'acme-shop' },
        'contoso:triage': { description: 'Sorts it.', kind: 'triage', template: 'Sort it.', projectKey: 'contoso' },
      },
      schedules: { nightly: { playbook: 'contoso:triage', repo: 'contoso/site', projectKey: 'contoso' } },
    };
    const picker = () => host.querySelector<HTMLButtonElement>('[data-action="settings-project"]');
    const pick = async (key: string) => {
      picker()!.click();
      await vi.advanceTimersByTimeAsync(0);
      document.querySelector<HTMLButtonElement>(`.project-menu [data-value="${key}"]`)!.click();
      await vi.advanceTimersByTimeAsync(0);
    };
    /** The navigation's labels with every group open, each up to its first space, as "board (GitHub)" shows as board. */
    const labels = () => {
      let closed: HTMLButtonElement | null;

      while ((closed = host.querySelector<HTMLButtonElement>('.settings-nav-entry.group[aria-expanded="false"]')) !== null) closed.click();
      return texts('.settings-nav-entry .settings-nav-label').map((one) => one!.split(' ')[0]);
    };

    it('offers the projects the list shows that the settings name, then New project…, which opens New project, even with one', async () => {
      await open(two, HERE, true, [], { shownProjects: () => ['contoso'] });
      expect(picker()?.getAttribute('aria-label')).toBe('Project: Contoso');
      // Only Contoso's entries are listed and edited.
      expect(labels()).toContain('desk');
      expect(labels()).not.toContain('board');
      picker()!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(texts('.project-menu .menu-row')).toEqual(['COContoso', 'New project…']);
      document.querySelector<HTMLButtonElement>('.project-menu [data-action="settings-new-project"]')!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('New project');
      // A project created while the list shows another: Project is current on its page.
      const box = host.querySelector<HTMLInputElement>('#settings-new-name')!;

      box.value = 'demo-app';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      press('Create');
      await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
      expect(texts('.settings-detail')[0]).toBe('Key: demo-app. Rename key changes it on this machine only.');
      expect(host.querySelector('.settings-nav-entry.current .settings-nav-label')?.textContent).toBe('Project');

      await open(two, HERE, true, [], { shownProjects: () => ['contoso', 'acme-shop', 'demo-app'] });
      picker()!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect([...document.querySelectorAll('.project-menu [data-value]')].map((one) => one.getAttribute('data-value'))).toEqual(['contoso', 'acme-shop']);
    });

    it('is drawn on a paired device only while the list shows several projects, with no New project…', async () => {
      await open({}, HERE, false, [], { shownProjects: () => ['contoso'] });
      expect(picker()).toBeNull();

      await open({}, HERE, false, [], { shownProjects: () => ['contoso', 'acme-shop'], listedProject: (key) => (key === 'contoso' ? { key, name: 'Contoso', color: 'teal', abbreviation: 'CT' } : { key, name: 'Acme Shop' }) });
      picker()!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect([...document.querySelectorAll('.project-menu .menu-row')].map((one) => one.getAttribute('data-value'))).toEqual(['contoso', 'acme-shop']);
      // A paired device reads no projects from settings, so it draws each tile as the list does.
      expect([...document.querySelectorAll('.project-menu .menu-row')].map((one) => [one.querySelector('.project-tile')?.textContent, one.querySelector('.title')?.textContent, one.querySelector('.project-tile')?.classList.contains('tile-teal')])).toEqual([
        ['CT', 'Contoso', true],
        ['AS', 'Acme Shop', false],
      ]);
    });

    it("lists the picked project's entries and offers only its playbooks and repositories in a source's selects", async () => {
      await open(two, HERE, true, [], { shownProjects: () => ['contoso', 'acme-shop'] });
      await pick('acme-shop');
      expect(labels()).toContain('board');
      expect(labels()).not.toContain('desk');
      expect(labels()).not.toContain('nightly');

      shown!.open('source:board');
      await vi.advanceTimersByTimeAsync(0);

      const options = (field: string) => [...host.querySelectorAll<HTMLOptionElement>(`[data-path="sources.board.${field}"] option`)].map((one) => one.value);

      expect(options('triagePlaybook')).toEqual(['', 'acme:triage']);
      expect(options('repository')).toEqual(['', 'acme/app']);

      shown!.open('repos');
      await vi.advanceTimersByTimeAsync(0);
      expect([...host.querySelectorAll('.settings-row.repo[data-path]')].map((one) => one.getAttribute('data-path'))).toEqual(['repos[0]']);
    });

    it('gives a new entry the picked project, and leaves an entry of the other project for Sessions on a pick', async () => {
      await open(two, HERE, true, [], { shownProjects: () => ['contoso', 'acme-shop'] });
      shown!.open('schedule:nightly');
      await vi.advanceTimersByTimeAsync(0);
      await pick('acme-shop');
      expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('Sessions');

      shown!.open('repos');
      await vi.advanceTimersByTimeAsync(0);
      press('Add repository');
      await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
      expect((checked() as { repos?: unknown[] }).repos?.at(-1)).toEqual({ projectKey: 'acme-shop', name: '', folder: '' });
      expect([...host.querySelectorAll('.settings-row.repo[data-path]')].map((one) => one.getAttribute('data-path'))).toEqual(['repos[0]', 'repos[2]']);
    });

    it("opens the picked project's page from Work's Project entry, which follows a pick, and a project's page picks it", async () => {
      await open(two, HERE, true, [], { shownProjects: () => ['contoso', 'acme-shop'] });
      await pick('acme-shop');
      entry('Project').click();
      await vi.advanceTimersByTimeAsync(0);
      expect(texts('.settings-detail')[0]).toBe('Key: acme-shop. Rename key changes it on this machine only.');
      await pick('contoso');
      expect(texts('.settings-detail')[0]).toBe('Key: contoso. Rename key changes it on this machine only.');
      expect(host.querySelector('.settings-nav-entry.current .settings-nav-label')?.textContent).toBe('Project');

      await projectPage('acme-shop');
      expect(picker()?.getAttribute('aria-label')).toBe('Project: ACME Shop');
    });
  });
});
