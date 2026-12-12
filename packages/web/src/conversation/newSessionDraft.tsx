import { withOlderHarness } from '@volant/shared/routes/olderNames';
// New session in this work item…: a draft of the `new-session` kind (kindDrafts.ts) in the shown work item, whose composer types the new
// session's first message, in a harness chosen from those installed and a model of its own, kept over a reload; nothing starts until that
// message is sent. The `newDraft` slice holds its choices; only this module writes it, and its note above the composer draws them.
import { ITEM_SESSION_STOP_MS, PAGE_SESSION, HARNESS_LIST_AT_OLDER_PATH } from '@volant/shared/routes/newSessionRoutes';
import type { SessionMode } from '@volant/shared/sessionMode';
import { transient } from '../connection/request.js';
import { chosenModel, harnessChoice, modelReady, NO_HARNESS, OTHER_MODEL, withMode } from '../list/newSession.js';
import { chosenMode } from '../list/modeSelect.js';
import { sentModel } from '../list/modelSelect.js';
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

/** A draft's harnesses and models while the server lists them. */
const LOADING = { installed: null, models: {}, choices: {}, modes: {}, warnings: {}, lists: {} } as const;

/** The choices kept with a draft; undefined for a draft kept with none. */
const choicesOf = (kept: KeptDraft | undefined): Pick<NewDraft, 'harness' | 'model' | 'otherModel' | 'mode'> | undefined => {
  const fields = kept?.fields ?? {};

  return typeof fields['harness'] !== 'string'
    ? undefined
    : {
        harness: fields['harness'],
        model: typeof fields['model'] === 'string' ? fields['model'] : '',
        otherModel: typeof fields['otherModel'] === 'string' ? fields['otherModel'] : '',
        mode: fields['mode'] === 'terminal' || fields['mode'] === 'structured' ? fields['mode'] : '',
      };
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
  /** Shows `note`, then the warning of the harness the draft takes, such as a Signed out one's, in one toast. */
  const warn = (note: string | null = null): void => {
    const draft = slice.get();
    const message = [note, draft === null ? undefined : draft.warnings[draft.harness]].filter((one) => one != null).join(' ');

    if (message !== '') {
      showToast(message);
    }
  };
  /**
   * Asks which harnesses are installed for the draft, with their models, keeping its harness when installed, else taking the server's default
   * with Default; a kept choice the harness no longer lists shows under Other…. A draft that waits for an answer keeps the choices it sent.
   */
  const askHarnesses = async (): Promise<void> => {
    const draft = made;
    const answer = await server.callRoute(HARNESS_LIST_AT_OLDER_PATH, {});

    if (!still(draft)) {
      return;
    }

    const installed = 'value' in answer ? answer.value.harnesses : [];
    const preferred = 'value' in answer ? answer.value.defaultHarness : '';
    const listed = { installed, models: 'value' in answer ? answer.value.models : {}, choices: 'value' in answer ? answer.value.modelChoices : {}, modes: 'value' in answer ? answer.value.modes : {}, warnings: 'value' in answer ? (answer.value.warnings ?? {}) : {}, lists: 'value' in answer ? (answer.value.lists ?? {}) : {} };
    const has = (id: string) => installed.some((one) => one.id === id);
    const { harness, model } = slice.get()!;

    // Why the draft does not start in the harness it asked for, shown with the warning of the one it takes.
    let note: string | null = null;

    update(listed);

    if (installed.length === 0) {
      showToast(String(('value' in answer ? answer.value.error : answer.failed.body['error']) ?? ('value' in answer ? NO_HARNESS : 'The server did not answer.')));
    } else if (!has(harness)) {
      // The shown session's harness, which the draft starts at, or with none the default, is not offered: say why, and which one the draft takes.
      const choice = harnessChoice(harness === '' ? preferred : harness, preferred, installed, 'value' in answer ? (answer.value.statuses ?? {}) : {}, 'value' in answer ? (answer.value.unavailable ?? {}) : {});

      choose({ harness: choice.harness, model: '', otherModel: '' });
      note = choice.note;
    } else if (model !== '' && model !== OTHER_MODEL && !(listed.choices[harness] ?? []).some((one) => one.id === model)) {
      choose({ model: OTHER_MODEL, otherModel: model });
    }

    warn(note);
  };
  /** The harness switch: the draft starts in that harness, whose models differ, so the model goes back to Default. */
  const harness = (id: string): void => {
    const draft = slice.get();

    if (draft !== null && !drafts.frozen() && id !== draft.harness) {
      choose({ harness: id, model: '', otherModel: '', mode: '' });
      warn();
    }
  };

  const spec: DraftKindSpec = {
    kind: 'new-session',
    label: 'Message',
    placeholder: () => 'First message of the new session…',
    button: () => null,
    note: (shown, controls) => {
      const draft = slice.get();

      return draft === null ? null : (
        <DraftNote
          draft={draft}
          phase={shown.phase}
          harness={(id) => {
            harness(id);
            controls.focus();
          }}
          model={(model) => choose({ model })}
          otherModel={(otherModel) => choose({ otherModel })}
          mode={(mode) => choose({ mode })}
          cancel={controls.cancel}
        />
      );
    },
    chips: () => null,
    dictates: false,
    // Its first message is its prompt, so an empty box sends nothing, however asked.
    ready: (_shown, text) => text.trim() !== '' && slice.get() !== null && modelReady(slice.get()!.model, slice.get()!.otherModel),
    /**
     * Sends `text` as the draft's first message: the server starts a new session of the work item with it as its prompt and shows that session,
     * its earlier ones staying in the dropdown. The opId stays across retries, so the server starts one session however often it arrives.
     */
    async send(shown: ShownDraft, text: string): Promise<DraftOutcome> {
      const draft = slice.get()!;
      const item = shown.target.item;
      // The operator's choices of a work item or session so far; one made while it is sent stands.
      const chosenBefore = selection.choice();

      // A retry after the page moved to another work item goes with no scope generation the server takes, so it never starts there; one after a
      // reconnect to the same work item takes its new generation. The server may first wait for the sessions in a turn it stops, so the sends
      // go on for that wait too.
      const answer = await server.callRetrying(
        PAGE_SESSION,
        () => withOlderHarness({ scopeGen: keyOrNull(session.scope()?.workItemId) === item ? session.scope()!.scopeGen : -1, opId: shown.opId, harness: draft.harness, ...sentModel(chosenModel(draft.model, draft.otherModel), draft.model, draft.lists?.[draft.harness]?.models), ...withMode(chosenMode(draft.mode, draft.modes[draft.harness])), text }),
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
      // A new draft starts in the harness of the session shown, current or earlier; with none, the server's default once the installed
      // harnesses are known.
      const preset = session.session()?.harness ?? session.scope()?.workItem?.harness ?? '';

      made++;
      slice.set({ workItemId: shown.target.item, harness: preset, ...LOADING, model: '', otherModel: '', mode: '', ...choicesOf(kept) });
      void askHarnesses();
    },
    fields: () => {
      const draft = slice.get();

      return draft === null ? null : { harness: draft.harness, model: draft.model, otherModel: draft.otherModel, mode: draft.mode };
    },
    closed: () => slice.set(null),
  };

  drafts.register(spec);

  return {
    get: (): NewDraft | null => slice.get(),
    subscribe: slice.subscribe,
    harness,
    /** The Model list: '' for Default, `OTHER_MODEL` for Other…, else a choice's id. */
    model: (model: string): void => choose({ model }),
    /** The Mode select: the mode the draft's session starts in. */
    mode: (mode: SessionMode): void => choose({ mode }),
    /** The model name typed under Other…. */
    otherModel: (otherModel: string): void => choose({ otherModel }),
  };
}

export type NewSessionDraft = ReturnType<typeof newSessionDraft>;
