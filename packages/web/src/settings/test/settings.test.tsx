import { SETTINGS_SHAPE } from '@volant/shared/routes/settingsRoutes';
import qrcode from 'qrcode-generator';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { getAt } from '../fields.js';
import { type Answer, CHECK_DELAY_MS, settings } from '../settings.js';
import { config, issue } from './settingsConfig.js';
import { COPIED_MS } from '../../shell/clipboard.js';
import { t } from '../../language/pageTexts.js';
import { showPseudo, untranslated } from '../../language/test/showPseudo.js';
import { expectWorking } from '../../test/working.js';

/** What the settings, the environment and the plugins name themselves. */
const SETTINGS_DATA = '.settings-value-text, .settings-error, [data-action="model-picker"], .mp-field';

/** Whether an SVG's dark squares are the modules of a QR code of `text`, at any error correction level and centered in any quiet zone. */
const encodes = (svg: SVGElement, text: string): boolean => {
  const size = Number(svg.getAttribute('viewBox')!.split(' ')[2]);
  const dark = new Set([...svg.querySelector('path')!.getAttribute('d')!.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map(([, x, y]) => `${x},${y}`));

  return (['L', 'M', 'Q', 'H'] as const).some((level) => {
    const qr = qrcode(0, level);

    qr.addData(text);
    qr.make();

    const count = qr.getModuleCount();
    const quiet = (size - count) / 2;
    const expected = new Set<string>();

    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (qr.isDark(row, col)) {
          expected.add(`${col + quiet},${row + quiet}`);
        }
      }
    }

    return quiet >= 0 && expected.size === dark.size && [...expected].every((one) => dark.has(one));
  });
};

/** A harnesses/status answer whose harnesses list models a selector can pick, each with no family, so a pick stores its ID, and from a model provider, so none is an older generation. */
const pickable = () => {
  const model = (harness: string, id: string, isDefault = false) => ({ harness, id, label: id, provider: harness, coding: null, efforts: [], speeds: [], isDefault, from: 'listed', hidden: false, via: null, shown: true, rule: 'newest' });
  const state = (id: string, models: string[]) => ({
    id, status: 'ready', reason: null, version: '2.0.0', minVersion: '2.0.0', found: 'path', path: `C:/bin/${id}.exe`, signIn: 'Plan', enabled: true, checkedAt: 1_000, detected: 'ready', signedIn: true, override: false,
    mark: { label: id, icon: 'M0 0' }, program: { name: id, install: { url: 'https://example.com', command: 'npm i' }, update: 'u', signIn: 's' },
    models: { from: 'listed', at: 1_000, providers: [], models: models.map((one, index) => model(id, one, index === 0)) },
  });

  return { status: 200, body: { harnesses: [state('claude', ['claude-default', 'opus', 'haiku']), state('codex', ['gpt-default', 'gpt', 'gpt-9'])] } };
};

