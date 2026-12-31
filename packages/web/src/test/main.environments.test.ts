import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { PROTOCOL } from '@volant/shared/routes/pageRoutes';
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import { FIRST_GRACE_MS, GRACE_MS } from '../connection/connection.js';
import { startPage } from '../main.js';
import { rendered } from './rendered.js';
import { extensionHost, FakeSource, listGroup, listRow, message, questionsOf, reply, scope, serverAnswer, session } from './pageFixtures.js';
import { LINK_KINDS } from './linkKinds.js';

/** Another environment this device added, with the ID it paired with. */
const LAPTOP = 'https://laptop.example.ts.net';

/** Each stream the page opens, by its URL. */
class Streams extends FakeSource {
  static all: Streams[] = [];

  constructor(url: string) {
    super(url);
    Streams.all.push(this);
  }
}

const header = (project: string): PageHeader => ({ notices: [], sources: [], repos: [], autoStart: true, harnesses: [], project: { key: project, name: project === 'acme' ? 'ACME' : 'Home lab', managedBy: null } });

/** The page's own environment as the page names it. */
const OWN_NAME = 'This computer';

/** The page's width before a test widens it. */
const WIDTH = window.innerWidth;

describe('a page that reaches two environments', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;

  beforeEach(() => {
    posts = [];
    Streams.all = [];
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    localStorage.setItem('volant.environments', JSON.stringify([{ address: LAPTOP, id: 'env-b' }]));
    history.replaceState(null, '', '#');
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    answer = () => undefined;
    window.innerWidth = WIDTH;
  });

  /** A test's own answer to a request, as a slow or refused one; undefined leaves it to the fixtures. */
  let answer: (url: string) => Promise<{ status: number; body: unknown }> | undefined = () => undefined;
  const start = async (deps: Partial<Parameters<typeof startPage>[1]> = {}) => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      const own = answer(url);

      if (own !== undefined) {
        const { status, body } = await own;

        return { status, ok: status === 200, json: async () => body, text: async () => '' } as unknown as Response;
      }

      // The laptop answers its handshake with the ID it paired with and this build's protocol.
      const body = url === `${LAPTOP}/page/ping` ? { build: '', signedIn: true, environment: 'env-b', protocol: PROTOCOL } : serverAnswer(url, init);

      return { status: 200, ok: true, json: async () => body, text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: Streams as unknown as typeof EventSource, now: () => 10_000, standalone: () => false, ...deps });

    await vi.waitFor(() => expect(Streams.all.map((one) => one.url)).toEqual(['/v1/conversation/events?page=1', `${LAPTOP}/v1/conversation/events?page=1`]));

    const [own, laptop] = Streams.all as [Streams, Streams];

    return { page, own, laptop };
  };
  /** Each environment's first `hello`: the same page key and the same work item ID, so only the environment tells them apart. */
  const hellos = async (own: Streams, laptop: Streams, projects: { own: string; laptop: string } = { own: 'acme', laptop: 'acme' }) => {
    act(() => own.emit('hello', { key: 'k', environment: 'env-a', groups: [listGroup('progress', [listRow(1, { title: 'Desktop work', order: [5] })])], header: header(projects.own), scope: null }));
    act(() => laptop.emit('hello', { key: 'k', environment: 'env-b', groups: [listGroup('progress', [listRow(1, { title: 'Laptop work', order: [3] })])], header: header(projects.laptop), scope: null }));
    await rendered();
  };
  const click = async (selector: string) => {
    act(() => root.querySelector<HTMLElement>(selector)!.click());
    await rendered();
  };
  const posted = (path: string) => posts.filter((one) => one.url.endsWith(path)).map((one) => one.url);
  /** An environment shows its work item: its `scope`, then its `hello` with the conversation. */
  const shows = async (stream: Streams, title: string, sessions = [session()]) => {
    const shown = { ...scope, title, workItem: { ...scope.workItem, title } };

    act(() => stream.emit('scope', { scope: shown }));
    act(() => stream.emit('hello', { key: 'k', scope: shown, sessions, items: [], more: false, state: null, artifacts: [] }));
    await rendered();
  };

  it("merges both environments' rows by their order, keeps equal IDs apart, and opens each in its own environment", async () => {
    const { page, own, laptop } = await start();

    await hellos(own, laptop);
    expect([...root.querySelectorAll('#list .row')].map((row) => [row.getAttribute('data-row'), row.querySelector('.row-title')?.textContent])).toEqual([
      ['item:env-b/1', 'Laptop work'],
      ['item:1', 'Desktop work'],
    ]);

    await click('#list .row[data-row="item:env-b/1"]');
    // The select goes to the laptop only, which shows the work item on this page's stream there.
    expect(posted('/select')).toEqual([`${LAPTOP}/v1/conversation/select`]);
    expect(location.hash).toBe('#w=1&e=env-b');

    // The page's own environment's events change nothing of the work item shown.
    act(() => own.emit('scope', { scope: { ...scope, title: 'Desktop work' } }));
    await shows(laptop, 'Laptop work');
    expect([...root.querySelectorAll('#list .row.selected')].map((row) => row.getAttribute('data-row'))).toEqual(['item:env-b/1']);

    await click('#list .row[data-row="item:1"]');
    expect(posted('/select')).toEqual([`${LAPTOP}/v1/conversation/select`, '/v1/conversation/select']);
    expect(location.hash).toBe('#w=1');
    page.close();
  });

  /** The composer's chip that says where a reply goes: its icon and its labels; null with none. */
  const place = (): [string | null, string[]] | null => {
    const chip = root.querySelector('#composer .place-chip');

    return chip === null ? null : [chip.querySelector('.machine-icon')?.getAttribute('data-icon') ?? null, [...chip.querySelectorAll('.place-label > span')].map((one) => one.textContent ?? '')];
  };

  it("names the shown work item's environment in the composer, with its icon, and follows the work item shown", async () => {
    const { page, own, laptop } = await start();

    await hellos(own, laptop);
    act(() => own.emit('hello', { key: 'k', icon: 'windows' }));
    act(() => laptop.emit('hello', { key: 'k', icon: 'laptop' }));
    // No work item shown, so no chip.
    expect(place()).toBeNull();

    await click('#list .row[data-row="item:env-b/1"]');
    await shows(laptop, 'Laptop work');
    // One project, so the chip names the environment alone; these rows name no project, as an older server's.
    expect(place()).toEqual(['laptop', ['laptop']]);

    await click('#list .row[data-row="item:1"]');
    await shows(own, 'Desktop work');
    expect(place()).toEqual(['windows', [OWN_NAME]]);
    page.close();
  });

  it("keeps each environment's draft for its own work item of the same ID", async () => {
    const { page, own, laptop } = await start();
    const box = () => root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    const type = async (text: string) => {
      act(() => {
        box().value = text;
        box().dispatchEvent(new Event('input'));
      });
      await rendered();
    };

    await hellos(own, laptop);
    await click('#list .row[data-row="item:1"]');
    await shows(own, 'Desktop work');
    await type('For the desktop');

    await click('#list .row[data-row="item:env-b/1"]');
    await shows(laptop, 'Laptop work');
    expect(box().value).toBe('');
    await type('For the laptop');

    await click('#list .row[data-row="item:1"]');
    await shows(own, 'Desktop work');
    expect(box().value).toBe('For the desktop');
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)).toEqual({ 'env-a/1': 'For the desktop', 'env-b/1': 'For the laptop' });
    page.close();
  });

  it("opens another environment's work item at once, and asks for it there only once a card's text has reached the environment it was typed in", async () => {
    const { page, own, laptop } = await start();
    const shown = { ...scope, title: 'Desktop work', workItem: { ...scope.workItem, title: 'Desktop work' } };
    const items = [reply('r1', 2, { opening: '1. Port? {#port}\n   - A) 1\n   - B) 2' })];
    let release = (): void => {};

    await hellos(own, laptop);
    await click('#list .row[data-row="item:1"]');
    act(() => own.emit('scope', { scope: shown }));
    act(() => own.emit('hello', { key: 'k', scope: shown, sessions: [session()], items, questions: questionsOf(items), more: false, state: null, artifacts: [] }));
    await rendered();
    answer = (url) => (url.endsWith('/card-draft') ? new Promise((resolve) => (release = () => resolve({ status: 200, body: { done: true } }))) : undefined);

    const field = root.querySelector<HTMLTextAreaElement>('textarea.qc-comment')!;

    field.value = 'For the desktop';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    posts = [];
    await click('#list .row[data-row="item:env-b/1"]');
    expect(root.querySelector('.header .title')?.textContent).toBe('Laptop work');
    expect([posted('/card-draft'), posted('/select')]).toEqual([['/v1/conversation/card-draft'], []]);
    release();
    await vi.waitFor(() => expect(posted('/select')).toEqual([`${LAPTOP}/v1/conversation/select`]));
    page.close();
  });

  it("announces another environment's needs-you alert of the project the page shows and opens it there, and none of another project", async () => {
    localStorage.setItem('volant.projects', JSON.stringify(['acme']));

    const { page, own, laptop } = await start();

    await hellos(own, laptop, { own: 'acme', laptop: 'home' });
    // The page shows its own environment's project; the laptop's rows wait under the other, and so do its alerts.
    expect([...root.querySelectorAll('#list .row')].map((row) => row.getAttribute('data-row'))).toEqual(['item:1']);
    act(() => laptop.emit('needs', { items: [{ workItemId: 1, message: 'Volant Code: Home work needs you' }] }));
    await rendered();
    expect(root.querySelector('.toast.toast-default .toast-action')).toBeNull();

    await hellos(own, laptop);
    act(() => laptop.emit('needs', { items: [{ workItemId: 1, message: 'Volant Code: Laptop work needs you' }] }));
    await rendered();
    expect(root.querySelector('.toast.toast-default .toast-text')?.textContent).toBe('Laptop work needs you');

    await click('.toast.toast-default [data-action="toast-action"]');
    expect(posted('/select')).toEqual([`${LAPTOP}/v1/conversation/select`]);

    // The laptop's work item 1 shows: its own alert is skipped, but the page's own work item 1 is another work item and still alerts.
    await shows(laptop, 'Laptop work');
    act(() => laptop.emit('needs', { items: [{ workItemId: 1, message: 'Volant Code: Laptop work needs you again' }] }));
    await rendered();
    expect(root.querySelector('.toast:not(.leaving) .toast-text')).toBeNull();
    act(() => own.emit('needs', { items: [{ workItemId: 1, message: 'Volant Code: Desk work needs you' }] }));
    await rendered();
    expect(root.querySelector('.toast:not(.leaving) .toast-text')?.textContent).toBe('Desk work needs you');
    page.close();
  });

  it("puts a message an environment took and then did not send back in its own work item's draft there, after the page left for another", async () => {
    const { page, own, laptop } = await start();
    const box = () => root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;

    await hellos(own, laptop);
    await click('#list .row[data-row="item:1"]');
    await shows(own, 'Desktop work');
    act(() => {
      box().value = 'Desktop words';
      box().dispatchEvent(new Event('input'));
    });
    await rendered();
    await click('[aria-label="Send"]');
    await vi.waitFor(() => expect(posted('/send')).toEqual(['/v1/conversation/send']));
    await vi.waitFor(() => expect(box().value).toBe(''));

    await click('#list .row[data-row="item:env-b/1"]');
    await shows(laptop, 'Laptop work');
    // The desktop's server took it, then could not type it: without `giveBack`, as for a message this page sent.
    act(() => own.emit('message', { message: { ...message('m1', 9, { text: 'Desktop words', delivery: 'not-sent', workItemId: 1 }) } }));
    await rendered();
    expect(box().value).toBe('');
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)).toEqual({ 'env-a/1': 'Desktop words' });
    page.close();
  });

  describe('starting a ticket of the managing environment in another', () => {
    /** The triage the page fixture's start draft answers. */
    const TRIAGE = { playbook: 'dev:build', context: 'The cache is stale.', immediacy: null, severity: null, focus: null, links: [] };
    const URL7 = 'https://github.com/acme/app/issues/7';
    /** Each environment's header: this computer (env-a) manages ACME, and each looks up the board's tickets. */
    const managed = (managedBy: string | null): PageHeader => ({ ...header('acme'), sources: [{ kind: 'github', enabled: true, title: 'GitHub', sources: [{ name: 'board', enabled: true, lookup: true }] }], project: { key: 'acme', name: 'ACME', managedBy } });
    /** This computer's work item 1, waiting for Start, of ticket #7 last worked on the laptop. */
    const waiting = listRow(1, { title: 'Fix the cache', ref: '#7', url: URL7, actions: [{ id: 'start', label: 'Start', icon: 'play', group: 'main', form: null }], main: 'start', startElsewhere: { source: 'board', kind: 'github', sourceKey: '7', url: URL7, shown: 'dev:build' }, workedIn: 'env-b' });
    const both = async (own: Streams, laptop: Streams, ownManagedBy: string | null = 'env-a') => {
      act(() => own.emit('hello', { key: 'k', environment: 'env-a', groups: [listGroup('unstarted', [waiting])], header: managed(ownManagedBy), scope: null }));
      act(() => laptop.emit('hello', { key: 'k', environment: 'env-b', groups: [], header: managed('env-a'), scope: null }));
      await rendered();
    };
    const starts = () => posts.filter((one) => one.url.endsWith('/start-ticket'));
    const menu = async () => {
      await click('.conversation-head .actions, [data-action="actions"]');
      return [...root.querySelectorAll('.actions-menu [data-action="row-action"], .actions-menu [data-action="start-options"]')].map((one) => [one.getAttribute('data-id') ?? one.getAttribute('data-action'), one.querySelector('.title')?.textContent]);
    };

    it('starts it where it was last worked, offers no other environment in the menu, and sends it once, saying why when it did not start', async () => {
      /** Each `start-ticket` answer, which waits for the test. */
      const answers: Array<(answered: { status: number; body: unknown } | Error) => void> = [];

      answer = (url) => (url.endsWith('/start-ticket') ? new Promise((resolve, reject) => answers.push((answered) => (answered instanceof Error ? reject(answered) : resolve(answered)))) : undefined);

      const { page, own, laptop } = await start();

      await both(own, laptop);
      await click('#list .row[data-row="item:1"]');
      await shows(own, 'Fix the cache');

      const main = root.querySelector<HTMLButtonElement>('.row-main')!;

      expect([main.textContent, main.dataset['tip']]).toEqual(['Start', 'Start in laptop']);
      // The playbook's prompt fills the box as for a start here, and goes to the laptop as edited.
      const box = root.querySelector<HTMLTextAreaElement>('#composer textarea')!;

      await vi.waitFor(() => expect(box.value).toBe('Build the change.'));
      act(() => {
        box.value = 'Build the change. Mind the cache.';
        box.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await rendered();
      expect(await menu()).toEqual([['start', 'Start in laptop']]);
      // The composer's start draft starts it there too, its button's tooltip naming where, its Playbook chip and box
      // as for a start here.
      expect([root.querySelector('#composer .send')?.getAttribute('aria-label'), root.querySelector<HTMLElement>('#composer .send')?.dataset['tip'], root.querySelector('#composer .start-playbook-plain')?.textContent, box.placeholder, root.querySelector('#note .start-strip')]).toEqual(['Start', 'Start in laptop (Enter)', 'dev:build', 'The prompt the session runs', null]);
      await click('.actions-menu [data-id="start"]');
      await vi.waitFor(() => expect(starts()).toHaveLength(1));

      const sent = starts()[0]!;

      expect(sent.url).toBe(`${LAPTOP}/v1/conversation/start-ticket`);
      expect(sent.body).toEqual({ pageKey: 'k', opId: expect.any(String), project: 'acme', source: 'board', kind: 'github', sourceKey: '7', url: URL7, shown: 'dev:build', playbook: 'dev:build', triage: TRIAGE, prompt: 'Build the change. Mind the cache.', model: { harness: 'claude' } });
      expect(posts.filter((one) => one.url.endsWith('/row-action'))).toEqual([]);
      // While the answer is out the row offers no Start and says where it went, also once snoozed, when it no longer offers a start elsewhere.
      expect([root.querySelector('.row-main'), root.querySelector('#list .row[data-row="item:1"]')?.textContent]).toEqual([null, expect.stringContaining('Starting in laptop…')]);

      const { startElsewhere: _gone, ...snoozed } = waiting;

      act(() => own.emit('list', { groups: [listGroup('snoozed', [snoozed])] }));
      await rendered();
      expect([root.querySelector('.row-main'), root.querySelector('#list .row[data-row="item:1"]')?.textContent]).toEqual([null, expect.stringContaining('Starting in laptop…')]);
      act(() => own.emit('list', { groups: [listGroup('unstarted', [waiting])] }));
      await rendered();

      // A refusal shows its reason, and Start comes back.
      answers[0]!({ status: 409, body: { error: '#7 is not assigned to you, so Volant Code cannot start work on the ticket.' } });
      await vi.waitFor(() => expect(root.querySelector('.toast .toast-text')?.textContent).toBe('laptop did not start work on #7: #7 is not assigned to you, so Volant Code cannot start work on the ticket.'));
      expect(root.querySelector('.row-main')?.textContent).toBe('Start');

      // No answer says where to look, and the draft stays read-only with no Start until Cancel drops it; nothing is sent again by itself.
      await click('.row-main');
      await vi.waitFor(() => expect(starts()).toHaveLength(2));
      expect(starts()[1]!.body['opId']).not.toBe(sent.body['opId']);
      answers[1]!(new Error('offline'));
      await vi.waitFor(() => expect(root.querySelector('.toast:last-child .toast-text')?.textContent).toBe('laptop did not answer. The list on laptop shows whether laptop started the work.'));
      expect([root.querySelector<HTMLButtonElement>('.row-main')?.disabled, root.querySelector('#note .start-note')?.textContent, starts()]).toEqual([true, expect.stringContaining('laptop did not answer'), [expect.anything(), expect.anything()]]);
      await click('#composer .draft-choices [data-action="draft-cancel"]');
      expect([root.querySelector('.row-main')?.textContent, starts().length]).toEqual(['Start', 2]);
      page.close();
    });

    it('keeps the prompt, its edits and its files when the start moves to another environment, and sends them there', async () => {
      answer = (url) =>
        url.endsWith('/start-draft')
          ? Promise.resolve({ status: 200, body: { playbook: 'dev:build', playbooks: [{ name: 'dev:build', runAs: { harness: 'claude' } }], own: null, mode: null, prompt: 'Build the change.', triage: TRIAGE, files: true } })
          : url.endsWith('/start-ticket')
            ? Promise.resolve({ status: 200, body: { workItemId: 4 } })
            : undefined;

      const { page, own, laptop } = await start();
      const box = () => root.querySelector<HTMLTextAreaElement>('#composer textarea')!;
      const send = () => root.querySelector<HTMLButtonElement>('#composer .send')!;
      const { workedIn: _laptop, ...here } = waiting;

      act(() => own.emit('hello', { key: 'k', environment: 'env-a', groups: [listGroup('unstarted', [here])], header: managed('env-a'), scope: null }));
      act(() => laptop.emit('hello', { key: 'k', environment: 'env-b', groups: [], header: managed('env-a'), scope: null }));
      await rendered();
      await click('#list .row[data-row="item:1"]');
      await shows(own, 'Fix the cache');
      await vi.waitFor(() => expect(box().value).toBe('Build the change.'));

      const paste = new Event('paste', { bubbles: true, cancelable: true });

      Object.defineProperty(paste, 'clipboardData', { value: { files: [new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'image.png', { type: 'image/png' })], types: ['Files'] } });
      act(() => void box().dispatchEvent(paste));
      act(() => {
        box().value = 'Build it my way.';
        box().dispatchEvent(new Event('input', { bubbles: true }));
      });
      await rendered();

      act(() => own.emit('list', { groups: [listGroup('unstarted', [waiting])] }));
      await vi.waitFor(() => expect(send().disabled).toBe(false));
      expect([box().value, send().dataset['tip'], root.querySelector('#note .start-note'), root.querySelector('.dialog')]).toEqual(['Build it my way.', 'Start in laptop (Enter)', null, null]);
      await click('#composer .send');
      await vi.waitFor(() => expect(starts()).toHaveLength(1));
      expect(starts()[0]!.body).toMatchObject({ playbook: 'dev:build', prompt: 'Build it my way.', files: [{ name: 'image.png', base64: 'iVBORw==' }] });
      page.close();
    });

    it('chooses the environment in the Environment chip, reads its harnesses, and sends the model choice to one that takes it', async () => {
      const shown = (id: string, harness: string, label: string) => ({ harness, id, label, coding: null, efforts: ['low', 'high'], defaultEffort: 'high', speeds: [], isDefault: false, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest' });
      const claude = { id: 'claude', label: 'Claude', icon: 'claude' };
      const lists = (codex: boolean) => ({
        defaultHarness: 'claude',
        harnesses: codex ? [claude, { id: 'codex', label: 'Codex', icon: 'codex' }] : [claude],
        models: {},
        modelChoices: {},
        // The laptop's Claude switches modes.
        modes: codex ? {} : { claude: { default: 'terminal' } },
        lists: { claude: { providers: [], models: [shown('opus-9', 'claude', 'Opus 9')] }, ...(codex ? { codex: { providers: [], models: [shown('gpt-9', 'codex', 'GPT 9')] } } : {}) },
        // The laptop's Settings run Claude at low effort, which the chip shows under a model picked there.
        defaults: codex ? {} : { claude: { harness: 'claude', effort: 'low' } },
        ...(codex ? {} : { unavailable: { codex: 'Codex was not found.' } }),
      });

      answer = (url) =>
        url.endsWith('/harnesses')
          ? Promise.resolve({ status: 200, body: lists(!url.startsWith(LAPTOP)) })
          : url.endsWith('/start-ticket')
            ? Promise.resolve({ status: 200, body: { workItemId: 4 } })
            : undefined;

      const { page, own, laptop } = await start();

      await both(own, laptop);
      await click('#list .row[data-row="item:1"]');
      await shows(own, 'Fix the cache');

      const chip = () => root.querySelector<HTMLElement>('#composer [data-action="start-environment"]')!;

      expect(chip().textContent).toBe('laptop');
      await click('#composer [data-action="start-environment"]');
      expect([...root.querySelectorAll('.start-choice-menu .menu-row')].map((one) => [one.getAttribute('data-value'), one.textContent])).toEqual([
        ['env-a', 'This computermanaging'],
        ['env-b', 'laptoplast worked on this ticket'],
      ]);
      // Back in the managing environment, Start starts it there, and every Start says so.
      await click('.start-choice-menu [data-value="env-a"]');
      expect([chip().textContent, root.querySelector('#composer .send')?.getAttribute('aria-label'), root.querySelector('.row-main')?.textContent]).toEqual(['This computer', 'Start', 'Start']);

      // A model that only this computer runs cannot start in the laptop, which does not offer its harness.
      await click('#composer [data-action="model-picker"]');
      await click('.mp-rail [data-harness="codex"]');
      await click('.mp-row[data-model="gpt-9"]');
      // The pick leaves the list open; its × closes it.
      await click('.mp-sheet .dialog-close');
      await click('#composer [data-action="start-environment"]');
      await click('.start-choice-menu [data-value="env-b"]');
      await vi.waitFor(() => expect(posts.some((one) => one.url === `${LAPTOP}/v1/conversation/harnesses`)).toBe(true));
      await rendered();
      expect([root.querySelector('#note .start-note')?.textContent, root.querySelector<HTMLButtonElement>('#composer .send')?.disabled]).toEqual(['The harness is not available on laptop: Codex was not found.', true]);

      // One it runs goes with the start. The laptop offers Claude alone, so its list shows no harness rail.
      await click('#composer [data-action="model-picker"]');
      await click('.mp-row[data-model="opus-9"]');
      expect(root.querySelector<HTMLButtonElement>('#composer .send')?.disabled).toBe(false);
      await click('#composer .send');
      await vi.waitFor(() => expect(starts()).toHaveLength(1));
      // At the effort the chip shows, so the laptop's own playbook decides none of it.
      expect(starts()[0]!.body).toMatchObject({ playbook: 'dev:build', triage: TRIAGE, model: { harness: 'claude', model: { id: 'opus-9' }, effort: 'low' } });
      expect(starts()[0]!.body).not.toHaveProperty('mode');
      page.close();
    });

    it("fills the model from this environment's playbook wherever the start goes, sends all of it, and lets the operator change it", async () => {
      const model = (id: string, label: string) => ({ harness: 'claude', id, label, coding: null, efforts: ['low', 'high'], defaultEffort: 'low', speeds: [], isDefault: false, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest' });

      answer = (url) =>
        url.endsWith('/start-draft')
          ? Promise.resolve({ status: 200, body: { playbook: 'dev:build', playbooks: [{ name: 'dev:build', runAs: { harness: 'claude', model: { id: 'opus-9' }, effort: 'high' } }], own: null, mode: null, prompt: 'Build the change.', triage: TRIAGE, files: true } })
          : url.endsWith('/harnesses')
            ? Promise.resolve({ status: 200, body: { defaultHarness: 'claude', harnesses: [{ id: 'claude', label: 'Claude', icon: 'claude' }], models: {}, modelChoices: {}, modes: {}, lists: { claude: { providers: [], models: [model('opus-9', 'Opus 9'), model('sonnet-9', 'Sonnet 9')] } }, defaults: { claude: { harness: 'claude', model: { id: 'sonnet-9' }, effort: 'low' } } } })
            : url.endsWith('/start-ticket')
              ? Promise.resolve({ status: 409, body: { error: 'Try again.' } })
              : undefined;

      const { page, own, laptop } = await start();
      const chip = () => root.querySelector('#composer [data-action="model-picker"]')?.textContent;

      await both(own, laptop);
      await click('#list .row[data-row="item:1"]');
      await shows(own, 'Fix the cache');
      expect(root.querySelector('#composer [data-action="start-environment"]')?.textContent).toBe('laptop');
      await vi.waitFor(() => expect(chip()).toBe('Opus 9 · High'));
      await click('#composer .send');
      await vi.waitFor(() => expect(starts()).toHaveLength(1));
      expect(starts()[0]!.body['model']).toEqual({ harness: 'claude', model: { id: 'opus-9' }, effort: 'high' });

      await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('#composer .send')?.disabled).toBe(false));
      await click('#composer [data-action="model-picker"]');
      await click('.mp-row[data-model="sonnet-9"]');
      expect(chip()).toBe('Sonnet 9 · High');
      await click('#composer .send');
      await vi.waitFor(() => expect(starts()).toHaveLength(2));
      expect(starts()[1]!.body['model']).toEqual({ harness: 'claude', model: { id: 'sonnet-9' }, effort: 'high' });
      page.close();
    });

    it('keeps a chosen environment that can no longer take the ticket, stopping Start until Reset, and never starts it here instead', async () => {
      const { workedIn: _laptop, ...here } = waiting;
      const { startElsewhere: _gone, ...snoozed } = here;

      const { page, own, laptop } = await start();

      act(() => own.emit('hello', { key: 'k', environment: 'env-a', groups: [listGroup('unstarted', [here])], header: managed('env-a'), scope: null }));
      act(() => laptop.emit('hello', { key: 'k', environment: 'env-b', groups: [], header: managed('env-a'), scope: null }));
      await rendered();
      await click('#list .row[data-row="item:1"]');
      await shows(own, 'Fix the cache');
      expect(root.querySelector('#composer .send')?.getAttribute('aria-label')).toBe('Start');
      await click('#composer [data-action="start-environment"]');
      await click('.start-choice-menu [data-value="env-b"]');
      // The Environment chip names laptop; Start stays Start, its tooltip naming laptop.
      expect([root.querySelector('#composer .draft-chips [data-action="start-environment"]')?.textContent, root.querySelector('#composer .send')?.getAttribute('aria-label'), root.querySelector<HTMLElement>('#composer .send')?.dataset['tip']]).toEqual(['laptop', 'Start', 'Start in laptop (Enter)']);

      // Snoozed meanwhile, the ticket starts only here: the draft keeps laptop, says why, and Start stays off.
      act(() => own.emit('list', { groups: [listGroup('unstarted', [{ ...snoozed, onlyHere: 'The ticket is snoozed' }])] }));
      await rendered();

      const send = () => root.querySelector<HTMLButtonElement>('#composer .send')!;

      expect([send().getAttribute('aria-label'), send().disabled, root.querySelector('#note .start-note')?.textContent]).toEqual(['Start', true, expect.stringContaining('laptop cannot take this ticket now: The ticket is snoozed. Choose another environment.')]);
      await click('#composer [data-action="row-action"], .row-main');
      expect(posts.filter((one) => one.url.endsWith('/row-action') || one.url.endsWith('/start-ticket'))).toEqual([]);
      const lists = () => posts.filter((one) => one.url.endsWith('/harnesses') && !one.url.startsWith(LAPTOP)).length;
      const before = lists();

      await click('#note [data-action="start-environment-reset"]');
      expect([send().getAttribute('aria-label'), send().disabled]).toEqual(['Start', false]);
      // Back here, the draft reads this environment's harnesses again for its model chip.
      expect(lists()).toBe(before + 1);
      page.close();
    });

    it('shows the one place a ticket can start with why, as for an environment on an earlier build', async () => {
      // The laptop names no `start-ticket`, as an earlier build.
      const older = { ...PROTOCOL, capabilities: ['notice', 'start-elsewhere', 'start-choice'] };

      answer = (url) => (url === `${LAPTOP}/page/ping` ? Promise.resolve({ status: 200, body: { build: '', signedIn: true, environment: 'env-b', protocol: older } }) : undefined);

      const { page, own, laptop } = await start();

      await both(own, laptop);
      await click('#list .row[data-row="item:1"]');
      await shows(own, 'Fix the cache');
      await click('#composer [data-action="start-environment"]');
      expect(root.querySelector('.start-choice-menu [data-value="env-b"]')?.textContent).toContain('Needs a newer version of Volant Code');
      await click('#composer [data-action="start-environment"]');

      // A snoozed ticket starts only in its managing environment: the Environment chip still lists the laptop, disabled with why.
      const { startElsewhere: _gone, ...snoozed } = waiting;

      act(() => own.emit('list', { groups: [listGroup('unstarted', [{ ...snoozed, onlyHere: 'The ticket is snoozed' }])] }));
      await rendered();

      expect([root.querySelector('#composer [data-action="start-environment"]')?.textContent, root.querySelector('#composer .send')?.getAttribute('aria-label')]).toEqual(['This computer', 'Start']);
      await click('#composer [data-action="start-environment"]');
      expect([...root.querySelectorAll<HTMLButtonElement>('.start-choice-menu .menu-row')].map((one) => [one.getAttribute('data-value'), one.disabled, one.textContent])).toEqual([
        ['env-a', false, expect.stringContaining('This computer')],
        ['env-b', true, expect.stringContaining('The ticket is snoozed')],
      ]);
      page.close();
    });

    it("asks for managedBy, and offers no other environment, while this computer's definition leaves it out", async () => {
      const { page, own, laptop } = await start();

      await both(own, laptop, null);
      // In the bell, with this computer's Settings, which changes this computer's definition; no line, since no work items are hidden.
      await click('.notice-bell');
      const notice = root.querySelector('.notice-panel .notice[data-id="project:acme:left-out"]');

      expect([notice?.querySelector('.notice-text')?.textContent, notice?.querySelector('[data-action="list-notice-action"]')?.textContent, root.querySelector('.hidden-work')]).toEqual([`ACME's managing environment is not set on This computer, so only the managing environment can start work on ACME's tickets. Choose the managing environment on ACME's "General" page in Settings.`, 'Open project settings', null]);
      await click('.notice-bell');
      await click('#list .row[data-row="item:1"]');
      await shows(own, 'Fix the cache');
      expect(root.querySelector<HTMLButtonElement>('.row-main')!.dataset['tip']).toBe('Start');
      expect((await menu()).map(([id]) => id)).toEqual(['start']);
      expect(root.querySelector('#composer .send')?.getAttribute('aria-label')).toBe('Start');
      page.close();
    });
  });

  it("reads Sessions from each environment its picker checks and Server log from the one its own picker chooses, each with the icon its hello gave", async () => {
    const { page, own, laptop } = await start();

    await hellos(own, laptop);
    act(() => laptop.emit('hello', { key: 'k', icon: 'laptop' }));
    await rendered();
    expect([...root.querySelectorAll('#list .row .row-environment')].map((one) => one.querySelector('.row-environment-name')?.textContent)).toEqual(['laptop', 'This computer']);
    expect(root.querySelector('[data-action="project-switch"]')).toBeNull();

    const view = (session: string) => ({ session, item: `item ${session}`, workItemId: 7, nativeSessionId: 'n', cwd: 'D:/a', state: 'idle', idle: '0m', memory: '10 MB', clients: 0, orphan: false, exited: false });

    answer = (url) => (url.endsWith('/held-list') ? Promise.resolve({ status: 200, body: { held: [view(url.startsWith(LAPTOP) ? 'l1' : 'd1')] } }) : undefined);
    await click('.icon-strip [data-action="icon-strip-task-manager"]');
    // Sessions reads both environments, naming each row's; its picker, in the page's bar after its title, checks both. The navigation has none.
    await vi.waitFor(() => expect(posted('/held-list')).toEqual(['/v1/conversation/held-list', `${LAPTOP}/v1/conversation/held-list`]));
    const rows = () => [...root.querySelectorAll('.hs-row')].map((row) => [row.querySelector('.hs-env [role="img"]')?.getAttribute('aria-label') ?? null, row.getAttribute('data-session')]);

    await vi.waitFor(() => expect(rows()).toEqual([['This computer', 'd1'], ['laptop', 'l1']]));
    expect(root.querySelector('.side-head .environment-picker')).toBeNull();
    expect(root.querySelector('.settings-main-head .settings-title + .environment-picker [data-action="environments-switch"]')?.textContent).toBe('All environments');

    await click('[data-action="environments-switch"]');
    expect([...root.querySelectorAll('.environment-menu .menu-row')].map((one) => [one.textContent, one.getAttribute('role'), one.getAttribute('aria-checked'), one.querySelector('.machine-icon')?.getAttribute('data-icon')])).toEqual([
      ['This computer', 'menuitemcheckbox', 'true', 'monitor'],
      ['laptop', 'menuitemcheckbox', 'true', 'laptop'],
    ]);
    // Unchecking this computer leaves the menu open, laptop alone shown and read, and its last row disabled.
    await click('.environment-menu .menu-row:first-child');
    await vi.waitFor(() => expect(rows()).toEqual([[null, 'l1']]));
    expect(posted('/held-list').slice(2)).toEqual([`${LAPTOP}/v1/conversation/held-list`]);
    expect([...root.querySelectorAll('.environment-menu .menu-row')].map((one) => [one.getAttribute('aria-checked'), one.getAttribute('aria-disabled') ?? String(one.hasAttribute('disabled'))])).toEqual([['false', 'false'], ['true', 'true']]);
    expect(root.querySelector('[data-action="environments-switch"]')?.textContent).toBe('laptop');

    // Server log has its own picker of one environment, and reads the one it chose.
    await click('.settings-nav-entry[data-page="log"]');
    expect(root.querySelector('.settings-main-head [data-action="environments-switch"]')).toBeNull();
    expect(root.querySelector('.settings-main-head [data-action="environment-switch"]')?.textContent).toBe('This computer');
    await click('.settings-main-head [data-action="environment-switch"]');
    await click(`.environment-menu [data-value="${LAPTOP}"]`);
    await vi.waitFor(() => expect(posts.some((one) => one.url.startsWith(`${LAPTOP}/`) && one.url.includes('log'))).toBe(true));
    expect(root.querySelector('[data-action="environment-switch"] .machine-icon')?.getAttribute('data-icon')).toBe('laptop');
    page.close();
  });

  it("opens Sessions on a notice's environment alone from its Review", async () => {
    const { page, own, laptop } = await start();
    const orphans = { id: 'orphans:1', class: 'action' as const, text: '1 open session has no work item.', at: 9_000, dismissible: true, action: { kind: 'held' as const, label: 'Review' } };

    await hellos(own, laptop);
    act(() => laptop.emit('list', { header: { ...header('acme'), notices: [orphans] } }));
    await rendered();
    await click('.notice-bell');
    await click('.notice-panel .notice[data-id="orphans:1"] [data-action="list-notice-action"]');
    await vi.waitFor(() => expect(posted('/held-list')).toEqual([`${LAPTOP}/v1/conversation/held-list`]));
    expect(root.querySelector('[data-action="environments-switch"]')?.textContent).toBe('laptop');
    page.close();
  });

  it("lists both environments' notices in the bell, each naming its machine, and sends each notice's × and action to its own environment", async () => {
    answer = (url) => (url.endsWith('/page-notice-dismiss') ? Promise.resolve({ status: 200, body: { done: true } }) : url.endsWith('/page-holder-restart') ? Promise.resolve({ status: 200, body: { started: true } }) : undefined);
    const { page, own, laptop } = await start();
    const older = (text: string, detail: string) => ({ id: 'holder-older:b1', class: 'action' as const, text, at: 9_000, dismissible: true, action: { kind: 'holder-restart' as const, label: 'Restart and resume', confirm: { question: 'Restart open sessions?', detail, action: 'Restart' } } });
    // The laptop manages the project, so the header's commands go there; each notice's go to its own environment.
    const managed = { ...header('acme'), project: { key: 'acme', name: 'ACME', managedBy: 'env-b' } };

    await hellos(own, laptop);
    act(() => laptop.emit('hello', { key: 'k', icon: 'server' }));
    act(() => own.emit('list', { header: { ...managed, notices: [older('Desk sessions run an older build.', 'desk-detail')] } }));
    act(() => laptop.emit('list', { header: { ...managed, notices: [older('Laptop sessions run an older build.', 'laptop-detail')] } }));
    await rendered();

    expect(root.querySelector('.notice-bell')?.getAttribute('aria-label')).toBe('Notices: 2');
    await click('.notice-bell');
    const notices = () => [...root.querySelectorAll('.notice-panel .notice')];
    expect(notices().map((one) => [one.querySelector('.notice-text')?.textContent, one.querySelector('.notice-machine')?.textContent, one.querySelector('.notice-machine .machine-icon')?.getAttribute('data-icon'), one.querySelector('[data-action="list-notice-action"]')?.textContent ?? null])).toEqual([
      // Restart and resume runs on this computer only, so the laptop's notice offers none here.
      ['Desk sessions run an older build.', 'This computer', 'monitor', 'Restart and resume'],
      ['Laptop sessions run an older build.', 'laptop', 'server', null],
    ]);

    act(() => notices()[1]!.querySelector<HTMLElement>('[data-action="list-notice-dismiss"]')!.click());
    await rendered();
    await vi.waitFor(() => expect(posts.filter((one) => one.url.endsWith('/page-notice-dismiss')).map((one) => [one.url, one.body['id']])).toEqual([[`${LAPTOP}/v1/conversation/page-notice-dismiss`, 'holder-older:b1']]));

    await click('.notice-panel [data-action="list-notice-action"]');
    await click('[data-action="list-dialog-go"]');
    await vi.waitFor(() => expect(posts.filter((one) => one.url.endsWith('/page-holder-restart')).map((one) => [one.url, one.body['detail']])).toEqual([['/v1/conversation/page-holder-restart', 'desk-detail']]));
    page.close();
  });

  it("offers every environment in Server's picker while only one runs the checked project", async () => {
    localStorage.setItem('volant.projects', JSON.stringify(['acme']));

    const { page, own, laptop } = await start();

    await hellos(own, laptop, { own: 'acme', laptop: 'home' });
    await click('.icon-strip [data-action="icon-strip-task-manager"]');
    await vi.waitFor(() => expect(posted('/held-list')).toEqual(['/v1/conversation/held-list', `${LAPTOP}/v1/conversation/held-list`]));
    await click('[data-action="environments-switch"]');
    expect([...root.querySelectorAll('.environment-menu .menu-row')].map((one) => one.textContent)).toEqual(['This computer', 'laptop']);
    page.close();
  });

  it("starts the list header's New session in the environment its first chip chooses, with that environment's folders and harnesses", async () => {
    const { page, own, laptop } = await start();
    const gpt = { harness: 'codex', id: 'gpt-9', label: 'GPT 9', coding: null, efforts: [], speeds: [], isDefault: true, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest' };
    const harnesses = (ids: string[]) => ({ status: 200, body: { defaultHarness: ids[0], harnesses: ids.map((id) => ({ id, label: id === 'claude' ? 'Claude' : 'Codex', icon: id })), models: {}, modelChoices: {}, modes: {}, lists: ids.includes('codex') ? { codex: { providers: [], models: [gpt] } } : {}, defaults: {}, unavailable: ids.includes('codex') ? {} : { codex: 'Codex is not installed.' } } });
    const places = (folder: string) => ({ status: 200, body: { recent: [], repos: [{ name: folder.split('/').at(-1), folder }], worktrees: [], computer: [] } });

    answer = (url) =>
      url === '/v1/conversation/harnesses' ? Promise.resolve(harnesses(['claude', 'codex']))
      : url === `${LAPTOP}/v1/conversation/harnesses` ? Promise.resolve(harnesses(['claude']))
      : url === '/v1/conversation/page-folders' ? Promise.resolve(places('D:/git/desk-app'))
      : url === `${LAPTOP}/v1/conversation/page-folders` ? Promise.resolve(places('/home/me/laptop-app'))
      : url === `${LAPTOP}/v1/conversation/page-new-session` ? Promise.resolve({ status: 200, body: { workItemId: 7, folder: '/home/me/laptop-app' } })
      : undefined;
    await hellos(own, laptop);
    await click('[data-action="list-new-session"]');
    await vi.waitFor(() => expect(root.querySelector('#composer [data-action="new-folder"]')?.textContent).toBe('desk-app'));
    // Codex, which only this computer offers, then laptop.
    await click('#composer [data-action="model-picker"]');
    await click('.mp-rail [data-harness="codex"]');
    await click('.mp-row[data-model="gpt-9"]');
    await click('#composer [data-action="new-environment"]');
    expect([...root.querySelectorAll('.start-choice-menu .menu-row')].map((one) => one.textContent)).toEqual(['This computer', 'laptop']);
    await click(`.start-choice-menu [data-value="${LAPTOP}"]`);
    await vi.waitFor(() => expect(root.querySelector('#composer [data-action="new-folder"]')?.textContent).toBe('laptop-app'));
    // The folder is laptop's, and the harness goes back to laptop's default, which the note says.
    expect(root.querySelector('#note .new-session-note:last-child .session-note-text')?.textContent).toBe('laptop does not offer Codex. Codex is not installed. Using Claude instead.');
    await click('#composer .send');
    await vi.waitFor(() => expect(posts.filter((one) => one.url.endsWith('/page-new-session')).map((one) => [one.url, one.body['folder'], one.body['harness']])).toEqual([[`${LAPTOP}/v1/conversation/page-new-session`, '/home/me/laptop-app', 'claude']]));
    // The work item opens on laptop.
    await vi.waitFor(() => expect(posts.filter((one) => one.url.endsWith('/select')).map((one) => [one.url, one.body['workItemId']])).toEqual([[`${LAPTOP}/v1/conversation/select`, 7]]));
    page.close();
  });

  it("keeps the permission mode an untouched New session draft showed when the environment changes to one whose Settings mode differs", async () => {
    const { page, own, laptop } = await start();
    const harnesses = (mode: string) => ({ status: 200, body: { defaultHarness: 'claude', harnesses: [{ id: 'claude', label: 'Claude', icon: 'claude', permissions: { modes: ['acceptEdits', 'auto', 'bypassPermissions'], default: mode } }], models: {}, modelChoices: {}, modes: {}, lists: {}, defaults: {}, unavailable: {} } });
    const places = (folder: string) => ({ status: 200, body: { recent: [], repos: [{ name: folder.split('/').at(-1), folder }], worktrees: [], computer: [] } });

    answer = (url) =>
      url === '/v1/conversation/harnesses' ? Promise.resolve(harnesses('auto'))
      : url === `${LAPTOP}/v1/conversation/harnesses` ? Promise.resolve(harnesses('bypassPermissions'))
      : url === '/v1/conversation/page-folders' ? Promise.resolve(places('D:/git/desk-app'))
      : url === `${LAPTOP}/v1/conversation/page-folders` ? Promise.resolve(places('/home/me/laptop-app'))
      : url === `${LAPTOP}/v1/conversation/page-new-session` ? Promise.resolve({ status: 200, body: { workItemId: 7, folder: '/home/me/laptop-app' } })
      : undefined;
    await hellos(own, laptop);
    await click('[data-action="list-new-session"]');
    await vi.waitFor(() => expect(root.querySelector('#composer [data-action="new-folder"]')?.textContent).toBe('desk-app'));
    await click('#composer [data-action="new-environment"]');
    await click(`.start-choice-menu [data-value="${LAPTOP}"]`);
    await vi.waitFor(() => expect(root.querySelector('#composer [data-action="new-folder"]')?.textContent).toBe('laptop-app'));
    // The chip still shows Auto, with no Bypass shield, and Start sends it.
    expect(root.querySelector('#composer [data-action="model-picker"] .mp-bypass')).toBeNull();
    await click('#composer .send');
    await vi.waitFor(() => expect(posts.filter((one) => one.url.endsWith('/page-new-session')).map((one) => one.body['permissionMode'])).toEqual(['auto']));
    page.close();
  });

  describe('two projects managed by two machines, both checked', () => {
    const catalog = [
      { key: 'acme', name: 'ACME', managedBy: 'env-a', waiting: false, autoStart: true },
      { key: 'contoso', name: 'Contoso', managedBy: 'env-b', waiting: false, autoStart: false },
    ];
    const github = (name: string, project: string) => ({ kind: 'github', enabled: true, title: 'GitHub', sources: [{ name, enabled: true, project }] });
    // This computer runs acme alone; the laptop runs both, and manages contoso. Each command is taken.
    const twoProjects = async (own: Streams, laptop: Streams, allowed: { own?: boolean; laptop?: boolean } = {}) => {
      const before = answer;

      answer = (url) =>
        url.endsWith('/page-projects') ? Promise.resolve({ status: 200, body: { projects: ['acme'] } })
        : url.endsWith('/page-auto-start') || url.endsWith('/page-source') ? Promise.resolve({ status: 200, body: { done: true } })
        : before(url);
      act(() => own.emit('hello', { key: 'k', environment: 'env-a', groups: [listGroup('progress', [listRow(1, { title: 'ACME work', project: 'acme', order: [5] })])], header: { ...header('acme'), sources: [github('board', 'acme')], ...(allowed.own === undefined ? {} : { autoStartAllowed: allowed.own }) }, projects: [catalog[0]!], scope: null }));
      act(() =>
        laptop.emit('hello', {
          key: 'k',
          environment: 'env-b',
          groups: [listGroup('progress', [listRow(2, { title: 'Contoso work', project: 'contoso', order: [3] })])],
          // An environment of an earlier build still lists its schedules, which this page does not read.
          header: { ...header('acme'), sources: [github('board', 'contoso')], schedules: [{ name: 'contoso-nightly', playbook: 'dev:sweep', project: 'contoso' }], ...(allowed.laptop === undefined ? {} : { autoStartAllowed: allowed.laptop }) },
          projects: catalog,
          scope: null,
        }),
      );
      await rendered();
    };

    it("names the project beside the environment in the composer while several are checked, and drops it once one is", async () => {
      const { page, own, laptop } = await start();

      await twoProjects(own, laptop);
      await click('#list .row[data-row="item:1"]');
      await shows(own, 'ACME work');
      expect(place()?.[1]).toEqual([OWN_NAME, ' · ACME']);

      // The conversation stays open while Contoso is unchecked: both environments still run ACME, so the environment stays named.
      await click('[data-action="list-search"]');
      await click('.project-menu [data-action="project-check"][data-value="contoso"]');
      await vi.waitFor(() => expect(place()?.[1]).toEqual([OWN_NAME]));
      page.close();
    });

    it("merges the header, sends each source's toggle and the auto-start switch to its project's managing machine, and turns a mixed switch off", async () => {
      const { page, own, laptop } = await start();

      await twoProjects(own, laptop);
      expect([...root.querySelectorAll('#list .row')].map((row) => row.getAttribute('data-row'))).toEqual(['item:env-b/2', 'item:1']);

      const switcher = () => root.querySelector<HTMLButtonElement>('[data-action="list-auto-start"]')!;

      expect([switcher().getAttribute('aria-checked'), switcher().dataset['tip']]).toEqual(['mixed', 'Auto-start is on for some of the selected projects']);
      await click('[data-action="list-auto-start"]');
      await vi.waitFor(() =>
        expect(posts.filter((one) => one.url.endsWith('/page-auto-start')).map((one) => [one.url, one.body['enabled'], one.body['project']])).toEqual([
          ['/v1/conversation/page-auto-start', false, 'acme'],
          [`${LAPTOP}/v1/conversation/page-auto-start`, false, 'contoso'],
        ]),
      );

      // One GitHub icon holds both projects' sources, of one name on two machines, each line naming its project; each toggle goes to its own
      // project's manager.
      const icon = root.querySelector<HTMLButtonElement>('.header-sources button')!;

      expect(icon.dataset['tip']).toBe('board (ACME): on\nboard (Contoso): on');
      await click('.header-sources button');
      expect([...root.querySelectorAll('[data-action="list-source-entry"]')].map((one) => one.textContent)).toEqual(['board (ACME)', 'board (Contoso)']);
      await click('[data-action="list-source-entry"][data-project="contoso"]');
      await vi.waitFor(() => expect(posts.filter((one) => one.url.endsWith('/page-source')).map((one) => [one.url, one.body['name']])).toEqual([[`${LAPTOP}/v1/conversation/page-source`, 'board']]));
      page.close();
    });

    it('drops a waiting control, its card too, once its environment runs no checked project, and never runs it later', async () => {
      const { page, own, laptop } = await start();
      const done = { id: 'mark-done', label: 'Mark done', icon: 'pass', group: 'state' as const, form: null };

      await twoProjects(own, laptop);
      act(() => own.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'ACME work', project: 'acme', order: [5], actions: [done] })])] }));
      await rendered();
      act(() => void root.querySelector('#list .row[data-row="item:1"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
      await rendered();
      await click('.row-menu [data-id="mark-done"]');
      expect(root.querySelector('.toast-text')?.textContent).toBe('Mark done · ACME work');

      await click('[data-action="list-search"]');
      await click('.project-menu [data-action="project-check"][data-value="acme"]');
      await vi.waitFor(() => expect(root.querySelector('.toast')).toBeNull());
      await click('.project-menu [data-action="project-check"][data-value="acme"]');
      await click('#list .row[data-row="item:1"]');
      await shows(own, 'ACME work');
      await rendered();
      expect(posts.filter((one) => one.url.endsWith('/row-action'))).toEqual([]);
      page.close();
    });

    it('shows a press on auto-start only for the projects it was made for', async () => {
      const { page, own, laptop } = await start();
      const switcher = () => root.querySelector<HTMLButtonElement>('[data-action="list-auto-start"]')!;

      await twoProjects(own, laptop);

      const before = answer;

      // The answer never comes while the projects change.
      answer = (url) => (url.endsWith('/page-auto-start') ? new Promise(() => {}) : before(url));
      await click('[data-action="list-auto-start"]');
      expect(switcher().getAttribute('aria-checked')).toBe('false');
      await click('[data-action="list-search"]');
      await click('.project-menu [data-action="project-check"][data-value="contoso"]');
      // ACME alone is on, as its server says, and takes a press.
      await vi.waitFor(() => expect(switcher().getAttribute('aria-checked')).toBe('true'));
      page.close();
    });

    it("leaves a project whose managing machine holds auto-start off out of the switch, shows it disabled with none left, and hides it with none allowing it", async () => {
      const { page, own, laptop } = await start();
      const sent = () => posts.filter((one) => one.url.endsWith('/page-auto-start')).map((one) => [one.url, one.body['enabled'], one.body['project']]);
      const switcher = () => root.querySelector<HTMLButtonElement>('[data-action="list-auto-start"]');

      // This computer holds it off: only Contoso, on the laptop, counts, and it is off, so a press turns it on there alone.
      await twoProjects(own, laptop, { own: false });
      expect([switcher()!.getAttribute('aria-checked'), switcher()!.disabled]).toEqual(['false', false]);
      await click('[data-action="list-auto-start"]');
      await vi.waitFor(() => expect(sent()).toEqual([[`${LAPTOP}/v1/conversation/page-auto-start`, true, 'contoso']]));

      // Contoso unchecked: the laptop still allows it, so the switch shows, disabled, and sends nothing.
      await click('[data-action="list-search"]');
      await click('.project-menu [data-action="project-check"][data-value="contoso"]');
      await vi.waitFor(() => expect(switcher()?.disabled).toBe(true));
      expect(switcher()!.dataset['tip']).toBe('Auto-start cannot be set. The environments that manage the selected projects are not connected, or have "Auto-start" off in Settings › Sessions.');
      switcher()!.click();
      await rendered();
      expect(sent()).toHaveLength(1);

      // Neither allows it: the switch is gone.
      act(() => laptop.emit('list', { header: { ...header('acme'), autoStartAllowed: false } }));
      await vi.waitFor(() => expect(switcher()).toBeNull());
      page.close();
    });

    it("starts New session with one-tap project tiles and Start held until chosen, then shows the Project chip and offers only that project's machines, folders and schedules", async () => {
      const { page, own, laptop } = await start();
      const harnesses = { status: 200, body: { defaultHarness: 'claude', harnesses: [{ id: 'claude', label: 'Claude', icon: 'claude' }], models: {}, modelChoices: {}, modes: {}, lists: {}, defaults: {} } };
      const places = (folder: string) => ({ status: 200, body: { recent: [], repos: [{ name: folder.split('/').at(-1), folder }], worktrees: [], computer: [] } });

      answer = (url) =>
        url.endsWith('/v1/conversation/harnesses') ? Promise.resolve(harnesses)
        : url === `${LAPTOP}/v1/conversation/page-folders` ? Promise.resolve(places('/home/me/contoso-app'))
        : url === '/v1/conversation/page-folders' ? Promise.resolve(places('D:/git/acme-app'))
        : url === `${LAPTOP}/v1/conversation/page-new-session` ? Promise.resolve({ status: 200, body: { workItemId: 9, folder: '/home/me/contoso-app' } })
        : undefined;
      await twoProjects(own, laptop);
      await click('[data-action="list-new-session"]');

      const tiles = () => [...root.querySelectorAll<HTMLButtonElement>('#panel [data-action="new-project-pick"]')].map((one) => one.textContent);

      await vi.waitFor(() => expect(tiles()).toEqual(['ACACME', 'COContoso']));
      expect(root.querySelector('#panel .new-session-sub')?.textContent).toBe('Choose a project');
      // Nothing else is offered, nothing is read, and Start waits, until a project is chosen.
      expect(root.querySelector('#composer [data-action="new-project"]')).toBeNull();
      expect(root.querySelector('#composer [data-action="new-folder"]')).toBeNull();
      expect(posted('/page-folders')).toEqual([]);
      expect(root.querySelector<HTMLButtonElement>('#composer .send')!.disabled).toBe(true);
      // The project tiles ask for the project, so no note repeats it.
      expect(root.querySelector('#note .new-session-note:last-child .session-note-text')).toBeNull();

      await click('#panel [data-action="new-project-pick"][data-value="contoso"]');
      // Contoso runs only on the laptop: the Project chip now shows Contoso, focus moves out of the removed tile, no environment chip, and its folders.
      await vi.waitFor(() => expect(root.querySelector('#composer [data-action="new-folder"]')?.textContent).toBe('contoso-app'));
      expect(root.querySelector('#panel [data-action="new-project-pick"]')).toBeNull();
      expect([document.activeElement === root.querySelector('#composer textarea') || document.activeElement === root.querySelector('#composer [data-action="new-project"]')]).toEqual([true]);
      expect(root.querySelector('#composer [data-action="new-project"]')?.textContent).toBe('COContoso');
      expect(root.querySelector('#panel .new-session-sub')?.textContent).toBe('/home/me/contoso-app');
      expect(root.querySelector('#composer [data-action="new-environment"]')).toBeNull();
      expect(posts.filter((one) => one.url.endsWith('/page-folders')).map((one) => [one.url, one.body['project']])).toEqual([[`${LAPTOP}/v1/conversation/page-folders`, 'contoso']]);
      await click('#composer .send');
      await vi.waitFor(() => expect(posts.filter((one) => one.url.endsWith('/page-new-session')).map((one) => [one.url, one.body['project']])).toEqual([[`${LAPTOP}/v1/conversation/page-new-session`, 'contoso']]));
      page.close();
    });

    it('shows the project tiles again on a New session reopened after a tile was picked', async () => {
      const { page, own, laptop } = await start();
      const harnesses = { status: 200, body: { defaultHarness: 'claude', harnesses: [{ id: 'claude', label: 'Claude', icon: 'claude' }], models: {}, modelChoices: {}, modes: {}, lists: {}, defaults: {} } };
      const places = (folder: string) => ({ status: 200, body: { recent: [], repos: [{ name: folder.split('/').at(-1), folder }], worktrees: [], computer: [] } });

      answer = (url) =>
        url.endsWith('/v1/conversation/harnesses') ? Promise.resolve(harnesses)
        : url === `${LAPTOP}/v1/conversation/page-folders` ? Promise.resolve(places('/home/me/contoso-app'))
        : url === '/v1/conversation/page-folders' ? Promise.resolve(places('D:/git/acme-app'))
        : undefined;
      await twoProjects(own, laptop);
      await click('[data-action="list-new-session"]');
      const tiles = () => [...root.querySelectorAll('#panel [data-action="new-project-pick"]')].map((one) => one.getAttribute('data-value'));

      await click('#panel [data-action="new-project-pick"][data-value="contoso"]');
      await vi.waitFor(() => expect(root.querySelector('#composer [data-action="new-folder"]')?.textContent).toBe('contoso-app'));

      // Leave the draft unsent for a row, and open New session again.
      await click('#list .row[data-row="item:1"]');
      await click('[data-action="list-new-session"]');
      await vi.waitFor(() => expect(tiles()).toEqual(['acme', 'contoso']));
      expect(root.querySelector('#composer [data-action="new-project"]')).toBeNull();
      expect(root.querySelector<HTMLButtonElement>('#composer .send')!.disabled).toBe(true);

      await click('#panel [data-action="new-project-pick"][data-value="contoso"]');
      await vi.waitFor(() => expect(root.querySelector('#composer [data-action="new-folder"]')?.textContent).toBe('contoso-app'));

      // The tiles shown again remember nothing for Contoso: shown alone, it opens on the laptop, which alone runs it.
      await click('#list .row[data-row="item:1"]');
      await click('[data-action="list-new-session"]');
      await vi.waitFor(() => expect(tiles()).toEqual(['acme', 'contoso']));
      await click('#list .row[data-row="item:1"]');
      await click('[data-action="list-search"]');
      await click('.project-menu [data-action="project-check"][data-value="acme"]');
      const before = posts.length;
      await click('[data-action="list-new-session"]');
      await vi.waitFor(() => expect(posts.slice(before).filter((one) => one.url.endsWith('/page-folders') && one.body['path'] === null).map((one) => one.url)).toEqual([`${LAPTOP}/v1/conversation/page-folders`]));
      page.close();
    });

    it("reopens a draft left in one project in the project checked since, at that project's machine and folder", async () => {
      const { page, own, laptop } = await start();
      const harnesses = { status: 200, body: { defaultHarness: 'claude', harnesses: [{ id: 'claude', label: 'Claude', icon: 'claude' }], models: {}, modelChoices: {}, modes: {}, lists: {}, defaults: {} } };
      const places = (folder: string) => ({ status: 200, body: { recent: [], repos: [{ name: folder.split('/').at(-1), folder }], worktrees: [], computer: [] } });

      answer = (url) =>
        url.endsWith('/v1/conversation/harnesses') ? Promise.resolve(harnesses)
        : url === `${LAPTOP}/v1/conversation/page-folders` ? Promise.resolve(places('/home/me/contoso-app'))
        : url === '/v1/conversation/page-folders' ? Promise.resolve(places('D:/git/acme-app'))
        : undefined;
      await twoProjects(own, laptop);
      await click('[data-action="list-new-session"]');
      await click('#panel [data-action="new-project-pick"][data-value="contoso"]');
      await vi.waitFor(() => expect(root.querySelector('#composer [data-action="new-folder"]')?.textContent).toBe('contoso-app'));

      // Leave the draft for a row, show ACME alone, and come back.
      await click('#list .row[data-row="item:1"]');
      await click('[data-action="list-search"]');
      await click('.project-menu [data-action="project-check"][data-value="contoso"]');
      await click('[data-action="list-new-session"]');
      await vi.waitFor(() => expect(root.querySelector('#composer [data-action="new-folder"]')?.textContent).toBe('acme-app'));
      expect(posts.filter((one) => one.url.endsWith('/page-folders')).map((one) => [one.url, one.body['project']]).at(-1)).toEqual(['/v1/conversation/page-folders', 'acme']);

      // The chip shows ACME, and Contoso, the earlier pick, can be picked again.
      expect(root.querySelector('#composer [data-action="new-project"]')?.textContent).toBe('ACACME');
      await click('#composer [data-action="new-project"]');
      await click('.start-choice-menu [data-value="contoso"]');
      await vi.waitFor(() => expect(root.querySelector('#composer [data-action="new-folder"]')?.textContent).toBe('contoso-app'));
      page.close();
    });

    it('shows the Project chip preset to the one project checked, and a pick of another checks it and reads its folders once its environment took it', async () => {
      const { page, own, laptop } = await start();
      const gpt = { harness: 'codex', id: 'gpt-9', label: 'GPT 9', coding: null, efforts: [], speeds: [], isDefault: true, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest' };
      const harnesses = (ids: string[]) => ({ status: 200, body: { defaultHarness: ids[0], harnesses: ids.map((id) => ({ id, label: id === 'claude' ? 'Claude' : 'Codex', icon: id })), models: {}, modelChoices: {}, modes: {}, lists: ids.includes('codex') ? { codex: { providers: [], models: [gpt] } } : {}, defaults: {}, unavailable: ids.includes('codex') ? {} : { codex: 'Codex is not installed.' } } });
      const places = (folder: string) => ({ status: 200, body: { recent: [], repos: [{ name: folder.split('/').at(-1), folder }], worktrees: [], computer: [] } });

      answer = (url) =>
        url === '/v1/conversation/harnesses' ? Promise.resolve(harnesses(['claude', 'codex']))
        : url === `${LAPTOP}/v1/conversation/harnesses` ? Promise.resolve(harnesses(['claude']))
        : url === '/v1/conversation/page-new-session' ? Promise.resolve({ status: 409, body: { error: 'This computer is busy.' } })
        : url === `${LAPTOP}/v1/conversation/page-folders` ? Promise.resolve(places('/home/me/contoso-app'))
        : url === '/v1/conversation/page-folders' ? Promise.resolve(places('D:/git/acme-app'))
        : url === `${LAPTOP}/v1/conversation/page-new-session` ? Promise.resolve({ status: 200, body: { workItemId: 9, folder: '/home/me/contoso-app' } })
        : undefined;
      await twoProjects(own, laptop);
      // Show ACME alone; the laptop, bound to ACME, then lists no Contoso schedule.
      await click('[data-action="list-search"]');
      await click('.project-menu [data-action="project-check"][data-value="contoso"]');
      act(() => laptop.emit('hello', { key: 'k', environment: 'env-b', groups: [], header: header('acme'), projects: catalog, scope: null }));
      await click('[data-action="list-new-session"]');
      await vi.waitFor(() => expect(root.querySelector('#composer [data-action="new-folder"]')?.textContent).toBe('acme-app'));
      expect(root.querySelector('#panel [data-action="new-project-pick"]')).toBeNull();
      expect(root.querySelector('#composer [data-action="new-project"]')?.textContent).toBe('ACACME');
      // Codex, which the laptop does not offer, and a Start this computer refuses.
      await click('#composer [data-action="model-picker"]');
      await click('.mp-rail [data-harness="codex"]');
      await click('.mp-row[data-model="gpt-9"]');
      await click('#composer .send');
      await vi.waitFor(() => expect(root.querySelector('#note .new-session-note')?.textContent).toContain('This computer is busy.'));

      // The laptop first refuses the bind, then holds its answer.
      const before = answer;
      let refuse = true;
      let release: (() => void) | undefined;

      answer = (url) =>
        url === `${LAPTOP}/v1/conversation/page-projects`
          ? refuse
            ? Promise.resolve({ status: 403, body: { error: 'Contoso is not here.' } })
            : new Promise((done) => (release = () => done({ status: 200, body: { projects: ['acme', 'contoso'] } })))
          : before(url);
      const laptopFolders = () => posts.filter((one) => one.url === `${LAPTOP}/v1/conversation/page-folders` && one.body['path'] === null).map((one) => one.body['project']);

      await click('#composer [data-action="new-project"]');
      expect([...root.querySelectorAll('.start-choice-menu .menu-row')].map((one) => one.textContent)).toEqual(['ACACME', 'COContoso']);
      await click('.start-choice-menu [data-value="contoso"]');
      // Contoso is checked; the refused bind reads nothing there and says why, over the refused Start, with Retry.
      await vi.waitFor(() => expect(root.querySelector('[data-action="new-retry"]')).not.toBeNull());
      expect(root.querySelector('.filter-line')).toBeNull();
      expect(root.querySelector('#note .new-session-note')?.textContent).toContain('Contoso is not here.');
      expect(laptopFolders()).toEqual([]);
      expect(root.querySelector<HTMLButtonElement>('#composer .send')!.disabled).toBe(true);

      refuse = false;
      await click('[data-action="new-retry"]');
      await vi.waitFor(() => expect(release).toBeDefined());
      expect(laptopFolders()).toEqual([]);
      act(() => release!());
      await vi.waitFor(() => expect(root.querySelector('#composer [data-action="new-folder"]')?.textContent).toBe('contoso-app'));
      expect(laptopFolders()).toEqual(['contoso']);
      // This computer's refusal no longer shows: the laptop's own notice does.
      expect(root.querySelector('#note .new-session-note:last-child .session-note-text')?.textContent).toBe('laptop does not offer Codex. Codex is not installed. Using Claude instead.');

      // Retry carries the change of project, so Codex, which the laptop does not offer, gives way to Claude.
      await click('#composer .send');
      await vi.waitFor(() => expect(posts.filter((one) => one.url === `${LAPTOP}/v1/conversation/page-new-session`).map((one) => [one.body['project'], one.body['harness']])).toEqual([['contoso', 'claude']]));
      expect(laptopFolders()).toEqual(['contoso']);
      page.close();
    });
  });

  it("starts a pool ticket another environment lists from its start draft there, with that environment's harnesses, and opens the laptop's work item, not this computer's of an equal ticket ID", async () => {
    const { page, own, laptop } = await start();
    const harnesses = (id: string, label: string) => ({ status: 200, body: { defaultHarness: id, harnesses: [{ id, label, icon: id }], models: {}, modelChoices: {}, modes: {}, lists: {}, defaults: {} } });
    const START = { id: 'start', label: 'Start', icon: 'play', group: 'main' as const, form: null };

    answer = (url) =>
      url === '/v1/conversation/harnesses' ? Promise.resolve(harnesses('claude', 'Claude'))
      : url === `${LAPTOP}/v1/conversation/harnesses` ? Promise.resolve(harnesses('codex', 'Codex'))
      // This computer's own ticket 9 is another one.
      : url.endsWith('/pool-start-draft') ? Promise.resolve({ status: 200, body: { playbook: 'dev:fix', playbooks: [{ name: 'dev:fix', runAs: { harness: 'codex' } }], own: null, prompt: url.startsWith(LAPTOP) ? "Fix the laptop's ticket." : 'Fix another ticket.', files: true } })
      : url.endsWith('/pool-action') ? Promise.resolve({ status: 200, body: { done: true } })
      : undefined;
    act(() => own.emit('hello', { key: 'k', environment: 'env-a', groups: [listGroup('progress', [listRow(1, { title: 'Desktop work', order: [5] })])], header: header('acme'), scope: null }));
    act(() => laptop.emit('hello', { key: 'k', environment: 'env-b', groups: [listGroup('unstarted', [listRow(0, { workItemId: null, ticketId: 9, title: 'Pool ticket', actions: [START], main: 'Start', playbook: 'dev:fix', order: [1] })])], header: header('acme'), scope: null }));
    await rendered();
    await click('#list .row[data-row="item:1"]');
    await shows(own, 'Desktop work');
    await click('#list [data-action="open-pool"]');
    // The laptop fills the box, as it lists the ticket.
    await vi.waitFor(() => expect(root.querySelector<HTMLTextAreaElement>('#composer textarea')?.value).toBe("Fix the laptop's ticket."));
    // The model chip lists laptop's harness, which picks the ticket.
    await click('#composer [data-action="model-picker"]');
    await vi.waitFor(() => expect(root.querySelector('.mp-body')?.textContent).toContain('Codex'));
    expect(root.querySelector('.mp-rail')).toBeNull();
    act(() => void root.querySelector<HTMLElement>('#composer [data-action="model-picker"]')!.click());
    await rendered();
    await click('#composer .send');
    await vi.waitFor(() => expect(posts.filter((one) => one.url.endsWith('/pool-action')).map((one) => [one.url, one.body['ticketId'], one.body['id'], one.body['prompt']])).toEqual([[`${LAPTOP}/v1/conversation/pool-action`, 9, 'start', "Fix the laptop's ticket."]]));
    // Started, the laptop's work item opens in its draft's place once the laptop lists it; this computer's own ticket 9 is another one.
    act(() => own.emit('list', { groups: [listGroup('progress', [listRow(1, { title: 'Desktop work', order: [5], history: { ticketId: 9, key: 'gh 9' } })])] }));
    await rendered();
    expect(root.querySelector('.pool-head')).not.toBeNull();
    act(() => laptop.emit('list', { groups: [listGroup('progress', [listRow(7, { title: 'Pool ticket', order: [1], history: { ticketId: 9, key: 'gh 9' } })])] }));
    await vi.waitFor(() => expect(posts.filter((one) => one.url.endsWith('/select')).at(-1)).toMatchObject({ url: `${LAPTOP}/v1/conversation/select`, body: { workItemId: 7 } }));
    expect(root.querySelector('.pool-head')).toBeNull();
    page.close();
  });

  it("keeps the website of another environment's pool ticket in place as it starts over this computer's work item", async () => {
    const host = extensionHost();

    vi.spyOn(window, 'parent', 'get').mockReturnValue(host);
    window.innerWidth = 1920;

    const { page, own, laptop } = await start({ toExtension: async () => ({ ok: true }) });
    const url = 'https://github.com/o/r/issues/9';
    const row = { title: 'Pool ticket', url, order: [1], history: { ticketId: 9, key: 'gh 9' } };
    const START = { id: 'start', label: 'Start', icon: 'play', group: 'main' as const, form: null };
    const told = () => host.postMessage.mock.calls.map(([message]) => message as Record<string, unknown>).filter((message) => message['type'] === 'volant-iframe');

    act(() => own.emit('hello', { key: 'k', environment: 'env-a', settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { title: 'Desktop work', order: [5] })])], header: header('acme'), scope: null }));
    act(() => laptop.emit('hello', { key: 'k', environment: 'env-b', groups: [listGroup('unstarted', [listRow(0, { ...row, workItemId: null, ticketId: 9, actions: [START], main: 'start' })])], header: header('acme'), scope: null }));
    await rendered();
    await click('#list .row[data-row="item:1"]');
    act(() => own.emit('hello', { key: 'k', settings: { iframeBrowser: true }, scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] }));
    await rendered();
    await click('#list [data-action="open-pool"]');
    await vi.waitFor(() => expect(told().at(-1)).toMatchObject({ tabs: [url], url }));
    host.postMessage.mockClear();
    act(() => laptop.emit('list', { groups: [listGroup('progress', [listRow(7, row)])] }));
    await vi.waitFor(() => expect(posted('/select').at(-1)).toBe(`${LAPTOP}/v1/conversation/select`));
    await rendered();
    // The next report, a heartbeat or a draw, still shows the website.
    await vi.waitFor(() => expect(told().length).toBeGreaterThan(0));
    expect(new Set(told().map((message) => JSON.stringify([message['tabs'], message['url']])))).toEqual(new Set([JSON.stringify([[url], url])]));
    expect(new Set(told().map((message) => message['item'])).size).toBe(1);
    page.close();
  });

  it("checks both environments' projects on a new device, with their tiles on the rows, from the filter's Projects, and keeps them hidden once its panel closes", async () => {
    const { page, own, laptop } = await start();

    await hellos(own, laptop, { own: 'acme', laptop: 'home' });

    const filter = () => root.querySelector<HTMLButtonElement>('[data-action="list-search"]')!;
    const boxes = () => [...document.querySelectorAll<HTMLButtonElement>('.project-menu [data-action="project-check"]')];
    const rows = () => [...root.querySelectorAll('#list .row')].map((row) => row.getAttribute('data-row'));

    // The phone's title names the app with projects too.
    expect(root.querySelector('.list-header > .list-title')?.textContent).toBe('Volant Code');
    expect(filter().getAttribute('aria-expanded')).toBe('false');
    expect(boxes()).toEqual([]);
    expect(rows()).toEqual(['item:env-b/1', 'item:1']);
    expect([...root.querySelectorAll('#list .row .project-tile-row')].map((tile) => tile.getAttribute('aria-label'))).toEqual(['Home lab', 'ACME']);
    await click('[data-action="list-search"]');
    expect(root.querySelector('.filter-line')).toBeNull();
    expect(boxes().map((one) => one.getAttribute('aria-checked'))).toEqual(['true', 'true']);
    expect(boxes().map((one) => one.textContent)).toEqual(['ACACME', 'HLHome lab']);
    // Only the projects: Settings holds Project and New project….
    expect([...document.querySelectorAll('.project-menu > :not(.filter-check, .filter-sources, .menu-heading, .menu-separator)')].map((one) => one.getAttribute('data-action'))).toEqual([]);

    // A row unchecks its project and leaves the menu open; the last checked project's row is disabled.
    act(() => boxes()[0]!.click());
    await rendered();
    expect(boxes().map((one) => [one.getAttribute('aria-checked'), one.getAttribute('aria-disabled')])).toEqual([
      ['false', 'false'],
      ['true', 'true'],
    ]);
    // The only checked project shows by its name.
    expect(root.querySelector('.filter-line-text')?.textContent).toBe('Home lab');
    expect(rows()).toEqual(['item:env-b/1']);
    expect(root.querySelector('#list .row .project-tile-row')).toBeNull();
    expect(JSON.parse(localStorage.getItem('volant.projects')!)).toEqual(['home']);

    // A click on the last checked project's row changes nothing and leaves the menu open.
    act(() => boxes()[1]!.click());
    await rendered();
    expect(boxes().map((one) => one.getAttribute('aria-checked'))).toEqual(['false', 'true']);

    // Closing the panel keeps the project hidden, and the button has no dot, as no hidden work waits.
    await click('.filter-sheet .dialog-close');
    expect(boxes()).toEqual([]);
    expect(rows()).toEqual(['item:env-b/1']);
    expect([filter().getAttribute('aria-expanded'), filter().querySelector('.unread-dot, .project-waiting')]).toEqual(['false', null]);

    // The line's × shows every project.
    expect(root.querySelector('.filter-line-text')?.textContent).toBe('Home lab');
    await click('[data-action="filter-line-clear"]');
    expect(rows()).toEqual(['item:env-b/1', 'item:1']);
    expect(root.querySelector('.filter-line')).toBeNull();

    // A row checks its project again, and the panel stays open.
    await click('[data-action="list-search"]');
    act(() => boxes()[0]!.click());
    await rendered();
    act(() => boxes()[0]!.click());
    await rendered();
    expect(boxes().map((one) => one.getAttribute('aria-checked'))).toEqual(['true', 'true']);
    expect(root.querySelector('.filter-line')).toBeNull();
    expect(rows()).toEqual(['item:env-b/1', 'item:1']);
    page.close();
  });

  /** ACME's list on this computer, with work from three sources, and Home lab's on the laptop, with work from two. */
  const nested = async (own: Streams, laptop: Streams) => {
    const row = (id: number, project: string, source: string) => listRow(id, { title: `${project} ${source}`, search: `${project} ${source}`, project, source, sourceKind: source, order: [id] });

    act(() => own.emit('hello', { key: 'k', environment: 'env-a', groups: [listGroup('progress', [row(1, 'acme', 'github'), row(2, 'acme', 'adhoc'), row(3, 'acme', 'forum')]), listGroup('done', [])], header: header('acme'), scope: null }));
    act(() => laptop.emit('hello', { key: 'k', environment: 'env-b', groups: [listGroup('progress', [row(4, 'home', 'github'), row(5, 'home', 'adhoc')])], header: header('home'), scope: null }));
    await rendered();
    await click('[data-action="list-search"]');
  };
  const titles = () => [...root.querySelectorAll('#list .row-title')].map((one) => one.textContent);
  const line = () => root.querySelector('.filter-line-text')?.textContent;
  const checks = () => [...document.querySelectorAll('.project-menu .filter-check')].map((one) => `${one.getAttribute('data-action') === 'project-check' ? '' : '  '}${one.querySelector('.title-text')!.textContent} ${one.getAttribute('aria-checked')}${one.getAttribute('aria-disabled') === 'true' ? ' stays' : ''}`);
  const check = async (value: string) => {
    act(() => document.querySelector<HTMLButtonElement>(`.project-menu .filter-check[data-value="${value}"]`)!.click());
    await rendered();
  };

  it("lists each project's sources under it, with a dash while some are unchecked, and names them in the line", async () => {
    const { page, own, laptop } = await start();

    await nested(own, laptop);
    expect(checks()).toEqual(['ACME true', '  Ad-hoc true', '  forum true', '  github true', 'Home lab true', '  Ad-hoc true', '  github true']);
    expect([...document.querySelectorAll('.filter-sources')].map((one) => one.getAttribute('aria-label'))).toEqual(['ACME', 'Home lab']);

    // Ad-hoc is unchecked in ACME alone.
    await check('acme adhoc');
    expect(checks()).toEqual(['ACME mixed', '  Ad-hoc false', '  forum true', '  github true', 'Home lab true', '  Ad-hoc true', '  github true']);
    expect(titles()).toEqual(['acme github', 'acme forum', 'home github', 'home adhoc']);
    expect(line()).toBe('ACME › 2 of 3 sources · Home lab');
    await check('acme forum');
    expect(line()).toBe('ACME › github · Home lab');

    // Its last checked source unchecks the project, which folds and takes the focus of the source's row; checked again, its choices are back.
    act(() => document.querySelector<HTMLElement>('.project-menu [data-value="acme github"]')!.focus());
    await check('acme github');
    expect(document.activeElement).toBe(document.querySelector('.project-menu [data-value="acme"]'));
    expect(checks()).toEqual(['ACME false', 'Home lab true stays', '  Ad-hoc true', '  github true']);
    expect(line()).toBe('Home lab');
    await check('acme');
    expect(checks().slice(0, 4)).toEqual(['ACME mixed', '  Ad-hoc false', '  forum false', '  github true']);
    expect(line()).toBe('ACME › github · Home lab');

    // A press on the dash checks them all, and the next one unchecks the project.
    await check('acme');
    expect(line()).toBeUndefined();
    await check('acme');
    expect(line()).toBe('Home lab');

    // The last project's last source stays checked.
    await check('home adhoc');
    expect(checks()).toEqual(['ACME false', 'Home lab mixed', '  Ad-hoc false', '  github true stays']);
    await check('home github');
    expect([line(), titles()]).toEqual(['Home lab › github', ['home github']]);
    page.close();
  });

  it('asks for older work only once the environment took the checked projects', async () => {
    localStorage.setItem('volant.searchRange', '3');

    const { page, own } = await start();
    const searches = () => posts.filter((post) => post.url.endsWith('/page-search') && !post.url.startsWith(LAPTOP)).length;
    const catalog = ['acme', 'home'].map((key) => ({ key, name: key, managedBy: null, waiting: false }));
    const take: Array<() => void> = [];

    answer = (url) => (url.endsWith('/page-projects') ? new Promise((done) => take.push(() => done({ status: 200, body: { projects: ['acme', 'home'] } }))) : url.endsWith('/page-search') ? Promise.resolve({ status: 200, body: { rows: [], more: false, through: 0 } }) : undefined);
    act(() => own.emit('hello', { key: 'k', environment: 'env-a', groups: [listGroup('done', [])], header: header('acme'), projects: catalog, scope: null }));
    await vi.waitFor(() => expect(take).toHaveLength(1));
    await rendered();
    expect(searches()).toBe(0);
    take[0]!();
    await vi.waitFor(() => expect(searches()).toBeGreaterThan(0));

    const before = searches();

    await click('[data-action="list-search"]');
    await check('home');
    await vi.waitFor(() => expect(take).toHaveLength(2));
    await rendered();
    expect(searches()).toBe(before);
    // Another change waits for the one before it, so the environment takes the latest last, and its search waits for it.
    await check('home');
    expect(take).toHaveLength(2);
    take[1]!();
    await vi.waitFor(() => expect(take).toHaveLength(3));
    await rendered();

    // The search of the change before may go now; the page drops its answer.
    const early = searches();

    take[2]!();
    await vi.waitFor(() => expect(searches()).toBeGreaterThan(early));
    page.close();
  });

  it('shows the dash and no checked source for a project whose checked source a refined search no longer finds', async () => {
    const { page, own, laptop } = await start();
    let older: unknown[] = [listRow(9, { title: 'acme wiki', search: 'acme home wiki', project: 'acme', source: 'wiki', sourceKind: 'wiki' })];

    answer = (url) => (!url.endsWith('/page-search') ? undefined : Promise.resolve({ status: 200, body: { rows: url.startsWith(LAPTOP) ? [] : older, more: false } }));
    await nested(own, laptop);

    const range = document.querySelector<HTMLSelectElement>('[data-action="list-range"]')!;
    const type = async (text: string) => {
      const box = document.querySelector<HTMLInputElement>('.search-box')!;

      box.value = text;
      act(() => void box.dispatchEvent(new Event('input', { bubbles: true })));
      await rendered();
    };

    range.value = '1';
    act(() => void range.dispatchEvent(new Event('change', { bubbles: true })));
    await type('home');
    await vi.waitFor(() => expect(line()).toMatch(/^"home"/));
    await vi.waitFor(() => expect(checks()).toContain('  wiki true'));
    for (const one of ['acme adhoc', 'acme forum', 'acme github']) await check(one);
    expect(line()).toBe('"home" · Last month · ACME › wiki · Home lab');
    older = [];
    await type('home git');
    await vi.waitFor(() => expect(line()).toBe('"home git" · Last month · ACME › 0 of 3 sources · Home lab'));
    expect(checks().slice(0, 4)).toEqual(['ACME mixed', '  Ad-hoc false', '  forum false', '  github false']);
    await check('acme');
    expect(line()).toBe('"home git" · Last month');
    page.close();
  });

  it("draws each project's tile in the color and abbreviation its environment lists, and Show project badge, kept on the device, takes them off the rows", async () => {
    const { page, own, laptop } = await start();
    const catalog = (key: string) => (key === 'acme' ? [{ key, name: 'ACME', managedBy: null, color: 'pink', abbreviation: 'A1', waiting: false }] : [{ key, name: 'Home lab', managedBy: null, waiting: false }]);

    answer = (url) => (!url.endsWith('/page-projects') ? undefined : Promise.resolve({ status: 200, body: { projects: [url.startsWith(LAPTOP) ? 'home' : 'acme'] } }));

    act(() => own.emit('hello', { key: 'k', environment: 'env-a', groups: [listGroup('progress', [listRow(1, { title: 'Desktop work', project: 'acme', order: [5] })])], header: header('acme'), projects: catalog('acme'), scope: null }));
    act(() => laptop.emit('hello', { key: 'k', environment: 'env-b', groups: [listGroup('progress', [listRow(1, { title: 'Laptop work', project: 'home', order: [3] })])], header: header('home'), projects: catalog('home'), scope: null }));
    await rendered();

    const tiles = () => [...root.querySelectorAll('#list .row .project-tile-row')].map((tile) => [tile.getAttribute('aria-label'), tile.textContent, tile.classList.contains('tile-pink')]);
    const badges = () => document.querySelector<HTMLButtonElement>('.more-menu [data-action="list-project-badges"]');

    expect(tiles()).toEqual([
      ['Home lab', 'HL', false],
      ['ACME', 'A1', true],
    ]);
    await click('[data-action="list-search"]');
    expect([...document.querySelectorAll('.project-menu [data-action="project-check"] .project-tile')].map((tile) => tile.textContent)).toEqual(['A1', 'HL']);
    await click('.filter-sheet .dialog-close');
    await click('.more-actions');
    expect([badges()?.textContent, badges()?.getAttribute('aria-checked')]).toEqual(['Show project badge', 'true']);

    act(() => badges()!.click());
    await rendered();
    expect(badges()?.getAttribute('aria-checked')).toBe('false');
    expect(tiles()).toEqual([]);
    expect(localStorage.getItem('volant.showProjectBadges')).toBe('0');

    // With one project checked, the rows show no tile, so the option goes.
    const toggleFirst = async () => {
      // More actions stays open after its check row.
      await click('.more-actions');
      await click('[data-action="list-search"]');
      act(() => document.querySelector<HTMLButtonElement>('.project-menu [data-action="project-check"]')!.click());
      await rendered();
      await click('.filter-sheet .dialog-close');
      await click('.more-actions');
    };

    await toggleFirst();
    expect(document.querySelector('.more-menu')).not.toBeNull();
    expect(badges()).toBeNull();

    await toggleFirst();
    act(() => badges()!.click());
    await rendered();
    expect(tiles()).toHaveLength(2);
    expect(localStorage.getItem('volant.showProjectBadges')).toBeNull();
    page.close();
  });

  it("binds each environment that lists its projects to the checked ones, sent whole, with the amber dot of an unchecked project on the filter line and in the filter", async () => {
    localStorage.setItem('volant.projects', JSON.stringify(['acme', 'gone']));

    const { page, own, laptop } = await start();

    answer = (url) => (url.endsWith('/page-projects') ? Promise.resolve({ status: 200, body: { projects: ['acme'] } }) : undefined);

    const catalog = [
      { key: 'acme', name: 'ACME', managedBy: null, waiting: false },
      { key: 'contoso', name: 'Contoso', managedBy: null, waiting: true },
    ];
    const binds = () => posts.filter((one) => one.url.endsWith('/page-projects')).map((one) => [one.body['pageKey'], one.body['projects']]);

    act(() => own.emit('hello', { key: 'k', environment: 'env-a', groups: [listGroup('progress', [listRow(1, { title: 'ACME work', project: 'acme' })])], header: header('acme'), projects: catalog, scope: null }));
    act(() => laptop.emit('hello', { key: 'k', environment: 'env-b', groups: [], header: header('acme'), scope: null }));
    await rendered();

    // The saved set goes whole, a key no machine reports included; the laptop, of an earlier build, takes no bind.
    await vi.waitFor(() => expect(binds()).toEqual([['k', ['acme', 'gone']]]));
    // Contoso, unchecked, has work waiting, which the filter button and Contoso's row say.
    expect([root.querySelector('.filter-line-text')?.textContent, root.querySelector('.search-toggle:has(.project-waiting)')?.getAttribute('aria-label')]).toEqual(['ACME', 'Filter: A work item in a hidden project needs your attention']);
    await click('[data-action="list-search"]');
    expect(document.querySelector('.project-menu [data-value="contoso"] .project-waiting')).not.toBeNull();

    act(() => document.querySelector<HTMLButtonElement>('.project-menu [data-action="project-check"][data-value="contoso"]')!.click());
    await rendered();
    await vi.waitFor(() => expect(binds()).toEqual([['k', ['acme', 'gone']], ['k', ['acme', 'gone', 'contoso']]]));
    expect(JSON.parse(localStorage.getItem('volant.projects')!)).toEqual(['acme', 'gone', 'contoso']);
    expect(root.querySelector('.filter-line')).toBeNull();

    // A reconnect opens a new page key, which is bound again.
    act(() => own.emit('hello', { key: 'k2', environment: 'env-a', groups: [listGroup('progress', [listRow(1, { title: 'ACME work', project: 'acme' })])], header: header('acme'), projects: catalog, scope: null }));
    await rendered();
    await vi.waitFor(() => expect(binds().at(-1)).toEqual(['k2', ['acme', 'gone', 'contoso']]));
    page.close();
  });

  it('binds and selects the open work item again when the stream returns past the grace period, with no failed open', async () => {
    localStorage.setItem('volant.projects', JSON.stringify(['contoso']));
    answer = (url) => (url.endsWith('/page-projects') ? Promise.resolve({ status: 200, body: { projects: ['contoso'] } }) : undefined);

    const { page, own } = await start();
    const catalog = [
      { key: 'acme', name: 'ACME', managedBy: null, waiting: false },
      { key: 'contoso', name: 'Contoso', managedBy: null, waiting: false },
    ];
    const hello = (source: Streams, key: string) =>
      act(() => source.emit('hello', { key, environment: 'env-a', groups: [listGroup('progress', [listRow(1, { title: 'contoso work', project: 'contoso' })])], header: header('contoso'), projects: catalog, scope: null }));

    hello(own, 'k');
    await rendered();
    await click('#list .row[data-row="item:1"]');
    await shows(own, 'contoso work');

    vi.useFakeTimers();
    act(() => own.emit('error', {}));
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    await rendered();
    expect(root.querySelector('.conn-banner')).not.toBeNull();

    const before = posts.length;

    hello(Streams.all.filter((source) => source.url === own.url).at(-1)!, 'k2');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(root.querySelector('#panel .opening-failed')).toBeNull();
    expect(root.querySelector('#head .header:not(.opening-head) .title')?.textContent).toBe('contoso work');
    expect(posts.slice(before).filter((one) => /\/(page-projects|select)$/.test(one.url)).map((one) => [one.url.split('/').at(-1), one.body['pageKey']])).toEqual([['page-projects', 'k2'], ['select', 'k2']]);
    page.close();
  });

  it("binds a reconnected stream before it selects the open work item again, shows no other project's rows meanwhile, and opens nothing when the bind is refused, and shows the failed open when the select is", async () => {
    localStorage.setItem('volant.projects', JSON.stringify(['contoso']));

    const { page, own, laptop } = await start();
    const catalog = [
      { key: 'acme', name: 'ACME', managedBy: null, waiting: false },
      { key: 'contoso', name: 'Contoso', managedBy: null, waiting: false },
    ];
    let hold: ((answer: { status: number; body: unknown }) => void) | null = null;
    let binds = 0;

    // The first key's bind is taken at once; each reconnect's waits.
    answer = (url) => (!url.endsWith('/page-projects') ? undefined : ++binds === 1 ? Promise.resolve({ status: 200, body: { projects: ['contoso'] } }) : new Promise((done) => void (hold = done)));

    const hello = (key: string, project: string) =>
      act(() => own.emit('hello', { key, environment: 'env-a', groups: [listGroup('progress', [listRow(project === 'acme' ? 1 : 2, { title: `${project} work`, project })])], header: header(project), projects: catalog, scope: null }));
    const rows = () => [...root.querySelectorAll('#list .row')].map((row) => row.getAttribute('data-row'));
    const sent = (path: string, key: string) => posts.filter((one) => one.url.endsWith(path) && one.body['pageKey'] === key);

    act(() => laptop.emit('hello', { key: 'k', environment: 'env-b', groups: [], header: header('acme'), scope: null }));
    hello('k', 'contoso');
    await rendered();
    await click('#list .row[data-row="item:2"]');
    await shows(own, 'contoso work');

    // A reconnect's new key shows the first project until it is bound: none of its rows show, and no select goes before the bind is answered.
    hello('k2', 'acme');
    await rendered();
    await vi.waitFor(() => expect(sent('/page-projects', 'k2').map((one) => one.body['projects'])).toEqual([['contoso']]));
    expect(rows()).not.toContain('item:1');
    expect(sent('/select', 'k2')).toEqual([]);

    act(() => hold!({ status: 200, body: { projects: ['contoso'] } }));
    hello('k2', 'contoso');
    await vi.waitFor(() => expect(sent('/select', 'k2').map((one) => one.body['workItemId'])).toEqual([2]));
    const shown = { ...scope, key: 'k2', title: 'contoso work', workItemId: 2, workItem: { ...scope.workItem, workItemId: 2, title: 'contoso work' } };
    act(() => own.emit('scope', { scope: shown }));
    act(() => own.emit('hello', { key: 'k2', scope: shown, sessions: [session()], items: [], more: false, state: null, artifacts: [] }));
    await rendered();
    const title = () => root.querySelector('#head .header:not(.opening-head) .title')?.textContent ?? null;

    // A refused bind on the next reconnect opens nothing. Its stream stays open, so no later stream selects the work item again: the server
    // shows this page none, and the failed open says why in the kept conversation's place.
    const unbound = 'Volant Code could not show these projects.';
    hello('k3', 'acme');
    await rendered();
    await vi.waitFor(() => expect(sent('/page-projects', 'k3')).toHaveLength(1));
    expect(title()).toBe('contoso work');
    act(() => hold!({ status: 403, body: { error: unbound } }));
    await rendered();
    expect(sent('/select', 'k3')).toEqual([]);
    expect(rows()).not.toContain('item:1');
    await vi.waitFor(() => expect(root.querySelector('#panel .opening-why')?.textContent).toBe(unbound));
    expect(title()).toBeNull();

    // A select the server refuses on the next stream, as for a work item deleted meanwhile, ends the kept conversation: the failed open shows,
    // and Back finds none to return to.
    const deleted = 'Unknown work item 2.';
    const bound = answer;
    answer = (url) => (url.endsWith('/select') ? Promise.resolve({ status: 403, body: { error: deleted } }) : bound(url));
    hello('k4', 'contoso');
    await vi.waitFor(() => expect(sent('/page-projects', 'k4')).toHaveLength(1));
    act(() => hold!({ status: 200, body: { projects: ['contoso'] } }));
    await vi.waitFor(() => expect(sent('/select', 'k4')).toHaveLength(1));
    await rendered();
    await vi.waitFor(() => expect(root.querySelector('#panel .opening-why')?.textContent).toBe(deleted));
    expect(root.querySelector('[data-action="open-retry"]')).not.toBeNull();
    expect(title()).toBeNull();

    await click('[data-action="open-back"]');
    expect(root.querySelector('#panel .opening-failed')).toBeNull();
    expect(title()).toBeNull();
    expect(sent('/select', 'k4')).toHaveLength(1);
    page.close();
  });

  it("sends a refused bind again before the next select, which goes once the bind is taken", async () => {
    const { page, own, laptop } = await start();
    const catalog = [{ key: 'acme', name: 'ACME', managedBy: null, waiting: false }];
    let refuse = true;

    answer = (url) => (url.endsWith('/page-projects') ? Promise.resolve(refuse ? { status: 403, body: { error: 'The page closed.' } } : { status: 200, body: { projects: ['acme'] } }) : undefined);
    act(() => laptop.emit('hello', { key: 'k', environment: 'env-b', groups: [], header: header('acme'), scope: null }));
    act(() => own.emit('hello', { key: 'k', environment: 'env-a', groups: [listGroup('progress', [listRow(1, { title: 'ACME work', project: 'acme' })])], header: header('acme'), projects: catalog, scope: null }));
    await rendered();
    await vi.waitFor(() => expect(posted('/page-projects')).toHaveLength(1));

    refuse = false;
    await click('#list .row[data-row="item:1"]');
    await vi.waitFor(() => expect(posted('/select')).toEqual(['/v1/conversation/select']));
    expect(posted('/page-projects')).toHaveLength(2);
    page.close();
  });

  it("reopens another environment's work item on reload, bound there before the select", async () => {
    localStorage.setItem('volant.projects', JSON.stringify(['acme']));
    history.replaceState(null, '', '#w=1&e=env-b');
    answer = (url) => (url.endsWith('/page-projects') ? Promise.resolve({ status: 200, body: { projects: ['acme'] } }) : undefined);
    const { page, own, laptop } = await start();
    const catalog = [{ key: 'acme', name: 'ACME', managedBy: null, waiting: false }];

    act(() => own.emit('hello', { key: 'k', environment: 'env-a', groups: [], header: header('acme'), projects: catalog, scope: null }));
    act(() => laptop.emit('hello', { key: 'k', environment: 'env-b', groups: [listGroup('progress', [listRow(1, { title: 'Laptop work', project: 'acme' })])], header: header('acme'), projects: catalog, scope: null }));
    await rendered();

    await vi.waitFor(() => expect(posted('/select')).toEqual([`${LAPTOP}/v1/conversation/select`]));
    const urls = posts.map((one) => one.url);

    expect(urls.indexOf(`${LAPTOP}/v1/conversation/page-projects`)).toBeLessThan(urls.indexOf(`${LAPTOP}/v1/conversation/select`));
    expect(root.textContent).not.toContain('did not open');
    page.close();
  });

  /** The banner over the conversation, null with none, and whether the work item is dimmed. */
  const banner = () => [root.querySelector('.main > .conn-banner-host [role="status"]')?.textContent ?? null, root.classList.contains('work-item-stale')];

  it("says that another environment is offline only while its work item shows, not over Settings or this computer's work item", async () => {
    const { page, own, laptop } = await start();

    await hellos(own, laptop);
    await click('#list .row[data-row="item:env-b/1"]');
    await shows(laptop, 'Laptop work');
    vi.useFakeTimers();
    act(() => laptop.emit('error', {}));
    await vi.advanceTimersByTimeAsync(GRACE_MS - 100);
    await rendered();
    expect(banner()).toEqual([null, false]);
    await vi.advanceTimersByTimeAsync(100);
    await rendered();
    expect(banner()).toEqual(['laptop is offline.', true]);
    // The list and the page's own environment are not offline.
    expect([root.querySelector('.side .conn-banner'), root.classList.contains('stale')]).toEqual([null, false]);

    await click('.icon-strip [data-action="icon-strip-settings"]');
    expect(banner()).toEqual([null, false]);
    await click('.icon-strip [data-action="icon-strip-settings"]');
    expect(banner()).toEqual(['laptop is offline.', true]);

    act(() => own.emit('hello', { key: 'k', environment: 'env-a', groups: [listGroup('progress', [listRow(1, { title: 'Desktop work' })])], header: header('acme'), scope: null }));
    await rendered();
    await click('#list .row[data-row="item:1"]');
    expect(banner()).toEqual([null, false]);
    page.close();
  });

  it("offers Retry on a reload while the open work item's environment is offline, which tries that environment, until it connects", async () => {
    vi.useFakeTimers();
    history.replaceState(null, '', '#w=1&e=env-b');
    const { page, own } = await start();

    act(() => own.emit('hello', { key: 'k', environment: 'env-a', groups: [], header: header('acme'), scope: null }));
    await vi.advanceTimersByTimeAsync(FIRST_GRACE_MS);
    await rendered();
    expect(banner()).toEqual(['laptop is offline.', true]);

    const pings = posted('/page/ping').length;

    await click('.main .conn-banner [data-action="conn-retry"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(posted('/page/ping').slice(pings)).toEqual([`${LAPTOP}/page/ping`]);
    act(() => Streams.all.at(-1)!.emit('hello', { key: 'k', environment: 'env-b', groups: [], header: header('acme'), scope: null }));
    await rendered();
    expect(banner()).toEqual([null, false]);
    page.close();
  });

  it("refuses, on the page, an address naming a work item of an earlier build's environment whose one project is not checked", async () => {
    history.replaceState(null, '', '#w=1&e=env-b');
    localStorage.setItem('volant.projects', JSON.stringify(['acme']));

    const { page, own, laptop } = await start();

    await hellos(own, laptop, { own: 'acme', laptop: 'home' });
    await vi.waitFor(() => expect(root.querySelector('#panel .opening-why')?.textContent).toBe("This work item is in a project that is not selected."));
    expect(posted('/select')).toEqual([]);
    expect(root.querySelector('[data-action="open-retry"]')).toBeNull();
    page.close();
  });

  it("edits the page's own environment's Settings while another environment's work item is open", async () => {
    const { page, own, laptop } = await start();

    await hellos(own, laptop);
    await click('#list .row[data-row="item:env-b/1"]');
    await shows(laptop, 'Laptop work');
    await click('.icon-strip [data-action="icon-strip-settings"]');
    await vi.waitFor(() => expect(posts.some((one) => one.url.includes('settings'))).toBe(true));
    expect(posts.filter((one) => one.url.includes('settings')).every((one) => one.url.startsWith('/v1/'))).toBe(true);
    page.close();
  });

  it("leaves another environment's work item when that environment is removed, and a later alert from it opens nothing on this one", async () => {
    const { page, own, laptop } = await start();

    await hellos(own, laptop);
    await click('#list .row[data-row="item:env-b/1"]');
    await shows(laptop, 'Laptop work');
    // Another of its work items: the one shown would get no alert.
    act(() => laptop.emit('needs', { items: [{ workItemId: 2, message: 'Volant Code: Other laptop work needs you' }] }));
    await rendered();

    await click('.side-head .more-actions');
    await click('[data-action="list-environments"]');
    await click('[data-action="environment-remove"]');
    expect(location.hash).toBe('');
    expect([...root.querySelectorAll('#list .row')].map((row) => row.getAttribute('data-row'))).toEqual(['item:1']);

    await click('.toast.toast-default [data-action="toast-action"]');
    expect(posted('/select')).toEqual([`${LAPTOP}/v1/conversation/select`]);
    page.close();
  });

  it("keeps a secret answer typed for one environment's request out of another's request of the same session and request IDs", async () => {
    const { page, own, laptop } = await start();
    // Both environments' session `s` asks the same native request `q1`, as two copies of one session would.
    const asking = [session({ state: 'waiting', waitingFor: 'question', interactions: [{ shape: 'request', id: 'q1', title: 'Claude asks you', kind: 'question', questions: [{ id: 'q0', question: 'Token?', options: [], secret: true }], decisions: [] }] })];
    const field = () => root.querySelector<HTMLInputElement>('input[data-field="q1:q0"]')!;
    const type = async (text: string) => {
      act(() => {
        field().value = text;
        field().dispatchEvent(new Event('input'));
      });
      await rendered();
    };
    const answers = () => posts.filter((one) => one.url.endsWith('/answer')).map((one) => [one.url, one.body['answer']]);

    await hellos(own, laptop);
    await click('#list .row[data-row="item:1"]');
    await shows(own, 'Desktop work', asking);
    expect(field().type).toBe('password');
    await type('desktop-secret');

    await click('#list .row[data-row="item:env-b/1"]');
    await shows(laptop, 'Laptop work', asking);
    expect(field().value).toBe('');
    await click('.request .qc-primary');
    // Nothing typed for the laptop's request: nothing is sent.
    expect(answers()).toEqual([]);
    await type('laptop-secret');
    await click('.request .qc-primary');
    await vi.waitFor(() => expect(answers()).toEqual([[`${LAPTOP}/v1/conversation/answer`, { q0: 'laptop-secret' }]]));

    // A secret answer is not kept once the page shows another session, so a request of the same ID asked again never shows it.
    await click('#list .row[data-row="item:1"]');
    await shows(own, 'Desktop work', asking);
    expect(field().value).toBe('');
    await type('desktop-secret');
    await click('.request .qc-primary');
    await vi.waitFor(() => expect(answers().at(-1)).toEqual(['/v1/conversation/answer', { q0: 'desktop-secret' }]));

    // The request ends: what was typed for it goes with it.
    act(() => own.emit('session', { session: session() }));
    await rendered();
    act(() => own.emit('session', { session: asking[0] }));
    await rendered();
    expect(field().value).toBe('');
    page.close();
  });

  it("shows no worktree of the computer it left while another's list is read or refused, opens a worktree's work item on the computer that listed it, and reloads onto it", async () => {
    /** Each computer's one repository: the same worktree path, used last by its own work item 1. */
    const listing = (title: string) => ({ repos: [{ name: 'repo', root: 'D:/w', worktrees: [{ path: 'D:/w/a', name: 'a', branch: 'main', head: 'c'.repeat(40), main: true, locked: false, workItem: { id: 1, title, status: 'open' } }] }], errors: [] });
    let laptopList: (reply: { status: number; body: unknown }) => void = () => {};

    // A wide page, which shows Go to this work item as a button in the worktree's strip.
    window.innerWidth = 1920;

    answer = (url) => {
      if (url.includes('/browse/status')) return Promise.resolve({ status: 200, body: { rows: [] } });
      if (url.startsWith('/') && url.includes('/repositories')) return Promise.resolve({ status: 200, body: listing('Desktop work') });
      if (url.startsWith(LAPTOP) && url.includes('/repositories')) return new Promise((resolve) => (laptopList = resolve));
      return undefined;
    };

    const { page, own, laptop } = await start();
    const worktreeTitles = () => [...root.querySelectorAll('[data-action="worktree-go-to"]')].map((one) => one.getAttribute('data-tip'));
    const switchTo = async (address: string) => {
      await click('[data-action="environment-switch"]');
      await click(`.environment-menu [data-value="${address}"]`);
    };

    await hellos(own, laptop);
    await click('.icon-strip [data-action="icon-strip-worktrees"]');
    await vi.waitFor(() => expect(root.querySelector('[data-action="worktree-open"][data-path="D:/w/a"]')).not.toBeNull());
    await click('[data-action="worktree-open"][data-path="D:/w/a"]');
    await vi.waitFor(() => expect(worktreeTitles()).toEqual(['Go to this work item: Desktop work']));

    // The laptop's list is slow, then refused: none of the desktop's worktrees shows meanwhile, nor after.
    await switchTo(LAPTOP);
    expect(root.querySelector('[data-action="worktree-open"]')).toBeNull();
    expect(worktreeTitles()).toEqual([]);
    laptopList({ status: 500, body: { error: 'git failed' } });
    await vi.waitFor(() => expect(root.textContent).toContain('git failed'));
    expect(root.querySelector('[data-action="worktree-open"]')).toBeNull();
    expect(worktreeTitles()).toEqual([]);

    // Read again, it lists the same path, used by the laptop's work item of the same ID, which opens on the laptop.
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await rendered();
    laptopList({ status: 200, body: listing('Laptop work') });
    await vi.waitFor(() => expect(root.querySelector('[data-action="worktree-open"][data-path="D:/w/a"]')).not.toBeNull());
    await click('[data-action="worktree-open"][data-path="D:/w/a"]');
    expect(location.hash).toBe(`#worktrees&p=${encodeURIComponent('D:/w/a')}&e=env-b`);
    await vi.waitFor(() => expect(worktreeTitles()).toEqual(['Go to this work item: Laptop work']));

    // Closed and opened again, it shows the laptop's worktree still, read from the laptop.
    await click('.icon-strip [data-action="icon-strip-worktrees"]');
    await click('.icon-strip [data-action="icon-strip-worktrees"]');
    laptopList({ status: 200, body: listing('Laptop work') });
    await vi.waitFor(() => expect(worktreeTitles()).toEqual(['Go to this work item: Laptop work']));
    expect(location.hash).toBe(`#worktrees&p=${encodeURIComponent('D:/w/a')}&e=env-b`);

    await click('[data-action="worktree-go-to"]');
    expect(posted('/select')).toEqual([`${LAPTOP}/v1/conversation/select`]);
    page.close();

    // A reload of the laptop's worktree address reads the laptop's list, not this computer's.
    history.replaceState(null, '', `#worktrees&p=${encodeURIComponent('D:/w/a')}&e=env-b`);
    posts = [];
    const laptopReads: Array<() => void> = [];

    answer = (url) => {
      if (url.includes('/browse/status')) return Promise.resolve({ status: 200, body: { rows: [] } });
      if (url.startsWith(LAPTOP) && url.includes('/repositories')) return new Promise((resolve) => laptopReads.push(() => resolve({ status: 200, body: listing('Laptop work') })));
      return url.includes('/repositories') ? Promise.resolve({ status: 200, body: listing('Desktop work') }) : undefined;
    };
    Streams.all = [];
    const again = await start();

    await hellos(again.own, again.laptop);
    // Closed and opened again before its list came, the worktree the address named is the one whose changes the laptop is asked for.
    await vi.waitFor(() => expect(laptopReads.length).toBeGreaterThan(0));
    await click('.icon-strip [data-action="icon-strip-worktrees"]');
    await click('.icon-strip [data-action="icon-strip-worktrees"]');
    const reopened = posts.length;

    laptopReads.splice(0).forEach((read) => read());
    await vi.waitFor(() => expect(worktreeTitles()).toEqual(['Go to this work item: Laptop work']));
    await vi.waitFor(() => expect(posts.slice(reopened).some((one) => one.url.startsWith(LAPTOP) && one.url.includes('/changes') && one.url.includes(encodeURIComponent('D:/w/a')))).toBe(true));
    const listed = posts.filter((one) => one.url.includes('/repositories'));

    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((one) => one.url.startsWith(LAPTOP))).toBe(true);
    again.page.close();
  });
});
