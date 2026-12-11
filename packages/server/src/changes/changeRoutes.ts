import { BROWSE_CHANGES, BROWSE_DIFF, BROWSE_FILE, BROWSE_FILE_RAW, BROWSE_SEARCH, BROWSE_STACK, BROWSE_TREE, CHANGES, DIFF, FILE, FILE_RAW, MARK_VIEWED, SEARCH, STACK, TREE } from '@volant/shared/routes/changeRoutes';
import type { FileQuery } from '@volant/shared/routes/changeRoutes';
import type { Route } from '@volant/shared/routes/route';
import { itemTarget } from '../access/tabsTarget.js';
import type { TabsTarget } from '../access/tabsTarget.js';
import type { ScopeRefusal } from '../access/pageScopes.js';
import { handleBrowseFile, handleBrowseRoute, handleFileRoute, handleWorkItemRoute } from '../routes/routeHandler.js';
import type { FileReply, RouteContext, RouteHandler, RouteReply, ScopedOptions } from '../routes/routeHandler.js';
import type { PageChanges } from './changes.js';
import type { PageStack } from './stack.js';
import type { PageTree } from './tree.js';

/** The browser's target for the worktree a read names, once the router checked the page key; why not for a folder outside its bound. */
export type BrowseTargets = (wt: string, context: RouteContext) => Promise<ScopeRefusal | TabsTarget>;

/** Joins a work item's repository route to the handler, for the one of its worktrees that the input names (`wt`). */
function itemRoute<I extends { wt: string }, O>(route: Route<I, O>, handle: (input: I, target: TabsTarget) => Promise<RouteReply<O>>, options: ScopedOptions<I, O> = {}): RouteHandler {
  return handleWorkItemRoute(
    route,
    async (input, scope) => {
      const target = itemTarget(scope, input.wt);

      return 'recheck' in target ? handle(input, target) : target;
    },
    options,
  );
}

/** Joins the browser's twin of a repository route to the same handler, for the worktree the input names when the browser's bound has it. */
function browseRoute<I extends { wt: string }, O>(route: Route<I, O>, targets: BrowseTargets, handle: (input: I, target: TabsTarget) => Promise<RouteReply<O>>): RouteHandler {
  return handleBrowseRoute(route, async (input, context) => {
    const target = await targets(input.wt, context);

    return 'recheck' in target ? handle(input, target) : target;
  });
}

/**
 * The Changes and Files tabs' routes, each read in the worktree its input names: the changes, a diff and a file, the stacked bases, the tree
 * and its search, and in a work item a changed file ticked viewed, or its tick cleared, for every device. Each but `viewed` has a twin under
 * `browse/` for the worktree browser.
 */
export function changeRoutes(changes: PageChanges, stack: PageStack, tree: PageTree, browse: BrowseTargets): RouteHandler[] {
  const search = (input: Record<string, string | undefined>, target: TabsTarget) =>
    tree.search(target, new URLSearchParams(Object.entries(input).filter((entry): entry is [string, string] => entry[0] !== 'wt' && entry[1] !== undefined)));
  const fileRaw = async (input: FileQuery, target: ScopeRefusal | TabsTarget): Promise<FileReply> =>
    'recheck' in target ? changes.fileRaw(target, input.path, input.side, input.from ?? null, input.to ?? null) : target;

  return [
    itemRoute(CHANGES, async ({ from, to }, target) => changes.changes(target, from ?? null, to ?? null)),
    itemRoute(DIFF, async ({ path, sides, from, to, ws }, target) => changes.diff(target, path, sides ?? null, from ?? null, to ?? null, ws ?? null)),
    itemRoute(FILE, async ({ path, side, from, to }, target) => changes.file(target, path, side, from ?? null, to ?? null)),
    handleFileRoute(FILE_RAW, async (input, scope) => fileRaw(input, itemTarget(scope, input.wt))),
    itemRoute(STACK, async ({ refresh }, target) => stack.stack(target, refresh ?? null)),
    itemRoute(TREE, async ({ dir }, target) => tree.tree(target, dir ?? null)),
    itemRoute(SEARCH, async (input, target) => search(input, target)),
    itemRoute(MARK_VIEWED, async (input, target) => changes.viewedCommand(target, input), {
      before: (input, { key }) => changes.ticked(key, input),
      refused: (why, { key }, { opId }) => changes.remember(key, opId, why),
    }),
    browseRoute(BROWSE_CHANGES, browse, async ({ from, to }, target) => changes.changes(target, from ?? null, to ?? null)),
    browseRoute(BROWSE_DIFF, browse, async ({ path, sides, from, to, ws }, target) => changes.diff(target, path, sides ?? null, from ?? null, to ?? null, ws ?? null)),
    browseRoute(BROWSE_FILE, browse, async ({ path, side, from, to }, target) => changes.file(target, path, side, from ?? null, to ?? null)),
    handleBrowseFile(BROWSE_FILE_RAW, async (input, context) => fileRaw(input, await browse(input.wt, context))),
    browseRoute(BROWSE_STACK, browse, async ({ refresh }, target) => stack.stack(target, refresh ?? null)),
    browseRoute(BROWSE_TREE, browse, async ({ dir }, target) => tree.tree(target, dir ?? null)),
    browseRoute(BROWSE_SEARCH, browse, async (input, target) => search(input, target)),
  ];
}
