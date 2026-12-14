// The list header's New session: a composer draft of the `new-work-item` kind (kindDrafts.ts), one per device, its text kept on the device and
// its project, environment, folder, model choice and Run as in this page only (operator decision 2026-12-12), shown in the conversation's place
// while the `newSessionCover` slice names it. Its chips (newSessionChips.tsx) choose the project while several are checked, which starts empty,
// the environment, the folder, the harness and model with Runs as, and Run as, with each schedule's Run now; its button starts, queues, adds or runs. The `newSession` slice holds the shown draft's choices and what its environment listed for it, and the
// folder browser over it; only this module writes it and the cover.
import { launchedId } from '@volant/domain/harnesses/models';
import type { ModelPreference } from '@volant/shared/models';
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';
import type { HarnessDescriptor, HarnessList, FolderPlaces } from '@volant/shared/routes/newSessionRoutes';
import { FOLDERS, NEW_SESSION, HARNESS_LIST, SCHEDULE_RUN } from '@volant/shared/routes/newSessionRoutes';
import type { SessionMode } from '@volant/shared/sessionMode';
import { h } from 'preact';
import type { VNode } from 'preact';
import { call } from '../connection/call.js';
import { failureOf } from '../connection/request.js';
import type { Post } from '../connection/call.js';
import { keepKindDraft, keptDraft, NEW_WORK_OWNER, poolOwner } from '../conversation/drafts.js';
import type { DraftKindSpec, DraftOutcome, ShownDraft } from '../conversation/kindDrafts.js';
import { recentChoices } from '../models/recentChoices.js';
import type { SelectCommands } from '../shell/selectCommands.js';
import type { Store } from '../shell/store.js';
import type { HeaderDialog } from './headerDialog.js';
import type { ProjectLook } from './listState.js';
import { folderLabel, NewSessionChips, newSessionModel, NewSessionNote, RUN_AS } from './newSessionChips.js';
import type { RunAs } from './newSessionChips.js';

/** How long after the last key the draft asks the server about a typed folder. */
export const FOLDER_CHECK_MS = 300;

/** What a draft says when the server finds no harness's CLI and gives no reason. */
export const NO_HARNESS = 'No harness is installed.';

/**
 * The harness a new session starts at, of those offered: `wanted` (the shown session's, or the default) when offered, else the default when
 * Ready, else the first Ready one, else the default, else the first offered; '' with none. `note` says why `wanted` is not offered and which harness is taken, as "Codex is not
 * installed. Using Claude instead."; null when `wanted` is taken or the server gave no reason.
 */
export function harnessChoice(
  wanted: string,
  defaultHarness: string,
  installed: ReadonlyArray<{ id: string; label: string }>,
  statuses: Readonly<Record<string, string>>,
  unavailable: Readonly<Record<string, string>>,
): { harness: string; note: string | null } {
  const offered = (id: string) => installed.find((one) => one.id === id);
  const ready = (one: { id: string }) => statuses[one.id] === 'ready';
  const fallback = offered(defaultHarness);
  const chosen = offered(wanted) ?? (fallback !== undefined && ready(fallback) ? fallback : undefined) ?? installed.find(ready) ?? fallback ?? installed[0];
  const reason = unavailable[wanted];

  return { harness: chosen?.id ?? '', note: reason === undefined || chosen === undefined || chosen.id === wanted ? null : `${reason} Using ${chosen.label} instead.` };
}

/** The mode a start sends: none while the operator kept the harness's default, else the one Runs as chose. */
export function chosenMode(mode: SessionMode | '', offered: { default: SessionMode } | null | undefined): SessionMode | undefined {
  return offered == null || mode === '' || mode === offered.default ? undefined : mode;
}

/** A request's `mode` field: none for the harness's default. */
export function withMode(mode: SessionMode | undefined): { mode?: SessionMode } {
  return mode === undefined ? {} : { mode };
}

/** The folder browser over the draft: a folder's subfolders, or the starting places while `path` is null. */
export interface FolderBrowser {
  readonly path: string | null;
  readonly parent: string | null;
  readonly folders: ReadonlyArray<{ readonly name: string; readonly path: string }>;
  readonly more: boolean;
  readonly busy: boolean;
  readonly error: string | null;
}

