// The running session's model chip in the composer's toolbar: the Harness and model selector scoped to the session's harness, which switches its
// model, effort and speed within the session from the next turn (`switch-model`), shows a switch its harness keeps for the next message with
// Undo, and a refusal with Retry. For a harness whose modes switch, its Runs as line switches the session's mode (`switch-mode`), offering to
// end background work when that is why it was refused. Its lists come from `HARNESS_LIST`, read once for each connection that shows a session
// with a model. The `modelChip` slice holds the lists read, the requests on their way and the last refusals; only this module writes it.
import type { ComponentProps } from 'preact';
import type { ModelPreference, ModelRef, SwitchRequest } from '@volant/shared/models';
import { HARNESS_LIST } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessDescriptor, HarnessList } from '@volant/shared/routes/newSessionRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { SWITCH_MODE, SWITCH_MODEL } from '@volant/shared/routes/sessionInputRoutes';
import { REFUSAL } from '@volant/shared/routes/route';
import type { SessionMode } from '@volant/shared/sessionMode';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { PageKey } from '../connection/environment.js';
import { ModelPicker } from '../models/modelPicker.js';
import type { RunsAs } from '../models/modelPicker.js';
import { choiceText } from '../models/pickerRows.js';
import type { PickerHarness } from '../models/pickerRows.js';
import type { Store } from '../shell/store.js';
import type { ComposerServer } from './composerServer.js';
import type { SessionSlice } from './sessionSlice.js';

export interface ModelChipState {
  /** The harness lists read for a connection's page key; null before the first read and while one is on its way. */
  readonly lists: { readonly key: PageKey | null; readonly answer: Listed | null } | null;
  /** The session whose switch is on its way. */
  readonly busy: string | null;
  /** The last refused switch, kept for its session and launch, with what it asked for, which Retry sends again. */
  readonly refused: { readonly sessionId: string; readonly launch: string | null; readonly error: string; readonly to: Readonly<SwitchRequest> | null } | null;
  /** The session whose mode switch is on its way. */
  readonly modeBusy: string | null;
  /** The last refused mode switch, kept for its session and launch; `background` when ending the session's background work would let it go. */
  readonly modeRefused: { readonly sessionId: string; readonly launch: string | null; readonly error: string; readonly to: SessionMode; readonly background: boolean } | null;
}

/** What the chip keeps of the harness lists: the harnesses' marks and their model lists. */
interface Listed {
  readonly harnesses: ReadonlyArray<Readonly<HarnessDescriptor>>;
  readonly lists: Readonly<NonNullable<HarnessList['lists']>>;
}

const EMPTY: ModelChipState = { lists: null, busy: null, refused: null, modeBusy: null, modeRefused: null };

/** Why an earlier session's chip switches nothing: the route takes the work item's current session only. */
export const EARLIER_READ_ONLY = "Only the work item's current session switches its model here.";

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

