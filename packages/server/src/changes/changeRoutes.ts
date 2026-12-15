import { BASE_QUERY_EXPECTED, BROWSE_CHANGES, BROWSE_DIFF, BROWSE_FILE, BROWSE_FILE_RAW, BROWSE_SEARCH, BROWSE_STACK, BROWSE_TREE, CHANGES, DIFF, FILE, FILE_RAW, GROUP_INTENTS, INTENTS, MARK_VIEWED, RANGE_EXPECTED, SEARCH, STACK, TREE } from '@volant/shared/routes/changeRoutes';
import type { FileQuery, ViewBase } from '@volant/shared/routes/changeRoutes';
import { validBaseName } from '@volant/domain/git/baseName';
import { pathKeyOn } from '../db/work.js';
import type { Bases } from './baseRef.js';
import type { Route } from '@volant/shared/routes/route';
import { itemTarget } from '../access/tabsTarget.js';
import type { TabsTarget } from '../access/tabsTarget.js';
import type { ScopeRefusal } from '../access/pageScopes.js';
import { handleBrowseFile, handleBrowseRoute, handleFileRoute, handleWorkItemRoute } from '../routes/routeHandler.js';
import type { FileReply, RouteContext, RouteHandler, RouteReply, ScopedOptions } from '../routes/routeHandler.js';
import { parseRange } from './changes.js';
import type { PageChanges } from './changes.js';
import type { IntentGroups } from './intentGroups.js';
import type { PageStack } from './stack.js';
import type { PageTree } from './tree.js';

/** The browser's target for the worktree a read names, once the router checked the page key; why not for a folder outside its bound. */
export type BrowseTargets = (wt: string, context: RouteContext) => Promise<ScopeRefusal | TabsTarget>;

/** Where a read's bases come from: the base a work item's view of a worktree keeps, and the one Settings names for its repository. */
export interface BaseSources {
  /** Each worktree's base override a work item keeps (`worktreeViews.baseOverride`), by its path. */
  stored(workItemId: number): ReadonlyMap<string, string>;
  repository(folder: string): Promise<string | null>;
}

const NO_SOURCES: BaseSources = { stored: () => new Map(), repository: async () => null };

/** The bases of a work item's read: its view's stored override, never one a request names, and its repository's. */
export async function itemBases(sources: BaseSources, target: Pick<TabsTarget, 'workItemId' | 'folder'>): Promise<Bases> {
  const key = pathKeyOn();
  const stored = target.workItemId === null ? undefined : [...sources.stored(target.workItemId)].find(([path]) => key(path) === key(target.folder))?.[1];

  return { view: stored ?? null, repository: await sources.repository(target.folder) };
}

