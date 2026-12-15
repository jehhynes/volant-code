// The change routes called by page key through their handlers in `changeRoutes`, as the router calls them once the caller's checks pass: each
// parses its query, then the router checks the page's scope and the handler reads.
import { CHANGES, DIFF, FILE, FILE_RAW, MARK_VIEWED, SEARCH, STACK, TREE } from '@volant/shared/routes/changeRoutes';
import type { ViewedTick } from '@volant/shared/routes/changeRoutes';
import type { PageScope, ScopeSource } from '../../access/pageScopes.js';
import type { RouteHandler } from '../../routes/routeHandler.js';
import { changeRoutes } from '../changeRoutes.js';
import type { BaseSources } from '../changeRoutes.js';
import { PageChanges } from '../changes.js';
import type { PageChangesDeps, Ticked } from '../changes.js';
import { PageStack } from '../stack.js';
import type { PageStackDeps } from '../stack.js';
import { PageTree } from '../tree.js';
import type { PageTreeDeps } from '../tree.js';

/** A page's scope as a test gives it: without `worktrees`, its only worktree is `cwd`, the session's folder. */
export type TestScope = Omit<PageScope, 'worktrees'> & Partial<Pick<PageScope, 'worktrees'>>;

/** The pages' scopes as a test gives them. */
export interface Scopes {
  isPage(key: string): boolean;
  scope(key: string): TestScope | null;
}

/** A test's scope as the page scopes give it. */
export function fullScope(scope: TestScope | null): PageScope | null {
  if (scope === null || scope.worktrees !== undefined) {
    return scope as PageScope | null;
  }

  return { ...scope, worktrees: scope.cwd === null ? [] : [scope.cwd], ...(scope.cwd === null ? {} : { sessionFolder: scope.cwd }) };
}

/** The router's view of the pages' scopes, with every session in the store. */
const sourceOf = (scopes: Scopes): ScopeSource => ({ isPage: (one) => scopes.isPage(one), scope: (one) => fullScope(scopes.scope(one)), storedSession: () => 'current' });

/**
 * The page `key`'s request to `route`, its query's parameters named as the route reads them, an absent or null one left out; a query that names
 * no worktree reads the scope's first.
 */
function caller(handlers: RouteHandler[], scopes: Scopes) {
  return <R>(route: RouteHandler['route'], key: string, query: Record<string, unknown>): Promise<R> => {
    const wt = fullScope(scopes.scope(key))?.worktrees[0];
    const given = Object.fromEntries(Object.entries({ ...query, wt: query['wt'] ?? wt }).filter(([, value]) => value !== undefined && value !== null));

    return handlers.find((one) => one.route === route)!.answer(given, { key, remote: false, scopes: sourceOf(scopes) }) as Promise<R>;
  };
}

/** The browser's bound in a test that reads a work item's worktree: no folder. */
const NO_BROWSER = async () => ({ status: 403 as const, body: { error: 'No browser in this test.' } });

type Answer<M extends (...args: never[]) => unknown> = Awaited<ReturnType<M>>;

/** A `PageChanges` whose reads and ticks are called by page key. */
export function keyedChanges(deps: PageChangesDeps & Scopes & { sources?: BaseSources }) {
  const changes = new PageChanges(deps);
  const call = caller(changeRoutes(changes, {} as PageStack, {} as PageTree, NO_BROWSER, deps.sources), deps);

  return {
    changes: (key: string, from?: unknown, to?: unknown, wt?: string) => call<Answer<PageChanges['changes']>>(CHANGES, key, { from, to, wt }),
    diff: (key: string, path: unknown, sides?: unknown, from?: unknown, to?: unknown, ws?: unknown, wt?: string, moves?: unknown) => call<Answer<PageChanges['diff']>>(DIFF, key, { path, sides, from, to, ws, wt, moves }),
    file: (key: string, path: unknown, side: unknown, from?: unknown, to?: unknown, wt?: string) => call<Answer<PageChanges['file']>>(FILE, key, { path, side, from, to, wt }),
    fileRaw: (key: string, path: unknown, side: unknown, from?: unknown, to?: unknown, wt?: string) => call<Answer<PageChanges['fileRaw']>>(FILE_RAW, key, { path, side, from, to, wt }),
    viewedCommand: ({ pageKey, ...tick }: Omit<ViewedTick, 'wt'> & { wt?: string; pageKey: string }) => call<Ticked>(MARK_VIEWED, pageKey, tick),
  };
}

/** A `PageTree` whose reads are called by page key. */
export function keyedTree(deps: PageTreeDeps & Scopes) {
  const call = caller(changeRoutes({} as PageChanges, {} as PageStack, new PageTree(deps), NO_BROWSER), deps);

  return {
    tree: (key: string, dir?: string | null, wt?: string) => call<Answer<PageTree['tree']>>(TREE, key, { dir, wt }),
    search: (key: string, query: URLSearchParams) => call<Answer<PageTree['search']>>(SEARCH, key, Object.fromEntries(query)),
  };
}

/** A `PageStack` whose read is called by page key. */
export function keyedStack(deps: PageStackDeps & Scopes & { sources?: BaseSources }) {
  const call = caller(changeRoutes({} as PageChanges, new PageStack(deps), {} as PageTree, NO_BROWSER, deps.sources), deps);

  return { stack: (key: string, refresh?: unknown, wt?: string) => call<Answer<PageStack['stack']>>(STACK, key, { refresh, wt }) };
}