/** Adds the `modelChip` slice to the store. It reads the session shown, its scope and the page key. */
export function modelChip(store: Store, server: Pick<ComposerServer, 'callRoute' | 'newOp'>, session: Pick<SessionSlice, 'scope' | 'session'>, connection: Pick<ConnectionSlice, 'connected' | 'key'>) {
  const slice = store.own<'modelChip', ModelChipState>('modelChip', EMPTY);
  const send = async (to: SwitchRequest | null): Promise<void> => {
    const shown = session.session();

    if (shown === null || slice.get().busy !== null || !connection.connected()) return;

    const launch = shown.launch;

    slice.set({ ...slice.get(), busy: shown.id, refused: null });

    const answer = await server.callRoute(SWITCH_MODEL, { scopeGen: session.scope()?.scopeGen ?? -1, opId: server.newOp(), sessionId: shown.id, launch, to });

    slice.set({ ...slice.get(), busy: null, refused: 'value' in answer ? null : { sessionId: shown.id, launch, error: String(answer.failed.body['error'] ?? 'The session did not switch.'), to } });
  };

  /** Switches the session shown to `to`, ending its background work only when the operator agreed to after a refusal. */
  const switchMode = async (to: SessionMode, endsBackgroundWork: boolean): Promise<void> => {
    const shown = session.session();

    if (shown === null || slice.get().modeBusy !== null || !connection.connected()) return;

    const launch = shown.launch;

    slice.set({ ...slice.get(), modeBusy: shown.id, modeRefused: null });

    const answer = await server.callRoute(SWITCH_MODE, { scopeGen: session.scope()?.scopeGen ?? -1, opId: server.newOp(), sessionId: shown.id, to, ...(endsBackgroundWork ? { endsBackgroundWork: true } : {}) });

    slice.set({
      ...slice.get(),
      modeBusy: null,
      modeRefused: 'value' in answer ? null : { sessionId: shown.id, launch, error: String(answer.failed.body['error'] ?? 'The session was not switched.'), to, background: answer.failed.body['code'] === REFUSAL.backgroundWork },
    });
  };
  /** The Runs as line of a session whose harness switches modes; undefined for any other. */
  const runsAs = (shown: NonNullable<ReturnType<SessionSlice['session']>>): RunsAs | undefined => {
    const switchTo = shown.modes.switchTo;

    if (switchTo === null || shown.conversation === 'none') return undefined;

    const { modeBusy, modeRefused } = slice.get();
    const refused = modeRefused !== null && modeRefused.sessionId === shown.id && modeRefused.launch === shown.launch ? modeRefused : null;
    const label = switchTo === 'terminal' ? 'run in the terminal' : 'run structured';

    return {
      mode: switchTo === 'terminal' ? 'structured' : 'terminal',
      refusal: modeBusy === shown.id ? 'Switching…' : shown.modes.switchRefusal,
      note:
        refused === null ? null : (
          <>
            <span class="codicon codicon-warning mp-warn" aria-hidden="true"></span>
            <span>{refused.error}</span>
            {refused.background ? (
              <button type="button" class="dialog-button emphasis danger" data-action={`switch-${refused.to}-ending-work`} onClick={() => void switchMode(refused.to, true)}>
                End background work and {label}
              </button>
            ) : null}
          </>
        ),
      set: (to) => void switchMode(to, false),
    };
  };

  return {
    subscribe: slice.subscribe,
    /** Reads the harness lists once for the page key, when the session shown has a model to show. */
    follow(): void {
      const key = connection.key();
      const lists = slice.get().lists;

      if (session.session()?.model === undefined || !connection.connected() || (lists !== null && lists.key === key)) return;

      slice.set({ ...slice.get(), lists: { key, answer: null } });
      void server.callRoute(HARNESS_LIST, {}).then((answer) => {
        if (slice.get().lists?.key === key) slice.set({ ...slice.get(), lists: { key, answer: 'value' in answer ? { harnesses: answer.value.harnesses, lists: answer.value.lists ?? {} } : null } });
      });
    },
    /** The chip for the session shown, null for one with no model to show. */
    chip(): ComponentProps<typeof ModelPicker> | null {
      const shown = session.session();
      const view = shown?.model;
      const harness = shown?.harness;

      if (shown === null || view === undefined || harness === undefined) return null;

      const { lists, busy, refused: last } = slice.get();
      const answer = lists?.key === connection.key() ? lists.answer : null;
      const mark = answer?.harnesses.find((one) => one.id === harness) ?? { id: harness, label: harness, icon: '' };
      const harnesses: PickerHarness[] = [{ id: harness, mark, list: answer?.lists[harness] ?? null }];
      const value = chipValue(view, harness);
      const running = choiceText({ harness, model: view.requested ?? (view.model === null ? 'default' : { id: view.model }) }, harnesses).model;
      const refused = last !== null && last.sessionId === shown.id && last.launch === shown.launch ? last : null;
      const waiting = view.pending === null ? null : choiceText(value, harnesses);
      const note =
        refused !== null ? (
          <>
            <span class="codicon codicon-warning mp-warn" aria-hidden="true"></span>
            <span>{refused.error}</span>
            <button type="button" class="mp-link" onClick={() => void send(refused.to)}>
              Retry
            </button>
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

      return {
        harnesses,
        value,
        inherited: null,
        scope: harness,
        variant: 'chip',
        speeds: view.switches?.speed === true,
        disabled: !connection.connected(),
        ...(view.readOnly === null && session.scope()?.earlier !== true ? {} : { readOnly: view.readOnly ?? EARLIER_READ_ONLY }),
        ...(view.pending === null ? {} : { before: running }),
        ...(refused === null ? {} : { warning: refused.error }),
        runsAs: runsAs(shown),
        note,
        onChange: (next) => {
          const to = busy === null ? switchOf(value, next) : null;

          if (to !== null) void send(to);
        },
      };
    },
    /** Another work item shows: a refusal of another session is not shown. */
    reset(): void {
      if (slice.get().refused !== null || slice.get().modeRefused !== null) slice.set({ ...slice.get(), refused: null, modeRefused: null });
    },
  };
}
