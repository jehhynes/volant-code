// The session's model chip in the composer's toolbar: the Model and harness selector over every harness the page lists, with the permission
// modes of the harness its rail shows. A pick only chooses: the choice waits in the chip, tinted, until Send does it (operator decision
// 2026-12-18), and the composer's line above the box says what Send will do, with Undo. A change the session takes in place goes with the next
// message, as one Send operation (`SEND`'s `choice`); one it takes only by restarting goes with Send also from an empty box (`APPLY_CHOICE`);
// one in another harness is a handoff, the message its note. Its lists come from `HARNESS_LIST`, read once for each connection that shows a
// session with a model and again each time the list opens, and another harness's fit, starting permission mode and the sessions a handoff stops
// from `handoff-preview`. The `modelChip` slice holds the lists read, the Send operation until it settles, the last refusal, the preview and the
// waiting choice; only this module writes it.
import type { ComponentChildren, ComponentProps } from 'preact';
import type { BackgroundCounts, SessionView } from '@volant/shared/routes/sessionRoutes';
import type { ModelPreference, ModelRef, SessionChoice, ShownModel, SwitchFields, SwitchRequest } from '@volant/shared/models';
import { inTurn, TURN_LOCK } from '@volant/domain/harnesses/models';
import { HANDOFF, HANDOFF_PREVIEW } from '@volant/shared/routes/handoffRoutes';
import type { Handoff, HandoffPreview, HandoffStop } from '@volant/shared/routes/handoffRoutes';
import { HARNESS_LIST, ITEM_SESSION_STOP_MS } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessDescriptor, HarnessList } from '@volant/shared/routes/newSessionRoutes';
import { APPLY_CHOICE } from '@volant/shared/routes/sessionInputRoutes';
import type { Restart } from '@volant/shared/routes/sessionInputRoutes';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { transient } from '../connection/request.js';
import type { Answer } from '../connection/request.js';
import { REFUSAL } from '@volant/shared/routes/route';
import type { PageKey } from '../connection/environment.js';
import type { ModelPicker, PermissionSection } from '../models/modelPicker.js';
import { choiceText, effortLabel, modelOf, shownChoice } from '../models/pickerRows.js';
import type { PickerHarness } from '../models/pickerRows.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Attached } from './attachments.js';
import type { Store } from '../shell/store.js';
import type { ComposerServer } from './composerServer.js';
import { SEND_RETRY_MS } from './messageSends.js';
import { permissionLabel, sessionPermission, targetPermission } from './permissionMode.js';
import type { SessionSlice } from './sessionSlice.js';

export { TURN_LOCK };

/**
 * The choice waiting in the chip for the session shown until Send does it: one harness's model, effort, speed and permission mode, the
 * harness the operator last picked in. Nothing waits where it equals what runs.
 */
interface Waiting {
  readonly sessionId: string;
  readonly launch: string | null;
  readonly harness: string;
  /** The model, effort and speed in `harness`, as the list shows them. */
  readonly next: Readonly<ModelPreference>;
  /** The listed model ID in another harness, which the handoff names; null in the session's own. */
  readonly model: string | null;
  /** The permission mode picked in `harness`; null for the one that runs, or the one a handoff there starts in. */
  readonly mode: string | null;
}

/**
 * A Send with the waiting choice, kept whole as it went until it settles, so one whose answer was lost goes again as itself, never as a new
 * operation built from the box or the session as they stand.
 */
export interface ChoiceSend {
  readonly sessionId: string;
  readonly launch: string | null;
  /** Types the message with the choice; restarts the session on it from an empty box; or hands off, the message its note. */
  readonly kind: 'message' | 'restart' | 'handoff';
  /** The choice in the session's own harness, as `SEND` or `APPLY_CHOICE` sends it; null for a handoff. */
  readonly choice: Readonly<SessionChoice> | null;
  /** What the composer's line said the stop ends, which the server needs agreed. */
  readonly consent: Readonly<Restart>;
  /** A handoff's request but its scope generation; null for a message or restart. */
  readonly handoff: Readonly<Omit<Handoff, 'scopeGen'>> | null;
  /** The operation ID `SEND`, `APPLY_CHOICE` or `HANDOFF` takes, made as Send plans it and the same for each try of it. */
  readonly opId: string;
  /** The work item whose box it went from. */
  readonly from: string | null;
  /** The message as sent, its files' mentions after the text; the box's text; and its files, which a refusal gives back. */
  readonly text: string;
  readonly typed: string;
  readonly attached: readonly Attached[];
  readonly command: boolean;
  readonly dictated: boolean;
  /** `box`: the composer's box went; `words`: dictated words sent alone on a hold's release, which never were in the box. */
  readonly owns: 'box' | 'words';
}

/** What a Send with a choice came to: done, refused for good, or no answer, when it goes again as itself. */
export type ChoiceOutcome = { readonly done: true } | { readonly refused: string } | { readonly lost: string };

/**
 * A Send with a choice until it settles: on its way, its message open in the session's queue, with no answer (`lost`), or refused, which Retry
 * sends again.
 */
interface Operation {
  readonly send: ChoiceSend;
  readonly state: 'sending' | 'open' | 'lost' | 'refused';
  readonly messageId: string | null;
  readonly error: string | null;
}

export interface ModelChipState {
  /** The harness lists read for a connection's page key; null before the first read; `answer` null while one is on its way. */
  readonly lists: { readonly key: PageKey | null; readonly answer: Listed | null } | null;
  /** Each session's Send with a choice that has not settled. */
  readonly ops: Readonly<Record<string, Operation>>;
  /** The handoff preview asked for a session at `read` (what the page showed of it): its answer, or why none came; neither while it is on its way. */
  readonly preview: { readonly sessionId: string; readonly read: string; readonly answer: HandoffPreview | null; readonly error: string | null } | null;
  readonly waiting: Waiting | null;
}

