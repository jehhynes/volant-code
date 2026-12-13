import { describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import type { ShownModel } from '@volant/shared/models';
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import { HARNESS_LIST } from '@volant/shared/routes/newSessionRoutes';
import { FOLDER_CHECK_MS, harnessChoice, OTHER_MODEL } from '../newSession.js';
import { sentModel } from '../modelSelect.js';
import { rendered } from '../../test/rendered.js';
import { HARNESSES } from '../../test/pageFixtures.js';
import { answers, FakeSource, header, listGroup, listRow, posts, root, start } from './listHeaderFixtures.js';

const shown = (id: string, patch: Partial<ShownModel> = {}): ShownModel => ({ harness: 'claude', id, label: id, coding: null, efforts: [], speeds: [], isDefault: false, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest', ...patch });

describe("the draft's Model list as sent", () => {
  const list = [shown('opus', { family: 'opus', alias: true, shown: false, rule: 'alias' }), shown('claude-opus-5-5', { family: 'opus' }), shown('claude-opus-5-1', { family: 'opus', shown: false, rule: 'older' }), shown('custom')];

  it("follows the family of a choice that is its family's newest, and sends any other as its ID alone", () => {
    expect(sentModel('claude-opus-5-5', 'claude-opus-5-5', list)).toEqual({ model: 'claude-opus-5-5', modelRef: { follow: 'opus' } });
    expect(sentModel('claude-opus-5-1', 'claude-opus-5-1', list)).toEqual({ model: 'claude-opus-5-1' });
    // An alias, which an earlier build's list offers, follows its family; a model with no family, a typed name, Default, and a harness with no list send the ID alone.
    expect(sentModel('opus', 'opus', list)).toEqual({ model: 'opus', modelRef: { follow: 'opus' } });
    expect(sentModel('custom', 'custom', list)).toEqual({ model: 'custom' });
    expect(sentModel('claude-opus-5-5', OTHER_MODEL, list)).toEqual({ model: 'claude-opus-5-5' });
    expect(sentModel(null, '', list)).toEqual({ model: null });
    expect(sentModel('claude-opus-5-5', 'claude-opus-5-5', undefined)).toEqual({ model: 'claude-opus-5-5' });
  });
});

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
  const draftRow = () => root.querySelector('.draft-row');
  const chips = () => [...root.querySelectorAll('#composer .composer-controls .start-chip, #composer .composer-controls [data-action="model-picker"]')].map((one) => one.textContent);
  /** Starts the page with work item 1 in the list, and its header with `patch`. */
  const open = async (patch: Partial<PageHeader> = {}): Promise<{ page: ReturnType<typeof start>['page']; source: FakeSource }> => {
    window.innerWidth = 1440;
    answers[HARNESS_LIST.path] = { status: 200, body: HARNESSES_ANSWER };
    answers['/page-folders'] = { status: 200, body: PLACES };
    answers['/page-new-session'] = { status: 200, body: { workItemId: 11, folder: 'D:/git/widgets', run: 'now' } };

    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1)])], header: header(patch), scope: null });
    await flush();
    return { page, source };
  };

  it('opens from + in the conversation\'s place with its row, on the first repository, and starts from the button, not from Enter, with an empty box', async () => {
    const { page } = await open();

    await click('[data-action="list-new-session"]');
    expect(root.querySelector('.new-session-head .title')?.textContent).toBe('New session');
    expect(note()).toEqual(['New session. Kept on this device until you send it or cancel it.']);
    expect([draftRow()?.textContent, draftRow()?.classList.contains('selected')]).toEqual(['New sessionwidgetsDraft', true]);
    expect(chips()).toEqual(['This computer', 'widgets', 'Default: Sonnet 5', 'Interactive']);
    // One environment: its chip names it and does not open.
    expect(root.querySelector('#composer [data-action="new-environment"]')?.getAttribute('title')).toBe('Runs in This computer, the only environment of this project the page reaches.');
    expect([box().placeholder, button()?.textContent, button()?.disabled]).toEqual(['First message…', 'Start', false]);

    await enter();
    expect(sent('page-new-session')).toEqual([]);
    await click('#composer .send');
    expect(sent('page-new-session')).toEqual([{ pageKey: 'pk', opId: expect.any(String), folder: 'D:/git/widgets', harness: 'claude', model: null, run: 'now' }]);
    // The work item it made opens in its place, and the draft and its row go.
    expect(sent('select').at(-1)?.['workItemId']).toBe(11);
    expect([draftRow(), root.querySelector('.new-session-head'), localStorage.getItem('volant.composerDrafts')]).toEqual([null, null, '{}']);
    // The next draft starts at the defaults again.
    await click('[data-action="list-new-session"]');
    expect(chips()[1]).toBe('widgets');
    page.close();
  });

  it('runs a message as Run as chose it, Queue and Wait for me needing one, and sends the model chosen', async () => {
    const { page } = await open();

    await click('[data-action="list-new-session"]');
    await click('#composer [data-action="new-run-as"]');
    expect([...root.querySelectorAll('.start-choice-menu .menu-row')].map((one) => [one.textContent, one.hasAttribute('disabled')])).toEqual([
      ['Interactivestarts now', false],
      ['QueueNeeds a first message', true],
      ['Wait for meNeeds a first message', true],
    ]);
    await click('#composer [data-action="new-run-as"]');
    await type('Write the migration note.');
    await click('#composer [data-action="new-run-as"]');
    await click('.start-choice-menu [data-value="queue"]');
    expect(button()?.textContent).toBe('Queue');
    // Emptied, the box runs interactively, and says so.
    await type(' ');
    expect([button()?.textContent, chips().at(-1)]).toEqual(['Start', 'Interactive']);
    await type('Write the migration note.');
    expect([button()?.textContent, chips().at(-1)]).toEqual(['Queue', 'Queue']);
    await click('#composer [data-action="model-picker"]');
    await click('.mp-row[data-model="claude-opus-5-5"]');
    await enter();
    expect(sent('page-new-session')).toEqual([{ pageKey: 'pk', opId: expect.any(String), folder: 'D:/git/widgets', harness: 'claude', model: 'claude-opus-5-5', modelRef: { follow: 'opus' }, prompt: 'Write the migration note.', run: 'queue' }]);
    page.close();
  });

  it('keeps its text on the device and its choices in the page: a work item opened keeps both, a reload only the text', async () => {
    const first = await open();

    await click('[data-action="list-new-session"]');
    await click('#composer [data-action="new-folder"]');
    await click('[data-action="new-folder-pick"][data-path="D:/git/support"]');
    await type('Look at the logs.');
    // A work item chosen ends the draft's place; its row stays, and leads back to its text and folder.
    await click('.row[data-work-item="1"]');
    expect([root.querySelector('.new-session-head'), draftRow()?.classList.contains('selected')]).toEqual([null, false]);
    await click('.draft-row');
    expect([box().value, chips()[1]]).toEqual(['Look at the logs.', 'support']);
    // Nothing but the text is on the device.
    expect(JSON.stringify(JSON.parse(localStorage.getItem('volant.composerDrafts')!))).not.toContain('support');
    first.page.close();

    const second = await open();

    expect(draftRow()?.textContent).toBe('New sessionDefault folderDraft');
    await click('.draft-row');
    expect([box().value, chips()[1]]).toEqual(['Look at the logs.', 'widgets']);
    // Its message counts at once: Cancel asks first.
    await click('[data-action="new-cancel"]');
    expect(note()).toEqual(['Discard this draft and its message?']);
    second.page.close();
  });

  it('asks before Cancel drops a draft with a message, and drops one without at once', async () => {
    const { page } = await open();

    await click('[data-action="list-new-session"]');
    await type('Keep this?');
    await click('[data-action="new-cancel"]');
    expect(note()).toEqual(['Discard this draft and its message?']);
    await click('[data-action="new-keep"]');
    expect(box().value).toBe('Keep this?');
    await click('[data-action="new-cancel"]');
    await click('[data-action="new-discard"]');
    expect([draftRow(), root.querySelector('.new-session-head')]).toEqual([null, null]);

    await click('[data-action="list-new-session"]');
    expect(box().value).toBe('');
    await click('[data-action="new-cancel"]');
    expect(draftRow()).toBeNull();
    page.close();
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
    expect([chips()[1], note()[1], button()?.disabled]).toEqual(['nowhere', 'D:/nowhere does not exist.', true]);

    answers['/page-folders'] = { status: 200, body: { path: 'D:/git/tools', parent: 'D:/git', folders: [], more: false } };
    await click('#composer [data-action="new-folder"]');
    await click('[data-action="new-folder-browse"]');
    // A folder the server refused opens the browser at its starting places.
    expect(root.querySelector('#list-dialog .dialog-title')?.textContent).toBe('Choose a folder');
    await click('[data-action="list-browse-open"][data-path="D:/git/support"]');
    await click('[data-action="list-browse-use"]');
    act(() => void vi.advanceTimersByTime(FOLDER_CHECK_MS));
    await flush();
    expect([root.querySelector('#list-dialog .dialog'), chips()[1], note(), button()?.disabled]).toEqual([null, 'tools', ['New session. Kept on this device until you send it or cancel it.'], false]);
    page.close();
  });

  it("runs a schedule from Run as at the managing environment, the box off and its message kept, and says when the schedule is gone", async () => {
    const { page, source } = await open({ schedules: [{ name: 'nightly', playbook: 'dev:sweep' }] });

    answers['/page-adhoc'] = { status: 200, body: { done: true, workItemId: 21 } };
    await click('[data-action="list-new-session"]');
    await type('Kept for later.');
    await click('#composer [data-action="new-run-as"]');
    await click('.start-choice-menu [data-value="schedule:nightly"]');
    expect([chips(), box().value, box().disabled, box().placeholder, button()?.textContent]).toEqual([['Run nightly now'], '', true, 'The schedule runs its own prompt.', 'Run']);
    expect(note()[0]).toBe('Runs nightly in This computer, the managing environment, with its own playbook and folder. Your message is kept.');
    await click('#composer [data-action="new-run-as"]');
    await click('.start-choice-menu [data-value="now"]');
    expect(box().value).toBe('Kept for later.');
    await click('#composer [data-action="new-run-as"]');
    await click('.start-choice-menu [data-value="schedule:nightly"]');

    // The schedule goes from settings.json: nothing runs, and the note says why.
    source.emit('list', { groups: [listGroup('progress', [listRow(1)])], header: header({ schedules: [] }) });
    await flush();
    expect([button()?.disabled, note()[1]]).toEqual([true, 'The schedule nightly is no longer in settings.json. Choose another Run as.']);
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
    expect([note()[1], box().value]).toEqual(['The folder is not a git repository.', 'Go.']);

    // A sign-in the server refused made nothing either.
    answers['/page-new-session'] = { status: 401, body: { error: 'Signed out.' } };
    await enter();
    expect([note()[1], box().readOnly]).toEqual(['This device is signed out.', false]);

    answers['/page-new-session'] = { status: 200, body: { workItemId: 'eleven', folder: 'D:/git/widgets', run: 'now' } };
    await enter();
    const [first, second, third] = sent('page-new-session');

    expect([second!['opId'] === first!['opId'], third!['opId'] === second!['opId']]).toEqual([false, false]);
    expect([note()[0], button(), sent('select')]).toEqual(['That did not work. Try again. It may have been made; the list shows whether it was.', null, []]);
    await enter();
    expect(sent('page-new-session')).toHaveLength(3);
    // Cancel asks first, as the message may not have been made.
    await click('[data-action="new-cancel"]');
    await click('[data-action="new-keep"]');
    expect(box().value).toBe('Go.');
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/page-new-session answered in another form: workItemId: /));
    page.close();
  });

  it("offers Runs as in the model chip for a harness whose sessions switch, and sends a mode only when another is chosen", async () => {
    const { page } = await open();
    const runsAs = () => root.querySelector('.mp-runs-as')?.getAttribute('data-runs-as') ?? null;

    answers[HARNESS_LIST.path] = { status: 200, body: { ...HARNESSES_ANSWER, modes: { claude: { default: 'terminal' }, codex: null } } };
    await click('[data-action="list-new-session"]');
    await click('#composer [data-action="model-picker"]');
    expect(runsAs()).toBe('terminal');
    await click('.mp-runs-as [data-value="structured"]');
    await click('#composer [data-action="model-picker"]');
    await click('#composer .send');
    expect(sent('page-new-session')[0]).toMatchObject({ harness: 'claude', mode: 'structured' });
    page.close();
  });

  it('keeps its row in a project with no work items, and keeps its choices when a list is not read, with Retry', async () => {
    const { page, source } = await open();

    source.emit('list', { groups: [listGroup('progress', [])], header: header() });
    await flush();
    answers[HARNESS_LIST.path] = { status: 503, body: { error: 'The server is restarting.' } };
    await click('[data-action="list-new-session"]');
    expect([draftRow()?.textContent, note()[1], button()?.disabled]).toEqual(['New sessionDefault folderDraft', 'This computer did not list its harnesses: The server is restarting. Try again in a moment.', true]);
    answers[HARNESS_LIST.path] = { status: 200, body: HARNESSES_ANSWER };
    await click('[data-action="new-retry"]');
    expect([note(), chips()[1], button()?.disabled]).toEqual([['New session. Kept on this device until you send it or cancel it.'], 'widgets', false]);
    page.close();
  });
});
