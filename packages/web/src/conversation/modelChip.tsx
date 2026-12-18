// The session's model chip in the composer's toolbar: the Model and harness selector over every harness the page lists, with the permission
// modes of the harness its rail shows. A pick the session takes live applies at once (`switch-model`, `switch-permissions`); a switch its
// harness keeps for the next message waits there, Undo taking it back; an ended session's pick is recorded for its resume. A pick in another
// harness (a handoff), and one the session takes only by stopping and resuming, waits in the chip, tinted, until Send does it: the composer's
// line above the box says what Send will do, with Undo (operator decision 2026-12-18). Its lists come from `HARNESS_LIST`, read once for each
// connection that shows a session with a model, and another harness's fit and starting permission mode from `handoff-preview` once the list
// shows it. The `modelChip` slice holds the lists read, the request on its way, the last refusal, the preview and the held choice; only this
// module writes it.
import type { ComponentChildren, ComponentProps } from 'preact';
import type { BackgroundCounts, SessionView } from '@volant/shared/routes/sessionRoutes';
import type { ModelPreference, ModelRef, SwitchFields, SwitchRequest } from '@volant/shared/models';
import { HANDOFF, HANDOFF_PREVIEW } from '@volant/shared/routes/handoffRoutes';
import type { HandoffPreview } from '@volant/shared/routes/handoffRoutes';
import { HARNESS_LIST, ITEM_SESSION_STOP_MS } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessDescriptor, HarnessList } from '@volant/shared/routes/newSessionRoutes';
import { SWITCH_MODEL, SWITCH_PERMISSIONS } from '@volant/shared/routes/sessionInputRoutes';
import type { Restart } from '@volant/shared/routes/sessionInputRoutes';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { PageKey } from '../connection/environment.js';
import type { ModelPicker, PermissionSection } from '../models/modelPicker.js';
import { choiceText, effortLabel, modelOf, shownChoice } from '../models/pickerRows.js';
import type { PickerHarness } from '../models/pickerRows.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Store } from '../shell/store.js';
import type { ComposerServer } from './composerServer.js';
import { SEND_RETRY_MS } from './messageSends.js';
import { permissionLabel, sessionPermission, targetPermission } from './permissionMode.js';
import type { SessionSlice } from './sessionSlice.js';

/** A choice held in the chip for the session shown until Send does it. */
interface Held {
  readonly sessionId: string;
  /** A pick in another harness, which Send hands off to, or in the session's own whose switch restarts it; null for none. */
  readonly next: Readonly<ModelPreference> | null;
  /** The listed model ID of a pick in another harness, which the handoff names. */
  readonly model: string | null;
  /** A permission mode of the session's own harness that it takes only by restarting; null for none. */
  readonly mode: string | null;
  /** The permission mode picked for each other harness, which a handoff there starts in. */
  readonly modes: Readonly<Record<string, string>>;
}

export interface ModelChipState {
  /** The harness lists read for a connection's page key; null before the first read and while one is on its way. */
  readonly lists: { readonly key: PageKey | null; readonly answer: Listed | null } | null;
  /** The session whose switch, restart or handoff is on its way, with the pick it sends; null for Undo and for Send's. */
  readonly busy: { readonly sessionId: string; readonly to: Readonly<ModelPreference> | null } | null;
  /** The session whose permission change is on its way. */
  readonly modeBusy: string | null;
  /** The last refusal, kept for its session and launch, with what Retry sends again. */
  readonly refused: { readonly sessionId: string; readonly launch: string | null; readonly error: string; readonly retry: (() => void) | null } | null;
  /** The handoff preview asked for a session: its answer, or why none came; neither while it is on its way. */
  readonly preview: { readonly sessionId: string; readonly answer: HandoffPreview | null; readonly error: string | null } | null;
  readonly held: Held | null;
}

