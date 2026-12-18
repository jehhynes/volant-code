// The session's model chip in the composer's toolbar: the Model and harness selector over every harness the page lists. A pick in the
// session's harness switches its model, effort and speed within the session (`switch-model`), at once or with the next message, Undo then
// taking it back; a terminal Claude session's switch stops the session and resumes it; an ended session's is recorded for its resume. A pick
// in another harness hands the conversation to a new session there (`handoff`). A pick that stops a session or hands off is asked once in the list first. Its lists come from `HARNESS_LIST`,
// read once for each connection that shows a session with a model, and another harness's fit from `handoff-preview` once the list shows it.
// The `modelChip` slice holds the lists read, the request on its way, the last refusal and the preview; only this module writes it.
import type { ComponentProps } from 'preact';
import type { BackgroundCounts, SessionView } from '@volant/shared/routes/sessionRoutes';
import type { ModelPreference, ModelRef, SwitchFields, SwitchRequest } from '@volant/shared/models';
import { HANDOFF, HANDOFF_PREVIEW } from '@volant/shared/routes/handoffRoutes';
import type { HandoffPreview } from '@volant/shared/routes/handoffRoutes';
import { HARNESS_LIST, ITEM_SESSION_STOP_MS } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessDescriptor, HarnessList } from '@volant/shared/routes/newSessionRoutes';
import { SWITCH_MODEL } from '@volant/shared/routes/sessionInputRoutes';
import type { Restart } from '@volant/shared/routes/sessionInputRoutes';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { PageKey } from '../connection/environment.js';
import type { Confirmation, ModelPicker } from '../models/modelPicker.js';
import { choiceText, effortLabel, modelOf, shownChoice } from '../models/pickerRows.js';
import type { PickerHarness } from '../models/pickerRows.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Store } from '../shell/store.js';
import type { ComposerServer } from './composerServer.js';
import { SEND_RETRY_MS } from './messageSends.js';
import type { SessionSlice } from './sessionSlice.js';

export interface ModelChipState {
  /** The harness lists read for a connection's page key; null before the first read and while one is on its way. */
  readonly lists: { readonly key: PageKey | null; readonly answer: Listed | null } | null;
  /** The session whose switch, restart or handoff is on its way, with the pick it sends; null for Undo. */
  readonly busy: { readonly sessionId: string; readonly to: Readonly<ModelPreference> | null } | null;
  /** The last refusal, kept for its session and launch, with what Retry sends again. */
  readonly refused: { readonly sessionId: string; readonly launch: string | null; readonly error: string; readonly retry: (() => void) | null } | null;
  /** The handoff preview asked for a session: its answer, or why none came; neither while it is on its way. */
  readonly preview: { readonly sessionId: string; readonly answer: HandoffPreview | null; readonly error: string | null } | null;
}

/** What the chip keeps of the harness lists: the harnesses' marks, their model lists, their statuses and warnings. */
interface Listed {
  readonly harnesses: ReadonlyArray<Readonly<HarnessDescriptor>>;
  readonly lists: Readonly<NonNullable<HarnessList['lists']>>;
  readonly statuses: Readonly<NonNullable<HarnessList['statuses']>>;
  readonly warnings: Readonly<NonNullable<HarnessList['warnings']>>;
}

type Shown = NonNullable<ReturnType<SessionSlice['session']>>;

/** Why the chip takes no pick while a turn runs: model, effort and permission changes never reach a running turn (operator decision 2026-12-18). */
export const TURN_LOCK = 'These settings can change once this turn ends. Stop the turn to change them now.';

/** Whether the session is in a turn: starting, running other than with only background work left, or waiting on the operator mid-turn. */
const turnRuns = (shown: Shown): boolean => shown.state === 'starting' || shown.state === 'waiting' || (shown.state === 'running' && shown.background === null);

/** The chip's text for a session whose model its harness has not reported. */
const NOT_REPORTED = 'Model not reported yet';

const EMPTY: ModelChipState = { lists: null, busy: null, refused: null, preview: null };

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

/** What stopping the session ends besides it, as the question starts: its running turn, or the background work after one; nothing for one ended. */
function consentOf(shown: Shown): Restart & { words: string | null } {
  if (shown.state === 'ended') return { words: null };
  if (shown.state === 'running' && shown.background === null) return { interruptsTurn: true, words: 'This interrupts the turn, stops' };
  if (shown.background !== null) return { endsBackgroundWork: true, words: `This ends its background work (${workWords(shown.background)}), stops` };
  return { words: 'This stops' };
}

/** Background work as the question names it, such as "1 shell" or "2 agents, 1 shell". */
function workWords(counts: BackgroundCounts): string {
  const kinds = [['agents', 'agent'], ['shells', 'shell'], ['other', 'task']] as const;
  const parts = kinds.filter(([key]) => counts[key] > 0).map(([key, word]) => `${counts[key]} ${word}${counts[key] === 1 ? '' : 's'}`);

  return parts.length === 0 ? 'background tasks' : parts.join(', ');
}

