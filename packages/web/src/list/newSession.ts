// The list header's New session: a composer draft of the `new-work-item` kind (kindDrafts.ts), shown in the conversation's place while the
// `newSessionCover` slice names it; its text and Project pick go when it closes, its environment, folder, model choice and schedule stay for
// this page only (operator decisions 2026-12-12, 2026-12-19). Its chips (newSessionChips.tsx) choose the project while the page reaches
// several, preset to the one checked, else empty, a pick of an unchecked one checking it (operator decision 2026-12-19); the environment, the
// folder, the harness and model, and Run as with each schedule's Run now; its button, Send's arrow, starts an interactive session or runs the
// schedule. The `newSession` slice holds the shown draft's choices and what its environment listed for it, and the folder browser over it;
// only this module writes it and the cover.
import { launchedId } from '@volant/domain/harnesses/models';
import type { ModelPreference } from '@volant/shared/models';
import { UPLOAD_MS } from '@volant/shared/routes/route';
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import type { EnvironmentIcon } from '@volant/shared/routes/pageRoutes';
import type { HarnessDescriptor, HarnessList, FolderPlaces, SessionFile } from '@volant/shared/routes/newSessionRoutes';
import { FOLDERS, NEW_SESSION, HARNESS_LIST, SCHEDULE_RUN } from '@volant/shared/routes/newSessionRoutes';
import { h } from 'preact';
import type { VNode } from 'preact';
import { call } from '../connection/call.js';
import { failureOf } from '../connection/request.js';
import type { Post } from '../connection/call.js';
import { keepKindDraft, NEW_WORK_OWNER, poolOwner } from '../conversation/drafts.js';
import type { DraftKindSpec, DraftOutcome, ShownDraft } from '../conversation/kindDrafts.js';
import { draftMode } from '../conversation/permissionMode.js';
import type { SelectCommands } from '../shell/selectCommands.js';
import type { Store } from '../shell/store.js';
import type { HeaderDialog } from './headerDialog.js';
import type { ProjectLook } from './listState.js';
import { folderLabel, NewSessionChips, newSessionModel, NewSessionNote } from './newSessionChips.js';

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


/** The folder browser over the draft: a folder's subfolders, or the starting places while `path` is null. */
export interface FolderBrowser {
  readonly path: string | null;
  readonly parent: string | null;
  readonly folders: ReadonlyArray<{ readonly name: string; readonly path: string }>;
  readonly more: boolean;
  readonly busy: boolean;
  readonly error: string | null;
}

/** What the chosen environment lists for a new session: its harnesses with their models, defaults and warnings. */
export interface NewSessionListed {
  readonly sessionFiles?: boolean;
  readonly harnesses: ReadonlyArray<Readonly<HarnessDescriptor>>;
  readonly lists: Readonly<NonNullable<HarnessList['lists']>>;
  readonly defaults: Readonly<Record<string, ModelPreference>>;
  /** Whether the selector offers the effort levels above High (`ui.extremeEffort`). */
  readonly extremeEffort?: boolean;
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
  /** The project the Project chip chose, which holds while it is checked; null until one is chosen. */
  readonly project: string | null;
  /** The environment it starts in, by address; null for the project's first. */
  readonly environment: string | null;
  readonly folder: string;
  /** Why the server refuses the folder, or null. */
  readonly folderError: string | null;
  /** The Model and harness chip's choice, its harness among it; {} to inherit. */
  readonly choice: Readonly<ModelPreference>;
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
  /** The project and environment a send was last refused in, whose refusal shows only while the draft is still there. */
  readonly refusedIn: string | null;
}

const BLANK: NewSessionForm = { project: null, environment: null, folder: '', folderError: null, choice: {}, schedule: '', places: null, listed: null, browser: null, notice: null, failed: null, refusedIn: null };
const NO_PLACES: FolderPlaces = { recent: [], repos: [], worktrees: [], computer: [] };

