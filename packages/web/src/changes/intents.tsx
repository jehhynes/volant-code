// The Changes tab grouped by intent: the slice that reads All changes' grouping and runs Group, Regroup and Cancel, this device's Group by, the
// outline that takes CHANGES' place in the tree, and every intent's diffs in one scrolling view, each heading and file part drawn by the diff viewer.
import type { VNode } from 'preact';
import { useEffect, useLayoutEffect, useReducer, useRef } from 'preact/hooks';
import { GROUP_INTENTS, INTENTS } from '@volant/shared/routes/changeRoutes';
import type { Intent, IntentsView } from '@volant/shared/routes/changeRoutes';
import { timeAgo } from '../language/pageTexts.js';
import { call, read } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { PageKey } from '../connection/environment.js';
import type { Answer, RequestDeps } from '../connection/request.js';
import { baseName, dirName, isOpen } from '../files/repositoryModel.js';
import type { TreeState } from '../files/repositoryModel.js';
import type { RepositorySlice } from '../files/repository.js';
import { TreeHandlersContext, TreeRow } from '../files/repositoryTree.js';
import type { Shown } from '../files/repositoryPane.js';
import { device } from '../shell/deviceStorage.js';
import { DelayedRead } from '../shell/readDelay.js';
import type { Store } from '../shell/store.js';
import { useSlice } from '../shell/store.js';
import { showWorking } from '../shell/working.js';
import type { DiffModule, IntentsMount } from '../diff/types.js';

const GROUP_KEY = 'volant.changesGroupBy';

interface IntentsState {
  /** This device's choice: the diffs by file or by intent. */
  readonly groupBy: 'files' | 'intent';
  readonly view: IntentsView | null;
  readonly error: string | null;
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
  const slice = store.own<'intents', IntentsState>('intents', { groupBy: device.read(GROUP_KEY) === 'intent' ? 'intent' : 'files', view: null, error: null, jump: null, for: null });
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
  const take = (reading: number, owner: string, answered: { value: IntentsView } | { failed: { body: Record<string, unknown> } }, fallback: string): void => {
    if (reading !== reads || where()?.owner !== owner) return;
    'value' in answered ? update({ view: answered.value, error: null, for: owner }) : update({ error: String(answered.failed.body['error'] ?? fallback) });
  };

  /** Reads All changes' grouping, while the diffs are grouped by intent. */
  const readNow = async (): Promise<void> => {
    const at = where();

    if (at === null || slice.get().groupBy !== 'intent') return;
    const reading = ++reads;

    // Another work item or worktree shows nothing of the one before while it is read.
    if (slice.get().for !== at.owner) update({ view: null, error: null, jump: null, for: at.owner });

    const answered = await read(deps.requests, INTENTS, at.key, at.input);

    'unchanged' in answered || take(reading, at.owner, answered, 'Volant Code could not read the grouping.');
  };
  const act = async (what: 'group' | 'cancel'): Promise<void> => {
    const at = where();

    if (at === null) return;
    const reading = ++reads;

    take(reading, at.owner, await call(deps.post, GROUP_INTENTS, { ...at.input, act: what }), 'Volant Code could not group the changes.');
  };

  return {
    get: slice.get,
    subscribe: slice.subscribe,
    read: readNow,
    group: () => act('group'),
    cancel: () => act('cancel'),
    /** Another worktree or work item: the grouping read for the one before goes. */
    reset: (): void => {
      reads++;
      update({ view: null, error: null, jump: null, for: null });
    },
    /** The intent that holds a file, for Go to, or undefined. */
    holding: (path: string): number | undefined => slice.get().view?.grouping?.intents.find((one) => one.parts.some((part) => part.path === path))?.id,
    groupBy(groupBy: 'files' | 'intent'): void {
      device.write(GROUP_KEY, groupBy);
      update({ groupBy });
      void readNow();
    },
    /** Brings an intent's heading, or its part of a file when given, to the top of the diffs. */
    show(intent: number, path?: string): void {
      update({ jump: path === undefined ? { intent } : { intent, path } });
    },
    jumped: (): void => update({ jump: null }),
  };
}

export type IntentsSlice = ReturnType<typeof intentsSlice>;

/** The model's name as the texts say it, or `Volant Code` for a range of one change, which needed no call. */
const byModel = (model: string): string => (model === '' ? 'Volant Code' : model);