/** What the chip keeps of the harness lists: the harnesses' marks, their model lists, their statuses and warnings. */
interface Listed {
  readonly harnesses: ReadonlyArray<Readonly<HarnessDescriptor>>;
  readonly lists: Readonly<NonNullable<HarnessList['lists']>>;
  readonly statuses: Readonly<NonNullable<HarnessList['statuses']>>;
  readonly warnings: Readonly<NonNullable<HarnessList['warnings']>>;
  /** Whether the selector offers the effort levels above High (`ui.extremeEffort`). */
  readonly extremeEffort: boolean;
}

type Shown = NonNullable<ReturnType<SessionSlice['session']>>;

/** The composer's line above the box while Send will do more than send: its codicon, its words, Send's name and Undo. */
export interface Ahead {
  readonly icon: string;
  readonly text: ComponentChildren;
  /** Whether Send does the held choice, so an empty box sends too; false for a switch the harness keeps, which goes with a message. */
  readonly performs: boolean;
  /** Send's name with a message in the box, and with none; null keeps Send's own. */
  readonly label: string | null;
  readonly empty: string | null;
  undo(): void;
}

/** What Send did with the held choice: handed off, or restarted the session, which then takes the message; else why not. */
export type HeldSent = { readonly handedOff: true } | { readonly restarted: Shown } | { readonly error: string };

/** Why the chip takes no pick while a turn runs: model, effort and permission changes never reach a running turn (operator decision 2026-12-18). */
export const TURN_LOCK = 'These settings can change once this turn ends. Stop the turn to change them now.';

/** Whether the session is in a turn: starting, running other than with only background work left, or waiting on the operator mid-turn. */
const turnRuns = (shown: Shown): boolean => shown.state === 'starting' || shown.state === 'waiting' || (shown.state === 'running' && shown.background === null);

/** The chip's text for a session whose model its harness has not reported. */
const NOT_REPORTED = 'Model not reported yet';

/** Why Send stopped after a restart: the session did not run again within {@link SEND_RETRY_MS}. */
export const NOT_BACK = 'The session restarted but has not run again yet. Your message is still in the box; send it once it runs.';

const EMPTY: ModelChipState = { lists: null, busy: null, modeBusy: null, refused: null, preview: null, held: null };

const sameRef = (a: ModelRef | undefined, b: ModelRef | undefined): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The model a session runs: its ID, so a newer list never renames it, else the reference it recorded; none where an older build's session names none. */
const runningRef = (view: NonNullable<SessionView['model']>): ModelRef | undefined => (view.model === null ? (view.requested ?? undefined) : { id: view.model });

/** The selector's value for what the session runs, with a switch that waits over it: a null effort or speed is none, so absent. */
export function chipValue(view: NonNullable<SessionView['model']>, harness: string): ModelPreference {
  const pending = view.pending ?? {};
  const model = pending.model ?? runningRef(view);
  const effort = pending.effort !== undefined ? pending.effort : view.effort;
  const speed = pending.speed !== undefined ? pending.speed : view.speed;

  return { harness, ...(model === undefined ? {} : { model }), ...(effort === null ? {} : { effort }), ...(speed === null ? {} : { speed }) };
}

