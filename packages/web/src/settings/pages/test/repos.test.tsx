import type { Issue } from '@volant/shared/routes/settingsRoutes';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { showPseudo } from '../../../language/test/showPseudo.js';
import { CHECK_DELAY_MS, settings } from '../../settings.js';
import { harnessSettings } from '../../test/harnessSettings.js';

type Answer = { status: number; body: Record<string, unknown> };

const REPOS = [
  { name: 'acme/app', folder: 'D:/git/app' },
  { name: 'notes', folder: 'D:/notes' },
];

const config = (value: unknown, patch: Record<string, unknown> = {}) => ({
  settings: { path: 'C:/home/.volant/settings.json', version: 'v1', value, error: null },
  harnessSettings: harnessSettings({ claude: ['default', 'auto'], codex: ['default'] }),
  harnesses: ['claude', 'codex'],
  harnessLabels: { claude: 'Claude', codex: 'Codex' },
  templateVariables: ['ticket.title'],
  sourceKinds: ['github', 'zoho'],
  inUse: {},
  enabled: {},
  configDir: 'C:/home/.volant',
  repos: REPOS,
  ...patch,
});

describe('Settings › Repositories', () => {
  let host: HTMLElement;
  let posts: Array<{ name: string; body: Record<string, unknown> }>;
  const file = {
    repos: REPOS,
    schedules: { nightly: { playbook: 'ops:clean', repo: 'notes' } },
    playbooks: { 'ops:clean': { description: 'Clean', template: 'x' } },
  };

  beforeEach(() => {
    window.innerWidth = 1280;
    vi.useFakeTimers();
    posts = [];
    host = document.createElement('div');
    document.body.replaceChildren(host);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const open = async (options: { errors?: (settings: unknown) => Issue[]; local?: boolean; value?: unknown } = {}) => {
    const answers: Record<string, Answer | ((body: Record<string, unknown>) => Answer)> = {
      'page-settings-read': { status: 200, body: config(options.value ?? file) },
      'page-settings-check': (body) => ({ status: 200, body: { issues: options.errors?.(body['settings']) ?? [] } }),
    };
    const ended = new AbortController();

    onTestFinished(() => ended.abort());

    const pane = settings(host, {
      signal: ended.signal,
      local: () => options.local ?? true,
      post: async (name, body) => {
        posts.push({ name, body });
        const answer = answers[name];
        return typeof answer === 'function' ? answer(body) : (answer ?? { status: 404, body: {} });
      },
    });

    pane.open();
    await vi.advanceTimersByTimeAsync(0);
    host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-page="repos"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    return pane;
  };
  const texts = (selector: string) => [...host.querySelectorAll(selector)].map((node) => node.textContent);
  const inputs = () => [...host.querySelectorAll<HTMLInputElement>('.settings-row.repo input')];
  it("names each column's inputs and hints in the page's language", async () => {
    showPseudo();
    await open();

    const names = inputs().map((input) => input.getAttribute('aria-label')!);

    expect(names).toHaveLength(REPOS.length * 4);
    expect(names.filter((name) => !name.startsWith('['))).toEqual([]);
    expect(inputs().map((input) => input.placeholder).filter((hint) => !hint.startsWith('['))).toEqual([]);
  });

  const checked = () => posts.filter((one) => one.name === 'page-settings-check').at(-1)!.body['settings'] as { repos?: unknown };
  const press = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent?.trim() === label)!.click();
  const type = (box: HTMLInputElement, text: string) => {
    box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
  };

  it("comes after General, here New project, in the project's section and lists each repository with its name and folder to edit, add and remove", async () => {
    await open();

    expect(texts('[data-category="project"] .settings-nav-entry .settings-nav-label').slice(0, 2)).toEqual(['+ New project', 'Repositories']);
    // Each column's label heads it, with its help behind an icon, which each input of the column names.
    expect(texts('.settings-row.repo.heading .settings-label-line > span[aria-hidden]')).toEqual(['Name', 'Folder', 'Base', 'Command folder']);
    expect(inputs()[1]!.getAttribute('aria-describedby')).toBe('settings-field-repos-folder-help');
    expect(document.getElementById('settings-field-repos-folder-help')?.textContent).toBe("The repository's main checkout, as an absolute path.");
    expect(host.querySelector('.settings-page-heading')?.textContent).toBe('Repositories');
    expect(inputs().map((box) => box.value)).toEqual(['acme/app', 'D:/git/app', '', '', 'notes', 'D:/notes', '', '']);

    type(inputs()[5]!, 'E:/notes');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().repos).toEqual([REPOS[0], { name: 'notes', folder: 'E:/notes' }]);
    expect(host.querySelector('.settings-nav-entry[data-page="repos"] .settings-dirty')).not.toBeNull();

    type(inputs()[3]!, 'D:/commands');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().repos).toEqual([{ ...REPOS[0], commandFolder: 'D:/commands' }, { name: 'notes', folder: 'E:/notes' }]);
    type(inputs()[3]!, '');

    press('Add repository');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().repos).toEqual([REPOS[0], { name: 'notes', folder: 'E:/notes' }, { name: '', folder: '' }]);

    host.querySelector<HTMLButtonElement>('[aria-label="Remove acme/app"]')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().repos).toEqual([{ name: 'notes', folder: 'E:/notes' }, { name: '', folder: '' }]);
  });

  it("shows each entry's errors under its row, and an error of the whole list at the page's top", async () => {
    await open({
      errors: () => [
        { path: 'repos[1].folder', message: "repos[1].folder: D:/notes is not the top folder of a git checkout.", scope: 'file' },
        { path: 'repos', message: 'repos must be a list of repositories, each with a name and a folder.', scope: 'file' },
      ],
    });
    type(inputs()[0]!, 'acme/app2');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);

    // A row's error leaves out the path its row and column stand for; one no row shows says the path in words.
    expect(texts('.settings-row.repo[data-path="repos[1]"] .settings-field-error')).toEqual(["D:/notes is not the top folder of a git checkout."]);
    expect(texts('.settings-row.repo[data-path="repos[0]"] .settings-field-error')).toEqual([]);
    expect(texts('.settings-error')).toEqual(['Repositories: Use a list of repositories, each with a name and a folder. Fix it in settings.json: C:/home/.volant/settings.json']);
    expect(host.querySelector('.settings-nav-entry[data-page="repos"] .settings-errors')).not.toBeNull();
  });

  it("shows no error on a repository just added until the operator leaves a field typed in, or presses Save, which then saves nothing", async () => {
    // As the server words them, each at its entry's path.
    const errors = (settings: unknown): Issue[] =>
      ((settings as { repos?: Array<{ name: string; folder: string }> }).repos ?? []).flatMap((repo, index) => [
        ...(/^[a-z0-9._-]+(\/[a-z0-9._-]+)?$/.test(repo.name) ? [] : [{ path: `repos[${index}].name`, message: `repos[${index}].name must be lowercase letters, digits, ., _ and -, with at most one /, such as acme/app.`, scope: 'file' as const }]),
        ...(/^[A-Z]:\//.test(repo.folder) ? [] : [{ path: `repos[${index}].folder`, message: `repos[${index}].folder must be an absolute path.`, scope: 'file' as const }]),
      ]);
    const rowErrors = () => texts('.settings-row.repo[data-path="repos[2]"] .settings-field-error');
    const status = () => host.querySelector('.settings-status')?.textContent;

    await open({ errors });
    press('Add repository');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().repos).toEqual([...REPOS, { name: '', folder: '' }]);
    expect([rowErrors(), status(), host.querySelector('.settings-nav-entry[data-page="repos"] .settings-errors')]).toEqual([[], 'Unsaved changes', null]);

    // Typed in, the Name waits until the operator leaves it; then its error shows, and the Folder's still waits.
    type(inputs()[8]!, 'Acme App');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(rowErrors()).toEqual([]);
    inputs()[8]!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect([rowErrors(), status()]).toEqual([['Use lowercase letters, digits, ., _ and -, with at most one /, such as acme/app.'], 'Unsaved changes · 1 error']);

    // Save shows the Folder's error too, and saves nothing.
    press('Save');
    await vi.advanceTimersByTimeAsync(0);
    expect(posts.some((one) => one.name === 'page-settings-save')).toBe(false);
    expect([rowErrors(), status(), texts('.settings-bar .settings-error')]).toEqual([['Use lowercase letters, digits, ., _ and -, with at most one /, such as acme/app.', 'Use an absolute path.'], 'Unsaved changes · 2 errors', []]);
  });

  it('lists in the bar, after a refused Save, an error another page shows, with its path in words', async () => {
    await open({ errors: (settings) => ((settings as { repos?: unknown[] }).repos?.length === 3 ? [{ path: 'repos[2].folder', message: 'repos[2].folder must be an absolute path.', scope: 'file' }] : []) });
    press('Add repository');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-page="sessions"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    press('Save');
    await vi.advanceTimersByTimeAsync(0);
    expect(texts('.settings-bar .settings-error')).toEqual(['Repository 3 › Folder: Use an absolute path.']);
    // Back on Repositories the row shows it, so the bar does not.
    host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-page="repos"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect([texts('.settings-bar .settings-error'), texts('.settings-row.repo[data-path="repos[2]"] .settings-field-error')]).toEqual([[], ['Use an absolute path.']]);
  });

  it('says to add the first repository when none is listed, and leaves the file as it was when the one added is removed', async () => {
    await open({ value: {} });

    expect(texts('.settings-card .settings-help')).toEqual(['No repositories yet. Add each repository sessions run in.']);
    press('Add repository');
    await vi.advanceTimersByTimeAsync(0);
    host.querySelector<HTMLButtonElement>('[aria-label="Remove repository 1"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('.settings-nav-entry[data-page="repos"] .settings-dirty')).toBeNull();
  });

  it('shows the repositories read-only on a paired device, with no note about where to change them', async () => {
    await open({ local: false, value: { schedules: file.schedules } });

    expect(inputs()).toEqual([]);
    expect(texts('.settings-row.repo:not(.heading) .repo-cell > span:last-child')).toEqual(['acme/app', 'D:/git/app', 'origin default', 'notes', 'D:/notes', 'origin default']);
    // Each value carries its label, which a phone shows where the head row is hidden.
    expect(texts('.settings-row.repo:not(.heading) .repo-cell-label').slice(0, 3)).toEqual(['Name', 'Folder', 'Base']);
    expect(texts('.settings-note')).toEqual([]);
    expect(texts('.settings-buttons button')).toEqual([]);
  });

  it("edits each repository's Base with its remote branches suggested, leaves an empty one out, and warns of one this clone lacks under its row", async () => {
    const warning = 'upstream/release is not in this clone yet. Until a fetch brings the branch, changes will be compared against origin/main.';
    const pane = settings(host, {
      signal: new AbortController().signal,
      local: () => true,
      post: async (name, body) => {
        posts.push({ name, body });

        return name === 'page-settings-read'
          ? { status: 200, body: config(file, { repoBranches: { 'D:/git/app': ['origin/develop', 'origin/main'] } }) }
          : name === 'page-settings-check'
            ? { status: 200, body: { issues: (body['settings'] as { repos: Array<{ base?: string }> }).repos[0]?.base === 'upstream/release' ? [{ path: 'repos[0].base', message: warning, scope: 'warning' }] : [] } }
            : { status: 404, body: {} };
      },
    });

    pane.open();
    await vi.advanceTimersByTimeAsync(0);
    host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-page="repos"]')!.click();
    await vi.advanceTimersByTimeAsync(0);

    const base = inputs()[2]!;

    expect([base.placeholder, [...host.querySelectorAll(`#${base.getAttribute('list')!} option`)].map((one) => (one as HTMLOptionElement).value)]).toEqual(['origin default', ['origin/develop', 'origin/main']]);
    expect(inputs()[6]!.getAttribute('list')).toBeNull();

    type(base, 'upstream/release');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().repos).toEqual([{ ...REPOS[0], base: 'upstream/release' }, REPOS[1]]);
    expect(texts('.settings-row.repo[data-path="repos[0]"] .field-warning')).toEqual([warning]);
    // Once, under its row: not again among the bar's warnings.
    expect(texts('.settings-warning')).not.toContain(warning);

    type(inputs()[2]!, '');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().repos).toEqual(REPOS);
    expect(texts('.field-warning')).toEqual([]);
  });

  it("offers the listed repositories as a schedule's required Repository", async () => {
    await open();
    host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="schedules"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    [...host.querySelectorAll<HTMLButtonElement>('.settings-nav-entry')].find((one) => one.textContent?.includes('nightly'))!.click();
    await vi.advanceTimersByTimeAsync(0);

    const select = host.querySelector<HTMLSelectElement>('[data-path="schedules.nightly.repo"] select')!;

    expect([...select.options].map((one) => [one.value, one.title])).toEqual([['', ''], ['acme/app', 'D:/git/app'], ['notes', 'D:/notes']]);
    expect(select.value).toBe('notes');
    // Chosen, it does not say Required.
    expect(host.querySelector('[data-path="schedules.nightly.repo"] .settings-required')).toBeNull();
  });
});
