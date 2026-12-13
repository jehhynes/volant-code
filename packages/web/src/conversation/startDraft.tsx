// A not-started work item's start draft: the `start` kind of the composer's drafts (kindDrafts.ts), which the composer shows while the selected
// row offers Start. Its box holds the guidance, or an ad-hoc work item's prompt, or the prompt the operator chose to edit; its toolbar the
// Playbook chip and the Harness and model chip (selector B across the environment's harnesses); the strip above the box the playbook's prompt.
// Start goes through the draft's one send: `row-action` Start in the row's own environment, or `start-ticket` where the row starts its ticket in
// another. The chips' choices live only in this page, by work item, and reset on a reload or a start (operator decision 2026-12-12); the box's
// text is kept as composer text is, with whether it is an edited prompt. The `startDraft` slice holds them; only this module writes it.
import type { ComponentProps, VNode } from 'preact';
import type { ModelPreference } from '@volant/shared/models';
import { HARNESS_LIST } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessDescriptor, HarnessList } from '@volant/shared/routes/newSessionRoutes';
import { START_DRAFT } from '@volant/shared/routes/startDraftRoutes';
import type { StartDraft } from '@volant/shared/routes/startDraftRoutes';
import { ROW_ACTION } from '@volant/shared/routes/workItemActionRoutes';
import type { RowControl } from '@volant/shared/routes/workItemActionRoutes';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { ListRow } from '../list/listState.js';
import type { RemoteStarts } from '../list/remoteStarts.js';
import { byTriage } from '../list/startTargets.js';
import type { StartPlace } from '../list/startTargets.js';
import type { Called } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import { effective, ModelPicker } from '../models/modelPicker.js';
import type { Inherited } from '../models/modelPicker.js';
import { choiceText } from '../models/pickerRows.js';
import type { PickerHarness } from '../models/pickerRows.js';
import type { RecentChoices } from '../models/recentChoices.js';
import { useState } from 'preact/hooks';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { isPhone } from '../shell/layout.js';
import { Menu } from '../shell/menu.js';
import type { Store } from '../shell/store.js';
import type { ComposerServer } from './composerServer.js';
import { keptDraft } from './drafts.js';
import type { KeptDraft } from './drafts.js';
import type { DraftControls, DraftKindSpec, DraftOutcome, KindDrafts, ShownDraft } from './kindDrafts.js';
import type { SessionSlice } from './sessionSlice.js';

/** A work item's chips as the operator set them: the environment (null for Start's default), the playbook (null for triage's), and the model choice ({} for the playbook's). */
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
  /** An offered harness's warning, such as a Signed out one's. */
  readonly warnings: Readonly<Record<string, string>>;
  /** Why each harness that is not offered is not, naming it. */
  readonly unavailable: Readonly<Record<string, string>>;
}

export interface StartDraftState {
  /** The work item whose start draft shows, by its key, with its ID; null with none. */
  readonly shown: { readonly item: string; readonly workItemId: number } | null;
  /** The chips of each work item whose draft changed them in this page. */
  readonly choices: ReadonlyMap<string, Choices>;
  /** The start draft read for a work item and the playbook asked, its answer or why not; null before the first read. */
  readonly read: { readonly item: string; readonly playbook: string | null; readonly answer: Readonly<StartDraft> | null; readonly error: string | null } | null;
  /** The last answer for a work item, whose playbooks and Run as do not depend on the playbook asked. */
  readonly known: { readonly item: string; readonly answer: Readonly<StartDraft> } | null;
  /** The harness lists read for each environment, by the page key for the shown work item's own and by ID for another: the answer, or why none came; neither while it is read. */
  readonly lists: ReadonlyMap<string, { readonly answer: Listed | null; readonly error: string | null }>;
  /** The box holds an edited prompt in place of the guidance, with the guidance to put back; null while it holds the guidance. */
  readonly edited: { readonly guidance: string } | null;
  /** Whether the prompt strip is expanded. */
  readonly open: boolean;
  /** Whether the box is blank, which the note above it says for a prompt. */
  readonly blank: boolean;
}

/** One value of a start draft's chip: what it sets, its label, its note, and why it cannot be chosen, if it cannot. */
interface ChipValue {
  readonly value: string | null;
  readonly label: string;
  readonly note: string | null;
  readonly disabled?: string;
}

/** Why a start in an environment that takes no model choice waits while one is set. */
const MODEL_REFUSED = (machine: string): string => `${machine} needs a newer Volant Code to take a model choice. Reset the model to start there.`;

const NONE: Choices = { environment: null, playbook: null, model: {} };
const empty = (model: ModelPreference): boolean => Object.keys(model).length === 0;

