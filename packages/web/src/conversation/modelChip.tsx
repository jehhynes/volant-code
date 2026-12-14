// The running session's model chip in the composer's toolbar: the Harness and model selector over every harness the page lists. A pick in the
// session's harness switches its model, effort and speed within the session (`switch-model`), at once or with the next message, Undo then
// taking it back; a terminal Claude session's switch, and Runs as (`switch-mode`), stop the session and resume it, and a pick in another
// harness hands the conversation to a new session there (`handoff`), each asked once in the list first. Its lists come from `HARNESS_LIST`,
// read once for each connection that shows a session with a model, and another harness's fit from `handoff-preview` once its segment opens.
// The `modelChip` slice holds the lists read, the request on its way, the last refusal and the preview; only this module writes it.
import type { ComponentProps } from 'preact';
import type { BackgroundCounts, SessionView } from '@volant/shared/routes/sessionRoutes';
import type { ModelPreference, ModelRef, SwitchRequest } from '@volant/shared/models';
import { HANDOFF, HANDOFF_PREVIEW } from '@volant/shared/routes/handoffRoutes';
import type { HandoffPreview } from '@volant/shared/routes/handoffRoutes';
import { HARNESS_LIST, ITEM_SESSION_STOP_MS } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessDescriptor, HarnessList } from '@volant/shared/routes/newSessionRoutes';
import { SWITCH_MODE, SWITCH_MODEL } from '@volant/shared/routes/sessionInputRoutes';
import type { Restart } from '@volant/shared/routes/sessionInputRoutes';
import type { SessionMode } from '@volant/shared/sessionMode';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { PageKey } from '../connection/environment.js';
import type { Confirmation, ModelPicker, Picking } from '../models/modelPicker.js';
import { choiceText, effortLabel, modelOf } from '../models/pickerRows.js';
import type { PickerHarness } from '../models/pickerRows.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Store } from '../shell/store.js';
import type { ComposerServer } from './composerServer.js';
import { SEND_RETRY_MS } from './messageSends.js';
import type { SessionSlice } from './sessionSlice.js';

export interface ModelChipState {
  /** The harness lists read for a connection's page key; null before the first read and while one is on its way. */
  readonly lists: { readonly key: PageKey | null; readonly answer: Listed | null } | null;
  /** The session whose switch, restart or handoff is on its way. */
  readonly busy: string | null;
  /** The last refusal, kept for its session and launch, with what Retry sends again. */
  readonly refused: { readonly sessionId: string; readonly launch: string | null; readonly error: string; readonly retry: (() => void) | null } | null;
  /** The handoff preview asked for a session: its answer, or why none came; neither while it is on its way. */
  readonly preview: { readonly sessionId: string; readonly answer: HandoffPreview | null; readonly error: string | null } | null;
}

/** What the chip keeps of the harness lists: the harnesses' marks, their model lists, their statuses and warnings, and the mode each starts in. */
interface Listed {
  readonly harnesses: ReadonlyArray<Readonly<HarnessDescriptor>>;
  readonly lists: Readonly<NonNullable<HarnessList['lists']>>;
  readonly statuses: Readonly<NonNullable<HarnessList['statuses']>>;
  readonly warnings: Readonly<NonNullable<HarnessList['warnings']>>;
  readonly modes: Readonly<HarnessList['modes']>;
}

type Shown = NonNullable<ReturnType<SessionSlice['session']>>;

const EMPTY: ModelChipState = { lists: null, busy: null, refused: null, preview: null };

const sameRef = (a: ModelRef | undefined, b: ModelRef | undefined): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The selector's value for what the session runs, with a switch that waits over it: a null effort or speed is the model's own, so absent. */
export function chipValue(view: NonNullable<SessionView['model']>, harness: string): ModelPreference {
  const pending = view.pending ?? {};
  const model: ModelRef = pending.model ?? view.requested ?? (view.model === null ? 'default' : { id: view.model });
  const effort = pending.effort !== undefined ? pending.effort : view.effort;
  const speed = pending.speed !== undefined ? pending.speed : view.speed;

  return { harness, model, ...(effort === null ? {} : { effort }), ...(speed === null ? {} : { speed }) };
}

/** What a pick changes from `value`: each field that differs, a cleared effort or speed as null (the model's own). */
export function switchOf(value: ModelPreference, next: ModelPreference): SwitchRequest | null {
  const to: SwitchRequest = {
    ...(sameRef(next.model, value.model) ? {} : { model: next.model ?? 'default' }),
    ...(next.effort === value.effort ? {} : { effort: next.effort ?? null }),
    ...(next.speed === value.speed ? {} : { speed: next.speed ?? null }),
  };

  return Object.keys(to).length === 0 ? null : to;
}

