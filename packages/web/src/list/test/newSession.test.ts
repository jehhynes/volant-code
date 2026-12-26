import { describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import { HARNESS_LIST } from '@volant/shared/routes/newSessionRoutes';
import { FOLDER_CHECK_MS, harnessChoice, type NewSessionApi, type NewSessionForm } from '../newSession.js';
import { newSessionModel } from '../newSessionChips.js';
import { READ_DELAY_MS } from '../../shell/readDelay.js';
import { expectWorking } from '../../test/working.js';
import { rendered } from '../../test/rendered.js';
import { HARNESSES } from '../../test/pageFixtures.js';
import { answers, FakeSource, header, listGroup, listRow, posts, root, start } from './listHeaderFixtures.js';

const CLAUDE = { id: 'claude', label: 'Claude' };
const BETA = { id: 'beta', label: 'Beta' };

describe("New session's harness", () => {
  it('takes the harness asked for when it is offered, with no note', () => {
    expect(harnessChoice('beta', 'claude', [CLAUDE, BETA], { claude: 'ready', beta: 'signed-out' }, { codex: 'Codex is not installed.' })).toEqual({ harness: 'beta', note: null });
  });

  it('takes the default when it is Ready and the harness asked for is not offered, saying why', () => {
    expect(harnessChoice('codex', 'claude', [BETA, CLAUDE], { beta: 'ready', claude: 'ready' }, { codex: 'Codex is not installed.' })).toEqual({ harness: 'claude', note: 'Codex is not installed. Using Claude instead.' });
  });

  it('takes the first Ready harness over a default that is offered but not Ready, then that default, then the first offered', () => {
    expect(harnessChoice('codex', 'claude', [BETA, CLAUDE], { beta: 'ready', claude: 'signed-out' }, { codex: 'Codex is not installed.' })).toEqual({ harness: 'beta', note: 'Codex is not installed. Using Beta instead.' });
    expect(harnessChoice('codex', 'claude', [BETA, CLAUDE], { beta: 'checking', claude: 'signed-out' }, { codex: 'Codex is not installed.' })).toEqual({ harness: 'claude', note: 'Codex is not installed. Using Claude instead.' });
  });

  it('takes the first Ready harness when neither is offered, then the first offered', () => {
    expect(harnessChoice('codex', 'codex', [CLAUDE, BETA], { claude: 'signed-out', beta: 'ready' }, { codex: 'Codex is off in Settings.' })).toEqual({ harness: 'beta', note: 'Codex is off in Settings. Using Beta instead.' });
    expect(harnessChoice('codex', 'codex', [CLAUDE, BETA], { claude: 'checking', beta: 'signed-out' }, { codex: 'Codex is off in Settings.' })).toEqual({ harness: 'claude', note: 'Codex is off in Settings. Using Claude instead.' });
  });

  it('takes none when none is offered', () => {
    expect(harnessChoice('codex', 'codex', [], {}, { codex: 'Codex is not installed.' })).toEqual({ harness: '', note: null });
  });
});

describe("the list header's New session draft", () => {
  const shownModel = (harness: string, id: string, patch: Record<string, unknown>) => ({ harness, id, label: id, coding: null, efforts: [], speeds: [], isDefault: false, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest', ...patch });
  const PLACES = { recent: ['D:/git/gizmos'], repos: [{ name: 'widgets', folder: 'D:/git/widgets' }, { name: 'support', folder: 'D:/git/support' }], worktrees: ['D:/git/widgets.worktrees/i19139'], computer: ['C:/Users/me', 'C:/', 'D:/'] };
  const HARNESSES_ANSWER = {
    sessionFiles: true,
    defaultHarness: 'claude',
    harnesses: HARNESSES,
    models: { claude: 'sonnet', codex: '' },
    modelChoices: { claude: [{ id: 'claude-sonnet-5', label: 'Sonnet 5' }], codex: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] },
    modes: { claude: null, codex: null },
    lists: {
      claude: { ownProvider: 'anthropic', providers: [{ id: 'anthropic', label: 'Anthropic' }], models: [
        shownModel('claude', 'claude-opus-5-5', { label: 'Opus 5.5', family: 'opus', provider: 'anthropic', efforts: ['low', 'high'], isDefault: true }),
        shownModel('claude', 'claude-sonnet-5', { label: 'Sonnet 5', family: 'sonnet', provider: 'anthropic' }),
      ] },
      codex: { ownProvider: 'openai', providers: [{ id: 'openai', label: 'OpenAI' }], models: [shownModel('codex', 'gpt-6.2-sol', { label: 'GPT-6.2 Sol', family: 'gpt-sol', provider: 'openai', efforts: ['medium', 'high'], isDefault: true })] },
    },
    defaults: { claude: { harness: 'claude', model: { follow: 'sonnet' } }, codex: { harness: 'codex' } },
  };
  const flush = async () => {
    for (let at = 0; at < 4; at++) {
      await new Promise((resolve) => setImmediate(resolve));
      await rendered();
    }
  };
  const click = async (selector: string) => {
    act(() => root.querySelector<HTMLElement>(selector)!.click());
    await flush();
  };
  const box = () => root.querySelector<HTMLTextAreaElement>('#composer textarea')!;
  const type = async (text: string) => {
    act(() => {
      box().value = text;
      box().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
  };
  const enter = async () => {
    act(() => void box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    await flush();
  };
  const button = () => root.querySelector<HTMLButtonElement>('#composer .send');
  const note = () => [...root.querySelectorAll('#note .new-session-note .session-note-text')].map((one) => one.textContent);
  const sent = (command: string) => posts.filter((post) => post.url.endsWith(`/${command}`)).map((post) => post.body);
  /** The chips in the row above the composer, and the model chip in the composer. */
  const chips = () => [...root.querySelectorAll('#composer .draft-chips .start-chip')].map((one) => one.textContent);
  const model = () => root.querySelector('#composer .composer-controls [data-action="model-picker"]')?.textContent ?? null;
  /** Starts the page with work item 1 in the list, and its header with `patch`. */
  const open = async (patch: Partial<PageHeader> = {}): Promise<{ page: ReturnType<typeof start>['page']; source: FakeSource }> => {
    window.innerWidth = 1440;
    answers[HARNESS_LIST.path] = { status: 200, body: HARNESSES_ANSWER };
    answers['/page-folders'] = { status: 200, body: PLACES };
    answers['/page-new-session'] = { status: 200, body: { workItemId: 11, folder: 'D:/git/widgets' } };

    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1)])], header: header(patch), scope: null });
    await flush();
    return { page, source };
  };

  it('opens from + in the conversation\'s place, on the first repository, and starts from the button, not from Enter, with an empty box', async () => {
    const { page } = await open();

    await click('[data-action="list-new-session"]');
    expect(root.querySelector('.new-session-head .title')?.textContent).toBe('New session');
    // Nothing to warn of: no note, no Cancel, and no row in the list.
    expect([note(), root.querySelector('[data-action="draft-cancel"]'), root.querySelector('.draft-row')]).toEqual([[], null, null]);
    // One environment: nothing to choose, so no Environment chip; the model chip is in the composer, as a reply's is.
    expect([chips(), model()]).toEqual([['widgets'], 'Sonnet 5']);
    expect([box().placeholder, button()?.getAttribute('aria-label'), button()?.querySelector('.codicon-arrow-up') !== null, button()?.disabled]).toEqual(['First message…', 'Start', true, false]);

    await enter();
    expect(sent('page-new-session')).toEqual([]);
    await click('#composer .send');
    expect(sent('page-new-session')).toEqual([{ pageKey: 'pk', opId: expect.any(String), folder: 'D:/git/widgets', harness: 'claude', model: null }]);
    // The work item it made opens in its place, and the draft goes.
    expect(sent('select').at(-1)?.['workItemId']).toBe(11);
    expect([root.querySelector('.new-session-head'), localStorage.getItem('volant.composerDrafts')]).toEqual([null, '{}']);
    // The next draft starts at the defaults again.
    await click('[data-action="list-new-session"]');
    expect(chips()[0]).toBe('widgets');
    page.close();
  });

  it.each([false, true])('starts with a pasted image alone and a permission override of %s', async (override) => {
    const { page } = await open();
    if (override) answers[HARNESS_LIST.path] = { status: 200, body: { ...HARNESSES_ANSWER, harnesses: HARNESSES.map((harness) => ({ ...harness, permissions: { modes: ['auto', 'acceptEdits'], default: 'auto' } })) } };
    await click('[data-action="list-new-session"]');
    if (override) {
      await click('#composer [data-action="model-picker"]');
      await click('[data-action="permission-menu"]');
      await click('[data-action="permission-mode"][data-mode="acceptEdits"]');
      await click('#composer [data-action="model-picker"]');
    }

    const paste = new Event('paste', { bubbles: true, cancelable: true });
    const image = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'image.png', { type: 'image/png' });
    Object.defineProperty(paste, 'clipboardData', { value: { files: [image], types: ['Files'] } });
    act(() => void box().dispatchEvent(paste));

    expect(paste.defaultPrevented).toBe(true);
    expect(root.querySelector('.attachment-name')?.textContent).toBe('image.png');
    expect(box().value).toBe('');
    expect(sent('page-new-session')).toEqual([]);

    await vi.waitFor(() => expect(button()?.disabled).toBe(false));
    await enter();
    await vi.waitFor(() => expect(sent('page-new-session')).toEqual([{
      pageKey: 'pk', opId: expect.any(String), folder: 'D:/git/widgets', harness: 'claude', model: null,
      ...(override ? { permissionMode: 'acceptEdits' } : {}),
      files: [{ name: 'image.png', base64: 'iVBORw==' }],
    }]));
    expect(root.querySelector('.attachment-name')).toBeNull();
    // The next New session starts with no file of the one sent.
    await click('[data-action="list-new-session"]');
    expect(root.querySelector('.attachment-name')).toBeNull();
    page.close();
  });

  it("offers Add repository… in the Folder menu while no repository is listed, which opens Settings › Repositories", async () => {
    const { page } = await open({ repos: [] });

    answers['/page-folders'] = { status: 200, body: { ...PLACES, recent: [], repos: [] } };
    await click('[data-action="list-new-session"]');
    await flush();
    // The empty Folder chip asks for a folder, so the note does not say it again; Start waits.
    expect([root.querySelector('#composer [data-action="new-folder"]')?.textContent, note(), button()?.disabled]).toEqual(['Choose a folder', [], true]);
    await click('#composer [data-action="new-folder"]');
    await click('.folder-menu [data-action="new-add-repository"]');
    expect(root.querySelector('.folder-menu')).toBeNull();
    await vi.waitFor(() => expect(root.querySelector('.settings-main-head .settings-title')?.textContent).toBe('Repositories'));
    page.close();
  });

  it('keeps the permission override when switching models in the chosen harness', async () => {
    const { page } = await open();
    answers[HARNESS_LIST.path] = { status: 200, body: { ...HARNESSES_ANSWER, harnesses: HARNESSES.map((harness) => harness.id === 'claude' ? { ...harness, permissions: { modes: ['auto', 'acceptEdits', 'bypassPermissions'], default: 'auto' } } : harness) } };

    await click('[data-action="list-new-session"]');
    await click('#composer [data-action="model-picker"]');
    // The closed chip names no mode; only Bypass permissions shows, as a warning shield.
    await click('[data-action="permission-menu"]');
    await click('[data-action="permission-mode"][data-mode="bypassPermissions"]');
    expect(root.querySelector('#composer [data-action="model-picker"] .mp-bypass')?.getAttribute('aria-label')).toBe('Permission mode: Bypass permissions');
    await click('[data-action="permission-menu"]');
    await click('[data-action="permission-mode"][data-mode="acceptEdits"]');
    expect(root.querySelector('#composer [data-action="model-picker"]')?.textContent).not.toContain('Accept edits');
    expect(root.querySelector('#composer .mp-bypass')).toBeNull();
    await click('.mp-row[data-model="claude-opus-5-5"]');
    await click('#composer .send');

    expect(sent('page-new-session')).toEqual([expect.objectContaining({ harness: 'claude', model: 'claude-opus-5-5', permissionMode: 'acceptEdits' })]);
    page.close();
  });

  it('keeps the mode shown, Bypass included, when choosing a model in another harness, and always sends it; a draft not picked in sends the harness setting', async () => {
    const { page } = await open();
    answers[HARNESS_LIST.path] = { status: 200, body: { ...HARNESSES_ANSWER, harnesses: HARNESSES.map((harness) => ({ ...harness, permissions: { modes: ['auto', 'acceptEdits', 'bypassPermissions'], default: harness.id === 'codex' ? 'acceptEdits' : 'auto' } })) } };

    await click('[data-action="list-new-session"]');
    await click('#composer [data-action="model-picker"]');
    await click('[data-action="permission-menu"]');
    expect([...root.querySelectorAll('[data-action="permission-mode"]')].map((one) => one.textContent)).toEqual(['Auto', 'Accept edits', 'Bypass permissions']);
    await click('[data-action="permission-mode"][data-mode="bypassPermissions"]');
    await click('.mp-rail [data-harness="codex"]');
    await click('.mp-row[data-model="gpt-6.2-sol"]');
    expect(root.querySelector('#composer [data-action="model-picker"] .mp-bypass')).not.toBeNull();
    await click('[data-action="permission-menu"]');
    expect(root.querySelector('[data-action="permission-mode"][aria-checked="true"]')?.textContent).toBe('Bypass permissions');
    await click('#composer [data-action="model-picker"]');
    await click('#composer .send');

    expect(sent('page-new-session')[0]).toMatchObject({ harness: 'codex', model: 'gpt-6.2-sol', permissionMode: 'bypassPermissions' });
    page.close();
  });

  it("selects a harness from its rail button alone: its model and the kept mode, which the bar shows and Send sends", async () => {
    const { page } = await open();
    answers[HARNESS_LIST.path] = { status: 200, body: { ...HARNESSES_ANSWER, harnesses: HARNESSES.map((harness) => ({ ...harness, permissions: { modes: ['auto', 'acceptEdits', 'bypassPermissions'], default: 'auto' } })), defaults: { ...HARNESSES_ANSWER.defaults, codex: { harness: 'codex', model: { follow: 'gpt-sol' } } } } };

    await click('[data-action="list-new-session"]');
    await click('#composer [data-action="model-picker"]');
    await click('[data-action="permission-menu"]');
    await click('[data-action="permission-mode"][data-mode="acceptEdits"]');
    await click('.mp-rail [data-harness="codex"]');
    expect(root.querySelector('#composer [data-action="model-picker"] .mp-closed-text')?.textContent).toMatch(/^GPT-6\.2 Sol/);
    expect(root.querySelector('.mp-row[data-model="gpt-6.2-sol"]')?.getAttribute('aria-checked')).toBe('true');
    expect(root.querySelector('[data-action="permission-menu"]')?.textContent).toBe('Accept edits');
    await click('#composer [data-action="model-picker"]');
    await click('#composer .send');

    expect(sent('page-new-session')[0]).toMatchObject({ harness: 'codex', model: 'gpt-6.2-sol', permissionMode: 'acceptEdits' });
    page.close();
  });

  it('starts an interactive session with its message and the model chosen, with no Run as while the project has no schedule', async () => {
    const { page } = await open();

    await click('[data-action="list-new-session"]');
    await type('Write the migration note.');
    expect([root.querySelector('#composer [data-action="new-run-as"]'), button()?.getAttribute('aria-label')]).toEqual([null, 'Start']);
    await click('#composer [data-action="model-picker"]');
    await click('.mp-row[data-model="claude-opus-5-5"]');
    await enter();
    expect(sent('page-new-session')).toEqual([{ pageKey: 'pk', opId: expect.any(String), folder: 'D:/git/widgets', harness: 'claude', model: 'claude-opus-5-5', modelRef: { follow: 'opus' }, prompt: 'Write the migration note.' }]);
    page.close();
  });

  it('asks before a work item chosen discards its message, goes at once when empty, and keeps only its choices, in the page', async () => {
    const first = await open();

    await click('[data-action="list-new-session"]');
    await click('#composer [data-action="new-folder"]');
    await click('[data-action="new-folder-pick"][data-path="D:/git/support"]');
    await type('Look at the logs.');
    // A work item chosen asks first, as New session in this work item… does: Keep stays, Discard leaves.
    await click('.row[data-work-item="1"]');
    await click('[data-action="leave-keep"]');
    expect([root.querySelector('.new-session-head') === null, box().value]).toEqual([false, 'Look at the logs.']);
    await click('.row[data-work-item="1"]');
    await click('[data-action="leave-discard"]');
    expect(root.querySelector('.new-session-head')).toBeNull();
    // Opened again, it starts empty, in the folder chosen in this page; an empty box leaves at once.
    await click('[data-action="list-new-session"]');
    expect([box().value, chips()[0]]).toEqual(['', 'support']);
    await click('.row[data-work-item="1"]');
    expect([root.querySelector('.new-session-head'), root.querySelector('[data-action="leave-discard"]')]).toEqual([null, null]);
    await click('[data-action="list-new-session"]');
    await type('Gone on reload.');
    first.page.close();

    const second = await open();

    await click('[data-action="list-new-session"]');
    expect([box().value, chips()[0]]).toEqual(['', 'widgets']);
    second.page.close();
  });

  it('takes a typed folder, which the server checks, and one chosen in the folder browser', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page } = await open();

    await click('[data-action="list-new-session"]');
    await click('#composer [data-action="new-folder"]');
    expect([...root.querySelectorAll('.folder-menu .menu-head')].map((one) => one.textContent)).toEqual(['Repositories', 'Worktrees', 'Recent folders']);
    answers['/page-folders'] = { status: 400, body: { error: 'D:/nowhere does not exist.' } };
    act(() => {
      const input = root.querySelector<HTMLInputElement>('.folder-menu [data-field="folder"]')!;

      input.value = 'D:/nowhere';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
    act(() => void root.querySelector('.folder-menu [data-field="folder"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    await flush();
    act(() => void vi.advanceTimersByTime(FOLDER_CHECK_MS));
    await flush();
    expect([chips()[0], note()[0], button()?.disabled]).toEqual(['nowhere', 'D:/nowhere does not exist.', true]);

    answers['/page-folders'] = { status: 200, body: { path: 'D:/git/tools', parent: 'D:/git', folders: [], more: false } };
    await click('#composer [data-action="new-folder"]');
    await click('[data-action="new-folder-browse"]');
    // A folder the server refused opens the browser at its starting places.
    expect(root.querySelector('#list-dialog .dialog-title')?.textContent).toBe('Choose a folder');
    let listed!: () => void;

    answers['/page-folders'].wait = new Promise<void>((done) => (listed = done));
    await expectWorking(root, '[data-action="list-browse-open"][data-path="D:/git/support"]');
    listed();
    await flush();
    // The rows of the folder opened are other buttons, none of them working.
    expect(root.querySelector('#list-dialog button[aria-busy="true"]')).toBeNull();
    await click('[data-action="list-browse-use"]');
    act(() => void vi.advanceTimersByTime(FOLDER_CHECK_MS));
    await flush();
    expect([root.querySelector('#list-dialog .dialog'), chips()[0], note(), button()?.disabled]).toEqual([null, 'tools', [], false]);
    page.close();
  });

  it("runs a schedule from Run as at the managing environment, the box off and its message kept, and says when the schedule is gone", async () => {
    const { page, source } = await open({ schedules: [{ name: 'nightly', playbook: 'dev:sweep' }] });

    answers['/page-adhoc'] = { status: 200, body: { done: true, workItemId: 21 } };
    await click('[data-action="list-new-session"]');
    await type('Kept for later.');
    await click('#composer [data-action="new-run-as"]');
    await click('.start-choice-menu [data-value="nightly"]');
    expect([chips(), model(), box().value, box().disabled, box().placeholder, button()?.getAttribute('aria-label')]).toEqual([['Run nightly now'], null, '', true, 'The schedule runs its own prompt.', 'Run']);
    // Run's tooltip names where the schedule runs; no note says it.
    expect([button()?.dataset['tip'], note()]).toEqual(['Run nightly in This computer (Enter)', []]);
    await click('#composer [data-action="new-run-as"]');
    await click('.start-choice-menu [data-value=""]');
    expect(box().value).toBe('Kept for later.');
    await click('#composer [data-action="new-run-as"]');
    await click('.start-choice-menu [data-value="nightly"]');

    // The schedule goes from settings.json: nothing runs, and the note says why.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ schedules: [] }) });
    await flush();
    expect([button()?.disabled, note()[0]]).toEqual([true, 'The schedule nightly is no longer in settings.json. Choose another Run as.']);
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ schedules: [{ name: 'nightly', playbook: 'dev:sweep' }] }) });
    await flush();
    await click('#composer .send');
    expect([sent('page-adhoc'), sent('page-new-session')]).toEqual([[{ pageKey: 'pk', opId: expect.any(String), schedule: 'nightly' }], []]);
    expect(sent('select').at(-1)?.['workItemId']).toBe(21);
    page.close();
  });

  it('keeps a refused draft with why and a new operation, and freezes one whose answer the page cannot read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { page } = await open();

    answers['/page-new-session'] = { status: 409, body: { error: 'The folder is not a git repository.' } };
    await click('[data-action="list-new-session"]');
    await type('Go.');
    await enter();
    expect([note()[0], box().value]).toEqual(['The folder is not a git repository.', 'Go.']);

    // A sign-in the server refused made nothing either.
    answers['/page-new-session'] = { status: 401, body: { error: 'Signed out.' } };
    await enter();
    expect([note()[0], box().readOnly]).toEqual(['This device is signed out.', false]);

    answers['/page-new-session'] = { status: 200, body: { workItemId: 'eleven', folder: 'D:/git/widgets' } };
    await enter();
    const [first, second, third] = sent('page-new-session');

    expect([second!['opId'] === first!['opId'], third!['opId'] === second!['opId']]).toEqual([false, false]);
    expect([note()[0], button(), sent('select')]).toEqual(['That did not work. Try again. It may have been made; the list shows whether it was.', null, []]);
    await enter();
    expect(sent('page-new-session')).toHaveLength(3);
    // Cancel, offered only now, drops it, as the list shows whether it was made.
    await click('[data-action="draft-cancel"]');
    expect(root.querySelector('.new-session-head')).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/page-new-session answered in another form: workItemId: /));
    page.close();
  });

  it("offers no Runs as and sends no mode: a new session runs in its harness's mode setting", async () => {
    const { page } = await open();

    answers[HARNESS_LIST.path] = { status: 200, body: { ...HARNESSES_ANSWER, modes: { claude: { default: 'terminal' }, codex: null } } };
    await click('[data-action="list-new-session"]');
    await click('#composer [data-action="model-picker"]');
    expect(root.querySelector('.mp-level[data-level="mode"]')).toBeNull();
    await click('#composer [data-action="model-picker"]');
    await click('#composer .send');
    expect(sent('page-new-session')[0]).not.toHaveProperty('mode');
    page.close();
  });

  it('opens on the centered stage with the first repository pre-seeded, stays quiet under 300 ms, and shows slow reads inline on the model chip', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { page } = await open({ repos: PLACES.repos });
    let releaseHarnesses!: () => void;
    let releaseFolders!: () => void;

    answers[HARNESS_LIST.path] = { status: 200, body: HARNESSES_ANSWER, wait: new Promise<void>((resolve) => (releaseHarnesses = resolve)) };
    answers['/page-folders'] = { status: 200, body: PLACES, wait: new Promise<void>((resolve) => (releaseFolders = resolve)) };

    await click('[data-action="list-new-session"]');
    // Centered stage class and single heading with the header's repository path; Folder is pre-seeded, Model chip is quiet, and no note banner flashes.
    expect([
      root.classList.contains('launch-open'),
      root.querySelector('#panel .new-session-title')?.textContent,
      root.querySelector('#panel .new-session-sub')?.textContent,
      chips(),
      model(),
      note(),
      button()?.disabled,
    ]).toEqual([true, 'New session', 'D:/git/widgets', ['widgets'], '', [], true]);

    act(() => void vi.advanceTimersByTime(READ_DELAY_MS - 1));
    await flush();
    expect([model(), note()]).toEqual(['', []]);

    // At 300 ms, the inline spinner fades into the model chip slot while #note stays empty.
    act(() => void vi.advanceTimersByTime(1));
    await flush();
    expect([
      model(),
      root.querySelector('#composer [data-action="model-picker"] .mp-reading .codicon-modifier-spin') !== null,
      note(),
    ]).toEqual(['Reading harnesses and folders…', true, []]);

    releaseHarnesses();
    releaseFolders();
    await flush();
    expect([model(), root.querySelector('.mp-reading'), note(), button()?.disabled]).toEqual(['Sonnet 5', null, [], false]);
    page.close();
    vi.useRealTimers();
  });

  it('shows the Folder chip once the folders are read, while the harness list is slow, and keeps a folder picked meanwhile', async () => {
    const { page } = await open({ repos: [] });
    let releaseHarnesses!: () => void;

    answers[HARNESS_LIST.path] = { status: 200, body: HARNESSES_ANSWER, wait: new Promise<void>((resolve) => (releaseHarnesses = resolve)) };
    await click('[data-action="list-new-session"]');
    await flush();
    expect([chips(), button()?.disabled]).toEqual([['widgets'], true]);

    const other = PLACES.repos[1]!;

    await click('[data-action="new-folder"]');
    await click(`[data-action="new-folder-pick"][data-path="${other.folder}"]`);
    releaseHarnesses();
    await flush();
    expect([chips(), button()?.disabled]).toEqual([[other.name], false]);
    page.close();
  });

  it('keeps the Folder chip when the harness list fails, and says why', async () => {
    const { page } = await open({ repos: [] });

    answers[HARNESS_LIST.path] = { status: 503, body: { error: 'The server is restarting.' } };
    await click('[data-action="list-new-session"]');
    await flush();
    expect(chips()).toEqual(['widgets']);
    expect(note()[0]).toMatch(/^This computer did not list its harnesses/);
    page.close();
  });

  it('leaves the Folder chip out while the folders load when the header names no repository, rather than flash "Choose a folder"', async () => {
    const { page } = await open({ repos: [] });
    let releaseFolders!: () => void;

    answers['/page-folders'] = { status: 200, body: { ...PLACES, repos: [] }, wait: new Promise<void>((resolve) => (releaseFolders = resolve)) };
    await click('[data-action="list-new-session"]');
    expect(chips()).toEqual([]);

    releaseFolders();
    await flush();
    expect(chips()).toEqual(['gizmos']);
    page.close();
  });

  it("keys the model chip's read by project and environment, so a new project's read waits its own 300 ms", () => {
    const session = { projectOf: (form: NewSessionForm) => form.project, harnessOf: () => 'claude', addressOf: () => 'http://env-a', places: () => [{}], nameOf: () => 'This computer', setChoice: () => {} } as unknown as NewSessionApi;
    const form = (project: string) => ({ project, environment: null, folder: '', folderError: null, choice: {}, schedule: '', places: null, listed: null, browser: null, notice: null, failed: null }) as NewSessionForm;
    const key = (project: string) => newSessionModel(session, form(project), false)?.readingKey;

    expect(key('acme')).not.toBe(key('contoso'));
  });

  it('keeps its choices when a list is not read, with Retry', async () => {
    const { page, source } = await open();

    source.emit('list', { groups: [listGroup('progress', [])], header: header() });
    await flush();
    answers[HARNESS_LIST.path] = { status: 503, body: { error: 'The server is restarting.' } };
    await click('[data-action="list-new-session"]');
    expect([note()[0], button()?.disabled]).toEqual(['This computer did not list its harnesses: The server is restarting. Try again in a moment.', true]);
    answers[HARNESS_LIST.path] = { status: 200, body: HARNESSES_ANSWER };
    await click('[data-action="new-retry"]');
    expect([note(), chips()[0], button()?.disabled]).toEqual([[], 'widgets', false]);
    page.close();
  });
});