/** The choices of the draft that this page remembers: kept in the page only, never on the device (operator decision 2026-12-12). */
interface Chosen {
  /** The project its environment, folder and schedule were chosen in. */
  readonly readFor: string | null;
  readonly environment: string | null;
  readonly folder: string;
  readonly choice: Readonly<ModelPreference>;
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
    /** The draft no longer shows, and goes. */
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
   * The checked projects' keys and every project the page reaches; checks a project in the list's filter; the header of the environment at an
   * address; a project's schedules, from its managing environment's header.
   */
  readonly list: {
    checked(): readonly string[];
    projects(): readonly ProjectLook[];
    show(project: string): void;
    headerOf(address: string): PageHeader | null;
    schedules(project: string): PageHeader['schedules'];
  };
  /**
   * The environments of a project the page can send commands to, the page's own first (of every checked project for null); the commands of one
   * by its address, null when the page no longer reaches it; a project's managing environment, which alone runs its schedules; and, once the
   * environment at an address took the checked projects (`page-projects`), why it refused them, else null, as the server refuses a project
   * the page does not show.
   */
  readonly where: {
    places(project: string | null): readonly NewSessionPlace[];
    post(address: string): Post | null;
    manager(project: string): { post: Post; address: string | null; name: string };
    bound(address: string): Promise<string | null>;
  };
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
  /** The draft's choices, in this page only: a reload starts them again at their defaults. */
  let chosen: Chosen | null = null;
  /** Remembers the shown draft's choices, with the project they were made in, while the page is open; none while it has no project. */
  const remember = (): void => {
    const form = slice.get();
    const project = form === null ? null : projectOf(form);

    if (cover.isNew() && form !== null && project !== null) chosen = { readFor: project, environment: form.environment, folder: form.folder, choice: form.choice, schedule: form.schedule };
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
  /** The change of environment or project of the read that failed, which Retry carries, so its harness still gives way. */
  let retryMoved: { label: string } | null = null;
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
   * After a change of environment (`moved`), a harness chosen that it does not offer gives way to the one it uses, and the note says so.
   */
  const read = async (moved: { label: string } | null = null): Promise<void> => {
    const form = slice.get();
    const mine = ++reads;

    retryMoved = moved;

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
      update({ listed: { harnesses: [], lists: {}, defaults: {}, warnings: {}, unavailable: {}, base: '', baseNote: null, error: `${nameOf(address)} is not reached now. Choose another environment.` }, places: NO_PLACES });
      return;
    }

    const unbound = await where.bound(address);

    if (mine !== reads || slice.get() === null) return;
    // A refused bind shows as a list not read, whose Retry binds again.
    if (unbound !== null) {
      update({ places: null, listed: null, failed: unbound });
      return;
    }

    // The folders show as they come: the harness list can wait for a first detection, or fail.
    const showFolders = async () => {
      const answer = await call(post, FOLDERS, { path: null, ...inProject(project) });
      const now = slice.get();

      if (mine === reads && now !== null && 'value' in answer && !('folders' in answer.value)) {
        // The project's folders as the server lists them, so a project with none leaves Folder empty.
        const folder = now.folder === '' ? (answer.value.repos[0]?.folder ?? answer.value.recent[0] ?? '') : now.folder;

        update({ places: answer.value, folder });
        if (folder !== now.folder) remember();
        checkFolder();
      }

      return answer;
    };
    const [harnesses, places] = await Promise.all([call(post, HARNESS_LIST, {}), showFolders()]);

    if (mine !== reads || slice.get() === null) return;

    // A list not read changes no choice: the note says so, with Retry.
    if (!('value' in harnesses) || !('value' in places) || 'folders' in places.value) {
      const reason = 'failed' in harnesses ? harnesses.failed.body['error'] : 'failed' in places ? places.failed.body['error'] : undefined;

      update({ listed: null, failed: `${nameOf(address)} did not list its ${'value' in harnesses ? 'folders' : 'harnesses'}${reason === undefined ? '.' : `: ${String(reason)}`}` });
      return;
    }

    const offered = harnesses.value;
    const installed = offered?.harnesses ?? [];
    const named = offered?.defaultHarness ?? '';
    const base = harnessChoice(named, named, installed, offered?.statuses ?? {}, offered?.unavailable ?? {});
    const now = slice.get()!;
    const gone = moved !== null && now.choice.harness !== undefined && !installed.some((one) => one.id === now.choice.harness) ? now.choice.harness : null;
    // The mode the first list shows is kept, so a later environment or project keeps it: only a pick in the flyout changes a draft's mode.
    const harness = (gone === null ? now.choice.harness : undefined) ?? base.harness;
    const shown = draftMode(installed.find((one) => one.id === harness), now.choice);
    const permission = now.choice.permission ?? (shown === null ? undefined : { harness, mode: shown });
    const choice = { ...(gone === null ? now.choice : {}), ...(permission === undefined ? {} : { permission }) };

    update({
      choice,
      ...(gone === null ? {} : { notice: [`${nameOf(address)} does not offer ${moved!.label}.`, offered?.unavailable?.[gone], `Using ${installed.find((one) => one.id === base.harness)?.label ?? base.harness} instead.`].filter((one) => one !== undefined).join(' ') }),
      listed: {
        sessionFiles: offered?.sessionFiles === true,
        harnesses: installed,
        lists: offered?.lists ?? {},
        defaults: offered?.defaults ?? {},
        extremeEffort: offered?.extremeEffort === true,
        warnings: offered?.warnings ?? {},
        unavailable: offered?.unavailable ?? {},
        base: base.harness,
        baseNote: base.note,
        error: installed.length === 0 ? (offered?.error ?? NO_HARNESS) : null,
      },
    });

    remember();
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

  /**
   * Sends the draft with its opId: a run of its schedule at the managing environment, else a new session at the draft's environment. Done, the
   * draft goes, and, while it still shows, the work item it made opens in its place; refused, it stays with why; with no answer, it waits.
   */
  const send = async (draft: ShownDraft, text: string, _dictated: boolean, files: SessionFile[]): Promise<DraftOutcome> => {
    const form = slice.get()!;
    const project = projectOf(form);

    if (project === null) return { refused: 'Choose a project.' };

    const scheduled = form.schedule !== '';
    if (!scheduled && files.length > 0 && form.listed?.sessionFiles !== true) return { refused: 'Update Volant Code on this environment to attach files to the first message.' };
    const manager = where.manager(project);
    const address = addressOf(form);
    const post = where.post(address);

    if (!scheduled && post === null) return { refused: `${nameOf(address)} is not reached now.` };

    const unbound = await where.bound(scheduled ? (manager.address ?? owners.own()) : address);

    if (unbound !== null) return { refused: unbound };

    const harness = harnessOf(form);
    const message = text.trim();
    const { model, effort, speed } = form.choice;
    // The mode the chip shows goes explicitly, so the environment never falls back to another.
    const permission = draftMode(form.listed?.harnesses.find((one) => one.id === harness), form.choice);
    const sent = model === undefined ? { model: null } : { model: launchedId(model, form.listed?.lists[harness]?.models ?? []), modelRef: model };
    const answer = scheduled
      ? await call(manager.post, SCHEDULE_RUN, { opId: draft.opId, schedule: form.schedule })
      : await call(post!, files.length === 0 ? NEW_SESSION : { ...NEW_SESSION, timeoutMs: UPLOAD_MS }, { opId: draft.opId, folder: form.folder.trim(), harness, ...inProject(project), ...sent, ...(effort === undefined ? {} : { effort }), ...(speed === undefined ? {} : { speed }), ...(permission === null ? {} : { permissionMode: permission }), ...(message === '' ? {} : { prompt: message }), ...(files.length === 0 ? {} : { files }) });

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
      const schedule = slice.get()?.schedule ?? '';

      // Send's arrow, named by its tooltip (operator decision 2026-12-19); a schedule runs in the managing environment, which only the tooltip names.
      return schedule === ''
        ? { label: 'Start', title: 'Start (Enter with a message)', hidden: draft.phase !== 'editing', arrow: true }
        : { label: 'Run', title: `Run ${schedule} in ${api.manager()?.name ?? 'the managing environment'} (Enter)`, hidden: draft.phase !== 'editing', arrow: true };
    },
    note: (draft) => (slice.get() === null ? null : (h(NewSessionNote, { session: api, form: slice.get()!, draft }) as VNode)),
    chips: (draft) => (slice.get() === null ? null : (h(NewSessionChips, { session: api, form: slice.get()!, frozen: draft.phase !== 'editing' }) as VNode)),
    model: (draft) => (slice.get() === null ? null : newSessionModel(api, slice.get()!, draft.phase !== 'editing')),
    // Choosing a work item leaves the draft (`ComposerFeature.mayLeave`); only one sent with no answer offers Cancel.
    cancel: (draft) => (draft.phase === 'unknown' ? { disabled: false, press: api.discard } : null),
    dictates: true,
    choices: () => ((form) => form && [projectOf(form), addressOf(form), form.folder, form.choice, form.schedule])(slice.get()),
    attaches: () => true,
    emptyByButton: true,
    off: () => (slice.get()?.schedule ? 'The schedule runs its own prompt.' : null),
    ready: () => {
      const form = slice.get();

      return form !== null && (form.schedule !== '' || (form.listed !== null && form.places !== null)) && problem(form) === null;
    },
    send: async (draft, text, dictated, files) => {
      const where = ((form) => `${projectOf(form)}\n${addressOf(form)}`)(slice.get()!);
      const outcome = await send(draft, text, dictated, files);

      if ('refused' in outcome && slice.get() !== null) update({ refusedIn: where });
      return outcome;
    },
    dropsOnLeave: true,
    opened() {
      // The Project chip's pick is not kept, so several checked projects show the tiles again (operator decision 2026-12-19); choices made in
      // another project than the draft's now keep only the harness.
      const project = projectOf({ project: null });
      const before: Partial<NewSessionForm> = chosen === null ? {} : project !== null && project === chosen.readFor ? chosen : { choice: chosen.choice };
      // A draft starts in its project's first environment, held as chosen, so it never moves to another unseen while the page is open.
      const environment = before.environment ?? where.places(project)[0]?.address ?? owners.own();

      slice.set({ ...BLANK, ...before, environment });
      remember();
      void read();
    },
    fields: () => null,
    // Nothing is kept once it closes: the next draft starts empty, as after a reload.
    closed: () => {
      keepKindDraft({ item: NEW_WORK_OWNER, kind: 'new-work-item' }, null);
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
    /** The projects the Project chip offers, every one the page reaches, while it reaches several; none otherwise. */
    projects: (): readonly ProjectLook[] => (list.projects().length < 2 ? [] : list.projects()),
    projectOf,
    /** The managing environment of the draft's project, which runs its schedules; null before a project is chosen. */
    manager: () => ((project) => (project === null ? null : where.manager(project)))(slice.get() === null ? null : projectOf(slice.get()!)),
    repos: (): ReadonlyArray<{ name: string; folder: string }> => (slice.get() === null ? [] : reposOf(slice.get()!)),
    addRepository: owners.addRepository,
    schedules: () => schedulesOf(slice.get() === null ? null : projectOf(slice.get()!)),
    /**
     * The Project chip's choice: the message stays; the environment goes back to that project's first, its folders and schedules are read again,
     * and the harness chosen stays where that environment offers it. An unchecked project is checked, so the server takes it and the list
     * shows the work.
     */
    chooseProject: (project: string): void => {
      const form = slice.get();

      if (form === null || projectOf(form) === project) return;

      const harness = form.choice.harness;
      // The environment, folder and schedule last chosen in this project come back, as when a draft reopens in it.
      const earlier = chosen !== null && chosen.readFor === project && where.places(project).some((one) => one.address === chosen!.environment) ? chosen : null;

      choose({ project, environment: earlier?.environment ?? where.places(project)[0]?.address ?? owners.own(), folder: earlier?.folder ?? '', schedule: earlier?.schedule ?? '', listed: null, places: null, folderError: null, notice: null });
      // The read below follows the pick, so the change of checked projects it makes reads nothing itself (`projectsChanged`).
      readFor = project;
      if (!list.checked().includes(project)) {
        list.show(project);
        // Remembered again once checked, as `choose` paired these choices with the project checked before.
        remember();
      }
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
    problem,
    warning,
    /** The draft as it showed: sent and waiting, or refused, with why. */
    shown,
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
    /** Why the last send was refused, while the draft is still in the project and environment it was refused in; else null. */
    refusal: (form: NewSessionForm, draft: ShownDraft): string | null => (form.refusedIn === `${projectOf(form)}\n${addressOf(form)}` ? draft.error : null),
    /** Retry: reads the environment's harnesses and folders again. */
    retry: (): void => void read(retryMoved),
    /** A folder chosen or typed: the server checks it. */
    chooseFolder: (folder: string): void => {
      choose({ folder: folder.trim(), folderError: null });
      checkFolder();
    },
    /** The Model and harness chosen. */
    setChoice: (next: ModelPreference): void => choose({ choice: next, notice: null }),
    /** Run as: a schedule's Run now, or '' for an interactive session. */
    setSchedule: (schedule: string): void => choose({ schedule }),
    /** Cancel, on a draft sent with no answer: it goes from the conversation's place, which shows what it covered. */
    discard: (): void => {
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
    browse,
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
  // A draft kept before a reload, or by a page of an earlier build, does not show again.
  keepKindDraft({ item: NEW_WORK_OWNER, kind: 'new-work-item' }, null);

  return {
    ...api,
    /** The + button: the draft in the conversation's place, its box focused. */
    open: (): void => {
      if (list.checked().length === 0) return;

      const form = slice.get();

      // A draft kept under a phone's list by Back drops its Project pick, so several checked projects show the tiles again; its message stays.
      if (form !== null && !owners.seen() && form.project !== null && list.checked().length > 1) {
        choose({ project: null, environment: where.places(null)[0]?.address ?? owners.own(), folder: '', schedule: '', listed: null, places: null, folderError: null, notice: null });
        void read();
      }
      cover.showNew();
      owners.show();
    },
  };
}

export type NewSession = ReturnType<typeof newSession>;
/** What the chips and the note read and command. */
export type NewSessionApi = Omit<NewSession, 'open'>;