describe('Settings on the web page', () => {
  let host: HTMLElement;
  let posts: Array<{ name: string; body: Record<string, unknown> }>;
  let answers: Record<string, Answer | ((body: Record<string, unknown>) => Answer | Promise<Answer>)>;

  beforeEach(() => {
    // A desktop's width, whose navigation opens a group under its entry; the phone's drill-down has tests of its own.
    window.innerWidth = 1280;
    vi.useFakeTimers();
    localStorage.clear();
    posts = [];
    answers = { 'page-settings-read': { status: 200, body: config({ sessions: { nodePath: 'node' } }) }, 'page-settings-check': { status: 200, body: { issues: [] } }, 'page-devices': { status: 200, body: { devices: [] } } };
    host = document.createElement('div');
    document.body.replaceChildren(host);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const start = (local = true) => {
    const closed = vi.fn();
    const post = vi.fn(async (name: string, body: Record<string, unknown>) => {
      posts.push({ name, body });

      const answer = answers[name];

      return typeof answer === 'function' ? answer(body) : (answer ?? { status: 404, body: { error: 'not found' } });
    });
    const ended = new AbortController();

    onTestFinished(() => ended.abort());

    const pane = settings(host, {
      signal: ended.signal, post, closed, local: () => local, update: (_version, done) => done(), pluginFailures: () => pluginFailures });

    return { pane, closed, end: () => ended.abort() };
  };
  const settle = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
  };
  /** Why each plugin's page module failed on the page, which Settings reads as it opens. */
  let pluginFailures = new Map<string, string>();

  afterEach(() => void (pluginFailures = new Map()));
  /** Opens Settings on `page`, Sessions unless given, as most of these tests edit its settings; null opens it where it opens by itself. */
  const opened = async (local = true, page: string | null = 'sessions') => {
    const started = start(local);

    started.pane.open(page ?? undefined);
    await settle();
    return started;
  };
  const field = <T extends HTMLElement>(path: string) => host.querySelector<T>(`[data-path="${path}"] input, [data-path="${path}"] select, [data-path="${path}"] textarea`)!;
  const type = (path: string, text: string) => {
    const box = field<HTMLInputElement>(path);

    box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const leave = (path: string) => field(path).dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  const texts = (selector: string) => [...host.querySelectorAll(selector)].map((node) => node.textContent);
  const headings = () => [...host.querySelectorAll('.settings-section-heading')].map((node) => (node.querySelector('.settings-toggle-label') ?? node).textContent);
  const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent?.trim() === label)!;
  const buttonIn = (selector: string, label: string) => [...host.querySelectorAll<HTMLButtonElement>(`${selector} button`)].find((one) => one.textContent?.trim() === label)!;
  const named = (name: string) => posts.filter((one) => one.name === name);
  const go = async (page: string) => {
    host.querySelector<HTMLButtonElement>(`.settings-nav-entry[data-key="${page}"]`)!.click();
    await settle();
  };
  /** The Model and harness selector's field in the row at `path`. */
  const picker = (path: string) => host.querySelector<HTMLButtonElement>(`[data-path="${path}"] [data-action="model-picker"]`);
  /** Opens the selector at `path`, unless it is open, as an Effort pick leaves it, and presses `selector` in its list. */
  const choose = async (path: string, selector: string) => {
    if (host.querySelector(`[data-path="${path}"] .mp-menu`) === null) picker(path)!.click();
    await settle();
    host.querySelector<HTMLElement>(`[data-path="${path}"] ${selector}`)!.click();
    await settle();
  };
  /** Opens the selector at `path` and picks the model `id`, as `pickable` lists it. */
  const pickModel = async (path: string, id: string) => choose(path, `.mp-row[data-model="${id}"]`);

  it('reads settings.json and opens on Sessions while it names no project: the sections, the fields in order, the title once in the bar with what the page is for behind an icon, and no bar', async () => {
    start().pane.open();
    await settle();

    expect(named('page-settings-read')).toHaveLength(1);
    // With no project there is no picker; the project's section offers New project, then its pages.
    expect(texts('.settings-nav-heading')).toEqual(['This environment', 'Project', 'All projects', 'App']);
    expect(texts('.settings-nav-entry .settings-nav-label')).toEqual(['General', 'Devices', 'Advanced', '+ New project', 'Repositories', 'Sources', 'Playbooks', 'Schedules', 'Sessions', 'Models and harnesses', 'Triage', 'Plugins', 'Display', 'Appearance', 'Embedded browser']);
    expect(texts('.settings-nav-entry.group[aria-expanded="false"] .settings-nav-label')).toEqual(['Sources', 'Playbooks', 'Schedules']);
    expect(host.querySelector('.settings-nav-entry.current')?.textContent).toContain('Sessions');
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('Sessions');
    expect(host.querySelector('.settings-main-head .settings-title')?.textContent).toBe('Sessions');
    expect(host.querySelector('.settings-main-head .settings-crumb')).toBeNull();
    expect(host.querySelector('#settings-page-lede')?.textContent).toBe('How playbook and ad-hoc sessions run.');
    expect(headings()).toEqual([]);
    expect(texts('.settings-caption :is(label, .settings-switch-label)')).toEqual(['Session concurrency', 'Auto-start', 'Artifact folder']);
    // A clean file has nothing to say, so the bar and its Save and Discard do not show.
    expect(host.querySelector('.settings-bar')).toBeNull();
    expect(button('Save')).toBeUndefined();
    // An empty field says what applies: a default as Default, a description of it as itself; a select shows its default choice.
    expect(field<HTMLInputElement>('sessions.concurrency').placeholder).toBe('2');
    await go('harnesses');
    // Before the server fills in each harness's model from its list, the selectors ask for one; no default stands in for it.
    expect(picker('harnesses.claude.model')!.textContent).toBe('Choose a model');
    expect(picker('models.default.harness')!.textContent).toBe('Choose a model in Claude');
    expect([host.querySelector('[data-path="models.default.harness"] .settings-caption label')?.textContent, host.querySelector('[data-path="harnesses.claude.model"] .settings-caption label')?.textContent]).toEqual(['Default model and harness', 'Default model']);
    picker('models.default.harness')!.click();
    await settle();
    expect([...host.querySelectorAll('[data-path="models.default.harness"] .mp-rail button')].map((tab) => tab.getAttribute('aria-label'))).toEqual(['Claude', 'Codex']);
    expect(field<HTMLSelectElement>('harnesses.codex.permissionMode').value).toBe('auto');
    expect(host.querySelector('[data-path^="dock."]')).toBeNull();
  });

  it("draws Triage, Display, Embedded browser, Appearance, Devices and Advanced, each with its sections, and settings.json's path only on Advanced", async () => {
    await opened();

    const shown = async (page: string) => {
      await go(page);
      return { title: host.querySelector('.settings-page-heading')?.textContent, headings: headings(), labels: texts('.settings-section:not(.advanced) .settings-caption :is(label, .settings-switch-label)') };
    };

    expect(await shown('triage')).toEqual({ title: 'Triage', headings: ['Advanced'], labels: ['Model and harness', 'Triage concurrency'] });
    expect(host.querySelector('.settings-toggle-summary')?.textContent).toBe('Triage timeout');
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await settle();
    // A number's unit follows it rather than sitting in its label.
    expect(host.querySelector('[data-path="triage.timeoutSeconds"] .settings-unit')?.textContent).toBe('s');
    expect(await shown('display')).toEqual({ title: 'Display', headings: ['Conversations', 'Dictation'], labels: ['Show message times and notes', 'Focus mode', 'Dictation', 'Hold to talk (experimental)', 'Hold to talk key'] });
    expect(await shown('browser')).toEqual({ title: 'Embedded browser', headings: [], labels: ['Embedded browser tabs'] });
    expect(host.querySelector('#settings-page-lede')?.textContent).toBe('Links opened in tabs beside conversations, through the browser extension, and its app shortcut.');
    expect(await shown('appearance')).toEqual({ title: 'Appearance', headings: ['Theme', 'Background image'], labels: ['Color scheme', 'Light theme', 'Dark theme'] });
    expect(host.querySelector('#settings-page-lede')?.textContent).toBe('The color scheme every device shows, and the theme and background image for each scheme.');
    // The scheme comes above the themes, System selected while settings.json leaves it unset.
    expect(host.querySelectorAll('.settings-section')[0]!.querySelector('[data-path="web.appearance.scheme"]')).not.toBeNull();
    // The page is a release's, whose only language is English, so it offers no choice of one.
    expect(host.querySelector('[data-path="web.language"]')).toBeNull();
    expect([...field<HTMLSelectElement>('web.appearance.scheme').options].map((option) => [option.value, option.textContent])).toEqual([['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]);
    expect(field<HTMLSelectElement>('web.appearance.scheme').value).toBe('system');
    expect(await shown('devices')).toEqual({ title: 'Devices', headings: ['Paired devices', 'Environments', 'Remote access', 'Advanced'], labels: ['Tailscale', 'Auto pairing'] });
    expect(host.querySelector('.settings-toggle-summary')?.textContent).toBe('Allowed hosts, Allowed logins');
    expect(await shown('advanced')).toEqual({ title: 'Advanced', headings: ['Settings file'], labels: ['Node.js path'] });
    // The server keeps the config folder outside settings.json, so Advanced names it and how to change it, without a warning's color.
    expect(texts('[data-key="settings-file"] .settings-value-text')).toEqual(['C:/home/.volant/settings.json']);
    expect(texts('[data-key="settings-config-folder"] .settings-value-text')).toEqual(['C:/home/.volant']);
    expect(texts('[data-key="settings-config-folder"] .settings-help-popover')).toEqual(['Change the folder with server.js config set configDir <folder>. Settings then reads the new folder.']);
    expect(host.querySelector('.settings-note')).toBeNull();
    await go('sessions');
    expect(host.querySelector('[data-key="settings-file"]')).toBeNull();
  });

  it('offers the languages of a build from source, first on Appearance', async () => {
    document.head.insertAdjacentHTML('beforeend', '<meta name="volant-language" content="system" data-preview>');
    onTestFinished(() => document.querySelector('meta[name="volant-language"]')!.remove());
    await opened();
    await go('appearance');
    expect(host.querySelector('.settings-section [data-path="web.language"]')).not.toBeNull();
    expect([...field<HTMLSelectElement>('web.language').options].map((option) => option.textContent)).toEqual(['System', 'English', 'Pseudo-language (preview)']);
  });

  it("shows every text of its own in the page's language, on each page of its navigation", async () => {
    // The file's own name, a harness's name and icon, and the harnesses' fields, which the server sends as finished text.
    const sent = JSON.stringify(config({}));
    const given = (text: string): boolean => /^(settings\.json|claude|codex|Claude|Codex|The session's harness)$/.test(text) || sent.includes(JSON.stringify(text).slice(1, -1)) || / Offer \S+( Code)? for new work when it is installed\.$/.test(text);

    showPseudo();
    await opened();

    for (const page of ['environment', 'devices', 'advanced', 'sessions', 'triage', 'repos', 'display', 'appearance', 'browser', 'harnesses', 'plugins']) {
      await go(page);
      expect(host.querySelector('.settings-page-heading')?.textContent, page).toMatch(/^\[/);
      expect(untranslated(host, SETTINGS_DATA).filter((text) => !given(text)), page).toEqual([]);
    }
  });

  // A Model and harness selector's key is set through it: a model picked on the head's Codex segment, or on a card.
  const harnessDefault = (harness: string) => async (path: string) => {
    await choose(path, `.mp-rail [data-harness="${harness}"]`);
    host.querySelector<HTMLElement>(`[data-path="${path}"] .mp-row[data-model="gpt-9"]`)!.click();
    await settle();
  };
  const typed = (id: string) => (path: string) => pickModel(path, id);
  const moved: Array<[page: string, path: string, input: string | boolean | ((path: string) => Promise<void>), value: unknown]> = [
    ['harnesses', 'models.default.harness', harnessDefault('codex'), 'codex'],
    ['sessions', 'sessions.concurrency', '3', 3],
    ['harnesses', 'harnesses.claude.model', typed('opus'), 'opus'],
    ['harnesses', 'harnesses.claude.permissionMode', 'acceptEdits', 'acceptEdits'],
    ['harnesses', 'harnesses.codex.model', typed('gpt'), 'gpt'],
    ['harnesses', 'harnesses.codex.permissionMode', 'bypassPermissions', 'bypassPermissions'],
    ['triage', 'triage.model', typed('haiku'), 'haiku'],
    ['triage', 'triage.concurrency', '4', 4],
    ['triage', 'triage.timeoutSeconds', '60', 60],
    ['display', 'web.focusMode', false, false],
    ['display', 'web.holdToTalk', true, true],
    ['browser', 'web.iframeBrowser', true, true],
    ['devices', 'web.tailscale', true, true],
    ['devices', 'web.allowedHosts', 'pc.tail.ts.net', ['pc.tail.ts.net']],
    ['devices', 'web.allowedLogins', 'a@b.c', ['a@b.c']],
    ['harnesses', 'harnesses.claude.codeMode', true, true],
    ['harnesses', 'harnesses.claude.path', 'C:/claude', 'C:/claude'],
    ['harnesses', 'harnesses.codex.path', 'C:/codex', 'C:/codex'],
    ['advanced', 'sessions.nodePath', 'C:/node', 'C:/node'],
  ];

  // One test a key, so each key gets the whole test timeout.
  it.each(moved)("keeps each moved setting on its settings.json key: an edit on %s drafts %s, and marks that page alone", async (page, path, input, value) => {
    answers['harnesses/status'] = pickable();
    await opened();
    await go(page);

    // Advanced sections are opened to reach their fields.
    for (const toggle of host.querySelectorAll<HTMLButtonElement>('.settings-toggle[aria-expanded="false"]')) {
      toggle.click();
    }

    await settle();

    const control = field<HTMLInputElement & HTMLSelectElement>(path);

    if (typeof input === 'function') {
      await input(path);
    } else if (typeof input === 'boolean') {
      control.click();
    } else {
      control.value = input;
      control.dispatchEvent(new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    }

    await settle(CHECK_DELAY_MS);
    expect(getAt(named('page-settings-check').at(-1)!.body['settings'] as never, path), path).toEqual(value);
    // Only the page that shows the key is marked, though Sessions, Devices and Advanced share their settings.json objects.
    expect(texts('.settings-nav-entry:not(.group):has(.settings-dirty) .settings-nav-label'), path).toEqual([host.querySelector(`.settings-nav-entry[data-key="${page}"] .settings-nav-label`)?.textContent]);
  });

  it('records the hold-to-talk key from the keys pressed in its field, keeps Tab for moving the focus, and empties it with Backspace for the default', async () => {
    await opened();
    await go('display');

    const control = field<HTMLInputElement>('web.holdToTalkKey');
    const press = (init: KeyboardEventInit): boolean => control.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    const drafted = () => getAt(named('page-settings-check').at(-1)?.body['settings'] as never, 'web.holdToTalkKey');

    expect([control.value, control.readOnly, control.placeholder]).toEqual(['', true, t('settings.pressKeysOrDefault.placeholder', { key: 'Ctrl+Space' })]);
    // A modifier alone waits for its key.
    expect(press({ key: 'Control', code: 'ControlLeft', ctrlKey: true })).toBe(false);
    expect(press({ key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true })).toBe(false);
    await settle(CHECK_DELAY_MS);
    expect([control.value, drafted()]).toEqual(['Ctrl+Shift+K', 'Ctrl+Shift+K']);
    expect([press({ key: 'Tab', code: 'Tab' }), press({ key: 'Tab', code: 'Tab', shiftKey: true })]).toEqual([true, true]);
    expect(press({ key: 'Backspace', code: 'Backspace' })).toBe(false);
    await settle(CHECK_DELAY_MS);
    expect([control.value, drafted()]).toEqual(['', undefined]);
  });

  it('checks the draft 250 ms after the last edit, shows each error on its field and the page in the navigation, and refuses to save while one stands', async () => {
    answers['page-settings-check'] = (body) => ({ status: 200, body: { issues: getAt(body['settings'] as never, 'sessions.concurrency') === 11 ? [issue('sessions.concurrency', 'sessions.concurrency must be a whole number from 1 to 10.')] : [] } });
    await opened();
    posts = [];

    type('sessions.concurrency', '1');
    type('sessions.concurrency', '11');
    await settle(CHECK_DELAY_MS - 1);
    expect(named('page-settings-check')).toHaveLength(0);
    expect(host.querySelector('.settings-nav-entry .settings-dirty')).not.toBeNull();
    expect(host.querySelector('.settings-status')?.textContent).toBe('Unsaved changes');
    await settle(1);
    expect(named('page-settings-check')).toHaveLength(1);
    expect(named('page-settings-check')[0]!.body['settings']).toEqual({ sessions: { nodePath: 'node', concurrency: 11 } });
    // While the operator types in the field, its error waits.
    expect(host.querySelector('[data-path="sessions.concurrency"] .settings-field-error')).toBeNull();
    expect(host.querySelector('.settings-status')?.textContent).toBe('Unsaved changes');
    // Leaving it shows the error, without the setting's path, which the field's label stands for.
    leave('sessions.concurrency');
    await settle();
    expect(host.querySelector('[data-path="sessions.concurrency"] .settings-field-error')?.textContent).toBe('Use a whole number from 1 to 10.');
    expect(host.querySelector('.settings-nav-entry .settings-errors')).not.toBeNull();
    expect(host.querySelector('.settings-status')?.textContent).toBe('Unsaved changes · 1 error');

    button('Save').click();
    await settle();
    expect(named('page-settings-save')).toHaveLength(0);
    // The page shows the error on its field, so the bar does not list it again.
    expect(texts('.settings-bar .settings-error')).toEqual([]);

    // The next edit drops the bar's errors.
    type('sessions.concurrency', '3');
    expect(host.querySelectorAll('.settings-bar .settings-error')).toHaveLength(0);
  });

  it("shows the check's warnings for ignored playbook keys in the bar, without counting them as errors or blocking a save", async () => {
    const warning = 'playbooks.dev:triage.harness is ignored on a triage playbook and can be removed.';

    answers['page-settings-check'] = (body) => ({ status: 200, body: { issues: getAt(body['settings'] as never, 'playbooks.dev:triage.harness') === undefined ? [] : [{ path: 'playbooks.dev:triage.harness', message: warning, scope: 'warning' }] } });
    answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, playbooks: { 'dev:triage': { kind: 'triage', harness: 'codex' } } }) };
    await opened();

    expect(texts('.settings-bar .settings-warning')).toEqual([warning]);
    expect(host.querySelector('.settings-status')?.textContent).toBe('');
    // Nothing to save, so the bar has no buttons.
    expect(host.querySelector('.settings-bar-buttons')).toBeNull();

    type('sessions.concurrency', '3');
    await settle(CHECK_DELAY_MS);
    expect(texts('.settings-bar .settings-warning')).toEqual([warning]);
    expect(button('Save').disabled).toBe(false);
  });

  it('reads settings.json again while open when the window gets the focus or the page shows again, not while closed, hidden or gone', async () => {
    const { pane, end } = start();
    const reads = async (send: () => void): Promise<number> => {
      const before = named('page-settings-read').length;

      send();
      await settle();
      return named('page-settings-read').length - before;
    };

    expect(await reads(() => window.dispatchEvent(new Event('focus')))).toBe(0);
    pane.open();
    await settle();
    expect(await reads(() => window.dispatchEvent(new Event('focus')))).toBe(1);
    expect(await reads(() => document.dispatchEvent(new Event('visibilitychange')))).toBe(1);

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    expect(await reads(() => document.dispatchEvent(new Event('visibilitychange')))).toBe(0);
    visibility.mockRestore();
    end();
    expect(await reads(() => window.dispatchEvent(new Event('focus')))).toBe(0);
  });

  it("drops the earlier file's warnings when the file changes with no draft and the new file's check fails", async () => {
    const warning = 'playbooks.dev:triage.harness is ignored on a triage playbook and can be removed.';

    answers['page-settings-check'] = { status: 200, body: { issues: [{ path: 'playbooks.dev:triage.harness', message: warning, scope: 'warning' }] } };
    answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, playbooks: { 'dev:triage': { kind: 'triage', harness: 'codex' } } }) };
    const { pane } = await opened();

    expect(texts('.settings-bar .settings-warning')).toEqual([warning]);

    answers['page-settings-check'] = { status: 503, body: { error: 'Volant Code is restarting.' } };
    answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, playbooks: { 'dev:triage': { kind: 'triage' } } }) };
    await pane.reload();
    await settle();

    expect(named('page-settings-check')).toHaveLength(2);
    expect(texts('.settings-bar .settings-warning')).toEqual([]);
  });

  it("drops a check of the earlier file that answers after the file became unreadable", async () => {
    const warning = 'playbooks.dev:triage.harness is ignored on a triage playbook and can be removed.';
    let answerCheck: (answer: Answer) => void = () => {};

    answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, playbooks: { 'dev:triage': { kind: 'triage', harness: 'codex' } } }) };
    answers['page-settings-check'] = () => new Promise<Answer>((resolve) => (answerCheck = resolve)) as never;
    const { pane } = await opened();

    answers['page-settings-read'] = { status: 200, body: config(null, { settings: { path: 'C:/home/.volant/settings.json', version: 'v2', value: null, error: 'settings.json is not valid JSON.' } }) };
    await pane.reload();
    answerCheck({ status: 200, body: { issues: [{ path: 'playbooks.dev:triage.harness', message: warning, scope: 'warning' }] } });
    await settle();

    expect(named('page-settings-check')).toHaveLength(1);
    expect(texts('.settings-warning')).not.toContain(warning);
  });

  it('edits remote access on Devices: the Tailscale switch and, under Advanced, the allowed hosts and logins, one per line, each error on its list', async () => {
    answers['page-settings-check'] = (body) => ({ status: 200, body: { issues: (getAt(body['settings'] as never, 'web.allowedHosts') as string[] | undefined)?.includes('https://pc') === true ? [issue('web.allowedHosts', 'web.allowedHosts must be a list of host names such as pc.tailnet.ts.net, without a port.')] : [] } });
    await opened();
    await go('devices');
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await settle();

    expect(field<HTMLInputElement>('web.tailscale').checked).toBe(false);
    expect(field<HTMLTextAreaElement>('web.allowedHosts').value).toBe('');
    field<HTMLInputElement>('web.tailscale').click();
    type('web.allowedHosts', 'pc.tail.ts.net\nhttps://pc');
    type('web.allowedLogins', ' Alex@Example.com \n\n');
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-check').at(-1)!.body['settings']).toEqual({ sessions: { nodePath: 'node' }, web: { tailscale: true, allowedHosts: ['pc.tail.ts.net', 'https://pc'], allowedLogins: ['Alex@Example.com'] } });
    leave('web.allowedHosts');
    await settle();
    expect(host.querySelector('[data-path="web.allowedHosts"] .settings-field-error')?.textContent).toBe('Use a list of host names such as pc.tailnet.ts.net, without a port.');

    // Emptying a list removes its key.
    type('web.allowedHosts', '');
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-check').at(-1)!.body['settings']).toEqual({ sessions: { nodePath: 'node' }, web: { tailscale: true, allowedLogins: ['Alex@Example.com'] } });
  });

  it("shows a relayed device as via the environment it came through, its switch read-only, and asks before signing it out while auto pairing is on", async () => {
    const now = Date.now();
    const relayed = { id: '0123abcd', label: 'Android · Chrome', host: 'laptop.tail.ts.net', login: 'alex@example.com', pageOrigin: 'https://desktop.tail.ts.net', via: 'desktop', createdAt: now, usedAt: now, current: false, name: null, enabled: false };
    const switchOf = () => host.querySelector<HTMLInputElement>('[data-key="device-0123abcd"] input[role="switch"]')!;

    answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, web: { autoPair: true } }) };
    answers['page-devices'] = { status: 200, body: { devices: [relayed] } };
    await opened();
    await go('devices');
    expect([switchOf().checked, switchOf().disabled, switchOf().closest('label')?.dataset['tip']]).toEqual([false, true, "Turned on or off in desktop's Devices list, checked every hour."]);
    expect(host.querySelector(`#${switchOf().getAttribute('aria-describedby')!}`)?.textContent).toBe("Turned on or off in desktop's Devices list, checked every hour.");
    expect(texts('.settings-devices .device-detail')[0]).toMatch(/^laptop\.tail\.ts\.net as alex@example\.com · via desktop · turned off · last used /);

    buttonIn('[data-key="device-0123abcd"]', 'Sign out').click();
    await settle();
    expect([host.querySelector('#settings-ask-title')?.textContent, host.querySelector('.settings-ask .dialog-detail')?.textContent, named('page-device-revoke')]).toEqual([
      'Sign out Android · Chrome?',
      "\"Auto pairing\" is on, so the device's next page on desktop will pair the device with this environment again. To keep the device out, turn off the device in Settings › Devices on desktop.",
      [],
    ]);
    answers['page-device-revoke'] = { status: 200, body: { revoked: 1 } };
    host.querySelector<HTMLButtonElement>('[data-action="sign-out-confirm"]')!.click();
    await settle();
    expect(named('page-device-revoke').map((one) => one.body)).toEqual([{ id: '0123abcd' }]);
  });

  it("names a device, giving it its label again for an empty name, and turns another off and on, the device in use's switch off limits with why", async () => {
    const now = Date.now();
    const phone = { id: '0123abcd', label: 'Android · Chrome', host: 'pc.tail.ts.net', login: 'alex@example.com', pageOrigin: null, via: null, createdAt: now, usedAt: now, current: false, name: null, enabled: true };
    const own = { id: '89abcdef', label: 'Windows · Edge', host: null, login: null, pageOrigin: null, via: null, createdAt: now, usedAt: now, current: true, name: null, enabled: true };
    const switchOf = (id: string) => host.querySelector<HTMLInputElement>(`[data-key="device-${id}"] input[role="switch"]`)!;
    const nameField = () => host.querySelector<HTMLInputElement>('.settings-devices .device-name-input');

    answers['page-devices'] = { status: 200, body: { devices: [phone, own] } };
    await opened();
    await go('devices');
    expect([switchOf('0123abcd').checked, switchOf('0123abcd').disabled]).toEqual([true, false]);
    // The device in use cannot turn itself off, and says why.
    expect([switchOf('89abcdef').checked, switchOf('89abcdef').disabled]).toEqual([true, true]);
    expect(host.querySelector(`#${switchOf('89abcdef').getAttribute('aria-describedby')!}`)?.textContent).toBe('The device you are using cannot turn itself off.');
    // Why shows in the switch's tooltip and is read with it, not as a visible line.
    expect(host.querySelector(`#${switchOf('89abcdef').getAttribute('aria-describedby')!}`)?.classList.contains('settings-hidden-text')).toBe(true);

    // Rename shows the name field, with the label to fall back on; Esc drops what was typed.
    buttonIn('[data-key="device-0123abcd"]', 'Rename').click();
    await settle();
    expect([nameField()?.value, nameField()?.placeholder, nameField()?.maxLength]).toEqual(['', 'Android · Chrome', 60]);
    nameField()!.value = 'Old phone';
    nameField()!.dispatchEvent(new Event('input', { bubbles: true }));
    nameField()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(nameField()).toBeNull();
    expect(named('page-device-name')).toHaveLength(0);

    // Save posts the name typed and lists the devices again, the label under the name.
    answers['page-device-name'] = { status: 200, body: { name: 'Work phone' } };
    answers['page-devices'] = { status: 200, body: { devices: [{ ...phone, name: 'Work phone' }, own] } };
    buttonIn('[data-key="device-0123abcd"]', 'Rename').click();
    await settle();
    nameField()!.value = 'Work phone';
    nameField()!.dispatchEvent(new Event('input', { bubbles: true }));
    buttonIn('[data-key="device-0123abcd"]', 'Save').click();
    await settle();
    expect(named('page-device-name').map((one) => one.body)).toEqual([{ id: '0123abcd', name: 'Work phone' }]);
    expect(texts('.settings-devices .device-name')).toEqual(['Work phone', 'Windows · Edge (this browser)']);
    // Rename takes the focus back once the list is read again.
    expect(document.activeElement).toBe(buttonIn('[data-key="device-0123abcd"]', 'Rename'));
    expect(texts('.settings-devices .device-detail')[0]).toMatch(/^Android · Chrome · pc\.tail\.ts\.net as alex@example\.com · last used /);

    // The field starts at the name, and an empty one gives the device its label again.
    answers['page-device-name'] = { status: 200, body: { name: null } };
    answers['page-devices'] = { status: 200, body: { devices: [phone, own] } };
    buttonIn('[data-key="device-0123abcd"]', 'Rename').click();
    await settle();
    expect(nameField()?.value).toBe('Work phone');
    nameField()!.value = '';
    nameField()!.dispatchEvent(new Event('input', { bubbles: true }));
    nameField()!.form!.requestSubmit();
    await settle();
    expect(named('page-device-name').at(-1)!.body).toEqual({ id: '0123abcd', name: '' });
    expect(texts('.settings-devices .device-name')).toEqual(['Android · Chrome', 'Windows · Edge (this browser)']);

    // Its switch turns it off, and the row says so; then on again.
    answers['page-device-enable'] = { status: 200, body: { enabled: false } };
    answers['page-devices'] = { status: 200, body: { devices: [{ ...phone, enabled: false }, own] } };
    switchOf('0123abcd').click();
    await settle();
    expect(named('page-device-enable').map((one) => one.body)).toEqual([{ id: '0123abcd', enabled: false }]);
    expect(switchOf('0123abcd').checked).toBe(false);
    expect(host.querySelector('[data-key="device-0123abcd"]')?.classList.contains('off')).toBe(true);
    expect(texts('.settings-devices .device-detail')[0]).toMatch(/ · turned off · last used /);

    // The switch shows the press while the answer is out; with no answer and no list after it, what the server had.
    let release!: () => void;

    answers['page-device-enable'] = async () => (await new Promise<void>((done) => (release = done)), { status: 0, body: { error: 'No answer.' } });
    answers['page-devices'] = { status: 0, body: { error: 'No answer.' } };
    switchOf('0123abcd').click();
    await settle();
    expect([switchOf('0123abcd').checked, switchOf('0123abcd').disabled]).toEqual([true, true]);
    release();
    await settle();
    expect([switchOf('0123abcd').checked, switchOf('0123abcd').disabled]).toEqual([false, false]);

    answers['page-device-enable'] = { status: 409, body: { error: 'Refused for a reason.' } };
    answers['page-devices'] = { status: 200, body: { devices: [{ ...phone, enabled: false }, own] } };
    switchOf('0123abcd').click();
    await settle();
    expect(named('page-device-enable').at(-1)!.body).toEqual({ id: '0123abcd', enabled: true });
    // A refusal shows why, and the switch shows what the server keeps.
    expect(host.querySelector('.settings-devices .settings-error')?.textContent).toBe('Refused for a reason.');
    expect(switchOf('0123abcd').checked).toBe(false);
  });

  it('lists the paired devices on Devices once it shows, signs one out, and pairs a device with a QR code and code, showing a refusal', async () => {
    const now = Date.now();
    const phone = { id: '0123abcd', label: 'Android · Chrome', host: 'pc.tail.ts.net', login: 'alex@example.com', pageOrigin: 'https://laptop.tail.ts.net', via: null, createdAt: now, usedAt: now, current: false, name: null, enabled: true };
    const own = { id: '89abcdef', label: 'Windows · Edge', host: null, login: null, pageOrigin: null, via: null, createdAt: now, usedAt: now, current: true, name: null, enabled: true };

    answers['page-devices'] = { status: 200, body: { devices: [phone, own] } };
    answers['page-pair'] = { status: 409, body: { error: 'Pairing a device needs remote access.' } };
    const { pane } = await opened();

    // The list is read when Devices first shows, not when Settings opens.
    expect(named('page-devices')).toHaveLength(0);
    await go('devices');
    expect(named('page-devices')).toHaveLength(1);
    expect(texts('.settings-devices .device-name')).toEqual(['Android · Chrome', 'Windows · Edge (this browser)']);
    expect(texts('.settings-devices .device-detail').map((text) => text?.split(' · ')[0])).toEqual(['pc.tail.ts.net as alex@example.com', 'This computer']);
    // A sign-in another environment's page holds names that page.
    expect(texts('.settings-devices .device-detail')[0]).toContain(' · for the page at https://laptop.tail.ts.net · ');
    // The list is its own section, before Remote access.
    expect(host.querySelector('.settings-devices')?.closest('.settings-section')?.querySelector('.settings-section-heading')?.textContent).toBe('Paired devices');

    // Each device offers Rename and Sign out: it has no voice setting of its own.
    expect([...host.querySelectorAll('[data-key="device-89abcdef"] button')].map((one) => one.textContent)).toEqual(['Rename', 'Sign out']);
    expect([...host.querySelectorAll('[data-key="device-0123abcd"] button')].map((one) => one.textContent)).toEqual(['Rename', 'Sign out']);

    // Sign out posts the device's ID and lists the devices again.
    answers['page-device-revoke'] = { status: 200, body: { revoked: 1 } };
    answers['page-devices'] = { status: 200, body: { devices: [own] } };
    buttonIn('[data-key="device-0123abcd"]', 'Sign out').click();
    await settle();
    expect(named('page-device-revoke').map((one) => one.body)).toEqual([{ id: '0123abcd' }]);
    expect(texts('.settings-devices .device-name')).toEqual(['Windows · Edge (this browser)']);

    // A refused pairing shows why, with no code.
    button('Pair a device…').click();
    await settle();
    expect(host.querySelector('.settings-devices .settings-error')?.textContent).toBe('Pairing a device needs remote access.');
    expect(host.querySelector('.settings-devices .pair')).toBeNull();

    const url = 'https://pc.tail.ts.net/page?t=' + 'a'.repeat(64);
    const dialog = () => host.querySelector<HTMLElement>('.dialog[aria-labelledby="settings-pair-title"]');

    answers['page-pair'] = { status: 200, body: { url, code: 'ABCD-EFGH', host: 'pc.tail.ts.net', expiresAt: now + 5 * 60_000 } };
    button('Pair a device…').click();
    await settle();
    expect(host.querySelector('.settings-devices .settings-error')).toBeNull();
    // The code shows in a dialog over Settings, not on the page.
    expect(dialog()?.querySelector('.dialog-title')?.textContent).toBe('Pair a device');
    expect(host.querySelector('.settings-devices .pair')).toBeNull();
    // The QR code holds the pairing link, sign-in token included.
    expect(encodes(dialog()!.querySelector<SVGElement>('.pair-qr')!, url)).toBe(true);
    expect(dialog()!.querySelector('.pair-code')?.textContent).toBe('ABCD-EFGH');
    expect(dialog()!.querySelector('.pair-address .copy-value-text')?.textContent).toBe('https://pc.tail.ts.net/');
    // The address and the code each have the page's copy button.
    const copyAddress = () => dialog()!.querySelector<HTMLButtonElement>('.pair-address button')!;
    const copyCode = () => dialog()!.querySelector<HTMLButtonElement>('.pair-code button')!;

    expect([copyAddress().getAttribute('aria-label'), copyCode().getAttribute('aria-label')]).toEqual(['Copy the address', 'Copy the code']);
    expect(texts('.dialog .pair .settings-help')[1]).toBe('The code works once, for 5 more minutes.');
    // What is behind the dialog takes no focus or clicks.
    expect(host.querySelector('.settings > .settings-body')?.hasAttribute('inert')).toBe(true);
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    copyAddress().click();
    await settle();
    expect(writeText).toHaveBeenLastCalledWith('https://pc.tail.ts.net/');
    copyCode().click();
    await settle();
    expect(writeText).toHaveBeenLastCalledWith('ABCD-EFGH');
    // A check mark shows for a moment, then the copy icon again.
    expect(copyCode().querySelector('.codicon-check')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(COPIED_MS);
    expect([copyCode().querySelector('.codicon-copy'), copyAddress().querySelector('.codicon-copy')].every((icon) => icon !== null)).toBe(true);
    // A clipboard the browser refuses says so.
    copyAddress().click();
    await settle();
    Reflect.deleteProperty(navigator, 'clipboard');
    expect(copyAddress().getAttribute('aria-label')).toBe('Not copied: the browser did not allow access to the clipboard');
    // New code gives another link in the same dialog, and its copy button says nothing of the code before.
    copyCode().click();
    await settle();
    expect(copyCode().querySelector('.codicon-warning')).not.toBeNull();
    answers['page-pair'] = { status: 200, body: { url, code: 'JKLM-NPQR', host: 'pc.tail.ts.net', expiresAt: now + 5 * 60_000 } };
    buttonIn('.dialog', 'New code').click();
    await settle();
    expect(dialog()!.querySelector('.pair-code')?.textContent).toBe('JKLM-NPQR');
    expect(copyCode().querySelector('.codicon-copy')).not.toBeNull();
    // Pairing changes nothing in settings.json.
    expect(host.querySelector('.settings-bar')).toBeNull();

    // Close and Escape close the dialog, the focus back on Pair a device….
    buttonIn('.dialog', 'Close').click();
    await settle();
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(button('Pair a device…'));
    expect(host.querySelector('.settings > .settings-body')?.hasAttribute('inert')).toBe(false);
    button('Pair a device…').click();
    await settle();
    dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(dialog()).toBeNull();
    // Settings stays open.
    expect(host.querySelector('.settings')).not.toBeNull();

    // Closing drops the code; opening Devices again lists the devices again.
    button('Pair a device…').click();
    await settle();
    const listed = named('page-devices').length;

    pane.requestClose();
    pane.open();
    await settle();
    expect(named('page-devices')).toHaveLength(listed);
    await go('devices');
    expect(named('page-devices')).toHaveLength(listed + 1);
    expect(dialog()).toBeNull();
  });

  it('closes the pairing dialog once a device pairs, showing the device with its name field focused, and only lists it when no dialog was open', async () => {
    const now = Date.now();
    const own = { id: '89abcdef', label: 'Windows · Edge', host: null, login: null, pageOrigin: null, via: null, createdAt: now, usedAt: now, current: true, name: null, enabled: true };
    const phone = { id: '0123abcd', label: 'Android · Chrome', host: 'pc.tail.ts.net', login: 'alex@example.com', pageOrigin: null, via: null, createdAt: now, usedAt: now, current: false, name: null, enabled: true };
    const tablet = { ...phone, id: '4567cdef', label: 'iPad · Safari' };

    answers['page-devices'] = { status: 200, body: { devices: [own] } };
    answers['page-pair'] = { status: 200, body: { url: 'https://pc.tail.ts.net/page?t=' + 'a'.repeat(64), code: 'ABCD-EFGH', host: 'pc.tail.ts.net', expiresAt: now + 5 * 60_000 } };

    const { pane } = await opened();

    // Before Devices listed the devices, a pairing reads nothing.
    pane.paired('0123abcd');
    await settle();
    expect(named('page-devices')).toHaveLength(0);
    await go('devices');
    button('Pair a device…').click();
    await settle();
    expect(host.querySelector('.dialog .pair-code')).not.toBeNull();

    answers['page-devices'] = { status: 200, body: { devices: [phone, own] } };
    pane.paired('0123abcd');
    await settle();
    expect(host.querySelector('.dialog .pair-code')).toBeNull();
    expect(texts('.settings-devices .device-name, .settings-devices .device-name-input')).toEqual(['', 'Windows · Edge (this browser)']);
    expect(host.querySelector('[data-key="device-0123abcd"]')?.classList.contains('paired')).toBe(true);
    expect(document.activeElement).toBe(host.querySelector('[data-key="device-0123abcd"] .device-name-input'));
    expect(host.querySelector<HTMLInputElement>('.device-name-input')?.placeholder).toBe('Android · Chrome');

    // With no dialog open, the device's row just shows.
    buttonIn('[data-key="device-0123abcd"]', 'Cancel').click();
    await settle();
    answers['page-devices'] = { status: 200, body: { devices: [tablet, phone, own] } };
    pane.paired('4567cdef');
    await settle();
    expect(texts('.settings-devices .device-name')).toEqual(['iPad · Safari', 'Android · Chrome', 'Windows · Edge (this browser)']);
    expect(host.querySelector('.device.paired')).toBeNull();
    expect(host.querySelector('.device-name-input')).toBeNull();
  });

  it('sets up Tailscale from Devices, saving unsaved changes first, and reads settings again once it is served', async () => {
    const environment = { id: 'e1', address: null as string | null, unserved: null, copiedFrom: null, os: 'Linux' };
    const setUp = () => host.querySelector<HTMLButtonElement>('.tailscale-setup');
    const link = 'https://login.tailscale.com/f/serve?node=n1';

    answers['page-devices'] = { status: 200, body: { devices: [] } };
    answers['page-settings-read'] = { status: 200, body: config({}, { environment }) };
    answers['page-tailscale-setup'] = { status: 409, body: { error: `Open this link, approve it, then try again: ${link}` } };
    await opened();
    await go('devices');
    setUp()!.click();
    await settle();
    // The refusal's approval link opens, and the button stays for the next try.
    expect(host.querySelector('.settings-devices .settings-error')?.textContent).toContain('approve it, then try again');
    expect(host.querySelector<HTMLAnchorElement>('.settings-devices .settings-error a')?.href).toBe(link);

    field<HTMLInputElement>('web.autoPair').click();
    await settle();
    answers['page-settings-save'] = { status: 200, body: { saved: true, version: 'v2' } };
    answers['page-tailscale-setup'] = { status: 200, body: { address: 'https://pc.tail.ts.net' } };
    answers['page-settings-read'] = { status: 200, body: config({ web: { autoPair: true, tailscale: true } }, { environment: { ...environment, address: 'https://pc.tail.ts.net' } }) };
    setUp()!.click();
    await settle();
    expect(named('page-settings-save')).toHaveLength(1);
    expect(named('page-tailscale-setup')).toHaveLength(2);
    expect(field<HTMLInputElement>('web.tailscale').checked).toBe(true);
    expect([setUp(), host.querySelector('.settings-devices .settings-error')]).toEqual([null, null]);
  });

  it('says beside the tailnet address when nothing serves it, with the command', async () => {
    const unserved = 'Run this in a terminal on this computer, then try again: tailscale serve --bg 47616';

    answers['page-settings-read'] = { status: 200, body: config({}, { environment: { id: 'e1', address: 'https://pc.tail.ts.net', unserved, copiedFrom: null, os: 'Linux' } }) };
    await opened(true, 'environment');
    expect(host.querySelector('[data-key="settings-environment-address"] [role="alert"]')?.textContent).toBe(unserved);
  });

  it('shows the version and checks for a newer one now', async () => {
    const environment = { id: 'e1', address: null, unserved: null, copiedFrom: null, os: 'Linux' };
    const version = { version: '1.2.0', latest: null, installed: null, checkedAt: null, error: null };
    const row = () => host.querySelector<HTMLElement>('[data-key="settings-version"]')!;

    answers['page-settings-read'] = { status: 200, body: config({}, { environment: { ...environment, update: version } }) };
    await opened(true, 'environment');
    expect(row().querySelector('.settings-value-text')?.textContent).toBe('1.2.0');
    expect(field<HTMLInputElement>('updates.check').checked).toBe(true);

    answers['page-update-check'] = { status: 200, body: { ...version, error: 'Could not get the latest version from the npm registry: it answered 503' } };
    row().querySelector<HTMLElement>('[data-action="update-check"]')!.click();
    await settle();
    expect(row().textContent).toContain('it answered 503');

    answers['page-update-check'] = { status: 200, body: { ...version, latest: '1.3.0', checkedAt: 5 } };
    row().querySelector<HTMLElement>('[data-action="update-check"]')!.click();
    await settle();
    expect(row().querySelector('.settings-value-text')?.textContent).toBe('1.2.0, 1.3.0 is available');
    row().querySelector<HTMLElement>('[data-action="update-install"]')!.click();
    await settle();
    expect(row().querySelector('.settings-value-text')?.textContent).toBe('1.2.0; 1.3.0 will start after active operations finish');

  });

  it('offers no update check for a server built from source', async () => {
    answers['page-settings-read'] = { status: 200, body: config({}, { environment: { id: 'e1', address: null, unserved: null, copiedFrom: null, os: 'Linux' } }) };
    await opened(true, 'environment');

    const row = () => host.querySelector<HTMLElement>('[data-key="settings-version"]')!;

    expect(row().querySelector('.settings-value-text')?.textContent).toBe('Built from source');
    expect([row().querySelector('[data-action="update-check"]'), field('updates.check')]).toEqual([null, null]);
  });

  it('lists the paired environments on Devices in one list, pairs from one panel either way, and forgets one', async () => {
    const now = Date.now();
    const laptop = { environment: 'b2e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b', machine: 'laptop.tail.ts.net', pairedAt: now, usedAt: now, takesMessages: false, takesWork: false };

    answers['page-devices'] = { status: 200, body: { devices: [] } };
    answers['links'] = { status: 200, body: { paired: [laptop] } };
    answers['link-code'] = { status: 409, body: { error: 'Pairing an environment needs remote access.' } };
    const { pane } = await opened();

    await go('devices');

    const block = () => host.querySelector('[data-key="settings-links"]')!;
    const panel = () => block().querySelector('[data-key="pair-panel"]');

    expect(named('links')).toHaveLength(1);
    expect(block().closest('.settings-section')?.querySelector('.settings-section-heading')?.textContent).toBe('Environments');
    expect([...block().querySelectorAll('.device-name')].map((one) => one.textContent)).toEqual(['laptop']);
    // The machine heads the row, so its environment's ID is the row's tooltip.
    expect(block().querySelector('.device-detail')?.textContent).toMatch(/^paired .* · last used /);
    expect(block().querySelector(`[data-key="paired-${laptop.environment}"]`)?.getAttribute('data-tip')).toBe(`Environment ${laptop.environment}`);

    // Its switch, off until turned on, lets its sessions message sessions here.
    const messages = () => block().querySelector<HTMLInputElement>(`[data-key="paired-${laptop.environment}"] .link-messages input[role="switch"]`)!;

    expect([messages().checked, block().querySelector('.link-messages')?.textContent?.trim()]).toEqual([false, 'Allow messages from laptop']);
    answers['link-take-messages'] = { status: 200, body: { paired: [{ ...laptop, takesMessages: true }] } };
    answers['links'] = { status: 200, body: { paired: [{ ...laptop, takesMessages: true }] } };
    messages().click();
    await settle();
    expect(named('link-take-messages').map((one) => one.body)).toEqual([{ environment: laptop.environment, on: true }]);
    expect(messages().checked).toBe(true);

    // Its second switch, apart from messages and off until turned on, lets its sessions start work items here.
    const work = () => block().querySelector<HTMLInputElement>(`[data-key="paired-${laptop.environment}"] .link-work input[role="switch"]`)!;

    expect([work().checked, block().querySelector('.link-work')?.textContent?.trim()]).toEqual([false, 'Allow work items from laptop']);
    answers['link-take-work'] = { status: 200, body: { paired: [{ ...laptop, takesMessages: true, takesWork: true }] } };
    answers['links'] = { status: 200, body: { paired: [{ ...laptop, takesMessages: true, takesWork: true }] } };
    work().click();
    await settle();
    expect(named('link-take-work').map((one) => one.body)).toEqual([{ environment: laptop.environment, on: true }]);
    expect([messages().checked, work().checked]).toEqual([true, true]);

    // Each shows the press while its answer is out; with no answer and no list after it, what the server had.
    answers['links'] = { status: 0, body: { error: 'No answer.' } };
    for (const [route, one] of [['link-take-messages', messages], ['link-take-work', work]] as const) {
      let release!: () => void;

      answers[route] = async () => (await new Promise<void>((done) => (release = done)), { status: 0, body: { error: 'No answer.' } });
      one().click();
      await settle();
      expect([route, one().checked, one().disabled]).toEqual([route, false, true]);
      release();
      await settle();
      expect([route, one().checked, one().disabled]).toEqual([route, true, false]);
    }
    answers['links'] = { status: 200, body: { paired: [laptop] } };

    // While remote access is off the code's half says why, and the other half still pairs.
    buttonIn('[data-key="settings-links"]', 'Pair an environment…').click();
    await settle();
    expect(panel()?.querySelector('[data-key="link-code"] .settings-help')?.textContent).toBe('Pairing an environment needs remote access.');
    expect(panel()?.querySelectorAll('[data-key="pair-at"] input')).toHaveLength(2);

    // Pressed again, or Done, it closes; Esc in it closes it alone, and Settings stays open.
    buttonIn('[data-key="settings-links"]', 'Pair an environment…').click();
    await settle();
    expect(panel()).toBeNull();

    answers['link-code'] = { status: 200, body: { code: 'WXYZ-2345', host: 'pc.tail.ts.net', expiresAt: now + 5 * 60_000 } };
    buttonIn('[data-key="settings-links"]', 'Pair an environment…').click();
    await settle();
    expect(panel()?.querySelector('.pair-code')?.textContent).toBe('WXYZ-2345');
    expect(panel()?.querySelector('.copy-value-text')?.textContent).toBe('https://pc.tail.ts.net');
    expect([...panel()!.querySelectorAll('.settings-subheading')].map((one) => one.textContent)).toEqual(['On the other environment, enter this environment\'s address and code', "Or enter the other environment's address and code"]);
    panel()!.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
    expect([panel(), host.querySelector('.settings-page') !== null]).toEqual([null, true]);

    // The other half pairs this one with another by its address and code.
    const desktop = { environment: '6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f', machine: 'desktop.tail.ts.net', pairedAt: now, usedAt: now, takesMessages: false, takesWork: false };

    buttonIn('[data-key="settings-links"]', 'Pair an environment…').click();
    await settle();

    const [address, code] = [...panel()!.querySelectorAll<HTMLInputElement>('[data-key="pair-at"] input')];

    address!.value = 'desktop.tail.ts.net';
    address!.dispatchEvent(new Event('input', { bubbles: true }));
    code!.value = 'ABCD-EFGH';
    code!.dispatchEvent(new Event('input', { bubbles: true }));
    answers['link-pair-at'] = { status: 200, body: { paired: [laptop, desktop] } };
    answers['links'] = { status: 200, body: { paired: [laptop, desktop] } };
    buttonIn('[data-key="pair-at"]', 'Pair').click();
    await settle();
    expect(named('link-pair-at').map((one) => one.body)).toEqual([{ address: 'desktop.tail.ts.net', code: 'ABCD-EFGH' }]);
    // The side that entered the code closes the panel, its own code with it, and shows the new pairing standing out.
    expect([panel(), block().querySelector(`[data-key="paired-${desktop.environment}"] .device-name`)?.textContent]).toEqual([null, 'desktop']);
    expect([...block().querySelectorAll('.device.paired')].map((one) => one.getAttribute('data-key'))).toEqual([`paired-${desktop.environment}`]);

    answers['link-forget-environment'] = { status: 200, body: { paired: [laptop] } };
    answers['links'] = { status: 200, body: { paired: [laptop] } };
    buttonIn(`[data-key="paired-${desktop.environment}"]`, t('settings.link.endPairing.label')).click();
    await settle();
    expect(named('link-forget-environment').map((one) => one.body)).toEqual([{ environment: desktop.environment }]);
    expect([...block().querySelectorAll('.device-name')].map((one) => one.textContent)).toEqual(['laptop']);
    expect(block().querySelector('.device.paired')).toBeNull();

    // The side that showed the code: once another environment pairs by it, the panel closes, the focus on Pair an environment…, and the
    // new pairing shows, standing out.
    buttonIn('[data-key="settings-links"]', 'Pair an environment…').click();
    await settle();
    expect(panel()?.querySelector('.pair-code')?.textContent).toBe('WXYZ-2345');
    answers['links'] = { status: 200, body: { paired: [laptop, desktop] } };
    pane.environmentPaired();
    await settle();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(button('Pair an environment…'));
    expect([...block().querySelectorAll('.device.paired')].map((one) => one.getAttribute('data-key'))).toEqual([`paired-${desktop.environment}`]);
  });

  it('closes a code another environment used even while the pairings could not be listed', async () => {
    const now = Date.now();

    answers['page-devices'] = { status: 200, body: { devices: [] } };
    answers['links'] = { status: 500, body: { error: 'The store is busy.' } };
    answers['link-code'] = { status: 200, body: { code: 'WXYZ-2345', host: 'pc.tail.ts.net', expiresAt: now + 5 * 60_000 } };

    const { pane } = await opened();

    await go('devices');
    buttonIn('[data-key="settings-links"]', 'Pair an environment…').click();
    await settle();
    expect(host.querySelector('[data-key="pair-panel"] .pair-code')?.textContent).toBe('WXYZ-2345');

    answers['links'] = { status: 200, body: { paired: [{ environment: 'b2e47a90-3c5d-4f6e-8a7b-9c0d1e2f3a4b', machine: 'laptop.tail.ts.net', pairedAt: now, usedAt: now, takesMessages: false, takesWork: false }] } };
    pane.environmentPaired();
    await settle();
    expect(host.querySelector('[data-key="pair-panel"]')).toBeNull();
    expect([...host.querySelectorAll('[data-key="settings-links"] .device-name')].map((one) => one.textContent)).toEqual(['laptop']);
  });

  it('keeps what was typed in a field while the draft holds its reading, and keeps a key the page has no field for', async () => {
    answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, playbooks: { 'dev:x': { description: 'X', template: 'Do' } } }) };
    await opened();

    type('sessions.concurrency', '3 ');
    await settle(CHECK_DELAY_MS);
    expect(field<HTMLInputElement>('sessions.concurrency').value).toBe('3 ');
    expect(named('page-settings-check').at(-1)!.body['settings']).toEqual({ sessions: { nodePath: 'node', concurrency: 3 }, playbooks: { 'dev:x': { description: 'X', template: 'Do' } } });

    // Emptying a field removes its key, so the default applies.
    type('sessions.concurrency', '');
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-check').at(-1)!.body['settings']).toEqual({ sessions: { nodePath: 'node' }, playbooks: { 'dev:x': { description: 'X', template: 'Do' } } });
    expect(host.querySelector('.settings-bar')).toBeNull();
  });

  it('saves the whole draft at the version it started from and reads the file again, staying on the page, from Save and from Ctrl+S', async () => {
    const { pane, closed } = await opened();

    answers['page-settings-save'] = (body) => {
      answers['page-settings-read'] = { status: 200, body: config(body['value'], { settings: { path: 'C:/home/.volant/settings.json', version: 'v2', value: body['value'], error: null } }) };
      return { status: 200, body: { saved: true, version: 'v2' } };
    };
    await go('harnesses');
    field<HTMLInputElement>('harnesses.claude.codeMode').click();
    await settle();
    host.querySelector('.settings')!.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    await settle();
    expect(named('page-settings-save')).toEqual([{ name: 'page-settings-save', body: { value: { sessions: { nodePath: 'node' }, harnesses: { claude: { codeMode: true } } }, version: 'v1', configDir: 'C:/home/.volant', shape: SETTINGS_SHAPE } }]);
    expect(pane.isOpen()).toBe(true);
    expect(host.querySelector('.settings-status')?.textContent).toBe('Saved');

    await go('display');
    field<HTMLInputElement>('web.focusMode').click();
    expect(host.querySelector('.settings-nav-entry.current .settings-dirty')).not.toBeNull();
    button('Save').click();
    await settle();
    expect(named('page-settings-save').at(-1)!.body).toMatchObject({ value: { sessions: { nodePath: 'node' }, harnesses: { claude: { codeMode: true } }, web: { focusMode: false } }, version: 'v2' });
    // Save keeps the page; Settings closes only by leaving it.
    expect(pane.isOpen()).toBe(true);
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('Display');
    expect(host.querySelector('.settings-status')?.textContent).toBe('Saved');
    expect(closed).not.toHaveBeenCalled();
  });

  it('shows a refused save in the bar and keeps the draft, and says why Save is off when the file changed on disk', async () => {
    answers['harnesses/status'] = pickable();
    const { pane } = await opened();

    answers['page-settings-save'] = { status: 409, body: { errors: ['settings.json changed on disk after Settings read it. Discard your changes to load the changed file.'] } };
    await go('triage');
    await pickModel('triage.model', 'haiku');
    button('Save').click();
    await settle();
    expect(pane.isOpen()).toBe(true);
    expect(texts('.settings-bar .settings-error')).toEqual(['settings.json changed on disk after Settings read it. Discard your changes to load the changed file.']);
    expect(pane.state()?.draft).toEqual({ sessions: { nodePath: 'node' }, triage: { harness: 'claude', model: 'haiku' } });

    // The page reads the file again when it comes back into view; another version under the draft turns Save off.
    answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' } }, { settings: { path: 'p', version: 'v9', value: { sessions: { nodePath: 'node' } }, error: null } }) };
    await pane.reload();
    await settle();
    expect(host.querySelector('.settings-warning')?.textContent).toBe('settings.json changed on disk, so your changes cannot be saved. Discard your changes to load the updated file.');
    expect(button('Save').disabled).toBe(true);
    expect(button('Discard').disabled).toBe(false);
  });

  it("reads settings.json again after a refused save when the config event came while the save ran", async () => {
    const pane = (await opened()).pane;
    let release: (answer: Answer) => void = () => {};

    answers['page-settings-save'] = () => new Promise<Answer>((resolve) => (release = resolve)) as never;
    type('sessions.artifactsFolder', 'opus');
    button('Save').click();
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-save')).toHaveLength(1);

    const reads = named('page-settings-read').length;

    answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' } }, { settings: { path: 'p', version: 'v7', value: { sessions: { nodePath: 'node' } }, error: null } }) };
    await pane.reload();
    expect(named('page-settings-read')).toHaveLength(reads);
    release({ status: 409, body: { errors: ['settings.json changed on disk after Settings read it. Discard your changes to load the changed file.'] } });
    await settle();
    expect(named('page-settings-read')).toHaveLength(reads + 1);
    expect(host.querySelector('.settings-warning')?.textContent).toBe('settings.json changed on disk, so your changes cannot be saved. Discard your changes to load the updated file.');
    expect(button('Save').disabled).toBe(true);
  });

  it('asks before closing over unsaved changes: Keep editing stays, Discard closes without saving, and Escape asks too', async () => {
    const { pane } = await opened();

    type('sessions.artifactsFolder', 'opus');
    host.querySelector<HTMLButtonElement>('.settings-close')!.click();
    await settle();
    expect(host.querySelector('.settings-ask .dialog-title')?.textContent).toBe('Save changes to settings?');
    button('Keep editing').click();
    await settle();
    expect(host.querySelector('.settings-ask')).toBeNull();
    expect(pane.isOpen()).toBe(true);

    host.querySelector('.settings')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(host.querySelector('.settings-ask')).not.toBeNull();
    host.querySelector<HTMLButtonElement>('.settings-ask .dialog-button.danger')!.click();
    await settle();
    expect(pane.isOpen()).toBe(false);
    expect(named('page-settings-save')).toHaveLength(0);

    // Opened again, the file shows without the dropped draft; with no changes, Close closes at once.
    pane.open('sessions');
    await settle();
    expect(field<HTMLInputElement>('sessions.artifactsFolder').value).toBe('');
    host.querySelector<HTMLButtonElement>('.settings-close')!.click();
    expect(pane.isOpen()).toBe(false);
  });

  describe('while an answer takes more than a second', () => {
    /** Holds the answer to `name` until `answered`, which then checks no button still shows that it works. */
    const hold = (name: string, answer: Answer) => {
      let release!: (answer: Answer) => void;

      answers[name] = () => new Promise<Answer>((done) => (release = done)) as never;
      return async () => {
        release(answer);
        await settle();
        expect(host.querySelector('button[aria-busy="true"]')).toBeNull();
      };
    };
    const now = Date.now();
    const relayed = { id: '0123abcd', label: 'Android · Chrome', host: 'laptop.tail.ts.net', login: 'alex@example.com', pageOrigin: 'https://desktop.tail.ts.net', via: 'desktop', createdAt: now, usedAt: now, current: false, name: null, enabled: true };

    it('shows the button pressed as working: Pair a device, Check now and the bar\'s Save', async () => {
      const update = { version: '1.2.0', latest: null, installed: null, checkedAt: null, error: null };

      answers['page-settings-read'] = { status: 200, body: config({}, { environment: { id: 'e1', address: null, unserved: null, copiedFrom: null, os: 'Linux', update } }) };
      await opened(true, 'devices');

      let answered = hold('page-pair', { status: 409, body: { error: 'Remote access is off.' } });

      await expectWorking(host, '.device-pair');
      await answered();

      await go('environment');
      answered = hold('page-update-check', { status: 200, body: update });
      await expectWorking(host, '[data-action="update-check"]');
      await answered();

      await go('sessions');
      type('sessions.artifactsFolder', 'opus');
      await settle(CHECK_DELAY_MS);
      answered = hold('page-settings-save', { status: 409, body: { error: 'The disk is full.' } });
      await expectWorking(host, '.settings-bar .primary');
      await answered();
    });

    it('keeps the question of a sign-out open until it ended, taking nothing else meanwhile', async () => {
      answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, web: { autoPair: true } }) };
      answers['page-devices'] = { status: 200, body: { devices: [relayed] } };
      await opened(true, 'devices');
      buttonIn('[data-key="device-0123abcd"]', 'Sign out').click();
      await settle();

      const answered = hold('page-device-revoke', { status: 200, body: { revoked: 1 } });

      await expectWorking(host, '[data-action="sign-out-confirm"]');
      host.querySelector('.settings')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle();
      expect(buttonIn('.settings-ask', 'Cancel').disabled).toBe(true);
      await answered();
      expect(host.querySelector('.settings-ask')).toBeNull();
    });

    it('keeps the close question open while its Save runs, then closes Settings, or only the question where the save is refused', async () => {
      const { pane } = await opened();
      const save = '.settings-ask .dialog-button.primary';

      type('sessions.artifactsFolder', 'opus');
      await settle(CHECK_DELAY_MS);
      host.querySelector<HTMLButtonElement>('.settings-close')!.click();
      await settle();

      let answered = hold('page-settings-save', { status: 409, body: { error: 'The disk is full.' } });

      await expectWorking(host, save);
      expect([...host.querySelectorAll<HTMLButtonElement>('.settings-ask button')].every((one) => one.disabled)).toBe(true);
      await answered();
      expect([host.querySelector('.settings-ask'), host.querySelector('.settings-bar .settings-error')?.textContent, pane.isOpen()]).toEqual([null, 'The disk is full.', true]);

      host.querySelector<HTMLButtonElement>('.settings-close')!.click();
      await settle();
      answered = hold('page-settings-save', { status: 200, body: { saved: true, version: 'v2' } });
      answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node', artifactsFolder: 'opus' } }) };
      await expectWorking(host, save);
      await answered();
      expect(pane.isOpen()).toBe(false);
    });
  });

  it('stays open with an edit made while Save in the close question closes it', async () => {
    const saveAndClose = () => {
      host.querySelector<HTMLButtonElement>('.settings-close')!.click();
      host.querySelector<HTMLButtonElement>('.settings-ask .dialog-button.primary')!.click();
    };
    const { pane, closed } = await opened();
    let release: (answer: Answer) => void = () => {};

    answers['page-settings-save'] = (body) => {
      answers['page-settings-read'] = { status: 200, body: config(body['value'], { settings: { path: 'C:/home/.volant/settings.json', version: 'v2', value: body['value'], error: null } }) };
      return new Promise<Answer>((resolve) => (release = resolve)) as never;
    };
    type('sessions.artifactsFolder', 'opus');
    saveAndClose();
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-save')).toHaveLength(1);

    type('sessions.artifactsFolder', 'sonnet');
    release({ status: 200, body: { saved: true, version: 'v2' } });
    await settle();
    expect(named('page-settings-save')[0]!.body['value']).toEqual({ sessions: { nodePath: 'node', artifactsFolder: 'opus' } });
    expect(pane.isOpen()).toBe(true);
    expect(closed).not.toHaveBeenCalled();
    expect(pane.state()?.draft).toEqual({ sessions: { nodePath: 'node', artifactsFolder: 'sonnet' } });
    expect(host.querySelector('.settings-status')?.textContent).toBe('Unsaved changes');

    // Closing again still asks, and its Save writes the edit and closes.
    host.querySelector<HTMLButtonElement>('.settings-close')!.click();
    host.querySelector<HTMLButtonElement>('.settings-ask .dialog-button.primary')!.click();
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-save').at(-1)!.body).toMatchObject({ value: { sessions: { nodePath: 'node', artifactsFolder: 'sonnet' } }, version: 'v2' });
    release({ status: 200, body: { saved: true, version: 'v3' } });
    await settle();
    expect(pane.isOpen()).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('asks on Close while a save runs, even when an edit reverted the draft, and Save then writes that draft', async () => {
    const { pane, closed } = await opened();
    const releases: Array<(answer: Answer) => void> = [];

    answers['page-settings-save'] = (body) => {
      answers['page-settings-read'] = { status: 200, body: config(body['value'], { settings: { path: 'C:/home/.volant/settings.json', version: `v${releases.length + 2}`, value: body['value'], error: null } }) };
      return new Promise<Answer>((resolve) => releases.push(resolve)) as never;
    };
    type('sessions.artifactsFolder', 'opus');
    buttonIn('.settings-bar', 'Save').click();
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-save')).toHaveLength(1);

    // Back to the file's value, the draft matches the file, but the save in flight writes opus.
    type('sessions.artifactsFolder', '');
    expect(pane.state()?.dirty).toBe(false);
    host.querySelector<HTMLButtonElement>('.settings-close')!.click();
    expect(pane.isOpen()).toBe(true);
    expect(host.querySelector('.settings-ask .dialog-title')?.textContent).toBe('Save changes to settings?');

    host.querySelector<HTMLButtonElement>('.settings-ask .dialog-button.primary')!.click();
    releases[0]!({ status: 200, body: { saved: true, version: 'v2' } });
    await settle(CHECK_DELAY_MS);
    expect(pane.isOpen()).toBe(true);
    expect(named('page-settings-save').map((one) => one.body['value'])).toEqual([{ sessions: { nodePath: 'node', artifactsFolder: 'opus' } }, { sessions: { nodePath: 'node' } }]);
    expect(named('page-settings-save')[1]!.body['version']).toBe('v2');
    releases[1]!({ status: 200, body: { saved: true, version: 'v3' } });
    await settle();
    expect(pane.isOpen()).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['with a read of the file due', true],
    ['with no read due', false],
  ])('stays open with the refusal and sends no second save when the save already running is refused, %s', async (_, readDue) => {
    const { pane, closed } = await opened();
    let release: (answer: Answer) => void = () => {};
    const refusal = 'settings.json changed on disk after Settings read it. Discard your changes to load the changed file.';

    answers['page-settings-save'] = () => new Promise<Answer>((resolve) => (release = resolve)) as never;
    type('sessions.artifactsFolder', 'opus');
    buttonIn('.settings-bar', 'Save').click();
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-save')).toHaveLength(1);

    if (readDue) {
      // A config event while the save runs reads the file once the refusal comes.
      answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' } }, { settings: { path: 'p', version: 'v7', value: { sessions: { nodePath: 'node' } }, error: null } }) };
      await pane.reload();
    }

    host.querySelector<HTMLButtonElement>('.settings-close')!.click();
    host.querySelector<HTMLButtonElement>('.settings-ask .dialog-button.primary')!.click();
    release({ status: 409, body: { errors: [refusal] } });
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-save')).toHaveLength(1);
    expect(pane.isOpen()).toBe(true);
    expect(closed).not.toHaveBeenCalled();
    expect(texts('.settings-bar .settings-error')).toEqual([refusal]);
    expect(pane.state()?.draft).toEqual({ sessions: { nodePath: 'node', artifactsFolder: 'opus' } });
    // Save turns off only once the read shows the file changed on disk.
    expect(button('Save').disabled).toBe(readDue);
  });

  it('keeps the draft when the config folder changes, but offers only Discard, since the draft was for the other folder', async () => {
    const { pane } = await opened();

    type('sessions.artifactsFolder', 'opus');
    answers['page-settings-read'] = { status: 200, body: config({}, { configDir: 'D:/other' }) };
    await pane.reload();
    await settle();
    expect(pane.state()?.draft).toEqual({ sessions: { nodePath: 'node', artifactsFolder: 'opus' } });
    expect(host.querySelector('.settings-warning')?.textContent).toBe('settings.json changed on disk, so your changes cannot be saved. Discard your changes to load the updated file.');
    expect(button('Save').disabled).toBe(true);
    expect(button('Discard').disabled).toBe(false);
    host.querySelector('.settings')!.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-save')).toEqual([]);
  });

  it('saves nothing when the config folder changes while a save waits for its check', async () => {
    const { pane } = await opened();

    answers['page-settings-check'] = (async () => {
      answers['page-settings-read'] = { status: 200, body: config({}, { configDir: 'D:/other' }) };
      answers['page-settings-check'] = { status: 200, body: { issues: [] } };
      await pane.reload();
      return { status: 200, body: { issues: [] } };
    }) as unknown as () => Answer;
    type('sessions.artifactsFolder', 'opus');
    // Saved before the edit's check ran, the save waits for it.
    host.querySelector('.settings')!.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    await settle(CHECK_DELAY_MS);
    expect(pane.state()?.config.configDir).toBe('D:/other');
    expect(named('page-settings-save')).toEqual([]);
    expect(host.querySelector('.settings-warning')?.textContent).toBe('settings.json changed on disk, so your changes cannot be saved. Discard your changes to load the updated file.');
  });

  it('stays open when the config folder changed after Save wrote the draft and before Settings read the file again', async () => {
    const { pane, closed } = await opened();

    answers['page-settings-save'] = () => {
      answers['page-settings-read'] = { status: 200, body: config({}, { configDir: 'D:/other' }) };
      return { status: 200, body: { saved: true, version: 'v2' } };
    };
    type('sessions.artifactsFolder', 'opus');
    host.querySelector<HTMLButtonElement>('.settings-close')!.click();
    host.querySelector<HTMLButtonElement>('.settings-ask .dialog-button.primary')!.click();
    await settle(CHECK_DELAY_MS);
    // The save went to the folder the draft was read from.
    expect(named('page-settings-save').map((one) => one.body['configDir'])).toEqual(['C:/home/.volant']);
    expect(pane.isOpen()).toBe(true);
    expect(closed).not.toHaveBeenCalled();
    expect(pane.state()?.config.configDir).toBe('D:/other');
  });

  it('closes on a press on the dimmed backdrop as Close does, asking first over unsaved changes, and not on a press inside the dialog', async () => {
    const { pane } = await opened();
    const backdrop = host.querySelector<HTMLElement>('.settings-backdrop')!;

    expect(backdrop.querySelector('.settings[role="dialog"]')).not.toBeNull();
    host.querySelector<HTMLElement>('.settings-page')!.click();
    expect(pane.isOpen()).toBe(true);

    type('sessions.artifactsFolder', 'opus');
    host.querySelector<HTMLElement>('.settings-backdrop')!.click();
    await settle();
    expect(host.querySelector('.settings-ask .dialog-title')?.textContent).toBe('Save changes to settings?');
    // The editor behind the question takes no focus until it closes.
    expect(host.querySelector('.settings > .settings-body')?.hasAttribute('inert')).toBe(true);
    expect(host.querySelector('.settings > .settings-bar')?.hasAttribute('inert')).toBe(true);
    button('Keep editing').click();
    await settle();
    expect(pane.isOpen()).toBe(true);
    expect(host.querySelector('.settings > .settings-body')?.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(host.querySelector('.settings-close'));

    button('Discard').click();
    await settle();
    pane.open();
    await settle();
    host.querySelector<HTMLElement>('.settings-backdrop')!.click();
    expect(pane.isOpen()).toBe(false);
  });

  it("Discard drops every unsaved change and reads the file again, keeping the page, or showing General for a page the change made", async () => {
    answers['page-settings-read'] = { status: 200, body: config({ projects: { acme: { name: 'ACME' } }, sessions: { nodePath: 'node' } }) };
    const { pane } = await opened();

    type('sessions.artifactsFolder', 'opus');
    button('Discard').click();
    await settle();
    expect(pane.isOpen()).toBe(true);
    expect(named('page-settings-save')).toHaveLength(0);
    expect(named('page-settings-read')).toHaveLength(2);
    expect([host.querySelector('.settings-page-heading')?.textContent, field<HTMLInputElement>('sessions.artifactsFolder').value, host.querySelector('.settings-bar')]).toEqual(['Sessions', '', null]);

    // A source the draft added has no page once dropped.
    await go('sources');
    host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="add-source:github"]')!.click();
    await settle();
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('GitHub');
    button('Discard').click();
    await settle();
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('General');
    expect(host.querySelector('.settings-nav-entry[data-key="source:github"]')).toBeNull();
  });

  it('shows an error that names no field at the top of every page, opens Advanced for a new error there, and says when settings.json cannot be read', async () => {
    answers['page-settings-check'] = { status: 200, body: { issues: [issue('extra', 'settings.extra is not a setting.'), issue('triage.timeoutSeconds', 'triage.timeoutSeconds must be a whole number of at least 1.'), issue('sessions.nodePath', 'sessions.nodePath must be a path to node or node.exe with no spaces or shell characters.')] } };
    await opened();

    expect(texts('.settings-page-inner > .settings-error')).toEqual(['settings.extra is not a setting. Fix it in settings.json: C:/home/.volant/settings.json']);
    // Each field's error marks its own page: Triage and Advanced, not Sessions, though nodePath sits in the sessions object.
    expect(texts('.settings-nav-entry:has(.settings-errors) .settings-nav-label')).toEqual(['Advanced', 'Triage']);
    await go('triage');
    expect(texts('.settings-page-inner > .settings-error')).toEqual(['settings.extra is not a setting. Fix it in settings.json: C:/home/.volant/settings.json']);
    expect(host.querySelector('.settings-toggle')?.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[data-path="triage.timeoutSeconds"] .settings-field-error')?.textContent).toBe('Use a whole number of at least 1.');
    // The operator can close it again.
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await settle();
    expect(host.querySelector('[data-path="triage.timeoutSeconds"]')).toBeNull();
    await go('advanced');
    expect(host.querySelector('[data-path="sessions.nodePath"] .settings-field-error')?.textContent).toBe('Use a path to node or node.exe with no spaces or shell characters.');

    answers['page-settings-read'] = { status: 200, body: config(undefined, { settings: { path: 'C:/s.json', version: null, value: undefined, error: 'Unexpected token } in JSON at position 4' } }) };
    answers['page-settings-check'] = { status: 200, body: { issues: [] } };
    host = document.createElement('div');
    document.body.replaceChildren(host);

    const other = start();

    other.pane.open();
    await settle();
    // settings.json's path shows with its error, since no page shows it then.
    expect(texts('.settings-page .settings-error')).toEqual(['C:/s.json: Unexpected token } in JSON at position 4']);
    expect(host.querySelector('.settings-page .settings-message')?.textContent).toBe('Correct the file in an editor. The page reads the file again when the file changes.');
    expect(host.querySelector('.settings-status')?.textContent).toBe('settings.json cannot be read');
    // The navigation stays, as the server's answer names the file and the config folder.
    expect(texts('.settings-nav-entry .settings-nav-label')).toEqual(['General', 'Devices', 'Advanced', '+ New project', 'Repositories', 'Sources', 'Playbooks', 'Schedules', 'Sessions', 'Models and harnesses', 'Triage', 'Plugins', 'Display', 'Appearance', 'Embedded browser']);
  });

  it('opens at the page it is given and lists the paired devices there while settings.json cannot be read', async () => {
    answers['page-settings-read'] = { status: 200, body: config(undefined, { settings: { path: 'C:/s.json', version: null, value: undefined, error: 'Unexpected token } in JSON at position 4' } }) };
    answers['page-devices'] = { status: 200, body: { devices: [{ id: '0123abcd', label: 'Android · Chrome', host: 'pc.tail.ts.net', login: 'alex@example.com', pageOrigin: null, via: null, createdAt: Date.now(), usedAt: Date.now(), current: false, name: null, enabled: true }] } };
    const { pane } = start();

    pane.open('devices');
    await settle();
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('Devices');
    expect(named('page-devices')).toHaveLength(1);
    expect(texts('.settings-devices .device-name')).toEqual(['Android · Chrome']);
    expect([...host.querySelectorAll('[data-key="device-0123abcd"] button')].map((one) => one.textContent)).toEqual(['Rename', 'Sign out']);
  });

  it('says why when the server does not answer', async () => {
    answers['page-settings-read'] = { status: 0, body: { error: 'The server did not answer: offline' } };
    await opened();

    expect(host.querySelector('.settings-message')?.textContent).toBe('The server did not answer: offline');
  });

  it("leaves a playbook's errors off General, shows a null value as empty, and shows a failed read in the navigation for a phone", async () => {
    answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node', artifactsFolder: null }, playbooks: { 'dev:x': { description: 'X', template: '{{nope}}' } } }) };
    answers['page-settings-check'] = { status: 200, body: { issues: [{ path: 'playbooks.dev:x.template', message: 'playbooks.dev:x: Unknown template variable: nope.', scope: 'playbook' }] } };
    await opened();

    expect(host.querySelectorAll('.settings-page .settings-error')).toHaveLength(0);
    expect(host.querySelector('.settings-nav-entry.current .settings-errors')).toBeNull();
    expect(host.querySelector('.settings-status')?.textContent).toBe('1 error');
    expect(field<HTMLInputElement>('sessions.artifactsFolder').value).toBe('');

    host = document.createElement('div');
    document.body.replaceChildren(host);
    answers['page-settings-read'] = { status: 0, body: { error: 'The server did not answer: offline' } };
    await opened();
    expect(host.querySelector('.settings-nav .settings-nav-message')?.textContent).toBe('The server did not answer: offline');
  });

  describe('Models and harnesses', () => {
    const program = (name: string) => ({ name, install: { url: `https://example.com/${name}`, command: `npm install -g ${name}` }, update: `${name} update`, signIn: `${name} login` });
    const harness = (id: string, patch: Record<string, unknown>) => ({
      id, status: 'ready', reason: null, version: '2.0.0', minVersion: '2.0.0', found: 'path', path: `C:/bin/${id}.exe`, signIn: 'Plan', enabled: true, checkedAt: 1_000,
      detected: 'ready', signedIn: true, override: false, mark: { label: id, icon: 'M0 0' }, program: program(id), ...patch,
    });
    const card = (id: string) => host.querySelector<HTMLElement>(`[data-key="harness-${id}"]`)!;
    const facts = (id: string) => [...card(id).querySelectorAll('.settings-harness-fact')].map((one) => [one.querySelector('.settings-harness-fact-label')!.textContent, one.querySelector('.settings-harness-fact-value')!.textContent]);

    it('reads the status when the page opens, and draws each harness as detection found it, with the commands that fix it', async () => {
      answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', {}), harness('codex', { status: 'not-found', reason: 'Codex is not installed.', detected: 'not-found', version: null, found: null, path: undefined, signIn: null, signedIn: null })] } };
      await opened();
      await go('harnesses');

      expect(named('harnesses/status').map((one) => one.body)).toEqual([{ refresh: 'stale' }]);
      expect(card('claude').querySelector('.settings-harness-status')?.textContent).toBe('Ready');
      expect(facts('claude')).toEqual([
        ['Program', 'C:/bin/claude.exefound on PATH'],
        ['Sign-in', 'Signed in · Plan'],
      ]);
      // A harness that cannot run shows only how to fix it, not its settings.
      expect(card('codex').querySelector('.settings-harness-status')?.textContent).toBe('Not found');
      expect(facts('codex')).toEqual([
        ['Program', 'Not found on PATH or in the usual folders.'],
        ['Install', 'https://example.com/codexnpm install -g codex'],
      ]);
      expect(card('codex').querySelector('[data-path="harnesses.codex.model"]')).toBeNull();
      // The path field shows on every card, with the program found as its placeholder.
      expect(field<HTMLInputElement>('harnesses.claude.path').value).toBe('');
      expect(field<HTMLInputElement>('harnesses.claude.path').placeholder).toBe('C:/bin/claude.exe');
      expect(field<HTMLInputElement>('harnesses.codex.path').placeholder).toBe('Detected automatically');

      button('Refresh').click();
      await settle();
      expect(named('harnesses/status').map((one) => one.body)).toEqual([{ refresh: 'stale' }, { refresh: 'all' }]);
    });

    it('shows Signed out with its sign-in command, Outdated with its update, an unknown sign-in, and the default harness that is not offered', async () => {
      answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, models: { default: { harness: 'codex' } } }) };
      answers['harnesses/status'] = { status: 200, body: { harnesses: [
        harness('claude', { status: 'signed-out', reason: 'Claude is signed out.', detected: 'signed-out', signIn: null, signedIn: false }),
        harness('codex', { status: 'outdated', reason: 'Codex 1.0.0 is older than 2.0.0.', detected: 'outdated', detectedReason: 'Codex 1.0.0 is older than 2.0.0.', version: '1.0.0' }),
      ] } };
      await opened();
      await go('harnesses');

      expect(facts('claude')[1]).toEqual(['Sign-in', 'Signed out.claude login']);
      expect(facts('codex').slice(0, 2)).toEqual([
        ['Version', '1.0.0 is older than 2.0.0, which Volant Code needs.'],
        ['Update', 'codex update'],
      ]);
      // What each status means for starts is its label's tooltip.
      expect([card('claude'), card('codex')].map((one) => one.querySelector('.settings-harness-status')?.getAttribute('data-tip'))).toEqual(['Offered with a warning. Volant Code will not start work automatically in this harness until the harness is ready.', 'Not offered for new sessions. Running sessions continue.']);
      expect(host.querySelector('[data-key="harness-default-warning"]')?.textContent).toBe('Codex 1.0.0 is older than 2.0.0. Open harness settings');
      buttonIn('[data-key="harness-default-warning"]', 'Open harness settings').click();
      await settle();
      expect(host.querySelector('.settings-page-heading')?.textContent).toBe('Codex');

      answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', { signIn: null, signedIn: null }), harness('codex', {})] } };
      await go('harnesses');
      button('Refresh').click();
      await settle();
      expect(facts('claude')[1]).toEqual(['Sign-in', 'claude did not say whether it is signed in.']);
    });

    it('follows the draft switch: Off shows the head alone before Save, and On shows what detection found though the file says off', async () => {
      answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, harnesses: { codex: { enabled: false } } }) };
      answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', {}), harness('codex', { status: 'off', reason: 'Codex is off in Settings.', detected: 'error', detectedReason: 'Codex did not answer --version.' })] } };
      await opened();
      await go('harnesses');

      expect(card('codex').querySelector('.settings-harness-status')?.textContent).toBe('Off');
      expect(card('codex').querySelector('.settings-harness-facts')).toBeNull();
      // The switch's tip gives its state and the On field's help, which the card shows nowhere else.
      expect(card('claude').querySelector('.settings-harness-switch')?.getAttribute('data-tip')).toBe('Claude is on. Offer Claude Code for new work when it is installed.');
      // A press on the drawn switch flips it, as on a phone.
      card('codex').querySelector<HTMLElement>('.settings-switch-track')!.click();
      await settle();
      expect(card('codex').querySelector('.settings-harness-status')?.textContent).toBe('Error');
      expect(facts('codex')[0]).toEqual(['Problem', 'Codex did not answer --version.']);
      field<HTMLInputElement>('harnesses.claude.enabled').click();
      await settle();
      expect(card('claude').querySelector('.settings-harness-status')?.textContent).toBe('Off');
      expect(card('claude').querySelector('[data-path="harnesses.claude.model"]')).toBeNull();
      expect(card('claude').querySelector('.settings-harness-status')?.getAttribute('data-tip')).toBe('Not offered anywhere. The settings are kept.');
    });

    it('shows a harness a save changed as Checking until a newer result comes, and drops an older read', async () => {
      let detected = harness('claude', {});
      answers['harnesses/status'] = () => ({ status: 200, body: { harnesses: [detected, harness('codex', {})] } });
      answers['page-settings-save'] = (body) => {
        answers['page-settings-read'] = { status: 200, body: config(body['value'], { settings: { path: 'C:/home/.volant/settings.json', version: 'v2', value: body['value'], error: null } }) };
        return { status: 200, body: { saved: true, version: 'v2' } };
      };
      const { pane } = await opened();
      await go('harnesses');

      const mode = field<HTMLSelectElement>('harnesses.claude.permissionMode');
      mode.value = 'acceptEdits';
      mode.dispatchEvent(new Event('change', { bubbles: true }));
      host.querySelector('.settings')!.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
      await settle();
      // The read after the save came before the server read the file, so its result is the one from before.
      expect(card('claude').querySelector('.settings-harness-status')?.textContent).toBe('Checking…');
      detected = harness('claude', { checkedAt: 2_000, status: 'signed-out', detected: 'signed-out', signedIn: false, signIn: null });
      await pane.reload();
      await settle();
      expect(card('claude').querySelector('.settings-harness-status')?.textContent).toBe('Signed out');
    });

    it('leaves a harness ready after a save that only writes a setting at its default, and lets Refresh win over a background read', async () => {
      answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, harnesses: { claude: { permissionMode: 'auto' } } }) };
      answers['page-settings-save'] = (body) => {
        answers['page-settings-read'] = { status: 200, body: config(body['value'], { settings: { path: 'C:/home/.volant/settings.json', version: 'v2', value: body['value'], error: null } }) };
        return { status: 200, body: { saved: true, version: 'v2' } };
      };
      let reply: (answer: Answer) => void = () => {};
      answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', {}), harness('codex', {})] } };
      const { pane } = await opened();
      await go('harnesses');

      // The explicit default goes, which the server reads as the same setting, so it detects nothing again.
      const mode = field<HTMLSelectElement>('harnesses.claude.permissionMode');
      mode.value = '';
      mode.dispatchEvent(new Event('change', { bubbles: true }));
      host.querySelector('.settings')!.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
      await settle();
      expect(card('claude').querySelector('.settings-harness-status')?.textContent).toBe('Ready');

      // Refresh is answered after a background read starts; the read waits for it, so Refresh's newer result shows.
      answers['harnesses/status'] = () => new Promise<Answer>((resolve) => (reply = resolve)) as never;
      button('Refresh').click();
      await settle();
      answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', {}), harness('codex', {})] } };
      await pane.reload();
      await settle();
      reply({ status: 200, body: { harnesses: [harness('claude', { status: 'signed-out', detected: 'signed-out', signedIn: false, signIn: null, checkedAt: 3_000 }), harness('codex', {})] } });
      await settle();
      expect(card('claude').querySelector('.settings-harness-status')?.textContent).toBe('Signed out');
    });

    describe('Models', () => {
      const model = (id: string, patch: Record<string, unknown>) => ({
        harness: 'codex', id, label: id, coding: null, efforts: [], speeds: [], isDefault: false, from: 'listed', hidden: false, via: null, shown: true, rule: 'newest', ...patch,
      });
      const listed = (models: unknown[], providers: unknown[], patch: Record<string, unknown> = {}) => ({ ownProvider: 'openai', models: { from: 'listed', at: 1_000, providers, models, ...patch } });
      const openai = { id: 'openai', label: 'OpenAI' };
      const google = { id: 'google', label: 'Google' };
      const models = (id: string) => [...card(id).querySelectorAll<HTMLElement>('.settings-models-group')].map((group) => [
        group.dataset['provider'],
        [...group.querySelectorAll<HTMLElement>('.settings-model:not(.settings-model-provider)')].map((row) => [row.querySelector('.settings-model-name')!.textContent, row.querySelector('.settings-model-note')?.textContent ?? '', row.querySelector('input')!.checked]),
      ]);
      const toggle = (id: string, model: string) => card(id).querySelector<HTMLElement>(`[data-model="${model}"] .settings-switch-track`)!.click();
      const save = () => host.querySelector('.settings')!.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));

      it('lists the models ungrouped with one provider, leaving out older generations but one switched on while they are hidden, and never a default', async () => {
        answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, harnesses: { codex: { models: { 'gpt-5.0': 'shown' } } } }) };
        answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', {}), harness('codex', listed([
          model('gpt', { alias: true, family: 'gpt' }),
          model('gpt-6.2', { label: 'GPT 6.2', family: 'gpt', isDefault: true, provider: 'openai' }),
          model('gpt-6.1', { label: 'GPT 6.1', family: 'gpt', provider: 'openai' }),
          model('gpt-5.0', { label: 'GPT 5.0', family: 'gpt', provider: 'openai' }),
          model('cyber', { label: 'Cyber', coding: false, provider: 'openai' }),
          model('hid', { label: 'Hid', hidden: true, provider: 'openai' }),
        ], [openai]))] } };
        await opened();
        await go('harnesses');

        // Older generations, hidden by default, leave out an older one but one whose own switch is on, which keeps its tag.
        expect(models('codex')).toEqual([['', [
          // The model Codex marks only fills in Settings' model once, so its row says nothing of it.
          ['GPT 6.2', '', true],
          ['GPT 5.0', 'older generation', true],
        ]]]);
        // A model not for coding, or that the harness hides, never shows, so it has no row.
        expect(card('codex').querySelector('[data-model="cyber"]')).toBeNull();

        // Shown, every row lists; the choice is this device's, kept per harness, and never a setting.
        const link = () => card('codex').querySelector<HTMLButtonElement>('.settings-models-head .settings-link')!;
        expect(link().textContent).toBe('Show older generations');
        const checks = named('page-settings-check').length;
        // Each model keeps its own row and switch as rows come and go, so no switch slides as if its choice changed.
        const switchOf = (model: string) => card('codex').querySelector(`[data-model="${model}"] input`);
        const kept = switchOf('gpt-5.0');
        link().click();
        await settle(CHECK_DELAY_MS);
        expect(link().textContent).toBe('Hide older generations');
        expect(switchOf('gpt-5.0')).toBe(kept);
        expect(models('codex')).toEqual([['', [
          ['GPT 6.2', '', true],
          ['GPT 6.1', 'older generation', false],
          ['GPT 5.0', '', true],
        ]]]);
        expect(localStorage.getItem('volant.showOlderModels.codex')).toBe('1');
        expect(named('page-settings-check')).toHaveLength(checks);
        expect(host.querySelector('.settings-nav-entry[data-key="harnesses"] .settings-dirty')).toBeNull();
      });

      it('leaves out an older generation when Hide older generations hides them again, and drops a kept one switched off', async () => {
        answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, harnesses: { codex: { models: { 'gpt-6.2': 'hidden', 'gemini-3': 'shown' } } } }) };
        answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', {}), harness('codex', listed([
          model('gpt-6.2', { label: 'GPT 6.2', family: 'gpt', provider: 'openai' }),
          model('gpt-6.1', { label: 'GPT 6.1', family: 'gpt', provider: 'openai' }),
          model('gemini-4', { label: 'Gemini 4', family: 'gemini', provider: 'google' }),
          model('gemini-3', { label: 'Gemini 3', family: 'gemini', provider: 'google' }),
        ], [openai, google]))] } };
        localStorage.setItem('volant.showOlderModels.codex', '1');
        await opened();
        await go('harnesses');

        // Hiding them again forgets the device's choice.
        const link = card('codex').querySelector<HTMLButtonElement>('.settings-models-head .settings-link')!;
        expect(link.textContent).toBe('Hide older generations');
        link.click();
        await settle();
        expect(link.textContent).toBe('Show older generations');
        expect(localStorage.getItem('volant.showOlderModels.codex')).toBeNull();
        expect(models('codex')).toEqual([
          ['openai', [['GPT 6.2', '', false]]],
          ['google', [['Gemini 4', '', true], ['Gemini 3', 'older generation', true]]],
        ]);

        // Switched off, the older generation hides by its rule, so its switch goes, and its row stays out.
        toggle('codex', 'gemini-3');
        await settle(CHECK_DELAY_MS);
        expect(getAt(named('page-settings-check').at(-1)!.body['settings'] as never, 'harnesses.codex.models')).toEqual({ 'gpt-6.2': 'hidden' });
        expect(models('codex')[1]).toEqual(['google', [['Gemini 4', '', true]]]);
      });

      it('groups by provider when the list has two, and hides another company’s models through your endpoint', async () => {
        answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', {}), harness('codex', listed([
          model('gpt-6.2', { label: 'GPT 6.2', family: 'gpt', provider: 'openai', via: 'endpoint' }),
          model('gemini-4', { label: 'Gemini 4', family: 'gemini', provider: 'google', via: 'endpoint' }),
          model('local', { label: 'Local' }),
          // Another company's model the harness serves with its own sign-in says so, not "through your endpoint".
          model('opus-5', { label: 'Opus 5', family: 'opus', provider: 'anthropic', via: 'sign-in' }),
        ], [openai, google]))] } };
        await opened();
        await go('harnesses');

        expect(models('codex')).toEqual([
          ['openai', [['GPT 6.2', '', true]]],
          ['google', [['Gemini 4', 'through your endpoint', false]]],
          // Local, in no family and from no known provider, is an early-access codename's kind of model: an older generation, hidden.
          ['', [['Opus 5', 'with Codex', false]]],
        ]);
        expect(texts('[data-key="harness-codex"] .settings-model-provider .settings-model-name')).toEqual(['OpenAI', 'Google', 'Other']);

        // A provider's heading has no switch; each model's switch is its own.
        expect(card('codex').querySelector('.settings-model-provider .settings-switch')).toBeNull();
        card('codex').querySelector<HTMLElement>('[data-model="gemini-4"] .settings-switch-track')!.click();
        await settle(CHECK_DELAY_MS);
        expect(getAt(named('page-settings-check').at(-1)!.body['settings'] as never, 'harnesses.codex')).toEqual({ models: { 'gemini-4': 'shown' } });
        expect(models('codex')[1]).toEqual(['google', [['Gemini 4', '', true]]]);
        card('codex').querySelector<HTMLElement>('[data-model="gemini-4"] .settings-switch-track')!.click();
        await settle(CHECK_DELAY_MS);
        expect(host.querySelector('.settings-status')?.textContent ?? '').toBe('');
      });

      it('writes the whole models map for a dotted ID, removes a switch set back to its rule, and a save of switches alone leaves the card Ready', async () => {
        answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, harnesses: { codex: { models: { 'gpt-5.0': 'hidden' } } } }) };
        localStorage.setItem('volant.showOlderModels.codex', '1');
        answers['page-settings-save'] = (body) => {
          answers['page-settings-read'] = { status: 200, body: config(body['value'], { settings: { path: 'C:/home/.volant/settings.json', version: 'v2', value: body['value'], error: null } }) };
          return { status: 200, body: { saved: true, version: 'v2' } };
        };
        answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', {}), harness('codex', listed([
          model('gpt-6.1-sol', { label: 'GPT 6.1 Sol', family: 'gpt-sol', provider: 'openai' }),
          model('gpt-6.0-sol', { label: 'GPT 6.0 Sol', family: 'gpt-sol', provider: 'openai' }),
          model('gpt-5.0', { label: 'GPT 5.0', family: 'gpt', provider: 'openai' }),
        ], [openai]))] } };
        await opened();
        await go('harnesses');

        toggle('codex', 'gpt-6.0-sol');
        await settle(CHECK_DELAY_MS);
        expect(getAt(named('page-settings-check').at(-1)!.body['settings'] as never, 'harnesses.codex.models')).toEqual({ 'gpt-5.0': 'hidden', 'gpt-6.0-sol': 'shown' });
        expect(host.querySelector('.settings-nav-entry[data-key="harnesses"] .settings-dirty')).not.toBeNull();
        expect(models('codex')[0]![1]).toContainEqual(['GPT 6.0 Sol', '', true]);
        expect(card('codex').querySelector('.settings-model .settings-link')).toBeNull();

        // GPT 5.0 is its family's newest, so showing it again stores nothing.
        toggle('codex', 'gpt-5.0');
        await settle(CHECK_DELAY_MS);
        expect(getAt(named('page-settings-check').at(-1)!.body['settings'] as never, 'harnesses.codex.models')).toEqual({ 'gpt-6.0-sol': 'shown' });
        expect(models('codex')[0]![1]).toContainEqual(['GPT 5.0', '', true]);

        save();
        await settle();
        expect(named('page-settings-save').at(-1)!.body['value']).toEqual({ sessions: { nodePath: 'node' }, harnesses: { codex: { models: { 'gpt-6.0-sol': 'shown' } } } });
        expect(card('codex').querySelector('.settings-harness-status')?.textContent).toBe('Ready');
        expect(host.querySelector('.settings-nav-entry[data-key="harnesses"] .settings-dirty')).toBeNull();

        // Hiding the older generation again removes the last switch, the map, and the harness's object with it.
        toggle('codex', 'gpt-6.0-sol');
        await settle(CHECK_DELAY_MS);
        save();
        await settle();
        expect(named('page-settings-save').at(-1)!.body['value']).toEqual({ sessions: { nodePath: 'node' } });
        expect(card('codex').querySelector('.settings-harness-status')?.textContent).toBe('Ready');
      });

      it("offers the model's efforts and speeds in its card's selector, running a saved effort the model does not take at its listed one, and shows a failed read", async () => {
        answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, harnesses: { codex: { model: 'a', effort: 'turbo' } } }) };
        answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', listed([], [], { error: 'model/list did not answer.' })), harness('codex', { mark: { label: 'Codex', icon: 'M0 0' }, ...listed([
          model('a', { label: 'A', provider: 'openai', efforts: ['low', 'high'], defaultEffort: 'low', speeds: ['standard', 'priority'], speedLabels: { priority: 'Fast' }, isDefault: true }),
          model('b', { label: 'B', provider: 'openai', efforts: ['medium', 'high'] }),
        ], [openai]) })] } };
        await opened();
        await go('harnesses');

        // The card's one selector holds the model, effort and speed; a saved effort A does not take runs, and shows, as A's listed one.
        expect(picker('harnesses.codex.model')!.textContent).toBe('A · Low');
        expect(host.querySelector('[data-path="harnesses.codex.effort"]')).toBeNull();
        expect(host.querySelector('[data-path="harnesses.codex.speed"]')).toBeNull();
        picker('harnesses.codex.model')!.click();
        await settle();
        // Effort offers the model's levels, one dot always filled, and the bar's Speed its tiers, one always pressed.
        const dots = (label: string) => [...card('codex').querySelectorAll(`.mp-dots[aria-label="${label}"] button`)].map((one) => [one.getAttribute('data-value'), one.getAttribute('aria-label'), one.getAttribute('aria-checked')]);
        expect(dots('Effort')).toEqual([['low', 'Low', 'true'], ['high', 'High', 'false']]);
        card('codex').querySelector<HTMLElement>('[data-action="speed-menu"]')!.click();
        await settle();
        expect([...card('codex').querySelectorAll('.mp-speed-flyout .mp-row')].map((one) => [one.getAttribute('data-value'), one.textContent, one.getAttribute('aria-checked')])).toEqual([['standard', 'Standard', 'true'], ['priority', 'Fast', 'false']]);
        card('codex').querySelector<HTMLElement>('.mp-speed-flyout .mp-row[data-value="priority"]')!.click();
        await settle(CHECK_DELAY_MS);
        expect(getAt(named('page-settings-check').at(-1)!.body['settings'] as never, 'harnesses.codex')).toEqual({ model: 'a', effort: 'turbo', speed: 'priority' });
        // The filled dot stores the effort it shows.
        card('codex').querySelector<HTMLElement>('.mp-dots[aria-label="Effort"] button[data-value="low"]')!.click();
        await settle(CHECK_DELAY_MS);
        expect(getAt(named('page-settings-check').at(-1)!.body['settings'] as never, 'harnesses.codex')).toEqual({ model: 'a', effort: 'low', speed: 'priority' });
        // Picking a model keeps the speed only where it takes it.
        card('codex').querySelector<HTMLElement>('.mp-row[data-model="b"]')!.click();
        await settle(CHECK_DELAY_MS);
        expect(getAt(named('page-settings-check').at(-1)!.body['settings'] as never, 'harnesses.codex')).toEqual({ model: 'b' });
        // Claude's list offers no model, and its maps are never fields.
        expect(card('claude').querySelector('[data-path="harnesses.claude.effort"]')).toBeNull();
        expect(card('claude').querySelector('[data-path="harnesses.claude.speed"]')).toBeNull();
        expect(host.querySelector('[data-path="harnesses.codex.models"]')).toBeNull();
        expect(host.querySelector('[data-path="harnesses.codex.providers"]')).toBeNull();

        expect(card('claude').querySelector('.settings-models-error')!.textContent).toBe('model/list did not answer.');
      });

      describe('Model and harness selectors', () => {
        const anthropic = { id: 'anthropic', label: 'Anthropic' };
        const lists = () => [
          harness('claude', { mark: { label: 'Claude', icon: 'M0 0' }, ...listed([model('claude-opus-5-5', { harness: 'claude', label: 'Opus 5.5', family: 'opus', provider: 'anthropic', efforts: ['low', 'high'], isDefault: true })], [anthropic]), ownProvider: 'anthropic' }),
          harness('codex', { mark: { label: 'Codex', icon: 'M0 0' }, ...listed([
            model('gpt-6.2', { label: 'GPT 6.2', family: 'gpt', provider: 'openai', efforts: ['medium', 'high'], defaultEffort: 'high', isDefault: true }),
            model('gpt-6.1', { label: 'GPT 6.1', family: 'gpt', provider: 'openai' }),
          ], [openai]) }),
        ];
        const drafted = (path: string) => getAt(named('page-settings-check').at(-1)!.body['settings'] as never, path);

        it("writes the head's default harness with that harness's own model, effort and speed, keeping the other harness's", async () => {
          answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, models: { default: { harness: 'claude' } }, harnesses: { claude: { model: { follow: 'opus' }, effort: 'high' } } }) };
          answers['harnesses/status'] = { status: 200, body: { harnesses: lists() } };
          await opened();
          await go('harnesses');

          expect(picker('models.default.harness')!.textContent).toBe('Opus 5.5 · High in Claude');
          // GPT 6.2 on Codex's segment chooses Codex too, at the levels Codex shows for it: Claude's High stays Claude's.
          await choose('models.default.harness', '.mp-rail [data-harness="codex"]');
          host.querySelector<HTMLElement>('[data-path="models.default.harness"] .mp-row[data-model="gpt-6.2"]')!.click();
          await settle();
          await settle(CHECK_DELAY_MS);
          expect(drafted('models.default.harness')).toBe('codex');
          expect(drafted('harnesses')).toEqual({ claude: { model: { follow: 'opus' }, effort: 'high' }, codex: { model: { follow: 'gpt' } } });
          // The card shows what the head chose, since they are the same keys.
          expect(picker('harnesses.codex.model')!.textContent).toBe('GPT 6.2 · High');
          expect(picker('models.default.harness')!.textContent).toBe('GPT 6.2 · High in Codex');
        });

        it("makes a harness the head's default from its rail button alone, with the model its card holds", async () => {
          answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, models: { default: { harness: 'claude' } }, harnesses: { claude: { model: { follow: 'opus' }, effort: 'high' }, codex: { model: { follow: 'gpt' }, effort: 'medium' } } }) };
          answers['harnesses/status'] = { status: 200, body: { harnesses: lists() } };
          await opened();
          await go('harnesses');

          await choose('models.default.harness', '.mp-rail [data-harness="codex"]');
          await settle(CHECK_DELAY_MS);
          expect(drafted('models.default.harness')).toBe('codex');
          expect(drafted('harnesses')).toEqual({ claude: { model: { follow: 'opus' }, effort: 'high' }, codex: { model: { follow: 'gpt' }, effort: 'medium' } });
          expect(picker('models.default.harness')!.textContent).toBe('GPT 6.2 · Medium in Codex');
        });

        it('writes a card\'s model as { "follow": family } for the newest and as its ID for an older one', async () => {
          answers['page-settings-read'] = { status: 200, body: config({ sessions: { installHooks: false }, harnesses: { codex: { models: { 'gpt-6.1': 'shown' } } } }) };
          answers['harnesses/status'] = { status: 200, body: { harnesses: lists() } };
          await opened();
          await go('harnesses');

          // Scoped to Codex: no harness rail, and nothing written outside its keys. An older one, shown by its switch, pins its ID.
          picker('harnesses.codex.model')!.click();
          await settle();
          expect(card('codex').querySelector('.mp-rail')).toBeNull();
          card('codex').querySelector<HTMLElement>('.mp-row[data-model="gpt-6.1"]')!.click();
          await settle(CHECK_DELAY_MS);
          expect(named('page-settings-check').at(-1)!.body['settings']).toEqual({ sessions: { installHooks: false }, harnesses: { codex: { models: { 'gpt-6.1': 'shown' }, model: 'gpt-6.1' } } });

          // The newest follows its family, the model Codex marks included: the card always holds a model.
          await choose('harnesses.codex.model', '.mp-row[data-model="gpt-6.2"]');
          await settle(CHECK_DELAY_MS);
          expect(drafted('harnesses.codex.model')).toEqual({ follow: 'gpt' });
        });

        it('leaves a harness that does not triage out of Triage’s selector only', async () => {
          answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' } }, { noTriage: ['codex'] }) };
          answers['harnesses/status'] = { status: 200, body: { harnesses: lists() } };
          await opened();
          await go('triage');
          picker('triage.model')!.click();
          await settle();

          expect(host.querySelector('[data-path="triage.model"] [data-harness="codex"]')).toBeNull();
          expect(host.querySelector('[data-path="triage.model"] .mp-row[data-model="claude-opus-5-5"]')).not.toBeNull();
          await go('harnesses');
          picker('models.default.harness')!.click();
          await settle();
          expect(host.querySelector('[data-path="models.default.harness"] .mp-rail [data-harness="codex"]')).not.toBeNull();
        });

        it("writes Triage's harness, model and effort from its selector", async () => {
          answers['harnesses/status'] = { status: 200, body: { harnesses: lists() } };
          await opened();
          await go('triage');

          // Triage reads the harnesses' models too.
          expect(named('harnesses/status').map((one) => one.body)).toEqual([{ refresh: 'stale' }]);
          expect(host.querySelector('[data-path="triage.harness"]')).toBeNull();
          expect(host.querySelector('[data-path="triage.effort"]')).toBeNull();
          await choose('triage.model', '.mp-rail [data-harness="codex"]');
          // Unset, triage takes Models and harnesses' choice, and the list's first line says so.
          expect(host.querySelector('[data-path="triage.model"] .mp-lead')?.textContent).toBe('From Models and harnesses');
          host.querySelector<HTMLElement>('[data-path="triage.model"] .mp-row[data-model="gpt-6.2"]')!.click();
          await settle();
          await choose('triage.model', '.mp-dots[aria-label="Effort"] button[data-value="medium"]');
          await settle(CHECK_DELAY_MS);
          // Each pick stores, the model Codex marks included.
          expect(drafted('triage')).toEqual({ harness: 'codex', model: { follow: 'gpt' }, effort: 'medium' });
          expect(picker('triage.model')!.textContent).toBe('GPT 6.2 · Medium in Codex');
          // Reset returns triage to Models and harnesses' choice.
          expect(host.querySelector('[data-path="triage.model"] .mp-lead')?.textContent).toBe('Your choiceReset');
          await choose('triage.model', '[data-action="model-reset"]');
          await settle(CHECK_DELAY_MS);
          expect(drafted('triage') ?? {}).toEqual({});
          expect(host.querySelector('[data-path="triage.model"] .mp-lead')?.textContent).toBe('From Models and harnesses');
        });
      });
    });

    it('reads the status again after a reload while another page showed', async () => {
      answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', {}), harness('codex', {})] } };
      const { pane } = await opened();
      await go('harnesses');
      await go('sessions');
      await pane.reload();
      await settle();
      expect(named('harnesses/status')).toHaveLength(1);
      await go('harnesses');
      expect(named('harnesses/status')).toHaveLength(2);
    });

    it("refreshes only the harness on its own page, and shows a failed Refresh there", async () => {
      vi.stubGlobal('screen', { width: 390, height: 844 });
      window.innerWidth = 390;
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', {}), harness('codex', { status: 'not-found', detected: 'not-found', version: null, found: null, path: undefined })] } };
      await opened();
      await go('harnesses');
      host.querySelector<HTMLButtonElement>('[data-key="harness-codex"] .settings-harness-open')!.click();
      await settle();

      answers['harnesses/status'] = { status: 503, body: { error: 'Volant Code is restarting.' } };
      buttonIn('[data-key="harness-codex"]', 'Refresh').click();
      await settle();
      expect(named('harnesses/status').at(-1)!.body).toEqual({ refresh: 'all', harness: 'codex' });
      expect(texts('[data-key="harness-codex"] .settings-harness-read-error')).toEqual(['Volant Code is restarting.']);
    });

    it('shows a saved path that finds no program as the path field\'s value, so it can be fixed', async () => {
      answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, harnesses: { codex: { path: 'C:/old/codex.exe' } } }) };
      answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', {}), harness('codex', { status: 'not-found', detected: 'not-found', version: null, found: null, path: undefined, override: true, missing: 'Not found at C:/old/codex.exe.' })] } };
      await opened();
      await go('harnesses');

      expect(facts('codex')[0]).toEqual(['Program', 'Not found at C:/old/codex.exe.']);
      expect(field<HTMLInputElement>('harnesses.codex.path').value).toBe('C:/old/codex.exe');
    });

    it('shows a path error on an Off harness, so Save can be fixed', async () => {
      answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, harnesses: { codex: { enabled: false, path: 'relative/codex' } } }) };
      answers['page-settings-check'] = { status: 200, body: { issues: [issue('harnesses.codex.path', 'harnesses.codex.path must be a full path.')] } };
      answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', {}), harness('codex', { status: 'off', detected: 'not-found' })] } };
      await opened();
      await go('harnesses');

      expect(card('codex').querySelector('.settings-harness-status')?.textContent).toBe('Off');
      expect(field<HTMLInputElement>('harnesses.codex.path').value).toBe('relative/codex');
      expect(texts('[data-path="harnesses.codex.path"] .settings-field-error')).toEqual(['Use a full path.']);
    });

    it('on a paired device shows where each program was found but no path, and no local-only field', async () => {
      answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', { path: undefined }), harness('codex', { path: undefined })] } };
      await opened(false);
      await go('harnesses');

      expect(facts('claude')[0]).toEqual(['Program', 'found on PATHSet the path on the computer itself.']);
      expect(host.querySelector('[data-path="harnesses.claude.path"]')).toBeNull();
      expect(host.querySelector('[data-path="harnesses.claude.codeMode"]')).toBeNull();
      expect(picker('harnesses.claude.model')).not.toBeNull();
    });

    it('on a phone lists the harnesses as heads under Default and Refresh, opens one as its own page, and goes back to the list', async () => {
      vi.stubGlobal('screen', { width: 390, height: 844 });
      window.innerWidth = 390;
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      answers['harnesses/status'] = { status: 200, body: { harnesses: [harness('claude', {}), harness('codex', {})] } };
      const { pane } = await opened();

      await go('harnesses');
      expect(button('Refresh')).toBeDefined();
      expect(picker('models.default.harness')).not.toBeNull();
      expect(host.querySelector('[data-path="harnesses.claude.model"]')).toBeNull();
      host.querySelector<HTMLButtonElement>('[data-key="harness-codex"] .settings-harness-open')!.click();
      await settle();
      expect(host.querySelector('.settings-page-heading')?.textContent).toBe('Codex');
      expect(picker('harnesses.codex.model')).not.toBeNull();
      expect(pane.canBack()).toBe(true);
      pane.back();
      await settle();
      expect(host.querySelector('.settings-page-heading')?.textContent).toBe('Models and harnesses');
    });
  });

  it('on a phone shows the navigation first, drills into a group and a page, and goes back up one level at a time with Back', async () => {
    // A phone on its side: the phone's layout by its screen, though the window is wide.
    vi.stubGlobal('screen', { width: 390, height: 844 });
    window.innerWidth = 844;
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' }, playbooks: { 'dev:x': { description: 'X', template: 'Do' } } }) };
    await opened(true, null);

    const settingsBox = host.querySelector('.settings')!;
    const back = () => host.querySelector<HTMLButtonElement>('.settings-back')!.click();
    const go = async (key: string) => {
      host.querySelector<HTMLButtonElement>(`.settings-nav-entry[data-key="${key}"]`)!.click();
      await settle();
    };

    expect(settingsBox.getAttribute('data-drill')).toBe('nav');
    expect(settingsBox.getAttribute('data-depth')).toBe('0');
    await go('sessions');
    expect(settingsBox.getAttribute('data-drill')).toBe('page');
    expect(document.activeElement).toBe(host.querySelector('.settings-page-heading'));
    back();
    await settle();
    expect(settingsBox.getAttribute('data-drill')).toBe('nav');
    expect(document.activeElement?.textContent).toContain('Sessions');

    // Playbooks drills into its own list, a namespace into its, which starts with the namespace's table.
    await go('playbooks');
    expect(settingsBox.getAttribute('data-depth')).toBe('1');
    expect(texts('.settings-nav-heading')).toEqual(['Playbooks']);
    expect(texts('.settings-nav-entry .settings-nav-label')).toEqual(['dev', '+ New playbook']);
    await go('namespace:dev');
    expect(texts('.settings-nav-heading')).toEqual(['dev']);
    expect(texts('.settings-nav-entry .settings-nav-label')).toEqual(['All dev playbooks', 'x']);
    await go('playbook:dev:x');
    expect(settingsBox.getAttribute('data-drill')).toBe('page');
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('dev:x');

    // Back goes up one level at a time: the namespace's list, Playbooks' list, then the categories with the focus on Playbooks.
    back();
    await settle();
    expect(texts('.settings-nav-heading')).toEqual(['dev']);
    expect(host.querySelector('.settings-nav-entry.current')?.getAttribute('data-key')).toBe('playbook:dev:x');
    back();
    await settle();
    expect(texts('.settings-nav-heading')).toEqual(['Playbooks']);
    expect(document.activeElement?.getAttribute('data-key')).toBe('namespace:dev');
    back();
    await settle();
    expect(settingsBox.getAttribute('data-depth')).toBe('0');
    expect(texts('.settings-nav-heading')).toEqual(['This environment', 'Project', 'All projects', 'App']);
    expect(document.activeElement?.getAttribute('data-key')).toBe('playbooks');

    // An Add entry's new page takes the focus from the hidden navigation.
    await go('sources');
    await go('add-source:github');
    expect(document.activeElement).toBe(host.querySelector('.settings-page-heading'));
    expect(document.activeElement?.textContent).toBe('GitHub');

    // Removing it opens the project's General page, Sessions while the settings name no project, from which Back goes to the categories, not
    // the Sources list it was reached from.
    button('Remove source').click();
    await settle();
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('Sessions');
    back();
    await settle();
    expect(settingsBox.getAttribute('data-depth')).toBe('0');
    expect(texts('.settings-nav-heading')).toEqual(['This environment', 'Project', 'All projects', 'App']);
  });

  it("shows a field's help in a popover from an info icon beside its label, read with its control, and no icon where it has none", async () => {
    await opened();

    const concurrency = '[data-path="sessions.concurrency"]';
    const help = host.querySelector<HTMLElement>(`${concurrency} .settings-help`)!;
    const icon = host.querySelector<HTMLButtonElement>(`${concurrency} .settings-help-button`)!;
    const press = async (target: EventTarget, type: string, init: EventInit = {}) => {
      target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true, ...init }));
      await settle();
    };

    // The help is hidden until asked for, and is the description of both its control and its icon.
    expect(help.textContent).toBe('1 to 10. The number of session slots. Volant Code starts queued work only when a slot is free. The limit does not apply when you approve a work item.');
    expect(help.hidden).toBe(true);
    expect(help.getAttribute('role')).toBe('tooltip');
    expect(icon.closest('.settings-caption')?.querySelector('label')?.textContent).toBe('Session concurrency');
    expect([icon.getAttribute('aria-label'), icon.getAttribute('aria-expanded'), icon.getAttribute('aria-describedby')]).toEqual(['About Session concurrency', 'false', help.id]);
    expect(field<HTMLInputElement>('sessions.concurrency').getAttribute('aria-describedby')).toBe(help.id);
    expect(icon.querySelector('.codicon-info')).not.toBeNull();

    // A press (a tap, or Enter from the keyboard) opens it and another closes it.
    icon.click();
    await settle();
    expect([help.hidden, icon.getAttribute('aria-expanded')]).toEqual([false, 'true']);
    icon.click();
    await settle();
    expect([help.hidden, icon.getAttribute('aria-expanded')]).toEqual([true, 'false']);

    // A press outside closes it.
    icon.click();
    await settle();
    await press(host.querySelector('.settings-page-heading')!, 'pointerdown');
    expect(help.hidden).toBe(true);

    // Escape closes it and not Settings.
    icon.click();
    await settle();
    icon.focus();
    icon.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
    expect(help.hidden).toBe(true);
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('Sessions');

    // A mouse over the icon shows it and leaving hides it; a touch does not count as hovering.
    const pointer = (type: string, pointerType: string) => Object.assign(new Event(type, { bubbles: false }), { pointerType });
    const tip = icon.closest<HTMLElement>('.settings-help-tip')!;

    tip.dispatchEvent(pointer('pointerenter', 'touch'));
    await settle();
    expect(help.hidden).toBe(true);
    tip.dispatchEvent(pointer('pointerenter', 'mouse'));
    await settle();
    expect(help.hidden).toBe(false);
    tip.dispatchEvent(pointer('pointerleave', 'mouse'));
    await settle();
    expect(help.hidden).toBe(true);

    // The focus leaving the icon closes it, though the mouse is still over the icon.
    tip.dispatchEvent(pointer('pointerenter', 'mouse'));
    icon.focus();
    icon.click();
    await settle();
    field<HTMLInputElement>('sessions.concurrency').focus();
    await settle();
    expect(help.hidden).toBe(true);

    // A source's Triage playbook has no help, so no icon.
    await go('sources');
    host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="add-source:github"]')!.click();
    await settle();
    expect(host.querySelector('[data-path="sources.github.triagePlaybook"] .settings-help')).toBeNull();
    expect(host.querySelector('[data-path="sources.github.triagePlaybook"] .settings-help-button')).toBeNull();
    expect(field<HTMLSelectElement>('sources.github.triagePlaybook').hasAttribute('aria-describedby')).toBe(false);
    // An on/off setting is a switch on its row's right, and the whole row is its label, so a press anywhere on the row flips it.
    await go('harnesses');
    const codeMode = field<HTMLInputElement>('harnesses.claude.codeMode');
    const row = codeMode.closest('.settings-switch-row')!;

    expect(codeMode.getAttribute('role')).toBe('switch');
    // Its name is the label alone, the help its description, though both lie inside the row's label.
    expect(document.getElementById(codeMode.getAttribute('aria-labelledby')!)?.textContent).toBe('Code Mode');
    expect(document.getElementById(codeMode.getAttribute('aria-describedby')!)?.textContent).toBe(row.querySelector('.settings-help')!.textContent);
    expect(codeMode.closest('.settings-switch')?.previousElementSibling?.classList.contains('settings-caption')).toBe(true);
    expect(row.closest('[data-path="harnesses.claude.codeMode"]')).not.toBeNull();
    const was = codeMode.checked;

    row.querySelector<HTMLElement>('.settings-switch-label')!.click();
    expect(codeMode.checked).toBe(!was);

    // The info icon and its popover sit in the row's label, but a press on either leaves the switch as it is.
    row.querySelector<HTMLElement>('.settings-help-button')!.click();
    await settle();
    expect(row.querySelector<HTMLElement>('.settings-help')!.hidden).toBe(false);
    row.querySelector<HTMLElement>('.settings-help')!.click();
    expect(codeMode.checked).toBe(!was);
  });

  it('shows Browser extension and App shortcut on Embedded browser only when Embedded browser tabs is enabled, adapting copy for remote devices', async () => {
    await opened(true);
    await go('browser');
    expect(host.querySelector('[data-key="settings-extension"]')).toBeNull();
    expect(host.querySelector('[data-key="settings-shortcut"]')).toBeNull();

    // Toggling Embedded browser tabs on reveals both blocks with local copy.
    field<HTMLInputElement>('web.iframeBrowser').click();
    await settle();
    expect(host.querySelector('[data-key="settings-extension"]')?.textContent).toContain('reaches Volant Code on this computer');
    expect(host.querySelector<HTMLAnchorElement>('[data-key="settings-extension"] a.dialog-button.primary')?.getAttribute('href')).toBe('/page/volant-extension.zip');
    expect(host.querySelector('[data-key="settings-shortcut"]')).not.toBeNull();

    // Toggling off hides both blocks again.
    field<HTMLInputElement>('web.iframeBrowser').click();
    await settle();
    expect(host.querySelector('[data-key="settings-extension"]')).toBeNull();
    expect(host.querySelector('[data-key="settings-shortcut"]')).toBeNull();

    // On a linked/paired device (`local: false`), extension copy explains that it reaches Volant Code through this page.
    answers['page-settings-read'] = { status: 200, body: config({ web: { iframeBrowser: true } }) };
    const remote = await opened(false);

    await go('browser');
    expect(host.querySelector('[data-key="settings-extension"]')?.textContent).toContain('reaches Volant Code through this page');
    expect(host.querySelector('[data-key="settings-shortcut"]')).not.toBeNull();
    remote.end();
  });

  it("says Embedded browser tabs applies only through the extension while it is on and the page is outside the extension's host", async () => {
    const help = () => host.querySelector('[data-path="web.iframeBrowser"] .settings-help')?.textContent;

    await opened(true);
    await go('browser');
    expect(help()).not.toContain(t('settings.browser.outsideHost.note'));
    field<HTMLInputElement>('web.iframeBrowser').click();
    await settle();
    expect(help()).toContain(t('settings.browser.outsideHost.note'));

    // In the extension's host it applies, so the help says nothing more.
    const parent = vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage: vi.fn() } as unknown as Window);

    onTestFinished(() => parent.mockRestore());
    field<HTMLInputElement>('web.iframeBrowser').click();
    await settle();
    field<HTMLInputElement>('web.iframeBrowser').click();
    await settle();
    expect(help()).not.toContain(t('settings.browser.outsideHost.note'));
  });

  it("hides General, Devices and Advanced on linked devices and sends attempts to open them to the project's first page", async () => {
    const remote = start(false);

    remote.pane.open('devices');
    await settle();
    expect(texts('.settings-nav-entry .settings-nav-label')).toEqual(['General', 'Repositories', 'Sources', 'Playbooks', 'Schedules', 'Sessions', 'Models and harnesses', 'Triage', 'Plugins', 'Display', 'Appearance', 'Embedded browser']);
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('Repositories');
    expect(posts.some((one) => one.name === 'page-devices')).toBe(false);

    remote.pane.open('advanced');
    await settle();
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('Repositories');
    remote.end();
  });
  it("shows a block for each color scheme, whose Choose image… and Remove act at once on its own image, and whose Dim and Blur Save writes under its scheme, with no warning below the defaults", async () => {
    const images: Record<string, string | null> = { light: null, dark: null };
    const set = vi.fn(async (scheme: 'light' | 'dark', file: File) => (file.name === 'big.png' ? 'big.png is larger than 10 MB.' : ((images[scheme] = `${scheme}-v7`), null)));
    const remove = vi.fn(async (scheme: 'light' | 'dark') => ((images[scheme] = null), null));
    const ended = new AbortController();

    onTestFinished(() => ended.abort());

    const pane = settings(host, { signal: ended.signal, post: async (name: string, body: Record<string, unknown>) => (posts.push({ name, body }), (answers[name] as Answer) ?? { status: 404, body: { error: 'not found' } }), closed: () => {}, local: () => true, background: { image: (scheme) => images[scheme]!, set, remove } });

    pane.open();
    await settle();
    await go('appearance');

    const light = '[data-key="settings-background-light"]';
    const dark = '[data-key="settings-background-dark"]';
    const choose = (block: string, name: string) => {
      const input = host.querySelector<HTMLInputElement>(`${block} input[type=file]`)!;

      Object.defineProperty(input, 'files', { configurable: true, value: [new File(['png'], name, { type: 'image/png' })] });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const slider = (path: string) => field<HTMLInputElement>(path);

    for (const block of [light, dark]) {
      expect(host.querySelector(`${block} .background-thumb`)?.textContent).toBe('No image');
      expect(buttonIn(block, 'Remove')).toBeUndefined();
      expect(host.querySelector(`${block} .background-choose`)?.textContent).toBe('Choose image…');
      expect(host.querySelector(`${block} .settings-help-popover`)?.textContent).toContain('PNG, JPEG or WebP, up to 10 MB.');
      expect(host.querySelector<HTMLInputElement>(`${block} input[type=file]`)!.accept).toBe('image/png,image/jpeg,image/webp');
      expect(host.querySelector(`${block} input[type=range]`)).toBeNull();
    }

    // A refused file says why under its own block and keeps no image; a taken one shows at its scheme's and version's address, in its block only.
    choose(dark, 'big.png');
    await settle();
    expect([texts(`${dark} .settings-field-error`), texts(`${light} .settings-field-error`)]).toEqual([['big.png is larger than 10 MB.'], []]);
    choose(dark, 'dusk.png');
    await settle();
    choose(light, 'dawn.png');
    await settle();
    expect(set.mock.calls.map(([scheme, file]) => `${scheme} ${file.name}`)).toEqual(['dark big.png', 'dark dusk.png', 'light dawn.png']);
    expect(host.querySelector(`${dark} .background-thumb img`)?.getAttribute('src')).toBe('/v1/conversation/background?scheme=dark&v=dark-v7');
    expect(host.querySelector(`${light} .background-thumb img`)?.getAttribute('src')).toBe('/v1/conversation/background?scheme=light&v=light-v7');
    expect(host.querySelector(`${dark} .settings-field-error`)).toBeNull();
    expect(texts('.background-choose')).toEqual(['Replace…', 'Replace…']);
    // With an image, each has its Dim and Blur, at their defaults.
    for (const block of [light, dark]) expect(texts(`${block} .settings-range-value`)).toEqual(['60%', '24 px']);
    expect([slider('web.background.light.dim').value, slider('web.background.light.dim').min, slider('web.background.light.dim').max]).toEqual(['60', '0', '90']);
    expect([slider('web.background.dark.blur').value, slider('web.background.dark.blur').min, slider('web.background.dark.blur').max]).toEqual(['24', '0', '48']);
    buttonIn(light, 'Remove').click();
    await settle();
    expect(remove.mock.calls).toEqual([['light']]);
    expect(host.querySelector(`${light} .background-thumb`)?.textContent).toBe('No image');
    expect(host.querySelector(`${dark} .background-thumb img`)).not.toBeNull();
    expect([texts('.background-choose'), buttonIn(light, 'Remove'), host.querySelector(`${light} input[type=range]`)]).toEqual([['Choose image…', 'Replace…'], undefined, null]);
    // Neither touches settings.json, so the bar stays away.
    expect(host.querySelector('.settings-bar')).toBeNull();

    // The dark thumbnail previews the draft's Dim and Blur; light's sliders leave it.
    const preview = () => (host.querySelector<HTMLElement>(`${dark} .background-thumb`)!.style.getPropertyValue('--vc-thumb-dim'));

    expect(preview()).toBe('60%');
    choose(light, 'dawn.png');
    await settle();
    slider('web.background.dark.dim').value = '30';
    slider('web.background.dark.dim').dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    slider('web.background.light.blur').value = '40';
    slider('web.background.light.blur').dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect([texts(`${light} .settings-range-value`), texts(`${dark} .settings-range-value`), preview()]).toEqual([['60%', '40 px'], ['30%', '24 px'], '30%']);
    // Below the defaults, neither block warns.
    expect(host.querySelector('.settings-background .settings-warning')).toBeNull();
    answers['page-settings-save'] = { status: 200, body: { saved: true, version: 'v2' } };
    button('Save').click();
    await settle();
    expect(named('page-settings-save').map((one) => one.body['value'])).toEqual([{ sessions: { nodePath: 'node' }, web: { background: { dark: { dim: 30 }, light: { blur: 40 } } } }]);
  });

  it("imports a VS Code theme found on the environment's computer or at a path, asks before replacing one, and offers it for its scheme", async () => {
    const theme = (id: string, label: string, scheme: 'light' | 'dark', preset = false) => ({ id, label, scheme, preset, path: preset ? null : `C:/cfg/themes/${id}.css`, coverage: { set: 39, total: 86 }, error: null, problems: [], tokensProblem: null, contrast: [] });
    const monokai = { ...theme('monokai', 'Monokai', 'dark'), contrast: [{ label: 'Link', ratio: 3.24, min: 4.5, text: '--vc-link', background: '--vc-content' }] };
    const found = (label: string, scheme: 'light' | 'dark', group: 'used' | 'installed' | 'built-in', extension: string) => ({ label, path: `C:/vs/${label}.json`, scheme, extension, product: 'VS Code', group });

    answers['page-settings-read'] = { status: 200, body: { ...config({ sessions: { nodePath: 'node' } }), themes: [theme('nord', 'Nord', 'dark', true)], themesFolder: 'C:/cfg/themes' } };
    answers['theme-sources'] = { status: 200, body: { themes: [found('Solarized Light', 'light', 'used', 'vscode.theme-solarized-light'), found('Night', 'dark', 'installed', 'acme.night'), found('Monokai', 'dark', 'built-in', 'vscode.theme-monokai')], searched: ['C:/vs'] } };
    await opened(true, 'appearance');
    expect(host.querySelectorAll('[data-action="theme-import"]')).toHaveLength(1);
    button('Import VS Code theme…').click();
    await settle();

    const dialog = '.settings-theme-import';
    const go = () => host.querySelector<HTMLButtonElement>(`${dialog} [data-action="theme-import-go"]`)!;

    expect(texts(`${dialog} .settings-theme-found-group`)).toEqual(['Used in VS Code', 'Installed', 'Built in']);
    expect(texts(`${dialog} .settings-theme-found-row`)).toEqual(['Solarized Lightlight · vscode.theme-solarized-light', 'Nightacme.night', 'Monokaivscode.theme-monokai']);
    expect(go().disabled).toBe(true);
    const search = host.querySelector<HTMLInputElement>(`${dialog} [data-action="theme-import-search"]`)!;

    search.value = 'monokai';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(texts(`${dialog} .settings-theme-found-label`)).toEqual(['Monokai']);
    host.querySelector<HTMLButtonElement>(`${dialog} .settings-theme-found-row`)!.click();
    await settle();

    // A theme of its ID in the folder: Import asks, and Replace goes ahead.
    answers['theme-import'] = (body) => (body['replace'] === true ? { status: 200, body: { theme: monokai, notes: ["The theme's token colors are in ./m.tmTheme, a .tmTheme file, which \"Import\" does not read. Code will show the colors of the 2026 theme."] } } : { status: 409, body: { error: 'C:/cfg/themes/monokai.css is there already.', id: 'monokai' } });
    go().click();
    await settle();
    expect([go().textContent, texts(`${dialog} .dialog-error`)]).toEqual(['Replace', ['C:/cfg/themes/monokai.css is there already. Replace the theme?']]);
    go().click();
    await settle();
    expect(named('theme-import').map((one) => one.body)).toEqual([{ path: 'C:/vs/Monokai.json', replace: false }, { path: 'C:/vs/Monokai.json', replace: true }]);
    expect(texts('.dialog-body p')).toEqual([
      'Imported Monokai as C:/cfg/themes/monokai.css, a dark theme.',
      "39 of 86 colors. The other 47 come from 2026 Dark.",
      "The theme's token colors are in ./m.tmTheme, a .tmTheme file, which \"Import\" does not read. Code will show the colors of the 2026 theme.",
      "One color pair has less contrast than the page needs:",
    ]);
    expect(texts('.dialog-body li')).toEqual(['Link: 3.2:1, under 4.5:1 (--vc-link on --vc-content)']);
    button('Use for Dark').click();
    await settle();
    expect(host.querySelector('.dialog')).toBeNull();
    expect(field<HTMLSelectElement>('web.appearance.theme.dark').value).toBe('monokai');
    expect(document.activeElement?.id).toBe('settings-theme-dark');

    // From a file: a path typed, and why it was not imported.
    button('Import VS Code theme…').click();
    await settle();
    button('From a file').click();
    await settle();
    let answer: (value: Answer) => void = () => {};

    answers['theme-import'] = () => new Promise<Answer>((done) => (answer = done)) as never;
    const path = () => host.querySelector<HTMLInputElement>('#settings-theme-import-path')!;

    path().value = 'C:/nowhere.json';
    path().dispatchEvent(new Event('input', { bubbles: true }));
    path().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    // While it is imported, the path stays the one sent.
    expect(path().disabled).toBe(true);
    path().value = 'C:/other.json';
    path().dispatchEvent(new Event('input', { bubbles: true }));
    answer({ status: 400, body: { error: 'C:/nowhere.json was not imported: C:/nowhere.json does not exist.' } });
    await settle();
    expect([path().value, path().disabled]).toEqual(['C:/nowhere.json', false]);
    expect(texts(`${dialog} .dialog-error`)).toEqual(['C:/nowhere.json was not imported: C:/nowhere.json does not exist.']);
    button('Cancel').click();
    await settle();
    expect(host.querySelector('.dialog')).toBeNull();
    expect((document.activeElement as HTMLElement).dataset['action']).toBe('theme-import');
    answers['page-settings-save'] = { status: 200, body: { saved: true, version: 'v2' } };
    button('Save').click();
    await settle();
    expect(named('page-settings-save').map((one) => one.body['value'])).toEqual([{ sessions: { nodePath: 'node' }, web: { appearance: { theme: { dark: 'monokai' } } } }]);
  });

  it("removes a themes folder file after asking, and goes back to 2026 for its scheme unless a bundled theme of its ID shows", async () => {
    const theme = (id: string, preset: boolean) => ({ id, label: id, scheme: 'dark', preset, path: preset ? null : `C:/cfg/themes/${id}.css`, coverage: { set: 39, total: 86 }, error: null, problems: [], tokensProblem: null, contrast: [] });

    answers['page-settings-read'] = { status: 200, body: { ...config({ web: { appearance: { theme: { dark: 'mine', light: 'nord' } } } }), themes: [theme('mine', false), { ...theme('nord', false), scheme: 'light' }], themesFolder: 'C:/cfg/themes' } };
    answers['theme-remove'] = { status: 500, body: { error: 'mine was not removed from C:/cfg/themes: EBUSY.' } };
    const { pane } = await opened(true, 'appearance');
    // Its details stay under its row; its menu offers Remove… alone.
    expect(texts('[data-path="web.appearance.theme.dark"] .settings-theme-details p')).toEqual(['C:/cfg/themes/mine.css', "39 of 86 colors. The other 47 come from 2026 Dark."]);
    const remove = async (scheme: 'light' | 'dark') => {
      host.querySelector<HTMLButtonElement>(`[data-action="theme-more-${scheme}"]`)!.click();
      await settle();
      expect(texts('[role="menuitem"]')).toEqual(['Remove…']);
      host.querySelector<HTMLButtonElement>('[data-action="theme-remove"]')!.click();
    };

    await remove('dark');
    await settle();
    expect(texts('.dialog-detail')).toEqual(['Deletes C:/cfg/themes/mine.css and the theme\'s token file. A bundled theme of the same name will show instead, or 2026 Dark once you save.']);
    host.querySelector<HTMLButtonElement>('[data-action="theme-remove-confirm"]')!.click();
    await settle();
    expect(texts('.dialog-error')).toEqual(['mine was not removed from C:/cfg/themes: EBUSY.']);
    answers['theme-remove'] = { status: 200, body: { removed: true, bundled: false } };
    host.querySelector<HTMLButtonElement>('[data-action="theme-remove-confirm"]')!.click();
    await settle();
    expect(named('theme-remove').map((one) => one.body)).toEqual([{ id: 'mine' }, { id: 'mine' }]);
    expect(host.querySelector('.dialog')).toBeNull();
    expect(field<HTMLSelectElement>('web.appearance.theme.dark').value).toBe('');
    expect(document.activeElement?.id).toBe('settings-theme-dark');
    // A copy of a bundled theme: the bundled one shows in its place, so the choice stays.
    answers['theme-remove'] = { status: 200, body: { removed: true, bundled: true } };
    await remove('light');
    await settle();
    host.querySelector<HTMLButtonElement>('[data-action="theme-remove-confirm"]')!.click();
    await settle();
    expect(host.querySelector('.dialog')).toBeNull();
    expect(getAt(pane.state()!.value, 'web.appearance.theme.light')).toBe('nord');
  });

  it('copies a bundled theme to the themes folder from its menu, and shows its problems and contrast failures under its row', async () => {
    const nord = { id: 'nord', label: 'Nord', scheme: 'dark', preset: true, path: null, coverage: { set: 39, total: 86 }, error: null, problems: [{ line: 4, message: 'Unknown color.' }], tokensProblem: null, contrast: [{ label: 'Link', ratio: 3.24, min: 4.5, text: '--vc-link', background: '--vc-content' }] };

    answers['page-settings-read'] = { status: 200, body: { ...config({ web: { appearance: { theme: { dark: 'nord' } } } }), themes: [nord], themesFolder: 'C:/cfg/themes' } };
    const copyTheme = vi.fn(async () => 'nord was not copied.');
    const ended = new AbortController();

    onTestFinished(() => ended.abort());
    settings(host, { signal: ended.signal, post: async (name: string) => (answers[name] as Answer) ?? { status: 404, body: { error: 'not found' } }, closed: () => {}, local: () => true, copyTheme }).open('appearance');
    await settle();
    expect(texts('[data-path="web.appearance.theme.dark"] .settings-theme-list li')).toEqual(['Line 4: Unknown color.', 'Link: 3.2:1, under 4.5:1 (--vc-link on --vc-content)']);
    host.querySelector<HTMLButtonElement>('[data-action="theme-more-dark"]')!.click();
    await settle();
    expect(texts('[role="menuitem"]')).toEqual(['Copy to themes folder']);
    host.querySelector<HTMLButtonElement>('[data-action="theme-copy"]')!.click();
    await settle();
    expect(copyTheme.mock.calls).toEqual([['nord']]);
    expect(host.querySelector('[data-path="web.appearance.theme.dark"] [role="alert"]')?.textContent).toBe('nord was not copied.');
  });

  it('marks Appearance unsaved while a scheme\'s Dim or Blur changes, and shows their errors under their sliders, marking Appearance', async () => {
    answers['page-settings-check'] = { status: 200, body: { issues: [issue('web.background.dark.blur', 'web.background.dark.blur must be a whole number from 0 to 48.')] } };
    await opened();

    expect(texts('.settings-nav-entry:has(.settings-errors) .settings-nav-label')).toEqual(['Appearance']);
    await go('appearance');
    expect(texts('[data-path="web.background.dark.blur"] .settings-field-error')).toEqual(['Use a whole number from 0 to 48.']);
    expect(host.querySelector('[data-path="web.background.light.blur"] .settings-field-error')).toBeNull();
    // Without an image, an error alone shows a scheme's sliders, and as sliders only, not also as number fields.
    expect(host.querySelectorAll('[data-path="web.background.dark.dim"]')).toHaveLength(1);
    expect(host.querySelector('[data-path="web.background.light.dim"]')).toBeNull();
    expect(host.querySelector('.settings-nav-entry.current .settings-dirty')).toBeNull();

    field<HTMLInputElement>('web.background.dark.dim').value = '40';
    field<HTMLInputElement>('web.background.dark.dim').dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(texts('.settings-nav-entry:has(.settings-dirty) .settings-nav-label')).toEqual(['Appearance']);
  });

  it('saves the color scheme chosen on Appearance, and shows an error that names it under its field', async () => {
    answers['page-settings-check'] = { status: 200, body: { issues: [issue('web.appearance.scheme', 'web.appearance.scheme must be one of system, light, dark.')] } };
    await opened();
    await go('appearance');
    expect(texts('[data-path="web.appearance.scheme"] .settings-field-error')).toEqual(['Use one of system, light, dark.']);

    answers['page-settings-check'] = { status: 200, body: { issues: [] } };
    field<HTMLSelectElement>('web.appearance.scheme').value = 'dark';
    field<HTMLSelectElement>('web.appearance.scheme').dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(texts('.settings-nav-entry:has(.settings-dirty) .settings-nav-label')).toEqual(['Appearance']);
    answers['page-settings-save'] = { status: 200, body: { saved: true, version: 'v2' } };
    button('Save').click();
    await settle();
    expect(named('page-settings-save').map((one) => (one.body['value'] as { web?: unknown }).web)).toEqual([{ appearance: { scheme: 'dark' } }]);
  });

  describe('Settings › Plugins', () => {
    const weekLog = { id: 'week-log', name: 'Week log', version: '1.0.0', off: false, adds: ['Server module server.mjs'], problem: null, fields: [] };
    const notes = { id: 'notes', name: 'Notes', version: '2.0.0', off: false, adds: ['App'], problem: null, fields: [] };
    const saved = { sessions: { nodePath: 'node' }, plugins: { notes: { path: '~/volant-plugins/notes' } } };

    beforeEach(() => {
      answers['page-settings-read'] = { status: 200, body: config(saved, { plugins: [notes] }) };
    });

    /** Plugin `id`'s card, the head that opens its page, and its lines asking for something, as one text. */
    const card = (id: string) => host.querySelector<HTMLElement>(`.plugin-card[data-plugin="${id}"]`);
    const openCard = (id: string) => card(id)!.querySelector<HTMLButtonElement>('button.plugin-card-head')!.click();
    const cardState = (id: string) => texts(`.plugin-card[data-plugin="${id}"] .plugin-card-state`).join(' ');
    /** The rows of plugin `id`'s card ⋯ menu, which it opens; `label` presses that row. */
    const cardMenu = async (id: string, label?: string) => {
      card(id)!.querySelector<HTMLElement>('[data-action="plugin-card-more"]')!.click();
      await settle();
      const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];

      if (label !== undefined) {
        rows.find((one) => one.textContent?.trim() === label)!.click();
        await settle();
      }
      return rows.map((one) => one.textContent?.trim());
    };
    /** Presses a row of the head's ⋯ menu. */
    const fromMenu = async (action: string) => {
      host.querySelector<HTMLElement>('[data-action="plugin-more"]')!.click();
      await settle();
      document.querySelector<HTMLElement>(`[data-action="${action}"]`)!.click();
      await settle();
    };

    it("shows a page module's failure as the plugin's problem where the server names none", async () => {
      pluginFailures = new Map([['notes', 'no host.thing. Update the plugin.']]);
      await opened(true, 'plugins');

      expect(card('notes')?.querySelector('.plugin-card-problem')?.textContent).toBe('No host.thing. Update the plugin.');
    });

    it("adds a plugin from its folder: reads it as data, asks with what its server code can do, links a folder outside the home folder, and puts it in the draft", async () => {
      await opened(true, 'plugins');
      answers['plugin-inspect'] = { status: 200, body: { plugin: weekLog, path: '~/volant-plugins/week-log', link: true } };
      answers['plugin-link'] = { status: 200, body: { path: '~/volant-plugins/week-log' } };

      await fromMenu('add-plugin');
      const folder = host.querySelector<HTMLInputElement>('#settings-plugin-folder')!;

      folder.value = 'D:/code/week-log';
      folder.dispatchEvent(new Event('input', { bubbles: true }));
      button('Next').click();
      await settle();
      expect(named('plugin-inspect').map((one) => one.body)).toEqual([{ folder: 'D:/code/week-log' }]);
      expect(host.querySelector('.settings-ask')?.textContent).toContain("The plugin's server code runs with your account's access on this computer, and its page code runs in Volant Code's page on every device you use.");
      expect(named('plugin-link')).toEqual([]);

      button('Add').click();
      await settle(CHECK_DELAY_MS);
      expect(named('plugin-link').map((one) => one.body)).toEqual([{ folder: 'D:/code/week-log', id: 'week-log' }]);
      expect(host.querySelector('.settings-ask')).toBeNull();
      expect(cardState('week-log')).toBe('The plugin will load when you save');
      expect(named('page-settings-check').at(-1)!.body['settings']).toEqual({ ...saved, plugins: { ...saved.plugins, 'week-log': { path: '~/volant-plugins/week-log' } } });

      // A read as the window gets the focus keeps it, though the server lists only the saved plugins.
      window.dispatchEvent(new Event('focus'));
      await settle();
      expect(cardState('week-log')).toBe('The plugin will load when you save');

      // A save the server could not put in force says why.
      answers['page-settings-save'] = { status: 200, body: { saved: true, version: 'v2', problem: 'settings.json was saved, but it did not take effect: plugins.week-log: another plugin has kind forum.' } };
      button('Save').click();
      await settle();
      expect(host.querySelector('.settings-bar')?.textContent).toContain('it did not take effect: plugins.week-log: another plugin has kind forum.');
    });

    it('refuses a folder the server cannot read, and a plugin the draft already names', async () => {
      await opened(true, 'plugins');
      answers['plugin-inspect'] = { status: 409, body: { error: 'No volant-plugin.json at D:/code.' } };
      await fromMenu('add-plugin');
      const folder = host.querySelector<HTMLInputElement>('#settings-plugin-folder')!;

      folder.value = 'D:/code';
      folder.dispatchEvent(new Event('input', { bubbles: true }));
      button('Next').click();
      await settle();
      expect(host.querySelector('.settings-ask .dialog-error')?.textContent).toBe('No volant-plugin.json at D:/code.');

      answers['plugin-inspect'] = { status: 200, body: { plugin: notes, path: '~/volant-plugins/notes', link: false } };
      button('Next').click();
      await settle();
      expect(host.querySelector('.settings-ask .dialog-error')?.textContent).toBe('settings.json already names the plugin notes.');
    });

    it('refuses to add a plugin whose removal is not saved yet, since its saved folder could load the new one', async () => {
      await opened(true, 'plugins');
      await cardMenu('notes', 'Remove…');
      buttonIn('.settings-ask', 'Remove').click();
      await settle();
      answers['plugin-inspect'] = { status: 200, body: { plugin: notes, path: '~/volant-plugins/notes', link: true } };
      host.querySelector<HTMLElement>('.settings-nav-entry[data-key="plugins"]')!.click();
      await settle();
      await fromMenu('add-plugin');
      const folder = host.querySelector<HTMLInputElement>('#settings-plugin-folder')!;

      folder.value = 'D:/code/notes';
      folder.dispatchEvent(new Event('input', { bubbles: true }));
      button('Next').click();
      await settle();
      expect(host.querySelector('.settings-ask .dialog-error')?.textContent).toBe('settings.json still names the plugin notes; save its removal first.');
    });

    it("turns a plugin off in the draft with its switch, removes it after asking, and reloads the plugins from its card", async () => {
      await opened(true, 'plugins');
      card('notes')!.querySelector<HTMLInputElement>('input[role="switch"]')!.click();
      await settle(CHECK_DELAY_MS);
      expect(named('page-settings-check').at(-1)!.body['settings']).toEqual({ ...saved, plugins: { notes: { path: '~/volant-plugins/notes', off: true } } });
      expect(card('notes')?.querySelector('.plugin-card-off')?.textContent).toBe('Off');

      let reloaded!: (answer: Answer) => void;

      answers['plugin-reload'] = () => new Promise<Answer>((done) => (reloaded = done)) as never;
      await expectWorking(host, '[data-plugin="notes"] .plugin-card-actions [data-command="reload-plugins"]');
      reloaded({ status: 200, body: { plugins: [{ ...notes, problem: 'the plugin\'s create function failed: boom' }], problem: null } });
      await settle();
      expect(named('plugin-reload')).toHaveLength(1);
      expect(card('notes')?.querySelector('.plugin-card-problem')?.textContent).toBe('The plugin\'s create function failed: boom');

      expect(await cardMenu('notes', 'Remove…')).toEqual(['Set release pin…', 'Remove…']);
      expect(host.querySelector('.settings-ask')?.textContent).toContain("The plugin's folder will stay.");
      buttonIn('.settings-ask', 'Remove').click();
      await settle(CHECK_DELAY_MS);
      expect(named('page-settings-check').at(-1)!.body['settings']).toEqual({ sessions: { nodePath: 'node' }, plugins: {} });
      expect(host.querySelector('.plugin-card')).toBeNull();
    });

    it('shows a paired device the plugins as the server runs them, with no Add plugin folder…, switch, Reload or Remove…', async () => {
      // A paired device reads only the plugins' own keys, so not their paths or off.
      answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' } }, { plugins: [{ ...notes, off: true }] }) };
      await opened(false, 'plugins');
      expect(card('notes')?.querySelector('.plugin-card-off')?.textContent).toBe('Off');
      expect(host.querySelector('.plugin-card input[role="switch"], .plugin-head, [data-action="plugin-more"]')).toBeNull();
      // The trust notice shows on every device.
      expect(host.querySelector('.plugin-trust')?.textContent).toContain('Plugins run with full access');
      expect(card('notes')?.querySelector('.plugin-card-actions')).toBeNull();
      expect(cardState('notes')).toBe('');
    });

    const meter = { id: 'meter', name: 'Meter', version: '1.0.0', off: true, included: true, adds: ['Server module server.mjs'], problem: null, fields: [] };

    it('offers Off and the dictation plugins that are on in Display, the default chosen', async () => {
      const speech = { ...meter, id: 'browser-dictation', name: 'Browser dictation', off: false, dictation: true };
      const plugins = [speech, { ...speech, id: 'speech-server', name: 'Speech server', off: true }, { ...meter, off: false }];
      const options = () => [...field<HTMLSelectElement>('web.dictation').options].map((option) => [option.value, option.textContent]);

      answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' } }, { plugins }) };
      await opened(true, 'display');
      expect(options()).toEqual([['off', 'Off'], ['browser-dictation', 'Browser dictation']]);
      expect(field<HTMLSelectElement>('web.dictation').value).toBe('browser-dictation');

      field<HTMLSelectElement>('web.dictation').value = 'off';
      field<HTMLSelectElement>('web.dictation').dispatchEvent(new Event('change', { bubbles: true }));
      await settle(CHECK_DELAY_MS);
      expect(named('page-settings-check').at(-1)!.body['settings']).toEqual({ sessions: { nodePath: 'node' }, web: { dictation: 'off' } });
    });

    it("takes a plugin's secret at once, outside the draft, on a paired device too, and never shows it", async () => {
      const vault = { ...meter, id: 'vault', name: 'Vault', off: false, fields: [{ key: 'key', label: 'API key', type: 'secret', help: 'From your account.' }], secrets: [] as string[] };
      const row = () => host.querySelector<HTMLElement>('[data-path="plugins.vault.key"], [data-key="settings-field-plugins_vault_key"]')!;
      const press = (label: string) => [...row().querySelectorAll('button')].find((one) => one.textContent === label)!.click();
      const type = async (text: string) => {
        const input = row().querySelector('input')!;

        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await settle();
      };

      answers['page-settings-read'] = { status: 200, body: config({}, { plugins: [vault] }) };
      await opened(false, 'plugin:vault');
      expect([row().querySelector('input')!.type, row().querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled]).toEqual(['password', true]);

      answers['plugin-secret'] = { status: 409, body: { error: 'Not kept.' } };
      await type('SYNTHETIC-KEY');
      press('Save');
      await settle();
      expect([row().querySelector('.settings-field-error')?.textContent, row().querySelector('input')!.value]).toEqual(['Not kept.', 'SYNTHETIC-KEY']);

      answers['plugin-secret'] = { status: 200, body: { plugins: [{ ...vault, secrets: ['key'] }] } };
      press('Save');
      await settle(CHECK_DELAY_MS);
      expect(named('plugin-secret').at(-1)!.body).toEqual({ id: 'vault', key: 'key', value: 'SYNTHETIC-KEY' });
      expect([row().querySelector('input'), row().querySelector('.settings-value-text')?.textContent]).toEqual([null, 'Set']);
      expect(host.innerHTML).not.toContain('SYNTHETIC-KEY');
      // Focus stays in Settings as the row changes, so Esc still closes it.
      expect(document.activeElement?.textContent).toBe('Replace…');
      expect(JSON.stringify(named('page-settings-check'))).not.toContain('SYNTHETIC-KEY');

      press('Replace…');
      await settle();
      expect(row().querySelector('input')!.value).toBe('');
      expect(document.activeElement).toBe(row().querySelector('input'));
      press('Cancel');
      await settle();
      answers['plugin-secret'] = { status: 200, body: { plugins: [vault] } };
      press('Remove');
      await settle();
      expect(named('plugin-secret').at(-1)!.body).toEqual({ id: 'vault', key: 'key', value: null });
      expect(row().querySelector('input')).not.toBeNull();
    });

    it("links a plugin's setup guide from its card", async () => {
      answers['page-settings-read'] = { status: 200, body: config({}, { plugins: [{ ...meter, guide: 'https://example.com/setup' }, { ...meter, id: 'other' }] }) };
      await opened(true, 'plugins');
      expect([...host.querySelectorAll<HTMLAnchorElement>('[data-plugin] a[aria-label="Setup guide"]')].map((one) => one.href)).toEqual(['https://example.com/setup']);
    });

    it('keeps a dictation plugin chosen but off as missing', async () => {
      answers['page-settings-read'] = { status: 200, body: config({ web: { dictation: 'speech-server' } }, { plugins: [] }) };
      await opened(true, 'display');
      expect([...field<HTMLSelectElement>('web.dictation').options].map((option) => option.textContent)).toEqual(['Off', 'speech-server (missing)']);
    });

    it("turns an included plugin on or off at once in this environment, outside the draft, and its card offers no Reload or Remove…", async () => {

      answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' } }, { plugins: [meter] }) };
      await opened(true, 'plugins');
      expect(card('meter')?.querySelector('.plugin-card-meta')?.textContent).toBe('Included with Volant Code');
      expect(card('meter')?.querySelector('.plugin-card-off')?.textContent).toBe('Off');

      answers['plugin-enable'] = { status: 200, body: { plugins: [{ ...meter, off: false, adds: [] }], problem: null } };
      const checks = named('page-settings-check').length;

      card('meter')!.querySelector<HTMLInputElement>('input[role="switch"]')!.click();
      await settle(CHECK_DELAY_MS);
      expect(named('plugin-enable').at(-1)!.body).toEqual({ id: 'meter', on: true });
      expect(named('page-settings-check')).toHaveLength(checks);
      expect(card('meter')?.querySelector('.plugin-card-off')).toBeNull();

      expect(card('meter')?.querySelector('.plugin-card-actions')).toBeNull();
    });

    it('gives a plugin a page only for its settings fields: without them its card opens nothing, the navigation omits it, and its address shows Settings › Plugins', async () => {
      answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' } }, { plugins: [{ ...meter, off: false, problem: 'its start failed: boom' }] }) };
      await opened(true, 'plugin:meter');
      expect(card('meter')?.querySelector('button.plugin-card-head, .codicon-chevron-right')).toBeNull();
      expect(card('meter')?.querySelector('.plugin-card-problem')?.textContent).toBe('Its start failed: boom');
      expect(host.querySelector('.settings-nav-entry[data-key="plugin:meter"]')).toBeNull();

      answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' } }, { plugins: [{ ...meter, fields: [{ key: 'every', label: 'Every', type: 'integer' }] }] }) };
      await opened(true, 'plugins');
      openCard('meter');
      await settle();
      expect(card('meter')).toBeNull();
      expect(field('plugins.meter.every')).not.toBeNull();
      expect(host.querySelector('.settings-page')?.textContent).toContain('The plugin is off in this environment, so none of its code loads.');
    });

    it('moves between Installed and Browse with the arrow keys, as a tab list', async () => {
      answers['plugin-index'] = { status: 200, body: { plugins: [] } };
      await opened(true, 'plugins');
      const installed = host.querySelector<HTMLElement>('[role="tab"][data-action="plugin-tab-installed"]')!;

      expect([installed.getAttribute('aria-selected'), installed.tabIndex]).toEqual(['true', 0]);
      installed.focus();
      installed.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      expect(document.activeElement?.getAttribute('data-action')).toBe('plugin-tab-browse');
      expect(host.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe('plugin-tab-installed');
    });

    it('opens the page of a plugin folder added with its own fields', async () => {
      await opened(true, 'plugins');
      answers['plugin-inspect'] = { status: 200, body: { plugin: { ...weekLog, fields: [{ key: 'days', label: 'Days to show', type: 'integer' }] }, path: '~/volant-plugins/week-log', link: false } };
      await fromMenu('add-plugin');
      const folder = host.querySelector<HTMLInputElement>('#settings-plugin-folder')!;

      folder.value = '~/volant-plugins/week-log';
      folder.dispatchEvent(new Event('input', { bubbles: true }));
      button('Next').click();
      await settle();
      button('Add').click();
      await settle(CHECK_DELAY_MS);
      expect(field('plugins.week-log.days')).not.toBeNull();
    });

    describe('Browse and installing', () => {
      const SHA = 'a'.repeat(64);
      const inspection = {
        token: 't1',
        plugin: { ...weekLog, adds: ['Server module server.mjs', 'Page module page.mjs', 'App'], fields: [{ key: 'days', label: 'Days to show', type: 'integer' }] },
        owner: 'octo',
        description: 'Shows done work.',
        repository: 'https://github.com/octo/volant-week-log',
        tag: 'v1.0.0',
        commit: 'c'.repeat(40),
        sha256: SHA,
        installed: null,
        listed: false,
        scan: null as unknown,
        reports: null as unknown,
        publishedAt: '2026-12-09T08:00:00Z',
        license: 'MIT',
      };
      /** An added repository, as Browse lists it, unlisted and unscanned. */
      const added = { repository: 'octo/volant-week-log', url: 'https://github.com/octo/volant-week-log', id: 'week-log', description: 'Shows done work.', owner: 'octo', license: 'MIT', latest: { tag: 'v1.0.0', publishedAt: '2026-12-09T08:00:00Z' }, available: true };
      /** An entry of the plugin index, as Browse lists it. */
      const listed = (id: string, repoId: number, extra: Record<string, unknown> = {}) => ({ id, name: id, description: `${id} does things.`, author: 'octo', repository: `https://github.com/octo/${id}`, repoId, available: true, reports: { open: 0, url: `https://github.com/jehhynes/volant-plugin-index/issues?q=${id}` }, owner: 'octo', license: 'MIT', latest: { tag: 'v1.0.0', publishedAt: '2026-12-09T08:00:00Z' }, ...extra });
      const release = { repository: 'https://github.com/octo/volant-week-log', tag: 'v1.0.0', commit: 'c'.repeat(40), sha256: SHA, installed: true, source: 'release', development: false, changed: false };

      /** Opens the listing page of `key`, an added repository's unless named, which reads its release, then Install…, which confirms it. */
      async function inspect(key = 'octo/volant-week-log', index: unknown[] = []): Promise<void> {
        answers['plugin-index'] = { status: 200, body: { plugins: index } };
        answers['plugin-repositories'] = { status: 200, body: { plugins: [added] } };
        answers['plugin-release-inspect'] ??= { status: 200, body: inspection };
        await opened(true, `listing:${key}`);
        await settle();
        button('Install…').click();
        await settle();
      }

      it('confirms what the staged release holds and where it comes from, then installs it, turns it on and says so', async () => {
        await inspect();
        expect(named('plugin-release-inspect').map((one) => one.body)).toEqual([{ repository: 'https://github.com/octo/volant-week-log' }]);

        const confirm = host.querySelector('.settings-ask')!.textContent!;

        expect(host.querySelector('.settings-ask .dialog-title, #settings-ask-title')?.textContent).toBe('Install Week log v1.0.0?');
        for (const fact of ['Week log 1.0.0, ID week-log, by octo: Shows done work.', `commit ${'c'.repeat(40)}`, `zip SHA-256 ${SHA}`, 'Declares: Server module server.mjs · Page module page.mjs · App · Settings: Days to show.', 'Not in the Volant Code plugin index, and not scanned.', "The plugin's server code runs with your account's access on this computer, and its page code runs in Volant Code's page on every device you use."]) {
          expect(confirm).toContain(fact);
        }

        answers['plugin-release-install'] = { status: 200, body: { done: true, message: 'v1.0.0 is on.' } };
        answers['page-settings-read'] = { status: 200, body: config({ ...saved, plugins: { ...saved.plugins, 'week-log': { release: {} } } }, { plugins: [notes, { ...weekLog, fields: inspection.plugin.fields, release }] }) };
        button('Install and turn on').click();
        await settle();
        expect(named('plugin-release-install').map((one) => one.body)).toEqual([{ token: 't1' }]);
        expect(host.querySelector('.settings-ask [role="status"]')?.textContent).toBe('v1.0.0 is on.');
        button('Done').click();
        await settle();
        // With its own fields it opens its page; its card, on Installed, says what was installed.
        expect(field('plugins.week-log.days')).not.toBeNull();
        await go('plugins');
        expect(host.querySelector('.plugin-page')?.getAttribute('data-tab')).toBe('installed');
        expect(card('week-log')?.textContent).toContain('Installed from release v1.0.0 from https://github.com/octo/volant-week-log, commit ccccccc. Not listed in the Volant Code plugin index.');
      });

      it("confirms a listed release with its scan line and details, its open reports and its VirusTotal page", async () => {
        Object.assign(inspection, {
          listed: true,
          scan: { line: 'Author-run automated scan (v1, Claude Opus 5.5 via Anthropic) reported 1 finding', details: ['Finding at server.mjs:3 (network): Calls an address it builds.', 'Scan version 1.0.0, policy revision 3'], runUrl: 'https://github.com/octo/volant-week-log/actions/runs/1' },
          reports: { open: 2, url: 'https://github.com/jehhynes/volant-plugin-index/issues?q=week-log' },
        });
        try {
          await inspect('7', [listed('week-log', 7)]);
        } finally {
          Object.assign(inspection, { listed: false, scan: null, reports: null });
        }

        const ask = host.querySelector('.settings-ask')!;

        for (const fact of ['Listed in the Volant Code plugin index. Author-run automated scan (v1, Claude Opus 5.5 via Anthropic) reported 1 finding (run).', 'Finding at server.mjs:3 (network): Calls an address it builds.', 'Scan version 1.0.0, policy revision 3', '2 open reports (unverified)', 'Automated scans miss malicious code.']) {
          expect(ask.textContent).toContain(fact);
        }
        expect(ask.textContent).not.toContain('not scanned');
        expect([...ask.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(expect.arrayContaining([`https://www.virustotal.com/gui/file/${SHA}`, 'https://github.com/octo/volant-week-log/actions/runs/1', 'https://github.com/jehhynes/volant-plugin-index/issues?q=week-log']));
      });

      it('says when a listed release\'s report count is unavailable, and links an unlisted one to VirusTotal', async () => {
        Object.assign(inspection, { listed: true });
        try {
          await inspect('7', [listed('week-log', 7)]);
        } finally {
          Object.assign(inspection, { listed: false });
        }
        expect(host.querySelector('.settings-ask')?.textContent).toContain('Report count unavailable (open the reports).');
        // Back returns to the listing page and its Install….
        button('Back').click();
        await settle();
        expect([host.querySelector('.settings-ask'), document.activeElement?.getAttribute('data-command')]).toEqual([null, 'install-listing']);
        await inspect();
        expect(host.querySelector(`.settings-ask a[href="https://www.virustotal.com/gui/file/${SHA}"]`)).not.toBeNull();
      });

      it('browses the index and the added repositories as cards: reports, unavailability, Installed, search, and a listing page with Install…', async () => {
        answers['page-settings-read'] = { status: 200, body: config({ ...saved, plugins: { ...saved.plugins, 'week-log': { release: {} } } }, { plugins: [notes, { ...weekLog, release: { ...release, repoId: 7 } }] }) };
        answers['plugin-index'] = { status: 409, body: { error: 'Could not read the plugin index. GitHub answered: error connecting to api.github.com' } };
        answers['plugin-repositories'] = { status: 200, body: { plugins: [{ ...added, repository: 'quietfern/volant-tally', url: 'https://github.com/quietfern/volant-tally', id: 'tally', description: 'Counts things.', owner: 'quietfern' }] } };
        await opened(true, 'plugins');
        await settle();
        host.querySelector<HTMLElement>('[data-action="plugin-tab-browse"]')!.click();
        await settle();
        expect(host.querySelector('.plugin-index-error')?.textContent).toContain('Could not read the plugin index. GitHub answered: error connecting to api.github.com');

        answers['plugin-index'] = { status: 200, body: { plugins: [listed('week-log', 7, { latest: { tag: 'v1.1.0', publishedAt: '2026-12-09T08:00:00Z' } }), listed('notes', 8, { reports: null }), listed('gone', 9, { available: 'The repository is archived.', reports: { open: 3, url: 'https://github.com/jehhynes/volant-plugin-index/issues?q=gone' } })] } };
        button('Retry').click();
        await settle();

        const browse = (key: string) => host.querySelector<HTMLElement>(`.plugin-card[data-listing="${key}"]`)!;

        expect(texts('[data-action="plugin-tab-browse"] .plugin-tab-count')).toEqual(['4']);
        expect(browse('7').querySelector('.plugin-card-installed')?.textContent).toBe('Installed v1.0.0');
        expect(browse('9').textContent).toContain('3 open reports');
        expect(browse('9').textContent).toContain('Unavailable: The repository is archived');
        expect(browse('9').querySelector<HTMLButtonElement>('[data-action="plugin-card-install"]')!.disabled).toBe(true);
        expect(browse('quietfern/volant-tally').querySelector('.plugin-card-meta')?.textContent).toContain('Added by you');
        expect(browse('8').querySelector('.plugin-badge')).toBeNull();
        // The installed release's card says what the index says of it.
        host.querySelector<HTMLElement>('[data-action="plugin-tab-installed"]')!.click();
        await settle();
        expect(card('week-log')?.querySelector('.plugin-card-badges')).toBeNull();
        host.querySelector<HTMLElement>('[data-action="plugin-tab-browse"]')!.click();
        await settle();

        // Search keeps every word typed, over name, description and owner.
        const search = host.querySelector<HTMLInputElement>('.plugin-search input')!;

        search.value = 'counts quietfern';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await settle();
        expect([...host.querySelectorAll<HTMLElement>('.plugin-card')].map((one) => one.dataset['listing'])).toEqual(['quietfern/volant-tally']);
        search.value = 'nothing like it';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await settle();
        expect(host.querySelector('.plugin-page')?.textContent).toContain('No listed plugin matches "nothing like it".');
        search.value = '';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await settle();

        // A card opens its listing page, which reads the release and offers Install… on it; Back returns to Browse.
        answers['plugin-release-inspect'] = { status: 200, body: { ...inspection, repository: 'https://github.com/octo/notes', listed: true } };
        browse('8').querySelector<HTMLButtonElement>('[data-action="plugin-card-install"]')!.click();
        await settle();
        expect(named('plugin-release-inspect').at(-1)!.body).toEqual({ repository: 'https://github.com/octo/notes' });
        expect(host.querySelector('.settings-page')?.textContent).toContain('Report count unavailable');
        expect(host.querySelector('.settings-back.shown')).not.toBeNull();
        button('Install…').click();
        await settle();
        expect(button('Install and turn on')).toBeDefined();
        button('Back').click();
        await settle();
        host.querySelector<HTMLButtonElement>('.settings-back.shown')!.click();
        await settle();
        expect(host.querySelector('.plugin-page')?.getAttribute('data-tab')).toBe('browse');

        // An unavailable one's page offers no Install… and reads nothing.
        const inspected = named('plugin-release-inspect').length;

        browse('9').querySelector<HTMLButtonElement>('.plugin-card-head')!.click();
        await settle();
        expect([host.querySelector<HTMLButtonElement>('[data-command="install-listing"]')?.disabled, named('plugin-release-inspect').length]).toEqual([true, inspected]);
        expect(texts('.settings-note')).toContain('Unavailable: The repository is archived.');
      });

      it('adds a repository from GitHub to Browse, says why one is refused, and removes it from Browse', async () => {
        answers['plugin-index'] = { status: 200, body: { plugins: [] } };
        answers['plugin-repositories'] = { status: 200, body: { plugins: [] } };
        await opened(true, 'plugins');
        await settle();
        await fromMenu('add-repository');
        const field = host.querySelector<HTMLInputElement>('#settings-plugin-repository')!;

        field.value = 'octo/nothing';
        field.dispatchEvent(new Event('input', { bubbles: true }));
        answers['plugin-repository-add'] = { status: 409, body: { error: 'GitHub cannot find this repository, or your gh account cannot access the repository.' } };
        button('Add').click();
        await settle();
        expect(host.querySelector('.settings-ask .dialog-error')?.textContent).toBe('GitHub cannot find this repository, or your gh account cannot access the repository.');

        answers['plugin-repository-add'] = { status: 200, body: { plugins: [added] } };
        button('Add').click();
        await settle();
        expect(named('plugin-repository-add').at(-1)!.body).toEqual({ repository: 'octo/nothing' });
        expect(host.querySelector('.settings-ask')).toBeNull();
        expect(host.querySelector('.plugin-page')?.getAttribute('data-tab')).toBe('browse');
        expect(host.querySelector('.plugin-card[data-listing="octo/volant-week-log"]')?.textContent).toContain('Added by you');

        // Remove from Browse saves unsaved changes first, since the server writes settings.json.
        host.querySelector<HTMLElement>('[data-action="plugin-tab-installed"]')!.click();
        await settle();
        card('notes')!.querySelector<HTMLInputElement>('input[role="switch"]')!.click();
        await settle(CHECK_DELAY_MS);
        host.querySelector<HTMLElement>('[data-action="plugin-tab-browse"]')!.click();
        await settle();
        answers['page-settings-save'] = { status: 200, body: { saved: true, version: 'v2' } };
        answers['plugin-repository-remove'] = { status: 200, body: { plugins: [] } };
        host.querySelector<HTMLButtonElement>('.plugin-card[data-listing="octo/volant-week-log"] [data-command="remove-repository"]')!.click();
        await settle();
        expect(posts.map((one) => one.name).filter((name) => name === 'page-settings-save' || name === 'plugin-repository-remove')).toEqual(['page-settings-save', 'plugin-repository-remove']);
        expect(named('plugin-repository-remove').map((one) => one.body)).toEqual([{ repository: 'octo/volant-week-log' }]);
        expect(host.querySelector('.plugin-card[data-listing]')).toBeNull();
      });

      it('says on an installed listed release its scan line, and what the plugin index now says of it', async () => {
        const scanned = { ...release, repoId: 7, listed: true, scan: 'Scan verified at install (2026-12-15): reported no findings' };

        answers['page-settings-read'] = { status: 200, body: config({ ...saved, plugins: { ...saved.plugins, 'week-log': { release: {} } } }, { plugins: [notes, { ...weekLog, release: scanned }] }) };
        answers['plugin-index'] = { status: 200, body: { plugins: [] } };
        await opened(true, 'plugins');
        await settle();
        expect(card('week-log')?.querySelector('.plugin-card-state')?.textContent).toBe('No longer listed in the plugin index');

        answers['plugin-index'] = { status: 200, body: { plugins: [{ ...listed('week-log', 7), repository: release.repository, available: 'The repository is gone or private.', reports: { open: 1, url: 'https://github.com/jehhynes/volant-plugin-index/issues' } }] } };
        await opened(true, 'plugins');
        await settle();
        expect(texts('.plugin-card[data-plugin="week-log"] .plugin-badge')).toEqual(['1 open report', 'Unavailable: The repository is gone or private']);
        expect(card('week-log')?.textContent).toContain('Listed in the Volant Code plugin index. Scan verified at install (2026-12-15): reported no findings.');
      });

      it('saves unsaved changes first, as the confirm says, and shows a failed start with Retry, which inspects again', async () => {
        answers['plugin-index'] = { status: 200, body: { plugins: [] } };
        answers['plugin-repositories'] = { status: 200, body: { plugins: [added] } };
        answers['plugin-release-inspect'] = { status: 200, body: inspection };
        await opened(true, 'plugins');
        card('notes')!.querySelector<HTMLInputElement>('input[role="switch"]')!.click();
        await settle(CHECK_DELAY_MS);
        host.querySelector<HTMLElement>('[data-action="plugin-tab-browse"]')!.click();
        await settle();
        host.querySelector<HTMLButtonElement>('.plugin-card[data-listing="octo/volant-week-log"] [data-action="plugin-card-install"]')!.click();
        await settle();
        button('Install…').click();
        await settle();
        expect(host.querySelector('.settings-ask')?.textContent).toContain('"Install and turn on" will save your unsaved changes first.');

        answers['page-settings-save'] = { status: 200, body: { saved: true, version: 'v2' } };
        answers['plugin-release-install'] = { status: 200, body: { done: false, message: 'v1.0.0 failed to start: The plugin\'s create function failed: boom. The plugin was removed from settings.json, and nothing was installed.' } };
        button('Install and turn on').click();
        await settle();
        expect(named('page-settings-save')).toHaveLength(1);
        expect(named('plugin-release-install')).toHaveLength(1);
        expect(host.querySelector('.settings-ask [role="status"]')?.textContent).toBe('v1.0.0 failed to start: The plugin\'s create function failed: boom. The plugin was removed from settings.json, and nothing was installed.');

        button('Retry').click();
        await settle();
        expect(named('plugin-release-inspect')).toHaveLength(2);
        expect(button('Install and turn on')).toBeDefined();
      });

      it("shows why a release is refused, and offers Reinstall… for changed files and the switch of source on a plugin's card", async () => {
        // A listing page shows why its release was refused, with Retry, and no Install….
        answers['plugin-index'] = { status: 200, body: { plugins: [] } };
        answers['plugin-repositories'] = { status: 200, body: { plugins: [added] } };
        answers['plugin-release-inspect'] = { status: 409, body: { error: 'checksums.txt does not list week-log-1.0.0.zip.' } };
        await opened(true, 'listing:octo/volant-week-log');
        await settle();
        expect(host.querySelector('.settings-page')?.textContent).toContain('checksums.txt does not list week-log-1.0.0.zip.');
        expect(host.querySelector<HTMLButtonElement>('[data-command="install-listing"]')!.disabled).toBe(true);
        // A failed read leaves the error and Retry to say why, so Install…'s tooltip no longer says the release is being read.
        expect(host.querySelector('[data-command="install-listing"]')?.getAttribute('data-tip')).toBeNull();
        answers['plugin-release-inspect'] = { status: 200, body: inspection };
        host.querySelector<HTMLButtonElement>('[data-command="inspect-listing"]')!.click();
        await settle();
        expect(host.querySelector<HTMLButtonElement>('[data-command="install-listing"]')!.disabled).toBe(false);
        // An install the server refuses, as for a staged release another inspection replaced, has the listing read the release again.
        const inspected = named('plugin-release-inspect').length;

        button('Install…').click();
        await settle();
        answers['plugin-release-install'] = { status: 409, body: { error: 'Inspect the release again; the staged copy is gone.' } };
        button('Install and turn on').click();
        await settle();
        expect([host.querySelector('.settings-ask .dialog-error')?.textContent, named('plugin-release-inspect').length]).toEqual(['Inspect the release again; the staged copy is gone.', inspected + 1]);
        button('Back').click();
        await settle();

        const changed = { ...weekLog, problem: 'files in ~/.volant/plugins/week-log/aaa changed since the plugin was installed: index.mjs changed. The plugin is off.', release: { ...release, changed: true, development: true } };

        answers['page-settings-read'] = { status: 200, body: config({ ...saved, plugins: { ...saved.plugins, 'week-log': { path: '~/volant-plugins/week-log', release: {} } } }, { plugins: [notes, changed] }) };
        await opened(true, 'plugins');
        expect(card('week-log')?.querySelector('.plugin-card-problem')?.textContent).toContain('changed since the plugin was installed');
        answers['plugin-source'] = { status: 200, body: { plugins: [notes, { ...changed, release: { ...changed.release, source: 'development' } }], problem: null } };
        expect(await cardMenu('week-log', 'Use development folder')).toEqual(['Reload', 'Reinstall…', 'Use development folder', 'Remove…']);
        expect(named('plugin-source').map((one) => one.body)).toEqual([{ id: 'week-log', source: 'development' }]);

        answers['plugin-release-inspect'] = { status: 200, body: { ...inspection, installed: 'v1.0.0' } };
        // Running the development folder, Reload is the card's button.
        expect(await cardMenu('week-log', 'Reinstall…')).toEqual(['Reinstall…', 'Use release', 'Remove…']);
        expect(named('plugin-release-inspect').at(-1)!.body).toEqual({ repository: 'https://github.com/octo/volant-week-log', tag: 'v1.0.0' });
        expect(host.querySelector('.settings-ask')?.textContent).toContain('Replaces v1.0.0, which is installed on this computer.');
      });

      it('offers Use release where this computer chose a development folder settings.json no longer names', async () => {
        const gone = { ...weekLog, problem: 'settings.json has no development folder for the plugin. To run the release, press "Use release" on the plugin\'s card, or select "Use release" in the card\'s menu.', release: { ...release, source: 'development', development: false } };

        answers['page-settings-read'] = { status: 200, body: config({ ...saved, plugins: { ...saved.plugins, 'week-log': { release: {} } } }, { plugins: [notes, gone] }) };
        await opened(true, 'plugins');
        expect(await cardMenu('week-log')).toEqual(['Use release', 'Remove…']);
      });

      it('offers a paired device no Install from GitHub…, Reinstall… or switch of source', async () => {
        answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' } }, { plugins: [{ ...weekLog, release: { ...release, changed: true, development: true } }] }) };
        await opened(false, 'plugins');
        expect([host.querySelector('[data-action="plugin-more"]'), host.querySelector('[data-action="plugin-tab-browse"]')]).toEqual([null, null]);
        expect(named('plugin-index')).toEqual([]);
        expect(card('week-log')?.querySelector('.plugin-card-actions')).toBeNull();
        expect(card('week-log')?.textContent).toContain('This computer runs the release, not the development folder.');
      });

      describe('the shared pin', () => {
        const pinned = (release_: Record<string, unknown>) => {
          answers['page-settings-read'] = { status: 200, body: config({ ...saved, plugins: { ...saved.plugins, 'week-log': { release: {} } } }, { plugins: [notes, { ...weekLog, release: { ...release, ...release_ } }] }) };
        };

        it("says what this computer runs against settings.json's pin, and Update here or Install here reads the pinned tag", async () => {
          pinned({ pinTag: 'v1.1.0', current: false });
          await opened(true, 'plugins');
          expect(card('week-log')?.querySelector('.plugin-card-state')?.textContent).toBe('Runs v1.0.0; settings pin v1.1.0');
          answers['plugin-release-inspect'] = { status: 200, body: { ...inspection, tag: 'v1.1.0', installed: 'v1.0.0' } };
          button('Update on this computer').click();
          await settle();
          expect(named('plugin-release-inspect').at(-1)!.body).toEqual({ repository: 'https://github.com/octo/volant-week-log', tag: 'v1.1.0' });

          pinned({ installed: false, pinTag: 'v1.1.0', tag: 'v1.1.0' });
          await opened(true, 'plugins');
          expect(cardState('week-log')).toBe('Not installed on this computer; settings pin v1.1.0');
          expect(button('Install on this computer')).toBeDefined();

          pinned({ installed: false, source: 'development', development: true, pinTag: 'v1.1.0', tag: 'v1.1.0' });
          await opened(true, 'plugins');
          expect(cardState('week-log')).toBe('Runs development folder; settings pin v1.1.0');
          button('Use release').click();
          await settle();
          expect(named('plugin-release-inspect').at(-1)!.body).toEqual({ repository: 'https://github.com/octo/volant-week-log', tag: 'v1.1.0' });
        });

        it('offers the latest release its update check found, with a compare link, and Reinstall… where the tag moved', async () => {
          pinned({});
          answers['plugin-updates'] = { status: 200, body: { updates: [{ id: 'week-log', latest: 'v1.2.0', note: null }] } };
          await opened(true, 'plugins');
          expect(named('plugin-updates').map((one) => one.body)).toEqual([{}]);
          expect(card('week-log')?.querySelector('.plugin-card-state')?.textContent).toBe('Update available: v1.2.0');

          answers['plugin-release-inspect'] = { status: 200, body: { ...inspection, tag: 'v1.2.0', installed: 'v1.0.0' } };
          button('Update to v1.2.0…').click();
          await settle();
          expect(named('plugin-release-inspect').at(-1)!.body).toEqual({ repository: 'https://github.com/octo/volant-week-log', tag: 'v1.2.0' });
          expect(host.querySelector<HTMLAnchorElement>('.settings-ask a[href$="/compare/v1.0.0...v1.2.0"]')?.textContent).toBe('changes since v1.0.0');
          button('Back').click();
          await settle();
          expect(host.querySelector('.settings-ask')).toBeNull();

          answers['plugin-updates'] = { status: 200, body: { updates: [{ id: 'week-log', latest: null, note: 'The v1.0.0 tag or zip changed since the plugin was installed.', changed: true }] } };
          await opened(true, 'plugins');
          expect(cardState('week-log')).toBe('The v1.0.0 tag or zip changed since the plugin was installed');
          answers['plugin-release-inspect'] = { status: 200, body: { ...inspection, installed: 'v1.0.0', changed: { commit: 'd'.repeat(40), sha256: 'e'.repeat(64), since: 'install' } } };
          await cardMenu('week-log', 'Reinstall…');
          expect(host.querySelector('.settings-ask')?.textContent).toContain(`The v1.0.0 tag or zip changed since you installed the release: it was commit ${'d'.repeat(40)}, zip SHA-256 ${'e'.repeat(64)}.`);
        });

        it("checks a plugin's update as its page opens, and gives the focus back to the card whose action opened the confirm", async () => {
          answers['page-settings-read'] = { status: 200, body: config({ ...saved, plugins: { notes: { release: {} }, 'week-log': { release: {} } } }, { plugins: [{ ...notes, release: { ...release, repository: 'https://github.com/octo/notes' } }, { ...weekLog, fields: [{ key: 'days', label: 'Days to show', type: 'integer' }], release }] }) };
          answers['plugin-updates'] = { status: 200, body: { updates: [{ id: 'notes', latest: 'v1.2.0', note: null }, { id: 'week-log', latest: 'v1.2.0', note: null }] } };
          await opened(true, 'plugins');
          answers['plugin-release-inspect'] = { status: 200, body: { ...inspection, tag: 'v1.2.0', installed: 'v1.0.0' } };
          card('week-log')!.querySelector<HTMLButtonElement>('[data-command="update-plugin"]')!.click();
          await settle();
          button('Back').click();
          await settle();
          expect(document.activeElement?.closest('.plugin-card')?.getAttribute('data-plugin')).toBe('week-log');

          openCard('week-log');
          await settle();
          expect(named('plugin-updates').at(-1)!.body).toEqual({ id: 'week-log' });
        });

        it('installs on the other environments only once the operator checks the box, and lists what each one did', async () => {
          answers['plugin-release-inspect'] = { status: 200, body: { ...inspection, environments: ['laptop', 'studio'] } };
          await inspect();

          const box = host.querySelector<HTMLInputElement>('.settings-ask .dialog-check input')!;

          expect([box.checked, box.parentElement?.textContent]).toEqual([false, 'Also update my other environments (laptop, studio)']);
          box.click();
          await settle();
          // A new confirm, after Back, asks again.
          button('Back').click();
          await settle();
          button('Install…').click();
          await settle();
          expect(host.querySelector<HTMLInputElement>('.settings-ask .dialog-check input')!.checked).toBe(false);
          host.querySelector<HTMLInputElement>('.settings-ask .dialog-check input')!.click();
          await settle();
          answers['plugin-release-install'] = { status: 200, body: { done: true, message: 'v1.0.0 is on.', others: [{ machine: 'laptop', done: true, message: 'v1.0.0 is on.' }, { machine: 'studio', done: false, message: 'studio.example.ts.net could not be reached: timed out' }] } };
          button('Install and turn on').click();
          await settle();
          expect(named('plugin-release-install').map((one) => one.body)).toEqual([{ token: 't1', everywhere: true }]);
          expect(texts('.settings-ask li')).toEqual(['laptop: v1.0.0 is on.', 'studio: studio.example.ts.net could not be reached: timed out']);
        });

        it('names its own button as what saves unsaved changes first, in the pin confirm', async () => {
          answers['page-settings-read'] = { status: 200, body: config({ ...saved, plugins: { ...saved.plugins, 'week-log': { path: '~/volant-plugins/week-log' } } }, { plugins: [notes, weekLog] }) };
          answers['plugin-release-inspect'] = { status: 200, body: inspection };
          await opened(true, 'plugins');
          card('notes')!.querySelector<HTMLInputElement>('input[role="switch"]')!.click();
          await settle(CHECK_DELAY_MS);
          await cardMenu('week-log', 'Set release pin…');
          const repository = host.querySelector<HTMLInputElement>('#settings-plugin-repository')!;

          repository.value = 'octo/volant-week-log';
          repository.dispatchEvent(new Event('input', { bubbles: true }));
          button('Next').click();
          await settle();
          expect(host.querySelector('.settings-ask')?.textContent).toContain('"Set release pin" will save your unsaved changes first.');
        });

        it("Set release pin… on a development plugin's card reads the repository and tag typed and pins it without installing", async () => {
          answers['page-settings-read'] = { status: 200, body: config({ ...saved, plugins: { ...saved.plugins, 'week-log': { path: '~/volant-plugins/week-log' } } }, { plugins: [notes, weekLog] }) };
          await opened(true, 'plugins');
          await cardMenu('week-log', 'Set release pin…');
          for (const [selector, value] of [['#settings-plugin-repository', 'octo/volant-week-log'], ['#settings-plugin-tag', 'v1.0.0']] as const) {
            const input = host.querySelector<HTMLInputElement>(selector)!;

            input.value = value;
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }
          answers['plugin-release-inspect'] = { status: 200, body: inspection };
          button('Next').click();
          await settle();
          expect(named('plugin-release-inspect').at(-1)!.body).toEqual({ repository: 'octo/volant-week-log', tag: 'v1.0.0' });
          expect(host.querySelector('#settings-ask-title')?.textContent).toBe('Pin Week log v1.0.0?');
          expect(host.querySelector('.settings-ask')?.textContent).toContain('This computer will keep running the development folder.');
          answers['plugin-release-install'] = { status: 200, body: { done: true, message: 'settings.json pins v1.0.0. This computer still runs the development folder.', others: [] } };
          button('Set release pin').click();
          await settle();
          expect(named('plugin-release-install').map((one) => one.body)).toEqual([{ token: 't1', pinOnly: true }]);
          expect(host.querySelector('#settings-ask-title')?.textContent).toBe('Pinned');
        });

        it("tells a paired device where the pin is not installed to install it from that computer's page, with no button", async () => {
          answers['page-settings-read'] = { status: 200, body: config({ sessions: { nodePath: 'node' } }, { plugins: [{ ...weekLog, release: { ...release, installed: false, pinTag: 'v1.1.0', tag: 'v1.1.0' } }] }) };
          await opened(false, 'plugins');
          expect(cardState('week-log')).toBe("Not installed on this computer; settings pin v1.1.0. Install the plugin from that computer's page");
          expect(card('week-log')?.querySelector('.plugin-card-actions')).toBeNull();
          expect(named('plugin-updates')).toEqual([]);
        });
      });
    });
  });
});
