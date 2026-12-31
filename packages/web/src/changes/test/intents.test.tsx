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
function slice(answers: (IntentsView | { error: string })[], list: { from: string; to: string } = { from: 'base', to: 'worktree' }, hold: () => Promise<void> | void = () => {}) {
  const asked: { url: string; method: string; body: unknown }[] = [];
  const shown: { wt: string | null } = { wt: 'C:/w' };
  const answer = async (url: string, init?: RequestInit) => {
    asked.push({ url, method: init?.method ?? 'GET', body: init?.body === undefined ? null : JSON.parse(String(init.body)) });
    const next = answers.shift()!;

    return new Response(JSON.stringify(next), { status: 'blocks' in next ? 200 : 409 });
  };
  const intents = intentsSlice(new Store(), {
    repository: { get: () => ({ wt: shown.wt, list }) } as never,
    requests: { fetch: answer as typeof fetch, setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (timer) => clearTimeout(timer as number) },
    key: () => ({ environment: { address: 'http://127.0.0.1:1', own: true, local: true, id: null }, value: 'k' }),
    post: async (name, body) => {
      asked.push({ url: name, method: 'POST', body });
      await hold();
      const next = answers.shift()!;

      return { status: 'blocks' in next ? 200 : 409, body: next as never, failure: null };
    },
  });

  // As while INTENTS shows; the worktree is not known yet, so nothing is read.
  shown.wt = null;
  intents.seen();
  shown.wt = 'C:/w';
  return { intents, asked };
}

const host = document.createElement('div');

afterEach(() => {
  render(null, host);
});

/** Draws the outline as the tree draws it. */
async function outline(intents: ReturnType<typeof slice>['intents'], open = vi.fn()) {
  await act(async () => {
    render(
      <TreeHandlersContext.Provider value={{ toggle: vi.fn(), pin: vi.fn(), option: vi.fn(), search: vi.fn() }}>
        <IntentOutline intents={intents} state={{ ...newChoices(), open: new Set(['intent:1']) } as never} visible={false} open={open} />
      </TreeHandlersContext.Provider>,
      host,
    );
  });
  return host;
}

const text = (selector: string): string => host.querySelector(selector)?.textContent ?? '';

describe('the intent outline', () => {
  it('offers Find intents, and finds them on a press', async () => {
    const { intents, asked } = slice([{ blocks: 3, grouping: null, running: null, error: null }, { blocks: 3, grouping: null, running: { since: Date.now() - 72_000, model: 'Sonnet 5.5' }, error: null }]);

    await intents.read();
    await outline(intents);
    expect(text('.intent-head')).toBe('Find intents');

    await act(async () => host.querySelector<HTMLElement>('[data-action="intents-group"]')!.click());
    await vi.waitFor(() => expect(text('.intent-head')).toMatch(/^Finding intents… 1:1\dCancel$/));
    expect(asked.at(-1)).toEqual({ url: 'intents-group', method: 'POST', body: { wt: 'C:/w', act: 'group' } });
  });

  it('dims Find intents and Cancel until answered, each sent once, and a double click on Find intents never cancels', async () => {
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

  it('says why a read failed, with Retry, which reads again', async () => {
    const { intents, asked } = slice([{ error: 'git is busy.' }, { blocks: 3, grouping: null, running: null, error: null }]);

    await intents.read();
    await outline(intents);
    expect(text('.intent-head')).toBe('git is busy.Retry');

    await act(async () => host.querySelector<HTMLElement>('.intent-act')!.click());
    await vi.waitFor(() => expect(text('.intent-head')).toBe('Find intents'));
    expect(asked.map((one) => one.method)).toEqual(['GET', 'GET']);
  });

  it('finds the intents again on Retry when the request to find them failed', async () => {
    const none = { blocks: 3, grouping: null, running: null, error: null };
    const { intents, asked } = slice([none, { error: 'The server is stopping.' }, { ...none, running: { since: Date.now(), model: '' } }]);
    const press = () => act(async () => host.querySelector<HTMLElement>('.intent-act')!.click());

    await intents.read();
    await outline(intents);
    await press();
    await vi.waitFor(() => expect(text('.intent-head')).toBe('The server is stopping.Retry'));
    await press();
    await vi.waitFor(() => expect(text('.intent-head')).toContain('Finding intents…'));
    expect(asked.map((one) => one.method)).toEqual(['GET', 'POST', 'POST']);
  });

  it('says why finding the intents failed, with Retry, which finds again', async () => {
    const { intents, asked } = slice([{ blocks: 3, grouping: null, running: null, error: 'Claude Code is signed out.' }, { blocks: 3, grouping: null, running: { since: Date.now(), model: '' }, error: null }]);

    await intents.read();
    await outline(intents);
    expect(text('.intent-head')).toBe('Could not find intents: Claude Code is signed out.Retry');

    await act(async () => host.querySelector<HTMLElement>('.intent-act')!.click());
    expect(asked.at(-1)!.body).toEqual({ wt: 'C:/w', act: 'group' });
  });

  it("lists the changes in no intent first, each intent's risk and parts, and opens the heading or part chosen", async () => {
    const parts = [{ path: 'docs/product.md', patch: null, additions: 1, deletions: 0, at: 1, of: 2 }, { path: 'src/a.ts', patch: null, additions: 1, deletions: 0, at: 1, of: 1 }];
    const grouping = { at: Date.now(), model: 'Sonnet 5.5', notGrouped: 1, intents: [intent(0, 'Not in an intent', null, { blocks: 1 }), intent(1, 'Read link states', 'high', { parts }), intent(2, 'Color links', 'low')] };
    const { intents } = slice([{ blocks: 5, grouping, running: null, error: null }]);
    const open = vi.fn();

    await intents.read();
    await outline(intents, open);

    expect(text('.intent-head')).toBe('1 change not in an intentFind again');
    expect([...host.querySelectorAll('.intent-row .tree-label')].map((one) => one.textContent)).toEqual(['Not in an intent', 'Read link states', 'Color links']);
    expect([...host.querySelectorAll('.intent-risk')].map((one) => [one.textContent, one.getAttribute('data-tip')])).toEqual([['High', 'Risk rated by the model']]);
    expect([...host.querySelectorAll('[data-action="intent-part"] .tree-sub, [data-action="intent-part"] .tree-description')].map((one) => one.textContent)).toEqual(['1 of 2', 'src']);

    await act(async () => host.querySelector<HTMLElement>('[data-action="intent-part"]')!.click());
    expect(open).toHaveBeenLastCalledWith(1, 'docs/product.md');

    await act(async () => host.querySelectorAll<HTMLElement>('[data-action="intent-show"]')[2]!.click());
    expect(open).toHaveBeenLastCalledWith(2);
  });
});

describe('the intents page', () => {
  it('brings a heading or part asked for before the view was drawn to the top once it is', async () => {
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
