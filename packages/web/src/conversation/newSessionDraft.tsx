// New session in this work item…: a draft of the `new-session` kind (kindDrafts.ts) in the shown work item, whose composer types the new
// session's first message, with the Model and harness chip (selector B) in the composer; nothing starts until that message is sent, in its
// harness's mode setting. Choosing a session in the header's dropdown, the one shown too, or another work item leaves it. The text and model
// choice are kept over a reload. The `newDraft` slice holds its choices; only this module writes it.
import type { ComponentProps } from 'preact';
import type { ModelPreference } from '@volant/shared/models';
import { HARNESS_LIST, ITEM_SESSION_STOP_MS, PAGE_SESSION } from '@volant/shared/routes/newSessionRoutes';
import { UPLOAD_MS } from '@volant/shared/routes/route';
import { START_DRAFT } from '@volant/shared/routes/startDraftRoutes';
import { transient } from '../connection/request.js';
import { harnessChoice, NO_HARNESS } from '../list/newSession.js';
import { sourceNote } from '../models/modelPicker.js';
import type { ModelPicker } from '../models/modelPicker.js';
import { inheritedChoice } from '../models/pickerRows.js';
import type { PickerHarness } from '../models/pickerRows.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Store } from '../shell/store.js';
import { showToast } from '../shell/toast.js';
import { draftMode, keepPermissionMode, startPermission } from './permissionMode.js';
import { DraftNote } from './composer.js';
import type { ComposerServer } from './composerServer.js';
import type { KeptDraft } from './drafts.js';
import type { DraftKindSpec, DraftOutcome, KindDrafts } from './kindDrafts.js';
import { SEND_RETRY_MS } from './messageSends.js';
import type { NewDraft } from './newDraft.js';
import type { SessionSlice } from './sessionSlice.js';

/** How long a failed read of what the new session inherits waits before it is asked again. */
export const INHERITED_RETRY_MS = 2_000;

/** The model choice kept with a draft. */
const choiceOf = (kept: KeptDraft | undefined): ModelPreference => {
  const choice = kept?.fields['choice'];

  return choice !== null && typeof choice === 'object' && !Array.isArray(choice) ? (choice as ModelPreference) : {};
};

/**
 * Adds the `newDraft` slice to the store and New session in this work item…'s kind to the composer's drafts; it reads the work item and session
 * shown and the page's choice of a work item or session.
 */