/** What stopping the session ends besides it, as the question starts: its running turn, or the background work after one. */
function consentOf(shown: Shown): Restart & { words: string } {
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
) {
  const slice = store.own<'modelChip', ModelChipState>('modelChip', EMPTY);
  const set = (change: Partial<ModelChipState>): void => slice.set({ ...slice.get(), ...change });
  const failed = (answer: { failed: { body: Record<string, unknown> } }, otherwise: string): string => String(answer.failed.body['error'] ?? otherwise);
  /** Runs `request` for the session shown, one at a time, keeping its refusal with `retry`, which runs it again. */
  const run = async (request: (shown: Shown) => Promise<string | null>, retry: (() => void) | null): Promise<void> => {
    const shown = session.session();

    if (shown === null || slice.get().busy !== null || !connection.connected()) return;

    set({ busy: shown.id, refused: null });

    const error = await request(shown);

    set({ busy: null, refused: error === null ? null : { sessionId: shown.id, launch: shown.launch, error, retry } });
  };
  /** Switches the model, effort or speed within the session, or stops and resumes it on them with `consent`; `to` null drops a switch kept for the next message. */
  const send = (to: SwitchRequest | null, consent: Restart = {}): Promise<void> =>
    run(
      async (shown) => {
        const answer = await server.callRoute(SWITCH_MODEL, { scopeGen: session.scope()?.scopeGen ?? -1, opId: server.newOp(), sessionId: shown.id, launch: shown.launch, to, ...consent });

        return 'value' in answer ? null : failed(answer, 'The session did not switch.');
      },
      () => void send(to, consent),
    );
  const switchMode = (to: SessionMode, consent: Restart): Promise<void> =>
    run(
      async (shown) => {
        const answer = await server.callRoute(SWITCH_MODE, { scopeGen: session.scope()?.scopeGen ?? -1, opId: server.newOp(), sessionId: shown.id, to, ...consent });

        return 'value' in answer ? null : failed(answer, 'The session was not switched.');
      },
      () => void switchMode(to, consent),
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
    }, null);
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
        set({ lists: { key, answer: 'value' in answer ? { harnesses: answer.value.harnesses, lists: answer.value.lists ?? {}, statuses: answer.value.statuses ?? {}, warnings: answer.value.warnings ?? {}, modes: answer.value.modes } : null } });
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
      const mark = (id: string) => answer?.harnesses.find((one) => one.id === id) ?? { id, label: id, icon: '' };
      // The session's own harness, then each other one the page lists, which a handoff continues in while it is Ready.
      const others = (answer?.harnesses ?? []).filter((one) => one.id !== own);
      const harnesses: PickerHarness[] = [
        { id: own, mark: mark(own), list: answer?.lists[own] ?? null },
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
      const running = nameOf({ harness: own, model: view.requested ?? (view.model === null ? 'default' : { id: view.model }) });
      const refused = last !== null && last.sessionId === shown.id && last.launch === shown.launch ? last : null;
      const waiting = view.pending === null ? null : choiceText(value, harnesses);
      const switchTo = shown.modes.switchTo;
      const { words, ...consent } = consentOf(shown);
      /** What a pick does that cannot apply in place, asked first; null for one that applies at once. */
      const confirm = (pick: Picking): Confirmation | null => {
        if ('mode' in pick) return { text: `${words} this session and resumes it ${pick.mode === 'terminal' ? 'in the terminal' : 'structured'}. Continue?`, go: 'Stop and resume' };

        const next = pick.choice;

        if (next.harness !== undefined && next.harness !== own) {
          const target = mark(next.harness).label;
          const model = modelOf(next.model, answer?.lists[next.harness]?.models ?? [])?.label ?? nameOf(next);
          const note = reply.text().trim() === '' ? '' : ' Your message goes with it.';

          return { text: `${words} this ${mark(own).label} session and starts a ${target} session on ${model} from its messages.${note} Continue?`, go: `Stop and continue in ${target}` };
        }

        const to = switchOf(value, next);

        if (view.switches?.restarts !== true || to === null) return null;

        const what = [to.model === undefined ? null : nameOf({ harness: own, model: to.model }), to.effort == null ? null : `${effortLabel(to.effort)} effort`].filter((one) => one !== null).join(' at ');

        return { text: `${words} this session and resumes it ${switchTo === 'terminal' ? 'structured' : 'in the terminal'}${what === '' ? '' : ` with ${what}`}. Continue?`, go: 'Stop and resume' };
      };
      const note =
        busy === shown.id ? (
          <>
            <span class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></span>
            <span>Switching…</span>
          </>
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
            <button type="button" class="mp-link" onClick={() => void send(null)}>
              Undo
            </button>
          </>
        ) : null;
      const mode: SessionMode | null = switchTo === null ? null : switchTo === 'terminal' ? 'structured' : 'terminal';

      return {
        harnesses,
        value,
        inherited: null,
        variant: 'chip',
        disabled: !connection.connected(),
        // An earlier session takes no switch: the route switches the work item's current session only, and a reply resumes it on its model.
        ...(session.scope()?.earlier === true ? { readOnly: `A reply resumes this session on ${running}.` } : view.readOnly === null ? {} : { readOnly: view.readOnly }),
        ...(view.pending === null ? {} : { before: running }),
        ...(refused === null ? {} : { warning: refused.error }),
        runsAs: mode === null || shown.conversation === 'none' ? undefined : { mode, default: answer?.modes[own]?.default ?? mode, refusal: busy === shown.id ? 'Switching…' : shown.modes.switchRefusal, set: (to) => void switchMode(to, consent) },
        note,
        confirm,
        onTab: (harness) => harness !== own && preview(shown),
        onChange: (next) => {
          if (busy !== null) return;

          if (next.harness !== undefined && next.harness !== own) {
            const listed = modelOf(next.model, answer?.lists[next.harness]?.models ?? [])?.id;
            const model = listed ?? (next.model !== undefined && next.model !== 'default' && 'id' in next.model ? next.model.id : null);

            if (model !== null) void handoff(next, model);
            return;
          }

          const to = switchOf(value, next);

          if (to !== null) void send(to, view.switches?.restarts === true ? consent : {});
        },
      };
    },
    /** Another work item shows: a refusal or preview of another session is not shown. */
    reset(): void {
      if (slice.get().refused !== null || slice.get().preview !== null) set({ refused: null, preview: null });
    },
  };
}