/** What the chosen environment lists for a new session: its harnesses with their models, defaults, modes and warnings. */
export interface NewSessionListed {
  readonly harnesses: ReadonlyArray<Readonly<HarnessDescriptor>>;
  readonly lists: Readonly<NonNullable<HarnessList['lists']>>;
  readonly defaults: Readonly<Record<string, ModelPreference>>;
  /** For each harness whose modes switch, the mode its setting gives a new session; null for any other. */
  readonly modes: HarnessList['modes'];
  readonly warnings: Readonly<Record<string, string>>;
  readonly unavailable: Readonly<Record<string, string>>;
  /** The harness the draft inherits: the default, or the first Ready one when the default is not offered (`harnessChoice`). */
  readonly base: string;
  /** Why the default harness is not the one inherited; null when it is. */
  readonly baseNote: string | null;
  /** Why no harness is offered, or the list was not read; null when one is. */
  readonly error: string | null;
}

/** The shown draft: its kept choices, and what its environment listed for it. */
export interface NewSessionForm {
  /** The project the Project chip chose while several are checked; null until one is chosen. */
  readonly project: string | null;
  /** The environment it starts in, by address; null for the project's first. */
  readonly environment: string | null;
  readonly folder: string;
  /** Why the server refuses the folder, or null. */
  readonly folderError: string | null;
  /** The Harness and model chip's choice, its harness among it; {} to inherit. */
  readonly choice: Readonly<ModelPreference>;
  /** The mode Runs as chose for this start, never kept; '' for the harness's default. */
  readonly mode: SessionMode | '';
  readonly run: RunAs;
  /** The schedule Run now runs, or '' for none. */
  readonly schedule: string;
  /** The folders the environment lists; null while they load. */
  readonly places: Readonly<FolderPlaces> | null;
  readonly listed: NewSessionListed | null;
  readonly browser: FolderBrowser | null;
  /** What a change of environment changed that the operator did not choose, such as a harness that environment does not offer; null for nothing. */
  readonly notice: string | null;
  /** Why the environment's harnesses or folders were not read, which Retry reads again; null while they are, or were. */
  readonly failed: string | null;
  /** Whether Cancel asks to discard the draft and its message. */
  readonly asking: boolean;
}

const BLANK: NewSessionForm = { project: null, environment: null, folder: '', folderError: null, choice: {}, mode: '', run: 'now', schedule: '', places: null, listed: null, browser: null, notice: null, failed: null, asking: false };
const NO_PLACES: FolderPlaces = { recent: [], repos: [], worktrees: [], computer: [] };

/** The choices of the draft that this page remembers: kept in the page only, never on the device (operator decision 2026-12-12). */
interface Chosen {
  readonly project: string | null;
  /** The project its environment, folder and schedule were chosen in. */
  readonly readFor: string | null;
  readonly environment: string | null;
  readonly folder: string;
  readonly choice: Readonly<ModelPreference>;
  readonly mode: SessionMode | '';
  readonly run: RunAs;
  readonly schedule: string;
}

/**
 * Adds the `newSessionCover` slice: the draft shown in the conversation's place, the New session (`new`) or, from Start with options…, a pool
 * ticket's start by its row's key; null for none.
 */
export function newSessionCover(store: Store) {
  const slice = store.own<'newSessionCover', 'new' | { readonly pool: string } | null>('newSessionCover', null);
  const pool = (): string | null => ((shown) => (shown !== null && shown !== 'new' ? shown.pool : null))(slice.get());
  /** Drops the shown pool ticket's draft, so no changed draft waits out of view behind its row's Start. */
  const dropPool = (): void => {
    if (pool() !== null) keepKindDraft({ item: poolOwner(pool()!), kind: 'pool-start' }, null);
  };

  return {
    /** Whether the New session draft shows. */
    isNew: (): boolean => slice.get() === 'new',
    /** The key of the pool row whose start draft shows; null with none. */
    pool,
    /** Whether a draft shows in the conversation's place. */
    shown: (): boolean => slice.get() !== null,
    /** The owner the shown draft is kept by; null with none. */
    owner: (): string | null => (slice.get() === 'new' ? NEW_WORK_OWNER : pool() !== null ? poolOwner(pool()!) : null),
    /** The shown draft's kind; null with none. */
    kind: (): 'new-work-item' | 'pool-start' | null => (slice.get() === 'new' ? 'new-work-item' : pool() !== null ? 'pool-start' : null),
    subscribe: slice.subscribe,
    /** Shows the New session draft. */
    showNew: (): void => {
      if (slice.get() === 'new') return;
      dropPool();
      slice.set('new');
    },
    /** Shows a pool ticket's start draft, by its row's key: a new one, since one kept from a page reloaded while it showed is stale. */
    showPool: (row: string): void => {
      if (pool() === row) return;
      dropPool();
      keepKindDraft({ item: poolOwner(row), kind: 'pool-start' }, null);
      slice.set({ pool: row });
    },
    /** The draft no longer shows: the New session's stays kept; a pool ticket's goes. */
    end: (): void => {
      if (slice.get() === null) return;
      dropPool();
      slice.set(null);
    },
  };
}

