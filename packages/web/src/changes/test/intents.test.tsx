import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Intent, IntentsView } from '@volant/shared/routes/changeRoutes';
import { IntentOutline, intentsSlice, ordered } from '../intents.js';
import { TreeHandlersContext } from '../../files/repositoryTree.js';
import { newChoices } from '../../files/repositoryModel.js';
import { Store } from '../../shell/store.js';

const intent = (id: number, title: string, risk: Intent['risk'], patch: Partial<Intent> = {}): Intent => ({ id, title, summary: '', risk, invariant: risk === 'high' ? 'Two workers never claim one job' : '', evidence: [], also: [], blocks: 2, parts: [], ...patch });

/** An intents slice over `C:/w`'s list (`list`, All changes unless given), whose reads and commands the server answers with `answers`, in turn. */
function slice(answers: IntentsView[], list: { from: string; to: string } = { from: 'base', to: 'worktree' }) {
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

describe('ordered', () => {
  it('keeps reading order, or puts High, then Medium, then the rest first, each in reading order, with Not grouped first either way', () => {
    const all = [intent(0, 'Not grouped', null), intent(1, 'Contract', 'low'), intent(2, 'Read', 'medium'), intent(3, 'Poll', 'high'), intent(4, 'Tabs', null), intent(5, 'List', 'high')];

    expect(ordered(all, 'reading').map((one) => one.id)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(ordered(all, 'risk').map((one) => one.id)).toEqual([0, 3, 5, 2, 1, 4]);
  });
});

describe('the intent outline', () => {
  it('reads nothing while the diffs are grouped by file, and keeps Group by and Order on this device', async () => {
    const { intents, asked } = slice([{ blocks: 3, grouping: null, running: null, error: null }]);

    await intents.read();
    expect(asked).toEqual([]);

    intents.groupBy('intent');
    intents.order('risk');
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]!.url).toMatch(/\/intents\?pageKey=k&wt=C%3A%2Fw$/);
    expect([localStorage.getItem('volant.changesGroupBy'), localStorage.getItem('volant.changesOrder')]).toEqual(['intent', 'risk']);
    expect(intentsSlice(new Store(), {} as never).get()).toMatchObject({ groupBy: 'intent', order: 'risk' });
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

  it("lists Not grouped first, each intent's risk and parts, and shows the intent chosen", async () => {
    localStorage.setItem('volant.changesGroupBy', 'intent');
    const parts = [{ path: 'docs/product.md', patch: null, additions: 1, deletions: 0, at: 1, of: 2, notes: [] }, { path: 'src/a.ts', patch: null, additions: 1, deletions: 0, at: 1, of: 1, notes: [] }];
    const grouping = { at: Date.now(), model: 'Sonnet 5.5', notGrouped: 1, intents: [intent(0, 'Not grouped', null, { blocks: 1 }), intent(1, 'Read link states', 'high', { parts }), intent(2, 'Colour links', 'low')] };
    const { intents } = slice([{ blocks: 5, grouping, running: null, error: null }]);
    const close = vi.fn();

    await intents.read();
    await outline(intents, close);

    expect(text('.intent-head')).toBe('Grouped just now with Sonnet 5.5 · 1 high · 1 not groupedRegroup');
    expect([...host.querySelectorAll('.intent-row .tree-label')].map((one) => one.textContent)).toEqual(['Not grouped', 'Read link states', 'Colour links']);
    expect([...host.querySelectorAll('.intent-risk')].map((one) => [one.textContent, one.getAttribute('data-tip')])).toEqual([['High', 'Try to break: Two workers never claim one job']]);
    expect([...host.querySelectorAll('[data-action="intent-part"] .tree-sub, [data-action="intent-part"] .tree-description')].map((one) => one.textContent)).toEqual(['1 of 2', 'src']);

    await act(async () => host.querySelector<HTMLElement>('[data-action="intent-part"]')!.click());
    expect(intents.get()).toMatchObject({ shown: 1, jump: { path: 'docs/product.md' } });
    expect(close).toHaveBeenCalled();
  });
});
