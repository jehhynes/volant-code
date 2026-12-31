// The Changes and Files tabs: the repository slice both read, each tab's own slice and
// component, kept following the page's work item and read again when the worktree may have changed. It builds the three slices in the page's
// store, which it hands to their owners and keeps no further.
import { MARK_VIEWED } from '@volant/shared/routes/changeRoutes';
import { WORKTREE_BASE } from '@volant/shared/routes/worktreeRoutes';
import { t } from '../language/pageTexts.js';
import { changesSlice } from '../changes/changesSlice.js';
import { intentsSlice } from '../changes/intents.js';
import { changesKind } from '../changes/changesTabs.js';
import { viewedTicks } from '../changes/viewedTicks.js';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { selectedKey } from '../connection/environment.js';
import type { Answer, RequestDeps } from '../connection/request.js';
import type { ComposerFeature } from '../conversation/composerFeature.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import type { Documents } from '../documents/documents.js';
import { filesKind, filesSlice } from './files.js';
import { shownPath } from './localLinks.js';
import { repository } from './repository.js';
import { ALL_CHANGES, rangeStart } from './repositoryModel.js';
import { ITEM_ROUTES } from './repoTarget.js';
import { worktrees, WORKTREES_POLL_MS } from './worktrees.js';
import type { PanePorts } from './repositoryPane.js';
import type { Machine } from '../connection/machineIcon.js';
import type { PageMoments } from '../shell/moments.js';
import { routeWith } from '../shell/route.js';
import type { Route } from '../shell/route.js';
import type { Store } from '../shell/store.js';
import { inTabWindow } from '../shell/tabWindow.js';
import { showToast } from '../shell/toast.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { TabKind } from '../tabs/tabs.js';
import type { TabSetPart } from '../tabs/tabSets.js';
import type { DiffModule } from '../diff/types.js';
import { soon } from '../shell/soon.js';

/** What the Changes and Files tabs take from the page's environment. */
export interface RepositoryPorts {
  /** The page's store, which the repository's, the Changes tab's and the Files tab's slices are added to. */
  store: Store;
  /** The stream's events, once the page applied each. */
  moments: Pick<PageMoments, 'event'>;
  requests: RequestDeps;
  /** Posts a page command with the page key. */
  post: Post<Answer>;
  newOp(): string;
  /** Opens a tab of the shown work item in a window of its own (tabWindow.ts). */
  openTabWindow(tab: Pick<Route, 't' | 'with'>): unknown;
  /** Loads the diff viewer's modules; resolves null when they cannot load. */
  loadDiff(): Promise<DiffModule | null>;
  /** Ends the tabs' listeners and their poll with the page. */
  signal: AbortSignal;
  /** How often the Files tab's file on disk is read again while in view. */
  pollMs: number;
  /** The machine that holds the work item, which REPOSITORIES names while two or more run a checked project; null otherwise. */
  machine?(): Machine | null;
}

/** The owners whose selectors the tabs read and whose commands they call, each passed whole. */
export interface RepositoryOwners {
  /** The page key, and whether this is this computer's page, which can open a file in VS Code. */
  connection: Pick<ConnectionSlice, 'key' | 'local' | 'subscribe' | 'id'>;
  /** The work item shown, its folder and scope generation, and its session. */
  session: Pick<SessionSlice, 'scope' | 'session' | 'subscribe'>;
  /** Shows a kind's tab, as the operator's choice, and says which kind's pane the page shows. */
  tabs: Pick<TabCommands, 'take' | 'show' | 'showing' | 'asFallback'>;
  /** Quote puts lines at the end of the message being written. */
  composer: Pick<ComposerFeature, 'quote'>;
  /** Whether the browser, Server or Settings covers the work item's tabs. */
  away?(): boolean;
  /** Parts built after the repository tabs: opening a file in its own file tab. */
  parts(): { documents: Pick<Documents, 'openFile'> };
}

const textOrNull = (value: unknown): boolean => value === null || typeof value === 'string';

/** Whether a kept tab set's fields of the Changes and Files tabs are well formed: whether each was open, and the file it was at. */
export const validRepositoryTabs = (set: Readonly<Record<string, unknown>>): boolean => typeof set['changes'] === 'boolean' && textOrNull(set['changesFile']) && typeof set['filesTab'] === 'boolean' && textOrNull(set['filesFile']);

