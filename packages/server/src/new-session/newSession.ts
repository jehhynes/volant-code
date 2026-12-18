// The routes that make new sessions or read folders for them: the New session form's folders, its new session or task, a schedule
// run now, and New session in this work item….
import { mentionOf } from '@volant/shared/fileMention';
import { rmSync } from 'node:fs';
import { writeUpload } from '../conversation/uploads.js';
import { FOLDERS, MAX_SESSION_FILE_BYTES, NEW_SESSION, PAGE_SESSION, SCHEDULE_RUN } from '@volant/shared/routes/newSessionRoutes';
import type { NewSessionMade, SessionFile } from '@volant/shared/routes/newSessionRoutes';
import type { SessionMode } from '@volant/shared/sessionMode';
import { pageClosed } from '../access/pageScopes.js';
import { allowedFolder, folderPlaces, listFolder, rootList } from './folders.js';
import type { FolderRoots } from './folders.js';
import type { ComputerPlaces } from '../files/places.js';
import { OPERATION_REUSED, operationKey, record, repeated } from '../routes/operations.js';
import type { OperationKey, Operations } from '../routes/operations.js';
import { handleRoute, handleWorkItemRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import type { FlowRunner } from '../flow/flowRunner.js';
import type { ModelRef } from '@volant/shared/models';

/** The effort and speed chosen with a model; each left out for the inherited one. */
export type ModelLevels = { effort?: string; speed?: string; permissionMode?: string };

/** How many answers Run a schedule now keeps by page key and `opId`, so a retried command runs once. */
const KEPT = 100;

export interface NewSessionDeps {
  /** The registered harnesses, in order; `switches`: its sessions run in one mode at a time, which the operator chooses. */
  harnesses(): ReadonlyArray<{ id: string; label: string; switches?: boolean; permissionModes?: readonly string[] }>;
  /** The folders the form offers first for project `project`, which bound a paired device's folders. */
  folderRoots(project: string): FolderRoots;
  /** The project the page that holds `key` makes new work in when it names none: the first it shows; null when this environment runs none of them. */
  project(key: string): string | null;
  /** The places this computer's page offers besides the home folder, such as its drives. */
  computerPlaces: ComputerPlaces;
  /** Puts a folder new work was created in first among project `project`'s recent folders. */
  rememberFolder(project: string, folder: string): void;
  /** The stored operations of New session, so a repeated one creates nothing more. */
  operations: Operations;
  /** Who holds page key `key`: its sign-in, whose operations a page reconnected under a new key finds, or null for a key no open page holds. */
  actor(key: string): string | null;
  now(): number;
  uploadDir?: string;
  /**
   * Makes a standalone session, empty or with `prompt` as its first message, and starts it: its work item, or why not. `made`
   * runs with the work item in the transaction that makes it.
   */
  newStandalone(project: string, folder: string, harness: string, model: ModelRef | null, prompt: string | null, made: (workItemId: number) => void, mode?: SessionMode, levels?: ModelLevels, attachPrompt?: (workItemId: number) => string): { workItemId: number } | { refused: string };
  /** The names of the schedules the list header offers. */
  schedules(): string[];
  /** Runs a schedule now: the run's work item, or why not. */
  runSchedule(name: string): { workItemId: number } | { refused: string };
  /**
   * Starts a new session of the work item with `prompt`, the operator's first message, in `harness` or else its latest session's, with `model`
   * when not null, once the sessions of its ticket in a turn were stopped: the session, or why not. `made` runs with the session in the
   * transaction that makes it.
   */
  newItemSession(workItemId: number, prompt: string, harness: string | undefined, model: ModelRef | null, made: (sessionId: string) => void, mode?: SessionMode, levels?: ModelLevels): Promise<{ sessionId: string } | { refused: string }>;
  /** Opens a work item on the page that holds `key`, as its `select` does. */
  show(key: string, workItemId: number): void;
  /** What the page that holds `key` shows: its work item and the earlier session it chose, as text to compare; null for no page. */
  shown(key: string): string | null;
  /** Sends each page its work item's entry again. */
  workItemChanged(): void;
}

/** The work New session, New session in this work item… and Run now make through the flow: a standalone session, a work item's session and a schedule's run. */
export function flowWork(flow: Pick<FlowRunner, 'makeWorkItem' | 'runSchedule' | 'startItemSession'>): Pick<NewSessionDeps, 'newStandalone' | 'runSchedule' | 'newItemSession'> {
  return {
    newItemSession: (workItemId, prompt, harness, model, made, mode, levels) => flow.startItemSession(workItemId, prompt, harness, model, made, undefined, mode, levels),
    newStandalone: (project, folder, harness, model, prompt, made, mode, levels, attachPrompt) => flow.makeWorkItem({ type: 'new-session', project, repoRoot: folder, harness, model, ...(prompt === null ? {} : { prompt }), ...(mode === undefined ? {} : { mode }), ...levels, ...(attachPrompt === undefined ? {} : { attachPrompt }) }, 'The session was not made.', made),
    runSchedule: (name) => flow.runSchedule(name),
  };
}

/** The refusal of a harness that is not registered, which names the registered ones, as "Choose Claude or Codex.". */
export function harnessChoiceError(labels: readonly string[]): string {
  return labels.length === 0 ? 'No harness is registered.' : `Choose ${labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(', ')} or ${labels.at(-1)}`}.`;
}

/** Why a mode is refused for `harness`: one whose modes do not switch takes none. */
export const NO_MODE_CHOICE = "This harness's sessions run in one mode, so no mode can be chosen.";

/** Keeps `answer` by `key`, dropping the oldest past `KEPT`. */
function keep<T>(answers: Map<string, T>, key: string, answer: T): void {
  answers.set(key, answer);

  for (const old of [...answers.keys()].slice(0, -KEPT)) {
    answers.delete(old);
  }
}

class AttachmentError extends Error {}

function firstMessageFiles(files: SessionFile[], text: string, now: number, dir?: string) {
  const paths: string[] = [];
  return {
    prompt(workItemId: number): string {
      const decoded = files.map(({ name, base64 }) => {
        const bytes = Buffer.from(base64, 'base64');
        if (bytes.toString('base64') !== base64) throw new AttachmentError(`${name} is not a valid attachment.`);
        return { name, bytes };
      });

      if (decoded.reduce((size, file) => size + file.bytes.length, 0) > MAX_SESSION_FILE_BYTES) {
        throw new AttachmentError('Files in the first message must total at most 10 MB.');
      }

      const mentions = decoded.map(({ name, bytes }) => {
        let saved: ReturnType<typeof writeUpload>;
        try {
          saved = writeUpload(name, bytes, now, workItemId, dir);
        } catch (error) {
          throw new AttachmentError(`${name} was not saved: ${(error as Error).message}`);
        }

        if ('error' in saved) throw new AttachmentError(saved.error);
        paths.push(saved.path);
        const mention = mentionOf(saved.path.replaceAll('\\', '/'));
        if (mention === null) throw new AttachmentError(`${name} could not be attached because its path contains quotes or line breaks.`);
        return mention;
      });

      return [text.trimEnd(), ...mentions].filter(Boolean).join(' ');
    },
    discard(): void {
      for (const path of paths) rmSync(path, { force: true });
    },
  };
}

export function newSessionRoutes(deps: NewSessionDeps): RouteHandler[] {
  // Each success by page key and `opId`; a refusal is not kept, so a retry after it runs again.
  const ran = new Map<string, ReplyTo<typeof SCHEDULE_RUN>>();
  // New session in this work item… while it waits for the sessions it stopped, by sign-in and `opId`, so a page's retry waits for the same start.
  const starting = new Map<string, { input: string; reply: Promise<ReplyTo<typeof PAGE_SESSION>> }>();

  return [
    // Without `path`, the starting places, the home folder and drives only on this computer's page; with one, its subfolders.
    // The router let a route that names no project through only where this environment runs one of the page's projects.
    handleRoute(FOLDERS, async ({ path, project }, { key, remote }) => {
      const roots = deps.folderRoots(project ?? deps.project(key) ?? '');

      if (path === null || path.trim() === '') {
        return { status: 200, body: await folderPlaces(roots, !remote, deps.computerPlaces) };
      }

      const listed = await listFolder(path, remote ? rootList(roots) : null);

      return 'error' in listed ? { status: 400, body: listed } : { status: 200, body: listed };
    }),
    // A standalone session that starts at once, with the first message when there is one. The folder must pass `allowedFolder`; the work
    // item opens on the page.
    handleRoute(NEW_SESSION, async ({ opId, folder, harness, model, modelRef, prompt, mode, effort, speed, permissionMode, files, project: named }, { key, remote }) => {
      const harnesses = deps.harnesses();

      if (!harnesses.some((one) => one.id === harness)) {
        return { status: 400, body: { error: harnessChoiceError(harnesses.map((one) => one.label)) } };
      }

      if (mode !== undefined && harnesses.find((one) => one.id === harness)?.switches !== true) {
        return { status: 400, body: { error: NO_MODE_CHOICE } };
      }

      if (modeMissing(harnesses, harness, permissionMode)) {
        return { status: 400, body: { error: CHOOSE_PERMISSION_MODE } };
      }

      const message = prompt?.trim() ?? '';

      // A success is kept by sign-in and `opId`, bound to the request; a refusal is not kept, so a retry after it runs again.
      const actor = deps.actor(key);

      if (actor === null) {
        return pageClosed();
      }

      // Without a mode, effort or speed the key is the one it had before they could be chosen, `now` being the Run as every New session has.
      const levels = levelsOf(effort, speed, permissionMode);
      const project = named ?? deps.project(key) ?? '';
      const operation = operationKey(actor, 'new-session', opId, [folder, harness, model, prompt, 'now', ...(mode === undefined ? [] : [mode]), ...levelKey(levels), ...refKey(modelRef), ...(named === undefined ? [] : [named]), ...(files?.length ? [files] : [])]);
      const earlier = repeated<NewSessionMade>(deps.operations, operation);

      if (earlier !== null) {
        return earlier;
      }

      const allowed = allowedFolder(folder, remote ? rootList(deps.folderRoots(project)) : null);

      if ('error' in allowed) {
        return { status: 400, body: { error: allowed.error } };
      }

      const chosen = chosenRef(model, modelRef);
      const answer = (workItemId: number): NewSessionMade => ({ workItemId, folder: allowed.folder });
      const made = (workItemId: number): void => record(deps.operations, operation, answer(workItemId), deps.now());
      const attachments = files?.length ? firstMessageFiles(files, message, deps.now(), deps.uploadDir) : null;
      let result: ReturnType<NewSessionDeps['newStandalone']>;
      try {
        result = deps.newStandalone(project, allowed.folder, harness, chosen, message === '' ? null : message, made, mode, levels, attachments?.prompt);
      } catch (error) {
        if (!(error instanceof AttachmentError)) throw error;
        attachments?.discard();
        return { status: 400, body: { error: error.message } };
      }

      if ('refused' in result) {
        attachments?.discard();
        return { status: 409, body: { error: result.refused } };
      }

      deps.rememberFolder(project, allowed.folder);
      deps.show(key, result.workItemId);
      deps.workItemChanged();
      return { status: 200, body: answer(result.workItemId) };
    }),
    // `page-session`: the dropdown's New session in this work item…, sent with the draft's first message. It starts a
    // session of the work item the page shows, never one the page names, with `text` as its prompt; the work item's earlier sessions stay listed,
    // read-only, and the page shows the new one. A repeated `opId` of the same sign-in, from the same page reconnected under a new key or after a
    // server restart, answers the first session and starts none while the page shows its work item and sends the same text, harness and model.
    handleWorkItemRoute(
      PAGE_SESSION,
      async ({ opId, harness, model, modelRef, text, mode, effort, speed, permissionMode, files }, { key, workItemId }) => {
        const actor = deps.actor(key)!;

        if (text.trim() === '' && !files?.length) {
          return { status: 400, body: { error: 'Write the first message of the new conversation.' } };
        }

        const chosen = chosenRef(model, modelRef);
        const levels = levelsOf(effort, speed, permissionMode);
        const operation = newConversation(actor, opId, workItemId, text, harness, model?.trim() ?? null, mode, levels, modelRef, files);
        const waiting = starting.get(`${actor} ${opId}`);

        if (waiting !== undefined) {
          return waiting.input === operation.input ? waiting.reply : { status: 409, body: { error: OPERATION_REUSED } };
        }

        const reply = (async (): Promise<ReplyTo<typeof PAGE_SESSION>> => {
          const before = deps.shown(key);
          const attachments = files?.length ? firstMessageFiles(files, text, deps.now(), deps.uploadDir) : null;
          let prompt: string;
          try {
            prompt = attachments?.prompt(workItemId) ?? text;
          } catch (error) {
            if (!(error instanceof AttachmentError)) throw error;
            attachments?.discard();
            return { status: 400, body: { error: error.message } };
          }

          const made = await deps.newItemSession(workItemId, prompt, harness, chosen, (sessionId) => record(deps.operations, operation, { workItemId, sessionId }, deps.now()), mode, levels);

          if ('refused' in made) {
            attachments?.discard();
            return { status: 409, body: { error: made.refused } };
          }

          // The page shows the new session, its current one, even when it showed an earlier one when New session in this work item… was chosen,
          // unless it chose another work item or session while the start waited for a stop.
          if (deps.shown(key) === before) {
            deps.show(key, workItemId);
          }

          deps.workItemChanged();
          return { status: 200, body: { workItemId, sessionId: made.sessionId } };
        })();

        starting.set(`${actor} ${opId}`, { input: operation.input, reply });

        try {
          return await reply;
        } finally {
          starting.delete(`${actor} ${opId}`);
        }
      },
      {
        // The harness and the sign-in first, then a repeat, before the scope generation is checked, since a page that reconnects retries under a
        // new key and scope generation.
        before: ({ opId, harness, model, modelRef, text, mode, effort, speed, permissionMode, files }, { key }, shown) => {
          const harnesses = deps.harnesses();

          if (harness !== undefined && !harnesses.some((one) => one.id === harness)) {
            return { status: 400, body: { error: harnessChoiceError(harnesses.map((one) => one.label)) } };
          }

          // A mode belongs to the harness it was chosen for, which must switch modes.
          if (mode !== undefined && (harness === undefined || harnesses.find((one) => one.id === harness)?.switches !== true)) {
            return { status: 400, body: { error: harness === undefined ? 'Choose a harness for the mode.' : NO_MODE_CHOICE } };
          }

          if (modeMissing(harnesses, harness, permissionMode)) {
            return { status: 400, body: { error: CHOOSE_PERMISSION_MODE } };
          }

          // A model belongs to the harness it was chosen for, which the latest session's may not be.
          if ((model != null || modelRef !== undefined || permissionMode !== undefined) && harness === undefined) {
            return { status: 400, body: { error: 'Choose a harness for the model.' } };
          }

          const actor = deps.actor(key);

          if (actor === null) {
            return pageClosed();
          }

          return shown?.workItemId == null ? undefined : (repeated<{ workItemId: number; sessionId: string }>(deps.operations, newConversation(actor, opId, shown.workItemId, text, harness, model?.trim() ?? null, mode, levelsOf(effort, speed, permissionMode), modelRef, files)) ?? undefined);
        },
      },
    ),
    // Only a schedule the list header offers is run; the run opens on the page.
    handleRoute(SCHEDULE_RUN, async ({ opId, schedule }, { key }) => {
      const earlier = ran.get(`${key} ${opId}`);

      if (earlier !== undefined) {
        return earlier;
      }

      if (!deps.schedules().includes(schedule)) {
        return { status: 400, body: { error: `No schedule is named ${schedule}.` } };
      }

      const result = deps.runSchedule(schedule);

      if ('refused' in result) {
        return { status: 409, body: { error: result.refused } };
      }

      const answer: ReplyTo<typeof SCHEDULE_RUN> = { status: 200, body: { done: true, workItemId: result.workItemId } };

      deps.show(key, result.workItemId);
      keep(ran, `${key} ${opId}`, answer);
      return answer;
    }),
  ];
}

/** A New session in this work item…'s operation, kept by sign-in and bound to the work item the page shows. */
function newConversation(actor: string, opId: string, workItemId: number, text: string, harness: string | undefined, model: string | null, mode?: SessionMode, levels: ModelLevels = {}, modelRef?: ModelRef, files?: SessionFile[]): OperationKey {
  // Default keeps the key it had before a model, mode, effort or speed could be chosen, so a send retried across an upgrade answers its first session.
  const more = [...levelKey(levels), ...refKey(modelRef)];

  return operationKey(actor, 'new-conversation', opId, [workItemId, text, harness ?? null, ...(model === null && mode === undefined && more.length === 0 ? [] : [model]), ...(mode === undefined && more.length === 0 ? [] : [mode ?? null]), ...more, ...(files?.length ? [files] : [])]);
}

/** The model a request chose: its reference, else its model ID; null for the inherited one. */
function chosenRef(model: string | null | undefined, modelRef: ModelRef | undefined): ModelRef | null {
  return modelRef ?? (model == null || model.trim() === '' ? null : { id: model.trim() });
}

/** What a model reference adds to a repeat's key: nothing when left out, so a request from an earlier page keeps the key it had. */
function refKey(modelRef: ModelRef | undefined): string[] {
  return modelRef === undefined ? [] : [`ref=${JSON.stringify(modelRef)}`];
}

/** The chosen effort and speed, trimmed, without the ones left out. */
/** Why a start from the page's picker without a permission mode is refused: the picker always shows one, so the start never falls back. */
export const CHOOSE_PERMISSION_MODE = 'Choose a permission mode for the new session.';

/** Whether a start the page's picker sent names no permission mode where its harness offers some. */
function modeMissing(harnesses: ReturnType<NewSessionDeps['harnesses']>, harness: string | undefined, permissionMode: string | undefined): boolean {
  return permissionMode === undefined && harness !== undefined && (harnesses.find((one) => one.id === harness)?.permissionModes?.length ?? 0) > 0;
}

function levelsOf(effort: string | undefined, speed: string | undefined, permissionMode: string | undefined): ModelLevels {
  return { ...(effort === undefined ? {} : { effort: effort.trim() }), ...(speed === undefined ? {} : { speed: speed.trim() }), ...(permissionMode === undefined ? {} : { permissionMode }) };
}

/** The effort and speed a repeat's key adds: none when both are left out, so the key is the one it had before they could be chosen. */
function levelKey(levels: ModelLevels): string[] {
  return [...(levels.effort === undefined && levels.speed === undefined ? [] : [`effort=${levels.effort ?? ''}`, `speed=${levels.speed ?? ''}`]), ...(levels.permissionMode === undefined ? [] : [`permissions=${levels.permissionMode}`])];
}
