// A not-started work item's start draft: the `start` kind of the composer's drafts (kindDrafts.ts), which the composer shows while the selected
// row offers Start, on the New session screen's stage (timeline.tsx). Its box holds the whole prompt the start sends: the chosen playbook's,
// filled when read and editable before Start, or an ad-hoc work item's own, whichever environment starts it. Its chips are the Environment and Playbook chips, the composer's the Model and harness chip (selector B across the
// environment's harnesses). Choosing another playbook fills the box again, first asking while the box holds edits.
// Start goes through the draft's one send: `row-action` Start in the row's own environment, or `start-ticket` where the row starts its ticket in
// another. The chips' choices live only in this page, by work item, and reset on a reload or a start (operator decision 2026-12-12), but for the
// playbook an edited prompt was filled for; the box's text is kept as composer text is, with what was filled into it. The `startDraft` slice
// holds them; only this module writes it.
// The same chips make two more kinds, whose box holds guidance: Change start… on a queued work item that never had a session (`change-start`),
// seeded with its pending choices, showing the prompt it runs above the composer, and saved with `row-action` Change start. A pool ticket's start
// is the same draft, shown in the conversation's place, read with `pool-start-draft` and picked with `pool-action` in the environment that lists it.
import type { ComponentProps, VNode } from 'preact';
import { useRef } from 'preact/hooks';
import type { ModelPreference } from '@volant/shared/models';
import { HARNESS_LIST } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessDescriptor, HarnessList } from '@volant/shared/routes/newSessionRoutes';
import { POOL_START_DRAFT, START_DRAFT } from '@volant/shared/routes/startDraftRoutes';
import type { StartDraft } from '@volant/shared/routes/startDraftRoutes';
import { ROW_ACTION } from '@volant/shared/routes/workItemActionRoutes';
import type { RowControl } from '@volant/shared/routes/workItemActionRoutes';
import { t } from '../language/pageTexts.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { POOL_ACTION } from '@volant/shared/routes/workItemActionRoutes';
import type { Route } from '@volant/shared/routes/route';
import { UPLOAD_MS } from '@volant/shared/routes/route';
import type { SessionFile } from '@volant/shared/routes/newSessionRoutes';
import type { ListRow } from '../list/listState.js';
import type { RemoteStarts } from '../list/remoteStarts.js';
import type { StartPlace } from '../list/startTargets.js';
import type { Called } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import { effective } from '../models/modelPicker.js';
import type { ModelPicker } from '../models/modelPicker.js';
import { inheritedChoice, shownChoice } from '../models/pickerRows.js';
import type { PickerHarness } from '../models/pickerRows.js';
import type { Store } from '../shell/store.js';
import { draftMode, keepPermissionMode, startPermission } from './permissionMode.js';
import { ChoiceChip } from './choiceChip.js';
import { DelayedRead } from '../shell/readDelay.js';
import { useCut } from '../shell/useCut.js';
import type { ChipValue } from './choiceChip.js';
import type { ComposerServer } from './composerServer.js';
import { keptDraft, poolRowOf } from './drafts.js';
import type { KeptDraft } from './drafts.js';
import type { DraftControls, DraftKindSpec, DraftOutcome, KindDrafts, ShownDraft } from './kindDrafts.js';
import type { SessionSlice } from './sessionSlice.js';
import { Note } from './note.js';
import { Confirm } from '../dialogs/confirm.js';

/**
 * A work item's chips as the operator set them: the environment (null for Start's default), the playbook (null for triage's), the model choice
 * ({} for the playbook's). A start runs in its harness's mode setting.
 */
interface Choices {
  readonly environment: StartPlace | null;
  readonly playbook: string | null;
  readonly model: Readonly<ModelPreference>;
}

/** What the harness lists give the chip and its notes. */
interface Listed {
  readonly harnesses: ReadonlyArray<Readonly<HarnessDescriptor>>;
  readonly lists: Readonly<NonNullable<HarnessList['lists']>>;
  readonly defaults: Readonly<NonNullable<HarnessList['defaults']>>;
  /** Whether the selector offers the effort levels above High (`ui.extremeEffort`). */
  readonly extremeEffort?: boolean;
  /** An offered harness's warning, such as a Signed out one's. */
  readonly warnings: Readonly<Record<string, string>>;
  /** Why each harness that is not offered is not, naming it. */
  readonly unavailable: Readonly<Record<string, string>>;
  /** The environment's Settings harness. */
  readonly defaultHarness?: string;
}

export interface StartDraftState {
  /** The work item whose start draft shows, by its key, with its ID; null with none. */
  readonly shown: { readonly item: string; readonly workItemId: number } | null;
  /** The chips of each work item whose draft changed them in this page. */
  readonly choices: ReadonlyMap<string, Choices>;
  /** The start draft read for a work item and the playbook asked on a page key, its answer or why not; null before the first read. */
  readonly read: { readonly item: string; readonly playbook: string | null; readonly key: string | null; readonly answer: Readonly<StartDraft> | null; readonly error: string | null } | null;
  /** The last answer for a work item, whose playbooks and Run as do not depend on the playbook asked. */
  readonly known: { readonly item: string; readonly answer: Readonly<StartDraft> } | null;
  /**
   * The harness lists of the environment the shown draft's start goes to, by `listKey`, read on a page key: the answer, or why none came; neither
   * while it is read. Read again on each draft open and reconnect.
   */
  readonly list: { readonly key: string; readonly pageKey: string | null; readonly answer: Listed | null; readonly error: string | null } | null;
  /** What the start draft last filled its box with, for which playbook; null before its first fill. */
  readonly filled: Filled | null;
  /** The next fill replaces the box even though it holds edits, as Replace asked. */
  readonly replace: boolean;
  /** The pick that waits for the operator to confirm that it replaces the box's edits; null with none. */
  readonly asking: { readonly item: string; readonly change: Partial<Choices>; readonly with: string } | null;
  /** Whether Change start…'s prompt preview is expanded. */
  readonly open: boolean;
  /** Whether the box is blank, which the note above it says for a prompt. */
  readonly blank: boolean;
}

/** The prompt a start draft filled its box with, and the playbook chosen then (null for triage's). */
interface Filled {
  readonly text: string;
  readonly playbook: string | null;
}

/**
 * A kept draft's fill. An earlier build kept an edited prompt (`edited`), or guidance for another environment (a `place` other than `here`),
 * which the first fill keeps after the prompt.
 */
const filledOf = (fields: Readonly<Record<string, unknown>>): Filled | null => {
  const filled = fields['filled'] as { text?: unknown; place?: unknown; playbook?: unknown } | null | undefined;

  if (typeof filled?.text === 'string') {
    return filled.place === undefined || filled.place === 'here' ? { text: filled.text, playbook: typeof filled.playbook === 'string' ? filled.playbook : null } : null;
  }

  return fields['edited'] === true ? { text: typeof fields['prompt'] === 'string' ? fields['prompt'] : '', playbook: null } : null;
};