/** The Changes and Files tabs: their kinds, their part of a work item's kept tabs, and what the page asks of them by name. */
export function repositoryFeature(ports: RepositoryPorts, owners: RepositoryOwners) {
  const { store, requests } = ports;
  const { connection, session } = owners;
  let module: Promise<DiffModule | null> | null = null;
  // The diff viewer's module, loaded once for the diffs and both file views, and tried again after it failed to load.
  const loadDiff = (): Promise<DiffModule | null> => {
    module ??= ports.loadDiff();
    return module.then((loaded) => {
      if (loaded === null) {
        module = null;
      }

      return loaded;
    });
  };
  const key = connection.key;
  /** Set while the tabs follow the scope, so a selection the follow moves is not followed twice. */
  let following = false;
  /** The work item and worktree the browser's Go to this work item asked for, until the page shows that work item. */
  let wanted: { workItemId: number; path: string } | null = null;
  /**
   * Set from a move of the tabs until the task's microtasks run: a stream event's draw can follow the work item before the session's
   * subscriber sees the event, and the move has read the tabs already.
   */
  let movedNow = false;
  const list = worktrees(store, {
    requests,
    key,
    post: ports.post,
    newOp: ports.newOp,
    scope: session.scope,
    // Shown means drawn: not under the browser, Server or Settings, which keep the tab chosen behind them.
    inView: () => document.visibilityState === 'visible' && !(owners.away?.() ?? false) && (owners.tabs.showing() === changesTab || owners.tabs.showing() === filesTab),
    selected: () => {
      if (!following) {
        followItem();
      }
    },
    fail: (error) => repo.fail(error),
    changed: async () => {
      files.refreshFile(false);

      if (changes.get().open) {
        await changes.refresh();
      } else if (files.get().open) {
        await repo.readTree();
      }
    },
  });
  const repo = repository(store, {
    requests,
    routes: ITEM_ROUTES,
    key,
    listRead: () => {
      ticks.listRead();
      changes.listRead();
      void intents.read();
    },
    stale: () => changes.setRange(ALL_CHANGES),
    folderOpen: (dir) => files.folderOpen(dir),
    gone: () => void list.read(),
    wants: () => ({ list: changes.get().open, tree: changes.get().open || files.get().open }),
    // The tabs keep showing the worktree before until the one chosen has been read, and drop what they held of it in the same change.
    switched: () => {
      intents.reset();
      changes.worktreeMoved();
      files.folderMoved();
    },
  });
  const tab = { repository: repo, requests, key, quote: (text: string) => owners.composer.quote(text) };
  const intents = intentsSlice(store, { repository: repo, requests, key, post: ports.post });
  const panePorts: PanePorts = {
    key,
    loadDiff,
    place: () => ({ key: selectedKey(key(), session.scope()), wt: repo.get().wt ?? '', route: ITEM_ROUTES.fileRaw }),
    worktrees: () => {
      const rows = list.get().rows;

      // The choice shows at once, while the tabs still show the worktree before until it has been read.
      return rows === null ? null : { rows, selected: list.selected(), machine: ports.machine?.() ?? null, choose: (path) => void list.choose(path) };
    },
  };
  /**
   * Shows Changes or Files where it is, when that is not this page's strip: a window the operator moved it to, or, from a tab window, which shows
   * its one tab, a window of its own. False when it shows here.
   */
  const elsewhere = (id: 'changes' | 'files', route: Pick<Route, 't' | 'with'>): boolean => {
    if (!inTabWindow()) return owners.tabs.take(id, route);

    ports.openTabWindow(route);
    return true;
  };
  const openDiskFile = (path: string, line: number | null): void => {
    if (!elsewhere('files', { t: 'files', with: routeWith({ p: path, l: line }) })) files.openDiskFile(path, line);
  };
  /** Whether the Changes tab is open only as the column's fallback (`openAsFallback`), so the work item's kept tabs do not open it, and read it, again. */
  let fallback = false;
  const changes = changesSlice(store, {
    ...tab,
    local: connection.local,
    show: () => {
      fallback = false;
      owners.tabs.show(changesTab);
    },
    openDiskFile: (path, line) => openDiskFile(path, line),
    // The work item's server keeps the view's base for every device, which the other pages read again on its event.
    setBase: (base) => {
      const scope = session.scope();
      const wt = repo.get().wt;

      if (scope === null || scope.workItemId === null || wt === null) {
        return;
      }

      // What was read against the base before goes at the press; a refusal reads it again.
      dropBase();
      void call(ports.post, WORKTREE_BASE, { scopeGen: scope.scopeGen, opId: ports.newOp(), workItemId: scope.workItemId, path: wt, base }).then(async (answered) => {
        await rebase();
        if ('failed' in answered) repo.fail(String(answered.failed.body['error'] ?? t('files.baseFailed.error')));
      });
    },
  });
  /** Drops what was read against the base before, a read on its way too. */
  const dropBase = (): void => {
    repo.rebased(null);
    intents.reset();
  };
  /** The view's base changed: the lists and trees read against the base before are read again. */
  const rebase = async (): Promise<void> => {
    dropBase();

    if (changes.get().open) {
      await changes.refresh();
    } else if (files.get().open) {
      await repo.readTree();
    }
  };
  const ticks = viewedTicks({
    repository: repo,
    changes,
    scope: () => ({ pageKey: connection.key()?.value ?? null, scopeGen: session.scope()?.scopeGen ?? -1 }),
    // With the page key the tick was clicked under, not the one the page has when a queued tick goes.
    markViewed: ({ pageKey, ...tick }) => call((name, body, options) => ports.post(name, { ...body, pageKey }, options), MARK_VIEWED, { opId: ports.newOp(), ...tick }),
    workItemId: () => session.scope()?.workItemId ?? null,
    tickKey: () => {
      const wt = repo.get().wt;
      const scope = session.scope();

      return wt === null || scope === null ? null : wt === scope.sessionFolder ? '' : wt;
    },
  });
  const files = filesSlice(store, {
    ...tab,
    show: () => owners.tabs.show(filesTab),
    inView: () => document.visibilityState === 'visible' && owners.tabs.showing() === filesTab,
    openDiff: (path, range) => {
      if (elsewhere('changes', { t: 'changes', with: routeWith({ f: path, r: rangeStart(range) }) })) return;

      changes.setRange(range);
      changes.openChanges(path);
    },
    openTab: (path, line) => owners.parts().documents.openFile(path, line),
    refresh: () => void changes.refresh(true),
  });
  /**
   * Follows the work item shown and its selected worktree, as the file tabs do: a reconnect's new page key or scope generation keeps them, and
   * so does a new session of the same work item, as an approval, a retry or a reopen starts. Another work item drops both tabs and what they
   * read; another worktree of the same one keeps the tabs open and reads there anew. True when either moved.
   */
  const followItem = (): boolean => {
    const pageKey = connection.key();
    const scope = session.scope();

    // The browser's Go to this work item: once the page shows the work item, its worktree is picked when the work item lists it, and the
    // Changes tab shows.
    if (wanted !== null && scope !== null && scope.workItemId === wanted.workItemId) {
      const { path } = wanted;
      // Only the exact folder is picked: a spelling that differs could be another folder where paths keep case.
      const listed = scope.worktrees.find((one) => one.replaceAll('\\', '/') === path.replaceAll('\\', '/'));

      wanted = null;
      soon(() => {
        // A pick, so the tabs stay on it through newer reports.
        if (listed !== undefined && list.get().pick !== listed) {
          void list.choose(listed);
        }

        changes.openChanges(null);
      });
    }

    following = true;

    try {
      list.follow();
    } finally {
      following = false;
    }

    const wt = list.selected();
    // Without a worktree, as before a ticket's first session, there is nothing to read.
    const moved = repo.follow(scope === null || pageKey === null || scope.workItemId === null || wt === null ? null : { kind: 'item', workItemId: scope.workItemId, wt, environment: connection.id() ?? '' });

    if (moved !== null && !movedNow) {
      movedNow = true;
      soon(() => {
        movedNow = false;
      });
    }

    // Another worktree of the work item shows once read (`switched`).
    if (moved === 'owner') {
      intents.reset();
      changes.reset();
      files.reset();
    }

    return moved !== null;
  };
  /** A tab draws: it follows the work item, whose worktrees are read on the first draw. */
  const drawn = (): void => {
    followItem();
    list.shown();
  };
  const changesTab: TabKind = changesKind(
    changes,
    ticks,
    drawn,
    () => {
      followItem();
      owners.tabs.asFallback(() => changes.openChanges(null));
      fallback = true;
    },
    panePorts,
    intents,
  );
  const filesTab: TabKind = filesKind(files, drawn, panePorts);

  /** Reads the Files tab's file on disk again while in view, following the work item first; `poll` leaves a read on its way. */
  const refreshFile = (poll: boolean): void => {
    followItem();
    files.refreshFile(poll);
  };
  const poll = setInterval(() => refreshFile(true), ports.pollMs);
  // The work item's worktrees, their counts and dots, read only while a tab shows them on a page the operator can see.
  const listPoll = setInterval(() => list.poll(), WORKTREES_POLL_MS);

  ports.signal.addEventListener('abort', () => {
    clearInterval(poll);
    clearInterval(listPoll);
  });
  // The page shows again: a failed read tries again, and the worktrees are read.
  document.addEventListener(
    'visibilitychange',
    () => {
      refreshFile(false);
      list.poll();
    },
    { signal: ports.signal },
  );

  /** The shown scope's worktrees, pick and current session when the tabs last saw them; null before a scope shows. */
  let placed: string | null = null;

  for (const stop of [
    // The tabs follow the work item shown, by the page key and the scope.
    connection.subscribe(() => void followItem()),
    // A turn's end, another session of the work item, or a new folder, as when its first session starts in its worktree or a session links one,
    // can have changed the worktree: an open tab reads its list again, and the Files tab its file. Another work item's tabs read anew instead.
    // A new session's `scope` and `hello` events each change what the page shows, so the scope's folder and session are compared with those
    // last seen rather than with the event's before, and the tabs read once.
    session.subscribe((next, before) => {
      const turnEnded = before.session?.state === 'running' && next.session?.state !== 'running';
      const place = next.scope === null ? null : `${(next.scope.worktrees ?? []).join('\n')}\n${next.scope.pick ?? ''}\n${next.scope.sessionId ?? ''}`;
      const moved = place !== null && placed !== null && place !== placed;

      placed = place ?? placed;

      // A new report, a turn's end or another session can change the list, its counts and dots.
      if ((turnEnded || moved) && list.get().rows !== null) {
        list.poll();
      }

      // A move, by this follow or by the draw the event caused, read the tabs anew already.
      if (followItem() || movedNow || !(turnEnded || moved)) {
        return;
      }

      // Once the stream event that changed the session is applied, since a read draws the page.
      soon(() => {
        if (ports.signal.aborted) {
          return;
        }

        if (changes.get().open) {
          void changes.refresh();
        } else if (files.get().open) {
          void repo.readTree();
        }

        files.refreshFile(false);
      });
    }),
  ]) {
    ports.signal.addEventListener('abort', stop);
  }

  ports.moments.event.subscribe(({ data, reconnected }) => {
    // A tab kept through a reconnect reads its list and trees again once the new stream shows the work item, as a new stream reads anew.
    if (reconnected) {
      if (changes.get().open || files.get().open) {
        void changes.refresh();
      }

      refreshFile(false);
    }

    // Another device ticked a changed file viewed, or cleared its tick.
    if (data.type === 'viewed') {
      ticks.viewedEvent(data);
    }

    // Finding the intents of the worktree shown started, ended or failed, here or on another device.
    if (data.type === 'intents' && data.workItemId === session.scope()?.workItemId && changes.get().open) {
      void intents.read();
    }

    // Another device picked a worktree, or showed one.
    if (data.type === 'worktree-pick') {
      list.chosenEvent(data);

      // Another device changed the base of the worktree shown.
      if (data.base !== undefined && data.workItemId === session.scope()?.workItemId && data.base.path === repo.get().wt) {
        void rebase();
      }
    }
  });

  return {
    changesKind: changesTab,
    filesKind: filesTab,
    worktrees: list,
    tabs: {
      valid: validRepositoryTabs,
      keep: () => {
        const open = changes.get().open && !fallback;
        const filesOpen = files.get().open;

        return { changes: open, changesFile: open ? changes.get().focusPath : null, filesTab: filesOpen, filesFile: filesOpen ? (files.get().file?.path ?? null) : null };
      },
      restore: (set) => {
        // The tabs follow the work item from now on, as the next draw would make them.
        followItem();

        if (set['changes'] === true) {
          changes.openChanges((set['changesFile'] as string | null | undefined) ?? null);
        }

        if (set['filesTab'] === true && typeof set['filesFile'] === 'string') {
          files.openDiskFile(set['filesFile'], null);
        } else if (set['filesTab'] === true) {
          files.openFiles();
        }
      },
    } satisfies TabSetPart,
    /** Shows the Changes tab of `workItemId` on `path`, picked, once the page shows that work item and when it lists that worktree. */
    pickOnOpen(workItemId: number, path: string): void {
      wanted = { workItemId, path };
      followItem();
    },
    /** Shows a worktree file on disk in the Files tab, at its line, as a link in a Markdown file's preview does. */
    openDiskFile,
    /**
     * Opens a folder a link named, by its real path, in the Files tab's explorer: a folder of the worktree only, which the explorer lists; any
     * other says so in the toast.
     */
    openFolder: (path: string): void => {
      const shown = repo.get().wt ?? undefined;
      const folder = (shown ?? '').replaceAll('\\', '/').replace(/\/$/, '');
      const relative = shownPath(path, shown);
      const root = folder !== '' && path.replace(/\/$/, '').toLowerCase() === folder.toLowerCase();

      if (!root && relative === path) {
        showToast(t('changes.link.outside.error'), 'default');
        return;
      }

      files.exploreFolder(root ? '' : relative);
    },
  };
}
