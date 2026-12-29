import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { CHECK_DELAY_MS, settings } from '../../settings.js';
import type { SettingsDeps } from '../../settings.js';
import { t } from '../../../language/pageTexts.js';
import { showPseudo, untranslated } from '../../../language/test/showPseudo.js';
import { joinable, projectJoins } from '../projects.js';
import { harnessSettings } from '../../test/harnessSettings.js';

type Answer = { status: number; body: Record<string, unknown> };

const config = (value: unknown, patch: Record<string, unknown> = {}) => ({
  settings: { path: 'C:/home/.volant/settings.json', version: 'v1', value, error: null },
  problem: null,
  harnessSettings: harnessSettings({ claude: ['acceptEdits', 'auto', 'bypassPermissions'], codex: ['auto', 'bypassPermissions'] }),
  harnesses: ['claude', 'codex'],
  harnessLabels: { claude: 'Claude', codex: 'Codex' },
  templateVariables: ['ticket.title'],
  sourceKinds: ['github', 'zoho', 'forum'],
  inUse: {},
  enabled: {},
  configDir: 'C:/home/.volant',
  ...patch,
});

const HERE = { id: '6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f', address: 'https://pc.example.ts.net', unserved: null, copiedFrom: null };
const OTHER = { id: 'b2e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b', address: 'https://laptop.example.ts.net' };

