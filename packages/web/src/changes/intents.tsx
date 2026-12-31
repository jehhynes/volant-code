// The Changes tab's intents: the slice that reads All changes' intents and runs Find intents, Find again and Cancel, INTENTS in the tree, and
// every intent's diffs in one scrolling view, each heading and file part drawn by the diff viewer.
import type { ComponentChildren, VNode } from 'preact';
import { useEffect, useLayoutEffect, useReducer, useRef } from 'preact/hooks';
import { GROUP_INTENTS, INTENTS } from '@volant/shared/routes/changeRoutes';
import type { Intent, IntentsView } from '@volant/shared/routes/changeRoutes';
import { t } from '../language/pageTexts.js';
import { call, read } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { PageKey } from '../connection/environment.js';
import type { Answer, RequestDeps } from '../connection/request.js';
import { baseName, dirName, isOpen } from '../files/repositoryModel.js';
import type { TreeState } from '../files/repositoryModel.js';
import type { RepositorySlice } from '../files/repository.js';
import { TreeHandlersContext, TreeRow } from '../files/repositoryTree.js';
import type { Shown } from '../files/repositoryPane.js';
import { DelayedRead } from '../shell/readDelay.js';
import type { Store } from '../shell/store.js';
import { useSlice } from '../shell/store.js';
import { showWorking } from '../shell/working.js';
import type { DiffModule, IntentsMount } from '../diff/types.js';

interface IntentsState {
  readonly view: IntentsView | null;
  readonly error: string | null;
  /** What `error` says failed, which Retry does again. */
  readonly failed: 'read' | 'group' | 'cancel';
  /** The intent's heading, or its part of a file, the diffs bring to the top once drawn. */
  readonly jump: { readonly intent: number; readonly path?: string } | null;
  /** The work item and worktree `view` was read for. */
  readonly for: string | null;
}

export interface IntentsDeps {
  repository: RepositorySlice;
  requests: RequestDeps;
  key(): PageKey | null;
  post: Post<Answer>;
}

/** Adds the intents slice to the store and gives its selectors and commands. */
export function intentsSlice(store: Store, deps: IntentsDeps) {
  const slice = store.own<'intents', IntentsState>('intents', { view: null, error: null, failed: 'read', jump: null, for: null });
  const update = (change: Partial<IntentsState>): void => slice.set({ ...slice.get(), ...change });
  /** The worktree the tab shows, whose All changes a read and a command name, whatever range the list shows; null before it is known. */
  const where = (): { key: PageKey; input: { wt: string }; owner: string } | null => {
    const { wt, for: owner } = deps.repository.get();
    const key = deps.key();

    return key === null || wt === null ? null : { key, input: { wt }, owner: `${owner ?? ''}\n${wt}` };
  };
  /** Each read and command, so an answer for another work item or worktree, or one a reset dropped, is dropped too. */
  let reads = 0;
  /** Takes an answer when it is the latest asked and still for the worktree shown. */
  const take = (reading: number, owner: string, answered: { value: IntentsView } | { failed: { body: Record<string, unknown> } }, failed: IntentsState['failed'], fallback: string): void => {
    if (reading !== reads || where()?.owner !== owner) return;
    'value' in answered ? update({ view: answered.value, error: null, for: owner }) : update({ error: String(answered.failed.body['error'] ?? fallback), failed });
  };

  /** How many views show the intents: INTENTS in the tree, and the diffs. */
  let views = 0;
  /** Reads the intents while INTENTS or the diffs show them: each read has the server diff all changes and send every patch. */
  const readNow = async (): Promise<void> => {
    const at = where();

    if (at === null || views === 0) return;
    const reading = ++reads;

    // Another work item or worktree shows nothing of the one before while it is read.
    if (slice.get().for !== at.owner) update({ view: null, error: null, jump: null, for: at.owner });

    const answered = await read(deps.requests, INTENTS, at.key, at.input);

    'unchanged' in answered || take(reading, at.owner, answered, 'read', t('changes.intent.unread.error'));
  };
  const act = async (what: 'group' | 'cancel'): Promise<void> => {
    const at = where();

    if (at === null) return;
    const reading = ++reads;

    take(reading, at.owner, await call(deps.post, GROUP_INTENTS, { ...at.input, act: what }), what, t('changes.intent.groupFailed.error'));
  };

  return {
    get: slice.get,
    subscribe: slice.subscribe,
    read: readNow,
    group: () => act('group'),
    cancel: () => act('cancel'),
    retry: (): Promise<void> => {
      const { failed } = slice.get();

      return failed === 'read' ? readNow() : act(failed);
    },
    /** Another worktree, work item or base: the grouping read for the one before goes. */
    reset: (): void => {
      reads++;
      update({ view: null, error: null, jump: null, for: null });
    },
    /** The intent that holds a file, for Go to, or undefined. */
    holding: (path: string): number | undefined => slice.get().view?.grouping?.intents.find((one) => one.parts.some((part) => part.path === path))?.id,
    /** INTENTS or the diffs show the intents, read when no other view did, until the function returned is called. */
    seen(): () => void {
      if (views++ === 0) void readNow();

      return () => void views--;
    },
    /** Brings an intent's heading, or its part of a file when given, to the top of the diffs. */
    show(intent: number, path?: string): void {
      update({ jump: path === undefined ? { intent } : { intent, path } });
    },
    jumped: (): void => update({ jump: null }),
  };
}

