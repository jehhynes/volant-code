// The New session form: the `newSession` slice, which holds the form's fields, what the server listed for it and the folder browser over
// it, and the commands that change and send it. Only this module writes the slice; newSessionForm.tsx draws it.
import { samePath } from '@volant/domain/git/repo';
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import type { HarnessDescriptor, HarnessList, FolderPlaces } from '@volant/shared/routes/newSessionRoutes';
import { FOLDERS, NEW_SESSION, HARNESS_LIST, SCHEDULE_RUN } from '@volant/shared/routes/newSessionRoutes';
import type { SessionMode } from '@volant/shared/sessionMode';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import { device } from '../shell/deviceStorage.js';
import type { SelectCommands } from '../shell/selectCommands.js';
import type { Store } from '../shell/store.js';
import type { HeaderDialog } from './headerDialog.js';
import type { ListSlice } from './listSlice.js';
import type { ModelPreference } from '@volant/shared/models';
import { launchedId } from '@volant/domain/harnesses/models';
import { recentChoices } from '../models/recentChoices.js';

/** How long after the last key the form asks the server about a typed folder. */
export const FOLDER_CHECK_MS = 300;

/** What a form says when the server finds no harness's CLI and gives no reason. */
export const NO_HARNESS = 'No harness is installed.';

/** How the form runs a first message: an interactive session now, a task when there is room, or a task that waits for Start. */
export type RunAs = 'now' | 'queue' | 'wait';

/** The Run as choices, in the form's order. */
export const RUN_AS: ReadonlyArray<{ value: RunAs; label: string }> = [
  { value: 'now', label: 'Interactive, start now' },
  { value: 'queue', label: 'Task, queue to start' },
  { value: 'wait', label: 'Task, wait for me to start it' },
];

/** Where this device keeps the Run as chosen last, which the form offers next time. */
export const RUN_AS_KEY = 'volant.newSession.run';

/** The Model list's value for Other…, which shows a text box. */
export const OTHER_MODEL = ':other';

/** The model a Model list sends: null for Default, the typed name for Other…, else the choice's id. */
export function chosenModel(model: string, otherModel: string): string | null {
  return model === '' ? null : model === OTHER_MODEL ? otherModel.trim() : model;
}

/** The Repository list's Other folder…, which shows the Folder field. */
export const OTHER_FOLDER = ':other';

/** The repositories the form offers: those the server's folders list, else the list header's while they load. */
export function offeredRepos(form: Pick<NewSessionForm, 'places'>, header: Pick<PageHeader, 'repos'> | null): ReadonlyArray<{ name: string; folder: string }> {
  return form.places?.repos ?? header?.repos ?? [];
}

/** The listed repository the form's folder is, or null for Other folder…, as chosen or for a folder no repository has. */
export function chosenRepo(form: Pick<NewSessionForm, 'places' | 'folder' | 'otherFolder'>, header: Pick<PageHeader, 'repos'> | null): { name: string; folder: string } | null {
  return form.otherFolder ? null : (offeredRepos(form, header).find((repo) => form.folder !== '' && samePath(repo.folder, form.folder)) ?? null);
}

/** Whether a Model list can send: any choice but Other… with no name typed. */
export function modelReady(model: string, otherModel: string): boolean {
  return model !== OTHER_MODEL || otherModel.trim() !== '';
}

/** The folder browser over the form: a folder's subfolders, or the starting places while `path` is null. */
export interface FolderBrowser {
  readonly path: string | null;
  readonly parent: string | null;
  readonly folders: ReadonlyArray<{ readonly name: string; readonly path: string }>;
  readonly more: boolean;
  readonly busy: boolean;
  readonly error: string | null;
}

/** The form. `opId` stays the same for the form's retries, so the server creates once. */
export interface NewSessionForm {
  readonly opId: string;
  readonly folder: string;
  /** Whether Other folder… was chosen in the Repository list, which shows the Folder field even for a listed repository's folder. */
  readonly otherFolder: boolean;
  /** Why the server refuses the typed folder, or null. */
  readonly folderError: string | null;
  /** Whether the folder list under the field is open. */
  readonly folderOpen: boolean;
  readonly places: Readonly<FolderPlaces> | null;
  readonly browser: FolderBrowser | null;
  readonly harness: string;
  /** The harnesses whose CLI the server finds, in its order; null while they load. */
  readonly installed: ReadonlyArray<Readonly<HarnessDescriptor>> | null;
  /** The model, effort and speed chosen in `harness`; each absent one is the harness's own default. */
  readonly choice: Readonly<ModelPreference>;
  /** Each offered harness's model list with Models shown applied, and its own default model, effort and speed. */
  readonly lists: Readonly<NonNullable<HarnessList['lists']>>;
  readonly defaults: Readonly<Record<string, ModelPreference>>;
  /** For each harness whose modes switch, the mode its setting gives a new session; null for any other. */
  readonly modes: Readonly<Record<string, { default: SessionMode } | null>>;
  /** The mode chosen, or '' for the harness's default. */
  readonly mode: SessionMode | '';
  readonly prompt: string;
  readonly run: RunAs;
  readonly more: boolean;
  /** The schedule Run a schedule now runs, or '' for none. */
  readonly schedule: string;
  readonly busy: boolean;
  /** Why the form cannot be used, such as a failed harness lookup, or null. */
  readonly error: string | null;
  /** An offered harness's warning, such as a Signed out one's, by ID. */
  readonly warnings: Readonly<Record<string, string>>;
  /** Why the form starts at another harness than the default, which is not offered, or null. */
  readonly fallback: string | null;
  /** The server's refusal of the last Start, Add or Run, or null; a change of folder, harness or schedule clears it, since it answered another form. */
  readonly refusal: string | null;
}

