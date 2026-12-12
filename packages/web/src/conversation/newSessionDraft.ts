import { withOlderHarness } from '@volant/shared/routes/olderNames';
// New session in this work item…: an empty draft in the shown work item whose composer types the new session's first
// message, in a harness chosen from those installed and a model of its own, kept over a reload; nothing starts until that message is sent. The `newDraft` slice holds
// the draft; only this module writes it, and the page's header and Agent tab read it through `drafting`.
import { ITEM_SESSION_STOP_MS, PAGE_SESSION, HARNESS_LIST_AT_OLDER_PATH } from '@volant/shared/routes/newSessionRoutes';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { chosenModel, harnessChoice, modelReady, NO_HARNESS, OTHER_MODEL, withMode } from '../list/newSession.js';
import { chosenMode } from '../list/modeSelect.js';
import type { SessionMode } from '@volant/shared/sessionMode';
import type { SelectionSlice } from '../shell/selection.js';
import type { Store } from '../shell/store.js';
import { showToast } from '../shell/toast.js';
import type { ComposerServer } from './composerServer.js';
import { keepNewDraft, newDraftOf } from './drafts.js';
import { SEND_RETRY_MS } from './messageSends.js';
import type { NewDraft } from './newDraft.js';
import type { SessionSlice } from './sessionSlice.js';

/** A draft's harnesses and models while the server lists them. */
const LOADING = { installed: null, models: {}, choices: {}, modes: {}, warnings: {} } as const;