describe("Settings › a project's General page", () => {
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

  const open = async (file: Record<string, unknown>, environment: Record<string, unknown> = HERE, local = true, issues: unknown[] = [], extra: Partial<SettingsDeps> = {}, patch: Record<string, unknown> = {}) => {
    const answers: Record<string, Answer> = {
      'page-settings-read': { status: 200, body: config({ sessions: { nodePath: 'node' }, ...file }, { ...(local ? { environment } : {}), ...patch }) },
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
  const buttons = () => texts('.settings-page button').map((one) => one?.trim());
  /** A value row's value, by the row's key, such as `settings-project-manager`. */
  const value = (row: string) => host.querySelector(`[data-key="${row}"] .settings-value-text`)?.textContent;
  /** A row's help, behind its info icon. */
  const help = (row: string) => host.querySelector(`[data-key="${row}"] .settings-help-popover`)?.textContent;

  it("shows every text of its own in the page's language, on a project's page and on New project", async () => {
    showPseudo();
    await open({ projects: { app: { name: 'ACME' } } });

    for (const page of ['project:app', 'new-project']) {
      shown!.open(page);
      await vi.advanceTimersByTimeAsync(0);
      expect(host.querySelector('.settings-page'), page).not.toBeNull();
      expect(untranslated(host.querySelector('.settings-page')!, '.settings-value-text.mono, code, .color-swatches, .settings-letter').filter((text) => !/^(ACME|AC|app)$/.test(text)), page).toEqual([]);
    }
  });

  it('offers New project while there is none, and Create adds it named by its key and managed by this environment', async () => {
    await open({ sources: { github: { kind: 'github' } } });
    entry('+ New project').click();
    await vi.advanceTimersByTimeAsync(0);

    // This environment's ID and address are on its own page, not here.
    expect(host.querySelector('[data-key="settings-environment-id"]')).toBeNull();
    expect(texts('.settings-note')).toEqual([]);

    const box = host.querySelector<HTMLInputElement>('#settings-new-name')!;

    box.value = 'acme-storefront';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    press('Create');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);

    expect(checked().projects).toEqual({ 'acme-storefront': { name: 'acme-storefront', managedBy: { id: HERE.id, address: HERE.address } } });
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('General');
    // The key and the managing environment are rows, each with its action beside it; a fact is no warning.
    expect([value('settings-project-key'), value('settings-project-manager')]).toEqual(['acme-storefront', 'This environment']);
    expect(texts('.settings-note')).toEqual([]);
    // Once a project exists, its section starts with its General page, and New project moves to the picker's menu.
    expect(texts('.settings-nav-entry .settings-nav-label')[0]).toBe('General');
    expect(texts('.settings-nav-entry .settings-nav-label')).not.toContain('+ New project');
    expect(host.querySelector('.settings-nav-entry.current .settings-nav-label')?.textContent).toBe('General');
    expect(buttons()).not.toContain('Use this environment');
    // Rename… on the unsaved project asks once, saying it saves first, then saves and renames.
    press('Rename…');
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.settings-ask .dialog-detail')?.textContent).toContain('Your other changes will be saved first.');

    const key = document.querySelector<HTMLInputElement>('[data-action="rename-project-key"]')!;

    key.value = 'acme-shop';
    key.dispatchEvent(new Event('input', { bubbles: true }));
    links['page-settings-save'] = { status: 200, body: { saved: true, version: 'v2' } };
    links['settings-project-rename'] = { status: 200, body: { saved: true, version: 'v3' } };
    document.querySelector<HTMLButtonElement>('[data-action="rename-project-confirm"]')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(posts.map((one) => one.name).filter((name) => name === 'page-settings-save' || name === 'settings-project-rename')).toEqual(['page-settings-save', 'settings-project-rename']);
    expect(posts.find((one) => one.name === 'settings-project-rename')?.body).toMatchObject({ from: 'acme-storefront', to: 'acme-shop' });
  });

  it("joins a project another environment runs on a machine with none: its key and name, managed by the environment its definition names", async () => {
    // The laptop runs ACME, which names the desk as its manager, and the build box runs Home lab, which names none, so the build box manages it.
    const header = (project: { key: string; name: string; managedBy: string | null; color?: string; abbreviation?: string }) => ({ notices: [], sources: [], repos: [], autoStart: true, harnesses: [], project });
    const reached = (address: string, id: string, own = false, connected = true) => ({ environment: { address, own }, link: { id: () => id, connected: () => connected } });
    const headers: Record<string, ReturnType<typeof header>> = {
      [OTHER.address]: header({ key: 'acme-storefront', name: 'ACME Storefront', managedBy: 'desk-id', color: 'pink', abbreviation: 'AS' }),
      'https://build.example.ts.net': header({ key: 'home-lab', name: 'Home lab', managedBy: null }),
      // A color this build does not know, as from a newer server, which Join leaves out.
      'https://desk.example.ts.net': header({ key: 'harbor', name: 'BlueHarbor', managedBy: 'desk-id', color: 'orange' }),
      // A key in another form, which Join refuses.
      'https://odd.example.ts.net': header({ key: 'odd.key', name: 'Odd', managedBy: 'nas-id' }),
    };
    const catalog = projectJoins({ all: () => [reached('https://pc.example.ts.net', HERE.id, true), reached(OTHER.address, OTHER.id), reached('https://desk.example.ts.net', 'desk-id'), reached('https://build.example.ts.net', 'build-id'), reached('https://odd.example.ts.net', 'odd-id'), reached('https://nas.example.ts.net', 'nas-id', false, false)] }, (address) => headers[address] ?? null);

    await open({}, HERE, true, [], { catalog: () => catalog, peer: () => async () => ({ status: 200, body: config({}) }) });
    entry('+ New project').click();
    await vi.advanceTimersByTimeAsync(0);

    // A manager the page does not reach is named by its ID alone, with no remembered address.
    expect(catalog.find((one) => one.key === 'odd.key')?.managedBy).toEqual({ id: 'nas-id' });
    expect(catalog.find((one) => one.key === 'harbor')).not.toHaveProperty('color');
    expect(texts('.join-row .join-row-text code')).toEqual(['acme-storefront', 'harbor', 'home-lab', 'odd.key']);
    expect(texts('.join-row .join-row-text')).toEqual(['ACME Storefrontacme-storefront, managed by desk', 'BlueHarborharbor, managed by desk', 'Home labhome-lab, managed by build', 'Oddodd.key, managed by environment nas-id']);
    host.querySelector<HTMLButtonElement>('.join-row[data-key="odd.key"] [data-action="join-project"]')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect([host.querySelector('.settings-page-heading')?.textContent, host.querySelector('.settings-bar')]).toEqual(['New project', null]);
    host.querySelector<HTMLButtonElement>('.join-row[data-key="acme-storefront"] [data-action="join-project"]')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);

    // Join copies the tile's color and abbreviation with the name.
    expect(checked().projects).toEqual({ 'acme-storefront': { name: 'ACME Storefront', color: 'pink', abbreviation: 'AS', managedBy: { id: 'desk-id', address: 'https://desk.example.ts.net' } } });
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('General');
    expect([value('settings-project-manager'), help('settings-project-manager')]).toEqual(['desk', "Environment desk-id at https://desk.example.ts.net. The managing environment checks the project's sources for new tickets, triages new tickets and runs the project's schedules. When \"Auto-start\" is on, the managing environment can also start work items automatically. Every other environment runs only the work items you start on that environment."]);
    // The warning asks for the sources while the project has none here.
    // The laptop gave the settings, since the desk, its manager, does not list the project.
    expect(texts('.settings-note')).toEqual(['Nothing was copied from laptop.', "desk will be the project's managing environment.", 'Nothing will be saved until you select "Save".', t('settings.project.noSources.note')]);
  });

  it('offers to join, beside the projects this machine runs, only those it does not run', () => {
    const join = (key: string) => ({ key, name: key, managedBy: { id: 'desk-id' }, machine: 'desk', from: { address: 'https://desk.example.ts.net', name: 'desk' } });
    const state = { catalog: () => [join('acme-storefront'), join('contoso')], projectKeys: ['contoso'] };

    expect(joinable(state).map((one) => one.key)).toEqual(['acme-storefront']);
  });

  it("shows this environment on its General page under its tailnet name with its system's mark, its build and system, and keeps the icon chosen from the grid, or says why not", async () => {
    let icon: 'windows' | 'house' = 'windows';
    const setIcon = vi.fn(async (chosen: 'house') => (chosen === 'house' && setIcon.mock.calls.length > 1 ? 'The store is read-only.' : ((icon = chosen), null)));

    await open({}, { ...HERE, os: 'Windows 11 Pro 10.0.26100 · x64' }, true, [], { machine: { get: () => ({ name: 'This computer', icon }), build: () => '4e1b07c2d9a35f60', setIcon: setIcon as never } });
    shown!.open('environment');
    await vi.advanceTimersByTimeAsync(0);
    const row = () => host.querySelector('.environment-row')!;
    const trigger = () => row().querySelector<HTMLButtonElement>('[data-action="environment-icon"]')!;
    const cells = () => [...host.querySelectorAll<HTMLButtonElement>('.environment-row .icon-choice')];

    // The bar names the machine as a project's page names the project; Sessions no longer shows it.
    expect([texts('.settings-nav-heading')[0], texts('.settings-main-head :is(.settings-crumb, .settings-title)')]).toEqual(['This environment', ['pc', 'General']]);
    expect(host.querySelector('.settings-main-head .settings-crumb .machine-icon')?.getAttribute('data-icon')).toBe('windows');
    expect([row().querySelector('.environment-row-name')?.textContent, trigger().textContent, trigger().getAttribute('aria-label')]).toEqual(['pc', 'Windows', 'Icon: Windows']);
    expect([value('settings-environment-build'), value('settings-environment-os')]).toEqual(['4e1b07c2d9a35f60', 'Windows 11 Pro 10.0.26100 · x64']);

    // The grid: the systems' marks, then Lucide's, the chosen one checked and the one Tab stop, which takes the focus as it opens.
    trigger().click();
    await vi.advanceTimersByTimeAsync(0);
    expect(cells().map((one) => one.getAttribute('aria-label'))).toEqual(['Windows', 'macOS', 'Linux', 'Desktop', 'Laptop', 'Server', 'Cloud', 'Home', 'Office', 'School', 'Travel', 'Personal', 'Test', 'Build', 'Demo', 'Shared']);
    expect([cells().filter((one) => one.getAttribute('aria-checked') === 'true').map((one) => one.dataset['icon']), cells().filter((one) => one.tabIndex === 0).map((one) => one.dataset['icon']), document.activeElement === cells()[0]]).toEqual([['windows'], ['windows'], true]);

    // The arrow keys move by cell and by row of 8, staying put past the first or last row, Home and End to the ends, and a letter to the next icon named with it.
    const key = (name: string) => (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    const focused = () => (document.activeElement as HTMLElement).dataset['icon'];
    const moves: Array<[string, string | undefined]> = [];

    for (const name of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'End', 'ArrowDown', 'Home', 'ArrowUp', 's', 's', 's']) {
      key(name);
      moves.push([name, focused()]);
    }
    expect(moves).toEqual([['ArrowRight', 'apple'], ['ArrowDown', 'school'], ['ArrowLeft', 'building-2'], ['ArrowUp', 'windows'], ['End', 'users'], ['ArrowDown', 'users'], ['Home', 'windows'], ['ArrowUp', 'windows'], ['s', 'server'], ['s', 'school'], ['s', 'users']]);
    cells().find((one) => one.dataset['icon'] === 'house')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(setIcon).toHaveBeenCalledWith('house');
    expect([row().querySelector('.settings-error'), cells(), trigger().textContent]).toEqual([null, [], 'Home']);

    // A refusal shows under the row.
    trigger().click();
    await vi.advanceTimersByTimeAsync(0);
    cells().find((one) => one.dataset['icon'] === 'house')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(row().querySelector('.settings-error')?.textContent).toBe('The store is read-only.');

    // Sessions keeps only how sessions run.
    shown!.open('sessions');
    await vi.advanceTimersByTimeAsync(0);
    expect([host.querySelector('.environment-row'), host.querySelector('.settings-main-head .settings-crumb'), [...host.querySelectorAll('[data-path]')].map((one) => one.getAttribute('data-path'))]).toEqual([null, null, ['sessions.concurrency', 'sessions.autoStart', 'sessions.artifactsFolder']]);
  });

  it("sets the tile's color from the swatches, back to Auto, and its abbreviation as the tile keeps it, which the picker's tile shows before Save", async () => {
    await open({ projects: { 'blue-harbor': { name: 'BlueHarbor' }, contoso: { name: 'Contoso' } } });
    await projectPage('blue-harbor');

    const tile = () => host.querySelector('[data-action="settings-project"] .project-tile')!;
    const swatches = () => [...host.querySelectorAll<HTMLButtonElement>('[data-path="projects.blue-harbor.color"] .color-swatch')];
    const box = host.querySelector<HTMLInputElement>('[data-path="projects.blue-harbor.abbreviation"] input')!;

    // Unset: Auto is chosen in the key's color, and the box shows the name's initials as its default.
    expect(swatches().filter((one) => one.getAttribute('aria-checked') === 'true').map((one) => one.dataset['color'])).toEqual(['']);
    expect([tile().textContent, box.placeholder]).toEqual(['BH', 'BH']);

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

  it("saves the projects that may message it, naming in its help the other environments' projects by key", async () => {
    const join = (key: string, name: string) => ({ key, name, managedBy: { id: OTHER.id }, machine: 'laptop', from: { address: OTHER.address, name: 'laptop' } });

    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: HERE } } }, HERE, true, [], { catalog: () => [join('acme-storefront', 'ACME Storefront'), join('harbor', 'BlueHarbor')] });
    await projectPage('acme-storefront');

    const row = host.querySelector<HTMLElement>('[data-path="projects.acme-storefront.messagesFrom"]')!;
    const box = row.querySelector('textarea')!;

    expect(row.textContent).toContain('Projects on the environments this page reaches: harbor (BlueHarbor).');
    box.value = 'harbor\nhome-lab';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().projects?.['acme-storefront']).toMatchObject({ messagesFrom: ['harbor', 'home-lab'] });
  });

  it('shows a project managed elsewhere, and Use this environment names this one', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: OTHER } } }, { id: HERE.id, address: null, unserved: null, copiedFrom: OTHER.id });
    await projectPage('acme-storefront');

    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('General');
    expect([value('settings-project-key'), value('settings-project-manager')]).toEqual(['acme-storefront', 'laptop']);
    expect(help('settings-project-manager')).toBe(`Environment ${OTHER.id} at ${OTHER.address}. The managing environment checks the project's sources for new tickets, triages new tickets and runs the project's schedules. When \"Auto-start\" is on, the managing environment can also start work items automatically. Every other environment runs only the work items you start on that environment.`);
    // With no source here, the one warning asks for them; that the folder was copied is in This environment's Environment ID help.
    expect(texts('.settings-note')).toEqual([t('settings.project.noSources.note')]);
    // The key is a row of its own, not a field.
    expect([...host.querySelectorAll('[data-path]')].map((one) => one.getAttribute('data-path'))).toEqual(['projects.acme-storefront.name', 'projects.acme-storefront.color', 'projects.acme-storefront.abbreviation', 'projects.acme-storefront.messagesFrom', 'projects.acme-storefront.commandFolder', 'projects.acme-storefront.autoStart']);

    // Use this environment sits in its row, a quiet button.
    expect(host.querySelector('[data-key="settings-project-manager"] [data-command="manage-here"]')?.classList.contains('primary')).toBe(false);
    // Taking the role over asks first, naming the manager the page does not reach, and writes at once.
    links['settings-project-manager'] = { status: 200, body: { done: true } };
    press('Use this environment');
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.settings-ask .settings-note')?.textContent).toBe('This page cannot reach laptop, and laptop may still be managing ACME Storefront. Make sure Volant Code is stopped on laptop before you select "Change".');
    document.querySelector<HTMLButtonElement>('[data-action="manager-confirm"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(posts.find((one) => one.name === 'settings-project-manager')?.body).toEqual({ project: 'acme-storefront', managedBy: { id: HERE.id } });
    expect(document.querySelector('.settings-ask')).toBeNull();

    await shown!.open('environment');
    await vi.advanceTimersByTimeAsync(0);
    expect(help('settings-environment-id')).toBe(`This environment's ID, which a project's managing environment names. This Volant Code folder was copied from environment ${OTHER.id} on another computer, so it has its own ID.`);
    expect([value('settings-environment-address'), help('settings-environment-address')]).toEqual(['None', 'Where other environments and devices reach this environment: none while Tailscale is off or has not answered.']);
  });

  it("shows no source of a joined project as off, since only the managing environment's turn on and off", async () => {
    links['links'] = { status: 200, body: { paired: [] } };
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: OTHER } }, sources: { forum: { projectKey: 'acme-storefront' } } }, HERE, true, [], {}, { enabled: { forum: false } });
    await projectPage('acme-storefront');
    expect([texts('.settings-note'), buttons().includes('Turn on sources')]).toEqual([[], false]);
    host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="sources"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('.settings-nav-entry[data-key="source:forum"]')).not.toBeNull();
    expect(host.querySelector('.settings-nav-entry[data-key="source:forum"] .settings-nav-note')).toBeNull();
  });

  describe('choosing the managing environment', () => {
    const DESK = { address: 'https://desk.example.ts.net', id: 'desk-id', name: 'desk', takes: true };
    const LAPTOP = { address: OTHER.address, id: OTHER.id, name: 'laptop', takes: true };
    const row = () => host.querySelector('[data-key="settings-project-manager"]')!;
    const dialog = () => document.querySelector('.settings-ask');
    let sent: Array<[string, unknown]>;
    let answers: Record<string, Answer>;

    /** This environment names itself, and `runners` run the project too; each write answers done unless `answers` says otherwise. */
    const project = async (runners: Array<typeof LAPTOP & { managedBy: string | null }>, managedBy: unknown = HERE) => {
      const post = (name: string) => async (route: string, body: Record<string, unknown>) => (sent.push([name, body['managedBy']]), route === 'settings-project-manager' ? (answers[name] ?? { status: 200, body: { done: true } }) : { status: 404, body: {} });

      sent = [];
      answers = {};
      links['links'] = { status: 200, body: { paired: [] } };
      await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy } } }, HERE, true, [], { runners: () => runners, peer: (address) => post(address) });
      links['settings-project-manager'] = { status: 200, body: { done: true } };
      await projectPage('acme-storefront');
    };
    const choose = async (id: string) => {
      const select = row().querySelector('select')!;

      select.value = id;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(0);
    };
    const confirm = async () => {
      document.querySelector<HTMLButtonElement>('[data-action="manager-confirm"]')!.click();
      await vi.advanceTimersByTimeAsync(0);
    };
    const ownWrites = () => posts.filter((one) => one.name === 'settings-project-manager').length;

    it('hands the role to another environment on every one that runs the project, the new manager last', async () => {
      await project([{ ...LAPTOP, managedBy: HERE.id }, { ...DESK, managedBy: null }]);
      expect([...row().querySelectorAll('option')].map((one) => one.textContent)).toEqual(['This environment', 'laptop', 'desk']);

      await choose(OTHER.id);
      // Nothing changes until the operator confirms.
      expect([row().querySelector('select')!.value, sent, ownWrites()]).toEqual([HERE.id, [], 0]);
      expect(dialog()?.textContent).toContain('"Auto-start" for ACME Storefront will turn off on laptop.');
      await confirm();
      expect([ownWrites(), sent.map(([name]) => name), sent[0]![1]]).toEqual([1, [DESK.address, OTHER.address], { id: OTHER.id, address: OTHER.address }]);
      expect(dialog()).toBeNull();
    });

    it('shows which environments name another manager or none, and sets this one on them', async () => {
      await project([{ ...LAPTOP, managedBy: OTHER.id }, { ...DESK, managedBy: null }]);
      expect(row().querySelector('.warning')?.textContent).toBe('Set to laptop on laptop, Not set on desk');
      press('Set on every environment');
      await vi.advanceTimersByTimeAsync(0);
      // This environment managed it all along, so its auto-start stays.
      expect(dialog()?.textContent).not.toContain('will turn off');
      await confirm();
      expect([sent.map(([name]) => name), ownWrites()]).toEqual([[OTHER.address, DESK.address], 1]);
    });

    it('promotes nobody once an environment refuses, saying which changed, and changes nothing where one is too old', async () => {
      await project([{ ...LAPTOP, managedBy: OTHER.id }, { ...DESK, managedBy: OTHER.id }], OTHER);
      answers[OTHER.address] = { status: 409, body: { error: 'settings.json is not valid JSON.' } };
      await choose('desk-id');
      await confirm();
      expect([sent.map(([name]) => name), dialog()?.querySelector('.settings-error, .dialog-error, [role="alert"]')?.textContent]).toEqual([[OTHER.address], 'The managing environment was changed on pc. Volant Code could not confirm the change on laptop: settings.json is not valid JSON.']);

      await project([{ ...LAPTOP, managedBy: HERE.id, takes: false }]);
      await choose(OTHER.id);
      await confirm();
      expect([sent, ownWrites()]).toEqual([[], 1]);
      expect(dialog()?.textContent).toContain('The managing environment was not changed. First update Volant Code on laptop.');
    });

    it('writes every environment again on a retry, since a file that names the new manager may not be in force', async () => {
      const laptop = { ...LAPTOP, managedBy: OTHER.id as string | null };
      const desk = { ...DESK, managedBy: OTHER.id as string | null };

      await project([laptop, desk], OTHER);
      answers[OTHER.address] = { status: 409, body: { error: 'The source kind forum clashes.' } };
      await choose('desk-id');
      await confirm();
      // The laptop's file names the desk now, and its server still runs the settings before it.
      laptop.managedBy = 'desk-id';
      await confirm();
      expect(sent.map(([name]) => name)).toEqual([OTHER.address, OTHER.address]);
      delete answers[OTHER.address];
      await confirm();
      expect([sent.map(([name]) => name).slice(2), dialog()]).toEqual([[OTHER.address, DESK.address], null]);
    });

    it('asks again, naming it, once an environment that ran the project is no longer reached', async () => {
      const runners = [{ ...LAPTOP, managedBy: OTHER.id }, { ...DESK, managedBy: OTHER.id }];

      await project(runners, OTHER);
      await choose('desk-id');
      runners.shift();
      await confirm();
      expect([sent, ownWrites(), dialog()?.querySelector('.settings-note')?.textContent]).toEqual([[], 0, 'This page cannot reach laptop, and laptop may still be managing ACME Storefront. Make sure Volant Code is stopped on laptop before you select "Change".']);
      await confirm();
      expect([sent.map(([name]) => name), ownWrites(), dialog()]).toEqual([[DESK.address], 1, null]);
    });

    it('keeps naming the chosen environment, and its auto-start note, while that environment is not reached', async () => {
      const desk = { ...DESK, managedBy: OTHER.id };
      const runners = [{ ...LAPTOP, managedBy: OTHER.id }, desk];

      await project(runners, OTHER);
      await choose('desk-id');
      // Another one lost with the chosen one does not rename the question.
      const laptop = runners.shift()!;

      runners.pop();
      await confirm();
      expect([sent, ownWrites(), dialog()?.textContent?.includes('Make desk the managing environment?'), dialog()?.textContent?.includes('will turn off on desk')]).toEqual([[], 0, true, true]);
      expect(dialog()?.textContent).toContain('This page cannot reach desk, or desk no longer runs ACME Storefront. The managing environment was not changed.');
      runners.push(laptop, desk);
      await confirm();
      expect([sent.map(([name]) => name), dialog()]).toEqual([[OTHER.address, DESK.address], null]);
    });

    it('asks again when one comes back as another is lost', async () => {
      const laptop = { ...LAPTOP, managedBy: OTHER.id };
      const box = { address: 'https://box.example.ts.net', id: 'box-id', name: 'box', takes: true, managedBy: OTHER.id };
      const runners = [laptop, box, { ...DESK, managedBy: OTHER.id }];

      await project(runners, OTHER);
      await choose('desk-id');
      runners.splice(0, 1);
      await confirm();
      runners.splice(0, 1, laptop);
      await confirm();
      expect([sent, ownWrites(), dialog()?.querySelector('.settings-note')?.textContent]).toEqual([[], 0, 'This page cannot reach box, and box may still be managing ACME Storefront. Make sure Volant Code is stopped on box before you select "Change".']);
    });

    it('waits while Settings holds unsaved changes, which it never saves', async () => {
      await project([{ ...LAPTOP, managedBy: null }]);

      const box = host.querySelector<HTMLInputElement>('[data-path="projects.acme-storefront.name"] input')!;

      box.value = 'Shop';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
      expect([row().querySelector('select')!.disabled, row().querySelector<HTMLButtonElement>('[data-command="manager-everywhere"]')!.disabled]).toEqual([true, true]);
    });
  });

  describe('copying a project from another environment', () => {
    const join = { key: 'acme-storefront', name: 'ACME Storefront', managedBy: OTHER, machine: 'laptop', from: { address: OTHER.address, name: 'laptop' } };
    const theirs = config({ sources: { board: { kind: 'github', projectKey: 'acme-storefront' } } }, { repos: [{ name: 'acme/app', folder: '/home/alex/app', projectKey: 'acme-storefront' }] });
    const paired = () => (links['links'] = { status: 200, body: { paired: [{ environment: OTHER.id, machine: 'laptop.example.ts.net', pairedAt: 1, usedAt: 1, takesMessages: false, takesWork: false }] } });
    const row = '.join-row[data-key="acme-storefront"]';
    const UPDATE = 'Update Volant Code on this environment and on laptop to the same version, then try again.';
    const joinPage = async () => {
      shown!.open('new-project');
      await vi.advanceTimersByTimeAsync(0);
      host.querySelector<HTMLButtonElement>(`${row} [data-action="join-project"]`)!.click();
      await vi.advanceTimersByTimeAsync(0);
    };

    it("shows the joined project's repositories, without their folders, while another project was picked", async () => {
      const asked: string[] = [];

      paired();
      await open({ projects: { harbor: { name: 'Harbor', managedBy: HERE } }, repos: [{ projectKey: 'harbor', name: 'harbor/app', folder: 'C:/harbor' }] }, HERE, true, [], { catalog: () => [join], shownProjects: () => ['harbor'], peer: (address) => (asked.push(address), async () => ({ status: 200, body: theirs })) });
      await projectPage('harbor');
      await joinPage();
      await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);

      expect(asked).toEqual([OTHER.address]);
      expect(host.querySelector('.settings-page-heading')?.textContent).toBe('Repositories');
      expect([...host.querySelectorAll<HTMLInputElement>('.settings-row.repo input')].map((one) => one.value)).toEqual(['acme/app', '', '', '']);
      expect(texts('.settings-note')[0]).toBe('Settings copied from laptop: 1 source and 1 repository.');
      expect(checked()).toMatchObject({ projects: { harbor: {}, 'acme-storefront': { name: 'ACME Storefront', managedBy: OTHER } }, sources: { board: { kind: 'github' } } });

      press('Discard');
      await vi.advanceTimersByTimeAsync(0);
      expect(texts('.settings-note')).toEqual([]);
    });

    it('changes nothing and says why where the other environment cannot be read', async () => {
      const answers: Array<Answer | null> = [null, { status: 0, body: { error: 'The server did not answer.' } }, { status: 409, body: { error: 'Settings changed format.' } }, { status: 200, body: { ...theirs, settings: { path: '/s', version: 'v1', value: null, error: 'settings.json is not valid JSON.' } } }, { status: 200, body: { ...theirs, problem: 'sources must be an object.' } }, { status: 200, body: { ...theirs, problem: undefined } }];
      const said: Array<string | null | undefined> = [];

      paired();
      await open({}, HERE, true, [], { catalog: () => [join], peer: () => ((answer) => (answer === null ? null : async () => answer))(answers[0]!) });
      while (answers.length > 0) {
        await joinPage();
        said.push(host.querySelector(`${row} .settings-error`)?.textContent);
        answers.shift();
      }

      expect(said).toEqual(['This page cannot reach laptop.', 'The server did not answer.', UPDATE, 'settings.json on laptop has an error: settings.json is not valid JSON.', 'settings.json on laptop has an error: sources must be an object.', 'laptop did not confirm that the settings on laptop are in use. Update Volant Code on laptop, then try again.'].map((why) => `Nothing was copied from laptop. ${why}`));
      expect(host.querySelector('.settings-bar')).toBeNull();
    });

    it("adds to a project here what it lacks and its managing environment, keeping an edit made while it reads, and drops a copy Discard overtook", async () => {
      const answers: Array<(answer: Answer) => void> = [];

      await open({ projects: { 'acme-storefront': { name: 'Shop' } }, sources: { board: { kind: 'github', repo: 'acme/mine', projectKey: 'acme-storefront' } } }, HERE, true, [], { catalog: () => [join], peer: () => () => new Promise((done) => answers.push(done)) });
      await projectPage('acme-storefront');

      const name = (text: string) => {
        const box = host.querySelector<HTMLInputElement>('[data-path="projects.acme-storefront.name"] input')!;

        box.value = text;
        box.dispatchEvent(new Event('input', { bubbles: true }));
      };

      press('Copy settings from laptop');
      name('Shop A');
      press('Discard');
      answers.shift()!({ status: 200, body: theirs });
      await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
      expect([host.querySelector('.settings-page-heading')?.textContent, checked().projects]).toEqual(['General', { 'acme-storefront': { name: 'Shop' } }]);

      press('Copy settings from laptop');
      name('Shop B');
      answers.shift()!({ status: 200, body: theirs });
      await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
      expect(checked()).toMatchObject({ projects: { 'acme-storefront': { name: 'Shop B', managedBy: OTHER } }, sources: { board: { repo: 'acme/mine' } }, repos: [{ name: 'acme/app', folder: '' }] });
    });

    it('offers no copy on the environment that manages the project', async () => {
      await open({ projects: { 'acme-storefront': { name: 'Shop', managedBy: HERE } } }, HERE, true, [], { catalog: () => [join] });
      await projectPage('acme-storefront');
      expect(buttons()).not.toContain('Copy settings from laptop');
    });
  });

  it('says a project with no managing environment named is managed here, and Use this environment names it', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront' } } });
    await projectPage('acme-storefront');

    expect([value('settings-project-manager'), help('settings-project-manager'), texts('.settings-note')]).toEqual(['This environment (not named)', "No managing environment is named, so this environment manages the project. The managing environment checks the project's sources for new tickets, triages new tickets and runs the project's schedules. When \"Auto-start\" is on, the managing environment can also start work items automatically. Every other environment runs only the work items you start on that environment.", []]);
    press('Use this environment');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().projects).toEqual({ 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id, address: HERE.address } } });
  });

  it('offers Use this environment for its own ID at an old address, which it brings up to date', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id, address: 'https://old-name.example.ts.net' } } } });
    await projectPage('acme-storefront');

    // The row says why Use this environment is offered.
    expect(value('settings-project-manager')).toBe('This environment, old address');
    press('Use this environment');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().projects).toEqual({ 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id, address: HERE.address } } });
    expect([value('settings-project-manager'), buttons()]).toEqual(['This environment', expect.not.arrayContaining(['Use this environment'])]);
  });

  it("shows the server's error on managedBy on the project's page, and gives a key in another form no page", async () => {
    const message = "projects.acme-storefront.managedBy.address must be an environment's page address.";

    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id, address: 'http://x' } }, 'Bad.Key': { name: 'Bad' } } }, HERE, true, [{ path: 'projects.acme-storefront.managedBy.address', message, scope: 'file' }]);
    await projectPage('acme-storefront');

    const name = host.querySelector<HTMLInputElement>('[data-path="projects.acme-storefront.name"] input')!;

    name.value = 'Storefront';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);

    // It shows on the Managing environment row, not under Name, without the setting's path.
    expect(host.querySelector('[data-key="settings-project-manager"] .settings-field-error')?.textContent).toBe("Use an environment's page address.");
    expect(host.querySelector('[data-path="projects.acme-storefront.name"] .settings-field-error')).toBeNull();
    expect(texts('.settings-page .settings-error')).toEqual([]);
  });

  it('is not offered on a paired device', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront' } } }, HERE, false);

    // This environment's General is the only one.
    expect(texts('.settings-nav-entry .settings-nav-label').filter((label) => label === 'General')).toHaveLength(1);
    expect(texts('[data-category="project"] .settings-nav-entry .settings-nav-label')).not.toContain('General');
  });

  it('shows Not paired on the Managing environment row while this environment is not paired with it, and pairs there by its code', async () => {
    const pairing = { environment: OTHER.id, machine: 'laptop.example.ts.net', pairedAt: 1, usedAt: 1, takesMessages: false, takesWork: false };

    links['links'] = { status: 200, body: { paired: [] } };
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: OTHER } } });
    await projectPage('acme-storefront');

    const row = () => host.querySelector('[data-key="settings-project-manager"]')!;

    expect(posts.filter((one) => one.name === 'links')).toHaveLength(1);
    // Not paired asks for action, in the warning color, with the code from that machine.
    expect([...row().querySelectorAll('.settings-value-text.warning')].map((one) => one.textContent)).toEqual(['Not paired']);
    expect(row().querySelector('input')?.getAttribute('aria-label')).toBe("Code from laptop's Settings › Devices › Pair an environment…");
    expect(host.querySelector('[data-key="settings-project-pairing"]')).toBeNull();

    // A refused code says why and keeps what was typed.
    const box = row().querySelector<HTMLInputElement>('input')!;

    box.value = 'abcd-efgh';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    links['link-pair-at'] = { status: 409, body: { error: 'That code is wrong or has expired.' } };
    press('Pair');
    await vi.advanceTimersByTimeAsync(0);
    expect(posts.filter((one) => one.name === 'link-pair-at').map((one) => one.body)).toEqual([{ address: OTHER.address, code: 'abcd-efgh', manager: OTHER.id }]);
    expect(row().querySelector('.settings-error')?.textContent).toBe('That code is wrong or has expired.');
    expect(row().querySelector<HTMLInputElement>('input')?.value).toBe('abcd-efgh');

    links['link-pair-at'] = { status: 200, body: { paired: [pairing] } };
    links['links'] = { status: 200, body: { paired: [pairing] } };
    press('Pair');
    await vi.advanceTimersByTimeAsync(0);
    expect([value('settings-project-manager'), row().querySelector('.warning'), row().querySelector('input'), row().querySelector('.settings-error')]).toEqual(['laptop', null, null, null]);
    // Pairing changes nothing in settings.json.
    expect(host.querySelector('.settings-bar')).toBeNull();

    // The other side's Forget shows on the next visit, which lists the pairings again.
    links['links'] = { status: 200, body: { paired: [] } };
    shown!.open('devices');
    await vi.advanceTimersByTimeAsync(0);
    await projectPage('acme-storefront');
    expect([...row().querySelectorAll('.settings-value-text.warning')].map((one) => one.textContent)).toEqual(['Not paired']);
  });

  it('shows no pairing on a project this environment manages', async () => {
    links['links'] = { status: 200, body: { paired: [] } };
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: HERE.id } } } });
    await projectPage('acme-storefront');

    expect(host.querySelector('[data-key="settings-project-manager"] .warning')).toBeNull();
  });

  it('says why the pairings could not be read and reads them again on Try again', async () => {
    links['links'] = { status: 500, body: { error: 'The store is busy.' } };
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront', managedBy: OTHER } } });
    await projectPage('acme-storefront');

    const row = () => host.querySelector('[data-key="settings-project-manager"]')!;

    expect(row().querySelector('.settings-error')?.textContent).toBe('The store is busy.');
    links['links'] = { status: 200, body: { paired: [] } };
    press('Try again');
    await vi.advanceTimersByTimeAsync(0);
    expect([...row().querySelectorAll('.warning')].map((one) => one.textContent)).toEqual(['Not paired']);
  });

  it('joins a project whose managing environment is paired at once, and pairs first in the Join row when it is not', async () => {
    const reached = (address: string, id: string, own = false) => ({ environment: { address, own }, link: { id: () => id, connected: () => true } });
    const header = (key: string, name: string) => ({ notices: [], sources: [], repos: [], autoStart: true, harnesses: [], project: { key, name, managedBy: null } });
    const headers: Record<string, ReturnType<typeof header>> = { [OTHER.address]: header('acme-storefront', 'ACME Storefront'), 'https://desk.example.ts.net': header('harbor', 'Harbor') };
    const catalog = projectJoins({ all: () => [reached(HERE.address, HERE.id, true), reached(OTHER.address, OTHER.id), reached('https://desk.example.ts.net', 'desk-id')] }, (address) => headers[address] ?? null);

    links['links'] = { status: 200, body: { paired: [{ environment: 'desk-id', machine: 'desk.example.ts.net', pairedAt: 1, usedAt: 1, takesMessages: false, takesWork: false }] } };
    await open({}, HERE, true, [], { catalog: () => catalog, peer: () => async () => ({ status: 200, body: config({}) }) });
    entry('+ New project').click();
    await vi.advanceTimersByTimeAsync(0);

    const join = (key: string) => host.querySelector(`.join-row[data-key="${key}"]`)!;

    // The laptop is not paired: Join asks for its code in the row, and Cancel puts Join back.
    join('acme-storefront').querySelector<HTMLButtonElement>('[data-action="join-project"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(join('acme-storefront').querySelector('input')?.getAttribute('aria-label')).toBe("Code from laptop's Settings › Devices › Pair an environment…");
    press('Cancel');
    await vi.advanceTimersByTimeAsync(0);
    expect(join('acme-storefront').querySelector('input')).toBeNull();
    join('acme-storefront').querySelector<HTMLButtonElement>('[data-action="join-project"]')!.click();
    await vi.advanceTimersByTimeAsync(0);

    // A code for another environment is refused, and the row stays open, joining nothing.
    const box = join('acme-storefront').querySelector<HTMLInputElement>('input')!;

    box.value = 'ABCD-EFGH';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    links['link-pair-at'] = { status: 409, body: { error: `laptop.example.ts.net is environment desk-id, not ${OTHER.id}.` } };
    press('Pair and join');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(posts.filter((one) => one.name === 'link-pair-at').map((one) => one.body)).toEqual([{ address: OTHER.address, code: 'ABCD-EFGH', manager: OTHER.id }]);
    expect([join('acme-storefront').querySelector('.settings-error')?.textContent, host.querySelector('.settings-bar')]).toEqual([`laptop.example.ts.net is environment desk-id, not ${OTHER.id}.`, null]);

    links['link-pair-at'] = { status: 200, body: { paired: [{ environment: OTHER.id, machine: 'laptop.example.ts.net', pairedAt: 2, usedAt: 2, takesMessages: false, takesWork: false }] } };
    press('Pair and join');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().projects).toEqual({ 'acme-storefront': { name: 'ACME Storefront', managedBy: { id: OTHER.id, address: OTHER.address } } });
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('General');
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
    expect((checked() as { schedules?: unknown }).schedules).toEqual({ nightly: { projectKey: 'acme-shop', every: 'day' } });
  });

  it('renames the key from its row after a confirm that says environments sharing it stop sharing it, shows a refusal in the dialog, and opens the renamed project', async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront' } } });
    await projectPage('acme-storefront');
    expect(host.querySelector('[data-key="settings-project-key"] [data-command="rename-project"]')?.textContent).toBe('Rename…');
    press('Rename…');
    await vi.advanceTimersByTimeAsync(0);

    const dialog = () => document.querySelector('.settings-ask, [role="dialog"]');
    const key = () => document.querySelector<HTMLInputElement>('[data-action="rename-project-key"]')!;
    const typeKey = (text: string) => {
      key().value = text;
      key().dispatchEvent(new Event('input', { bubbles: true }));
    };

    expect(dialog()?.textContent).toContain('Environments that share this key will stop sharing the project. Its tickets and settings will take the new key on this environment only.');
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

  it("removes a project after a confirm that says what Remove does, shows the refusal in the dialog, and reads the file again on the next project's General page", async () => {
    await open({ projects: { 'acme-storefront': { name: 'ACME Storefront' }, contoso: { name: 'Contoso' } } });
    await projectPage('contoso');
    press('Remove project…');
    await vi.advanceTimersByTimeAsync(0);

    const confirm = () => document.querySelector<HTMLButtonElement>('[data-action="remove-project-confirm"]');

    expect(document.querySelector('[role="alertdialog"]')?.textContent).toBe('Remove project Contoso?The project will be removed from settings.json on this environment. Its done work items will stay stored.CancelRemove');
    links['settings-project-remove'] = { status: 409, body: { errors: ['{{count}} work item of this project is not done. First mark the work item done or delete the work item.'] } };
    confirm()!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.dialog-error')?.textContent).toBe('{{count}} work item of this project is not done. First mark the work item done or delete the work item.');
    expect(posts.filter((one) => one.name === 'settings-project-remove').map((one) => [one.body['key'], one.body['version']])).toEqual([['contoso', 'v1']]);

    links['settings-project-remove'] = { status: 200, body: { saved: true, version: 'v2' } };
    confirm()!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(confirm()).toBeNull();
    expect(posts.filter((one) => one.name === 'page-settings-read')).toHaveLength(2);
    // Contoso was the last, so the one before it shows; this test's server still lists Contoso.
    expect([host.querySelector('.settings-page-heading')?.textContent, value('settings-project-key'), host.querySelector('[data-action="settings-project"]')?.getAttribute('aria-label')]).toEqual(['General', 'acme-storefront', 'Project: ACME Storefront']);
  });

  it("turns the project's Auto-start on or off at once, outside the draft, keeping unsaved changes", async () => {
    const kept = { acme: true, contoso: false };

    links['settings-project-auto-start'] = { status: 200, body: { done: true } };
    await open({ projects: { acme: { name: 'ACME' }, contoso: { name: 'Contoso' }, fresh: { name: 'Fresh' } } }, HERE, true, [], {}, { autoStart: kept });
    const box = (key: string) => host.querySelector<HTMLInputElement>(`[data-path="projects.${key}.autoStart"] input`)!;

    await projectPage('contoso');
    expect(box('contoso').checked).toBe(false);
    // Not in the server's settings yet.
    await projectPage('fresh');
    expect(box('fresh').disabled).toBe(true);
    await projectPage('acme');
    expect(box('acme').checked).toBe(true);

    const name = host.querySelector<HTMLInputElement>('[data-path="projects.acme.name"] input')!;

    name.value = 'ACME Ltd';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    kept.acme = false;
    box('acme').click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(posts.find((one) => one.name === 'settings-project-auto-start')?.body).toMatchObject({ project: 'acme', enabled: false });
    expect(box('acme').checked).toBe(false);
    expect(checked().projects).toEqual({ acme: { name: 'ACME Ltd' }, contoso: { name: 'Contoso' }, fresh: { name: 'Fresh' } });

    links['settings-project-auto-start'] = { status: 409, body: { error: 'This environment does not run the project acme.' } };
    box('acme').click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(host.textContent).toContain('This environment does not run the project acme.');
    expect(box('acme').checked).toBe(false);
  });

  it("shows the project's Auto-start off and fixed while Sessions' Auto-start is off", async () => {
    await open({ projects: { acme: { name: 'ACME' } }, sessions: { nodePath: 'node', autoStart: false } }, HERE, true, [], {}, { autoStart: { acme: true }, autoStartAllowed: false });
    await projectPage('acme');

    const box = host.querySelector<HTMLInputElement>('[data-path="projects.acme.autoStart"] input')!;

    expect([box.checked, box.disabled]).toEqual([false, true]);
  });

  it("shows the project's Auto-start as it holds while a change to Sessions' Auto-start is not saved", async () => {
    await open({ projects: { acme: { name: 'ACME' } } }, HERE, true, [], {}, { autoStart: { acme: true } });
    shown!.open('sessions');
    await vi.advanceTimersByTimeAsync(0);
    host.querySelector<HTMLInputElement>('[data-path="sessions.autoStart"] input')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked()).toMatchObject({ sessions: { autoStart: false } });
    await projectPage('acme');

    const box = host.querySelector<HTMLInputElement>('[data-path="projects.acme.autoStart"] input')!;

    expect([box.checked, box.disabled]).toEqual([true, false]);
  });

  it('names the environment it edits beside its title while the page reaches two or more', async () => {
    let label: string | null = null;

    await open({}, HERE, true, [], { environmentLabel: () => label });
    expect(host.querySelector('#settings-title')?.textContent).toBe('Settings');
    label = 'laptop';
    await open({}, HERE, true, [], { environmentLabel: () => label });
    expect(host.querySelector('#settings-title')?.textContent).toBe('Settings · laptop');
  });

  it('saves unsaved changes before Remove project…, its Cancel, Escape and backdrop doing nothing while it runs', async () => {
    await open({ projects: { acme: { name: 'ACME' }, contoso: { name: 'Contoso' } } });
    await projectPage('contoso');

    const name = host.querySelector<HTMLInputElement>('[data-path="projects.contoso.name"] input')!;

    name.value = 'Contoso Ltd';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    press('Remove project…');
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.settings-ask .dialog-detail')?.textContent).toContain('Your other changes will be saved first.');

    let release: (answer: Answer) => void = () => {};

    links['page-settings-save'] = new Promise<Answer>((resolve) => (release = resolve)) as never;
    links['settings-project-remove'] = { status: 200, body: { saved: true, version: 'v3' } };
    document.querySelector<HTMLButtonElement>('[data-action="remove-project-confirm"]')!.click();
    await vi.advanceTimersByTimeAsync(0);

    const cancel = document.querySelector<HTMLButtonElement>('.settings-ask [data-dismiss]')!;

    expect([cancel.textContent, cancel.disabled]).toEqual(['Cancel', true]);
    cancel.click();
    document.querySelector('.settings-ask')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.querySelector<HTMLElement>('.settings-ask')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.settings-ask')).not.toBeNull();
    release({ status: 200, body: { saved: true, version: 'v2' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(posts.map((one) => one.name)).toEqual(expect.arrayContaining(['page-settings-save', 'settings-project-remove']));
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

    it('offers every project the settings name, whatever the list shows, starting at the first it shows, then New project…, which opens New project', async () => {
      await open(two, HERE, true, [], { shownProjects: () => ['contoso'] });
      // Settings opens on that project's General page, the picker heading its section.
      expect(picker()?.getAttribute('aria-label')).toBe('Project: Contoso');
      // The tooltip is the name, without "Project:".
      expect(picker()?.getAttribute('data-tip')).toBe('Contoso');
      expect(picker()?.closest('.settings-nav-category')?.getAttribute('data-category')).toBe('project');
      expect([host.querySelector('.settings-page-heading')?.textContent, value('settings-project-key')]).toEqual(['General', 'contoso']);
      // The bar names the project, then the page.
      expect(texts('.settings-main-head :is(.settings-crumb, .settings-title)')).toEqual(['COContoso', 'General']);
      // Only Contoso's entries are listed and edited.
      expect(labels()).toContain('desk');
      expect(labels()).not.toContain('board');
      picker()!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(texts('.project-menu .menu-row')).toEqual(['ASACME Shop', 'COContoso', 'New project…']);
      document.querySelector<HTMLButtonElement>('.project-menu [data-action="settings-new-project"]')!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(host.querySelector('.settings-page-heading')?.textContent).toBe('New project');
      // A project created while the list shows another: Project is current on its page.
      const box = host.querySelector<HTMLInputElement>('#settings-new-name')!;

      box.value = 'demo-app';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      press('Create');
      await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
      expect([value('settings-project-key'), picker()?.getAttribute('aria-label')]).toEqual(['demo-app', 'Project: demo-app']);
      expect(host.querySelector('.settings-nav-entry.current .settings-nav-label')?.textContent).toBe('General');

      // The menu lists the settings' projects in their order, those the list leaves out too.
      await open(two, HERE, true, [], { shownProjects: () => ['contoso', 'demo-app'] });
      picker()!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect([...document.querySelectorAll('.project-menu [data-value]')].map((one) => one.getAttribute('data-value'))).toEqual(['acme-shop', 'contoso']);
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

    it("gives a new entry the picked project, and on a pick shows the same page for the new project, its first entry of the same list, or that list's New page", async () => {
      await open(two, HERE, true, [], { shownProjects: () => ['contoso', 'acme-shop'] });
      const heading = () => host.querySelector('.settings-page-heading')?.textContent;

      // ACME Shop has no schedule, so its New schedule; Contoso's only source, desk, for ACME Shop's board; a page of no project stays.
      shown!.open('schedule:nightly');
      await vi.advanceTimersByTimeAsync(0);
      await pick('acme-shop');
      expect(heading()).toBe('New schedule');
      await pick('contoso');
      shown!.open('source:desk');
      await vi.advanceTimersByTimeAsync(0);
      await pick('acme-shop');
      expect(heading()).toBe('board (github)');
      let other = 'contoso';

      for (const [page, title] of [['repos', 'Repositories'], ['sessions', 'Sessions'], ['display', 'Display']] as const) {
        shown!.open(page);
        await vi.advanceTimersByTimeAsync(0);
        await pick(other);
        expect(heading()).toBe(title);
        other = other === 'contoso' ? 'acme-shop' : 'contoso';
      }
      // The bar names the project on its own pages alone.
      expect(host.querySelector('.settings-main-head .settings-crumb')).toBeNull();
      await pick('acme-shop');

      shown!.open('repos');
      await vi.advanceTimersByTimeAsync(0);
      press('Add repository');
      await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
      expect((checked() as { repos?: unknown[] }).repos?.at(-1)).toEqual({ projectKey: 'acme-shop', name: '', folder: '' });
      expect([...host.querySelectorAll('.settings-row.repo[data-path]')].map((one) => one.getAttribute('data-path'))).toEqual(['repos[0]', 'repos[2]']);
    });

    it('on a phone keeps the Settings list, or the list shown, on a pick, and Back from a page goes to its list without changing the project', async () => {
      vi.stubGlobal('screen', { width: 390, height: 844 });
      window.innerWidth = 390;
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      await open(two, HERE, true, [], { shownProjects: () => ['acme-shop'] });

      const box = () => host.querySelector('.settings')!;
      const back = async () => {
        host.querySelector<HTMLButtonElement>('.settings-back')!.click();
        await vi.advanceTimersByTimeAsync(0);
      };

      expect(box().getAttribute('data-drill')).toBe('nav');
      // Having opened General once, a pick from the Settings list stays on the list.
      host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="project:acme-shop"]')!.click();
      await vi.advanceTimersByTimeAsync(0);
      await back();
      await pick('contoso');
      expect([box().getAttribute('data-drill'), picker()?.getAttribute('aria-label')]).toEqual(['nav', 'Project: Contoso']);

      // Inside Sources, a pick stays in Sources, now listing Contoso's.
      host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="sources"]')!.click();
      await vi.advanceTimersByTimeAsync(0);
      await back();
      host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="sources"]')!.click();
      await vi.advanceTimersByTimeAsync(0);
      host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="source:desk"]')!.click();
      await vi.advanceTimersByTimeAsync(0);
      await back();
      expect([box().getAttribute('data-drill'), texts('.settings-nav-heading')]).toEqual(['nav', ['Sources']]);
      await back();
      await pick('acme-shop');
      host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="sources"]')!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(texts('.settings-nav-entry .settings-nav-label')[0]).toBe('board (github)');
      host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="source:board"]')!.click();
      await vi.advanceTimersByTimeAsync(0);
      // The bar shows the project's tile, its name in the tile's tooltip, and the name's own tooltip, which shows while it is cut off.
      expect(['.settings-crumb-icon', '.settings-crumb-name'].map((one) => host.querySelector(`.settings-main-head ${one}`)?.getAttribute('data-tip'))).toEqual(['ACME Shop', 'ACME Shop']);
      await back();
      await back();
      expect([box().getAttribute('data-depth'), picker()?.getAttribute('aria-label')]).toEqual(['0', 'Project: ACME Shop']);
    });

    it("shows the project's General page once one of its sources or schedules is removed", async () => {
      await open(two, HERE, true, [], { shownProjects: () => ['contoso'] });

      for (const [page, label] of [['source:desk', 'Remove source'], ['schedule:nightly', 'Remove schedule']] as const) {
        shown!.open(page);
        await vi.advanceTimersByTimeAsync(0);
        press(label);
        await vi.advanceTimersByTimeAsync(0);
        expect([host.querySelector('.settings-page-heading')?.textContent, value('settings-project-key')]).toEqual(['General', 'contoso']);
      }
    });

    it("opens the picked project's page from its section's General entry, which follows a pick, and a project's page picks it", async () => {
      await open(two, HERE, true, [], { shownProjects: () => ['contoso', 'acme-shop'] });
      await pick('acme-shop');
      host.querySelector<HTMLButtonElement>('[data-category="project"] .settings-nav-entry')!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(value('settings-project-key')).toBe('acme-shop');
      await pick('contoso');
      expect(value('settings-project-key')).toBe('contoso');
      expect(host.querySelector('.settings-nav-entry.current .settings-nav-label')?.textContent).toBe('General');

      await projectPage('acme-shop');
      expect(picker()?.getAttribute('aria-label')).toBe('Project: ACME Shop');
    });
  });
});
