import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Intent, IntentsView } from '@volant/shared/routes/changeRoutes';
import type { DiffModule } from '../../diff/types.js';
import { IntentDiffs, IntentOutline, intentsSlice } from '../intents.js';
import { TreeHandlersContext } from '../../files/repositoryTree.js';
import { newChoices } from '../../files/repositoryModel.js';
import { Store } from '../../shell/store.js';

const intent = (id: number, title: string, risk: Intent['risk'], patch: Partial<Intent> = {}): Intent => ({ id, title, summary: '', risk, blocks: 2, parts: [], ...patch });

/** An intents slice over `C:/w`'s list (`list`, All changes unless given), whose reads and commands the server answers with `answers`, in turn. */
function slice(answers: IntentsView[], list: { from: string; to: string } = { from: 'base', to: 'worktree' }, hold: () => Promise<void> | void = () => {}) {
  const asked: { url: string; method: string; body: unknown }[] = [];
  const answer = async (url: string, init?: RequestInit) => {
    asked.push({ url, method: init?.method ?? 'GET', body: init?.body === undefined ? null : JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(answers.shift()), { status: 200 });
  };
  const intents = intentsSlice(new Store(), {
    repository: { get: () => ({ wt: 'C:/w', list }) } as never,
    requests: { fetch: answer as typeof fetch, setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (timer) => clearTimeout(timer as number) },
    key: () => ({ environment: { address: 'http://127.0.0.1:1', own: true, local: true, id: null }, value: 'k' }),
    post: async (name, body) => {
      asked.push({ url: name, method: 'POST', body });
      await hold();
      return { status: 200, body: answers.shift() as never, failure: null };
    },
  });

  return { intents, asked };
}

const host = document.createElement('div');

afterEach(() => {
  render(null, host);
  localStorage.clear();
});

/** Draws the outline as the tree draws it. */
async function outline(intents: ReturnType<typeof slice>['intents'], close = vi.fn()) {
  await act(async () => {
    render(
      <TreeHandlersContext.Provider value={{ toggle: vi.fn(), pin: vi.fn(), option: vi.fn(), search: vi.fn() }}>
        <IntentOutline intents={intents} state={{ ...newChoices(), open: new Set(['intent:1']) } as never} close={close} />
      </TreeHandlersContext.Provider>,
      host,
    );
  });
  return host;
}

const text = (selector: string): string => host.querySelector(selector)?.textContent ?? '';

describe('the intent outline', () => {
  it('reads nothing while the diffs are grouped by file, and keeps Group by on this device', async () => {
    const { intents, asked } = slice([{ blocks: 3, grouping: null, running: null, error: null }]);

    await intents.read();
    expect(asked).toEqual([]);

    intents.groupBy('intent');
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]!.url).toMatch(/\/intents\?pageKey=k&wt=C%3A%2Fw$/);
    expect(localStorage.getItem('volant.changesGroupBy')).toBe('intent');
    expect(intentsSlice(new Store(), {} as never).get()).toMatchObject({ groupBy: 'intent' });
  });

  it('says a range is not grouped yet, with Group, and groups it on a press', async () => {
    localStorage.setItem('volant.changesGroupBy', 'intent');
    const { intents, asked } = slice([{ blocks: 3, grouping: null, running: null, error: null }, { blocks: 3, grouping: null, running: { since: Date.now() - 72_000, model: 'Sonnet 5.5' }, error: null }]);

    await intents.read();
    await outline(intents);
    expect(text('.intent-head')).toBe('Not grouped yet · 3 changesGroup');

    await act(async () => host.querySelector<HTMLElement>('[data-action="intents-group"]')!.click());
    await vi.waitFor(() => expect(text('.intent-head')).toMatch(/^Grouping 3 changes with Sonnet 5\.5… 1:1\dCancel$/));
    expect(asked.at(-1)).toEqual({ url: 'intents-group', method: 'POST', body: { wt: 'C:/w', act: 'group' } });
  });

  it('dims Group and Cancel until answered, each sent once, and a double click on Group never cancels', async () => {
    localStorage.setItem('volant.changesGroupBy', 'intent');
    const none = { blocks: 3, grouping: null, running: null, error: null };
    let release!: () => void;
    const { intents, asked } = slice([none, { ...none, running: { since: Date.now(), model: 'Sonnet 5.5' } }, none], undefined, () => new Promise((done) => (release = done)));
    const press = (what: string, detail: number) => act(async () => void host.querySelector(`[data-action="intents-${what}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail })));
    const sent = () => asked.flatMap((one) => (one.method === 'POST' ? [(one.body as { act: string }).act] : []));

    await intents.read();
    await outline(intents);

    for (const what of ['group', 'cancel']) {
      const before = sent();

      await press(what, 1);
      await press(what, 1);
      expect([sent(), host.querySelector(`[data-action="intents-${what}"]`)!.hasAttribute('data-working')]).toEqual([[...before, what], true]);
      await act(async () => release());
      await vi.waitFor(() => expect(host.querySelector(`[data-action="intents-${what}"]`)).toBeNull());
      expect(host.querySelector('[data-working]')).toBeNull();
      // The second click of a double click lands on the button that took its place.
      await press(what === 'group' ? 'cancel' : 'group', 2);
      expect(sent()).toEqual([...before, what]);
    }
  });

  it('reads All changes\' grouping whatever range the list shows, and keeps it when the list shows another range', async () => {
    localStorage.setItem('volant.changesGroupBy', 'intent');
    const list = { from: 'HEAD', to: 'worktree' };
    const grouping = { at: Date.now(), model: 'Sonnet 5.5', notGrouped: 0, intents: [intent(1, 'Read link states', 'low')] };
    const { intents, asked } = slice([{ blocks: 2, grouping, running: null, error: null }, { blocks: 2, grouping, running: null, error: null }], list);

    await intents.read();
    expect(asked[0]!.url).toMatch(/\/intents\?pageKey=k&wt=C%3A%2Fw$/);
    expect(intents.get().view?.grouping?.intents.map((one) => one.title)).toEqual(['Read link states']);

    // Back on All changes the grouping is the one read, shown at once while it is read again.
    Object.assign(list, { from: 'base' });
    const reading = intents.read();

    expect(intents.get().view?.grouping?.intents.map((one) => one.title)).toEqual(['Read link states']);
    await reading;
  });

  it('says why a grouping failed, with Retry', async () => {
    localStorage.setItem('volant.changesGroupBy', 'intent');
    const { intents } = slice([{ blocks: 3, grouping: null, running: null, error: 'Claude Code is signed out.' }]);

    await intents.read();
    await outline(intents);
    expect(text('.intent-head')).toBe('Could not group: Claude Code is signed out.Retry');
  });

  it("lists Not grouped first, each intent's risk and parts, and brings the heading or part chosen to the top", async () => {
    localStorage.setItem('volant.changesGroupBy', 'intent');
    const parts = [{ path: 'docs/product.md', patch: null, additions: 1, deletions: 0, at: 1, of: 2 }, { path: 'src/a.ts', patch: null, additions: 1, deletions: 0, at: 1, of: 1 }];
    const grouping = { at: Date.now(), model: 'Sonnet 5.5', notGrouped: 1, intents: [intent(0, 'Not grouped', null, { blocks: 1 }), intent(1, 'Read link states', 'high', { parts }), intent(2, 'Color links', 'low')] };
    const { intents } = slice([{ blocks: 5, grouping, running: null, error: null }]);
    const close = vi.fn();

    await intents.read();
    await outline(intents, close);

    expect(text('.intent-head')).toBe('Grouped just now with Sonnet 5.5 · 1 high · 1 not groupedRegroup');
    expect([...host.querySelectorAll('.intent-row .tree-label')].map((one) => one.textContent)).toEqual(['Not grouped', 'Read link states', 'Color links']);
    expect([...host.querySelectorAll('.intent-risk')].map((one) => [one.textContent, one.getAttribute('data-tip')])).toEqual([['High', 'Risk rated by the model']]);
    expect([...host.querySelectorAll('[data-action="intent-part"] .tree-sub, [data-action="intent-part"] .tree-description')].map((one) => one.textContent)).toEqual(['1 of 2', 'src']);

    await act(async () => host.querySelector<HTMLElement>('[data-action="intent-part"]')!.click());
    expect(intents.get().jump).toEqual({ intent: 1, path: 'docs/product.md' });
    expect(close).toHaveBeenCalled();

    await act(async () => host.querySelectorAll<HTMLElement>('[data-action="intent-show"]')[2]!.click());
    expect(intents.get().jump).toEqual({ intent: 2 });
  });
});

describe('the intents page', () => {
  it('brings a heading or part asked for before the view was drawn to the top once it is', async () => {
    localStorage.setItem('volant.changesGroupBy', 'intent');
    const grouping = { at: Date.now(), model: 'Sonnet 5.5', notGrouped: 0, intents: [intent(1, 'Read link states', 'low')] };
    const { intents } = slice([{ blocks: 2, grouping, running: null, error: null }]);
    const scrolled: unknown[] = [];
    let loaded: (module: DiffModule) => void = () => undefined;
    const loadDiff = () => new Promise<DiffModule>((resolve) => (loaded = resolve));

    await intents.read();
    await act(async () => render(<IntentDiffs intents={intents} shown={{ layout: 'stacked', wrap: true } as never} loadDiff={loadDiff} onLine={vi.fn()} />, host));
    await act(async () => intents.show(1, 'src/a.ts'));
    await act(async () => loaded({ mountIntents: () => ({ scrollTo: (...args: unknown[]) => scrolled.push(args), set: vi.fn(), dispose: vi.fn() }) } as unknown as DiffModule));

    expect(scrolled).toEqual([[1, 'src/a.ts']]);
    expect(intents.get().jump).toBeNull();
  });
});