export type NewSessionCover = ReturnType<typeof newSessionCover>;

/** An environment the draft can start in: its address and its name. */
export interface NewSessionPlace {
  readonly address: string;
  readonly name: string;
  /** The icon the environment shows for itself; the default when left out. */
  readonly icon?: EnvironmentIcon;
}

/** What the draft reads and commands. */
export interface NewSessionOwners {
  readonly cover: NewSessionCover;
  /**
   * The checked projects' keys and a project's name; the header of the environment at an address; a project's schedules, from its managing
   * environment's header.
   */
  readonly list: { checked(): readonly string[]; lookOf(project: string): ProjectLook; headerOf(address: string): PageHeader | null; schedules(project: string): PageHeader['schedules'] };
  /**
   * The environments of a project the page can send commands to, the page's own first (of every checked project for null); the commands of one
   * by its address, null when the page no longer reaches it; and a project's managing environment, which alone runs its schedules.
   */
  readonly where: { places(project: string | null): readonly NewSessionPlace[]; post(address: string): Post | null; manager(project: string): { post: Post; address: string | null; name: string } };
  readonly selecting: Pick<SelectCommands, 'select'>;
  /** The page's own environment's address, which `select` names as null. */
  own(): string;
  /** Shows the folder browser's dialog. */
  readonly dialogs: HeaderDialog;
  /** Opens Settings › Repositories for the environment at `address`; null unless it is this computer's page's own. */
  addRepository(address: string): (() => void) | null;
  /** The composer's drafts: registers the kind, drawn again on the slice's changes, and gives the shown draft. */
  readonly drafts: { register(spec: DraftKindSpec, changes: (listener: () => void) => () => void): void; shown(): ShownDraft | null };
  /** Shows the conversation's place with the composer focused: on a phone over the list, and never under the maximized column or a drawer. */
  show(): void;
  /** Whether the draft's place is in view, not under a phone's list. */
  seen(): boolean;
  readonly signal: AbortSignal;
}

