import { describe, expect, it } from 'vitest';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { consoleFeature } from '../consoleFeature.js';
import type { ConsoleModule, ConsolePorts } from '../consoleFeature.js';
import { conversationKind } from '../../conversation/conversationTab.js';
import type { ConsoleOptions } from '../console.js';
import type { Answer } from '../../connection/request.js';
import { h } from 'preact';
import { mount } from '../../shell/island.js';
import { Panes } from '../../shell/panes.js';
import { Store } from '../../shell/store.js';
import type { PaneContext } from '../../tabs/tabs.js';
import { OTHER, pageKey } from '../../test/pageKeys.js';
import type { PageKey } from '../../connection/environment.js';

const scope: ScopeView = { kind: 'page', key: 'pk', folder: 'D:/w', title: 'Fix it', scopeGen: 3, workItem: null, workItemId: 1, cwd: 'D:/w', worktrees: ['D:/w'], sessionFolder: 'D:/w', sessionId: 's' };
const session = (patch: Partial<SessionView> = {}): SessionView => ({ id: 's', title: 'Task session s', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: [], modes: { active: ['terminal'], switchTo: null, switchRefusal: null }, background: null, context: null, limit: null, ...patch });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// The Console feature built from its ports, the page's key, scope and session, and its panes, no page around it.
describe('the Console feature (consoleFeature.ts)', () => {
  const build = (options: { answer?: Answer; answers?: Answer[]; module?: ConsoleModule | null; key?: PageKey } = {}) => {
    const mounts: Array<{ host: HTMLElement; options: ConsoleOptions; disposed: boolean }> = [];
    const posts: Array<{ name: string; body: Record<string, unknown> }> = [];
    const now = { scope, session: session() as SessionView | null, pool: null as string | null };
    const page = new AbortController();
    let loads = 0;
    const module: ConsoleModule = {
      mount: (host, mountOptions) => {
        const one = { host, options: mountOptions, disposed: false };

        mounts.push(one);
        return { dispose: () => (one.disposed = true) };
      },
    };
    const ports: ConsolePorts = {
      post: async (name, body) => (posts.push({ name, body }), options.answers?.shift() ?? options.answer ?? { status: 200, body: { done: true }, failure: null }),
      newOp: () => `op${posts.length}`,
      EventSource: class {} as unknown as ConsolePorts['EventSource'],
      load: async () => (loads++, options.module === undefined ? module : options.module),
      signal: page.signal,
    };
    const fallback = conversationKind({ choose: () => {} }, () => null);
    const feature = consoleFeature(ports, new Store(), { key: () => options.key ?? pageKey('pk') }, { scope: () => now.scope, session: () => now.session }, { choose: () => {}, closeTab: () => {}, pick: () => {} }, { shown: () => now.pool }, fallback);
    const pane = (): HTMLElement => document.body.appendChild(document.createElement('div'));
    const tree = document.createElement('div');
    /** Draws the console's `Covered`, then the panes with the Console's pane in `host`, or in none, as the page draws them; `other` shows something else. */
    const draw = (host: HTMLElement | null, other: HTMLElement | null = null): void =>
      mount(
        tree,
        [h(feature.Covered, null), h(Panes, {
          hosts: [
            ...(host === null ? [] : [[host, { id: 'console', classes: [], content: h(feature.kind.pane.Pane, { workItemId: 1 }) }] as const]),
            ...(other === null ? [] : [[other, { id: 'other', classes: [], content: h('p', null, 'other') }] as const]),
          ],
        })],
      );

    return { feature, mounts, posts, now, loads: () => loads, pane, draw, tree, page };
  };

  it("mounts the session's console once and moves it to another pane without mounting it again", async () => {
    const { mounts, pane, draw } = build();
    const narrow = pane();
    const column = pane();

    draw(narrow);
    expect(narrow.textContent).toBe('Loading the console…');
    await tick();
    expect(mounts).toHaveLength(1);
    expect(mounts[0]!.options.url).toBe('/v1/conversation/console?pageKey=pk&sessionId=s');

    const host = mounts[0]!.host;

    // A layout change: another pane shows in the first host, and the column shows the Console.
    draw(column, narrow);
    expect(column.contains(host)).toBe(true);
    expect(narrow.textContent).toBe('other');
    expect(mounts).toHaveLength(1);
    expect(mounts[0]!.disposed).toBe(false);
    // A redraw in the same pane keeps it as it is.
    draw(column);
    expect(column.contains(host)).toBe(true);
    expect(mounts).toHaveLength(1);
  });

  it("gives another environment's console its address and a cross-origin cookie, and the page's own its path", async () => {
    const other = build({ key: pageKey('pk', OTHER) });

    other.draw(other.pane());
    await tick();
    expect([other.mounts[0]!.options.url, other.mounts[0]!.options.init]).toEqual(['https://laptop.example.ts.net/v1/conversation/console?pageKey=pk&sessionId=s', { withCredentials: true }]);

    const own = build();

    own.draw(own.pane());
    await tick();
    expect([own.mounts[0]!.options.url, own.mounts[0]!.options.init]).toEqual(['/v1/conversation/console?pageKey=pk&sessionId=s', undefined]);
  });

  it('ends the console once no pane shows it, and with the panes', async () => {
    const { mounts, pane, draw, tree } = build();
    const one = pane();

    draw(one);
    await tick();
    expect(mounts[0]!.disposed).toBe(false);
    draw(null, one);
    expect(mounts[0]!.disposed).toBe(true);
    draw(one);
    await tick();
    expect(mounts).toHaveLength(2);
    mount(tree, null);
    expect(mounts[1]!.disposed).toBe(true);
  });

  it('mounts the console when it shows again after its script loaded while no pane showed it', async () => {
    const { mounts, pane, draw } = build();
    const one = pane();

    draw(one);
    // A pool ticket's pane shows over it before the script loads.
    draw(null, one);
    await tick();
    expect(mounts).toHaveLength(0);
    draw(one);
    await tick();
    expect(mounts).toHaveLength(1);
    expect(one.contains(mounts[0]!.host)).toBe(true);
  });

  it("keeps the console a pool ticket covers for its work item's return, and ends it once the work item shows without it, or with the page", async () => {
    const { mounts, now, pane, draw, page } = build();
    const one = pane();

    draw(one);
    await tick();
    now.pool = 'pool:7';
    draw(null, one);
    expect(mounts[0]!.disposed).toBe(false);
    now.pool = null;
    draw(one);
    await tick();
    expect(mounts).toHaveLength(1);
    expect(one.contains(mounts[0]!.host)).toBe(true);

    now.pool = 'pool:7';
    draw(null, one);
    now.pool = null;
    draw(null, one);
    await tick();
    expect(mounts[0]!.disposed).toBe(true);

    draw(one);
    await tick();
    now.pool = 'pool:7';
    draw(null, one);
    page.abort();
    expect(mounts[1]!.disposed).toBe(true);
  });

  it('mounts a new console for another launch of the session, ending the one before', async () => {
    const { mounts, now, pane, draw } = build();
    const one = pane();

    draw(one);
    await tick();
    now.session = session({ launch: 'L2' });
    draw(one);
    await tick();
    expect(mounts.map((mounted) => mounted.disposed)).toEqual([true, false]);
    expect(one.querySelectorAll('.console')).toHaveLength(1);
  });

  it("types keys through console-input with the page's scope generation then, and says why the server refused them", async () => {
    const refused = build({ answer: { status: 409, body: { error: 'The session was launched again.' }, failure: 'refused' } });
    const typed = build();

    for (const { pane, draw } of [refused, typed]) draw(pane());
    await tick();
    typed.now.scope = { ...scope, scopeGen: 4 };
    expect(await typed.mounts[0]!.options.type('ls\r', { cols: 100, rows: 30 })).toBeNull();
    expect(typed.posts).toEqual([{ name: 'console-input', body: { scopeGen: 4, opId: 'op0', sessionId: 's', launch: 'L', data: 'ls\r', cols: 100, rows: 30 } }]);
    expect(await refused.mounts[0]!.options.type('x', { cols: 80, rows: 24 })).toBe('The session was launched again.');
  });

  it('says why the session has no console, and when the console could not load, loading it again for the next console', async () => {
    const { mounts, now, loads, pane, draw } = build({ module: null });
    const one = pane();

    now.session = session({ conversation: 'none' });
    draw(one);
    expect(one.textContent).toContain('No console is available for this session.');
    expect(loads()).toBe(0);
    now.session = session();
    draw(one);
    await tick();
    expect(one.textContent).toBe('The console could not be loaded. Reload the page to try again.');
    now.session = session({ launch: 'L2' });
    draw(one);
    await tick();
    expect(loads()).toBe(2);
    expect(mounts).toHaveLength(0);
  });
  it("shows a structured session's note and Open in terminal in place of its console, offering to end background work when that refuses it", async () => {
    const { feature, mounts, posts, now, pane, draw } = build({ answers: [{ status: 409, body: { error: 'One background shell runs.', code: 'background-work' }, failure: 'refused' }, { status: 200, body: { switched: true }, failure: null }] });
    const one = pane();
    const button = (action: string) => one.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);

    now.session = session({ modes: { active: ['structured'], switchTo: 'terminal', switchRefusal: null } });
    expect(feature.kind.shows()).toBe(true);
    draw(one);
    await tick();
    expect(mounts).toHaveLength(0);
    expect(one.textContent).toContain('This session runs structured, so it has no console. Open in terminal ends its process and resumes the session in the terminal.');

    button('switch-terminal')!.click();
    await tick();
    await tick();
    expect(posts.at(-1)).toMatchObject({ name: 'switch-mode', body: { scopeGen: 3, sessionId: 's', to: 'terminal' } });
    expect(posts.at(-1)!.body).not.toHaveProperty('endsBackgroundWork');
    expect(one.textContent).toContain('One background shell runs.');

    button('switch-terminal-ending-work')!.click();
    await tick();
    await tick();
    expect(posts.at(-1)).toMatchObject({ name: 'switch-mode', body: { to: 'terminal', endsBackgroundWork: true } });
  });

  it("disables the switch with the session's refusal, and offers Run structured above a terminal session's console", async () => {
    const { feature, mounts, now, pane, draw } = build();
    const one = pane();

    now.session = session({ modes: { active: ['structured'], switchTo: 'terminal', switchRefusal: 'A turn runs.' } });
    draw(one);
    expect(one.querySelector<HTMLButtonElement>('[data-action="switch-terminal"]')!.disabled).toBe(true);
    expect(one.textContent).toContain('A turn runs.');

    const two = pane();

    now.session = session({ modes: { active: ['terminal'], switchTo: 'structured', switchRefusal: null } });
    expect(feature.kind.shows()).toBe(true);
    draw(two);
    await tick();
    expect(two.querySelector('[data-action="switch-structured"]')?.textContent).toBe('Run structured');
    expect(mounts).toHaveLength(1);
  });

  it('closes its tab for the work item and session, lists it in More until reopened, and shows it again for another session, leaving the session running', () => {
    const { feature, now, posts } = build();
    const context: PaneContext = { shown: 'console', layout: 'wide', pick: () => {} };
    const tab = () => feature.kind.tabs(context);
    const more = () => feature.kind.more?.(context) ?? [];

    expect(tab().map((one) => [one.id, one.closable])).toEqual([['console', true]]);
    expect(more()).toEqual([]);

    feature.kind.close?.(tab()[0]!);
    expect(tab()).toEqual([]);
    expect(more().map((one) => one.tab)).toEqual(['console']);
    expect(feature.tabs.keep()).toEqual({ closed: 's' });
    // The session is not ended or written to; the closed tab shows no pane, but the console stays available.
    expect(posts).toEqual([]);
    expect(feature.kind.shows()).toBe(false);
    expect(feature.available()).toBe(true);

    // Opened again, from More's row or an Open console button.
    feature.open();
    expect(tab()).toHaveLength(1);
    expect(more()).toEqual([]);
    expect(feature.tabs.keep()).toEqual({});
    expect(feature.kind.shows()).toBe(true);

    // Kept closed for the work item, and put back from what the device kept.
    feature.kind.close?.(tab()[0]!);
    feature.tabs.restore({}, 1);
    expect(tab()).toHaveLength(1);
    feature.tabs.restore({ closed: 's' }, 1);
    expect(tab()).toEqual([]);
    expect(feature.tabs.valid({ closed: 3 })).toBe(false);

    // Another launch of the same session keeps it closed; another session shows the tab again.
    now.session = session({ launch: 'M' });
    expect(tab()).toEqual([]);
    now.session = session({ id: 't' });
    expect(tab()).toHaveLength(1);
  });
});

