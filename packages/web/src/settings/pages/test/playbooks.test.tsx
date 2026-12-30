import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { getAt } from '../../fields.js';
import { showPseudo, untranslated } from '../../../language/test/showPseudo.js';
import { CHECK_DELAY_MS, settings } from '../../settings.js';
import { harnessSettings } from '../../test/harnessSettings.js';
import { readPlaybook } from '../playbooks.js';

type Answer = { status: number; body: Record<string, unknown> };

const config = (value: unknown, patch: Record<string, unknown> = {}) => ({
  settings: { path: 'C:/home/.volant/settings.json', version: 'v1', value, error: null },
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

describe('Settings playbooks', () => {
  let host: HTMLElement;
  let posts: Array<{ name: string; body: Record<string, unknown> }>;
  let answers: Record<string, Answer | ((body: Record<string, unknown>) => Answer)>;
  const file = {
    sessions: { nodePath: 'node' }, models: { default: { harness: 'claude' } }, harnesses: { codex: { permissionMode: 'bypassPermissions' } },
    playbooks: {
      'dev:build': { description: 'Build it', autoStart: true, requiresWorktree: false, reports: ['done', 'review'], approvalSends: true, template: 'Build {{ticket.title}}.' },
      'dev:triage': { description: 'Sort', kind: 'triage', rates: true, template: 'Classify.' },
      'ops:broken': { description: 'B', color: 'red' },
    },
  };

  beforeEach(() => {
    // A desktop's width, whose navigation opens a group under its entry; the phone's drill-down has tests of its own.
    window.innerWidth = 1280;
    vi.useFakeTimers();
    posts = [];
    answers = { 'page-settings-read': { status: 200, body: config(file, { inUse: { 'dev:build': 2 } }) }, 'page-settings-check': { status: 200, body: { issues: [] } } };
    host = document.createElement('div');
    document.body.replaceChildren(host);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const open = async () => {
    const ended = new AbortController();

    onTestFinished(() => ended.abort());

    const pane = settings(host, {
      signal: ended.signal,
      post: async (name, body) => {
        posts.push({ name, body });
        const answer = answers[name];
        return typeof answer === 'function' ? answer(body) : (answer ?? { status: 404, body: {} });
      },
    });

    pane.open();
    await vi.advanceTimersByTimeAsync(0);
    return pane;
  };
  const texts = (selector: string) => [...host.querySelectorAll(selector)].map((node) => node.textContent);
  const entry = (label: string) => {
    const find = () => [...host.querySelectorAll<HTMLButtonElement>('.settings-nav-entry')].find((one) => one.querySelector('.settings-nav-label')?.textContent === label);

    // A group's entries show once it is open: the lists' groups first, then a namespace's, which opens its table.
    for (const selector of ['.settings-nav-entry.group[aria-expanded="false"]:not([data-page])', '.settings-nav-entry.group[aria-expanded="false"]']) {
      let closed: HTMLButtonElement | null;

      while (find() === undefined && (closed = host.querySelector<HTMLButtonElement>(selector)) !== null) {
        closed.click();
      }
    }

    return find()!;
  };
  const control = <T extends HTMLElement>(path: string) => host.querySelector<T>(`[data-path="${path}"] input, [data-path="${path}"] select, [data-path="${path}"] textarea`)!;
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const checked = () => posts.filter((one) => one.name === 'page-settings-check').at(-1)!.body['settings'] as { playbooks: Record<string, unknown> };
  const pick = (path: string, value: string) => {
    const box = control<HTMLSelectElement>(path);

    box.value = value;
    box.dispatchEvent(new Event('change', { bubbles: true }));
  };
  /** The playbook's Model and harness selector's field. */
  const chooser = () => host.querySelector<HTMLButtonElement>('[data-path="playbook.model"] [data-action="model-picker"]')!;
  /** Opens the selector, unless it is open, and presses `selector` in its list. */
  const choose = async (selector: string) => {
    if (host.querySelector('[data-path="playbook.model"] .mp-menu') === null) chooser().click();
    await settle();
    host.querySelector<HTMLElement>(`[data-path="playbook.model"] ${selector}`)!.click();
    await settle();
  };
  /** A harnesses/status answer: each harness `ready`, listing `models`, each by its ID with no family, so a pick stores its ID. */
  const listing = (models: Record<string, string[]>) => ({
    status: 200,
    body: {
      harnesses: Object.entries(models).map(([id, ids]) => ({
        id, status: 'ready', reason: null, version: '2.0.0', minVersion: '2.0.0', found: 'path', path: `C:/bin/${id}.exe`, signIn: 'Plan', enabled: true, checkedAt: 1_000, detected: 'ready', signedIn: true, override: false,
        mark: { label: id === 'codex' ? 'Codex' : 'Claude', icon: 'M0 0' }, program: { name: id, install: { url: 'https://example.com', command: 'npm i' }, update: 'u', signIn: 's' },
        models: { from: 'listed', at: 1_000, providers: [], models: ids.map((one) => ({ harness: id, id: one, label: one, family: one, coding: null, efforts: [], speeds: [], isDefault: false, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest' })) },
      })),
    },
  });

  it('nests each namespace with its playbooks under Playbooks, then New playbook, marking an entry it cannot read on every group around it', async () => {
    await open();

    // Playbooks starts closed in the project's section, counting its playbooks and carrying the error mark of the one it cannot read.
    const playbooks = host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="playbooks"]')!;

    expect(texts('.settings-nav-heading')).toEqual(['This environment', 'Project', 'All projects', 'App']);
    expect(playbooks.getAttribute('aria-expanded')).toBe('false');
    expect(playbooks.querySelector('.settings-nav-count')?.textContent).toBe('3');
    expect(playbooks.querySelector('.settings-errors')).not.toBeNull();
    expect(host.querySelector('[data-key="playbook:dev:build"]')).toBeNull();
    playbooks.click();
    await settle();
    expect(playbooks.getAttribute('aria-expanded')).toBe('true');
    expect(texts('.settings-nav-children[aria-label="Playbooks"] > .settings-nav-entry .settings-nav-label')).toEqual(['dev', 'ops', '+ New playbook']);
    // A namespace opens its table and its playbooks under it; pressed again there, it closes and the table stays.
    entry('dev').click();
    await settle();
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('dev playbooks');
    expect(texts('.settings-nav-children[aria-label="dev"] .settings-nav-label')).toEqual(['build', 'triage']);
    expect(entry('dev').classList.contains('current')).toBe(true);
    entry('dev').click();
    await settle();
    expect(host.querySelector('.settings-nav-children[aria-label="dev"]')).toBeNull();
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('dev playbooks');
    expect(entry('broken').querySelector('.settings-errors')).not.toBeNull();
    expect(entry('ops').querySelector('.settings-errors')).not.toBeNull();
    expect(entry('build').querySelector('.settings-errors')).toBeNull();

    entry('broken').click();
    await settle();
    expect(texts('.settings-page-inner > .settings-error')).toEqual(['Unknown keys: color.']);
    expect(host.querySelector('.settings-page .settings-message')?.textContent).toBe('Fix or delete this entry in settings.json.');
  });

  it("shows a Codex playbook's sessions setting as auto when settings.json sets no Codex mode, and keeps a playbook's own mode", async () => {
    answers['page-settings-read'] = { status: 200, body: config({ models: { default: { harness: 'codex' } }, playbooks: { 'dev:build': { description: 'Build it', template: 'Build.' }, 'dev:gh': { description: 'Uses gh', permissionMode: 'bypassPermissions', template: 'Ship.' } } }, {}) };
    await open();

    entry('build').click();
    await settle();
    expect(control<HTMLSelectElement>('permissionMode').options[0]!.textContent).toBe('From Models and harnesses: auto');
    expect(control<HTMLSelectElement>('permissionMode').value).toBe('');

    entry('gh').click();
    await settle();
    expect(control<HTMLSelectElement>('permissionMode').value).toBe('bypassPermissions');
  });

  it("draws a task playbook's page: Start and Reports rows, Approve sends while Review is on, the agent's modes, and the template's variables", async () => {
    const opus = { harness: 'claude', id: 'claude-opus-5-5', label: 'Opus 5.5', coding: null, efforts: [], speeds: [], isDefault: true, from: 'catalog', hidden: false, via: 'sign-in', shown: true, rule: 'newest' };
    const ready = (id: string, models: unknown[]) => ({
      id, status: 'ready', reason: null, version: '2.0.0', minVersion: '2.0.0', found: 'path', path: `C:/bin/${id}.exe`, signIn: 'Plan', enabled: true, checkedAt: 1_000, detected: 'ready', signedIn: true, override: false,
      mark: { label: id === 'codex' ? 'Codex' : 'Claude', icon: 'M0 0' }, program: { name: id, install: { url: 'https://example.com', command: 'npm i' }, update: 'u', signIn: 's' },
      models: { from: 'listed', at: 1_000, providers: [], models },
    });

    answers['harnesses/status'] = { status: 200, body: { harnesses: [ready('claude', [opus]), ready('codex', [{ ...opus, harness: 'codex', id: 'gpt-9', label: 'gpt-9', isDefault: false }])] } };
    await open();
    entry('build').click();
    await settle();

    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('dev:build');
    // Start and Reports are sections of switch rows, each with its description; Kind, Return of and Focus page wait under Advanced.
    expect([...host.querySelectorAll('.settings-section-heading')].map((node) => (node.querySelector('.settings-toggle-label') ?? node).textContent)).toEqual(['About', 'Start', 'Review', 'Reports', 'Run as', 'Prompt', 'Advanced']);
    expect(texts('.settings-caption :is(label, .settings-switch-label)')).toEqual(['Description', 'Auto-start', 'Needs a worktree', 'Session concurrency', 'Group changes when ready for review', 'Done', 'Review', 'Worktree', 'Playbook', 'Show "Approve to send"', 'Review before done', 'Approve in a new session', 'Model and harness', 'Permission mode', 'Prompt']);
    expect(host.querySelector('.settings-toggle-summary')?.textContent).toBe('Kind, Rework of, Page to open');
    expect(host.querySelector('.settings-check')).toBeNull();
    expect([...host.querySelectorAll('input[role="switch"]')].map((one) => one.id)).toEqual(['settings-field-autoStart', 'settings-field-requiresWorktree', 'settings-field-groupChanges', 'settings-field-reports_done', 'settings-field-reports_review', 'settings-field-reports_worktree', 'settings-field-reports_playbook', 'settings-field-approvalSends', 'settings-field-reviewBeforeDone', 'settings-field-approveInNewSession']);
    expect([...control<HTMLSelectElement>('permissionMode').options].map((one) => one.textContent)).toEqual(['From Models and harnesses: auto', 'acceptEdits', 'auto', 'bypassPermissions']);
    // One Model and harness selector, which inherits the harness in Models and harnesses and its model, which the server fills in; with none yet, it asks for one.
    expect(chooser().textContent).toBe('Choose a model in Claude');
    expect(host.querySelector('[data-path="template"] .settings-help')?.textContent).toBe('Variables: {{ticket.title}}. Volant Code adds the commands for the checked reports, with stage and link.');

    // Codex offers its own modes and its sessions setting: a model on its segment chooses it.
    await choose('.mp-rail [data-harness="codex"]');
    host.querySelector<HTMLElement>('[data-path="playbook.model"] .mp-row[data-model="gpt-9"]')!.click();
    await settle();
    expect([...control<HTMLSelectElement>('permissionMode').options].map((one) => one.textContent)).toEqual(['From Models and harnesses: bypassPermissions', 'auto', 'bypassPermissions']);

    // Unchecking Review drops Approve sends with it.
    host.querySelector<HTMLInputElement>('#settings-field-reports_review')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(host.querySelector('[data-path="approvalSends"]')).toBeNull();
    expect(checked().playbooks['dev:build']).toEqual({ description: 'Build it', autoStart: true, requiresWorktree: false, reports: ['done'], harness: 'codex', model: 'gpt-9', template: 'Build {{ticket.title}}.' });
    expect(entry('build').querySelector('.settings-dirty')).not.toBeNull();
    expect(entry('dev').querySelector('.settings-dirty')).not.toBeNull();

    // Undoing every edit restores the entry as the file has it, so it is no longer unsaved.
    host.querySelector<HTMLInputElement>('#settings-field-reports_review')!.click();
    await settle();
    host.querySelector<HTMLInputElement>('#settings-field-approvalSends')!.click();
    // Reset, on the list's first line, removes the playbook's harness and model, so it inherits again.
    await choose('[data-action="model-reset"]');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().playbooks['dev:build']).toEqual(file.playbooks['dev:build']);
    expect(entry('build').querySelector('.settings-dirty')).toBeNull();
    expect(host.querySelector('.settings-bar')).toBeNull();
  });

  it('shows Review before done only beside Done and Review, saves it, and drops it with either report', async () => {
    answers['page-settings-save'] = { status: 200, body: { saved: true, version: 'v2' } };
    await open();
    entry('build').click();
    await settle();

    host.querySelector<HTMLInputElement>('#settings-field-reviewBeforeDone')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().playbooks['dev:build']).toEqual({ ...file.playbooks['dev:build'], reviewBeforeDone: true });
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent?.trim() === 'Save')!.click();
    await settle();
    expect((posts.filter((one) => one.name === 'page-settings-save').at(-1)!.body['value'] as { playbooks: Record<string, unknown> }).playbooks['dev:build']).toMatchObject({ reviewBeforeDone: true });

    host.querySelector<HTMLInputElement>('#settings-field-reports_done')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(host.querySelector('[data-path="reviewBeforeDone"]')).toBeNull();
    expect(checked().playbooks['dev:build']).not.toHaveProperty('reviewBeforeDone');
  });

  it('shows Approve in a new session only beside Review, off by default, saves it, and drops it with Review', async () => {
    answers['page-settings-save'] = { status: 200, body: { saved: true, version: 'v2' } };
    await open();
    entry('build').click();
    await settle();

    expect(control<HTMLInputElement>('approveInNewSession').checked).toBe(false);
    expect(host.querySelector('[data-path="approveInNewSession"] .settings-help')?.textContent).toBe('When you press "Approve", Volant Code sends the review\'s prompt to a new session, which does not have the earlier conversation. When off, Volant Code sends the prompt to the session that reported the review, as your next message. Needs "Review".');
    host.querySelector<HTMLInputElement>('#settings-field-approveInNewSession')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().playbooks['dev:build']).toEqual({ ...file.playbooks['dev:build'], approveInNewSession: true });
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent?.trim() === 'Save')!.click();
    await settle();
    expect((posts.filter((one) => one.name === 'page-settings-save').at(-1)!.body['value'] as { playbooks: Record<string, unknown> }).playbooks['dev:build']).toMatchObject({ approveInNewSession: true });

    host.querySelector<HTMLInputElement>('#settings-field-reports_review')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(host.querySelector('[data-path="approveInNewSession"]')).toBeNull();
    expect(checked().playbooks['dev:build']).not.toHaveProperty('approveInNewSession');
  });

  it('shows a playbook listing the earlier approval report with Review checked, and saves an edit of another field with review', async () => {
    const earlier = { ...file.playbooks['dev:build'], reports: ['done', 'approval'] };

    answers['page-settings-read'] = { status: 200, body: config({ ...file, playbooks: { ...file.playbooks, 'dev:build': earlier } }) };
    answers['page-settings-save'] = { status: 200, body: { saved: true, version: 'v2' } };
    await open();
    entry('build').click();
    await settle();

    expect([control<HTMLInputElement>('reports.done').checked, control<HTMLInputElement>('reports.review').checked]).toEqual([true, true]);
    expect(host.querySelector('[data-path="approvalSends"]')).not.toBeNull();
    // Opening it changes nothing, so it is not unsaved.
    expect(entry('build').querySelector('.settings-dirty')).toBeNull();

    const description = control<HTMLInputElement>('description');
    description.value = 'Build it well';
    description.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent?.trim() === 'Save')!.click();
    await settle();

    const saved = posts.filter((one) => one.name === 'page-settings-save').at(-1)!.body['value'] as { playbooks: Record<string, unknown> };
    expect(saved.playbooks['dev:build']).toEqual({ ...earlier, description: 'Build it well', reports: ['done', 'review'] });
  });

  it("shows a triage playbook's few fields, and changing the kind to triage keeps only the description and prompt", async () => {
    await open();
    entry('triage').click();
    await settle();
    expect(texts('.settings-caption :is(label, .settings-switch-label)')).toEqual(['Description', 'Rate priority', 'Classifier instructions']);

    entry('build').click();
    await settle();
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await settle();
    pick('kind', 'triage');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    // The server ignores a triage playbook's task keys and warns of each, so the draft writes none.
    expect(checked().playbooks['dev:build']).toEqual({ description: 'Build it', kind: 'triage', template: 'Build {{ticket.title}}.' });
  });

  it("drops a triage playbook's task keys when its page edits it, and changes a kind the server does not know with the Kind field", async () => {
    answers['page-settings-read'] = {
      status: 200,
      body: config({ playbooks: { 'dev:sort': { description: 'Sort', kind: 'triage', autoStart: true, harness: 'codex', template: 'Classify.' }, 'dev:odd': { description: 'Odd', kind: 'other', template: 'Do.' } } }),
    };
    await open();
    entry('sort').click();
    await settle();
    expect(texts('.settings-caption :is(label, .settings-switch-label)')).toEqual(['Description', 'Rate priority', 'Classifier instructions']);
    control<HTMLInputElement>('rates').click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().playbooks['dev:sort']).toEqual({ description: 'Sort', kind: 'triage', rates: true, template: 'Classify.' });

    entry('odd').click();
    await settle();
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await settle();
    // The Kind field shows the kind as written; the page draws only the fields every playbook has.
    expect(control<HTMLSelectElement>('kind').value).toBe('other');
    expect(host.querySelector('[data-path="autoStart"]')).toBeNull();
    pick('kind', 'task');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().playbooks['dev:odd']).toEqual({ description: 'Odd', autoStart: false, requiresWorktree: false, template: 'Do.' });
  });

  it('shows a field emptied by a change of kind as empty, not as chosen before, on New playbook', async () => {
    answers['harnesses/status'] = listing({ claude: ['opus'] });
    await open();
    entry('Playbooks').click();
    await settle();
    host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="new-playbook"]')!.click();
    await settle();
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await settle();
    await choose('.mp-row[data-model="opus"]');
    expect(chooser().textContent).toBe('opus in Claude');
    pick('kind', 'triage');
    await settle();
    pick('kind', 'task');
    await settle();
    expect(chooser().textContent).toBe('Choose a model in Claude');
  });

  it("writes a playbook's harness, model, effort and speed from its Model and harness selector, and says how to name a model where a harness lists none", async () => {
    const model = (id: string, patch: Record<string, unknown>) => ({ harness: 'codex', id, label: id, coding: null, efforts: [], speeds: [], isDefault: false, from: 'listed', hidden: false, via: null, shown: true, rule: 'newest', ...patch });
    const state = (id: string, models: unknown[]) => ({
      id, status: 'ready', reason: null, version: '2.0.0', minVersion: '2.0.0', found: 'path', path: `C:/bin/${id}.exe`, signIn: 'Plan', enabled: true, checkedAt: 1_000, detected: 'ready', signedIn: true, override: false,
      mark: { label: id === 'codex' ? 'Codex' : 'Claude', icon: 'M0 0' }, program: { name: id, install: { url: 'https://example.com', command: 'npm i' }, update: 'u', signIn: 's' },
      models: { from: 'listed', at: 1_000, providers: [{ id: 'openai', label: 'OpenAI' }], models },
    });

    // The older generation's own switch shows it, so it can be picked.
    answers['page-settings-read'] = { status: 200, body: config({ ...file, harnesses: { ...file.harnesses, codex: { ...file.harnesses.codex, models: { 'gpt-6.1': 'shown' } } } }, { inUse: { 'dev:build': 2 } }) };
    answers['harnesses/status'] = { status: 200, body: { harnesses: [state('claude', []), state('codex', [model('gpt-6.2', { label: 'GPT 6.2', family: 'gpt', provider: 'openai', efforts: ['medium', 'high'], defaultEffort: 'medium', isDefault: true }), model('gpt-6.1', { label: 'GPT 6.1', family: 'gpt', provider: 'openai' })])] } };
    await open();
    entry('build').click();
    await settle();
    // The page reads the harnesses' models when it first shows.
    expect(posts.filter((one) => one.name === 'harnesses/status').map((one) => one.body)).toEqual([{ refresh: 'stale' }]);

    // GPT 6.2 on Codex's segment, the model Codex marks, stores Codex and follows its family; Effort, under the models, sets the effort.
    await choose('.mp-rail [data-harness="codex"]');
    host.querySelector<HTMLElement>('[data-path="playbook.model"] .mp-row[data-model="gpt-6.2"]')!.click();
    await settle();
    await choose('.mp-dots[aria-label="Effort"] button[data-value="high"]');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().playbooks['dev:build']).toEqual({ ...file.playbooks['dev:build'], harness: 'codex', model: { follow: 'gpt' }, effort: 'high' });
    expect(chooser().textContent).toBe('GPT 6.2 · High in Codex');

    // An older one, shown with every generation, is pinned by its ID.
    await choose('.mp-row[data-model="gpt-6.1"]');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().playbooks['dev:build']).toMatchObject({ harness: 'codex', model: 'gpt-6.1' });

    // The list, still open after the pick, shows the harness the playbook chose; Claude, which lists no models here, says how to name one.
    expect(host.querySelector('[data-path="playbook.model"] .mp-rail [aria-pressed="true"]')?.getAttribute('data-harness')).toBe('codex');
    host.querySelector<HTMLElement>('[data-path="playbook.model"] .mp-rail [data-harness="claude"]')!.click();
    await settle();
    expect(host.querySelector('[data-path="playbook.model"] .mp-note:not(.mp-lead)')?.textContent).toBe('Claude shows no models yet. Settings › Models and harnesses lists the models.');
  });

  it("writes a playbook's session concurrency as a whole number, leaves it out when emptied, and shows the server's error on the field", async () => {
    answers['page-settings-check'] = (body) => {
      const value = getAt(body['settings'] as never, 'playbooks.dev:build.concurrency');

      return { status: 200, body: { issues: typeof value === 'string' ? [{ path: 'playbooks.dev:build.concurrency', message: 'playbooks.dev:build: concurrency must be a whole number of at least 1.', scope: 'playbook' }] : [] } };
    };
    await open();
    entry('build').click();
    await settle();
    const type = async (text: string) => {
      const box = control<HTMLInputElement>('concurrency');

      box.value = text;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    };

    expect(control<HTMLInputElement>('concurrency').placeholder).toBe('No limit');
    await type('2');
    expect(checked().playbooks['dev:build']).toEqual({ ...file.playbooks['dev:build'], concurrency: 2 });
    await type('two');
    expect(checked().playbooks['dev:build']).toMatchObject({ concurrency: 'two' });
    // Its error waits until the field is left.
    control('concurrency').dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await settle();
    expect(host.querySelector('[data-path="concurrency"] .settings-field-error')?.textContent).toBe('Use a whole number of at least 1.');
    await type('');
    expect(checked().playbooks['dev:build']).toEqual(file.playbooks['dev:build']);
    expect(entry('build').querySelector('.settings-dirty')).toBeNull();
  });
  it('places a playbook error on the field it names and the template, and the rest at the top of its page', async () => {
    const issue = (key: string, message: string) => ({ path: `playbooks.dev:build${key}`, message: `playbooks.dev:build: ${message}`, scope: 'playbook' });

    answers['page-settings-check'] = { status: 200, body: { issues: [issue('.reports', 'reports must list known reports.'), issue('.template', 'Unknown template variable: nope.'), issue('', 'Something else.')] } };
    await open();
    entry('build').click();
    await settle();

    expect(host.querySelector('[data-path="template"] .settings-field-error')?.textContent).toBe('Unknown template variable: nope.');
    // An error that starts with no field's key, such as one about the reports, shows at the top of the page.
    expect(texts('.settings-page-inner > .settings-error')).toEqual(['reports must list known reports.', 'Something else.']);
    expect(host.querySelectorAll('[data-path^="reports."] .settings-field-error')).toHaveLength(0);
    expect(entry('Sessions').querySelector('.settings-errors')).toBeNull();
  });

  it("shows every text of its own in the page's language, on a namespace's table, a playbook's page and New playbook", async () => {
    // The playbooks' names and descriptions, and the permission modes' IDs.
    const OWN = /^((build|triage)(: \[.*\])?|dev:build|Build it|Sort|acceptEdits|auto|bypassPermissions)$/;

    showPseudo();

    const pane = await open();

    for (const page of ['namespace:dev', 'playbook:dev:build', 'new-playbook']) {
      pane.open(page);
      await vi.advanceTimersByTimeAsync(0);
      expect(host.querySelector('.settings-page-heading')?.textContent, page).toBeTruthy();
      expect(untranslated(host.querySelector('.settings-page')!, '.settings-page-heading, textarea, [data-action="model-picker"]').filter((text) => !OWN.test(text)), page).toEqual([]);
    }
  });

  it("edits a namespace's playbooks in a table: Start, Reports with Sends only beside Review, and Rates, with each row's dot and errors", async () => {
    answers['page-settings-check'] = (body) => ({ status: 200, body: { issues: getAt(body['settings'] as never, 'playbooks.dev:triage.rates') === undefined ? [{ path: 'playbooks.dev:triage.rates', message: 'playbooks.dev:triage: rates is off.', scope: 'playbook' }] : [] } });
    await open();
    entry('dev').click();
    await settle();

    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('dev playbooks');
    expect(texts('.settings-table thead tr:first-child th')).toEqual(['', 'Start', 'Reports', '']);
    expect(texts('.settings-table thead tr:last-child th')).toEqual(['Name', 'Auto-start', 'Needs a worktree', 'Done', 'Review', 'Show "Approve to send"', 'Review before done', 'Approve in a new session', 'Worktree', 'Playbook', 'Rate priority']);

    const row = (name: string) => host.querySelector(`tbody[data-playbook="${name}"]`)!;
    const box = (name: string, label: string) => [...row(name).querySelectorAll<HTMLInputElement>('input')].find((input) => input.getAttribute('aria-label')?.endsWith(`: ${label}`)) ?? null;

    expect(box('dev:triage', 'Auto-start')).toBeNull();
    expect(box('dev:build', 'Rate priority')).toBeNull();
    expect(box('dev:build', 'Show "Approve to send"')!.checked).toBe(true);
    expect([box('dev:build', 'Review before done')!.checked, box('dev:build', 'Review before done')!.disabled]).toEqual([false, false]);
    box('dev:build', 'Review before done')!.click();
    await settle();
    expect(box('dev:build', 'Review before done')!.checked).toBe(true);
    expect([box('dev:build', 'Approve in a new session')!.checked, box('dev:build', 'Approve in a new session')!.disabled]).toEqual([false, false]);
    box('dev:build', 'Approve in a new session')!.click();
    await settle();
    expect(box('dev:build', 'Approve in a new session')!.checked).toBe(true);

    box('dev:build', 'Review')!.click();
    await settle();
    expect(box('dev:build', 'Show "Approve to send"')!.checked).toBe(false);
    expect(box('dev:build', 'Show "Approve to send"')!.disabled).toBe(true);
    expect([box('dev:build', 'Review before done')!.checked, box('dev:build', 'Review before done')!.disabled]).toEqual([false, true]);
    expect([box('dev:build', 'Approve in a new session')!.checked, box('dev:build', 'Approve in a new session')!.disabled]).toEqual([false, true]);
    box('dev:build', 'Needs a worktree')!.click();
    box('dev:triage', 'Rate priority')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().playbooks['dev:build']).toMatchObject({ reports: ['done'], requiresWorktree: true });
    expect(row('dev:build').querySelector('.settings-dirty')).not.toBeNull();
    expect(row('dev:triage').querySelector('.settings-field-error')?.textContent).toBe('rates is off.');

    row('dev:triage').querySelector<HTMLButtonElement>('button.link')!.click();
    await settle();
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('dev:triage');
  });

  it("shows a playbook's Auto-start off and fixed while Sessions' Auto-start is off, keeping its stored value until that is on again", async () => {
    answers['page-settings-read'] = { status: 200, body: config({ ...file, sessions: { nodePath: 'node', autoStart: false } }) };
    await open();
    entry('dev').click();
    await settle();

    const cell = () => host.querySelector<HTMLInputElement>('tbody[data-playbook="dev:build"] input[aria-label$=": Auto-start"]')!;

    expect([cell().checked, cell().disabled]).toEqual([false, true]);
    expect(host.querySelector('.settings-table thead tr:last-child th:nth-child(2)')?.getAttribute('data-tip')).toBe('Off while Settings › Sessions › Auto-start is off. To let Volant Code start work items automatically, turn on that setting.');

    entry('build').click();
    await settle();
    expect([control<HTMLInputElement>('autoStart').checked, control<HTMLInputElement>('autoStart').disabled]).toEqual([false, true]);
    expect(host.querySelector('[data-path="autoStart"] .settings-help')?.textContent).toBe('Off while Settings › Sessions › Auto-start is off. To let Volant Code start work items automatically, turn on that setting.');

    // An unrelated edit saves the playbook with its own Auto-start as stored.
    control<HTMLInputElement>('requiresWorktree').click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().playbooks['dev:build']).toMatchObject({ autoStart: true, requiresWorktree: true });

    entry('Sessions').click();
    await settle();
    control<HTMLInputElement>('sessions.autoStart').click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    entry('build').click();
    await settle();
    expect([control<HTMLInputElement>('autoStart').checked, control<HTMLInputElement>('autoStart').disabled]).toEqual([true, false]);
  });

  it('New playbook takes a namespace and a name, keeps its fields out of the file until Create, and Delete asks naming the open work items', async () => {
    await open();
    entry('+ New playbook').click();
    await settle();

    const type = (selector: string, text: string) => {
      const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;

      field.value = text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const press = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent?.trim() === label)!.click();

    type('[data-path="description"] input', 'Review it');
    expect(host.querySelector('.settings-bar')).toBeNull();
    press('Create');
    await settle();
    expect(host.querySelector('[data-path="new-name"] .settings-field-error')?.textContent).toBe('The namespace and the name must be lowercase letters, digits and hyphens.');
    type('#settings-new-namespace', 'dev');
    type('#settings-new-name', 'build');
    expect(host.querySelector('[data-path="new-name"] .settings-field-error')?.textContent).toBe('A playbook named dev:build already exists.');
    type('#settings-new-name', 'review');
    press('Create');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('dev:review');
    expect(checked().playbooks['dev:review']).toEqual({ description: 'Review it', autoStart: false, requiresWorktree: false, template: '' });

    entry('build').click();
    await settle();
    press('Remove playbook…');
    await settle();
    expect(host.querySelector('.settings-ask .dialog-title')?.textContent).toBe('Remove playbook dev:build?');
    expect(host.querySelector('.settings-ask .dialog-detail')?.textContent).toBe('2 open work items use this playbook. The playbook will be removed from settings.json when you save.');
    press('Cancel');
    await settle();
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('dev:build');
    expect(document.activeElement?.textContent).toBe('Remove playbook…');
    press('Remove playbook…');
    await settle();
    [...host.querySelectorAll<HTMLButtonElement>('.settings-ask button')].find((one) => one.textContent === 'Remove')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    // The project's General page shows, Sessions while the settings name no project.
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('Sessions');
    expect(document.activeElement).toBe(host.querySelector('.settings-page-heading'));
    expect('dev:build' in checked().playbooks).toBe(false);
  });
});

describe('readPlaybook', () => {
  it('reads an empty model and an older build\'s "default" as unset, so a save never writes them back', () => {
    for (const model of ['', 'default', ' ']) expect(readPlaybook({ description: 'Fix it', template: 'Fix.', model }).fields).toMatchObject({ model: null });
    expect(readPlaybook({ description: 'Fix it', template: 'Fix.', model: 'claude-opus-5-5' }).fields).toMatchObject({ model: 'claude-opus-5-5' });
  });

  it('reads the earlier approval report as review, listed once', () => {
    expect(readPlaybook({ description: 'Fix it', template: 'Fix.', reports: ['approval', 'done', 'review'] }).fields).toMatchObject({ reports: ['review', 'done'] });
  });
});
