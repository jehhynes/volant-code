// The Changes tab grouped by intent: the slice that reads a range's grouping and runs Group, Regroup and Cancel, this device's Group by and
// Order, the outline that takes CHANGES' place in the tree, and the diffs of one intent at a time, each file part drawn by the diff viewer.
import type { VNode } from 'preact';
import { useEffect, useLayoutEffect, useReducer, useRef } from 'preact/hooks';
import { GROUP_INTENTS, INTENTS } from '@volant/shared/routes/changeRoutes';
import type { Intent, IntentLines, IntentsView } from '@volant/shared/routes/changeRoutes';
import { timeAgo } from '@volant/shared/time';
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
import { mount as island } from '../shell/island.js';
import type { Store } from '../shell/store.js';
import { useSlice } from '../shell/store.js';
import type { DiffModule, PartsMount } from '../diff/types.js';

const GROUP_KEY = 'volant.changesGroupBy';
const ORDER_KEY = 'volant.changesOrder';

interface IntentsState {
  /** This device's choices: the diffs by file or by intent, and intents in reading order or by risk. */
  readonly groupBy: 'files' | 'intent';
  readonly order: 'reading' | 'risk';
  readonly view: IntentsView | null;
  readonly error: string | null;
  /** The intent the diffs show, by ID; null for the first. */
  readonly shown: number | null;
  /** The part the diffs bring to the top, once drawn. */
  readonly jump: { readonly path: string; readonly lines?: IntentLines } | null;
  /** The work item, worktree and range `view` was read for. */
  readonly for: string | null;
}

export interface IntentsDeps {
  repository: RepositorySlice;
  requests: RequestDeps;
  key(): PageKey | null;
  post: Post<Answer>;
}

/** The range's grouping as the diffs show it: its intents in the order chosen, Not grouped first. */
export function ordered(intents: readonly Intent[], order: 'reading' | 'risk'): Intent[] {
  const rank = (intent: Intent): number => (intent.id === 0 ? -1 : intent.risk === 'high' ? 0 : intent.risk === 'medium' ? 1 : 2);

  return order === 'reading' ? [...intents] : [...intents].sort((a, b) => rank(a) - rank(b));
}

/** Adds the intents slice to the store and gives its selectors and commands. */
export function intentsSlice(store: Store, deps: IntentsDeps) {
  const slice = store.own<'intents', IntentsState>('intents', { groupBy: device.read(GROUP_KEY) === 'intent' ? 'intent' : 'files', order: device.read(ORDER_KEY) === 'risk' ? 'risk' : 'reading', view: null, error: null, shown: null, jump: null, for: null });
  const update = (change: Partial<IntentsState>): void => slice.set({ ...slice.get(), ...change });
  /** The worktree and range the list shows, which a read and a command name; null before a list is read. */
  const where = (): { key: PageKey; input: { wt: string; from: string; to: string }; owner: string } | null => {
    const { wt, list, for: owner } = deps.repository.get();
    const key = deps.key();

    return key === null || wt === null || list === null ? null : { key, input: { wt, from: list.from, to: list.to }, owner: `${owner ?? ''}\n${wt}\n${list.from} ${list.to}` };
  };
  /** Each read and command, so an answer for another work item, worktree or range, or one a reset dropped, is dropped too. */
  let reads = 0;
  /** Takes an answer when it is the latest asked and still for what the list shows. */
  const take = (reading: number, owner: string, answered: { value: IntentsView } | { failed: { body: Record<string, unknown> } }, fallback: string): void => {
    if (reading !== reads || where()?.owner !== owner) return;
    'value' in answered ? update({ view: answered.value, error: null, for: owner }) : update({ error: String(answered.failed.body['error'] ?? fallback) });
  };

  /** Reads the grouping of the range the list shows, while the diffs are grouped by intent. */
  const readNow = async (): Promise<void> => {
    const at = where();

    if (at === null || slice.get().groupBy !== 'intent') return;
    const reading = ++reads;

    // Another work item, worktree or range shows nothing of the one before while it is read.
    if (slice.get().for !== at.owner) update({ view: null, error: null, shown: null, jump: null, for: at.owner });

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
    group: () => void act('group'),
    cancel: () => void act('cancel'),
    /** Another range or worktree: the grouping read for the one before goes. */
    reset: (): void => {
      reads++;
      update({ view: null, error: null, shown: null, jump: null, for: null });
    },
    /** The intent that holds a file, for Go to, or undefined. */
    holding: (path: string): number | undefined => ordered(slice.get().view?.grouping?.intents ?? [], slice.get().order).find((one) => one.parts.some((part) => part.path === path))?.id,
    groupBy(groupBy: 'files' | 'intent'): void {
      device.write(GROUP_KEY, groupBy);
      update({ groupBy });
      void readNow();
    },
    order(order: 'reading' | 'risk'): void {
      device.write(ORDER_KEY, order);
      update({ order });
    },
    /** Shows an intent, at a part or its lines when given. */
    show(id: number, jump: IntentsState['jump'] = null): void {
      update({ shown: id, jump });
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

  const button = (label: string, action: string, onClick: () => void, title?: string) => (
    <button type="button" class="intent-act" data-action={action} data-tip={title} onClick={onClick}>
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
        <span>{state.error ?? 'Reading the grouping…'}</span>
      ) : (
        <>
          {state.error === null ? null : <span class="error">{state.error}</span>}
          {view.error === null ? null : <span class="error">Could not group: {view.error}</span>}
          {grouping === null && view.error === null ? <span>Not grouped yet · {view.blocks} changes</span> : null}
          {facts.length === 0 ? null : <span data-tip="The intents, risks and invariants are the model's">{facts.join(' · ')}</span>}
          {view.error !== null ? button('Retry', 'intents-group', intents.group) : grouping === null ? button('Group', 'intents-group', intents.group) : button('Regroup', 'intents-group', intents.group, 'A new grouping may differ from this one')}
        </>
      )}
    </div>
  );
}

