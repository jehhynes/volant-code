import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { PROTOCOL } from '@volant/shared/routes/pageRoutes';
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import { startPage } from '../main.js';
import { rendered } from './rendered.js';
import { FakeSource, listGroup, listRow, message, scope, serverAnswer, session } from './pageFixtures.js';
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

const header = (project: string): PageHeader => ({ notices: [], sources: [], repos: [], schedules: [], autoStart: true, providers: [], project: { key: project, name: project === 'acme' ? 'ACME' : 'Home lab', managedBy: null } });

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
    vi.restoreAllMocks();
  });

  const start = async () => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      // The laptop answers its handshake with the ID it paired with and this build's protocol.
      const body = url === `${LAPTOP}/page/ping` ? { build: '', signedIn: true, environment: 'env-b', protocol: PROTOCOL } : serverAnswer(url, init);

      return { status: 200, ok: true, json: async () => body, text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: Streams as unknown as typeof EventSource, now: () => 10_000, standalone: () => false });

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
  const shows = async (stream: Streams, title: string) => {
    const shown = { ...scope, title, workItem: { ...scope.workItem, title } };

    act(() => stream.emit('scope', { scope: shown }));
    act(() => stream.emit('hello', { key: 'k', scope: shown, sessions: [session()], items: [], more: false, state: null, artifacts: [] }));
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
    expect(root.querySelector('#list .row.selected')?.getAttribute('data-row')).toBe('item:env-b/1');

    await click('#list .row[data-row="item:1"]');
    expect(posted('/select')).toEqual([`${LAPTOP}/v1/conversation/select`, '/v1/conversation/select']);
    expect(location.hash).toBe('#w=1');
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

  it("announces another environment's needs-you alert, naming its project when the page reaches two, and opens it there", async () => {
    const { page, own, laptop } = await start();

    await hellos(own, laptop, { own: 'acme', laptop: 'home' });
    // The page shows its own environment's project; the laptop's rows wait under the other.
    expect([...root.querySelectorAll('#list .row')].map((row) => row.getAttribute('data-row'))).toEqual(['item:1']);

    act(() => laptop.emit('needs', { items: [{ workItemId: 1, message: 'Volant Code: Laptop work needs you' }] }));
    await rendered();
    expect(root.querySelector('.toast.info .toast-open')?.textContent).toBe('Home lab: Laptop work needs you');

    await click('.toast.info .toast-open');
    expect(posted('/select')).toEqual([`${LAPTOP}/v1/conversation/select`]);
    expect([...root.querySelectorAll('#list .row')].map((row) => row.getAttribute('data-row'))).toEqual(['item:env-b/1']);
    page.close();
  });

  it("tells each environment the page's focus once its stream is live", async () => {
    const { page, own, laptop } = await start();

    await hellos(own, laptop);
    await vi.waitFor(() => expect(posted('/page-focus')).toEqual(expect.arrayContaining(['/v1/conversation/page-focus', `${LAPTOP}/v1/conversation/page-focus`])));
    page.close();
  });

  it("puts a message another environment did not send back in its own work item's draft there, not in the one shown", async () => {
    const { page, own, laptop } = await start();

    await hellos(own, laptop);
    await click('#list .row[data-row="item:1"]');
    await shows(own, 'Desktop work');
    act(() => laptop.emit('message', { message: { ...message('m9', 9, { text: 'Laptop words', delivery: 'not-sent', workItemId: 1 }) }, giveBack: true }));
    await rendered();
    expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!.value).toBe('');
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)).toEqual({ 'env-b/1': 'Laptop words' });
    page.close();
  });
});