/** Seconds as `m:ss`. */
const clock = (ms: number): string => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/** The outline's head: the grouping's state with its action, Group, Regroup, Cancel or Retry, and the elapsed time while it runs. */
function OutlineHead({ intents }: { intents: IntentsSlice }): VNode {
  const state = useSlice(intents);
  const view = state.view;
  const [, tick] = useReducer((count: number) => count + 1, 0);
  const running = view?.running ?? null;

  useEffect(() => {
    if (running === null) return;
    const timer = setInterval(tick, 1000);

    return () => clearInterval(timer);
  }, [running]);

  const button = (label: string, action: string, act: () => Promise<void>, title?: string) => (
    // Cancel takes Group's place, so a double click's second click does nothing there.
    <button key={action} type="button" class="intent-act" data-action={action} data-tip={title} onClick={(event) => event.detail < 2 && showWorking(event.currentTarget, act)}>
      {label}
    </button>
  );
  const grouping = view?.grouping ?? null;
  const high = grouping?.intents.filter((one) => one.risk === 'high').length ?? 0;
  const medium = grouping?.intents.filter((one) => one.risk === 'medium').length ?? 0;
  const facts = grouping === null ? [] : [`Grouped ${timeAgo(grouping.at, Date.now())} with ${byModel(grouping.model)}`, ...(grouping.notGrouped === 0 && grouping.intents.every((one) => one.risk === 'low') ? ['All low risk'] : []), ...(high > 0 ? [`${high} high`] : []), ...(medium > 0 ? [`${medium} medium`] : []), ...(grouping.notGrouped > 0 ? [`${grouping.notGrouped} not grouped`] : [])];

  return (
    <div class="intent-head" role="status">
      {running !== null ? (
        <>
          <span>
            Grouping {view?.blocks} changes with {running.model || 'the triage model'}… {clock(Date.now() - running.since)}
          </span>
          {button('Cancel', 'intents-cancel', intents.cancel)}
        </>
      ) : view === null ? (
        state.error !== null ? <span>{state.error}</span> : <DelayedRead tag="span">Reading the grouping…</DelayedRead>
      ) : (
        <>
          {state.error === null ? null : <span class="error">{state.error}</span>}
          {view.error === null ? null : <span class="error">Could not group: {view.error}</span>}
          {grouping === null && view.error === null ? <span>Not grouped yet · {view.blocks} changes</span> : null}
          {facts.length === 0 ? null : <span data-tip="The intents and risks are the model's">{facts.join(' · ')}</span>}
          {view.error !== null ? button('Retry', 'intents-group', intents.group) : grouping === null ? button('Group', 'intents-group', intents.group) : button('Regroup', 'intents-group', intents.group, 'A new grouping may differ from this one')}
        </>
      )}
    </div>
  );
}

/** A Medium or High intent's badge; Low and Not rated have none. */
function Risk({ intent }: { intent: Intent }): VNode | null {
  return intent.risk === 'high' || intent.risk === 'medium' ? (
    <span class={`intent-risk ${intent.risk}`} data-tip="The model rated it">
      {intent.risk === 'high' ? 'High' : 'Medium'}
    </span>
  ) : null;
}

/** The outline in CHANGES' place: its head, then each intent with its file parts, a file in several intents marked which part it is. */
export function IntentOutline({ intents, state, close }: { intents: IntentsSlice; state: TreeState; close: () => void }): VNode {
  const now = useSlice(intents);
  const handlers = TreeHandlersContext.use();
  const shown = now.view?.grouping?.intents ?? [];

  return (
    <div class="tree-section intent-outline" role="group" aria-label="Intents">
      <OutlineHead intents={intents} />
      {shown.map((intent) => {
        const key = `intent:${intent.id}`;
        const open = isOpen(state, key);

        return (
          <>
            <TreeRow depth={1} action="intent-show" open={open} onToggle={() => handlers.toggle(key)} label={intent.title} title={intent.summary || intent.title} sub={String(intent.blocks)} className={`intent-row${intent.id === 0 ? ' not-grouped' : ''}`} onClick={() => (close(), intents.show(intent.id))}>
              <Risk intent={intent} />
            </TreeRow>
            {open
              ? intent.parts.map((part) => (
                  <TreeRow depth={2} action="intent-part" data={{ path: part.path }} label={baseName(part.path)} sub={part.of > 1 ? `${part.at} of ${part.of}` : dirName(part.path)} title={part.path} className="file" onClick={() => (close(), intents.show(intent.id, part.path))} />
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
      mounted.current = { id: identity, mount: module.mountIntents(element, grouping.intents, { layout: shown.layout, wrap: shown.wrap, onLine }) };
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
