import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import type { ShownModel } from '@volant/shared/models';
import { startPage } from '../main.js';
import { rendered } from './rendered.js';
import { FakeSource, listGroup, listRow, scope, serverAnswer } from './pageFixtures.js';
import { expectWorking } from './working.js';
import { LINK_KINDS } from './linkKinds.js';

const START = { id: 'start', label: 'Start', icon: 'play', group: 'main' as const, form: null };
const model = (id: string, patch: Partial<ShownModel> = {}): ShownModel => ({ harness: 'claude', id, label: id, coding: null, efforts: ['low', 'high'], speeds: [], isDefault: false, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest', ...patch });
/** The shown environment's harnesses: Claude with two models. */
const HARNESSES = { defaultHarness: 'claude', harnesses: [{ id: 'claude', label: 'Claude', icon: 'claude' }], models: {}, modelChoices: {}, modes: {}, lists: { claude: { providers: [], models: [model('opus-9', { label: 'Opus 9', isDefault: true }), model('sonnet-9', { label: 'Sonnet 9' })] } }, defaults: { claude: { harness: 'claude', model: { id: 'opus-9' }, effort: 'high' } } };
/** Work item 1's start draft: dev:build, triage's choice, or dev:fix, each with its prompt. */
const draftOf = (playbook: string | null) => ({ playbook: 'dev:build', playbooks: [{ name: 'dev:build', runAs: { harness: 'claude' } }, { name: 'dev:fix', runAs: { harness: 'claude', model: { id: 'sonnet-9' } } }], own: null, mode: null, prompt: playbook === 'dev:fix' ? 'Fix #1.\nSee the trace.' : 'Build #1.\nPlan first.' });

describe("a not-started work item's start draft", () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;
  /** Each `row-action` answer, which waits for the test when it is set. */
  let rowAnswers: Array<(answered: { status: number; body: unknown }) => void> | null;
  /** The harness list's modes: Claude's switch in the tests that set them. */
  let modes: Record<string, unknown>;
  /** What the start draft answers beside its playbooks, as a queued work item's pending choices. */
  let pending: Record<string, unknown>;
  /** The scope generation whose start draft reads are refused as stale, as after a reconnect's new select; null for none. */
  let staleGen: number | null;
  /** Holds each `start-draft` answer until it settles, when set. */
  let draftWait: Promise<void> | null;
  /** The permission modes Claude lists, in the tests that set them. */
  let permissions: { modes: string[]; default: string } | null;
  /** Why the environment does not offer Claude, in the tests that set it. */
  let claudeProblem: string | null;
  /** A playbook the start draft refuses, as one settings removed; null for none. */
  let refused: string | null;

  beforeEach(() => {
    draftWait = null;
    permissions = null;
    claudeProblem = null;
    refused = null;
    posts = [];
    rowAnswers = null;
    modes = {};
    pending = {};
    staleGen = null;
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#');
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.innerWidth = 1024;
  });

  const start = () => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      const body = init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>);

      posts.push({ url, body });

      const answered = url.endsWith('/row-action')
        ? rowAnswers === null
          ? { status: 200, body: { done: true } }
          : await new Promise<{ status: number; body: unknown }>((resolve) => rowAnswers!.push(resolve))
        : url.endsWith('/handoff-preview')
          ? { status: 200, body: { messages: 2, tokens: 40, targets: [{ id: 'codex gpt-9', harness: 'codex', harnessLabel: 'Codex', model: 'gpt-9', modelLabel: 'GPT-9', readTokens: 40, fits: true, text: 'About 40 tokens of messages; fits Codex.' }], chosen: 'codex gpt-9' } }
        : url.endsWith('/start-draft')
          ? (await draftWait, body['scopeGen'] === staleGen)
            ? { status: 409, body: { error: 'The page changed; try again.' } }
            : body['playbook'] === refused && refused !== null
            ? { status: 409, body: { error: `${refused} is not a playbook this work item can run.` } }
            : { status: 200, body: { ...draftOf((body['playbook'] as string | null) ?? null), ...pending } }
          : url.endsWith('/harnesses')
            ? { status: 200, body: { ...HARNESSES, modes, ...(permissions === null ? {} : { harnesses: HARNESSES.harnesses.map((one) => ({ ...one, permissions })) }), ...(claudeProblem === null ? {} : { harnesses: [], unavailable: { claude: claudeProblem } }) } }
            : { status: 200, body: serverAnswer(url, init) };

      return { status: answered.status, ok: answered.status === 200, json: async () => answered.body, text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, standalone: () => false });

    return { page, source: FakeSource.last! };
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
  const starts = () => posts.filter((one) => one.url.endsWith('/row-action')).map((one) => one.body);
  const button = () => root.querySelector<HTMLButtonElement>('#composer .send')!;
  /** Opens work item 1, not started, with `patch` on its row. */
  const open = async (source: FakeSource, patch: Parameters<typeof listRow>[1] = {}) => {
    source.emit('hello', { key: 'pk', groups: [listGroup('unstarted', [listRow(1, { title: 'Fix it', actions: [START], main: 'start', ...patch })])], scope, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await flush();
  };

  const playbook = async (name: string) => {
    await click('#composer [data-action="start-playbook"]');
    await click(`.start-choice-menu [data-value="${name}"]`);
  };
  /** Drops the start draft's fill from every kept draft, as a draft kept by an earlier build holds guidance alone. */
  const forgetFills = () => {
    const strip = (value: unknown): void => {
      if (value === null || typeof value !== 'object') return;
      delete (value as Record<string, unknown>)['filled'];
      Object.values(value).forEach(strip);
    };

    for (const key of Object.keys(localStorage)) {
      try {
        const value = JSON.parse(localStorage.getItem(key)!) as unknown;

        strip(value);
        localStorage.setItem(key, JSON.stringify(value));
      } catch {
        // Not JSON.
      }
    }
  };

  it("draws the New session screen with the playbook's whole prompt in the box, and starts it on Enter as shown", async () => {
    const { page, source } = start();

    await open(source);
    expect([root.querySelector('#panel .new-session-title')?.textContent, root.classList.contains('launch-open')]).toEqual(['Not started', true]);
    expect([box().value, box().placeholder, box().getAttribute('aria-label'), button().getAttribute('aria-label'), button().disabled]).toEqual(['Build #1.\nPlan first.', 'The prompt the session runs', 'Prompt', 'Start', false]);
    expect(root.querySelector('#composer .attach')!.hasAttribute('disabled')).toBe(true);
    // The Playbook chip is in the chips' row; no strip or note shows above the composer while nothing is wrong.
    expect(root.querySelector('#composer .draft-chips [data-action="start-playbook"]')?.textContent).toContain('dev:build');
    // The chip's name holds its value, and its tooltip is that value, without "Playbook:", so it shows only while the label is cut off.
    const chip = root.querySelector<HTMLElement>('#composer .draft-chips [data-action="start-playbook"]')!;

    expect([chip.getAttribute('aria-label'), chip.getAttribute('data-tip')]).toEqual(['Playbook: dev:build', 'dev:build']);
    expect([root.querySelector('#note .start-strip'), root.querySelector('#note .start-note')]).toEqual([null, null]);

    await enter();
    expect(starts()).toEqual([{ pageKey: 'pk', scopeGen: 3, opId: expect.any(String), workItemId: 1, id: 'start', prompt: 'Build #1.\nPlan first.' }]);
    page.close();
  });

  it('fills the prompt again on a reconnect while the box is untouched, and keeps a cleared box cleared', async () => {
    const { page, source } = start();
    const reconnect = async (key: string, gen: number) => {
      staleGen = gen - 1;
      source.emit('hello', { key, groups: [listGroup('unstarted', [listRow(1, { title: 'Fix it', actions: [START], main: 'start' })])], scope: null });
      await flush();
      const renewed = { ...scope, key, scopeGen: gen };
      source.emit('scope', { scope: renewed });
      source.emit('hello', { key, groups: [listGroup('unstarted', [listRow(1, { title: 'Fix it', actions: [START], main: 'start' })])], scope: renewed, sessions: [], items: [], more: false, state: null, artifacts: [] });
      await flush();
    };

    await open(source);
    const lists = posts.filter((one) => one.url.endsWith('/harnesses')).length;

    pending = { prompt: 'Build #1 anew.' };
    await reconnect('pk2', scope.scopeGen + 1);
    expect(posts.filter((one) => one.url.endsWith('/harnesses')).length).toBeGreaterThan(lists);
    expect(box().value).toBe('Build #1 anew.');

    await type('');
    pending = { prompt: 'Build #1 again.' };
    await reconnect('pk3', scope.scopeGen + 2);
    expect([box().value, button().disabled, root.querySelector('#note .start-note')?.textContent]).toEqual(['', true, 'The prompt is empty.']);
    page.close();
  });

  it("fills another playbook's prompt into an untouched box, sends its choice and model, and a refused start goes again as a new operation", async () => {
    const { page, source } = start();

    rowAnswers = [];
    await open(source);
    await playbook('dev:fix');
    // The playbook's Run as is what the start inherits now, and its prompt fills the box with no question.
    expect([root.querySelector('.dialog'), box().value]).toEqual([null, 'Fix #1.\nSee the trace.']);
    expect(root.querySelector('#composer [data-action="model-picker"]')?.textContent).toContain('Sonnet 9');
    await click('#composer [data-action="model-picker"]');
    // The test's page is phone-sized, so the selector opens as a sheet, which a pick leaves open and its × closes.
    await click('.mp-sheet .mp-row[data-model="opus-9"]');
    await click('.mp-sheet .dialog-close');
    await click('#composer .send');
    rowAnswers.shift()!({ status: 409, body: { error: 'The work item is not waiting for "Start".' } });
    await flush();

    const [first] = starts();

    expect(first).toMatchObject({ id: 'start', prompt: 'Fix #1.\nSee the trace.', choice: 'dev:fix', model: { harness: 'claude' } });
    expect(first).not.toHaveProperty('text');
    // Only the model picked goes, so a later Change start… to another playbook takes that playbook's effort.
    expect(Object.keys((first as { model: object }).model).sort()).toEqual(['harness', 'model']);
    expect(root.querySelector('#note .start-note')?.textContent).toBe('The work item is not waiting for "Start".');

    await enter();
    rowAnswers.shift()!({ status: 200, body: { done: true } });
    await flush();
    expect(starts()[1]!['opId']).not.toBe(first!['opId']);
    page.close();
  });

  it('asks before another playbook replaces an edited prompt: Keep keeps the edits and the playbook, Replace fills the new prompt', async () => {
    const { page, source } = start();

    await open(source);
    await type('Build #1 without a plan.');
    await playbook('dev:fix');
    expect([root.querySelector('.dialog-title')?.textContent, root.querySelector('.dialog p')?.textContent]).toEqual(['Replace the prompt?', 'Your changes will be replaced with dev:fix\'s prompt.']);
    await click('[data-action="start-replace-keep"]');
    expect([root.querySelector('.dialog'), box().value, root.querySelector('#composer [data-action="start-playbook"]')?.textContent]).toEqual([null, 'Build #1 without a plan.', expect.stringContaining('dev:build')]);

    await playbook('dev:fix');
    await click('[data-action="start-replace"]');
    expect([root.querySelector('.dialog'), box().value, root.querySelector('#composer [data-action="start-playbook"]')?.textContent]).toEqual([null, 'Fix #1.\nSee the trace.', expect.stringContaining('dev:fix')]);

    await type('Fix #1 without the trace.');
    await enter();
    expect(starts()).toEqual([expect.objectContaining({ id: 'start', choice: 'dev:fix', prompt: 'Fix #1 without the trace.' })]);
    page.close();
  });

  it('keeps an edited prompt with its playbook over a reload, and puts guidance kept from before after the prompt', async () => {
    const first = start();

    await open(first.source);
    await playbook('dev:fix');
    await type('Fix #1 my way.');
    first.page.close();

    const second = start();

    await open(second.source);
    expect([box().value, root.querySelector('#composer [data-action="start-playbook"]')?.textContent]).toEqual(['Fix #1 my way.', expect.stringContaining('dev:fix')]);
    await enter();
    expect(starts()).toEqual([expect.objectContaining({ choice: 'dev:fix', prompt: 'Fix #1 my way.' })]);
    second.page.close();

    // A draft an earlier build kept holds guidance alone, with no fill: it follows the prompt.
    const third = start();

    await open(third.source);
    await type('Mind the cache.');
    third.page.close();
    forgetFills();

    const fourth = start();

    await open(fourth.source);
    expect(box().value).toBe('Build #1.\nPlan first.\n\nMind the cache.');
    fourth.page.close();
  });

  it('keeps words typed before the prompt arrives after it, without taking the focus, and starts nothing before it', async () => {
    let release!: () => void;

    draftWait = new Promise<void>((resolve) => (release = resolve));
    const { page, source } = start();

    await open(source);
    expect([box().value, button().disabled]).toEqual(['', true]);
    await enter();
    expect(starts()).toEqual([]);
    await type('Mind the cache.');
    act(() => root.querySelector<HTMLElement>('#composer [data-action="start-playbook"], #composer [data-action="model-picker"]')!.focus());
    const focused = document.activeElement;

    release();
    await flush();
    expect([box().value, document.activeElement === focused]).toEqual(['Build #1.\nPlan first.\n\nMind the cache.', true]);
    page.close();
  });

  it('starts once from the header when pressed before the reads answer, with no second press', async () => {
    let release!: () => void;

    window.innerWidth = 1440;
    history.replaceState(null, '', '#w=1');
    draftWait = new Promise<void>((resolve) => (release = resolve));
    const { page, source } = start();

    await open(source);
    expect(root.querySelector('.row-main')?.textContent).toBe('Start');
    await click('.row-main');
    expect(starts()).toEqual([]);
    release();
    await flush();
    expect(starts()).toEqual([expect.objectContaining({ id: 'start', prompt: 'Build #1.\nPlan first.' })]);
    await flush();
    expect(starts()).toHaveLength(1);
    page.close();
  });

  it('shows the header Start as working while it waits for the reads and while its start is out', async () => {
    let release!: () => void;

    window.innerWidth = 1440;
    history.replaceState(null, '', '#w=1');
    draftWait = new Promise<void>((resolve) => (release = resolve));
    const { page, source } = start();

    await open(source);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      await expectWorking(root, '.row-main');
      rowAnswers = [];
      release();
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect([starts().length, root.querySelector('.row-main')?.getAttribute('aria-busy')]).toEqual([1, 'true']);
      rowAnswers!.shift()!({ status: 200, body: { done: true } });
      await vi.advanceTimersByTimeAsync(0);
      await rendered();
      expect(root.querySelector('.row-main[aria-busy]')).toBeNull();
    } finally {
      vi.useRealTimers();
      page.close();
    }
  });

  it("shows Start chosen from a phone's list in the toast, which covers the conversation, with why it did not start", async () => {
    window.innerWidth = 375;
    history.replaceState(null, '', '#w=1');
    const { page, source } = start();
    const card = () => { const one = root.querySelector('.toast'); return one === null ? null : [one.querySelector('.toast-text')!.textContent, /codicon-(loading|check|warning)/.exec(one.querySelector('.codicon')!.className)?.[1]]; };
    const press = async () => {
      act(() => void root.querySelector('.row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
      await rendered();
      await click('.row-menu [data-id="start"]');
      await vi.waitFor(() => expect(rowAnswers).toHaveLength(1));
    };

    await open(source);
    rowAnswers = [];
    history.replaceState(null, '', '#list');
    act(() => void window.dispatchEvent(new PopStateEvent('popstate')));
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);

    for (const [answer, ended] of [[{ status: 409, body: { error: 'No free slot.' } }, ['No free slot.', 'warning']], [{ status: 200, body: { done: true } }, [expect.stringMatching(/^Start · /), 'check']]] as const) {
      await press();
      expect(card()).toEqual([expect.stringMatching(/^Start · /), 'loading']);
      rowAnswers.shift()!(answer);
      await vi.waitFor(() => expect(card()).toEqual(ended));
      await flush();
      if (answer.status === 409) await click('[data-action="toast-dismiss"]');
    }

    page.close();
  });

  it("offers no second Start in a phone's list while the first waits for its reads, then sends it once with one card", async () => {
    let release!: () => void;

    window.innerWidth = 375;
    history.replaceState(null, '', '#w=1');
    draftWait = new Promise<void>((resolve) => (release = resolve));
    const { page, source } = start();
    const menu = async () => {
      act(() => void root.querySelector('.row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
      await rendered();
    };

    await open(source);
    history.replaceState(null, '', '#list');
    act(() => void window.dispatchEvent(new PopStateEvent('popstate')));
    await rendered();
    await menu();
    await click('.row-menu [data-id="start"]');
    await menu();
    expect(root.querySelector('.row-menu [data-id="start"]')).toBeNull();
    release();
    await vi.waitFor(() => expect([...root.querySelectorAll('.toast')].map((one) => [one.className, one.querySelector('.codicon-check') !== null])).toEqual([['toast toast-default', true]]));
    expect(starts()).toHaveLength(1);
    page.close();
  });

  it("shows no check for a Start from a phone's list that its work item dropped before it was sent", async () => {
    window.innerWidth = 375;
    history.replaceState(null, '', '#w=1');
    draftWait = new Promise<void>(() => {});
    const { page, source } = start();

    await open(source);
    history.replaceState(null, '', '#list');
    act(() => void window.dispatchEvent(new PopStateEvent('popstate')));
    await rendered();
    act(() => void root.querySelector('.row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
    await rendered();
    await click('.row-menu [data-id="start"]');
    expect(root.querySelector('.toast .codicon-loading')).not.toBeNull();
    // Another device marked it done.
    source.emit('list', { groups: [listGroup('done', [listRow(1, { title: 'Fix it', actions: [] })])] });
    await rendered();
    await flush();
    expect([starts(), root.querySelector('.toast')]).toEqual([[], null]);
    page.close();
  });

  it('sends the prompt a late answer fills, not the one kept before it, when Start was pressed before the answer', async () => {
    window.innerWidth = 1440;
    history.replaceState(null, '', '#w=1');
    const first = start();

    await open(first.source);
    first.page.close();

    let release!: () => void;

    // Settings changed the template since: the kept box holds the earlier prompt until the read answers.
    pending = { prompt: 'Build #1 anew.' };
    draftWait = new Promise<void>((resolve) => (release = resolve));
    const second = start();

    await open(second.source);
    await click('.row-main');
    expect(starts()).toEqual([]);
    release();
    await flush();
    expect(starts()).toEqual([expect.objectContaining({ prompt: 'Build #1 anew.' })]);
    second.page.close();
  });

  it("keeps the edits and the playbook chosen when a later read of a restored playbook fails", async () => {
    const first = start();

    await open(first.source);
    await playbook('dev:fix');
    await type('Fix #1 my way.');
    first.page.close();

    const second = start();

    await open(second.source);
    expect(root.querySelector('#composer [data-action="start-playbook"]')?.textContent).toContain('dev:fix');
    await playbook('dev:build');
    await click('[data-action="start-replace"]');
    await type('Build #1 my way.');
    refused = 'dev:fix';
    await playbook('dev:fix');
    await click('[data-action="start-replace"]');
    // The read fails: the chip stays dev:fix with why, and the edits stay in the box.
    expect([box().value, root.querySelector('#composer [data-action="start-playbook"]')?.textContent, button().disabled, root.querySelector('#note .start-note .session-note-text')?.textContent]).toEqual([
      'Build #1 my way.',
      expect.stringContaining('dev:fix'),
      true,
      'dev:fix is not a playbook this work item can run.',
    ]);
    second.page.close();
  });

  it("keeps a typed box through a confirmed Replace's read, and drops a later answer for an earlier playbook", async () => {
    let release!: () => void;
    const { page, source } = start();

    await open(source);
    await type('Build #1 my way.');
    draftWait = new Promise<void>((resolve) => (release = resolve));
    await playbook('dev:fix');
    await click('[data-action="start-replace"]');
    // Typing while dev:fix's prompt is read keeps what was typed; the answer takes the playbook, not the box.
    await type('Fix #1 my way.');
    release();
    await flush();
    expect([box().value, root.querySelector('#composer [data-action="start-playbook"]')?.textContent]).toEqual(['Fix #1 my way.', expect.stringContaining('dev:fix')]);
    await enter();
    expect(starts()).toEqual([expect.objectContaining({ choice: 'dev:fix', prompt: 'Fix #1 my way.' })]);
    page.close();
  });

  it("restores no playbook for an untouched draft over a reload, takes a draft an earlier build kept as an edited prompt, and gives way to triage's for a removed playbook", async () => {
    const first = start();

    await open(first.source);
    await playbook('dev:fix');
    first.page.close();

    const second = start();

    await open(second.source);
    expect([box().value, root.querySelector('#composer [data-action="start-playbook"]')?.textContent]).toEqual(['Build #1.\nPlan first.', expect.stringContaining('dev:build')]);
    // An earlier build's edited prompt: `edited` with the prompt it put in the box.
    await type('Build #1 tweaked.');
    second.page.close();
    for (const key of Object.keys(localStorage)) {
      localStorage.setItem(key, localStorage.getItem(key)!.replace(/"filled":\{[^}]*\}/, '"edited":true,"guidance":"","prompt":"Build #1.\\nPlan first."'));
    }

    const third = start();

    await open(third.source);
    expect(box().value).toBe('Build #1 tweaked.');
    await playbook('dev:fix');
    expect(root.querySelector('.dialog-title')?.textContent).toBe('Replace the prompt?');
    await click('[data-action="start-replace-keep"]');
    await playbook('dev:fix');
    await click('[data-action="start-replace"]');
    await type('Fix #1 tweaked.');
    third.page.close();

    // Settings removed dev:fix since: the chip gives way to triage's playbook and the edits stay.
    refused = 'dev:fix';
    const fourth = start();

    await open(fourth.source);
    expect([box().value, root.querySelector('#composer [data-action="start-playbook"]')?.textContent, button().disabled]).toEqual(['Fix #1 tweaked.', expect.stringContaining('dev:build'), false]);
    await enter();
    expect(starts().at(-1)).toEqual(expect.objectContaining({ prompt: 'Fix #1 tweaked.' }));
    expect(starts().at(-1)).not.toHaveProperty('choice');
    fourth.page.close();
  });

  it("shows a refused read of the prompt with Retry, and starts nothing until it reads", async () => {
    const { page, source } = start();

    staleGen = scope.scopeGen;
    await open(source);
    expect([button().disabled, root.querySelector('#note .start-note .session-note-text')?.textContent]).toEqual([true, 'The page changed; try again.']);
    staleGen = null;
    await click('#note [data-action="start-prompt-retry"]');
    expect([box().value, button().disabled, root.querySelector('#note .start-note')]).toEqual(['Build #1.\nPlan first.', false, null]);
    page.close();
  });

  it("keeps the mode shown through a change of playbook, Bypass included, and always sends the mode shown with Start", async () => {
    const { page, source } = start();

    permissions = { modes: ['acceptEdits', 'auto', 'bypassPermissions'], default: 'auto' };
    await open(source);
    await click('#composer [data-action="model-picker"]');
    await click('.mp-sheet [data-action="permission-menu"]');
    expect([...root.querySelectorAll('.mp-sheet [data-action="permission-mode"]')].map((one) => [one.textContent, one.getAttribute('aria-checked')])).toEqual([['Accept edits', 'false'], ['Auto', 'true'], ['Bypass permissions', 'false']]);
    await click('.mp-sheet [data-action="permission-mode"][data-mode="bypassPermissions"]');
    await click('.mp-sheet .dialog-close');
    await playbook('dev:fix');
    expect(root.querySelector('#composer [data-action="model-picker"] .mp-bypass')).not.toBeNull();
    await enter();
    expect(starts()[0]).toMatchObject({ choice: 'dev:fix', model: { permission: { mode: 'bypassPermissions' } } });
    page.close();

    // A start not picked in sends the harness's mode in Settings, which the chip shows.
    const other = start();

    await open(other.source);
    await enter();
    expect(starts()[1]).toMatchObject({ model: { permission: { harness: 'claude', mode: 'auto' } } });
    other.page.close();
  });

  it('takes no Start before the harness list and the start draft answer, so it always sends the mode it shows', async () => {
    let release: () => void = () => {};

    draftWait = new Promise((resolve) => (release = resolve));
    permissions = { modes: ['acceptEdits', 'auto', 'bypassPermissions'], default: 'bypassPermissions' };

    const { page, source } = start();

    await open(source);
    expect(button().disabled).toBe(true);
    await enter();
    expect(starts()).toEqual([]);
    release();
    await flush();
    expect(button().disabled).toBe(false);
    await enter();
    expect(starts()[0]).toMatchObject({ model: { permission: { harness: 'claude', mode: 'bypassPermissions' } } });
    page.close();
  });

  it("shows the start's model with no word of where it comes from, offers no Runs as, and sends an effort with Start but no mode", async () => {
    const { page, source } = start();

    modes = { claude: { default: 'terminal' } };
    await open(source);
    // The chip names the model and effort the start inherits, and the list leads with no line on where they come from.
    expect(root.querySelector('#composer [data-action="model-picker"]')?.textContent).toContain('Opus 9 · High');
    await click('#composer [data-action="model-picker"]');
    expect(root.querySelector('.mp-sheet .mp-lead')).toBeNull();
    expect(root.querySelector('.mp-sheet [data-action="model-reset"]')).toBeNull();
    expect(root.querySelector('.mp-sheet .mp-level[data-level="mode"]')).toBeNull();
    await click('.mp-sheet .mp-dots[aria-label="Effort"] [data-value="low"]');
    await click('.mp-sheet .dialog-close');
    await enter();
    expect(starts()).toEqual([{ pageKey: 'pk', scopeGen: 3, opId: expect.any(String), workItemId: 1, id: 'start', prompt: 'Build #1.\nPlan first.', model: { effort: 'low' } }]);
    page.close();
  });

  it('shows the one playbook there is to run as its name in the chips, with no chip', async () => {
    const { page, source } = start();

    pending = { playbooks: [{ name: 'dev:build', runAs: { harness: 'claude' } }] };
    await open(source);
    expect([root.querySelector('#composer .draft-chips .start-playbook-plain')?.textContent, root.querySelector('[data-action="start-playbook"]')]).toEqual(['dev:build', null]);
    page.close();
  });

  it("opens an ad-hoc work item's prompt from the list's Start, even while it shows, and hides the composer's Start while a start is on its way", async () => {
    const { page, source } = start();

    rowAnswers = [];
    await open(source, { playbook: 'ad-hoc', standIn: true, adhocPrompt: 'Write hello.txt' });
    act(() => void root.querySelector('#list .row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })));
    await flush();
    expect(root.querySelector('.row-menu [data-id="start"] .title')?.textContent).toBe('Start…');
    await click('.row-menu [data-id="start"]');
    expect(starts()).toEqual([]);

    await click('#composer .send');
    expect([starts().length, root.querySelector('#composer .send'), root.querySelector('#note .start-note')?.textContent, root.querySelector<HTMLButtonElement>('.row-main')?.disabled]).toEqual([1, null, 'Starting…', true]);
    rowAnswers.shift()!({ status: 200, body: { done: true } });
    await flush();
    page.close();
  });

  it("puts an ad-hoc work item's prompt in the box with no Playbook chip, and starts nothing while it is empty", async () => {
    const { page, source } = start();

    await open(source, { playbook: 'ad-hoc', standIn: true, adhocPrompt: 'Write hello.txt' });
    expect([box().value, root.querySelector('#note .start-strip'), root.querySelector('[data-action="start-playbook"], .start-playbook-plain')]).toEqual(['Write hello.txt', null, null]);
    await type('');
    await enter();
    expect([starts(), button().disabled, root.querySelector('#note .start-note')?.textContent]).toEqual([[], true, 'The prompt is empty.']);
    await type('Write bye.txt');
    await click('#composer .send');
    expect(starts()).toEqual([expect.objectContaining({ id: 'start', prompt: 'Write bye.txt' })]);
    page.close();
  });

  it("keeps an ad-hoc draft's model chip quiet while the start draft is read", async () => {
    let release!: () => void;

    draftWait = new Promise<void>((resolve) => (release = resolve));
    const { page, source } = start();
    const model = () => root.querySelector('#composer [data-action="model-picker"]')?.textContent ?? null;

    await open(source, { playbook: 'ad-hoc', standIn: true, adhocPrompt: 'Write hello.txt' });
    // The harness list is in, but the ad-hoc draft's model is not known until its start draft answers.
    expect(posts.some((one) => one.url.endsWith('/harnesses'))).toBe(true);
    expect(model()).not.toBe('Choose a model');
    release();
    await flush();
    expect(model()).not.toBe('Choose a model');
    page.close();
  });

  it("shows a changed draft that is out of view instead of starting it from the header, and starts an untouched one at once", async () => {
    window.innerWidth = 1440;
    history.replaceState(null, '', '#w=1');

    const { page, source } = start();

    await open(source);
    // Untouched, the header's Start starts it as shown.
    expect(root.querySelector('.row-main')?.textContent).toBe('Start');
    await type('Mind the cache.');
    await click('#detail .panel-max');
    expect([root.classList.contains('maximized'), root.classList.contains('launch-open')]).toEqual([true, false]);
    expect(root.querySelector('.row-main')?.textContent).toBe('Start…');
    await click('.row-main');
    expect(starts()).toEqual([]);
    expect(root.classList.contains('maximized')).toBe(false);

    // In view, the header's Start is the composer's.
    expect(root.querySelector('.row-main')?.textContent).toBe('Start');
    await click('button.actions');
    expect([...root.querySelectorAll('.actions-menu .menu-row .title')].map((one) => one.textContent).slice(0, 1)).toEqual(['Start']);
    await click('.actions-menu [data-id="start"]');
    expect(starts()).toEqual([expect.objectContaining({ id: 'start', prompt: 'Mind the cache.' })]);
    page.close();
  });

  /** Pastes an image into the composer's box; answers whether the page took it as a file. */
  const paste = async (): Promise<boolean> => {
    const event = new Event('paste', { bubbles: true, cancelable: true });

    Object.defineProperty(event, 'clipboardData', { value: { files: [new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'image.png', { type: 'image/png' })], types: ['Files'] } });
    act(() => void box().dispatchEvent(event));
    await flush();
    return event.defaultPrevented;
  };
  const attached = () => [...root.querySelectorAll('#composer .attachment-name')].map((one) => one.textContent);

  it('attaches a pasted image to a start in this environment and sends it with Start, once the environment says it saves files', async () => {
    const { page, source } = start();

    pending = { files: true };
    await open(source);
    expect(root.querySelector('#composer .attach')!.hasAttribute('disabled')).toBe(false);
    expect(await paste()).toBe(true);
    expect(attached()).toEqual(['image.png']);
    await vi.waitFor(() => expect(button().disabled).toBe(false));
    await enter();
    expect(starts()).toEqual([{ pageKey: 'pk', scopeGen: 3, opId: expect.any(String), workItemId: 1, id: 'start', prompt: 'Build #1.\nPlan first.', files: [{ name: 'image.png', base64: 'iVBORw==' }] }]);
    expect(attached()).toEqual([]);
    page.close();
  });

  it('holds Start while its files would not be saved, as after a read without `files`, and takes at most 10 files', async () => {
    const { page, source } = start();

    pending = { files: true };
    await open(source);
    await paste();
    pending = {};
    await playbook('dev:fix');
    await vi.waitFor(() => expect(box().value).toBe('Fix #1.\nSee the trace.'));
    expect([button().disabled, root.querySelector('#note .start-note')?.textContent, attached()]).toEqual([true, 'This environment\'s version of Volant Code cannot start work with attached files. Remove the files, or update Volant Code.', ['image.png']]);
    await click('#composer .attachment-remove');
    expect(button().disabled).toBe(false);

    pending = { files: true };
    await playbook('dev:build');
    for (let at = 0; at < 11; at++) await paste();
    expect(attached()).toHaveLength(10);
    expect(root.textContent).toContain('A message can have at most 10 files.');
    page.close();
  });

  it('takes no file from an environment that does not say it saves them', async () => {
    const { page, source } = start();

    await open(source);
    expect([root.querySelector('#composer .attach')!.hasAttribute('disabled'), await paste(), attached()]).toEqual([true, false, []]);
    page.close();
  });

  it("keeps a start's files while another work item shows, and its header Start then shows the composer instead of starting", async () => {
    window.innerWidth = 1440;
    history.replaceState(null, '', '#w=1');

    const { page, source } = start();
    const other = { ...scope, scopeGen: 4, workItemId: 2, title: 'Item 2', workItem: { ...scope.workItem, workItemId: 2, title: 'Item 2' } };

    pending = { files: true };
    source.emit('hello', { key: 'pk', groups: [listGroup('unstarted', [listRow(1, { title: 'Fix it', actions: [START], main: 'start' }), listRow(2, { actions: [START], main: 'start' })])], scope, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await flush();
    await paste();
    expect(attached()).toEqual(['image.png']);
    source.emit('scope', { scope: other });
    await flush();
    expect(attached()).toEqual([]);
    source.emit('scope', { scope: { ...scope, scopeGen: 5 } });
    await flush();
    expect(attached()).toEqual(['image.png']);

    // A file alone is a change: out of view, the header's Start shows the composer rather than start unseen.
    await click('#detail .panel-max');
    expect(root.querySelector('.row-main')?.textContent).toBe('Start…');
    await click('.row-main');
    expect(starts()).toEqual([]);
    page.close();
  });

  it('keeps Start off with the empty-prompt note while the box holds only files', async () => {
    const { page, source } = start();

    pending = { files: true };
    await open(source, { playbook: 'ad-hoc', standIn: true, adhocPrompt: 'Write hello.txt' });
    await type('');
    await paste();
    await enter();
    expect([starts(), button().disabled, root.querySelector('#note .start-note')?.textContent, attached()]).toEqual([[], true, 'The prompt is empty.', ['image.png']]);
    page.close();
  });

  it('takes no file in Change start…', async () => {
    const { page, source } = start();
    const CHANGE = { id: 'change-start', label: 'Change start…', icon: 'edit', group: 'work' as const, form: null };

    pending = { files: true, guidance: 'Be brief.' };
    source.emit('hello', { key: 'pk', groups: [listGroup('queued', [listRow(1, { title: 'Fix it', actions: [CHANGE] })])], scope, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await flush();
    await click('.conversation-head .actions, [data-action="actions"]');
    await click('.actions-menu [data-id="change-start"]');
    expect([root.querySelector('#composer .attach')!.hasAttribute('disabled'), await paste(), attached()]).toEqual([true, false, []]);
    page.close();
  });

  it("opens Change start… on a queued work item seeded with its pending choices, and saves every choice whole, a cleared guidance among them; a refusal stays with why", async () => {
    const { page, source } = start();
    const CHANGE = { id: 'change-start', label: 'Change start…', icon: 'edit', group: 'work' as const, form: null };

    rowAnswers = [];
    pending = { guidance: 'Be brief.', startChoice: { harness: 'claude', model: { id: 'sonnet-9' } }, mode: null };
    source.emit('hello', { key: 'pk', groups: [listGroup('queued', [listRow(1, { title: 'Fix it', actions: [CHANGE], issue: { tone: 'attention', text: 'Queued: Claude is signed out.' } })])], scope, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await flush();
    await click('.conversation-head .actions, [data-action="actions"]');
    await click('.actions-menu [data-id="change-start"]');
    // Seeded from the work item: its guidance in the box, its model in the composer's chip; no Environment chip.
    expect([box().value, box().placeholder, button().textContent, root.querySelector('#composer .composer-controls [data-action="model-picker"]')?.textContent, root.querySelector('#composer [data-action="start-environment"]')]).toEqual([
      'Be brief.',
      'Guidance for the session (optional)',
      'Save',
      expect.stringContaining('Sonnet 9'),
      null,
    ]);
    // The note says why it waits, and the prompt it runs shows above the composer, read-only, as Save keeps guidance alone; the chips' row
    // holds the Playbook chip and Cancel.
    expect(root.querySelector('#note .start-note .session-note-text')?.textContent).toBe('Queued: Claude is signed out.');
    expect([...root.querySelectorAll('#note .start-strip button')].map((one) => one.getAttribute('data-action'))).toEqual(['start-prompt-toggle']);
    expect([...root.querySelectorAll('#composer .draft-choices button')].map((one) => one.getAttribute('data-action'))).toEqual(['start-playbook', 'draft-cancel']);
    await playbook('dev:fix');
    expect(root.querySelector('.dialog')).toBeNull();
    await type('');
    await click('#composer .send');
    expect(starts()).toEqual([{ pageKey: 'pk', scopeGen: 3, opId: expect.any(String), workItemId: 1, id: 'change-start', choice: 'dev:fix', text: '', model: { harness: 'claude', model: { id: 'sonnet-9' } }, mode: null }]);
    // The scheduler started it first: the draft stays with why.
    act(() => rowAnswers!.shift()!({ status: 409, body: { error: 'Volant Code started the work before your change, so the session does not use your change.' } }));
    await flush();
    expect(root.querySelector('#note .start-note .session-note-text')?.textContent).toBe('Queued: Claude is signed out. Volant Code started the work before your change, so the session does not use your change.');
    await click('#composer [data-action="draft-cancel"]');
    expect([root.querySelector('#note .start-note'), button().textContent]).toEqual([null, expect.not.stringContaining('Save')]);
    page.close();
  });

  it('says what an unavailable harness means: Start queues the work item, a queued one stays queued, and a harness the operator named refuses', async () => {
    const CHANGE = { id: 'change-start', label: 'Change start…', icon: 'edit', group: 'work' as const, form: null };
    const note = () => [root.querySelector('#note .start-note .session-note-text')?.textContent, button().disabled];
    const changeStart = async (source: FakeSource) => {
      source.emit('hello', { key: 'pk', groups: [listGroup('queued', [listRow(1, { title: 'Fix it', actions: [CHANGE] })])], scope, sessions: [], items: [], more: false, state: null, artifacts: [] });
      await flush();
      await click('.conversation-head .actions, [data-action="actions"]');
      await click('.actions-menu [data-id="change-start"]');
    };

    claudeProblem = 'Claude is off in Settings.';

    const starting = start();

    await open(starting.source);
    expect(note()).toEqual(['Claude is off in Settings. If you press "Start", the work item will stay queued until the harness is ready.', false]);
    starting.page.close();

    pending = { guidance: null, startChoice: null, mode: null };

    const queued = start();

    await changeStart(queued.source);
    expect(note()[0]).toBe('Claude is off in Settings. The work item will stay queued until the harness is ready.');
    queued.page.close();

    pending = { guidance: null, startChoice: { harness: 'claude', model: { id: 'sonnet-9' } }, mode: null };

    const named = start();

    await changeStart(named.source);
    expect(note()).toEqual(['The selected harness is not available on this environment: Claude is off in Settings.', true]);
    named.page.close();
  });
});