const NONE: Choices = { environment: null, playbook: null, model: {} };
const empty = (model: ModelPreference): boolean => Object.keys(model).length === 0;

/** Whether a row offers Start, with no start out for it. */
const offersStart = (row: Pick<ListRow, 'actions'> | null): boolean => row !== null && row.actions.some((one) => one.id === 'start');

/** The owners the start draft reads. */
export interface StartDraftOwners {
  readonly session: Pick<SessionSlice, 'scope'>;
  readonly connection: Pick<ConnectionSlice, 'key' | 'connected'>;
  /** The selected work item's row. */
  readonly row: () => ListRow | null;
  /** The starts sent to other environments; null where the page sends none. */
  readonly starts: Pick<RemoteStarts, 'start'> | null;
  /** The shown environment's ID, which keys the harness lists of a start in this environment. */
  readonly environment: () => string;
  readonly keyOf: (workItemId: number) => string;
  /** Calls `HARNESS_LIST` at the environment with the ID `id`; null when the page does not reach it. */
  readonly harnessListAt?: (id: string) => Promise<Called<HarnessList, Answer>> | null;
  /** A row of the list by its key, as a pool ticket's draft names its row. */
  readonly rowByKey: (key: string) => ListRow | null;
  /** The commands of the environment at `address` (null for the page's own), which a pool ticket's row is listed by, null while the page does not reach it; the shown one's when left out. */
  readonly clientOf?: (address: string | null) => Pick<ComposerServer, 'callRoute'> | null;
  /** A pool ticket's start went: its draft's place ends, by its row's key. */
  readonly picked: (row: string) => void;
  /** Puts an answer's text in the box while nothing is typed in it, as Change start…'s pending guidance. */
  readonly fill: (text: string) => void;
  /** Puts `text` in the box of `item`'s start draft while it shows and is editable, keeping the focus where it is. */
  readonly replaceText: (item: string, text: string) => void;
  /** How many files `item`'s start draft holds; none when left out. */
  readonly files?: (item: string) => number;
}

