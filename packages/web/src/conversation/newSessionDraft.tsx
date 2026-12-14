// New session in this work item…: a draft of the `new-session` kind (kindDrafts.ts) in the shown work item, whose composer types the new
// session's first message, with the Harness and model chip (selector B) in the composer and its Runs as line where the harness's modes switch;
// nothing starts until that message is sent. Choosing a session in the header's dropdown, the one shown too, or another work item leaves it.
// The text and model choice are kept over a reload, the mode only for this start. The `newDraft` slice holds its choices; only this module
// writes it.
import type { ComponentProps } from 'preact';
import type { ModelPreference } from '@volant/shared/models';
import { HARNESS_LIST, ITEM_SESSION_STOP_MS, PAGE_SESSION } from '@volant/shared/routes/newSessionRoutes';
import type { SessionMode } from '@volant/shared/sessionMode';
import { transient } from '../connection/request.js';
import { chosenMode, harnessChoice, NO_HARNESS, withMode } from '../list/newSession.js';
import type { ModelPicker } from '../models/modelPicker.js';
import type { PickerHarness } from '../models/pickerRows.js';
import type { RecentChoices } from '../models/recentChoices.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Store } from '../shell/store.js';
import { showToast } from '../shell/toast.js';
import { DraftNote } from './composer.js';
import type { ComposerServer } from './composerServer.js';
import type { KeptDraft } from './drafts.js';
import type { DraftKindSpec, DraftOutcome, KindDrafts, ShownDraft } from './kindDrafts.js';
import { SEND_RETRY_MS } from './messageSends.js';
import type { NewDraft } from './newDraft.js';
import type { SessionSlice } from './sessionSlice.js';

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
  recent: { readonly choices: RecentChoices; readonly environment: () => string } | null = null,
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
  /** Reads the harnesses the server offers, with their models, defaults and modes. */
  const askHarnesses = async (): Promise<void> => {
    const draft = made;
    const answer = await server.callRoute(HARNESS_LIST, {});

    if (!still(draft)) {
      return;
    }

    if (!('value' in answer)) {
      update({ listed: { harnesses: [], base: '', baseNote: null, lists: {}, defaults: {}, modes: {}, warnings: {}, error: String(answer.failed.body['error'] ?? 'The server did not list its harnesses.') } });
      return;
    }

    const { value } = answer;
    const preset = slice.get()!.preset;
    const base = harnessChoice(preset === '' ? value.defaultHarness : preset, value.defaultHarness, value.harnesses, value.statuses ?? {}, value.unavailable ?? {});

    update({ listed: { harnesses: value.harnesses, base: base.harness, baseNote: base.note, lists: value.lists ?? {}, defaults: value.defaults ?? {}, modes: value.modes, warnings: value.warnings ?? {}, error: value.harnesses.length === 0 ? (value.error ?? NO_HARNESS) : null } });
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
    // Its first message is its prompt, so an empty box sends nothing, however asked.
    ready: (_shown, text) => text.trim() !== '' && slice.get()?.listed != null && harnessOf(slice.get()!) !== '',
    /**
     * Sends `text` as the draft's first message: the server starts a new session of the work item with it as its prompt and shows that session,
     * its earlier ones staying in the dropdown. The opId stays across retries, so the server starts one session however often it arrives.
     */
    async send(shown: ShownDraft, text: string): Promise<DraftOutcome> {
      const draft = slice.get()!;
      const item = shown.target.item;
      const harness = harnessOf(draft);
      const { model, effort, speed } = draft.choice;
      // The operator's choices of a work item or session so far; one made while it is sent stands.
      const chosenBefore = selection.choice();

      // A retry after the page moved to another work item goes with no scope generation the server takes, so it never starts there; one after a
      // reconnect to the same work item takes its new generation. The server may first wait for the sessions in a turn it stops, so the sends
      // go on for that wait too.
      const answer = await server.callRetrying(
        PAGE_SESSION,
        () =>
          ({
            scopeGen: keyOrNull(session.scope()?.workItemId) === item ? session.scope()!.scopeGen : -1,
            opId: shown.opId,
            harness,
            ...(model === undefined || model === 'default' ? {} : { modelRef: model, model: 'id' in model ? model.id : null }),
            ...(effort === undefined ? {} : { effort }),
            ...(speed === undefined ? {} : { speed }),
            ...withMode(chosenMode(draft.mode, draft.listed?.modes[harness])),
            text,
          }),
        ITEM_SESSION_STOP_MS + SEND_RETRY_MS,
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
      // A new draft inherits the harness of the session shown, current or earlier; with none, the server's default once it lists its harnesses.
      const preset = session.session()?.harness ?? session.scope()?.workItem?.harness ?? '';

      made++;
      slice.set({ workItemId: shown.target.item, preset, listed: null, choice: choiceOf(kept), mode: '' });
      void askHarnesses();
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

  /** The Harness and model chip: selector B across the offered harnesses, inheriting the shown session's harness with its own defaults. */
  function chip(draft: NewDraft, frozen: boolean): ComponentProps<typeof ModelPicker> {
    const listed = draft.listed;
    const harnesses: PickerHarness[] = (listed?.harnesses ?? []).map((mark) => ({ id: mark.id, mark, list: listed?.lists[mark.id] ?? null }));
    const base = listed?.base ?? '';
    const label = listed?.harnesses.find((one) => one.id === base)?.label ?? 'The harness';
    const inherited = base === '' ? null : { label: `${label}'s default`, choice: { ...(listed?.defaults[base] ?? {}), harness: base } };
    const modes = listed?.modes[harnessOf(draft)];

    return {
      harnesses,
      value: draft.choice,
      inherited,
      defaults: listed?.defaults ?? {},
      variant: 'chip',
      speeds: true,
      disabled: frozen || listed === null,
      ...(recent === null ? {} : { recent: { choices: recent.choices, environment: recent.environment() } }),
      ...(modes == null ? {} : { runsAs: { mode: draft.mode === '' ? modes.default : draft.mode, default: modes.default, refusal: null, set: (mode) => choose({ mode }) } }),
      onChange: (choice) => {
        // Another harness, whose modes differ, starts at its own mode; a pick within the harness keeps the mode chosen.
        choose({ choice, ...((choice.harness ?? base) !== harnessOf(draft) ? { mode: '' as const } : {}) });
      },
    };
  }

  drafts.register(spec);

  return {
    get: (): NewDraft | null => slice.get(),
    subscribe: slice.subscribe,
    /** The model chip's choice, as the chip sets it. */
    choose: (choice: ModelPreference): void => choose({ choice }),
    /** Runs as: the mode the draft's session starts in. */
    mode: (mode: SessionMode): void => choose({ mode }),
  };
}

export type NewSessionDraft = ReturnType<typeof newSessionDraft>;