/** What the chip keeps of the harness lists: the harnesses' marks, their model lists and defaults, their statuses and warnings. */
interface Listed {
  readonly harnesses: ReadonlyArray<Readonly<HarnessDescriptor>>;
  readonly lists: Readonly<NonNullable<HarnessList['lists']>>;
  readonly defaults: Readonly<NonNullable<HarnessList['defaults']>>;
  readonly statuses: Readonly<NonNullable<HarnessList['statuses']>>;
  readonly warnings: Readonly<NonNullable<HarnessList['warnings']>>;
  /** Whether the selector offers the effort levels above High (`ui.extremeEffort`). */
  readonly extremeEffort: boolean;
}

type Shown = NonNullable<ReturnType<SessionSlice['session']>>;

/** The composer's line above the box while a choice waits for Send: its codicon, its words, Send's name and Undo. */
export interface Ahead {
  readonly icon: string;
  readonly text: ComponentChildren;
  /** Whether Send does the choice from an empty box too: a handoff, a restart, or a Send that goes again; false for one that goes with the next message. */
  readonly performs: boolean;
  /** Whether Send cannot go yet, as a handoff before its preview answered, which the line says. */
  readonly blocked: boolean;
  /** Send's name with a message in the box, and with none; null keeps Send's own. */
  readonly label: string | null;
  readonly empty: string | null;
  undo(): void;
}

/** What the box holds as Send takes it, which a Send with a choice keeps. */
export interface Boxed {
  readonly from: string | null;
  readonly text: string;
  readonly typed: string;
  readonly attached: readonly Attached[];
  readonly command: boolean;
  readonly dictated: boolean;
  readonly owns: 'box' | 'words';
}

/**
 * Whether a failed answer leaves the operation unsettled: no answer, or a refusal for a page key or scope generation the page has not caught up
 * with, which the server gives before it reads the operation ID (`MessageSends`'s rule).
 */
const lostAnswer = (answer: Answer): boolean => transient(answer.failure) || (answer.status === 409 && answer.body['code'] === REFUSAL.scopeChanged);

/** Whether the session is in a turn, which no choice reaches (`inTurn`, the server's rule). */
const turnRuns = (shown: Shown): boolean => inTurn(shown.state, shown.background !== null);

/** The chip's text for a session whose model its harness has not reported. */
const NOT_REPORTED = 'Model not reported yet';
/** Why a slash command does not go while a change waits in the chip: it cannot carry it, and the turn it starts would drop it. */
export const COMMAND_WAITS = 'A slash command cannot carry the change waiting in the model chip. Send a message with it, or Undo it, first.';
/** Why picks wait while a Send with a choice is on its way, or got no answer. */
const ON_ITS_WAY = 'Your change is on its way with Send.';
const NO_ANSWER = 'Your last Send got no answer, so it may have gone. Send tries it again as it went, never twice.';
/** The line while a refused handoff waits for its preview to be read again. */
const REREADING = 'Reading the conversation again for the handoff…';

const EMPTY: ModelChipState = { lists: null, ops: {}, preview: null, waiting: null };

/** The model a session runs: its ID, so a newer list never renames it, else the reference it recorded; none where an older build's session names none. */
const runningRef = (view: NonNullable<SessionView['model']>): ModelRef | undefined => (view.model === null ? (view.requested ?? undefined) : { id: view.model });

/** The selector's value for what the session runs: a null effort or speed is none, so absent. */
export function chipValue(view: NonNullable<SessionView['model']>, harness: string): ModelPreference {
  const model = runningRef(view);

  return { harness, ...(model === undefined ? {} : { model }), ...(view.effort === null ? {} : { effort: view.effort }), ...(view.speed === null ? {} : { speed: view.speed }) };
}

/** The ID a reference names in `models`, as a family resolves to its newest; the reference itself where the list names none. */
const idOf = (ref: ModelRef | undefined, models: readonly ShownModel[]): string | null => (ref === undefined ? null : (modelOf(ref, models)?.id ?? ('id' in ref ? ref.id : JSON.stringify(ref))));

/** What a pick changes from `value`: each field that differs, a model by the ID it resolves to in `models`, a cleared effort or speed as null. */
export function switchOf(value: ModelPreference, next: ModelPreference, models: readonly ShownModel[] = []): SwitchRequest | null {
  const to: SwitchRequest = {
    ...(next.model === undefined || idOf(next.model, models) === idOf(value.model, models) ? {} : { model: next.model }),
    ...(next.effort === value.effort ? {} : { effort: next.effort ?? null }),
    ...(next.speed === value.speed ? {} : { speed: next.speed ?? null }),
  };

  return Object.keys(to).length === 0 ? null : to;
}

/** Whether a switch stops the session and resumes it: one of its model where a model switch restarts, or of its effort where that restarts too. */
function switchRestarts(switches: SwitchFields | null | undefined, to: SwitchRequest): boolean {
  return switches?.restarts === true && (to.model !== undefined || (switches.effortRestarts === true && to.effort !== undefined));
}

/** What stopping the session ends besides it, which Send agrees to: the background work it runs; nothing for one ended or idle. */
function consentOf(shown: Shown): Restart {
  return shown.state !== 'ended' && shown.background !== null ? { endsBackgroundWork: true } : {};
}

/** The composer line's sentence on the background work a stop ends, such as " This ends its background work (1 shell)."; empty with none. */
function endsWork(shown: Shown): string {
  return shown.state !== 'ended' && shown.background !== null ? ` This ends its background work (${workWords(shown.background)}).` : '';
}