/** Adds the `startDraft` slice to the store and the `start` kind to the composer's drafts. */
export function startDraft(store: Store, server: Pick<ComposerServer, 'callRoute'>, owners: StartDraftOwners, drafts: KindDrafts) {
  const { session, connection, row: selected, starts, environment, keyOf, harnessListAt, rowByKey, picked, fill, replaceText } = owners;
  const slice = store.own<'startDraft', StartDraftState>('startDraft', { shown: null, choices: new Map(), read: null, known: null, list: null, filled: null, replace: false, asking: null, open: false, blank: true });
  const set = (change: Partial<StartDraftState>): void => slice.set({ ...slice.get(), ...change });
  /** The work items started from this page whose rows still offer Start, as before the list has their new status. */
  const started = new Set<string>();
  /** The work items whose Change start… draft took their pending choices in this page, which it does once. */
  const seeded = new Set<string>();
  /** The pool row's key a pool ticket's draft is for; null for a work item's. */
  const poolOf = (item: string): string | null => poolRowOf(item);
  /** Whether the draft shown is `item`'s Change start…. */
  const changing = (item: string): boolean => drafts.get()?.target.kind === 'change-start' && drafts.get()?.target.item === item;
  /** A pool ticket's row by its draft, else the selected row while it is `item`'s; null otherwise. */
  const rowOf = (item: string): ListRow | null => {
    if (poolOf(item) !== null) return rowByKey(poolOf(item)!);

    const row = selected();

    return row !== null && row.workItemId !== null && keyOf(row.workItemId) === item ? row : null;
  };
  /** The commands of the environment that lists a pool ticket's row. */
  const poolClient = (row: ListRow) => (owners.clientOf === undefined ? server : owners.clientOf(row.environment ?? null));
  const choicesOf = (item: string): Choices => slice.get().choices.get(item) ?? NONE;
  const choose = (item: string, change: Partial<Choices>): void => {
    if (drafts.frozen()) return;

    const choices = new Map(slice.get().choices);
    const before = choicesOf(item);
    let next = { ...before, ...change };

    // A change of place or playbook keeps the mode shown: only a pick in the flyout changes a draft's mode.
    if (change.model === undefined && before.model.permission === undefined) {
      const kept = withShownMode(item, rowOf(item), before.model);

      if (kept.permission !== undefined) next = { ...next, model: { ...next.model, permission: kept.permission } };
    }

    if (next.environment === null && next.playbook === null && empty(next.model)) choices.delete(item);
    else choices.set(item, next);

    set({ choices });
  };
  /**
   * Where a start of `item` goes: the place its Environment chip chose, else Start's default; null where the row has no choice of place. A chosen
   * environment stays chosen while it cannot take the ticket, or the page no longer reaches it, so the start never goes elsewhere unseen; `gone`
   * says why it cannot.
   */
  const placeOf = (item: string, row: ListRow | null): StartPlace | null => {
    const chosen = choicesOf(item).environment;

    return chosen === null ? (row?.startIn?.default ?? null) : (row?.startIn?.places.find((one) => one.id === chosen.id) ?? chosen);
  };
  /** Why the environment chosen for `item` can no longer take its ticket; null while it can. */
  const gone = (item: string, row: ListRow | null): string | null => {
    const chosen = choicesOf(item).environment;

    if (chosen === null || chosen.managing || row?.startIn?.places.some((one) => one.id === chosen.id) === true) return null;

    const why = row?.startIn?.refused.find((one) => one.id === chosen.id)?.reason ?? row?.startIn?.only ?? t('conversation.start.notReachable.note');

    return t('conversation.start.cannotTake.error', { environment: chosen.name, why });
  };
  /** Where a start of `item` goes when that is another environment than the row's: its machine's name; null for the row's own. */
  const elsewhere = (item: string, row: ListRow | null): string | null => ((place) => (place === null || place.managing ? null : place.name))(placeOf(item, row));
  /** The key the harness lists of the environment a start of `item` goes to are kept by. */
  const listKey = (item: string, row: ListRow | null): string =>
    poolOf(item) !== null ? `pool:${row?.environment ?? ''}` : ((place) => (place === null || place.managing ? `own:${environment()}` : place.id))(placeOf(item, row));
  const adhoc = (row: ListRow | null): boolean => row?.adhocPrompt !== undefined;
  /** The last answer for `item`: its playbooks with their Run as, triage's playbook and an ad-hoc work item's own choice. */
  const readFor = (item: string): StartDraft | null => {
    const known = slice.get().known;

    return known !== null && known.item === item ? known.answer : null;
  };
  /** The box's text while a draft shows. */
  let boxText: () => string = () => '';
  /** Whether the box is being filled by the draft itself, which is no typing. */
  let filling = false;
  /** Whether an answer is being taken in, so a press of Start waiting for it waits until the box is filled. */
  let settling = false;
  /** The work item whose Playbook chip a reload restored to the playbook its edited prompt was filled for, until its first read answers. */
  let restored: string | null = null;
  /** The work item whose untouched start a press of Start asked for while its reads were out; it goes once they answer. */
  let going: { readonly item: string; start(): Promise<void>; done(start?: Promise<void>): void } | null = null;
  /** Ends the press waiting: `starts`, with the start it becomes, else it is dropped. */
  const go = (starts = false): void => {
    const was = going;

    going = null;
    was?.done(starts ? was.start() : undefined);
  };
  /** Whether the start draft of `item` shows, editable, so its box may be filled. */
  const editable = (item: string): boolean => {
    const shown = drafts.get();

    return shown !== null && shown.target.kind === 'start' && shown.target.item === item && shown.phase === 'editing' && !drafts.frozen();
  };
  /** The read for `item`'s chosen playbook, answered or not; null while the last read was for another. */
  const readNow = (item: string) => ((read) => (read !== null && read.item === item && read.playbook === choicesOf(item).playbook ? read : null))(slice.get().read);
  /** Whether the box holds other text than its last fill: edits, a cleared prompt, or text typed before the first fill. */
  const edited = (text: string): boolean => ((filled) => (filled === null ? text.trim() !== '' : text.trim() !== filled.text.trim()))(slice.get().filled);
  /** Puts `text` in the box as the draft's own fill, which is no typing. */
  const put = (item: string, text: string): void => {
    filling = true;
    try {
      replaceText(item, text);
    } finally {
      filling = false;
    }
  };
  /**
   * Fills the box of `item`'s start draft with its playbook's prompt once read: a box with no edits, or one Replace asked for, takes the new
   * text; a first fill keeps text typed before it, or kept from before, after the prompt; with edits the box stays, as the new playbook's own.
   */
  const sync = (item: string): void => {
    const row = rowOf(item);

    if (!editable(item) || row === null || adhoc(row)) return;

    const target = readNow(item)?.answer?.prompt ?? null;

    if (target === null) return;

    const playbook = choicesOf(item).playbook;
    const { filled, replace } = slice.get();
    const text = boxText();
    const next: Filled = { text: target, playbook };

    if (filled !== null && filled.text === target && filled.playbook === playbook) return;
    // The box takes its text before the fill is published, so what the slice's change tells (a press of Start waiting for it) sees both.
    if (filled === null) {
      put(item, text.trim() === '' ? target : `${target}\n\n${text.trim()}`);
      set({ filled: next, replace: false });
    } else if (replace || !edited(text)) {
      put(item, target);
      set({ filled: next, replace: false });
    } else {
      set({ filled: { ...filled, playbook } });
    }
    drafts.keepFields();
  };
  /**
   * The Playbook or Environment chip's pick on a start draft: a playbook's, which puts another prompt in a box holding edits, asks first
   * (`asking`); else it applies, and the box fills for it.
   */
  const pickChoice = (item: string, change: Partial<Choices>): void => {
    if (change.playbook !== undefined && drafts.get()?.target.kind === 'start' && slice.get().filled !== null && edited(boxText())) {
      set({ asking: { item, change, with: t('conversation.start.promptOf.label', { playbook: change.playbook ?? readFor(item)?.playbook ?? t('conversation.start.thePlaybook.label') }) } });
      return;
    }
    apply(item, change);
  };
  /** Applies a pick and reads what it needs: the prompt for a playbook, the harness lists for a place; the box fills once they answer. */
  const apply = (item: string, change: Partial<Choices>): void => {
    choose(item, change);
    if (change.playbook !== undefined) ask();
    if (change.environment !== undefined) askLists();
    sync(item);
  };
  /** Asks for `item`'s start draft with `playbook`'s prompt: a pool ticket's in the environment that lists it, else the shown work item's; null where it cannot. */
  const readDraft = (item: string, workItemId: number, playbook: string | null) => {
    if (poolOf(item) !== null) {
      const row = rowOf(item);

      return row === null || row.ticketId === null ? null : (poolClient(row)?.callRoute(POOL_START_DRAFT, { ticketId: row.ticketId, playbook }) ?? null);
    }

    const scope = session.scope();

    return scope?.workItemId !== workItemId || !connection.connected() ? null : server.callRoute(START_DRAFT, { scopeGen: scope.scopeGen, playbook });
  };
  /** Reads the start draft shown for its chosen playbook, unless that read is the last one on this page key; `fresh` reads it anyway. */
  const ask = (fresh = false): void => {
    const shown = slice.get().shown;

    if (shown === null) return;

    const playbook = choicesOf(shown.item).playbook;
    const key = connection.key()?.value ?? null;
    const read = slice.get().read;

    if (!fresh && read !== null && read.item === shown.item && read.playbook === playbook && read.key === key && read.error === null) return;

    const reply = readDraft(shown.item, shown.workItemId, playbook);

    if (reply === null) {
      // A pool ticket's environment gone must not leave its prompt being read.
      if (poolOf(shown.item) !== null) set({ read: { item: shown.item, playbook, key, answer: null, error: t('conversation.start.listerGone.error') } });
      return;
    }

    const asked = { item: shown.item, playbook, key, answer: null, error: null };

    set({ read: asked });
    void reply.then((answer) => {
      const now = slice.get().read;

      // An answer to a read other than the one asked last is dropped.
      if (now !== asked) return;

      // Only the first read after a reload's restore decides whether its playbook is still there.
      const restoring = restored === shown.item;

      restored = null;
      // A press of Start waiting for this answer goes only once the box holds what it fills (`settling`), so it never sends a prompt the
      // answer replaces.
      settling = true;
      try {
        set({
          read: { ...now, answer: 'value' in answer ? answer.value : null, error: 'value' in answer ? null : answer.failed.status === 404 ? t('conversation.start.listerOld.error') : String(answer.failed.body['error'] ?? t('conversation.start.promptUnread.error')) },
          ...('value' in answer ? { known: { item: shown.item, answer: answer.value } } : {}),
        });
        if ('value' in answer) {
          seed(shown.item, answer.value);
          sync(shown.item);
        } else if (restoring && playbook !== null && answer.failed.status === 409 && choicesOf(shown.item).playbook === playbook) {
          // A playbook kept with an edited prompt that settings since removed gives way to triage's, the edits staying in the box.
          choose(shown.item, { playbook: null });
          set({ replace: false });
          ask();
        } else if (going?.item === shown.item) {
          go();
        }
      } finally {
        settling = false;
      }
      // What waited on the answer, as a press of Start, sees it now.
      set({});
    });
  };
  /**
   * Change start…'s draft takes the work item's pending model choice and mode once its first answer comes, and its guidance where nothing is typed
   * in the box; the playbook chip starts at its playbook. Save waits for this.
   */
  const seed = (item: string, answer: StartDraft): void => {
    if (!changing(item) || seeded.has(item) || drafts.frozen()) return;

    const choices = new Map(slice.get().choices);
    const model = answer.startChoice ?? {};

    seeded.add(item);
    if (empty(model)) choices.delete(item);
    else choices.set(item, { ...NONE, model });
    set({ choices });
    if ((answer.guidance ?? '') !== '') fill(answer.guidance!);
  };
  /**
   * Reads the harness lists of the environment a start of the shown work item goes to, unless they were read for it on this page key; `fresh`, on
   * a draft's open and Retry, reads them anyway.
   */
  const askLists = (fresh = false): void => {
    const shown = slice.get().shown;

    if (shown === null) return;

    const row = rowOf(shown.item);
    const key = listKey(shown.item, row);
    const pageKey = connection.key()?.value ?? null;
    const now = slice.get().list;

    if (!fresh && now !== null && now.key === key && now.pageKey === pageKey) return;

    const place = placeOf(shown.item, row);
    const remote = place !== null && !place.managing;
    const asked = poolOf(shown.item) !== null ? (row === null ? null : (poolClient(row)?.callRoute(HARNESS_LIST, {}) ?? null)) : remote ? (harnessListAt?.(place.id) ?? null) : connection.connected() ? server.callRoute(HARNESS_LIST, {}) : null;

    if (asked === null) {
      if (remote) set({ list: { key, pageKey, answer: null, error: t('conversation.start.notConnected.error', { environment: place.name }) } });
      return;
    }

    // Marks the read as out, so a second call while it is waits.
    const reading = { key, pageKey, answer: null, error: null };
    const failed = t('conversation.start.harnessesNotListed.error', { environment: remote ? place.name : t('conversation.start.thisEnvironment.label') });
    // An answer to a read other than the one asked last is dropped.
    const settle = (answer: Listed | null): void => {
      if (slice.get().list === reading) set({ list: { key, pageKey, answer, error: answer === null ? failed : null } });
    };

    set({ list: reading });
    void asked.then(
      (answer) => settle('value' in answer ? { harnesses: answer.value.harnesses, lists: answer.value.lists ?? {}, defaults: answer.value.defaults ?? {}, extremeEffort: answer.value.extremeEffort === true, warnings: answer.value.warnings ?? {}, unavailable: answer.value.unavailable ?? {}, defaultHarness: answer.value.defaultHarness } : null),
      () => settle(null),
    );
  };
  /** The harness lists of the environment a start of `item` goes to, and why none came; null while they are read, or read for another. */
  const listOf = (item: string, row: ListRow | null) => ((list) => (list !== null && list.key === listKey(item, row) ? list : null))(slice.get().list);
  const listedFor = (item: string, row: ListRow | null): Listed | null => listOf(item, row)?.answer ?? null;
  const listError = (item: string, row: ListRow | null): string | null => listOf(item, row)?.error ?? null;
  const pickerHarnesses = (lists: Listed | null): PickerHarness[] => (lists?.harnesses ?? []).map((mark) => ({ id: mark.id, mark, list: lists?.lists[mark.id] ?? null }));
  /** The playbook a start of `item` runs, by name; null for an ad-hoc work item. */
  const playbookOf = (item: string, row: ListRow | null): string | null => {
    const chosen = choicesOf(item).playbook;

    return chosen ?? readFor(item)?.playbook ?? (row === null || row.standIn === true || row.playbook === '' ? null : row.playbook);
  };
  /**
   * What the playbook fills the Model and harness chip with, until the operator changes it (`inheritedChoice`): its Run as in the environment that
   * lists the row, wherever the start goes (operator decision 2026-12-27), over the harness choices of the environment the start goes to.
   */
  const baseOf = (item: string, row: ListRow | null, lists: Listed | null) => inheritedChoice(readFor(item), playbookOf(item, row), lists?.defaults ?? {});
  /** The model choice another environment's start sends: all the chip shows, so that environment's own playbook settings decide none of it. */
  const sentModel = (item: string, row: ListRow): ModelPreference => {
    const model = withShownMode(item, row, choicesOf(item).model);
    const lists = listedFor(item, row);
    const base = baseOf(item, row, lists);
    const shown = effective(model, base?.choice ?? null, undefined, base?.bases ?? lists?.defaults);

    return { ...shownChoice(shown, lists?.lists[shown.harness ?? ''] ?? null), ...(model.permission === undefined ? {} : { permission: model.permission }) };
  };
  /**
   * The harness whose modes the chip shows: the start's, else, where the environment resolves it, its Settings harness, as every harness offers
   * the same modes and the start's mode holds in whichever it starts.
   */
  const modeHarness = (item: string, row: ListRow | null): Readonly<HarnessDescriptor> | undefined => {
    const lists = listedFor(item, row);
    const harness = harnessOf(item, row)?.id ?? lists?.defaultHarness;

    return lists?.harnesses.find((one) => one.id === harness);
  };
  /** `model` with the mode the chip shows (`draftMode`), which a start always sends, so the environment never falls back to another. */
  const withShownMode = (item: string, row: ListRow | null, model: ModelPreference): ModelPreference => {
    const mark = modeHarness(item, row);
    const mode = draftMode(mark, model);

    return mark === undefined || mode === null ? model : keepPermissionMode(model, mark.id, mode);
  };
  /**
   * The harness a start of `item` runs in, as far as the page knows it, and whether the start names it: the model choice's, else the inherited
   * one's, which only a start in another environment names.
   */
  const harnessOf = (item: string, row: ListRow | null): { id: string; chosen: boolean } | null => {
    const chosen = choicesOf(item).model.harness;

    if (chosen !== undefined) return { id: chosen, chosen: true };

    const inherited = baseOf(item, row, listedFor(item, row))?.choice.harness;

    return inherited === undefined ? null : { id: inherited, chosen: elsewhere(item, row) !== null };
  };
  /**
   * The harness's problem in the environment that will run the work. A harness that the operator named and that environment does not offer refuses
   * the start. An inherited one only warns, because the work item stays queued until the harness is ready: `queued` when Change start… shows it
   * for a work item already queued. A signed-out harness warns. Null without a problem, or before the environment's list is read.
   */
  const harnessNote = (item: string, row: ListRow | null, queued: boolean): { text: string; refuses: boolean } | null => {
    const harness = harnessOf(item, row);
    const lists = listedFor(item, row);

    if (harness === null || lists === null) return null;

    // A harness the environment does not offer: its reason when it has the harness, else that it has none of that name.
    const missing = lists.harnesses.some((one) => one.id === harness.id) ? undefined : (lists.unavailable[harness.id] ?? t('conversation.start.noSuchHarness.error', { harness: harness.id }));
    const warning = lists.warnings[harness.id];

    const machine = elsewhere(item, row);

    if (missing !== undefined) {
      if (!harness.chosen) return { text: t(queued ? 'conversation.start.staysQueued.note' : 'conversation.start.waitsQueued.note', { why: missing }), refuses: false };

      return { text: machine === null ? t('conversation.start.notHere.error', { why: missing }) : t('conversation.start.notThere.error', { environment: machine, why: missing }), refuses: true };
    }

    return warning === undefined ? null : { text: machine === null ? warning : t('conversation.start.warningOn.note', { environment: machine, warning }), refuses: false };
  };
  /** Why the draft cannot start now with `text`; null when it can. `quietReads` omits in-flight reads, which the model chip shows after 300 ms. */
  const problem = (item: string, text: string | null, quietReads = false): string | null => {
    const row = rowOf(item);
    const machine = elsewhere(item, row);

    if (row === null) return t(poolOf(item) === null ? 'conversation.start.workItemGone.error' : 'conversation.start.ticketGone.error');
    // Change start… sends every choice whole, so it waits for the work item's pending ones.
    if (changing(item) && !seeded.has(item)) {
      const readErr = slice.get().read?.item === item ? (slice.get().read?.error ?? null) : null;

      return readErr ?? (quietReads ? null : t('conversation.new.readingStart.status'));
    }
    // A start sends its box as the whole prompt, so it waits for the chosen playbook's prompt to fill it.
    const prompts = !changing(item);

    const filled = slice.get().filled;

    if (prompts && !adhoc(row)) {
      const read = readNow(item);
      if (read?.error != null) return read.error;
      // A playbook settings moved to another project renders no prompt.
      if (read?.answer != null && read.answer.prompt === null) return t('conversation.start.noPrompt.error');
      if (read?.answer == null || filled === null || !(filled.playbook === choicesOf(item).playbook || edited(text ?? boxText()))) {
        return quietReads ? null : t('conversation.start.readingPrompt.status');
      }
    }
    if ((adhoc(row) || prompts) && (text ?? (slice.get().blank ? '' : '-')).trim() === '') return t('conversation.start.promptEmpty.error');
    // Files go only to an environment that says it saves them.
    if (!changing(item) && (owners.files?.(item) ?? 0) > 0 && readFor(item)?.files !== true) {
      if (readFor(item) === null) return (slice.get().read?.item === item ? slice.get().read?.error : null) ?? (quietReads ? null : t('conversation.new.readingStart.status'));
      return t('conversation.start.noFiles.error');
    }
    if (gone(item, row) !== null) return gone(item, row);
    // A start waits for the list of the environment it is for, which shows whether that environment can run it and the
    // permission mode it starts in, and in the row's own environment for the harness its playbook runs, so it never falls back to the playbook's mode.
    if (listedFor(item, row) === null) {
      return listError(item, row) ?? (quietReads ? null : machine === null ? t('conversation.start.readingHarnesses.status') : t('conversation.start.readingHarnessesOn.status', { environment: machine }));
    }
    if (readFor(item) === null) {
      return (slice.get().read?.item === item ? slice.get().read?.error : null) ?? (quietReads ? null : t('conversation.new.readingStart.status'));
    }
    if ((modeHarness(item, row)?.permissions?.modes.length ?? 0) > 0 && withShownMode(item, row, choicesOf(item).model).permission === undefined) {
      return t('conversation.start.chooseMode.error');
    }

    const harness = harnessNote(item, row, false);

    return harness?.refuses === true ? harness.text : null;
  };
  /**
   * Sends Start to the row's own environment, a pool ticket's as its pick, with the draft's opId and files: done, refused with why, or unknown
   * with no answer. The prompt goes whole, as shown, so what runs is what the operator saw even when the start queues.
   */
  const startHere = async (shown: ShownDraft, row: ListRow, text: string, files: SessionFile[]): Promise<DraftOutcome> => {
    const item = shown.target.item;
    const scope = session.scope();
    const choices = choicesOf(item);
    const model = withShownMode(item, row, choices.model);
    const triaged = readFor(item)?.playbook ?? row.playbook;
    const start = {
      opId: shown.opId,
      id: 'start',
      prompt: text,
      ...(choices.playbook === null || choices.playbook === triaged ? {} : { choice: choices.playbook }),
      // The model as chosen: this environment resolves what the work item inherits, as the chip shows it, and Change start… may change it later.
      ...(empty(model) ? {} : { model }),
      ...(files.length === 0 ? {} : { files }),
    };
    const timed = files.length === 0 ? {} : { timeoutMs: UPLOAD_MS };

    if (poolOf(item) !== null) {
      const client = poolClient(row);

      if (client === null) return { refused: t('conversation.start.listerGone.error') };
      return outcomeOf(await client.callRoute({ ...POOL_ACTION, ...timed }, { ticketId: row.ticketId ?? -1, ...start }), t('conversation.start.failed.error'), t('conversation.start.mayBeStarted.note'));
    }

    // A page that moved to another work item meanwhile sends a scope generation the server refuses, so it never starts there.
    const answer = await server.callRoute({ ...ROW_ACTION, ...timed }, { scopeGen: scope?.workItemId === row.workItemId ? scope.scopeGen : -1, workItemId: row.workItemId!, ...start });

    return outcomeOf(answer, t('conversation.start.failed.error'), t('conversation.start.mayBeStarted.note'));
  };
  /** A send's outcome by its answer: only the server's refusal says nothing happened; any other failure, such as an answer the page could not read, may follow it. */
  const outcomeOf = (answer: Called<{ done: true }, Answer>, failed: string, unknown: string): DraftOutcome => {
    if ('value' in answer) return { done: true };

    const error = String(answer.failed.body['error'] ?? failed);

    return answer.failed.failure === 'refused' || answer.failed.status === 400 ? { refused: error } : { unknown: `${error} ${unknown}` };
  };
  /** Saves Change start… with the draft's opId: every choice whole, the playbook it runs among them, so a blank or cleared one clears it. */
  const save = async (shown: ShownDraft, row: ListRow, text: string): Promise<DraftOutcome> => {
    const item = shown.target.item;
    const scope = session.scope();
    const choices = choicesOf(item);
    const answer = await server.callRoute(ROW_ACTION, {
      scopeGen: scope?.workItemId === row.workItemId ? scope.scopeGen : -1,
      opId: shown.opId,
      workItemId: row.workItemId!,
      id: 'change-start',
      choice: playbookOf(item, row),
      text,
      model: withShownMode(item, row, choices.model),
      // A start runs in its harness's mode setting, so a mode kept from before goes.
      mode: null,
    });

    return outcomeOf(answer, t('conversation.start.changeFailed.error'), t('conversation.start.mayBeChanged.note'));
  };
  /** Sends the start to the environment the row starts its ticket in (`start-ticket`), with the playbook the chip shows, triage's result, the prompt and its files. */
  const startThere = async (shown: ShownDraft, row: ListRow, text: string, files: SessionFile[]): Promise<DraftOutcome> => {
    const item = shown.target.item;
    const place = placeOf(item, row);
    const ticket = row.startElsewhere;
    const playbook = playbookOf(item, row);
    const model = sentModel(item, row);

    if (place === null || place.managing || ticket === undefined || playbook === null || starts === null) return { refused: t('conversation.start.cannotStart.error') };

    return starts.start({
      destination: place.id,
      machine: place.name,
      ref: row.ref ?? row.ticket,
      input: {
        opId: shown.opId,
        project: row.startIn!.project,
        source: ticket.source,
        kind: ticket.kind,
        sourceKey: ticket.sourceKey,
        url: ticket.url,
        shown: ticket.shown,
        playbook,
        triage: readFor(item)?.triage ?? null,
        prompt: text,
        ...(empty(model) ? {} : { model }),
        ...(files.length === 0 ? {} : { files }),
      },
    });
  };

  const spec: DraftKindSpec = {
    kind: 'start',
    label: () => t('conversation.start.prompt.label'),
    placeholder: () => t('conversation.start.prompt.placeholder'),
    button: (shown) => {
      const machine = elsewhere(shown.target.item, rowOf(shown.target.item));

      // Send's arrow, as New session's Start; the tooltip names where it starts. No Start shows while a start is on its way or waits for an
      // answer; the note says which.
      return { label: t('common.start.label'), title: machine === null ? t('conversation.start.start.tip') : t('conversation.start.startIn.tip', { environment: machine }), arrow: true, hidden: shown.phase !== 'editing' };
    },
    note: (shown, controls) => <StartNote shown={shown} controls={controls} />,
    chips: (shown) => <StartChips shown={shown} />,
    model: (shown) => {
      const row = rowOf(shown.target.item);

      return row === null ? null : modelChip(shown.target.item, row, shown.phase !== 'editing');
    },
    // Change start… always has Cancel, waiting while its save is on its way; a start, only once it went with no answer, to drop it.
    cancel: (shown, controls) => (shown.target.kind === 'change-start' ? { disabled: shown.phase === 'sending', press: controls.cancel } : shown.phase === 'unknown' ? { disabled: false, press: controls.cancel } : null),
    dictates: true,
    choices: (shown) => choicesOf(shown.target.item),
    // Files go with a start, saved by an environment that says it saves them.
    attaches: (shown) => readFor(shown.target.item)?.files === true,
    ready: (shown, text) => problem(shown.target.item, text) === null,
    async send(shown, text, _dictated, files) {
      const row = rowOf(shown.target.item);

      go();
      if (row === null) return { refused: problem(shown.target.item, text) ?? t('conversation.start.workItemGone.error') };

      const outcome = await (elsewhere(shown.target.item, row) === null ? startHere(shown, row, text, files) : startThere(shown, row, text, files));

      if ('done' in outcome) {
        // A start's choices apply to it alone; no Start shows for it until its row stops offering one.
        const choices = new Map(slice.get().choices);

        choices.delete(shown.target.item);
        // A picked ticket shows as a work item in the list, so its draft's place ends.
        if (poolOf(shown.target.item) === null) started.add(shown.target.item);
        else picked(poolOf(shown.target.item)!);
        set({ choices });
      }

      return outcome;
    },
    dropsOnLeave: false,
    // A file added or removed drops a press of Start waiting for its reads, as typing does.
    filesChanged: () => {
      go();
    },
    typed: (text) => {
      // Typing drops a Replace still waiting for its prompt, and a press of Start waiting for its reads.
      if (!filling) {
        go();
        if (slice.get().replace) set({ replace: false });
      }
      if (slice.get().blank !== (text.trim() === '')) set({ blank: text.trim() === '' });
    },
    initialText: (shown) => rowOf(shown.target.item)?.adhocPrompt ?? '',
    opened(shown, kept: KeptDraft | undefined, text) {
      const item = shown.target.item;
      const filled = filledOf(kept?.fields ?? {});
      const workItemId = rowOf(item)?.workItemId ?? session.scope()?.workItemId ?? -1;

      boxText = text;
      set({ shown: { item, workItemId }, filled, replace: false, asking: null, open: false, blank: (kept?.text ?? rowOf(item)?.adhocPrompt ?? '').trim() === '' });
      // An edited prompt keeps the playbook it was filled for, which a reload would otherwise reset to triage's; an untouched one fills afresh.
      if (filled !== null && filled.playbook !== null && choicesOf(item).playbook === null && (kept?.text ?? '').trim() !== filled.text.trim()) {
        choose(item, { playbook: filled.playbook });
        restored = item;
      }
      // Settings may have changed a harness or the playbook's template since the last open.
      ask(true);
      askLists(true);
      sync(item);
    },
    fields: () => ((filled) => (filled === null ? {} : { filled }))(slice.get().filled),
    closed: () => {
      go();
      set({ shown: null, filled: null, replace: false, asking: null, open: false });
    },
  };

  drafts.register(spec);

  /** Forgets the choices of the draft that no longer shows, for a kind whose choices go with it. */
  const forget = (): void => {
    const item = slice.get().shown?.item;

    if (item === undefined) return;

    const choices = new Map(slice.get().choices);

    choices.delete(item);
    seeded.delete(item);
    set({ choices });
  };
  /** Change start…: the start draft's chips, note and box, which takes guidance and no files, saved by its own send. */
  drafts.register({
    ...spec,
    kind: 'change-start',
    attaches: () => false,
    placeholder: () => t('conversation.start.guidance.placeholder'),
    label: () => t('conversation.start.guidance.label'),
    button: (shown) => ({ label: t('common.save.label'), title: t('conversation.start.save.tip'), hidden: shown.phase !== 'editing' }),
    async send(shown, text) {
      const row = rowOf(shown.target.item);

      if (row === null) return { refused: problem(shown.target.item, text) ?? t('conversation.start.workItemGone.error') };
      return save(shown, row, text);
    },
    // A change to the work item shown, gone once another shows.
    dropsOnLeave: true,
    initialText: () => '',
    opened(shown, kept, text) {
      boxText = text;
      set({ shown: { item: shown.target.item, workItemId: rowOf(shown.target.item)?.workItemId ?? -1 }, filled: null, replace: false, asking: null, open: false, blank: (kept?.text ?? '').trim() === '' });
      // Change start… reads the work item's pending choices afresh: one read before, as its start draft's, holds those before its start.
      set({ read: null, known: null });
      ask(true);
      askLists(true);
    },
    fields: () => null,
    closed: () => {
      forget();
      set({ shown: null, filled: null, replace: false, asking: null, open: false });
    },
  });

  /**
   * The Playbook chip: the playbooks the start may run, the one it runs checked, triage's until another is chosen. Change start…'s marks the playbook the work item has now.
   */
  function PlaybookChip({ item, row, frozen }: { item: string; row: ListRow; frozen: boolean }) {
    const read = readFor(item);
    const names = read?.playbooks.map((one) => one.name) ?? [];
    const triaged = read?.playbook ?? row.playbook;
    const values: ChipValue[] = names.map((name) => ({ value: name, label: name, note: changing(item) && name === triaged ? t('conversation.start.now.note') : null }));
    const chosen = choicesOf(item).playbook ?? triaged;

    // With nothing else to choose, or before the playbooks are read, the playbook shows as its name alone; one that is not among them, as one
    // settings moved to another project, keeps the chip.
    if (values.length === 0 || (values.length < 2 && values.some((one) => one.value === chosen))) {
      return chosen === null ? null : (
        <span class="start-playbook-plain">
          <span class="codicon codicon-book" aria-hidden="true"></span>
          <span data-tip={chosen}>{chosen}</span>
        </span>
      );
    }

    return (
      <ChoiceChip
        name={t('common.playbook.label')}
        icon="book"
        action="start-playbook"
        values={values}
        chosen={chosen}
        frozen={frozen || (changing(item) && !seeded.has(item))}
        onChoose={(value) => {
          if (value === chosen) return;

          const change = { playbook: value === triaged ? null : value };

          // Change start… holds guidance, which no prompt replaces.
          if (drafts.get()?.target.kind === 'start') pickChoice(item, change);
          else {
            choose(item, change);
            ask();
          }
        }}
      />
    );
  }

  /**
   * The Environment chip, while the project runs in two or more environments, as New session's, or the one chosen no longer can take the
   * ticket: each environment of the project, the ones that cannot take the ticket disabled with why.
   */
  function EnvironmentChip({ item, row, frozen }: { item: string; row: ListRow; frozen: boolean }) {
    const choice = row.startIn;

    if (choice === undefined || (choice.places.length + choice.refused.length < 2 && gone(item, row) === null)) return null;

    const place = placeOf(item, row)!;
    const note = (one: StartPlace): string | null => [one.managing ? t('conversation.start.managing.note') : null, one.id === row.workedIn ? t('conversation.start.lastWorked.note') : null].filter((part) => part !== null).join(', ') || null;
    const values: ChipValue[] = [...choice.places.map((one) => ({ value: one.id, label: one.name, note: note(one) })), ...choice.refused.map((one) => ({ value: one.id, label: one.name, note: null, disabled: one.reason }))];

    // A chosen environment the page no longer reaches still names the chip.
    if (!values.some((one) => one.value === place.id)) values.push({ value: place.id, label: place.name, note: null, disabled: t('conversation.start.notReachable.note') });

    return (
      <ChoiceChip
        name={t('common.environment.label')}
        icon="vm"
        action="start-environment"
        values={values}
        chosen={place.id}
        frozen={frozen}
        onChoose={(value) => {
          if (value === place.id) return;

          pickChoice(item, { environment: value === choice.default.id ? null : (choice.places.find((one) => one.id === value) ?? null) });
        }}
      />
    );
  }

  /**
   * The Model and harness chip before the start: selector B across the harnesses of the environment the start goes to, filled by the playbook
   * and changeable.
   */
  const modelChip = (item: string, row: ListRow, frozen: boolean): ComponentProps<typeof ModelPicker> => {
    const machine = elsewhere(item, row);
    const lists = listedFor(item, row);
    const harnesses = pickerHarnesses(lists);
    const name = playbookOf(item, row);
    // Only a pool ticket with no playbook yet has nothing to fill the chip.
    const unresolved = name === null && !adhoc(row) ? t('conversation.start.byTriage.note') : undefined;

    const base = baseOf(item, row, lists);
    const value = choicesOf(item).model;
    const readPending = readFor(item) === null && (slice.get().read?.item !== item || slice.get().read?.error == null);
    const unseeded = (changing(item) && !seeded.has(item) && (slice.get().read?.item !== item || slice.get().read?.error == null)) || readPending;
    const listing = lists === null && listError(item, row) === null;
    const reading = unseeded ? t('conversation.new.readingStart.status') : listing ? (machine === null ? t('app.harnesses.reading.status') : t('list.new.readingEnvironment.status', { environment: machine })) : undefined;
    const readingKey = `${item}:${placeOf(item, row)?.id ?? ''}`;
    const harness = harnessOf(item, row)?.id;
    const mark = modeHarness(item, row);
    const mode = draftMode(mark, value);

    return {
      harnesses,
      value,
      base: base?.choice ?? null,
      bases: base?.bases ?? lists?.defaults ?? {},
      ...(unresolved === undefined ? {} : { unresolved }),
      ...(reading === undefined ? {} : { reading, readingKey }),
      variant: 'chip',
      speeds: true,
      extremeEffort: lists?.extremeEffort === true,
      // Change start…'s chips wait for the work item's pending choices, which would replace a choice made before them.
      disabled: frozen || !connection.connected() || (changing(item) && !seeded.has(item)),
      onChange: (next) => choose(item, { model: keepPermissionMode(next, mark?.id ?? '', mode) }),
      permission: startPermission(mark, value, mode, (model) => choose(item, { model })),
    };
  };

  /** The chips' row: the Environment chip of a start, then the Playbook chip. */
  function StartChips({ shown }: { shown: ShownDraft }) {
    const row = rowOf(shown.target.item);
    const frozen = shown.phase !== 'editing';

    if (row === null) return null;
    const item = shown.target.item;
    return (
      <>
        {shown.target.kind === 'start' && poolOf(item) === null ? <EnvironmentChip item={item} row={row} frozen={frozen} /> : null}
        {adhoc(row) ? null : <PlaybookChip item={item} row={row} frozen={frozen} />}
      </>
    );
  }

  /** The note above the composer while the draft shows: a problem or a pending fact, then Change start…'s prompt. */
  function StartNote({ shown }: { shown: ShownDraft; controls: DraftControls }) {
    const item = shown.target.item;
    const row = rowOf(item);
    const state = slice.get();
    const changes = shown.target.kind === 'change-start';
    const pending =
      shown.phase === 'sending'
        ? changes
          ? t('conversation.start.saving.status')
          : t('list.new.starting.status')
        : shown.phase === 'unknown'
          ? (shown.error ?? (t(changes ? 'conversation.start.changeNoAnswer.error' : 'conversation.start.startNoAnswer.error')))
          : (shown.error ?? (row === null ? (poolOf(item) === null ? null : problem(item, null, true)) : (problem(item, null, true) ?? harnessNote(item, row, changes)?.text ?? null)));
    const listing = row !== null && listedFor(item, row) === null;
    const failed = listing ? listError(item, row) : null;
    const machine = elsewhere(item, row);
    // Slow reads show inline on the model chip; a failed read shows here with Retry.
    const problemNote = shown.phase === 'editing' ? (failed ?? pending) : pending;
    const spins = shown.phase === 'sending';
    // Change start… says why the work item waits, such as a signed-out harness.
    const note = (changes ? [row?.issue?.text ?? null, problemNote].filter((one) => one !== null).join(' ') : problemNote) || null;
    const editing = shown.phase === 'editing' && row !== null;
    const prompts = shown.target.kind === 'start' && row !== null && !adhoc(row);

    return (
      <>
        {note === null ? null : (
          <Note class="start-note" icon={spins ? 'loading' : 'warning'} spin={spins} tone={spins ? 'muted' : 'attention'} text={note}>
            {editing && gone(item, row) !== null ? (
              <button type="button" class="session-resume" data-action="start-environment-reset" onClick={() => pickChoice(item, { environment: null })}>
                {t('common.reset.label')}
              </button>
            ) : null}
            {editing && failed !== null ? (
              <button type="button" class="session-resume" data-action="start-lists-retry" onClick={() => askLists(true)}>
                {t('common.retry.label')}
              </button>
            ) : null}
            {editing && prompts && readNow(item)?.error != null ? (
              <button type="button" class="session-resume" data-action="start-prompt-retry" onClick={() => ask(true)}>
                {t('common.retry.label')}
              </button>
            ) : null}
          </Note>
        )}
        {changes && row !== null && !adhoc(row) ? <PromptStrip item={item} state={state} /> : null}
      </>
    );
  }

  /**
   * Change start…'s prompt above the composer, read-only, as it saves guidance alone: its first line, with a chevron only while the prompt does
   * not show whole on that line, which shows the whole prompt under it.
   */
  function PromptStrip({ item, state }: { item: string; state: StartDraftState }) {
    const line = useRef<HTMLDivElement>(null);
    const cut = useCut(line, (host) => {
      const first = host.querySelector<HTMLElement>('.start-strip-first');

      return first !== null && first.scrollWidth > (first.parentElement?.clientWidth ?? 0);
    });
    const read = readNow(item);
    const prompt = read?.answer?.prompt ?? null;
    const lines = prompt?.split('\n').filter((one) => one.trim() !== '') ?? [];
    const whole = lines.length < 2 && !cut;
    const open = state.open && prompt !== null && !whole;
    const text = <span class="start-strip-first">{lines[0] ?? ''}</span>;
    // While the prompt is read, or could not be, the line keeps its span mounted and shows the text after READ_DELAY_MS (or at once on an error).
    const head =
      prompt === null ? (
        <span class="start-strip-text">
          {read?.error ?? (
            <DelayedRead tag={null} key={`${item}:${choicesOf(item).playbook ?? ''}`}>
              {t('conversation.start.readingPrompt.status')}
            </DelayedRead>
          )}
        </span>
      ) : whole ? (
        <div class="start-strip-head static" data-tip={t('conversation.start.strip.tip')}>
          {text}
        </div>
      ) : (
        <button type="button" class="start-strip-head" aria-expanded={open} data-action="start-prompt-toggle" data-tip={t(open ? 'conversation.start.collapse.tip' : 'conversation.start.expand.tip')} onClick={() => set({ open: !open })}>
          <span class={`codicon codicon-chevron-${open ? 'down' : 'right'}`} aria-hidden="true"></span>
          {text}
        </button>
      );

    return (
      <div class={`start-strip${open ? ' open' : ''}`} data-strip="prompt">
        <div class="start-strip-line" ref={line}>
          {head}
        </div>
        {open ? (
          <pre class="start-strip-body" data-tip={t('conversation.start.strip.tip')}>
            {prompt}
          </pre>
        ) : null}
      </div>
    );
  }

  /** The question a pick asks before it replaces the box's edits, in the page's dialog host. */
  function Ask(): VNode | null {
    const asking = slice.get().asking;

    if (asking === null) return null;

    const keep = (): void => set({ asking: null });

    return (
      <Confirm
        title={t('conversation.start.replace.question')}
        titleId="start-replace-title"
        go={t('common.replace.label')}
        action="start-replace"
        danger
        keep={t('common.keep.label')}
        keepAction="start-replace-keep"
        onGo={() => {
          set({ asking: null, replace: true });
          if (editable(asking.item)) apply(asking.item, asking.change);
        }}
        onKeep={keep}
      >
        <p>{t('conversation.start.replace.help', { prompt: asking.with })}</p>
      </Confirm>
    );
  }

  return {
    get: slice.get,
    subscribe: slice.subscribe,
    Ask,
    /** Whether the start of `item` waits only for reads still out, so a press of Start can wait for them (`wait`). */
    reading: (item: string): boolean => problem(item, boxText()) !== null && problem(item, boxText(), true) === null,
    /** A press of Start waits for `item`'s reads; typing, a failed read and the draft going drop it. Ends with the start it becomes, `start`, or once dropped. */
    wait(item: string, start: () => Promise<void>): Promise<void> {
      go();
      return new Promise((done) => (going = { item, start, done }));
    },
    go,
    /** The work item whose press of Start waits for its reads; null with none, or while an answer is being taken in. */
    waiting: (): string | null => (settling ? null : (going?.item ?? null)),
    /**
     * The kind of draft a work item's composer holds by itself: a start while its row offers Start or its start was sent with no answer; null for
     * the reply; undefined while its row is not known, which changes nothing.
     */
    base(item: string): 'start' | null | undefined {
      if (keptDraft({ item, kind: 'start' })?.sent === true) return 'start';

      const row = rowOf(item);

      // A pool ticket has no reply to go back to, so its draft stays while its row does and says why it cannot start.
      if (poolOf(item) !== null) return row === null ? undefined : 'start';
      if (row !== null && started.has(item) && !offersStart(row)) started.delete(item);

      return row === null ? undefined : offersStart(row) && !started.has(item) ? 'start' : null;
    },
    /**
     * Whether a work item's start draft differs from what a press of Start alone sends: a chip set, files attached, or kept text other than an ad-hoc work
     * item's prompt or than the prompt last filled, as an edited, cleared or guidance-holding box; `adhocPrompt` is its row's.
     */
    changed(item: string, adhocPrompt: string | undefined): boolean {
      const kept = keptDraft({ item, kind: 'start' });

      if (slice.get().choices.has(item) || (owners.files?.(item) ?? 0) > 0) return true;
      if (kept === undefined) return false;
      if (adhocPrompt !== undefined) return kept.text.trim() !== adhocPrompt.trim();

      const filled = filledOf(kept.fields);

      return filled === null ? kept.text.trim() !== '' : kept.text.trim() !== filled.text.trim();
    },
    /** Whether a start of `item` waits for its reads, is on its way or waits for an answer, so no Start shows for it. */
    pending(item: string): boolean {
      const shown = drafts.get();

      return going?.item === item || started.has(item) || (shown !== null && shown.target.kind === 'start' && shown.target.item === item && shown.phase !== 'editing') || keptDraft({ item, kind: 'start' })?.sent === true;
    },
    /** The Agent tab's line for the shown work item before its start; the chips, Start and the box show the rest. */
    summary(item: string): string | null {
      const row = rowOf(item);

      return row === null || !offersStart(row) ? null : t('common.workItem.notStarted.status');
    },
    /** The machine a start of a work item goes to when that is not its row's own environment, for Start's label; null for the row's own. */
    machine: (item: string, row: ListRow): string | null => elsewhere(item, row),
    /**
     * Reads what the shown draft needs again, as after a reconnect; `listsOnly` for a change of the selected row, which can move the start to
     * another environment, whose box then fills for it.
     */
    follow(listsOnly = false): void {
      const shown = slice.get().shown;

      if (shown !== null) {
        // A change of the row can move the start to another place by itself, which fills the box for it, or holds edits until Replace.
        // A pool ticket opened before its triage ended reads its prompt once its row offers Start.
        if (!listsOnly || (poolOf(shown.item) !== null && readNow(shown.item)?.error != null && offersStart(rowOf(shown.item)))) ask();
        askLists();
        sync(shown.item);
      }
    },
  };
}

export type StartDraftFeature = ReturnType<typeof startDraft>;