/** The bases of a browser read: the `base` the page keeps, checked as a branch name, and the repository's; why not for any other `base`. */
async function browseBases(sources: BaseSources, target: TabsTarget, input: ViewBase): Promise<Bases | { status: 400; body: { error: string } }> {
  if (input.base !== undefined && !validBaseName(input.base)) {
    return { status: 400, body: { error: BASE_QUERY_EXPECTED } };
  }

  return { view: input.base ?? null, repository: await sources.repository(target.folder) };
}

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
export function changeRoutes(changes: PageChanges, stack: PageStack, tree: PageTree, browse: BrowseTargets, sources: BaseSources = NO_SOURCES, intents: IntentGroups | null = null): RouteHandler[] {
  const search = (input: Record<string, string | undefined>, target: TabsTarget) =>
    tree.search(target, new URLSearchParams(Object.entries(input).filter((entry): entry is [string, string] => entry[0] !== 'wt' && entry[1] !== undefined)));
  const fileRaw = async (input: FileQuery, target: ScopeRefusal | TabsTarget, bases: (target: TabsTarget) => Promise<Bases | { status: 400; body: { error: string } }>): Promise<FileReply> => {
    if (!('recheck' in target)) {
      return target;
    }

    const read = await bases(target);

    return 'status' in read ? read : changes.fileRaw(target, input.path, input.side, input.from ?? null, input.to ?? null, read);
  };
  /** Runs a browser read with its bases, or answers why its `base` is refused. */
  const browsing = async <T>(target: TabsTarget, input: ViewBase, read: (bases: Bases) => Promise<RouteReply<T>>): Promise<RouteReply<T>> => {
    const bases = await browseBases(sources, target, input);

    return 'status' in bases ? bases : read(bases);
  };
  const item = (target: TabsTarget) => itemBases(sources, target);
  /** A work item's grouping by intent of the range its input names: read, or grouped or cancelled. */
  const grouping = async (input: { from?: string; to?: string; act?: 'group' | 'cancel' }, target: TabsTarget) => {
    const range = parseRange(input.from ?? null, input.to ?? null);

    if (range === null || intents === null || target.workItemId === null) {
      return { status: 400 as const, body: { error: RANGE_EXPECTED } };
    }

    const bases = await item(target);
    // The page may have moved on while the bases were read; a command acts only on the work item it still shows.
    const moved = target.recheck();

    if (moved !== null) {
      return moved;
    }

    const acted = input.act === 'cancel' ? (intents.cancel(target.workItemId, target.folder), null) : input.act === 'group' ? await intents.group(target.workItemId, target.folder, range, bases) : null;

    return acted === null ? intents.view(target.workItemId, target.folder, range, bases).then((view) => target.recheck() ?? view) : { status: 409 as const, body: acted };
  };

  return [
    itemRoute(CHANGES, async ({ from, to }, target) => changes.changes(target, from ?? null, to ?? null, await item(target))),
    itemRoute(DIFF, async ({ path, sides, from, to, ws, moves }, target) => changes.diff(target, path, sides ?? null, from ?? null, to ?? null, ws ?? null, await item(target), moves ?? null)),
    itemRoute(FILE, async ({ path, side, from, to }, target) => changes.file(target, path, side, from ?? null, to ?? null, await item(target))),
    handleFileRoute(FILE_RAW, async (input, scope) => fileRaw(input, itemTarget(scope, input.wt), item)),
    itemRoute(STACK, async ({ refresh }, target) => stack.stack(target, refresh ?? null, await item(target))),
    itemRoute(TREE, async ({ dir }, target) => tree.tree(target, dir ?? null)),
    itemRoute(SEARCH, async (input, target) => search(input, target)),
    itemRoute(INTENTS, grouping),
    itemRoute(GROUP_INTENTS, grouping),
    itemRoute(MARK_VIEWED, async (input, target) => changes.viewedCommand(target, input, await item(target)), {
      before: (input, { key }) => changes.ticked(key, input),
      refused: (why, { key }, { opId }) => changes.remember(key, opId, why),
    }),
    browseRoute(BROWSE_CHANGES, browse, async (input, target) => browsing(target, input, (bases) => changes.changes(target, input.from ?? null, input.to ?? null, bases))),
    browseRoute(BROWSE_DIFF, browse, async (input, target) => browsing(target, input, (bases) => changes.diff(target, input.path, input.sides ?? null, input.from ?? null, input.to ?? null, input.ws ?? null, bases, input.moves ?? null))),
    browseRoute(BROWSE_FILE, browse, async (input, target) => browsing(target, input, (bases) => changes.file(target, input.path, input.side, input.from ?? null, input.to ?? null, bases))),
    handleBrowseFile(BROWSE_FILE_RAW, async (input, context) => fileRaw(input, await browse(input.wt, context), (target) => browseBases(sources, target, input))),
    browseRoute(BROWSE_STACK, browse, async (input, target) => browsing(target, input, (bases) => stack.stack(target, input.refresh ?? null, bases))),
    browseRoute(BROWSE_TREE, browse, async ({ dir }, target) => tree.tree(target, dir ?? null)),
    browseRoute(BROWSE_SEARCH, browse, async (input, target) => search(input, target)),
  ];
}