export function newSessionDraft(
  store: Store,
  server: Pick<ComposerServer, 'callRoute' | 'callRetrying'>,
  session: Pick<SessionSlice, 'scope' | 'session'>,
  selection: Pick<SelectionSlice, 'choice' | 'latest' | 'followCurrent' | 'wanted'>,
  drafts: KindDrafts,
  keyOf: (workItemId: number) => string = String,
) {
  const slice = store.own<'newDraft', NewDraft | null>('newDraft', null);
  const update = (change: Partial<NewDraft>): void => {
    const draft = slice.get();

    if (draft !== null) {
      slice.set({ ...draft, ...change });
    }
  };
  /** Counts the drafts shown, so an answer for a draft that has gone, or shows again from what was kept, changes nothing. */
  let made = 0;
  const still = (draft: number): boolean => draft === made && slice.get() !== null;
  /** The key of a work item of the shown environment (`itemKey`), null for none. */
  const keyOrNull = (workItemId: number | null | undefined): string | null => (workItemId == null ? null : keyOf(workItemId));
  /** Changes the draft's choices and keeps them; not while it is on its way or waits for an answer, whose choices are the ones sent. */
  const choose = (change: Partial<NewDraft>): void => {
    if (slice.get() !== null && !drafts.frozen()) {
      update(change);
      drafts.keepFields();
    }
  };
  /**
   * Reads what the work item's next session inherits: Start's pending choice, and its playbook's Run as or an ad-hoc work item's own choice.
   * A failed read is asked again while the draft shows, so its text and choices stay.
   */
  const askInherited = async (): Promise<void> => {
    const draft = made;
    const scope = session.scope();

    if (scope === null || keyOrNull(scope.workItemId) !== slice.get()?.workItemId) {
      update({ inherits: { answer: null, error: 'The work item is not shown.' } });
      setTimeout(() => void (still(draft) && askInherited()), INHERITED_RETRY_MS);
      return;
    }

    const answer = await server.callRoute(START_DRAFT, { scopeGen: scope.scopeGen, playbook: null });

    if (!still(draft)) return;
    update({ inherits: 'value' in answer ? { answer: answer.value, error: null } : { answer: null, error: String(answer.failed.body['error'] ?? 'The server did not answer.') } });
    if (!('value' in answer)) setTimeout(() => void (still(draft) && askInherited()), INHERITED_RETRY_MS);
  };
  /** Reads the harnesses the server offers, with their models and defaults. */
  const askHarnesses = async (): Promise<void> => {
    const draft = made;
    const answer = await server.callRoute(HARNESS_LIST, {});

    if (!still(draft)) {
      return;
    }

    if (!('value' in answer)) {
      update({ listed: { harnesses: [], base: '', baseNote: null, lists: {}, defaults: {}, warnings: {}, error: String(answer.failed.body['error'] ?? 'The server did not list its harnesses.') } });
      return;
    }

    const { value } = answer;
    const preset = slice.get()!.preset;
    const base = harnessChoice(preset === '' ? value.defaultHarness : preset, value.defaultHarness, value.harnesses, value.statuses ?? {}, value.unavailable ?? {});

    update({ listed: { sessionFiles: value.sessionFiles === true, harnesses: value.harnesses, base: base.harness, baseNote: base.note, lists: value.lists ?? {}, defaults: value.defaults ?? {}, extremeEffort: value.extremeEffort === true, warnings: value.warnings ?? {}, error: value.harnesses.length === 0 ? (value.error ?? NO_HARNESS) : null } });
  };

  const spec: DraftKindSpec = {
    kind: 'new-session',
    label: 'Message',
    placeholder: () => 'First message of the new session…',
    button: () => null,
    note: (shown) => {
      const draft = slice.get();

      return draft === null ? null : <DraftNote draft={draft} phase={shown.phase} harness={harnessOf(draft)} />;
    },
    chips: () => null,
    model: (shown) => {
      const draft = slice.get();

      return draft === null ? null : chip(draft, shown.phase !== 'editing');
    },
    // Choosing a session leaves the draft; one sent with no answer stays kept over that choice and shows again, so only Cancel drops it.
    cancel: (shown, controls) => (shown.phase === 'unknown' ? { disabled: false, press: controls.cancel } : null),
    dictates: false,
    // Its first message needs text or a file.
    // It waits for what the session inherits too, so it never starts on a choice other than the chip's.
    ready: (_shown, text, files) => (text.trim() !== '' || files > 0) && slice.get()?.listed != null && slice.get()?.inherits?.answer != null && harnessOf(slice.get()!) !== '',
    /**
     * Sends `text` as the draft's first message: the server starts a new session of the work item with it as its prompt and shows that session,
     * its earlier ones staying in the dropdown. The opId stays across retries, so the server starts one session however often it arrives.
     */
    async send(shown, text, _dictated, files): Promise<DraftOutcome> {
      const draft = slice.get()!;
      if (files.length > 0 && draft.listed?.sessionFiles !== true) {
        const error = 'Update Volant Code on this environment to attach files to the first message.';
        showToast(error);
        return { refused: error };
      }
      const item = shown.target.item;
      const harness = harnessOf(draft);
      const { model, effort, speed } = draft.choice;
      // The mode the chip shows goes explicitly, so the server never falls back to another.
      const permission = draftMode(draft.listed?.harnesses.find((one) => one.id === harness), draft.choice, draft.carried);
      // The operator's choices of a work item or session so far; one made while it is sent stands.
      const chosenBefore = selection.choice();

      // A retry after the page moved to another work item goes with no scope generation the server takes, so it never starts there; one after a
      // reconnect to the same work item takes its new generation. The server may first wait for the sessions in a turn it stops, so the sends
      // go on for that wait too.
      const answer = await server.callRetrying(
        files.length === 0 ? PAGE_SESSION : { ...PAGE_SESSION, timeoutMs: UPLOAD_MS },
        () =>
          ({
            scopeGen: keyOrNull(session.scope()?.workItemId) === item ? session.scope()!.scopeGen : -1,
            opId: shown.opId,
            harness,
            ...(model === undefined ? {} : { modelRef: model, model: 'id' in model ? model.id : null }),
            ...(effort === undefined ? {} : { effort }),
            ...(speed === undefined ? {} : { speed }),
            ...(permission === null ? {} : { permissionMode: permission }),
            text,
            ...(files.length === 0 ? {} : { files }),
          }),
        ITEM_SESSION_STOP_MS + SEND_RETRY_MS + (files.length === 0 ? 0 : UPLOAD_MS),
      );

      if ('value' in answer) {
        // The server shows the new session, the work item's current one, so the page asks for no earlier one again, unless the operator chose
        // another session or work item while it was sent.
        if (keyOrNull(selection.wanted()) === item && selection.latest(chosenBefore)) {
          selection.followCurrent();
        }

        return { done: true };
      }

      const error = String(answer.failed.body['error'] ?? 'The session was not started.');

      if (drafts.drafting(item, 'new-session')) {
        showToast(error);
      }

      return transient(answer.failed.failure) ? { unknown: error } : { refused: error };
    },
    dropsOnLeave: true,
    opened(shown, kept) {
      // A new draft inherits the harness of the session shown, current or earlier; with none, the one in Models and harnesses once the server lists its harnesses.
      const preset = session.session()?.harness ?? session.scope()?.workItem?.harness ?? '';

      made++;
      slice.set({ workItemId: shown.target.item, preset, carried: session.session()?.permissionMode?.current ?? null, listed: null, inherits: null, choice: choiceOf(kept) });
      void askHarnesses();
      void askInherited();
    },
    fields: () => {
      const draft = slice.get();

      return draft === null ? null : { choice: draft.choice as Record<string, unknown> };
    },
    closed: () => slice.set(null),
  };

  /** The harness the draft's session starts in: the chosen one, else the one it inherits; '' before the list. */
  function harnessOf(draft: NewDraft): string {
    return draft.choice.harness ?? draft.listed?.base ?? '';
  }

  /**
   * The Model and harness chip: selector B across the offered harnesses, inheriting the shown session's harness with what the server's start
   * gives it there (`inheritedChoice`): the playbook's Run as or the work item's own choice in the playbook's harness, Settings' choice elsewhere.
   */
  function chip(draft: NewDraft, frozen: boolean): ComponentProps<typeof ModelPicker> {
    const listed = draft.listed;
    const harnesses: PickerHarness[] = (listed?.harnesses ?? []).map((mark) => ({ id: mark.id, mark, list: listed?.lists[mark.id] ?? null }));
    const base = listed?.base ?? '';
    const read = draft.inherits?.answer ?? null;
    const inherited = inheritedChoice(read, read?.playbook ?? null, listed?.defaults ?? {});
    // Start's choice, kept after a failed start, goes first in its harness, or in any with none (startsStore.ts).
    const pending = read?.startChoice ?? null;
    const started = pending !== null && (pending.harness ?? base) === base && (pending.model !== undefined || pending.effort !== undefined || pending.speed !== undefined);
    const bases = Object.fromEntries(
      Object.entries(inherited?.bases ?? listed?.defaults ?? {}).map(([id, one]) => [id, pending === null || (pending.harness ?? id) !== id ? one : { ...one, ...pending, harness: id }]),
    );

    const reading = listed === null ? 'Reading harnesses…' : draft.inherits === null ? 'Reading how it starts…' : undefined;
    const harness = harnessOf(draft);
    const mark = listed?.harnesses.find((one) => one.id === harness);
    const mode = draftMode(mark, draft.choice, draft.carried);

    return {
      harnesses,
      value: draft.choice,
      base: base === '' ? null : { ...(bases[base] ?? {}), harness: base },
      bases,
      ...(reading === undefined ? {} : { reading, readingKey: draft.workItemId }),
      note: sourceNote(started ? 'From Start' : inherited !== null && inherited.choice.harness === base ? inherited.source : 'From Models and harnesses', draft.choice, () => choose({ choice: keepPermissionMode({}, harness, mode) })),
      variant: 'chip',
      speeds: true,
      extremeEffort: listed?.extremeEffort === true,
      disabled: frozen || listed === null,
      onChange: (choice) => choose({ choice: keepPermissionMode(choice, harness, mode) }),
      permission: startPermission(mark, draft.choice, mode, (choice) => choose({ choice })),
    };
  }

  drafts.register(spec);

  return {
    get: (): NewDraft | null => slice.get(),
    subscribe: slice.subscribe,
    /** The model chip's choice, as the chip sets it. */
    choose: (choice: ModelPreference): void => choose({ choice }),
  };
}

export type NewSessionDraft = ReturnType<typeof newSessionDraft>;