/** A permission mode as the line names it, such as "Auto permissions" or "Bypass permissions". */
function modeWords(mode: string): string {
  const label = permissionLabel(mode);

  return /permissions$/i.test(label) ? label : `${label} permissions`;
}

/** Background work as the line names it, such as "1 shell" or "2 agents, 1 shell". */
function workWords(counts: BackgroundCounts): string {
  const kinds = [['agents', 'agent'], ['shells', 'shell'], ['other', 'task']] as const;
  const parts = kinds.filter(([key]) => counts[key] > 0).map(([key, word]) => `${counts[key]} ${word}${counts[key] === 1 ? '' : 's'}`);

  return parts.length === 0 ? 'background tasks' : parts.join(', ');
}

/** The other sessions a handoff stops, as the line names them, each with the background work it ends: "fix-tests (1 shell), lint". */
function stopWords(stops: readonly HandoffStop[]): string {
  return stops.map((one) => (one.background === null ? one.name : `${one.name} (${workWords(one.background)})`)).join(', ');
}

/** What the page shows of the session, as a key that changes with each message, reply, state or mode, so a preview read before it is read again. */
function readOf(shown: Shown, items: ReturnType<SessionSlice['items']>): string {
  const last = items.at(-1);

  return JSON.stringify([shown.launch, shown.state, shown.background, shown.permissionMode?.current ?? null, items.length, last?.id ?? null, last?.type === 'message' ? last.delivery : null]);
}