/** Adds the `newSession` slice to the store and the list header's New session's kind to the composer's drafts. */
export function newSession(store: Store, owners: NewSessionOwners) {
  const { cover, list, where, selecting, dialogs, drafts, signal } = owners;
  const slice = store.own<'newSession', NewSessionForm | null>('newSession', null);
  // Kept only while the page is open (operator decision, 2026-12-12).
  const recent = recentChoices();
  /** Counts the reads of an environment's lists, so the answer of one asked before another environment or draft changes nothing. */
  let reads = 0;
  // Each folder check asked of the server, so a newer one, or another environment, drops an older answer.
  let folderCheck = 0;
  let folderTimer: ReturnType<typeof setTimeout> | null = null;
  const stopCheck = (): void => {
    if (folderTimer !== null) {
      clearTimeout(folderTimer);
      folderTimer = null;
    }
  };

  signal.addEventListener('abort', stopCheck);

  const update = (change: Partial<NewSessionForm>): void => {
    const form = slice.get();

    if (form !== null) slice.set({ ...form, ...change });
  };
  /** The draft shown, with its phase as it is now; null while another shows. */
  const shown = (): ShownDraft | null => (drafts.shown()?.target.kind === 'new-work-item' ? drafts.shown() : null);
  /** The box's text as last typed, which Run as and the button follow. */
  let typed = '';
  /** The draft's choices, in this page only: a reload starts them again at their defaults; only the typed text is kept on the device. */
  let chosen: Chosen | null = null;
  /** Remembers the shown draft's choices while the page is open. */
  const remember = (): void => {
    const form = slice.get();

    if (cover.isNew() && form !== null) chosen = { project: form.project, readFor, environment: form.environment, folder: form.folder, choice: form.choice, mode: form.mode, run: form.run, schedule: form.schedule };
  };
  /** Changes the draft's choices for this page; not while its send is on its way or waits for an answer, whose choices are the ones sent. */
  const choose = (change: Partial<NewSessionForm>): void => {
    if (slice.get() === null || (shown()?.phase ?? 'editing') !== 'editing') return;
    update(change);
    remember();
  };
  /**
   * The project the draft makes its work in: the one checked project, else the one its Project chip chose while it is still checked; null until
   * one is chosen.
   */
  const projectOf = (form: Pick<NewSessionForm, 'project'>): string | null => {
    const keys = list.checked();

    return keys.length === 1 ? keys[0]! : form.project !== null && keys.includes(form.project) ? form.project : null;
  };
  /** The `project` field a request names: none for a project of an environment of an earlier build or one with no project (`@`), the page's own there. */
  const inProject = (project: string | null): { project?: string } => (project === null || project.startsWith('@') ? {} : { project });
  /** The project the shown draft's lists were read for, so a change of the checked projects reads them again. */
  let readFor: string | null = null;
  /** The address the draft starts in: the one chosen, else the project's first. */
  const addressOf = (form: NewSessionForm): string => form.environment ?? where.places(projectOf(form))[0]?.address ?? owners.own();
  const nameOf = (address: string): string => where.places(null).find((one) => one.address === address)?.name ?? 'That environment';
  /** The repositories the draft offers: those the server's folders list, else its project's in its environment's header while they load. */
  const reposOf = (form: NewSessionForm): ReadonlyArray<{ name: string; folder: string }> =>
    form.places?.repos ?? (list.headerOf(addressOf(form))?.repos ?? []).filter((repo) => repo.project === undefined || repo.project === projectOf(form));
  /** Asks the draft's environment whether the folder can be used, shortly after the last change; its refusal shows in the note. */
  const checkFolder = (): void => {
    stopCheck();

    const run = ++folderCheck;
    const form = slice.get();
    const post = form === null ? null : where.post(addressOf(form));
    const path = form?.folder.trim() ?? '';

    folderTimer = setTimeout(() => {
      folderTimer = null;

      if (path === '' || post === null) {
        if (run === folderCheck) update({ folderError: null });
        return;
      }

      void call(post, FOLDERS, { path, ...inProject(form === null ? null : projectOf(form)) }).then((answer) => {
        if (run === folderCheck) update({ folderError: 'failed' in answer ? String(answer.failed.body['error'] ?? 'Volant Code did not check the folder.') : null });
      });
    }, FOLDER_CHECK_MS);
  };
  /**
   * Reads the draft's environment's harnesses and folders; a draft with no folder starts at the first repository, else the most recent folder.
   * A mode chosen for a harness whose modes do not switch there goes. After a change of environment (`moved`), a harness chosen that it does not
   * offer goes for its default, and the note says so.
   */
  const read = async (moved: { label: string } | null = null): Promise<void> => {
    const form = slice.get();
    const mine = ++reads;

    folderCheck++;
    stopCheck();

    if (form === null) return;
    if (form.failed !== null) update({ failed: null });

    const project = projectOf(form);

    readFor = project;

    // Nothing is read before the Project chip chooses: the folders are a project's.
    if (project === null) {
      update({ listed: null, places: null });
      return;
    }

    const address = addressOf(form);
    const post = where.post(address);

    if (post === null) {
      update({ listed: { harnesses: [], lists: {}, defaults: {}, modes: {}, warnings: {}, unavailable: {}, base: '', baseNote: null, error: `${nameOf(address)} is not reached now. Choose another environment.` }, places: NO_PLACES });
      return;
    }

    const [harnesses, places] = await Promise.all([call(post, HARNESS_LIST, {}), call(post, FOLDERS, { path: null, ...inProject(project) })]);

    if (mine !== reads || slice.get() === null) return;

    // A list not read changes no choice: the note says so, with Retry.
    if (!('value' in harnesses) || !('value' in places) || 'folders' in places.value) {
      const reason = 'failed' in harnesses ? harnesses.failed.body['error'] : 'failed' in places ? places.failed.body['error'] : undefined;

      update({ places: null, listed: null, failed: `${nameOf(address)} did not list its ${'value' in harnesses ? 'folders' : 'harnesses'}${reason === undefined ? '.' : `: ${String(reason)}`}` });
      return;
    }

    const listedPlaces = places.value;
    const offered = harnesses.value;
    const installed = offered?.harnesses ?? [];
    const named = offered?.defaultHarness ?? '';
    const base = harnessChoice(named, named, installed, offered?.statuses ?? {}, offered?.unavailable ?? {});
    const now = slice.get()!;
    // The project's folders as the server lists them, so a project with none leaves Folder empty.
    const folder = now.folder === '' ? (listedPlaces?.repos[0]?.folder ?? listedPlaces?.recent[0] ?? '') : now.folder;
    const modes = offered?.modes ?? {};
    const gone = moved !== null && now.choice.harness !== undefined && !installed.some((one) => one.id === now.choice.harness) ? now.choice.harness : null;
    const choice = gone === null ? now.choice : {};

    update({
      places: listedPlaces ?? NO_PLACES,
      folder,
      choice,
      ...(gone === null ? {} : { notice: [`${nameOf(address)} does not offer ${moved!.label}.`, offered?.unavailable?.[gone], `Using its default, ${installed.find((one) => one.id === base.harness)?.label ?? base.harness}.`].filter((one) => one !== undefined).join(' ') }),
      ...(modes[choice.harness ?? base.harness] == null ? { mode: '' as const } : {}),
      listed: {
        harnesses: installed,
        lists: offered?.lists ?? {},
        defaults: offered?.defaults ?? {},
        modes,
        warnings: offered?.warnings ?? {},
        unavailable: offered?.unavailable ?? {},
        base: base.harness,
        baseNote: base.note,
        error: installed.length === 0 ? (offered?.error ?? NO_HARNESS) : null,
      },
    });

    if (folder !== now.folder || gone !== null) remember();
    checkFolder();
  };
  /** Opens the folder browser at `path`, or at the starting places with null. */
  const browse = async (path: string | null): Promise<void> => {
    const form = slice.get();

    if (form === null) return;

    const post = where.post(addressOf(form));

    if (path === null || post === null) {
      update({ browser: { path: null, parent: null, folders: [], more: false, busy: false, error: post === null ? `${nameOf(addressOf(form))} is not reached now.` : null } });
      return;
    }

    const before = form.browser;
    const browser: FolderBrowser = { path: before?.path ?? null, parent: before?.parent ?? null, folders: before?.folders ?? [], more: false, busy: true, error: null };

    update({ browser });

    const answer = await call(post, FOLDERS, { path, ...inProject(projectOf(form)) });

    if (slice.get()?.browser !== browser) return;

    if ('failed' in answer) {
      update({ browser: { ...browser, busy: false, error: String(answer.failed.body['error'] ?? 'Volant Code did not list the folder.') } });
    } else if ('folders' in answer.value) {
      update({ browser: { ...browser, busy: false, path: answer.value.path, parent: answer.value.parent, folders: answer.value.folders, more: answer.value.more } });
    } else {
      // A blank path answers the starting places, which list no folder.
      update({ browser: { ...browser, busy: false, path, parent: null, folders: [], more: false } });
    }
  };
  /** The harness the draft starts in: the chosen one, else the one it inherits; '' before the list. */
  const harnessOf = (form: NewSessionForm): string => form.choice.harness ?? form.listed?.base ?? '';
  /** How the box's text runs: as chosen with a message, interactive with none. */
  const runOf = (form: NewSessionForm, text: string): RunAs => (text.trim() === '' ? 'now' : form.run);
  /** A project's schedules; none before one is chosen. */
  const schedulesOf = (project: string | null): PageHeader['schedules'] => (project === null ? [] : list.schedules(project));
  /**
   * Why the draft cannot go now; null when it can, or while its lists load. A schedule needs only to be one the managing environment still has.
   * '' is a choice the empty Project or Folder chip asks for itself, which the note leaves out.
   */
  const problem = (form: NewSessionForm): string | null => {
    if (projectOf(form) === null) return '';
    if (form.schedule !== '') return schedulesOf(projectOf(form)).some((one) => one.name === form.schedule) ? null : `The schedule ${form.schedule} is no longer in settings.json. Choose another Run as.`;
    if (form.listed === null) return null;
    if (form.listed.error !== null) return form.listed.error;

    const harness = harnessOf(form);

    if (!form.listed.harnesses.some((one) => one.id === harness)) return `${form.listed.unavailable[harness] ?? `${harness} is not a harness on ${nameOf(addressOf(form))}.`} Choose another harness.`;
    if (form.folder.trim() === '') return '';
    return form.folderError;
  };
  /**
   * A warning that does not stop the draft: what a change of environment changed, the harness's own warning, such as a Signed out one's, or why
   * the default is not the one inherited.
   */
  const warning = (form: NewSessionForm): string | null =>
    [form.notice, form.choice.harness === undefined ? form.listed?.baseNote : null, form.listed?.warnings[harnessOf(form)]].filter((one) => one != null).join(' ') || null;
  /** The button's label: Run for a schedule, else the effective Run as's. */
  const buttonOf = (form: NewSessionForm): string => (form.schedule !== '' ? 'Run' : (RUN_AS.find((one) => one.value === runOf(form, typed))?.button ?? 'Start'));

  /**
   * Sends the draft with its opId: a run of its schedule at the managing environment, else a new session at the draft's environment. Done, the
   * draft goes, and, while it still shows, the work item it made opens in its place; refused, it stays with why; with no answer, it waits.
   */
  const send = async (draft: ShownDraft, text: string): Promise<DraftOutcome> => {
    const form = slice.get()!;
    const project = projectOf(form);

    if (project === null) return { refused: 'Choose a project.' };

    const scheduled = form.schedule !== '';
    const manager = where.manager(project);
    const address = addressOf(form);
    const post = where.post(address);

    if (!scheduled && post === null) return { refused: `${nameOf(address)} is not reached now.` };

    const harness = harnessOf(form);
    const message = text.trim();
    const { model, effort, speed } = form.choice;
    const sent = model === undefined ? { model: null } : { model: launchedId(model, form.listed?.lists[harness]?.models ?? []), modelRef: model };
    const answer = scheduled
      ? await call(manager.post, SCHEDULE_RUN, { opId: draft.opId, schedule: form.schedule })
      : await call(post!, NEW_SESSION, { opId: draft.opId, folder: form.folder.trim(), harness, ...inProject(project), ...sent, ...(effort === undefined ? {} : { effort }), ...(speed === undefined ? {} : { speed }), ...(message === '' ? {} : { prompt: message }), run: runOf(form, text), ...withMode(chosenMode(form.mode, form.listed?.modes[harness])) });

    if ('failed' in answer) {
      const error = String(answer.failed.body['error'] ?? 'The server did not answer.');

      // Only the server's refusal (4xx) says nothing was made; any other failure, such as an answer the page could not read, may follow one.
      return answer.failed.status >= 400 && answer.failed.status < 500 ? { refused: error } : { unknown: `${error} It may have been made; the list shows whether it was.` };
    }

    // A send's choices apply to it alone: the next draft starts at the defaults.
    chosen = null;

    // The work item opens in the draft's place only while the draft still shows there, not after Back to a phone's list or another row.
    if (cover.isNew()) {
      const seen = owners.seen();

      cover.end();
      if (seen) void selecting.select(answer.value.workItemId, null, false, scheduled ? manager.address : address === owners.own() ? null : address);
    }

    return { done: true };
  };

  const spec: DraftKindSpec = {
    kind: 'new-work-item',
    label: 'First message',
    placeholder: () => 'First message…',
    button: (draft) => {
      const form = slice.get();
      const label = form === null ? 'Start' : buttonOf(form);

      // A schedule runs in the managing environment, which only the tooltip names.
      const title = label === 'Run' ? `Run ${form!.schedule} in ${api.manager()?.name ?? 'the managing environment'} (Enter)` : label === 'Start' ? 'Start (Enter with a message)' : `${label} (Enter)`;

      return { label, title, hidden: draft.phase !== 'editing' };
    },
    note: (draft) => (slice.get() === null ? null : (h(NewSessionNote, { session: api, form: slice.get()!, draft }) as VNode)),
    chips: (draft) => (slice.get() === null ? null : (h(NewSessionChips, { session: api, form: slice.get()!, frozen: draft.phase !== 'editing', text: typed }) as VNode)),
    model: (draft) => (slice.get() === null ? null : newSessionModel(api, slice.get()!, draft.phase !== 'editing')),
    // Cancel asks first while the box holds a message; it waits while the send is on its way.
    cancel: (draft) => ({ disabled: draft.phase === 'sending', press: () => (typed.trim() === '' ? api.discard() : update({ asking: true })) }),
    dictates: true,
    emptyByButton: true,
    off: () => (slice.get()?.schedule ? 'The schedule runs its own prompt.' : null),
    ready: () => {
      const form = slice.get();

      return form !== null && (form.schedule !== '' || (form.listed !== null && form.places !== null)) && problem(form) === null;
    },
    send,
    dropsOnLeave: false,
    typed: (text) => {
      typed = text;
      // Run as and the button follow the box: Queue and Wait for me need a message.
      update({});
    },
    opened(_draft, kept) {
      // The box shows the kept draft's text once it opens; a new draft's is empty.
      typed = kept?.text ?? '';

      // Choices made in another project than the draft's now keep only the harness and Run as.
      const before: Partial<NewSessionForm> = chosen === null ? {} : projectOf(chosen) === chosen.readFor ? chosen : { ...chosen, environment: null, folder: '', schedule: '' };
      // A draft starts in its project's first environment, held as chosen, so it never moves to another unseen while the page is open.
      const environment = before.environment ?? where.places(projectOf({ project: before.project ?? null }))[0]?.address ?? owners.own();

      slice.set({ ...BLANK, ...before, environment });
      remember();
      void read();
    },
    // Only the box's text is kept on the device.
    fields: () => null,
    closed: () => {
      reads++;
      folderCheck++;
      stopCheck();
      slice.set(null);
      if (dialogs.shown() === 'new') dialogs.close();
    },
  };

  /** What the chips and the note read and command. */
  const api = {
    get: (): NewSessionForm | null => slice.get(),
    subscribe: slice.subscribe,
    /** The environments the draft can start in, its project's, the address it starts in, and an environment's name. */
    places: (): readonly NewSessionPlace[] => (slice.get() === null ? [] : where.places(projectOf(slice.get()!))),
    addressOf,
    nameOf,
    /** The projects the Project chip offers, the checked ones, while several are checked; none otherwise. */
    projects: (): readonly ProjectLook[] => (list.checked().length < 2 ? [] : list.checked().map((key) => list.lookOf(key))),
    projectOf,
    /** The managing environment of the draft's project, which runs its schedules; null before a project is chosen. */
    manager: () => ((project) => (project === null ? null : where.manager(project)))(slice.get() === null ? null : projectOf(slice.get()!)),
    repos: (): ReadonlyArray<{ name: string; folder: string }> => (slice.get() === null ? [] : reposOf(slice.get()!)),
    addRepository: owners.addRepository,
    schedules: () => schedulesOf(slice.get() === null ? null : projectOf(slice.get()!)),
    /**
     * The Project chip's choice: the message stays; the environment goes back to that project's first, its folders and schedules are read again,
     * and the harness chosen stays where that environment offers it.
     */
    chooseProject: (project: string): void => {
      const form = slice.get();

      if (form === null || form.project === project) return;

      const harness = form.choice.harness;

      choose({ project, environment: where.places(project)[0]?.address ?? owners.own(), folder: '', schedule: '', listed: null, places: null, folderError: null, notice: null });
      void read({ label: form.listed?.harnesses.find((one) => one.id === harness)?.label ?? harness ?? '' });
    },
    /**
     * The checked projects changed: a draft whose project is no longer the one its lists were read for goes back to that project's first
     * environment and reads them again; a project no longer checked leaves the chip empty.
     */
    projectsChanged: (): void => {
      const form = slice.get();

      if (form === null || shown()?.phase !== 'editing' || projectOf(form) === readFor) return;

      choose({ project: projectOf(form), environment: where.places(projectOf(form))[0]?.address ?? owners.own(), folder: '', schedule: '', listed: null, places: null, folderError: null, notice: null });
      void read();
    },
    harnessOf,
    runOf,
    problem,
    warning,
    /** The draft as it showed: sent and waiting, or refused, with why. */
    shown,
    /** The Harness and model choices made in this page, and the environment the draft starts in. */
    recent: () => ({ choices: recent, environment: slice.get() === null ? owners.own() : addressOf(slice.get()!) }),
    /**
     * Another environment: the message stays; the folder goes back to that environment's first repository, and the harness chosen stays only
     * where that environment offers it.
     */
    chooseEnvironment: (address: string): void => {
      const form = slice.get();

      if (form === null || addressOf(form) === address) return;

      const harness = form.choice.harness;

      choose({ environment: address, folder: '', listed: null, places: null, folderError: null, notice: null });
      void read({ label: form.listed?.harnesses.find((one) => one.id === harness)?.label ?? harness ?? '' });
    },
    /** Retry: reads the environment's harnesses and folders again. */
    retry: (): void => void read(),
    /** A folder chosen or typed: the server checks it. */
    chooseFolder: (folder: string): void => {
      choose({ folder: folder.trim(), folderError: null });
      checkFolder();
    },
    /** The Harness and model chosen: another harness starts at its own mode. */
    setChoice: (next: ModelPreference): void => {
      const form = slice.get();

      if (form === null) return;
      choose({ choice: next, notice: null, ...((next.harness ?? form.listed?.base) === harnessOf(form) ? {} : { mode: '' as const }) });
    },
    setMode: (mode: SessionMode): void => choose({ mode }),
    /** Run as: how a message runs, or with null a schedule's Run now. */
    setRun: (run: RunAs | null, schedule = ''): void => choose(run === null ? { schedule } : { run, schedule: '' }),
    /** Keep: Cancel's question goes, and the draft stays. */
    keep: (): void => update({ asking: false }),
    /** Cancel: the draft goes from the device and from the conversation's place, which shows what it covered. Not while it is on its way. */
    discard: (): void => {
      if (!cover.isNew() || shown()?.phase === 'sending') return;
      keepKindDraft({ item: NEW_WORK_OWNER, kind: 'new-work-item' }, null);
      chosen = null;
      cover.end();
    },
    /** Other folder…: the folder browser, as a dialog, at the draft's folder while the server takes it, else at the starting places. */
    browseFolders: (): void => {
      const form = slice.get();

      if (form === null) return;
      dialogs.open('new');
      void browse(form.folder.trim() !== '' && form.folderError === null ? form.folder.trim() : null);
    },
    browse: (path: string | null): void => void browse(path),
    /** Back: the draft again. */
    closeBrowser: (): void => {
      update({ browser: null });
      if (dialogs.shown() === 'new') dialogs.close();
    },
    /** Escape over the browser closes it. */
    escape: (): boolean => {
      api.closeBrowser();
      return true;
    },
    /** Use this folder: the browser's folder becomes the draft's. */
    useBrowsed: (): void => {
      const path = slice.get()?.browser?.path ?? null;

      if (path === null) return;
      api.closeBrowser();
      api.chooseFolder(path);
    },
  };

  drafts.register(spec, slice.subscribe);

  return {
    ...api,
    /** The + button and the draft row: the draft in the conversation's place, its box focused. */
    open: (): void => {
      if (list.checked().length === 0) return;
      cover.showNew();
      owners.show();
    },
    /** The draft row: its folder's label, while a draft is kept or shows; null otherwise. */
    row: (): { label: string; title: string; selected: boolean } | null => {
      const selected = cover.isNew();
      const kept = keptDraft({ item: NEW_WORK_OWNER, kind: 'new-work-item' });

      if (!selected && kept === undefined) return null;

      const form = selected ? slice.get() : null;
      const before = chosen ?? undefined;
      const folder = form?.folder ?? before?.folder ?? '';
      const address = form === null ? (before?.environment ?? where.places(projectOf(before ?? BLANK))[0]?.address ?? owners.own()) : addressOf(form);

      return { label: folder === '' ? 'Default folder' : folderLabel(folder, list.headerOf(address)?.repos ?? []), title: folder, selected };
    },
  };
}

export type NewSession = ReturnType<typeof newSession>;
/** What the chips and the note read and command. */
export type NewSessionApi = Omit<NewSession, 'open' | 'row'>;