export type IntentsSlice = ReturnType<typeof intentsSlice>;

/** Seconds as `m:ss`. */
const clock = (ms: number): string => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/** What INTENTS says above its intents, with its action: Find intents, the time while it runs, why it failed, or the changes in no intent. */
function OutlineHead({ intents }: { intents: IntentsSlice }): VNode | null {
  const { view, error } = useSlice(intents);
  const [, tick] = useReducer((count: number) => count + 1, 0);
  const running = view?.running ?? null;

  useEffect(() => {
    if (running === null) return;
    const timer = setInterval(tick, 1000);

    return () => clearInterval(timer);
  }, [running]);

  const button = (label: string, action: string, act: () => Promise<void>, title?: string) => (
    // Cancel takes Find intents' place, so a double click's second click does nothing there.
    <button key={action} type="button" class="intent-act" data-action={action} data-tip={title} onClick={(event) => event.detail < 2 && showWorking(event.currentTarget, act)}>
      {label}
    </button>
  );
  const head = (...parts: ComponentChildren[]) => (
    <div class="intent-head" role="status">
      {parts}
    </div>
  );

  if (error !== null) return head(<span class="error">{error}</span>, button(t('common.retry.label'), 'intents-retry', intents.retry));
  if (view === null) return head(<DelayedRead tag="span">{t('changes.intent.reading.status')}</DelayedRead>);
  if (running !== null) return head(<span>{t('changes.intent.running.status', { time: clock(Date.now() - running.since) })}</span>, button(t('common.cancel.label'), 'intents-cancel', intents.cancel));
  if (view.error !== null) return head(<span class="error">{t('changes.intent.failed.error', { why: view.error })}</span>, button(t('common.retry.label'), 'intents-group', intents.group));
  if (view.grouping === null) return head(button(t('changes.intent.find.label'), 'intents-group', intents.group, t('changes.intent.find.tip')));
  if (view.grouping.notGrouped === 0) return null;
  return head(<span>{t('changes.intent.notCovered.status', { count: view.grouping.notGrouped })}</span>, button(t('changes.intent.findAgain.label'), 'intents-group', intents.group, t('changes.intent.findAgain.tip')));
}

/** A Medium or High intent's badge; Low and Not rated have none. */
function Risk({ intent }: { intent: Intent }): VNode | null {
  return intent.risk === 'high' || intent.risk === 'medium' ? (
    <span class={`intent-risk ${intent.risk}`} data-tip={t('changes.intent.risk.tip')}>
      {t(intent.risk === 'high' ? 'changes.intent.high.label' : 'changes.intent.medium.label')}
    </span>
  ) : null;
}