/** Adds the `modelChip` slice to the store. It reads the session shown, its scope, its conversation and the page key. */
export function modelChip(
  store: Store,
  server: Pick<ComposerServer, 'callRoute' | 'callRetrying' | 'newOp'>,
  session: Pick<SessionSlice, 'scope' | 'session' | 'items'>,
  connection: Pick<ConnectionSlice, 'connected' | 'key'>,
  selection: Pick<SelectionSlice, 'choice' | 'latest' | 'followCurrent' | 'wanted'>,
  keyOf: (workItemId: number) => string,
  registered: () => readonly HarnessDescriptor[] = () => [],
  /** A message's operation ID: the one kept for the same send whose answer was lost, else a new one (`MessageSends.opIdOf`). */
  messageOp: (from: string | null, target: { sessionId: string; launch: string | null }, text: string, command: boolean, choice: SessionChoice, consent: Restart) => string = () => server.newOp(),
) {
  const slice = store.own<'modelChip', ModelChipState>('modelChip', EMPTY);
  const set = (change: Partial<ModelChipState>): void => slice.set({ ...slice.get(), ...change });
  const failed = (answer: { failed: { body: Record<string, unknown> } }, otherwise: string): string => String(answer.failed.body['error'] ?? otherwise);
  /** Each preview and list read asked, so an answer to one asked before another, or before a reset, is dropped. */
  let previews = 0;
  let reads = 0;
  /** What Retry on the chip does: the composer's Send of the operation that did not settle. */
  let retry: () => void = () => {};
  /** The choice waiting for the session shown; null for none, or one for another session or launch. */
  const waitingFor = (shown: Shown | null): Waiting | null => {
    const waiting = slice.get().waiting;

    return waiting !== null && shown !== null && waiting.sessionId === shown.id && waiting.launch === shown.launch ? waiting : null;
  };
  /** The Send with a choice of the session shown that has not settled; null with none. */
  const opFor = (shown: Shown): Operation | null => slice.get().ops[shown.id] ?? null;
  /** Sets or, with null, drops a session's operation. */
  const putOp = (sessionId: string, op: Operation | null): void => {
    const { [sessionId]: _old, ...rest } = slice.get().ops;

    set({ ops: op === null ? rest : { ...rest, [sessionId]: op } });
  };
  /**
   * The operation of the session shown that Send, Retry and the composer's line send again, one rule for each: one with no answer or refused,
   * while no turn runs and the page is connected; null otherwise.
   */
  const recovery = (shown: Shown): Operation | null => {
    const op = opFor(shown);

    return op !== null && (op.state === 'lost' || op.state === 'refused') && !turnRuns(shown) && connection.connected() ? op : null;
  };
  /** Settles an open operation by what the session shows of its message: delivered or uncertain, it is done; given back, refused. */
  const reconcile = (shown: Shown | null): void => {
    const op = shown === null ? null : opFor(shown);

    if (shown === null || op?.state !== 'open') return;

    const message = session.items().find((one) => one.type === 'message' && one.id === op.messageId);

    if (message?.type !== 'message' || message.delivery === 'open') return;
    if (message.delivery === 'not-sent' || message.delivery === 'refused') putOp(shown.id, { ...op, state: 'refused', error: message.error ?? 'Your message was not sent.' });
    else putOp(shown.id, null);
  };
  /**
   * The fields of `choice` the session still does not run, as a Retry after a refusal sends them: what a step applied before a later one failed
   * stays applied.
   */
  const remaining = (shown: Shown, choice: Readonly<SessionChoice>): SessionChoice => {
    const runs = runsOf(shown);
    const models = ownModels(shown);

    return {
      ...(choice.model === undefined || (runs !== null && idOf(choice.model, models) === idOf(runs.model, models)) ? {} : { model: choice.model }),
      ...(choice.effort === undefined || (choice.effort ?? undefined) === runs?.effort ? {} : { effort: choice.effort }),
      ...(choice.speed === undefined || (choice.speed ?? undefined) === runs?.speed ? {} : { speed: choice.speed }),
      ...(choice.permissionMode === undefined || choice.permissionMode === (shown.permissionMode?.current ?? null) ? {} : { permissionMode: choice.permissionMode }),
    };
  };
  /** The harness lists read for the page key shown; null before they are. */
  const listed = (): Listed | null => {
    const lists = slice.get().lists;

    return lists !== null && lists.key === connection.key() ? lists.answer : null;
  };
  /** Reads the harness lists for the page key; an answer to an earlier read, or one for another page key, is dropped. */
  const readLists = (): void => {
    const key = connection.key();
    const read = ++reads;
    const kept = slice.get().lists;

    // The lists read before stay shown until the new ones come.
    if (kept === null || kept.key !== key) set({ lists: { key, answer: null } });
    void server.callRoute(HARNESS_LIST, {}).then((answer) => {
      if (read !== reads || connection.key() !== key) return;
      // A failed read is made again at the next follow; lists read before for the page key stay shown.
      if (!('value' in answer)) {
        if (slice.get().lists?.answer === null) set({ lists: null });
        return;
      }
      const fresh: Listed = { harnesses: answer.value.harnesses, lists: answer.value.lists ?? {}, defaults: answer.value.defaults ?? {}, statuses: answer.value.statuses ?? {}, warnings: answer.value.warnings ?? {}, extremeEffort: answer.value.extremeEffort === true };
      const changed = slice.get().lists?.answer != null && JSON.stringify(slice.get().lists!.answer) !== JSON.stringify(fresh);
      const { waiting } = slice.get();
      const shown = session.session();

      // Changed lists: a choice waiting for a harness no longer listed goes, and a waiting handoff reads its preview again, as what each
      // target takes may have changed.
      set({ lists: { key, answer: fresh }, ...(waiting !== null && waiting.harness !== shown?.harness && !fresh.harnesses.some((one) => one.id === waiting.harness) ? { waiting: null } : {}) });

      const handing = shown === null ? null : waitingFor(shown);

      if (changed && shown !== null && handing !== null && handing.harness !== shown.harness) {
        set({ preview: null });
        preview(shown);
      }
    });
  };
  /** A harness's mark: as the list names it, else as registered; the list names only the harnesses a start may use now. */
  const mark = (id: string): Readonly<HarnessDescriptor> => listed()?.harnesses.find((one) => one.id === id) ?? registered().find((one) => one.id === id) ?? { id, label: id, icon: '' };
  /** The models the session's own harness lists. */
  const ownModels = (shown: Shown): readonly ShownModel[] => listed()?.lists[shown.harness ?? '']?.models ?? [];
  /** The permission mode another harness starts in for a handoff with none picked: the session's where it lists it, else its Settings mode. */
  const carriedMode = (shown: Shown, harness: string): string | null => {
    const modes = mark(harness).permissions?.modes ?? [];

    return [shown.permissionMode?.current ?? undefined, mark(harness).permissions?.default].find((one): one is string => one !== undefined && modes.includes(one)) ?? null;
  };
  /** What the session runs in its own harness. */
  const runsOf = (shown: Shown): ModelPreference | null => (shown.model === undefined || shown.harness === undefined ? null : chipValue(shown.model, shown.harness));
  /** Why the session's own harness takes no pick: an ended session that cannot resume; null while it takes one. */
  const stuckOf = (shown: Shown): string | null => (shown.state === 'ended' && session.scope()?.earlier !== true ? (shown.model?.readOnly ?? null) : null);
  /** A waiting choice in the session's own harness: the switch it makes and the permission mode it changes to, each null where it changes none. */
  const ownChange = (shown: Shown, waiting: Waiting): { to: SwitchRequest | null; mode: string | null } => {
    const runs = runsOf(shown);
    const to = runs === null ? null : switchOf(runs, waiting.next, ownModels(shown));
    const mode = waiting.mode !== null && waiting.mode !== (shown.permissionMode?.current ?? null) ? waiting.mode : null;

    return { to, mode };
  };
  /** The waiting choice that differs from what runs; null where nothing waits. */
  const differs = (shown: Shown): Waiting | null => {
    const waiting = waitingFor(shown);

    if (waiting === null || waiting.harness !== shown.harness) return waiting;

    const { to, mode } = ownChange(shown, waiting);

    return to === null && mode === null ? null : waiting;
  };
  /** Whether the session takes the waiting choice in its own harness only by restarting: any field it cannot change in place. */
  const restarts = (shown: Shown, waiting: Waiting): boolean => {
    if (shown.state === 'ended') return false;

    const { to, mode } = ownChange(shown, waiting);
    const modes = shown.permissionMode;

    return (to !== null && switchRestarts(shown.model?.switches, to)) || (mode !== null && (modes?.restart === true || modes?.restarts?.includes(mode) === true));
  };
  /** Makes `harness` the waiting choice's, with `change` over it; a choice equal to what runs waits as nothing. */
  const choose = (shown: Shown, harness: string, change: Partial<Pick<Waiting, 'next' | 'model' | 'mode'>>): void => {
    const before = waitingFor(shown);
    const kept = before !== null && before.harness === harness ? before : null;
    const runs = runsOf(shown);
    const start = harness === shown.harness ? { next: runs ?? { harness }, model: null, mode: null } : { next: resolvedIn(harness), model: null, mode: null };
    const waiting: Waiting = { sessionId: shown.id, launch: shown.launch, harness, ...start, ...kept, ...change };

    const same = harness === shown.harness && ((change) => change.to === null && change.mode === null)(ownChange(shown, waiting));

    // A pick replaces a refused Send's choice: Send then plans it anew.
    if (opFor(shown)?.state === 'refused') putOp(shown.id, null);
    set({ waiting: same ? null : waiting });
  };
  /** Another harness's choice before any pick there: its Settings choice, as a handoff would start it. */
  const resolvedIn = (harness: string): ModelPreference => {
    const lists = listed();

    return shownChoice({ ...(lists?.defaults[harness] ?? {}), harness }, lists?.lists[harness] ?? null);
  };
  /** Asks the handoff preview for the session shown, again once what the page shows of it changed, or after one failed; a later ask drops an earlier one's answer. */
  const preview = (shown: Shown): void => {
    const scope = session.scope();
    const read = readOf(shown, session.items());
    const asked = slice.get().preview;

    if (scope === null || (asked?.sessionId === shown.id && asked.read === read && asked.error === null)) return;

    const generation = ++previews;

    set({ preview: { sessionId: shown.id, read, answer: null, error: null } });
    void server.callRoute(HANDOFF_PREVIEW, { scopeGen: scope.scopeGen }).then((answer) => {
      if (generation !== previews) return;
      set({ preview: { sessionId: shown.id, read, answer: 'value' in answer ? answer.value : null, error: 'value' in answer ? null : failed(answer, 'The conversation could not be read.') } });
    });
  };
  /** The preview a handoff from the session shown goes by: answered, and for what the page shows now; null before it is. */
  const currentPreview = (shown: Shown): HandoffPreview | null => {
    const asked = slice.get().preview;

    return asked?.sessionId === shown.id && asked.read === readOf(shown, session.items()) ? asked.answer : null;
  };
  /** Why each model of another harness cannot take the conversation, from the preview: too large for its window, or not offered. */
  const refusals = (shown: Shown, harness: string, list: PickerHarness['list']): Readonly<Record<string, string>> | undefined => {
    const asked = slice.get().preview;

    if (asked?.sessionId !== shown.id || list === null || (asked.answer === null && asked.error === null)) return undefined;

    return Object.fromEntries(
      list.models.flatMap((model) => {
        const target = asked.answer?.targets.find((one) => one.harness === harness && one.model === model.id);
        const why = asked.error ?? (target === undefined ? `${model.label} cannot take this conversation here.` : target.fits ? null : target.text);

        return why === null ? [] : [[model.id, why]];
      }),
    );
  };
  /** The model a handoff names: the one picked, else the one its harness's list starts with, as the selector checks it. */
  const targetModel = (waiting: Waiting): string | null => {
    const models = listed()?.lists[waiting.harness]?.models ?? [];

    return modelOf(waiting.next.model, models)?.id ?? waiting.model ?? models.find((one) => one.isDefault)?.id ?? null;
  };
  /** Why the waiting handoff cannot go now, as the line says it; null once it can: a harness not Ready, a model the preview refuses, or no preview yet. */
  const handoffBlocked = (shown: Shown, waiting: Waiting): string | null => {
    const label = mark(waiting.harness).label;
    const status = listed()?.statuses[waiting.harness];

    if (status !== undefined && status !== 'ready') return listed()?.warnings[waiting.harness] ?? `${label} is not ready.`;

    const asked = slice.get().preview;

    if (asked?.sessionId === shown.id && asked.error !== null) return `${asked.error} Open the model chip to read it again.`;

    const answer = currentPreview(shown);

    if (answer === null) return `Reading what a handoff to ${label} carries…`;

    const model = targetModel(waiting);
    const target = answer.targets.find((one) => one.harness === waiting.harness && one.model === model);

    return model === null ? 'Choose a model to continue in.' : target === undefined ? `${label} cannot take this conversation here.` : target.fits ? null : target.text;
  };
  /** Another harness's permission rows for a handoff: the mode picked there, else the one it starts in. */
  const targetSection = (shown: Shown, harness: string): PermissionSection | undefined => {
    const waiting = waitingFor(shown);
    const picked = waiting?.harness === harness ? (waiting.mode ?? undefined) : undefined;

    return targetPermission(mark(harness), [picked, carriedMode(shown, harness) ?? undefined], (mode) => choose(shown, harness, { mode }));
  };
  /** What the waiting choice changes, as the composer's line names it, such as "Sonnet 5.5 at High effort and Auto permissions". */
  const words = (shown: Shown, waiting: Waiting): string => {
    const own = shown.harness!;
    const { to, mode } = ownChange(shown, waiting);
    const harnesses = [{ id: own, mark: mark(own), list: listed()?.lists[own] ?? null }];
    const model = to?.model === undefined ? null : choiceText({ harness: own, model: to.model }, harnesses).model;
    const effort = to?.effort == null ? null : `${effortLabel(to.effort)} effort`;
    const speed = to?.speed == null ? null : `${to.speed} speed`;

    return [[model, effort, speed].filter((one) => one !== null).join(' at '), mode === null ? '' : modeWords(mode)].filter((one) => one !== '').join(' and ');
  };
  /**
   * The waiting choice in the session's own harness as Send sends it: the fields that differ from what runs, a cleared effort or speed as null,
   * since a session takes no field it cannot change even at its value; null where none waits.
   */
  const choiceOf = (shown: Shown): SessionChoice | null => {
    const waiting = differs(shown);

    if (waiting === null || waiting.harness !== shown.harness) return null;

    const { to, mode } = ownChange(shown, waiting);

    return { ...to, ...(mode === null ? {} : { permissionMode: mode }) };
  };
  /** Hands the conversation to a new session as `send` names it, with its operation ID; the page then shows that session. */
  const handoff = async (send: ChoiceSend & { handoff: Omit<Handoff, 'scopeGen'> }): Promise<ChoiceOutcome> => {
    const workItemId = session.scope()?.workItemId;

    if (workItemId == null) return { refused: 'The work item is not shown.' };

    const item = keyOf(workItemId);
    const chosenBefore = selection.choice();
    // Each try names the work item it is for: one after the page moved to another goes with a scope generation the server refuses.
    const answer = await server.callRetrying(
      HANDOFF,
      () => {
        const id = session.scope()?.workItemId;

        return { scopeGen: id != null && keyOf(id) === item ? session.scope()!.scopeGen : -1, ...send.handoff };
      },
      ITEM_SESSION_STOP_MS + SEND_RETRY_MS,
    );

    if (!('value' in answer)) {
      // A refusal may come from a conversation that moved on: the preview is read again at once, which the next Send waits for.
      if (!lostAnswer(answer.failed)) {
        set({ preview: null });

        const shown = session.session();

        if (shown?.id === send.sessionId) preview(shown);
      }

      return lostAnswer(answer.failed) ? { lost: failed(answer, 'The server did not answer.') } : { refused: failed(answer, 'The conversation did not continue.') };
    }
    // The server shows the new session, unless the operator chose another session or work item while it was sent.
    if (selection.wanted() !== null && keyOf(selection.wanted()!) === item && selection.latest(chosenBefore)) selection.followCurrent();
    return { done: true };
  };
  /** Restarts the session on the choice `send` names, model, levels and permission mode in one restart, with its operation ID. */
  const restart = async (send: ChoiceSend): Promise<ChoiceOutcome> => {
    const answer = await server.callRetrying(APPLY_CHOICE, () => ({ scopeGen: session.scope()?.scopeGen ?? -1, opId: send.opId, sessionId: send.sessionId, launch: send.launch, choice: send.choice!, ...send.consent }), SEND_RETRY_MS);

    if ('value' in answer) return { done: true };
    return lostAnswer(answer.failed) ? { lost: failed(answer, 'The server did not answer.') } : { refused: failed(answer, 'The session did not restart.') };
  };

  return {
    subscribe: slice.subscribe,
    /**
     * Reads the harness lists once for the page key, when the session shown has a model to show; a waiting choice goes once a turn starts, the
     * session relaunches, or it equals what runs; a Send with a choice settles once its message leaves the session's queue.
     */
    follow(): void {
      const shown = session.session();
      const { waiting, lists } = slice.get();

      if (waiting !== null && (shown === null || waiting.sessionId !== shown.id || waiting.launch !== shown.launch || turnRuns(shown) || differs(shown) === null || (waiting.harness === shown.harness && stuckOf(shown) !== null))) set({ waiting: null });
      reconcile(shown);
      // A handoff waiting reads its preview again once what the page shows of the session changed, so it names what the page showed.
      const handing = shown === null ? null : waitingFor(shown);

      if (shown !== null && handing !== null && handing.harness !== shown.harness) preview(shown);
      if (shown?.model === undefined || !connection.connected() || (lists !== null && lists.key === connection.key())) return;
      readLists();
    },
    /** The chip for the session shown, null for one with no model to show. */
    chip(): ComponentProps<typeof ModelPicker> | null {
      const shown = session.session();
      const view = shown?.model;
      const own = shown?.harness;

      if (shown == null || view === undefined || own === undefined) return null;

      const answer = listed();
      // The session's own harness, then each other one the page lists, which a handoff continues in while it is Ready.
      // A child changes only within its own harness: a handoff would replace the work item's session.
      const child = shown.earlier === 'child';
      const others = child ? [] : (answer?.harnesses ?? []).filter((one) => one.id !== own);
      const earlier = session.scope()?.earlier === true && !child;
      // An ended session that cannot resume takes no pick in its harness, but still hands off to another.
      const stuck = stuckOf(shown);
      const ownList = answer?.lists[own] ?? null;
      const harnesses: PickerHarness[] = [
        { id: own, mark: mark(own), list: ownList, ...(stuck === null ? {} : { blocked: stuck }) },
        ...others.map((one): PickerHarness => {
          const list = answer!.lists[one.id] ?? null;
          const status = answer!.statuses[one.id];
          const why = status === undefined || status === 'ready' ? undefined : (answer!.warnings[one.id] ?? `${one.label} is not ready.`);
          const refuses = refusals(shown, one.id, list);

          return { id: one.id, mark: one, list, ...(why === undefined ? {} : { unavailable: why }), ...(refuses === undefined ? {} : { refuses }) };
        }),
      ];
      const op = opFor(shown);
      const turn = turnRuns(shown);
      const waiting = turn ? null : waitingFor(shown);
      const runs = chipValue(view, own);
      const running = runs.model === undefined ? null : choiceText(runs, harnesses).model;
      const again = recovery(shown);
      const refused = op?.state === 'lost' || op?.state === 'refused' ? op.error : null;
      const note =
        stuck !== null && refused === null ? (
          <span>{stuck} Pick another harness to continue there.</span>
        ) : refused !== null ? (
          <>
            <span class="codicon codicon-warning mp-warn" aria-hidden="true"></span>
            <span>{refused}</span>
            {/* Retry sends the operation again, never the box as it is now; not during a turn. */}
            {again === null ? null : (
              <button type="button" class="mp-link" onClick={() => retry()}>
                Retry
              </button>
            )}
          </>
        ) : null;
      const ownModes = sessionPermission(shown, waiting?.harness === own ? waiting.mode : null, (mode) => choose(shown, own, { mode }));
      const permission = [...(ownModes === undefined || stuck !== null ? [] : [ownModes]), ...others.flatMap((one) => targetSection(shown, one.id) ?? [])];
      // Each other harness shows the choice a handoff there starts with until a pick there; the session's own, what runs.
      const bases = { ...Object.fromEntries(others.map((one) => [one.id, resolvedIn(one.id)])), [own]: runs };
      // An earlier session takes no change: a reply resumes it on its model, where it takes one.
      const label = shown.conversation !== 'full' ? (shown.reason ?? 'This session takes no reply.') : running === null ? 'A reply resumes this session.' : `A reply resumes this session on ${running}.`;

      return {
        harnesses,
        value: waiting?.next ?? runs,
        base: null,
        bases,
        variant: 'chip',
        extremeEffort: answer?.extremeEffort === true,
        disabled: !connection.connected(),
        ...(earlier ? { readOnly: label } : view.readOnly === null || stuck !== null ? {} : { readOnly: view.readOnly }),
        ...(earlier ? {} : turn ? { frozen: TURN_LOCK } : op?.state === 'lost' ? { frozen: NO_ANSWER } : op !== null && op.state !== 'refused' ? { frozen: ON_ITS_WAY } : {}),
        ...(running === null ? { unresolved: NOT_REPORTED } : {}),
        ...(refused === null ? {} : { warning: refused }),
        held: differs(shown) !== null && !turn,
        note,
        ...(permission.length === 0 ? {} : { permission }),
        // Each opening reads the lists again, as Settings may have changed them, and a preview that failed.
        onOpen: () => {
          if (connection.connected()) readLists();

          const handing = waitingFor(shown);

          if (slice.get().preview?.sessionId === shown.id || (handing !== null && handing.harness !== own)) preview(shown);
        },
        onTab: (harness) => harness !== own && preview(shown),
        onChange: (next) => {
          if ((op !== null && op.state !== 'refused') || turn) return;

          const harness = next.harness ?? own;

          if (harness === own && stuck !== null) return;

          // A level picked in a harness the choice was not in yet goes with the model that harness shows.
          const prior = waitingFor(shown)?.harness === harness ? waitingFor(shown)!.next : harness === own ? runs : resolvedIn(harness);
          const whole: ModelPreference = next.model === undefined ? { ...prior, ...next, harness } : { ...next, harness };

          if (harness !== own) {
            const list = answer?.lists[harness] ?? null;
            const model = modelOf(whole.model, list?.models ?? [])?.id ?? (whole.model !== undefined && 'id' in whole.model ? whole.model.id : null);

            // At the effort and speed the list showed, so no setting the chip does not show fills one in.
            choose(shown, harness, { next: shownChoice(whole, list), model });
            preview(shown);
            return;
          }

          // A ref names a model by ID or by family, so the model that runs, under any ref, is kept as the ref it runs by: a pick of the same
          // settings then changes nothing.
          choose(shown, own, { next: runs.model !== undefined && idOf(whole.model, ownList?.models ?? []) === idOf(runs.model, ownList?.models ?? []) ? { ...whole, model: runs.model } : whole });
        },
      };
    },
    /** The composer's line while a choice waits for Send, or a Send with one got no answer. */
    ahead(): Ahead | null {
      const shown = session.session();
      const own = shown?.harness;

      if (shown == null || own === undefined || (session.scope()?.earlier === true && shown.earlier !== 'child') || turnRuns(shown)) return null;

      const op = opFor(shown);
      const again = recovery(shown);
      const undo = (): void => {
        if (op === null || again !== null) {
          if (op !== null) putOp(shown.id, null);
          set({ waiting: null });
        }
      };

      if (again !== null) {
        // A refused handoff goes again with the preview read since, which Send waits for.
        const reading = again.state === 'refused' && again.send.kind === 'handoff' && currentPreview(shown)?.revision === undefined;
        const text = again.state === 'lost' ? NO_ANSWER : reading ? REREADING : <>{again.error} Send tries the change again with the message it carried.</>;

        return { icon: 'warning', text, performs: true, blocked: reading, label: 'Send again', empty: 'Send again', undo };
      }

      const waiting = differs(shown);

      if (waiting === null) return null;

      if (waiting.harness !== own) {
        const target = mark(waiting.harness).label;
        const blocked = handoffBlocked(shown, waiting);
        const stops = (currentPreview(shown)?.stops ?? []).filter((one) => one.sessionId !== shown.id);

        return {
          icon: 'arrow-swap',
          text:
            blocked !== null ? (
              blocked
            ) : (
              <>
                Sending continues in a new <b>{target}</b> session, with a summary of this one.{endsWork(shown)}
                {stops.length === 0 ? null : ` It also stops ${stopWords(stops)}.`}
              </>
            ),
          performs: true,
          blocked: blocked !== null,
          label: `Send in a new ${target} session`,
          empty: `Continue in a new ${target} session`,
          undo,
        };
      }

      const what = words(shown, waiting);

      if (shown.state === 'ended') {
        return { icon: 'history', text: <>Your reply resumes this session with <b>{what}</b>.</>, performs: false, blocked: false, label: null, empty: null, undo };
      }

      if (restarts(shown, waiting)) {
        return {
          icon: 'debug-restart',
          text: (
            <>
              Sending restarts this session with <b>{what}</b>.{endsWork(shown)}
            </>
          ),
          performs: true,
          blocked: false,
          label: 'Send and restart this session',
          empty: 'Restart this session',
          undo,
        };
      }

      return { icon: 'history', text: <>Your next message switches this session to <b>{what}</b>.</>, performs: false, blocked: false, label: null, empty: null, undo };
    },
    /**
     * What Send does with the waiting choice for `box`: a message that carries it, a restart from an empty box, or a handoff with the message as
     * its note, kept whole as it goes (`ChoiceSend`); why it cannot go, as a slash command; null where nothing waits, so Send sends the box alone.
     */
    plan(box: Boxed): ChoiceSend | { error: string } | null {
      const shown = session.session();
      const waiting = shown === null ? null : differs(shown);

      if (shown === null || waiting === null || turnRuns(shown) || (session.scope()?.earlier === true && shown.earlier !== 'child')) return null;
      if (!connection.connected() || (opFor(shown) !== null && opFor(shown)!.state !== 'refused')) return { error: 'A change is still on its way.' };

      const base = { sessionId: shown.id, launch: shown.launch, ...box };
      const note = box.text.trim();

      if (waiting.harness !== shown.harness) {
        const blocked = handoffBlocked(shown, waiting);

        if (blocked !== null) return { error: blocked };
        if (box.command) return { error: COMMAND_WAITS };

        const { harness, next } = waiting;
        const model = targetModel(waiting)!;
        const permissionMode = waiting.mode ?? carriedMode(shown, harness);
        const opId = server.newOp();

        return {
          ...base,
          kind: 'handoff',
          choice: null,
          consent: consentOf(shown),
          opId,
          handoff: {
            opId,
            harness,
            model,
            note: note === '' ? null : note,
            ...(next.effort === undefined ? {} : { effort: next.effort }),
            ...(next.speed === undefined ? {} : { speed: next.speed }),
            ...(permissionMode === null ? {} : { permissionMode }),
            revision: currentPreview(shown)!.revision!,
          },
        };
      }

      if (box.command) return { error: COMMAND_WAITS };

      const choice = choiceOf(shown)!;
      const kind = note === '' && box.attached.length === 0 && restarts(shown, waiting) ? 'restart' : 'message';

      const consent = consentOf(shown);
      const opId = kind === 'restart' ? server.newOp() : messageOp(box.from, { sessionId: shown.id, launch: shown.launch }, box.text, box.command, choice, consent);

      return { ...base, kind, choice, consent, opId, handoff: null };
    },
    /**
     * The operation Send sends instead of the box (`recovery`): one with no answer as it went; a refused one as a new operation with the part of
     * its choice that still does not run and the message it carried, or for a handoff the preview read since; null with none, or with nothing left
     * to change.
     */
    again(): ChoiceSend | { error: string } | null {
      const shown = session.session();
      const op = shown === null ? null : recovery(shown);

      if (shown === null || op === null) return null;
      if (op.state === 'lost') return op.send;

      const { send } = op;
      const consent = consentOf(shown);
      const target = { sessionId: shown.id, launch: shown.launch };

      if (send.kind === 'handoff') {
        const revision = currentPreview(shown)?.revision;

        const opId = server.newOp();

        return revision === undefined ? { error: REREADING } : { ...send, ...target, consent, opId, handoff: { ...send.handoff!, opId, revision } };
      }

      const choice = remaining(shown, send.choice!);

      if (Object.keys(choice).length === 0 && send.kind === 'restart') return null;

      const opId = send.kind === 'restart' ? server.newOp() : messageOp(send.from, target, send.text, send.command, choice, consent);

      return { ...send, ...target, choice, consent, opId };
    },
    /** Whether a Send with a choice for the session shown is on its way or open, so Send waits for it to settle. */
    busy(): boolean {
      const shown = session.session();
      const op = shown === null ? null : opFor(shown);

      return op?.state === 'sending' || op?.state === 'open';
    },
    /** A Send with a choice began: picks, Undo and Send wait until it settles. */
    begin(send: ChoiceSend): void {
      putOp(send.sessionId, { send, state: 'sending', messageId: null, error: null });
    },
    /** Restarts or hands off as `send` names it (`begin` first); a message goes through the composer's send instead. */
    perform(send: ChoiceSend): Promise<ChoiceOutcome> {
      return send.kind === 'handoff' ? handoff(send as ChoiceSend & { handoff: Omit<Handoff, 'scopeGen'> }) : restart(send);
    },
    /**
     * What the Send with a choice came to: a message taken stays open until it leaves the queue; a restart or handoff done drops the choice; a
     * refusal shows on the chip, the choice waiting still; no answer keeps the operation, which Send or Retry sends again as itself.
     */
    settle(send: ChoiceSend, outcome: ChoiceOutcome | { readonly taken: string }): void {
      if (slice.get().ops[send.sessionId]?.send !== send) return;

      if ('taken' in outcome) {
        putOp(send.sessionId, { send, state: 'open', messageId: outcome.taken, error: null });
        // The page may already show its message delivered, or given back, before the answer came.
        reconcile(session.session());
      } else if ('done' in outcome) {
        putOp(send.sessionId, null);
        set({ waiting: null });
      } else {
        putOp(send.sessionId, { send, state: 'refused' in outcome ? 'refused' : 'lost', messageId: null, error: 'refused' in outcome ? outcome.refused : outcome.lost });
      }
    },
    /** The composer gave a refused Send's dictated words back to an empty box: a Send of them again empties it. */
    returned(send: ChoiceSend): void {
      const op = slice.get().ops[send.sessionId];

      if (op?.send === send && send.owns === 'words') putOp(send.sessionId, { ...op, send: { ...send, owns: 'box' } });
    },
    /**
     * The server gave back the message a Send with a choice went as: the operation, refused, whose message and files the composer gives back
     * once; null for another message.
     */
    unsent(messageId: string, error: string): ChoiceSend | null {
      const op = Object.values(slice.get().ops).find((one) => one.messageId === messageId);

      if (op === undefined) return null;
      putOp(op.send.sessionId, { ...op, state: 'refused', messageId: null, error });
      return op.send;
    },
    /** What Retry on the chip runs: the composer's Send of the operation that did not settle. */
    retrying(again: () => void): void {
      retry = again;
    },
    /** A model's name in `harness` as its list names it, else as its ID reads (`modelName`). */
    label(harness: string, id: string): string {
      return choiceText({ harness, model: { id } }, [{ id: harness, mark: mark(harness), list: listed()?.lists[harness] ?? null }]).model;
    },
    /** Another work item shows: a refusal, preview or waiting choice of another session is not shown, and an answer still on its way is dropped. */
    reset(): void {
      const { preview: asked, waiting } = slice.get();

      previews++;
      if (asked !== null || waiting !== null) set({ preview: null, waiting: null });
    },
  };
}