/** Adds the `modelChip` slice to the store. It reads the session shown, its scope and the page key, and the reply's text, a handoff's note. */
export function modelChip(
  store: Store,
  server: Pick<ComposerServer, 'callRoute' | 'callRetrying' | 'newOp'>,
  session: Pick<SessionSlice, 'scope' | 'session'>,
  connection: Pick<ConnectionSlice, 'connected' | 'key'>,
  selection: Pick<SelectionSlice, 'choice' | 'latest' | 'followCurrent' | 'wanted'>,
  keyOf: (workItemId: number) => string,
  reply: { text(): string; sent(): void },
  registered: () => readonly HarnessDescriptor[] = () => [],
) {
  const slice = store.own<'modelChip', ModelChipState>('modelChip', EMPTY);
  const set = (change: Partial<ModelChipState>): void => slice.set({ ...slice.get(), ...change });
  const failed = (answer: { failed: { body: Record<string, unknown> } }, otherwise: string): string => String(answer.failed.body['error'] ?? otherwise);
  /** Runs `request` for the session shown, one at a time, keeping its refusal with `retry`, which runs it again; `to` is the pick it sends. */
  const run = async (request: (shown: Shown) => Promise<string | null>, retry: (() => void) | null, to: ModelPreference | null): Promise<void> => {
    const shown = session.session();

    if (shown === null || slice.get().busy !== null || !connection.connected()) return;

    set({ busy: { sessionId: shown.id, to }, refused: null });

    const error = await request(shown);

    set({ busy: null, refused: error === null ? null : { sessionId: shown.id, launch: shown.launch, error, retry } });
  };
  /** Switches the model, effort or speed within the session to `next`, or stops and resumes it on them with `consent`; `to` null drops a switch kept for the next message. */
  const send = (to: SwitchRequest | null, consent: Restart = {}, next: ModelPreference | null = null): Promise<void> =>
    run(
      async (shown) => {
        const answer = await server.callRoute(SWITCH_MODEL, { scopeGen: session.scope()?.scopeGen ?? -1, opId: server.newOp(), sessionId: shown.id, launch: shown.launch, to, ...consent });

        return 'value' in answer ? null : failed(answer, 'The session did not switch.');
      },
      () => void send(to, consent, next),
      next,
    );
  /** Hands the conversation to a new session on `next`'s harness and `model`, the reply's text as its note; the page then shows that session. */
  const handoff = (next: ModelPreference, model: string): Promise<void> =>
    run(async () => {
      const workItemId = session.scope()?.workItemId;

      if (workItemId == null) return 'The work item is not shown.';

      const item = keyOf(workItemId);
      const note = reply.text().trim();
      const chosenBefore = selection.choice();
      const opId = server.newOp();
      // Each try names the work item it is for: one after the page moved to another goes with a scope generation the server refuses.
      const answer = await server.callRetrying(
        HANDOFF,
        () => {
          const id = session.scope()?.workItemId;

          return {
            scopeGen: id != null && keyOf(id) === item ? session.scope()!.scopeGen : -1,
            opId,
            harness: next.harness!,
            model,
            note: note === '' ? null : note,
            ...(next.effort === undefined ? {} : { effort: next.effort }),
            ...(next.speed === undefined ? {} : { speed: next.speed }),
          };
        },
        ITEM_SESSION_STOP_MS + SEND_RETRY_MS,
      );

      if (!('value' in answer)) return failed(answer, 'The conversation did not continue.');
      // The note went: the box is emptied only while it still shows that work item's note, so nothing typed since, or elsewhere, is lost.
      const shownNow = session.scope()?.workItemId;

      if (note !== '' && shownNow != null && keyOf(shownNow) === item && reply.text().trim() === note) reply.sent();
      // The server shows the new session, unless the operator chose another session or work item while it was sent.
      if (selection.wanted() !== null && keyOf(selection.wanted()!) === item && selection.latest(chosenBefore)) selection.followCurrent();
      return null;
    }, null, next);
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

  return {
    subscribe: slice.subscribe,
    /** Reads the harness lists once for the page key, when the session shown has a model to show. */
    follow(): void {
      const key = connection.key();
      const lists = slice.get().lists;

      if (session.session()?.model === undefined || !connection.connected() || (lists !== null && lists.key === key)) return;

      set({ lists: { key, answer: null } });
      void server.callRoute(HARNESS_LIST, {}).then((answer) => {
        if (slice.get().lists?.key !== key) return;
        // A failed read is made again at the next follow, not kept for the page key.
        set({ lists: 'value' in answer ? { key, answer: { harnesses: answer.value.harnesses, lists: answer.value.lists ?? {}, statuses: answer.value.statuses ?? {}, warnings: answer.value.warnings ?? {} } } : null });
      });
    },
    /** The chip for the session shown, null for one with no model to show. */
    chip(): ComponentProps<typeof ModelPicker> | null {
      const shown = session.session();
      const view = shown?.model;
      const own = shown?.harness;

      if (shown == null || view === undefined || own === undefined) return null;

      const { busy, refused: last, lists } = slice.get();
      const answer = lists !== null && lists.key === connection.key() ? lists.answer : null;
      // The list names only the harnesses a start may use now, so a harness it leaves out, or a list not read, takes its registered mark.
      const mark = (id: string) => answer?.harnesses.find((one) => one.id === id) ?? registered().find((one) => one.id === id) ?? { id, label: id, icon: '' };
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
      const value = chipValue(view, own);
      const nameOf = (choice: ModelPreference): string => choiceText(choice, harnesses).model;
      const runs = chipValue({ ...view, pending: null }, own);
      // A session whose harness has not reported its model yet, as an older build's before its first turn here, has no pick to ask for.
      const running = runs.model === undefined ? null : nameOf(runs);
      const refused = last !== null && last.sessionId === shown.id && last.launch === shown.launch ? last : null;
      const waiting = view.pending === null ? null : choiceText(value, harnesses);
      const { words, ...consent } = consentOf(shown);
      /** What a pick does that cannot apply in place, asked first: another harness, or a model or effort whose switch restarts; null for one that applies at once. */
      const confirm = (next: ModelPreference): Confirmation | null => {
        if (next.harness !== undefined && next.harness !== own) {
          const target = mark(next.harness).label;
          const model = modelOf(next.model, answer?.lists[next.harness]?.models ?? [])?.label ?? nameOf(next);
          const note = reply.text().trim() === '' ? '' : ' Your message goes with it.';

          const article = /^[aeiou]/i.test(target) ? 'an' : 'a';

          if (words === null) return { text: `This starts ${article} ${target} session on ${model} from this ${mark(own).label} session's messages.${note} Continue?`, go: `Continue in ${target}` };
          return { text: `${words} this ${mark(own).label} session and starts ${article} ${target} session on ${model} from its messages.${note} Continue?`, go: `Stop and continue in ${target}` };
        }

        const to = switchOf(value, next);

        if (words === null || to === null || !switchRestarts(view.switches, to)) return null;

        const what = [to.model === undefined ? running : nameOf({ harness: own, model: to.model }), ...(to.effort == null ? [] : [`${effortLabel(to.effort)} effort`])].filter((one) => one !== null).join(' at ');

        return { text: `${words} this session and resumes it ${shown.modes.active.includes('terminal') ? 'in the terminal' : 'structured'} with ${what}. Continue?`, go: 'Stop and resume' };
      };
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
        ) : waiting !== null ? (
          <>
            <span class="codicon codicon-history" aria-hidden="true"></span>
            <span>
              Switching to <b>{[waiting.model, waiting.levels].filter((one) => one !== '').join(' · ')}</b> from the next turn. It goes with your next message.
            </span>
            <button type="button" class="mp-link" disabled={busy !== null} onClick={() => void send(null)}>
              Undo
            </button>
          </>
        ) : null;

      return {
        harnesses,
        value,
        base: null,
        variant: 'chip',
        disabled: !connection.connected(),
        // An earlier session takes no switch: the route switches the work item's current session only, and a reply resumes it on its model.
        ...(earlier
          ? { readOnly: running === null ? 'A reply resumes this session.' : `A reply resumes this session on ${running}.` }
          : view.readOnly === null || stuck !== null ? {} : { readOnly: view.readOnly }),
        ...(earlier || !turnRuns(shown) ? {} : { frozen: TURN_LOCK }),
        ...(running === null ? { unresolved: NOT_REPORTED } : {}),
        ...(refused === null ? {} : { warning: refused.error }),
        note,
        ...(busy?.sessionId === shown.id && busy.to !== null ? { switching: busy.to } : {}),
        confirm,
        onTab: (harness) => harness !== own && preview(shown),
        onChange: (next) => {
          if (busy !== null) return;

          if (next.harness !== undefined && next.harness !== own) {
            const list = answer?.lists[next.harness] ?? null;
            const listed = modelOf(next.model, list?.models ?? [])?.id;
            const model = listed ?? (next.model !== undefined && 'id' in next.model ? next.model.id : null);

            // At the effort and speed the list showed, so no setting the chip does not show fills one in.
            if (model !== null) void handoff(shownChoice(next, list), model);
            return;
          }

          const to = switchOf(value, next);

          if (to !== null) void send(to, switchRestarts(view.switches, to) ? consent : {}, next);
        },
      };
    },
    /** Another work item shows: a refusal or preview of another session is not shown. */
    reset(): void {
      if (slice.get().refused !== null || slice.get().preview !== null) set({ refused: null, preview: null });
    },
  };
}