/**
 * INTENTS' rows: its head, then each intent with its file parts, a file in several intents marked which part it is. `visible` is whether the tree
 * shows, as a closed flyout is drawn too; `open` shows an intent, or its part of a file, in the diffs.
 */
export function IntentOutline({ intents, state, visible, open: show }: { intents: IntentsSlice; state: TreeState; visible: boolean; open: (intent: number, path?: string) => void }): VNode {
  const now = useSlice(intents);
  const handlers = TreeHandlersContext.use();
  const shown = now.view?.grouping?.intents ?? [];

  useEffect(() => (visible ? intents.seen() : undefined), [intents, visible]);

  return (
    <div class="tree-section intent-outline" role="group" aria-label={t('changes.tree.intents.label')}>
      <OutlineHead intents={intents} />
      {shown.map((intent) => {
        const key = `intent:${intent.id}`;
        const open = isOpen(state, key);

        return (
          <>
            <TreeRow depth={1} action="intent-show" open={open} onToggle={() => handlers.toggle(key)} label={intent.title} title={intent.summary || intent.title} sub={String(intent.blocks)} className={`intent-row${intent.id === 0 ? ' not-grouped' : ''}`} onClick={() => show(intent.id)}>
              <Risk intent={intent} />
            </TreeRow>
            {open
              ? intent.parts.map((part) => (
                  <TreeRow depth={2} action="intent-part" data={{ path: part.path }} label={baseName(part.path)} sub={part.of > 1 ? t('changes.intent.part.label', { part: part.at, parts: part.of }) : dirName(part.path)} title={part.path} className="file" onClick={() => show(intent.id, part.path)} />
                ))
              : null}
          </>
        );
      })}
    </div>
  );
}

export interface IntentDiffsProps {
  intents: IntentsSlice;
  shown: Shown;
  loadDiff(): Promise<DiffModule | null>;
  onLine(path: string, side: 'old' | 'new', line: number): void;
}

/** Every intent's diffs in one scrolling view, in reading order: each intent's heading, with its title, risk and summary, then its file parts. */
export function IntentDiffs({ intents, shown, loadDiff, onLine }: IntentDiffsProps): VNode | null {
  const state = useSlice(intents);
  const host = useRef<HTMLDivElement>(null);
  const mounted = useRef<{ id: string; mount: IntentsMount } | null>(null);
  const grouping = state.view?.grouping ?? null;
  // The intents' own text, so a grouping read again over new edits draws its new patches.
  const identity = grouping === null ? '' : `${grouping.at} ${JSON.stringify(grouping.intents)}`;

  // The view mounts again for another grouping; the layout and wrap change in place.
  useLayoutEffect(() => {
    const element = host.current;

    if (element === null || grouping === null) return;
    if (mounted.current?.id === identity) {
      mounted.current.mount.set(shown.layout, shown.wrap);
      return;
    }

    let live = true;

    void loadDiff().then((module) => {
      if (!live || module === null) return;
      mounted.current?.mount.dispose();
      element.replaceChildren();
      mounted.current = { id: identity, mount: module.mountIntents(element, grouping.intents, { t, layout: shown.layout, wrap: shown.wrap, onLine }) };
      jump();
    });

    return () => {
      live = false;
    };
  });

  // A heading or part asked for comes to the top once the view is drawn, whether asked for before or after.
  const jump = (): void => {
    const asked = intents.get().jump;
    const mount = mounted.current?.mount;

    if (asked === null || mount === undefined || mounted.current?.id !== identity) return;
    mount.scrollTo(asked.intent, asked.path);
    intents.jumped();
  };

  useEffect(jump);

  useLayoutEffect(
    () => () => {
      mounted.current?.mount.dispose();
      mounted.current = null;
    },
    [],
  );

  return grouping === null ? null : <div class="diff-host intent-parts" ref={host}></div>;
}