const BLANK: NewSessionForm = { opId: '', folder: '', otherFolder: false, folderError: null, folderOpen: false, places: null, browser: null, harness: '', installed: null, choice: {}, lists: {}, defaults: {}, modes: {}, mode: '', prompt: '', run: 'now', more: false, schedule: '', busy: false, error: null, warnings: {}, fallback: null, refusal: null };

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

/** The mode a form sends: none while the operator kept the harness's default, else the one Runs as chose. */
export function chosenMode(mode: SessionMode | '', offered: { default: SessionMode } | null | undefined): SessionMode | undefined {
  return offered == null || mode === '' || mode === offered.default ? undefined : mode;
}

/** A request's `mode` field: none for the harness's default. */
export function withMode(mode: SessionMode | undefined): { mode?: SessionMode } {
  return mode === undefined ? {} : { mode };
}

/** The Run as this device chose last, Interactive, start now by default. */
function lastRun(): RunAs {
  const kept = device.read(RUN_AS_KEY);

  return kept === 'queue' || kept === 'wait' ? kept : 'now';
}

/**
 * Adds the New session form's slice to the store. `dialogs` shows the form; `list` gives the server's repositories and schedules, read as the form
 * acts; `selecting` opens the work item a send created; `signal` ends the folder check's timer with the page.
 */