/** A Medium or High intent's badge; Low and Not rated have none. */
function Risk({ intent }: { intent: Intent }): VNode | null {
  return intent.risk === 'high' || intent.risk === 'medium' ? (
    <span class={`intent-risk ${intent.risk}`} data-tip={intent.invariant === '' ? 'The model rated it' : `Try to break: ${intent.invariant}`}>
      {intent.risk === 'high' ? 'High' : 'Medium'}
    </span>
  ) : null;
}

/** The outline in CHANGES' place: its head, then each intent with its file parts, a file in several intents marked which part it is. */
export function IntentOutline({ intents, state, close }: { intents: IntentsSlice; state: TreeState; close: () => void }): VNode {
  const now = useSlice(intents);
  const handlers = TreeHandlersContext.use();
  const shown = ordered(now.view?.grouping?.intents ?? [], now.order);
  const current = now.shown ?? shown[0]?.id ?? null;

  return (
    <div class="tree-section intent-outline" role="group" aria-label="Intents">
      <OutlineHead intents={intents} />
      {shown.map((intent) => {
        const key = `intent:${intent.id}`;
        const open = isOpen(state, key);

        return (
          <>
            <TreeRow depth={1} action="intent-show" open={open} onToggle={() => handlers.toggle(key)} selected={intent.id === current} label={intent.title} title={intent.summary || intent.title} sub={String(intent.blocks)} className={`intent-row${intent.id === 0 ? ' not-grouped' : ''}`} onClick={() => (close(), intents.show(intent.id))}>
              <Risk intent={intent} />
            </TreeRow>
            {open
              ? intent.parts.map((part) => (
                  <TreeRow depth={2} action="intent-part" data={{ path: part.path }} label={baseName(part.path)} sub={part.of > 1 ? `${part.at} of ${part.of}` : dirName(part.path)} title={part.path} className="file" onClick={() => (close(), intents.show(intent.id, { path: part.path }))} />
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
  /** A part's header controls after its counts: its file's Viewed tick. */
  tools(path: string): VNode | null;
  onLine(path: string, side: 'old' | 'new', line: number): void;
}

/** How many changes shown in other intents the heading links; the rest it counts. */
const ALSO_SHOWN = 3;

/** Lines as a link names them. */
const linesText = (lines: Pick<IntentLines, 'start' | 'end'>): string => (lines.start === lines.end ? `line ${lines.start}` : `lines ${lines.start}–${lines.end}`);

/** The diffs of one intent: its heading, which sticks, with its summary, risk and invariant, then its file parts. */
export function IntentDiffs({ intents, shown, loadDiff, tools, onLine }: IntentDiffsProps): VNode | null {
  const state = useSlice(intents);
  const host = useRef<HTMLDivElement>(null);
  const mounted = useRef<{ id: string; mount: PartsMount; metas: Map<string, HTMLElement> } | null>(null);
  const grouping = state.view?.grouping ?? null;
  const all = ordered(grouping?.intents ?? [], state.order);
  const index = Math.max(0, all.findIndex((one) => one.id === state.shown));
  const intent = all[index] ?? null;
  const title = (id: number): string => all.find((one) => one.id === id)?.title ?? 'Not grouped';
  // The parts' own text, so a grouping read again over new edits draws its new patches.
  const identity = intent === null || grouping === null ? '' : `${grouping.at} ${intent.id} ${JSON.stringify(intent.parts)}`;

  // The parts mount again for another intent or grouping; the layout and wrap change in place.
  useLayoutEffect(() => {
    const element = host.current;

    if (element === null || intent === null) return;
    if (mounted.current?.id === identity) {
      mounted.current.mount.set(shown.layout, shown.wrap);
      mounted.current.metas.forEach((meta, path) => island(meta, tools(path)));
      return;
    }

    let live = true;

    void loadDiff().then((module) => {
      if (!live || module === null) return;
      mounted.current?.mount.dispose();
      element.replaceChildren();

      const metas = new Map<string, HTMLElement>();
      const mount = module.mountParts(element, intent.parts, {
        layout: shown.layout,
        wrap: shown.wrap,
        headerMeta: (path) => {
          const meta = metas.get(path) ?? document.createElement('span');

          metas.set(path, meta);
          island(meta, tools(path));
          return meta;
        },
        note: (note) =>
          note.kind === 'also'
            ? { text: 'Also serves ', link: title(note.intent), go: () => intents.show(note.intent) }
            : { text: `${note.start === note.end ? '1 change' : 'A change'} at ${linesText(note)} is in `, link: title(note.intent), go: () => intents.show(note.intent) },
        onLine,
      });

      mounted.current = { id: identity, mount, metas };
    });

    return () => {
      live = false;
    };
  });

  // A part or lines asked for come to the top once the parts are drawn.
  useEffect(() => {
    const jump = state.jump;
    const mount = mounted.current?.mount;

    if (jump === null || mount === undefined || mounted.current?.id !== identity) return;
    jump.lines === undefined ? mount.scrollToFile(jump.path) : mount.select(jump.lines.path, jump.lines.side, jump.lines.start, jump.lines.end);
    intents.jumped();
  });

  useLayoutEffect(
    () => () => {
      mounted.current?.mount.dispose();
      mounted.current = null;
    },
    [],
  );

  if (intent === null) return null;
  const go = (step: number) => intents.show(all[(index + step + all.length) % all.length]!.id);

  return (
    <div class="intent-diffs">
      <header class="intent-heading">
        <div class="intent-title">
          <button type="button" class="icon" data-action="intent-previous" aria-label="Previous intent" data-tip="Previous intent" onClick={() => go(-1)}>
            <span class="codicon codicon-chevron-left" aria-hidden="true"></span>
          </button>
          <span class="intent-index">
            {index + 1}/{all.length}
          </span>
          <button type="button" class="icon" data-action="intent-next" aria-label="Next intent" data-tip="Next intent" onClick={() => go(1)}>
            <span class="codicon codicon-chevron-right" aria-hidden="true"></span>
          </button>
          <strong>{intent.title}</strong>
          <Risk intent={intent} />
        </div>
        {intent.summary === '' ? null : <p class="intent-summary">{intent.summary}</p>}
        {intent.id === 0 ? <p class="intent-summary">Changes that came since the grouping, or that its answer left out. Regroup places them.</p> : null}
        {(intent.risk === 'high' || intent.risk === 'medium') && intent.invariant !== '' ? (
          <p class="intent-invariant">
            <span class="intent-by">{byModel(grouping!.model)}:</span> {intent.invariant}{' '}
            {intent.evidence.map((lines) => (
              <button type="button" class="diff-move-link" data-action="intent-evidence" data-tip={lines.path} onClick={() => intents.show(intent.id, { path: lines.path, lines })}>
                {baseName(lines.path)} {linesText(lines)}
              </button>
            ))}
          </p>
        ) : null}
        {intent.also.length === 0 ? null : (
          <p class="intent-also">
            Also:{' '}
            {intent.also.slice(0, ALSO_SHOWN).map((lines) => (
              <button type="button" class="diff-move-link" data-action="intent-also" data-tip={lines.path} onClick={() => intents.show(lines.intent, { path: lines.path, lines })}>
                {baseName(lines.path)} {linesText(lines)}, in {title(lines.intent)}
              </button>
            ))}
            {intent.also.length > ALSO_SHOWN ? `and ${intent.also.length - ALSO_SHOWN} more` : null}
          </p>
        )}
      </header>
      <div class="diff-host intent-parts" ref={host}></div>
    </div>
  );
}