/** What a pick changes from `value`: each field that differs, a cleared effort or speed as null (the model's listed one). */
export function switchOf(value: ModelPreference, next: ModelPreference): SwitchRequest | null {
  const to: SwitchRequest = {
    ...(next.model === undefined || sameRef(next.model, value.model) ? {} : { model: next.model }),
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

/** A permission mode as the line names it, such as "Plan permissions" or "Bypass permissions". */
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

/** Adds the `modelChip` slice to the store. It reads the session shown, its scope and the page key. */
export function modelChip(
  store: Store,
  server: Pick<ComposerServer, 'callRoute' | 'callRetrying' | 'newOp'>,
  session: Pick<SessionSlice, 'scope' | 'session'>,
  connection: Pick<ConnectionSlice, 'connected' | 'key'>,
  selection: Pick<SelectionSlice, 'choice' | 'latest' | 'followCurrent' | 'wanted'>,
  keyOf: (workItemId: number) => string,
  registered: () => readonly HarnessDescriptor[] = () => [],
  wait: { setTimeout(run: () => void, ms: number): unknown; clearTimeout(timer: unknown): void } = { setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>) },
) {
  const slice = store.own<'modelChip', ModelChipState>('modelChip', EMPTY);
  const set = (change: Partial<ModelChipState>): void => slice.set({ ...slice.get(), ...change });
  const failed = (answer: { failed: { body: Record<string, unknown> } }, otherwise: string): string => String(answer.failed.body['error'] ?? otherwise);
  /** Restarts waiting to see the session run on a new launch, checked at each follow. */
  let relaunches: Array<() => void> = [];
  /** The choice held for the session shown; null for none, or one held for another session. */
  const heldFor = (shown: Shown | null): Held | null => {
    const held = slice.get().held;

    return held !== null && shown !== null && held.sessionId === shown.id ? held : null;
  };
  /** Changes the choice held for the session shown; a choice that holds nothing is dropped. */
  const hold = (shown: Shown, change: Partial<Omit<Held, 'sessionId'>>): void => {
    const held = { sessionId: shown.id, next: null, model: null, mode: null, modes: {}, ...heldFor(shown), ...change };

    set({ held: held.next === null && held.mode === null && Object.keys(held.modes).length === 0 ? null : held });
  };
  /** Runs `request` for the session shown, one at a time, keeping its refusal with `retry`, which runs it again; `to` is the pick it sends. */
  const run = async (request: (shown: Shown) => Promise<string | null>, retry: (() => void) | null, to: ModelPreference | null): Promise<void> => {
    const shown = session.session();

    if (shown === null || slice.get().busy !== null || !connection.connected()) return;

    set({ busy: { sessionId: shown.id, to }, refused: null });

    const error = await request(shown);

    set({ busy: null, refused: error === null ? null : { sessionId: shown.id, launch: shown.launch, error, retry } });
  };
  /** Switches the model, effort or speed within the session to `next`; `to` null drops a switch kept for the next message. */
  const send = (to: SwitchRequest | null, next: ModelPreference | null = null): Promise<void> =>
    run(
      async (shown) => {
        const answer = await server.callRoute(SWITCH_MODEL, { scopeGen: session.scope()?.scopeGen ?? -1, opId: server.newOp(), sessionId: shown.id, launch: shown.launch, to });

        return 'value' in answer ? null : failed(answer, 'The session did not switch.');
      },
      () => void send(to, next),
      next,
    );
  /** Changes the session's permission mode in place; a refusal shows on the chip. */
  const changeMode = async (shown: Shown, mode: string): Promise<void> => {
    const scope = session.scope();

    if (scope === null || !connection.connected() || slice.get().modeBusy !== null) return;

    set({ modeBusy: shown.id, refused: null });

    const answer = await server.callRoute(SWITCH_PERMISSIONS, { scopeGen: scope.scopeGen, opId: server.newOp(), sessionId: shown.id, launch: shown.launch, mode });
    const error = 'value' in answer ? null : failed(answer, 'The session did not confirm the permission change.');

    set({ modeBusy: null, refused: error === null ? null : { sessionId: shown.id, launch: shown.launch, error, retry: () => void changeMode(shown, mode) } });
  };
  /** Asks the handoff preview for the session shown, once per session, for the fit of each model of another harness. */
  const preview = (shown: Shown): void => {
    const scope = session.scope();

    if (scope === null || slice.get().preview?.sessionId === shown.id) return;

    set({ preview: { sessionId: shown.id, answer: null, error: null } });
    void server.callRoute(HANDOFF_PREVIEW, { scopeGen: scope.scopeGen }).then((answer) => {
      if (slice.get().preview?.sessionId !== shown.id) return;
      set({ preview: { sessionId: shown.id, answer: 'value' in answer ? answer.value : null, error: 'value' in answer ? null : failed(answer, 'The conversation could not be read.') } });
    });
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
  /** The harness lists read for the page key shown; null before they are. */
  const listed = (): Listed | null => {
    const lists = slice.get().lists;

    return lists !== null && lists.key === connection.key() ? lists.answer : null;
  };
  /** A harness's mark: as the list names it, else as registered; the list names only the harnesses a start may use now. */
  const mark = (id: string): Readonly<HarnessDescriptor> => listed()?.harnesses.find((one) => one.id === id) ?? registered().find((one) => one.id === id) ?? { id, label: id, icon: '' };
  /**
   * The permission rows of another harness: its declared modes, the one picked for it, else the session's mode where it lists the same one, else
   * the one a handoff that names none starts in (the preview's), else its Settings default.
   */
  const targetSection = (shown: Shown, harness: string): PermissionSection | undefined => {
    const asked = slice.get().preview;
    const starts = asked?.sessionId === shown.id ? asked.answer?.permissionModes?.[harness] : undefined;
    const preset = [heldFor(shown)?.modes[harness], shown.permissionMode?.current ?? undefined, starts, mark(harness).permissions?.default];

    return targetPermission(mark(harness), preset, (mode) => hold(shown, { modes: { ...heldFor(shown)?.modes, [harness]: mode } }));
  };
  /** Waits until the session runs again on another launch than `before` and takes messages; null once it does, else why not. */
  const relaunched = (sessionId: string, before: string | null): Promise<Shown | null> =>
    new Promise((resolve) => {
      const check = (): void => {
        const shown = session.session();

        if (shown === null || shown.id !== sessionId) return finish(null);
        if (shown.launch !== before && shown.state !== 'ended' && shown.state !== 'starting' && shown.conversation === 'full') finish(shown);
      };
      const timer = wait.setTimeout(() => finish(null), SEND_RETRY_MS);
      const finish = (shown: Shown | null): void => {
        wait.clearTimeout(timer);
        relaunches = relaunches.filter((one) => one !== check);
        resolve(shown);
      };

      relaunches.push(check);
      check();
    });
  /** Hands the conversation to a new session on the held pick's harness, `note` going as its note; the page then shows that session. */
  const handoff = async (shown: Shown, held: Held & { next: ModelPreference; model: string }, note: string): Promise<string | null> => {
    const workItemId = session.scope()?.workItemId;

    if (workItemId == null) return 'The work item is not shown.';

    const harness = held.next.harness!;
    const item = keyOf(workItemId);
    const chosenBefore = selection.choice();
    const opId = server.newOp();
    const permissionMode = targetSection(shown, harness)?.chosen ?? null;
    // Each try names the work item it is for: one after the page moved to another goes with a scope generation the server refuses.
    const answer = await server.callRetrying(
      HANDOFF,
      () => {
        const id = session.scope()?.workItemId;

        return {
          scopeGen: id != null && keyOf(id) === item ? session.scope()!.scopeGen : -1,
          opId,
          harness,
          model: held.model,
          note: note === '' ? null : note,
          ...(held.next.effort === undefined ? {} : { effort: held.next.effort }),
          ...(held.next.speed === undefined ? {} : { speed: held.next.speed }),
          ...(permissionMode === null ? {} : { permissionMode }),
        };
      },
      ITEM_SESSION_STOP_MS + SEND_RETRY_MS,
    );

    if (!('value' in answer)) return failed(answer, 'The conversation did not continue.');
    // The server shows the new session, unless the operator chose another session or work item while it was sent.
    if (selection.wanted() !== null && keyOf(selection.wanted()!) === item && selection.latest(chosenBefore)) selection.followCurrent();
    return null;
  };
  /** Stops and resumes the session on the held model and permission mode, one restart each; the session running again, else why not. */
  const restart = async (shown: Shown, held: Held): Promise<Shown | string> => {
    const view = shown.model;
    const to = held.next === null || view === undefined ? null : switchOf(chipValue(view, shown.harness!), held.next);
    let now: Shown = shown;

    for (const step of [to === null ? null : 'model', held.mode === null ? null : 'mode'] as const) {
      if (step === null) continue;

      const base = { scopeGen: session.scope()?.scopeGen ?? -1, opId: server.newOp(), sessionId: now.id, launch: now.launch, ...consentOf(now) };
      const answer = step === 'model' ? await server.callRoute(SWITCH_MODEL, { ...base, to }) : await server.callRoute(SWITCH_PERMISSIONS, { ...base, mode: held.mode!, restart: true });

      if (!('value' in answer)) return failed(answer, 'The session did not restart.');
      // The part done is no longer held, so a later failure leaves only what is still to do.
      hold(now, step === 'model' ? { next: null, model: null } : { mode: null });

      const back = await relaunched(now.id, now.launch);

      if (back === null) return NOT_BACK;
      now = back;
    }

    return now;
  };

  return {
    subscribe: slice.subscribe,
    /**
     * Reads the harness lists once for the page key, when the session shown has a model to show; a held choice goes once another session shows
     * or a turn starts, as it cannot wait through one.
     */
    follow(): void {
      const shown = session.session();
      const key = connection.key();
      const lists = slice.get().lists;
      const held = slice.get().held;

      for (const check of [...relaunches]) check();
      if (held !== null && slice.get().busy === null && (shown === null || held.sessionId !== shown.id || turnRuns(shown))) set({ held: null });
      if (shown?.model === undefined || !connection.connected() || (lists !== null && lists.key === key)) return;

      set({ lists: { key, answer: null } });
      void server.callRoute(HARNESS_LIST, {}).then((answer) => {
        if (slice.get().lists?.key !== key) return;
        // A failed read is made again at the next follow, not kept for the page key.
        set({ lists: 'value' in answer ? { key, answer: { harnesses: answer.value.harnesses, lists: answer.value.lists ?? {}, statuses: answer.value.statuses ?? {}, warnings: answer.value.warnings ?? {}, extremeEffort: answer.value.extremeEffort === true } } : null });
      });
    },
    /** The chip for the session shown, null for one with no model to show. */
    chip(): ComponentProps<typeof ModelPicker> | null {
      const shown = session.session();
      const view = shown?.model;
      const own = shown?.harness;

      if (shown == null || view === undefined || own === undefined) return null;

      const { busy, modeBusy, refused: last } = slice.get();
      const answer = listed();
      // The session's own harness, then each other one the page lists, which a handoff continues in while it is Ready.
      // A child switches only within its own harness: a handoff would replace the work item's session.
      const child = shown.earlier === 'child';
      const others = child ? [] : (answer?.harnesses ?? []).filter((one) => one.id !== own);
      const earlier = session.scope()?.earlier === true && !child;
      // An ended session that cannot resume takes no pick in its harness, but still hands off to another.
      const stuck = shown.state === 'ended' && !earlier ? view.readOnly : null;
      const ownList = answer?.lists[own] ?? null;
      const harnesses: PickerHarness[] = [
        { id: own, mark: mark(own), list: ownList, ...(stuck === null || ownList === null ? {} : { refuses: Object.fromEntries(ownList.models.map((one) => [one.id, stuck])) }) },
        ...others.map((one): PickerHarness => {
          const list = answer!.lists[one.id] ?? null;
          const status = answer!.statuses[one.id];
          const why = status === undefined || status === 'ready' ? undefined : (answer!.warnings[one.id] ?? `${one.label} is not ready.`);
          const refuses = refusals(shown, one.id, list);

          return { id: one.id, mark: one, list, ...(why === undefined ? {} : { unavailable: why }), ...(refuses === undefined ? {} : { refuses }) };
        }),
      ];
      // A held choice shows until a turn starts, which drops it, or while Send does it.
      const held = turnRuns(shown) && busy === null ? null : heldFor(shown);
      const runs = chipValue(view, own);
      const running = runs.model === undefined ? null : choiceText(chipValue({ ...view, pending: null }, own), harnesses).model;
      const refused = last !== null && last.sessionId === shown.id && last.launch === shown.launch ? last : null;
      const ended = shown.state === 'ended';
      // A pick on its way shows in place, in the list, so no line above it moves the list.
      const note =
        stuck !== null && refused === null ? (
          <span>{stuck} Pick another harness to continue there.</span>
        ) : refused !== null ? (
          <>
            <span class="codicon codicon-warning mp-warn" aria-hidden="true"></span>
            <span>{refused.error}</span>
            {refused.retry === null ? null : (
              <button type="button" class="mp-link" onClick={refused.retry}>
                Retry
              </button>
            )}
          </>
        ) : null;
      const ownModes = sessionPermission(shown, modeBusy === shown.id, held?.mode ?? null, (mode) => {
        const current = shown.permissionMode?.current ?? null;

        // The mode that runs drops a held one; a mode the session takes only by restarting waits for Send, replacing a held handoff; one it
        // takes live drops a held mode and applies at once.
        if (mode === current) hold(shown, { mode: null });
        else if ((shown.permissionMode?.restart === true || shown.permissionMode?.restarts?.includes(mode) === true) && !ended) hold(shown, { mode, ...(heldFor(shown)?.next?.harness !== own ? { next: null, model: null } : {}) });
        else {
          hold(shown, { mode: null });
          void changeMode(shown, mode);
        }
      });
      const permission = [...(ownModes === undefined ? [] : [ownModes]), ...others.flatMap((one) => targetSection(shown, one.id) ?? [])];

      return {
        harnesses,
        value: held?.next ?? runs,
        base: null,
        variant: 'chip',
        extremeEffort: answer?.extremeEffort === true,
        disabled: !connection.connected(),
        // An earlier session takes no switch: the route switches the work item's current session only, and a reply resumes it on its model.
        ...(earlier
          ? { readOnly: running === null ? 'A reply resumes this session.' : `A reply resumes this session on ${running}.` }
          : view.readOnly === null || stuck !== null ? {} : { readOnly: view.readOnly }),
        ...(earlier || !turnRuns(shown) ? {} : { frozen: TURN_LOCK }),
        ...(running === null ? { unresolved: NOT_REPORTED } : {}),
        ...(refused === null ? {} : { warning: refused.error }),
        held: held?.next != null || held?.mode != null || view.pending !== null,
        note,
        ...(busy?.sessionId === shown.id && busy.to !== null ? { switching: busy.to } : {}),
        ...(permission.length === 0 ? {} : { permission }),
        onTab: (harness) => harness !== own && preview(shown),
        onChange: (next) => {
          if (busy !== null) return;

          if (next.harness !== undefined && next.harness !== own) {
            const list = answer?.lists[next.harness] ?? null;
            const model = modelOf(next.model, list?.models ?? [])?.id ?? (next.model !== undefined && 'id' in next.model ? next.model.id : null);

            // At the effort and speed the list showed, so no setting the chip does not show fills one in. A handoff replaces a held restart.
            if (model !== null) hold(shown, { next: shownChoice(next, list), model, mode: null });
            return;
          }

          // A ref names a model by ID or by family, so two refs are compared by the model they resolve to in the harness's list.
          const idOf = (ref: ModelRef | undefined): string | null => (ref === undefined ? null : (modelOf(ref, ownList?.models ?? [])?.id ?? ('id' in ref ? ref.id : null)));
          const runsId = idOf(runs.model);
          const heldId = idOf(heldFor(shown)?.next?.model);

          // A model picked back to what runs, away from a held one, drops the held choice whole: the held pick's effort and speed went with it.
          if (runsId !== null && heldId !== null && heldId !== runsId && idOf(next.model) === runsId) {
            hold(shown, { next: null, model: null });
            return;
          }

          // The model that runs, under any ref, is held and compared as the ref it runs by, so a pick of the same settings changes nothing.
          const pick: ModelPreference = runsId !== null && idOf(next.model) === runsId ? { ...next, model: runs.model! } : next;
          const to = switchOf(runs, pick);

          // A pick that restarts the session waits for Send; one back on what runs drops the held one; any other applies at once.
          if (to !== null && !ended && switchRestarts(view.switches, to)) {
            hold(shown, { next: pick, model: null });
            return;
          }

          hold(shown, { next: null, model: null });
          if (to !== null) void send(to, pick);
        },
      };
    },
    /** The composer's line while Send will do more than send: a held handoff or restart, or a switch the harness keeps for the next message. */
    ahead(): Ahead | null {
      const shown = session.session();
      const view = shown?.model;
      const own = shown?.harness;

      if (shown == null || own === undefined || session.scope()?.earlier === true || (turnRuns(shown) && slice.get().busy === null)) return null;

      const held = heldFor(shown);
      const disabled = slice.get().busy !== null;
      const undo = (): void => {
        if (!disabled) hold(shown, { next: null, model: null, mode: null });
      };

      if (held?.next != null && held.next.harness !== own) {
        const target = mark(held.next.harness!).label;

        return {
          icon: 'arrow-swap',
          text: (
            <>
              Sending continues in a new <b>{target}</b> session, with a summary of this one.{endsWork(shown)}
            </>
          ),
          performs: true,
          label: `Send in a new ${target} session`,
          empty: `Continue in a new ${target} session`,
          undo,
        };
      }

      if (held !== null && (held.next !== null || held.mode !== null)) {
        const lists = listed()?.lists ?? {};
        const harnesses = [{ id: own, mark: mark(own), list: lists[own] ?? null }];
        const to = held.next === null || view === undefined ? null : switchOf(chipValue(view, own), held.next);
        const model = to?.model === undefined ? null : choiceText({ harness: own, model: to.model }, harnesses).model;
        const effort = to?.effort == null ? null : `${effortLabel(to.effort)} effort`;
        const what = [[model, effort].filter((one) => one !== null).join(' at '), held.mode === null ? '' : modeWords(held.mode)].filter((one) => one !== '').join(' and ');

        // A held model the session came to run meanwhile leaves nothing to restart for.
        if (what !== '') {
          return {
            icon: 'debug-restart',
            text: (
              <>
                Sending restarts this session with <b>{what}</b>.{endsWork(shown)}
              </>
            ),
            performs: true,
            label: 'Send and restart this session',
            empty: 'Restart this session',
            undo,
          };
        }
      }

      if (view?.pending == null) return null;

      const waiting = choiceText(chipValue(view, own), [{ id: own, mark: mark(own), list: listed()?.lists[own] ?? null }]);

      return {
        icon: 'history',
        text: (
          <>
            Sending switches this session to <b>{[waiting.model, waiting.levels].filter((one) => one !== '').join(' · ')}</b>.
          </>
        ),
        performs: false,
        label: null,
        empty: null,
        undo: () => void (disabled || send(null)),
      };
    },
    /**
     * Send's part for a held choice, `note` the message: hands off with it as the note, or restarts the session, which then takes the message;
     * null where no choice is held.
     */
    async sendHeld(note: string): Promise<HeldSent | null> {
      const shown = session.session();
      const held = heldFor(shown);

      if (shown === null || held === null || (held.next === null && held.mode === null)) return null;
      if (slice.get().busy !== null || !connection.connected()) return { error: 'A change is still on its way.' };

      set({ busy: { sessionId: shown.id, to: null }, refused: null });

      try {
        if (held.next !== null && held.next.harness !== shown.harness && held.model !== null) {
          const error = await handoff(shown, { ...held, next: held.next, model: held.model }, note);

          if (error !== null) return { error };
          set({ held: null });
          return { handedOff: true };
        }

        const back = await restart(shown, held);

        if (typeof back === 'string') return { error: back };
        set({ held: null });
        return { restarted: back };
      } finally {
        set({ busy: null });
      }
    },
    /** A model's name in `harness` as its list names it, else as its ID reads (`modelName`). */
    label(harness: string, id: string): string {
      return choiceText({ harness, model: { id } }, [{ id: harness, mark: mark(harness), list: listed()?.lists[harness] ?? null }]).model;
    },
    /** Another work item shows: a refusal, preview or held choice of another session is not shown. */
    reset(): void {
      const { refused, preview: asked, held } = slice.get();

      if (refused !== null || asked !== null || held !== null) set({ refused: null, preview: null, held: null });
    },
  };
}