/** Whether a row offers Start: a work item's, not started, with no start out for it. */
export const offersStart = (row: Pick<ListRow, 'workItemId' | 'actions'> | null): boolean => row !== null && row.workItemId !== null && row.actions.some((one) => one.id === 'start');

/** The owners the start draft reads. */
export interface StartDraftOwners {
  readonly session: Pick<SessionSlice, 'scope'>;
  readonly connection: Pick<ConnectionSlice, 'key' | 'connected'>;
  /** The selected work item's row. */
  readonly row: () => ListRow | null;
  /** The starts sent to other environments; null where the page sends none. */
  readonly starts: Pick<RemoteStarts, 'start'> | null;
  readonly recent: RecentChoices;
  /** The shown environment's ID, which Recent is kept by, since two environments may list the same harness with other models. */
  readonly environment: () => string;
  readonly keyOf: (workItemId: number) => string;
  /** Calls `HARNESS_LIST` at the environment with the ID `id`; null when the page does not reach it. */
  readonly harnessListAt?: (id: string) => Promise<Called<HarnessList, Answer>> | null;
}

/** Adds the `startDraft` slice to the store and the `start` kind to the composer's drafts. */
export function startDraft(store: Store, server: Pick<ComposerServer, 'callRoute'>, owners: StartDraftOwners, drafts: KindDrafts) {
  const { session, connection, row: selected, starts, recent, environment, keyOf, harnessListAt } = owners;
  const slice = store.own<'startDraft', StartDraftState>('startDraft', { shown: null, choices: new Map(), read: null, known: null, lists: new Map(), edited: null, open: false, blank: true });
  const set = (change: Partial<StartDraftState>): void => slice.set({ ...slice.get(), ...change });
  /** The work items started from this page whose rows still offer Start, as before the list has their new status. */
  const started = new Set<string>();
  /** The selected row while it is `item`'s; null otherwise. */
  const rowOf = (item: string): ListRow | null => {
    const row = selected();

    return row !== null && row.workItemId !== null && keyOf(row.workItemId) === item ? row : null;
  };
  const choicesOf = (item: string): Choices => slice.get().choices.get(item) ?? NONE;
  const choose = (item: string, change: Partial<Choices>): void => {
    if (drafts.frozen()) return;

    const choices = new Map(slice.get().choices);
    const next = { ...choicesOf(item), ...change };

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

    const why = row?.startIn?.refused.find((one) => one.id === chosen.id)?.reason ?? row?.startIn?.only ?? 'Not reached now';

    return `${chosen.name} cannot take this ticket now: ${why}. Choose another environment.`;
  };
  /** Where a start of `item` goes when that is another environment than the row's: its machine's name; null for the row's own. */
  const elsewhere = (item: string, row: ListRow | null): string | null => ((place) => (place === null || place.managing ? null : place.name))(placeOf(item, row));
  /** The key the harness lists of the environment a start of `item` goes to are kept by. */
  const listKey = (item: string, row: ListRow | null): string => ((place) => (place === null || place.managing ? `own:${environment()}` : place.id))(placeOf(item, row));
  /** Whether the environment a start of `item` goes to takes a model choice: the row's own always, another when it names `start-choice`. */
  const takesModel = (item: string, row: ListRow | null): boolean => ((place) => place === null || place.managing || row?.startIn?.choosing.includes(place.id) === true)(placeOf(item, row));
  const adhoc = (row: ListRow | null): boolean => row?.adhocPrompt !== undefined;
  /** The last answer for `item`: its playbooks with their Run as, triage's playbook and an ad-hoc work item's own choice. */
  const readFor = (item: string): StartDraft | null => {
    const known = slice.get().known;

    return known !== null && known.item === item ? known.answer : null;
  };
  /** Reads the start draft of the shown work item for its chosen playbook, unless that read is the last one. */
  const ask = (): void => {
    const shown = slice.get().shown;
    const scope = session.scope();

    if (shown === null || scope?.workItemId !== shown.workItemId || !connection.connected()) return;

    const playbook = choicesOf(shown.item).playbook;
    const read = slice.get().read;

    if (read !== null && read.item === shown.item && read.playbook === playbook && read.error === null) return;

    set({ read: { item: shown.item, playbook, answer: null, error: null } });
    void server.callRoute(START_DRAFT, { scopeGen: scope.scopeGen, playbook }).then((answer) => {
      const now = slice.get().read;

      // An answer for another work item or playbook than the one asked last is dropped.
      if (now === null || now.item !== shown.item || now.playbook !== playbook) return;

      set({
        read: { ...now, answer: 'value' in answer ? answer.value : null, error: 'value' in answer ? null : String(answer.failed.body['error'] ?? 'The prompt could not be read.') },
        ...('value' in answer ? { known: { item: shown.item, answer: answer.value } } : {}),
      });
    });
  };
  /** Reads the harness lists of the environment a start of the shown work item goes to, once per environment while the page lives, or again after a failure (Retry). */
  const askLists = (retry = false): void => {
    const shown = slice.get().shown;

    if (shown === null) return;

    const row = rowOf(shown.item);
    const key = listKey(shown.item, row);
    const known = slice.get().lists.get(key);

    if ((known !== undefined && !(retry && known.error !== null)) || !takesModel(shown.item, row)) return;

    const place = placeOf(shown.item, row);
    const remote = place !== null && !place.managing;
    const asked = remote ? (harnessListAt?.(place.id) ?? null) : connection.connected() ? server.callRoute(HARNESS_LIST, {}) : null;

    if (asked === null) {
      if (remote) setList(key, { answer: null, error: `${place.name} is not connected` });
      return;
    }

    const lists = new Map(slice.get().lists);

    lists.delete(key);
    set({ lists });
    // Marks the read as out, so a second call while it is waits.
    setList(key, { answer: null, error: null });
    void asked.then(
      (answer) => setList(key, 'value' in answer ? { answer: { harnesses: answer.value.harnesses, lists: answer.value.lists ?? {}, defaults: answer.value.defaults ?? {}, warnings: answer.value.warnings ?? {}, unavailable: answer.value.unavailable ?? {} }, error: null } : { answer: null, error: `${remote ? place.name : 'This environment'} did not list its harnesses` }),
      () => setList(key, { answer: null, error: `${remote ? place.name : 'This environment'} did not list its harnesses` }),
    );
  };
  const setList = (key: string, entry: { answer: Listed | null; error: string | null }): void => set({ lists: new Map(slice.get().lists).set(key, entry) });
  /** The harness lists of the environment a start of `item` goes to; null while they are read or none came. */
  const listedFor = (item: string, row: ListRow | null): Listed | null => slice.get().lists.get(listKey(item, row))?.answer ?? null;
  const listError = (item: string, row: ListRow | null): string | null => slice.get().lists.get(listKey(item, row))?.error ?? null;
  const pickerHarnesses = (lists: Listed | null): PickerHarness[] => (lists?.harnesses ?? []).map((mark) => ({ id: mark.id, mark, list: lists?.lists[mark.id] ?? null }));
  /** The playbook a start of `item` runs, by name; null for an ad-hoc work item or one another environment's triage chooses. */
  const playbookOf = (item: string, row: ListRow | null): string | null => {
    const chosen = choicesOf(item).playbook;

    return elsewhere(item, row) !== null ? chosen : (chosen ?? readFor(item)?.playbook ?? (row === null || row.standIn === true ? null : row.playbook));
  };
  /** What the model chip inherits: the playbook's Run as, or an ad-hoc work item's own choice, over its harness's own defaults. */
  const inheritedOf = (item: string, row: ListRow | null, lists: Listed | null): Inherited | null => {
    const read = readFor(item);

    if (read === null) return null;

    const name = playbookOf(item, row);
    const own = name === null ? read.own : (read.playbooks.find((one) => one.name === name)?.runAs ?? null);

    if (own === null) return null;

    const harness = own.harness;

    return { label: name === null ? 'Its own default' : `${name}'s default`, choice: { ...(harness === undefined ? {} : (lists?.defaults[harness] ?? {})), ...own } };
  };
  /** Where the environment a start of `item` goes to is named in a note: "on laptop", or "here" for the row's own. */
  const where = (item: string, row: ListRow | null): string => ((machine) => (machine === null ? 'here' : `on ${machine}`))(elsewhere(item, row));
  /**
   * The harness a start of `item` runs in, as far as the page knows it, and whether the operator chose it: the model choice's, else the inherited
   * one's in the row's own environment; another environment resolves its inherited harness itself.
   */
  const harnessOf = (item: string, row: ListRow | null): { id: string; chosen: boolean } | null => {
    const chosen = choicesOf(item).model.harness;

    if (chosen !== undefined) return { id: chosen, chosen: true };

    const inherited = elsewhere(item, row) === null ? inheritedOf(item, row, listedFor(item, row))?.choice.harness : undefined;

    return inherited === undefined ? null : { id: inherited, chosen: false };
  };
  /**
   * The harness's problem in the environment the start goes to: a chosen harness that is not offered there refuses the start; an inherited one
   * warns, since the start then waits, queued, for it (as a queued start does); a Signed out one warns. Null with none, or before its list.
   */
  const harnessNote = (item: string, row: ListRow | null): { text: string; refuses: boolean } | null => {
    const harness = harnessOf(item, row);
    const lists = listedFor(item, row);

    if (harness === null || lists === null) return null;

    // A harness the environment does not offer: its reason when it has the harness, else that it has none of that name.
    const missing = lists.harnesses.some((one) => one.id === harness.id) ? undefined : (lists.unavailable[harness.id] ?? `${harness.id} is not a harness there.`);
    const warning = lists.warnings[harness.id];

    if (missing !== undefined) {
      return harness.chosen ? { text: `Not ${where(item, row)}: ${missing}`, refuses: true } : { text: `Not ${where(item, row)}: ${missing} The start waits, queued, until it is ready.`, refuses: false };
    }

    return warning === undefined ? null : { text: `${elsewhere(item, row) === null ? '' : `On ${elsewhere(item, row)}: `}${warning}`, refuses: false };
  };
  /** Why the draft cannot start now with `text`; null when it can. */
  const problem = (item: string, text: string | null): string | null => {
    const row = rowOf(item);
    const machine = elsewhere(item, row);

    if (row === null) return 'This work item is not in the list.';
    if ((adhoc(row) || slice.get().edited !== null) && (text ?? (slice.get().blank ? '' : '-')).trim() === '') return 'The prompt is empty.';
    if (slice.get().edited !== null && machine !== null) return `${machine} takes no edited prompt. Use the generated prompt.`;
    if (gone(item, row) !== null) return gone(item, row);
    if (!empty(choicesOf(item).model) && !takesModel(item, row)) return MODEL_REFUSED(machine!);
    // A chosen model waits for the list of the environment it is for, which shows whether that environment can run it.
    if (!empty(choicesOf(item).model) && takesModel(item, row) && listedFor(item, row) === null) return listError(item, row) ?? `Reading ${machine === null ? 'the' : `${machine}'s`} harnesses…`;

    const harness = harnessNote(item, row);

    return harness?.refuses === true ? harness.text : null;
  };
  /** The box's text as Start sends it: an ad-hoc or edited prompt in place of the guidance; a blank box sends no guidance. */
  const sent = (row: ListRow, text: string): RowControl => (adhoc(row) || slice.get().edited !== null ? { prompt: text } : text.trim() === '' ? {} : { text });

  /** Sends Start to the row's own environment with the draft's opId: done, refused with why, or unknown with no answer. */
  const startHere = async (shown: ShownDraft, row: ListRow, text: string): Promise<DraftOutcome> => {
    const item = shown.target.item;
    const scope = session.scope();
    const choices = choicesOf(item);
    const triaged = readFor(item)?.playbook ?? row.playbook;
    const answer = await server.callRoute(ROW_ACTION, {
      // A page that moved to another work item meanwhile sends a scope generation the server refuses, so it never starts there.
      scopeGen: scope?.workItemId === row.workItemId ? scope.scopeGen : -1,
      opId: shown.opId,
      workItemId: row.workItemId!,
      id: 'start',
      ...sent(row, text),
      ...(choices.playbook === null || choices.playbook === triaged ? {} : { choice: choices.playbook }),
      ...(empty(choices.model) ? {} : { model: choices.model }),
    });

    if ('value' in answer) return { done: true };

    const error = String(answer.failed.body['error'] ?? 'Start did not work.');

    // Only the server's refusal says nothing started; any other failure, such as an answer the page could not read, may follow a start.
    return answer.failed.failure === 'refused' || answer.failed.status === 400 ? { refused: error } : { unknown: `${error} It may have started; its row shows whether it did.` };
  };
  /** Sends the start to the environment the row starts its ticket in (`start-ticket`), with its playbook, or none for its triage, and the guidance. */
  const startThere = async (shown: ShownDraft, row: ListRow, text: string): Promise<DraftOutcome> => {
    const item = shown.target.item;
    const place = placeOf(item, row);
    const ticket = row.startElsewhere;
    const model = choicesOf(item).model;

    if (place === null || place.managing || ticket === undefined || starts === null) return { refused: 'This ticket can no longer start there.' };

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
        playbook: choicesOf(item).playbook,
        guidance: text.trim() || null,
        // Only an environment that names `start-choice` takes a model choice; the chip is read-only for any other.
        ...(empty(model) || !takesModel(item, row) ? {} : { model }),
      },
    });
  };

  const spec: DraftKindSpec = {
    kind: 'start',
    label: 'Guidance',
    placeholder: (shown) => (adhoc(rowOf(shown.target.item)) || slice.get().edited !== null ? 'The prompt the session runs' : 'Guidance for the session (optional)'),
    button: (shown) => {
      const machine = elsewhere(shown.target.item, rowOf(shown.target.item));
      const label = machine === null ? 'Start' : `Start in ${machine}`;

      // No Start shows while a start is on its way or waits for an answer; the note says which.
      return { label, title: `${label} (Enter)`, hidden: shown.phase !== 'editing' };
    },
    note: (shown, controls) => <StartNote shown={shown} controls={controls} />,
    chips: (shown) => <StartChips shown={shown} />,
    dictates: true,
    ready: (shown, text) => problem(shown.target.item, text) === null,
    async send(shown, text) {
      const row = rowOf(shown.target.item);

      if (row === null) return { refused: 'This work item is not in the list.' };

      const outcome = await (elsewhere(shown.target.item, row) === null ? startHere(shown, row, text) : startThere(shown, row, text));

      if ('done' in outcome) {
        // A start's choices apply to it alone; no Start shows for it until its row stops offering one.
        const choices = new Map(slice.get().choices);

        choices.delete(shown.target.item);
        started.add(shown.target.item);
        set({ choices });
      }

      return outcome;
    },
    dropsOnLeave: false,
    typed: (text) => slice.get().blank !== (text.trim() === '') && set({ blank: text.trim() === '' }),
    initialText: (shown) => rowOf(shown.target.item)?.adhocPrompt ?? '',
    opened(shown, kept: KeptDraft | undefined) {
      const fields = kept?.fields ?? {};
      const workItemId = rowOf(shown.target.item)?.workItemId ?? session.scope()?.workItemId ?? -1;

      set({ shown: { item: shown.target.item, workItemId }, edited: fields['edited'] === true ? { guidance: typeof fields['guidance'] === 'string' ? fields['guidance'] : '' } : null, open: false, blank: (kept?.text ?? rowOf(shown.target.item)?.adhocPrompt ?? '').trim() === '' });
      ask();
      askLists();
    },
    fields: () => {
      const edited = slice.get().edited;

      return edited === null ? {} : { edited: true, guidance: edited.guidance };
    },
    closed: () => set({ shown: null, edited: null, open: false }),
  };

  drafts.register(spec);

  /**
   * A chip of the start draft that chooses one of `values`: a menu of radio rows, a sheet on a phone, whose chips scroll sideways and would clip a
   * menu. A row with `disabled` shows its reason and cannot be chosen. With `fixed`, the chip is not pressable and its tooltip says why.
   */
  function ChoiceChip(props: { name: string; icon: string; action: string; values: readonly ChipValue[]; chosen: string | null; frozen: boolean; fixed?: string; onChoose(value: string | null): void }) {
    const { name, icon, action, values, chosen, frozen, fixed, onChoose } = props;
    const shownLabel = values.find((one) => one.value === chosen)?.label ?? chosen ?? '';
    const [sheet, setSheet] = useState(false);
    const rows = (close: () => void) =>
      values.map((one) => (
        <button
          type="button"
          class="menu-row"
          role="menuitemradio"
          aria-checked={one.value === chosen}
          data-value={one.value ?? ''}
          disabled={one.disabled !== undefined}
          title={one.disabled}
          onClick={() => {
            close();
            onChoose(one.value);
          }}
        >
          <span class="menu-gutter" aria-hidden="true">{one.value === chosen ? <span class="codicon codicon-check"></span> : null}</span>
          <span class="title">{one.label}</span>
          {one.note === null && one.disabled === undefined ? null : <span class="menu-note">{one.disabled ?? one.note}</span>}
        </button>
      ));

    if (fixed !== undefined) {
      return (
        <span class="bar-dropdown start-chip fixed" role="img" aria-label={`${name}: ${shownLabel}`} data-action={action} title={fixed}>
          <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
          <span class="start-chip-text">{shownLabel}</span>
        </span>
      );
    }

    if (isPhone()) {
      return (
        <>
          <button type="button" class="bar-dropdown start-chip" aria-label={name} aria-haspopup="dialog" aria-expanded={sheet} disabled={frozen} data-action={action} title={`${name}: ${shownLabel}`} onClick={() => setSheet(true)}>
            <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
            <span class="start-chip-text">{shownLabel}</span>
            <span class="codicon codicon-chevron-down" aria-hidden="true"></span>
          </button>
          {sheet ? (
            <ModalFrame title={name} titleId={`${action}-title`} dismiss={() => setSheet(false)} escape={() => setSheet(false)} wide="start-choice-sheet" close>
              <div class="start-choice-menu" role="menu" aria-label={name}>
                {rows(() => setSheet(false))}
              </div>
            </ModalFrame>
          ) : null}
        </>
      );
    }

    return (
      <Menu
        as="span"
        class="menu-anchor start-choice"
        button={(open, toggle) => (
          <button type="button" class={`bar-dropdown start-chip${open ? ' open' : ''}`} aria-label={name} aria-haspopup="menu" aria-expanded={open} disabled={frozen} data-action={action} title={`${name}: ${shownLabel}`} onClick={(event) => toggle(event)}>
            <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
            <span class="start-chip-text">{shownLabel}</span>
            <span class={`codicon codicon-chevron-${open ? 'up' : 'down'}`} aria-hidden="true"></span>
          </button>
        )}
      >
        {(close) => (
          <div class="menu glass start-choice-menu" role="menu" aria-label={name}>
            {rows(() => close(true))}
          </div>
        )}
      </Menu>
    );
  }

  /** The Playbook chip: the playbooks the start may run, the one it runs checked; another environment's triage first where it chooses. */
  function PlaybookChip({ item, row, frozen }: { item: string; row: ListRow; frozen: boolean }) {
    const machine = elsewhere(item, row);
    const read = readFor(item);
    const names = read?.playbooks.map((one) => one.name) ?? [];
    const triaged = read?.playbook ?? row.playbook;
    const values: ChipValue[] =
      machine === null ? names.map((name) => ({ value: name, label: name, note: name === triaged ? "triage's choice" : null })) : [{ value: null, label: byTriage(machine), note: null }, ...names.map((name) => ({ value: name, label: name, note: null }))];
    const chosen = machine === null ? (choicesOf(item).playbook ?? triaged) : choicesOf(item).playbook;

    if (values.length < 2) return null;

    return (
      <ChoiceChip
        name="Playbook"
        icon="book"
        action="start-playbook"
        values={values}
        chosen={chosen}
        frozen={frozen}
        onChoose={(value) => {
          choose(item, { playbook: machine === null && value === triaged ? null : value });
          ask();
        }}
      />
    );
  }

  /**
   * The Environment chip, while the row's ticket has a choice of place: each environment of the project, the ones that cannot take the ticket
   * disabled with why; not pressable, its tooltip saying why, while only the row's own can.
   */
  function EnvironmentChip({ item, row, frozen }: { item: string; row: ListRow; frozen: boolean }) {
    const choice = row.startIn;

    if (choice === undefined) return null;

    const place = placeOf(item, row)!;
    const note = (one: StartPlace): string | null => [one.managing ? 'managing' : null, one.id === row.workedIn ? 'last worked here' : null].filter((part) => part !== null).join(', ') || null;
    const values: ChipValue[] = [...choice.places.map((one) => ({ value: one.id, label: one.name, note: note(one) })), ...choice.refused.map((one) => ({ value: one.id, label: one.name, note: null, disabled: one.reason }))];

    // A chosen environment the page no longer reaches still names the chip.
    if (!values.some((one) => one.value === place.id)) values.push({ value: place.id, label: place.name, note: null, disabled: 'Not reached now' });
    // A chosen environment that can no longer take the ticket keeps the chip open, so another can be chosen.
    const fixed =
      choice.places.length > 1 || gone(item, row) !== null ? undefined : choice.only !== null ? `Starts in ${place.name} only: ${choice.only}.` : `Starts in ${place.name} only: ${choice.refused.map((one) => `${one.name}: ${one.reason}`).join('; ')}.`;

    return (
      <ChoiceChip
        name="Environment"
        icon="vm"
        action="start-environment"
        values={values}
        chosen={place.id}
        frozen={frozen}
        {...(fixed === undefined ? {} : { fixed })}
        onChoose={(value) => {
          choose(item, { environment: value === choice.default.id ? null : (choice.places.find((one) => one.id === value) ?? null) });
          askLists();
        }}
      />
    );
  }

  /**
   * The Harness and model chip before the start: selector B across the harnesses of the environment the start goes to. In another environment the
   * inherited value stays unresolved, since that environment's playbook settings decide it; one that does not name `start-choice` keeps it read-only.
   */
  const modelChip = (item: string, row: ListRow, frozen: boolean): ComponentProps<typeof ModelPicker> => {
    const machine = elsewhere(item, row);
    const lists = listedFor(item, row);
    const harnesses = pickerHarnesses(lists);

    if (machine !== null && !takesModel(item, row)) {
      // A choice kept from another environment shows, so the operator sees what the note's Reset clears.
      return { harnesses, value: choicesOf(item).model, inherited: { label: "Playbook's default", choice: {} }, variant: 'chip', speeds: true, readOnly: `${machine} needs a newer Volant Code to choose a model.`, onChange: () => undefined };
    }

    const name = playbookOf(item, row);
    // Unresolved in another environment, the chip reads "Playbook's default"; its list's first line says whose.
    const inherited = machine === null ? inheritedOf(item, row, lists) : { label: "Playbook's default", choice: {} };
    const source = machine === null ? (inherited?.label ?? "The playbook's default") : name === null ? `The playbook ${machine}'s triage chooses` : `${name}'s default in ${machine}`;
    const value = choicesOf(item).model;

    return {
      harnesses,
      value,
      inherited: inherited ?? { label: "Playbook's default", choice: {} },
      defaults: lists?.defaults ?? {},
      variant: 'chip',
      speeds: true,
      disabled: frozen || !connection.connected(),
      recent: { choices: recent, environment: machine === null ? environment() : placeOf(item, row)!.id },
      note: empty(value) ? (
        <span>{source}</span>
      ) : (
        <>
          <span>Your choice</span>
          <button type="button" class="mp-link" data-action="start-model-reset" onClick={() => choose(item, { model: {} })}>
            Reset
          </button>
        </>
      ),
      onChange: (next) => choose(item, { model: next }),
    };
  };

  function StartChips({ shown }: { shown: ShownDraft }) {
    const row = rowOf(shown.target.item);
    const frozen = shown.phase !== 'editing';

    if (row === null) return null;

    return (
      <>
        <EnvironmentChip item={shown.target.item} row={row} frozen={frozen} />
        {adhoc(row) ? null : <PlaybookChip item={shown.target.item} row={row} frozen={frozen} />}
        <ModelPicker {...modelChip(shown.target.item, row, frozen)} />
      </>
    );
  }

  /** The note above the composer while the draft shows: a problem or a pending fact, then the playbook's prompt strip. */
  function StartNote({ shown, controls }: { shown: ShownDraft; controls: DraftControls }) {
    const item = shown.target.item;
    const row = rowOf(item);
    const state = slice.get();
    const pending =
      shown.phase === 'sending'
        ? 'Starting…'
        : shown.phase === 'unknown'
          ? (shown.error ?? 'The start was sent with no answer, so it may have started.')
          : (shown.error ?? (row === null ? null : (problem(item, null) ?? harnessNote(item, row)?.text ?? null)));
    const listing = row !== null && takesModel(item, row) && listedFor(item, row) === null;
    const failed = listing ? listError(item, row) : null;
    const machine = elsewhere(item, row);
    // While the harness list is read, the note says so with a spinner; a failed read offers Retry.
    const reading = shown.phase === 'editing' && listing && failed === null;
    const note = shown.phase === 'editing' && listing ? (failed ?? `Reading ${machine === null ? 'the' : `${machine}'s`} harnesses…`) : pending;
    const spins = shown.phase === 'sending' || reading;

    return (
      <>
        {note === null ? null : (
          <div class="session-note start-note" role="status">
            <span class={`codicon codicon-${spins ? 'loading codicon-modifier-spin' : 'warning'} state-icon tone-${spins ? 'muted' : 'attention'}`} aria-hidden="true"></span>
            <span class="session-note-text">{note}</span>
            {shown.phase === 'unknown' ? (
              <button type="button" class="session-resume" data-action="start-cancel" onClick={controls.cancel}>
                Cancel
              </button>
            ) : null}
            {shown.phase === 'editing' && row !== null && gone(item, row) !== null ? (
              <button type="button" class="session-resume primary" data-action="start-environment-reset" onClick={() => choose(item, { environment: null })}>
                Reset
              </button>
            ) : null}
            {shown.phase === 'editing' && failed !== null ? (
              <button type="button" class="session-resume primary" data-action="start-lists-retry" onClick={() => askLists(true)}>
                Retry
              </button>
            ) : null}
            {shown.phase === 'editing' && machine !== null && note === MODEL_REFUSED(machine) ? (
              <button type="button" class="session-resume primary" data-action="start-model-reset" onClick={() => choose(item, { model: {} })}>
                Reset
              </button>
            ) : null}
          </div>
        )}
        {row === null || adhoc(row) ? null : <PromptStrip item={item} row={row} state={state} shown={shown} controls={controls} />}
      </>
    );
  }

  /** The prompt the playbook sends, above the box: one line, or the whole prompt with Edit prompt; or the edited prompt's way back. */
  function PromptStrip({ item, row, state, shown, controls }: { item: string; row: ListRow; state: StartDraftState; shown: ShownDraft; controls: DraftControls }) {
    const machine = elsewhere(item, row);
    const name = playbookOf(item, row);
    const frozen = shown.phase !== 'editing';

    if (state.edited !== null) {
      return (
        <div class="start-strip edited" data-strip="edited">
          <span class="codicon codicon-edit" aria-hidden="true"></span>
          <span class="start-strip-text">You are editing this start's prompt. It no longer follows {name ?? 'the playbook'}'s template.</span>
          <button
            type="button"
            class="mp-link"
            data-action="start-prompt-restore"
            disabled={frozen}
            onClick={() => {
              const guidance = state.edited!.guidance;

              set({ edited: null, open: false });
              controls.setText(guidance);
            }}
          >
            Use the generated prompt
          </button>
        </div>
      );
    }

    if (machine !== null) {
      return (
        <div class="start-strip" data-strip="elsewhere">
          <span class="codicon codicon-info" aria-hidden="true"></span>
          <span class="start-strip-text">{name === null ? `Triage in ${machine} picks the playbook; its prompt shows here once chosen.` : `${machine} fills ${name}'s prompt when it starts the ticket.`}</span>
        </div>
      );
    }

    const read = state.read !== null && state.read.item === item && state.read.playbook === choicesOf(item).playbook ? state.read : null;
    const prompt = read?.answer?.prompt ?? null;
    const first = prompt === null ? (read?.error ?? 'Reading the prompt…') : (prompt.split('\n').find((line) => line.trim() !== '') ?? '');

    return (
      <div class={`start-strip${state.open ? ' open' : ''}`} data-strip="prompt">
        <button type="button" class="start-strip-head" aria-expanded={state.open} disabled={prompt === null} data-action="start-prompt-toggle" title={state.open ? 'Collapse' : 'Show the whole prompt'} onClick={() => set({ open: !state.open })}>
          <span class={`codicon codicon-chevron-${state.open ? 'down' : 'right'}`} aria-hidden="true"></span>
          <span class="start-strip-label">Prompt</span>
          <span class="start-strip-playbook">{name}</span>
          <span class="start-strip-first">{first}</span>
        </button>
        {state.open && prompt !== null ? (
          <>
            <pre class="start-strip-body">{prompt}</pre>
            <div class="start-strip-foot">
              <span class="start-strip-hint">What Start sends, your guidance after it.</span>
              <button
                type="button"
                class="mp-link"
                data-action="start-prompt-edit"
                disabled={frozen}
                onClick={() => {
                  const guidance = controls.text();

                  set({ edited: { guidance }, open: false });
                  controls.setText(guidance.trim() === '' ? prompt : `${prompt}\n\n${guidance}`);
                }}
              >
                Edit prompt
              </button>
            </div>
          </>
        ) : null}
      </div>
    );
  }

  return {
    get: slice.get,
    subscribe: slice.subscribe,
    /**
     * The kind of draft a work item's composer holds by itself: a start while its row offers Start or its start was sent with no answer; null for
     * the reply; undefined while its row is not known, which changes nothing.
     */
    base(item: string): 'start' | null | undefined {
      if (keptDraft({ item, kind: 'start' })?.sent === true) return 'start';

      const row = rowOf(item);

      if (row !== null && started.has(item) && !offersStart(row)) started.delete(item);

      return row === null ? undefined : offersStart(row) && !started.has(item) ? 'start' : null;
    },
    /**
     * Whether a work item's start draft differs from what a press of Start alone sends: text other than an ad-hoc work item's prompt, an edited
     * prompt, or a chip set; `adhocPrompt` is its row's.
     */
    changed(item: string, adhocPrompt: string | undefined): boolean {
      const kept = keptDraft({ item, kind: 'start' });

      return slice.get().choices.has(item) || kept?.fields['edited'] === true || (kept !== undefined && kept.text !== (adhocPrompt ?? '') && kept.text.trim() !== (adhocPrompt ?? '').trim());
    },
    /** Whether a start of `item` is on its way or waits for an answer, so no Start shows for it. */
    pending(item: string): boolean {
      const shown = drafts.get();

      return started.has(item) || (shown !== null && shown.target.kind === 'start' && shown.target.item === item && shown.phase !== 'editing') || keptDraft({ item, kind: 'start' })?.sent === true;
    },
    /** The Agent tab's line for the shown work item before its start: what Start runs, and how to add guidance. */
    summary(item: string): string | null {
      const row = rowOf(item);

      if (row === null || !offersStart(row)) return null;

      const machine = elsewhere(item, row);
      const name = playbookOf(item, row);

      if (machine !== null) {
        return `Not started. Start runs ${name === null ? `it in ${machine}, whose triage chooses the playbook` : `${name} in ${machine}`}. Add guidance below, or press Start.`;
      }

      const lists = listedFor(item, row);
      const inherited = inheritedOf(item, row, lists);
      const harnesses = pickerHarnesses(lists);
      const runs = inherited === null ? null : choiceText(effective(choicesOf(item).model, inherited, undefined, lists?.defaults ?? {}), harnesses);
      const model = runs === null ? '' : ` with ${[runs.model, runs.levels].filter((one) => one !== '').join(' · ')}${runs.harness === undefined ? '' : ` in ${runs.harness.mark.label}`}`;

      return adhoc(row) ? `Not started. Start runs its prompt${model}. Review it below, or press Start.` : `Not started. Start runs ${name ?? 'its playbook'}${model}. Add guidance below, or press Start.`;
    },
    /** The machine a start of a work item goes to when that is not its row's own environment, for Start's label; null for the row's own. */
    machine: (item: string, row: ListRow): string | null => elsewhere(item, row),
    /** Reads what the shown draft needs again, as after a reconnect; `listsOnly` for a change of the selected row, which can move the start to another environment. */
    follow(listsOnly = false): void {
      if (slice.get().shown !== null) {
        if (!listsOnly) ask();
        askLists();
      }
    },
  };
}

export type StartDraftFeature = ReturnType<typeof startDraft>;