/** Adds the `newDraft` slice to the store; it reads the work item and session shown, whether commands can go and the page's choice of a work item or session. */
export function newSessionDraft(store: Store, server: Pick<ComposerServer, 'callRoute' | 'callRetrying' | 'newOp'>, session: Pick<SessionSlice, 'scope' | 'session'>, connection: Pick<ConnectionSlice, 'connected'>, selection: Pick<SelectionSlice, 'choice' | 'latest' | 'followCurrent' | 'wanted'>, keyOf: (workItemId: number) => string = String) {
  const slice = store.own<'newDraft', NewDraft | null>('newDraft', null);
  const update = (change: Partial<NewDraft>): void => {
    const draft = slice.get();

    if (draft !== null) {
      slice.set({ ...draft, ...change });
    }
  };
  /** Counts the drafts made, so an answer for a draft that has gone, or was made again from what was kept, changes nothing. */
  let made = 0;
  const still = (draft: number): boolean => draft === made && slice.get() !== null;
  const keep = (draft: NewDraft, text: string): void => keepNewDraft(draft.workItemId, { harness: draft.harness, model: draft.model, otherModel: draft.otherModel, mode: draft.mode, text, opId: draft.opId });
  /** Whether the page shows the draft for the work item it shows. */
  const shown = (): boolean => drafting(keyOrNull(session.scope()?.workItemId));
  /** The key of a work item of the shown environment (`itemKey`), null for none. */
  const keyOrNull = (workItemId: number | null | undefined): string | null => (workItemId == null ? null : keyOf(workItemId));
  const drafting = (workItemId: string | null): boolean => slice.get() !== null && slice.get()!.workItemId === workItemId;
  /**
   * Asks which harnesses are installed for the draft, with their models, keeping its harness when installed, else taking the server's default
   * with Default; a kept choice the harness no longer lists shows under Other…. `text` is the box's text then.
   */
  const askHarnesses = async (text: () => string): Promise<void> => {
    const draft = made;
    const answer = await server.callRoute(HARNESS_LIST_AT_OLDER_PATH, {});

    if (!still(draft)) {
      return;
    }

    const installed = 'value' in answer ? answer.value.harnesses : [];
    const preferred = 'value' in answer ? answer.value.defaultHarness : '';
    const listed = { installed, models: 'value' in answer ? answer.value.models : {}, choices: 'value' in answer ? answer.value.modelChoices : {}, modes: 'value' in answer ? answer.value.modes : {}, warnings: 'value' in answer ? (answer.value.warnings ?? {}) : {} };
    const has = (id: string) => installed.some((one) => one.id === id);
    const { harness, model } = slice.get()!;

    // Why the draft does not start in the harness it asked for, shown with the warning of the one it takes.
    let note: string | null = null;

    if (installed.length === 0) {
      update(listed);
      showToast(String(('value' in answer ? answer.value.error : answer.failed.body['error']) ?? ('value' in answer ? NO_HARNESS : 'The server did not answer.')));
    } else if (!has(harness)) {
      // The shown session's harness, which the draft starts at, or with none the default, is not offered: say why, and which one the draft takes.
      const choice = harnessChoice(harness === '' ? preferred : harness, preferred, installed, 'value' in answer ? (answer.value.statuses ?? {}) : {}, 'value' in answer ? (answer.value.unavailable ?? {}) : {});

      update({ ...listed, harness: choice.harness, model: '', otherModel: '' });
      keep(slice.get()!, text());
      note = choice.note;
    } else if (model !== '' && model !== OTHER_MODEL && !(listed.choices[harness] ?? []).some((one) => one.id === model)) {
      update({ ...listed, model: OTHER_MODEL, otherModel: model });
      keep(slice.get()!, text());
    } else {
      update(listed);
    }

    warn(note);
  };
  /** Shows `note`, then the warning of the harness the draft takes, such as a Signed out one's, in one toast. */
  const warn = (note: string | null = null): void => {
    const draft = slice.get();
    const message = [note, draft === null ? undefined : draft.warnings[draft.harness]].filter((one) => one != null).join(' ');

    if (message !== '') {
      showToast(message);
    }
  };

  return {
    get: (): NewDraft | null => slice.get(),
    subscribe: slice.subscribe,
    shown,
    /** Whether the page shows New session in this work item…'s draft for this work item. */
    drafting,
    /** Whether the draft's first message is on its way. */
    sending: (): boolean => slice.get()?.sending === true,
    /** Starts an empty draft in a work item, in the harness of the conversation shown with Default; `text` is the box's text when the harnesses answer. */
    start(workItemId: string, text: () => string): void {
      // The session shown, current or earlier, names the harness; with none, the server's default once the installed harnesses are known.
      const harness = session.session()?.harness ?? session.scope()?.workItem?.harness ?? '';
      const draft: NewDraft = { workItemId, harness, ...LOADING, model: '', otherModel: '', mode: '', opId: server.newOp(), sending: false };

      made++;
      slice.set(draft);
      keep(draft, '');
      void askHarnesses(text);
    },
    /**
     * Another work item shows: a draft of another work item goes, and one this work item left unsent, as before a reload, comes back with its
     * harness, model and opId; answers its text then.
     */
    follow(workItemId: string | null, text: () => string): string | undefined {
      if (slice.get() !== null && slice.get()!.workItemId !== workItemId) {
        slice.set(null);
      }

      const kept = workItemId === null || slice.get() !== null ? undefined : newDraftOf(workItemId);

      if (workItemId === null || kept === undefined) {
        return undefined;
      }

      made++;
      slice.set({ workItemId, harness: kept.harness, ...LOADING, model: kept.model, otherModel: kept.otherModel, mode: kept.mode, opId: kept.opId, sending: false });
      void askHarnesses(text);
      return kept.text;
    },
    /** Keeps the draft shown with the box's text. */
    keep(text: string): void {
      keep(slice.get()!, text);
    },
    /** The harness switch: the draft starts in that harness, whose models differ, so the model goes back to Default; `text` is the box's text. */
    harness(id: string, text: string): void {
      const draft = slice.get();

      if (draft !== null && !draft.sending && id !== draft.harness) {
        update({ harness: id, model: '', otherModel: '', mode: '' });
        keep(slice.get()!, text);
        warn();
      }
    },
    /** The Model list: '' for Default, `OTHER_MODEL` for Other…, else a choice's id; `text` is the box's text. */
    model(model: string, text: string): void {
      if (slice.get() !== null && !slice.get()!.sending) {
        update({ model });
        keep(slice.get()!, text);
      }
    },
    /** The Mode select: the mode the draft's session starts in; `text` is the box's text. */
    mode(mode: SessionMode, text: string): void {
      if (slice.get() !== null && !slice.get()!.sending) {
        update({ mode });
        keep(slice.get()!, text);
      }
    },
    /** The model name typed under Other…; `text` is the box's text. */
    otherModel(otherModel: string, text: string): void {
      if (slice.get() !== null && !slice.get()!.sending) {
        update({ otherModel });
        keep(slice.get()!, text);
      }
    },
    /** Whether the draft's model can be sent: any but Other… with no name typed. */
    modelReady: (): boolean => slice.get() === null || modelReady(slice.get()!.model, slice.get()!.otherModel),
    /** Cancel, or the page choosing another work item or session: the draft goes unsent, starting nothing; true when there was one. */
    leave(): boolean {
      const draft = slice.get();

      if (draft === null) {
        return false;
      }

      keepNewDraft(draft.workItemId, null);
      slice.set(null);
      return true;
    },
    /**
     * Sends `text` as the draft's first message: the server starts a new session of the work item with it as its prompt and shows that session,
     * its earlier ones staying in the dropdown. The draft keeps its opId across retries, so the server starts one session however often it
     * arrives; refused, the text stays in the draft with why. True when the draft shown went, so the box takes the work item's own draft again.
     */
    async send(text: string): Promise<boolean> {
      const draft = slice.get();

      if (draft === null || draft.sending || !shown() || text.trim() === '' || !modelReady(draft.model, draft.otherModel) || !connection.connected()) {
        return false;
      }

      // The operator's choices of a work item or session so far; one made while it is sent stands.
      const chosenBefore = selection.choice();
      const sent = made;

      update({ sending: true });

      // A retry after the page moved to another work item goes with no scope generation the server takes, so it never starts there; one after a
      // reconnect to the same work item takes its new generation. The server may first wait for the sessions in a turn it stops, so the sends
      // go on for that wait too.
      const answer = await server.callRetrying(PAGE_SESSION, () => withOlderHarness({ scopeGen: keyOrNull(session.scope()?.workItemId) === draft.workItemId ? session.scope()!.scopeGen : -1, opId: draft.opId, harness: draft.harness, model: chosenModel(draft.model, draft.otherModel), ...withMode(chosenMode(draft.mode, draft.modes[draft.harness])), text }), ITEM_SESSION_STOP_MS + SEND_RETRY_MS);
      // One change of the slice, read and made at once: a draw it causes can show another work item's draft, which this answer leaves alone.
      const same = still(sent);

      if ('value' in answer) {
        // A newer draft of the work item, opened while this one was sent, stays kept.
        if (newDraftOf(draft.workItemId)?.opId === draft.opId) {
          keepNewDraft(draft.workItemId, null);
        }

        if (same) {
          slice.set(null);
        }

        // The server shows the new session, the work item's current one, so the page asks for no earlier one again, unless the operator chose
        // another session or work item while it was sent.
        if (keyOrNull(selection.wanted()) === draft.workItemId && selection.latest(chosenBefore)) {
          selection.followCurrent();
        }

        return same;
      }

      if (same) {
        update({ sending: false });
        showToast(String(answer.failed.body['error'] ?? 'The session was not started.'));
      }

      return false;
    },
  };
}

export type NewSessionDraft = ReturnType<typeof newSessionDraft>;