export function newSession(
  store: Store,
  post: Post,
  dialogs: HeaderDialog,
  list: Pick<ListSlice, 'get'>,
  selecting: Pick<SelectCommands, 'select'>,
  now: () => number,
  signal: AbortSignal,
  /**
   * Where the form's work goes: `at` the address of the environment a new session starts in (null for the page's own); `manager` the commands
   * and address of the managing environment, which alone runs a schedule. Both the page's own when left out.
   */
  where: { at(): string | null; manager(): { post: Post; address: string | null } } = { at: () => null, manager: () => ({ post, address: null }) },
) {
  const slice = store.own<'newSession', NewSessionForm>('newSession', BLANK);
  // Kept only while the page is open (operator decision, 2026-12-12).
  const recent = recentChoices();
  let ops = 0;
  // Each folder check asked of the server while the operator types, so a newer one drops an older answer.
  let folderCheck = 0;
  let folderTimer: ReturnType<typeof setTimeout> | null = null;
  const stopCheck = (): void => {
    if (folderTimer !== null) {
      clearTimeout(folderTimer);
      folderTimer = null;
    }
  };

  signal.addEventListener('abort', stopCheck);

  /** Whether the form `opId` still shows, so an answer for it may change it. */
  const live = (opId: string): boolean => !signal.aborted && dialogs.shown() === 'new' && slice.get().opId === opId;
  const update = (change: Partial<NewSessionForm>): void => slice.set({ ...slice.get(), ...change });
  const updateBrowser = (change: Partial<FolderBrowser>): void => {
    const browser = slice.get().browser;

    if (browser !== null) update({ browser: { ...browser, ...change } });
  };
  /** Asks the server whether the typed folder can be used, shortly after the last key; its refusal shows under the field. */
  const checkFolder = (): void => {
    stopCheck();

    const run = ++folderCheck;
    const { opId, folder } = slice.get();
    const path = folder.trim();

    folderTimer = setTimeout(() => {
      folderTimer = null;

      if (path === '') {
        if (live(opId)) update({ folderError: null });
        return;
      }

      void call(post, FOLDERS, { path }).then((answer) => {
        if (run === folderCheck && live(opId)) {
          update({ folderError: 'failed' in answer ? String(answer.failed.body['error'] ?? 'Volant Code did not check the folder.') : null });
        }
      });
    }, FOLDER_CHECK_MS);
  };
  /** Opens the folder browser at `path`, or at the starting places with null. */
  const browse = async (path: string | null): Promise<void> => {
    const { opId, browser: before } = slice.get();

    if (path === null) {
      update({ folderOpen: false, browser: { path: null, parent: null, folders: [], more: false, busy: false, error: null } });
      return;
    }

    const browser: FolderBrowser = { path: before?.path ?? null, parent: before?.parent ?? null, folders: before?.folders ?? [], more: false, busy: true, error: null };

    update({ folderOpen: false, browser });

    const answer = await call(post, FOLDERS, { path });

    if (!live(opId) || slice.get().browser !== browser) {
      return;
    }

    if ('failed' in answer) {
      updateBrowser({ busy: false, error: String(answer.failed.body['error'] ?? 'Volant Code did not list the folder.') });
    } else if ('folders' in answer.value) {
      updateBrowser({ busy: false, path: answer.value.path, parent: answer.value.parent, folders: answer.value.folders, more: answer.value.more });
    } else {
      // A blank path answers the starting places, which list no folder.
      updateBrowser({ busy: false, path, parent: null, folders: [], more: false });
    }
  };

  return {
    get: (): NewSessionForm => slice.get(),
    subscribe: slice.subscribe,
    /** The Harness and model choices made in this page, and the environment a new session starts in by its address ('' for the page's own). */
    recent: () => ({ choices: recent, environment: where.at() ?? '' }),
    /**
     * The + button's form: the folder used last, else the first repository the server's folders list, else the list's first as it answers,
     * shown as its repository when it is a listed one; the default harness and Default model; Run as as this device chose last.
     */
    open: async (): Promise<void> => {
      const opId = `header-${now().toString(36)}-${(++ops).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

      stopCheck();
      slice.set({ ...BLANK, opId, run: lastRun() });
      dialogs.open('new');

      const [harnesses, places] = await Promise.all([call(post, HARNESS_LIST, {}), call(post, FOLDERS, { path: null })]);

      if (!live(opId)) {
        return;
      }

      const listed = 'value' in places && !('folders' in places.value) ? places.value : null;
      const form = slice.get();
      const offered = 'value' in harnesses ? harnesses.value : null;
      const installed = offered?.harnesses ?? [];
      const named = offered?.defaultHarness ?? '';
      const choice = harnessChoice(named, named, installed, offered?.statuses ?? {}, offered?.unavailable ?? {});

      const header = list.get().header;
      // A folder typed while the server answered stays.
      const folder = form.folder === '' ? (listed?.recent[0] ?? listed?.repos[0]?.folder ?? header?.repos[0]?.folder ?? '') : form.folder;

      update({
        places: listed,
        folder,
        // A folder no listed repository has shows as Other folder…, and stays there as it changes.
        otherFolder: form.otherFolder || (folder !== '' && !offeredRepos({ places: listed }, header).some((repo) => samePath(repo.folder, folder))),
        installed,
        error: installed.length === 0 ? String(offered?.error ?? ('failed' in harnesses ? harnesses.failed.body['error'] : undefined) ?? NO_HARNESS) : null,
        harness: choice.harness,
        warnings: offered?.warnings ?? {},
        fallback: choice.note,
        choice: {},
        lists: offered?.lists ?? {},
        defaults: offered?.defaults ?? {},
        modes: offered?.modes ?? {},
      });
    },
    /** Closes the form, unless it is sending. */
    close: (): void => {
      if (slice.get().busy) return;
      stopCheck();
      dialogs.close();
    },
    /** Escape: closes the folder list or the folder browser, and answers whether it did, so the form closes otherwise. */
    escape: (): boolean => {
      const { folderOpen, browser } = slice.get();

      if (!folderOpen && browser === null) return false;
      update({ folderOpen: false, browser: null });
      return true;
    },
    /** The typed folder: the server checks it; `listing` opens the folder list under the field, as typing does. */
    typeFolder: (folder: string, listing: boolean): void => {
      if (slice.get().folder === folder) return;
      update({ folder, folderError: null, folderOpen: listing, refusal: null });
      checkFolder();
    },
    /** A repository chosen in the Repository list, whose folder the session runs in, or `OTHER_FOLDER`, which shows the Folder field. */
    chooseRepo: (name: string): void => {
      if (name === OTHER_FOLDER) {
        update({ otherFolder: true });
        return;
      }

      const repo = offeredRepos(slice.get(), list.get().header).find((one) => one.name === name);

      if (repo !== undefined) {
        update({ folder: repo.folder, otherFolder: false, folderOpen: false, folderError: null, refusal: null });
        checkFolder();
      }
    },
    /** The Harness and model chosen: another offered harness starts at its own mode; each field left out is the harness's own default. */
    setChoice: (next: ModelPreference): void => {
      const form = slice.get();
      const harness = next.harness ?? form.harness;
      const { harness: _harness, ...choice } = next;

      if (!(form.installed ?? []).some((one) => one.id === harness)) return;
      update({ harness, choice, ...(harness === form.harness ? {} : { mode: '' as const, refusal: null }) });
    },
    /** The mode chosen in the Mode select. */
    setMode: (mode: SessionMode): void => update({ mode }),
    setPrompt: (prompt: string): void => update({ prompt }),
    /** The schedule Run a schedule now runs, or '' for none. */
    setSchedule: (schedule: string): void => update({ schedule, refusal: null }),
    setRun: (run: RunAs): void => update({ run }),
    toggleFolders: (): void => update({ folderOpen: !slice.get().folderOpen }),
    pickFolder: (folder: string): void => {
      update({ folder, folderOpen: false, folderError: null, refusal: null });
      checkFolder();
    },
    /** Browse…: the browser at the typed folder while the server takes it, else at the starting places. */
    browseFolders: (): void => {
      const { folder, folderError } = slice.get();

      void browse(folder.trim() !== '' && folderError === null ? folder.trim() : null);
    },
    browse: (path: string | null): void => void browse(path),
    /** Back: the form again. */
    closeBrowser: (): void => update({ browser: null }),
    /** Use this folder: the browser's folder becomes the form's. */
    useBrowsed: (): void => {
      const path = slice.get().browser?.path ?? null;

      if (path === null) return;
      // A check of the folder typed before drops its answer.
      folderCheck++;
      stopCheck();
      update({ folder: path, folderError: null, browser: null, refusal: null });
    },
    /** Another installed harness, whose models differ, so the model goes back to Default. */
    chooseHarness: (harness: string): void => {
      const form = slice.get();

      if (harness !== form.harness && (form.installed ?? []).some((one) => one.id === harness)) {
        update({ harness, choice: {}, mode: '', refusal: null });
      }
    },
    /** More options, which hides the schedule to run as it closes. */
    toggleMore: (): void => {
      const more = !slice.get().more;

      update({ more, ...(more || slice.get().schedule === '' ? {} : { schedule: '', refusal: null }) });
    },
    /**
     * Start, Add or Run: sends the form, as a run of its schedule when it names one; a schedule the list no longer has runs nothing. A refusal
     * keeps it open with the reason, and the work item it created opens, a task that waits or queues included.
     */
    go: async (): Promise<void> => {
      const form = slice.get();
      const schedules = list.get().header?.schedules ?? [];

      if (form.busy || !live(form.opId)) return;

      const scheduled = form.schedule !== '';

      // A schedule gone from the list since it was chosen runs nothing: the form stays open with why.
      if (scheduled && !schedules.some((one) => one.name === form.schedule)) {
        update({ refusal: `The schedule ${form.schedule} is no longer in settings.json.` });
        return;
      }

      update({ busy: true, refusal: null });

      // The environment chosen when it was sent, and the manager, which runs a schedule, whatever changes while the server answers.
      const at = where.at();
      const manager = where.manager();
      const message = form.prompt.trim();
      const run: RunAs = message === '' ? 'now' : form.run;
      const { model, effort, speed } = form.choice;
      const sent = model === undefined ? { model: null } : { model: launchedId(model, form.lists[form.harness]?.models ?? []), modelRef: model };
      const answer = scheduled
        ? await call(manager.post, SCHEDULE_RUN, { opId: form.opId, schedule: form.schedule })
        : await call(post, NEW_SESSION, { opId: form.opId, folder: form.folder.trim(), harness: form.harness, ...sent, ...(effort === undefined ? {} : { effort }), ...(speed === undefined ? {} : { speed }), ...(message === '' ? {} : { prompt: message }), run, ...withMode(chosenMode(form.mode, form.modes[form.harness])) });

      if (slice.get().opId !== form.opId) return;

      if ('failed' in answer) {
        const now = slice.get();
        // A folder, harness or schedule changed while the server answered gets no refusal of the form sent.
        const same = now.folder === form.folder && now.harness === form.harness && now.schedule === form.schedule;

        update({ busy: false, refusal: same ? String(answer.failed.body['error'] ?? 'The server did not answer.') : null });
        return;
      }

      update({ busy: false });

      if (!scheduled && message !== '') {
        // A browser that keeps nothing offers the default next time.
        device.write(RUN_AS_KEY, run);
      }

      if (dialogs.shown() === 'new') {
        stopCheck();
        dialogs.close();
      }

      void selecting.select(answer.value.workItemId, null, false, scheduled ? manager.address : at);
    },
  };
}

export type NewSession = ReturnType<typeof newSession>;
