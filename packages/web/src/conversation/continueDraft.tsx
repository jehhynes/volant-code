// Continue in another harness…: a draft of the `continue` kind (kindDrafts.ts) in the shown work item. Its box holds the note for the new
// session; its chip the harness and model to continue on, from the server's preview (`handoff-preview`), which counts the note in the part the
// new session reads first and is asked again once typing stops; its button's tooltip says what Continue writes, stops and leaves out; its note
// shows only why Continue cannot go, such as a target that does not
// fit, or how its send is going. Continue sends `handoff`, which writes the conversation to a file, stops the session and starts the new one. The
// `continueDraft` slice holds the preview and the target chosen; only this module writes it.
import { HANDOFF, HANDOFF_PREVIEW } from "@volant/shared/routes/handoffRoutes";
import type {
  HandoffPreview,
  HandoffTarget,
} from "@volant/shared/routes/handoffRoutes";
import { ITEM_SESSION_STOP_MS } from "@volant/shared/routes/newSessionRoutes";
import { transient } from "../connection/request.js";
import type { SelectionSlice } from "../shell/selection.js";
import type { Store } from "../shell/store.js";
import { ChoiceChip } from "./choiceChip.js";
import type { ComposerServer } from "./composerServer.js";
import type {
  DraftKindSpec,
  DraftOutcome,
  KindDrafts,
  ShownDraft,
} from "./kindDrafts.js";
import { SEND_RETRY_MS } from "./messageSends.js";
import type { SessionSlice } from "./sessionSlice.js";

export interface ContinueDraftState {
  /** The work item whose draft shows, by its key; null with none. */
  readonly item: string | null;
  /** The note the last preview was asked with, and its answer or why none came; null while none was asked. */
  readonly preview: {
    readonly note: string;
    readonly answer: Readonly<HandoffPreview> | null;
    readonly error: string | null;
  } | null;
  /** The target the operator chose, by ID; null for the preview's first that fits. */
  readonly chosen: string | null;
}

/** How long after the last keystroke the preview is asked again with the note. */
export const PREVIEW_AFTER_MS = 600;

const EMPTY: ContinueDraftState = { item: null, preview: null, chosen: null };

/** Continue's tooltip: what it does. */
const WHAT =
  "Continue in the chosen harness (Enter). Writes this conversation's messages and tool calls, one line each, to a file, leaving out tool results and attached files; then stops this session and starts the chosen one, which reads the file first.";

/** Adds the `continueDraft` slice to the store and Continue in another harness…'s kind to the composer's drafts. */
export function continueDraft(
  store: Store,
  server: Pick<ComposerServer, "callRoute" | "callRetrying">,
  session: Pick<SessionSlice, "scope">,
  selection: Pick<
    SelectionSlice,
    "choice" | "latest" | "followCurrent" | "wanted"
  >,
  drafts: KindDrafts,
  keyOf: (workItemId: number) => string,
  timers: {
    setTimeout(run: () => void, ms: number): unknown;
    clearTimeout(timer: unknown): void;
  } = {
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (timer) =>
      clearTimeout(timer as ReturnType<typeof setTimeout>),
  },
) {
  const slice = store.own<"continueDraft", ContinueDraftState>(
    "continueDraft",
    EMPTY,
  );
  const set = (change: Partial<ContinueDraftState>): void =>
    slice.set({ ...slice.get(), ...change });
  let waiting: unknown = null;
  /** The shown work item's key while it is `item`'s, so a preview or a send never goes for another. */
  const shownIs = (item: string): boolean => {
    const id = session.scope()?.workItemId;

    return id != null && keyOf(id) === item;
  };
  /** Asks the preview for `item` with `note`; an answer applies only while the same draft and note are the last asked. */
  const ask = (item: string, note: string): void => {
    const scope = session.scope();

    if (scope === null || !shownIs(item)) return;

    const asked = { note, answer: null, error: null };

    set({ preview: asked });
    void server
      .callRoute(HANDOFF_PREVIEW, {
        scopeGen: scope.scopeGen,
        ...(note.trim() === "" ? {} : { note: note.trim() }),
      })
      .then((answer) => {
        // Only the last preview asked applies, also over a draft cancelled and opened again with the same note.
        if (slice.get().preview !== asked) return;

        set({
          preview: {
            note,
            answer: "value" in answer ? answer.value : null,
            error:
              "value" in answer
                ? null
                : String(
                    answer.failed.body["error"] ??
                      `The conversation could not be read (status ${answer.failed.status}).`,
                  ),
          },
        });
      });
  };
  /** The target Continue goes to: the one chosen while the preview lists it, else the preview's first that fits. */
  const target = (): HandoffTarget | null => {
    const { preview, chosen } = slice.get();
    const targets = preview?.answer?.targets ?? [];

    return (
      targets.find((one) => one.id === chosen) ??
      targets.find((one) => one.id === preview?.answer?.chosen) ??
      null
    );
  };
  /** Why Continue cannot go now; null when it can. */
  const problem = (): string | null => {
    const preview = slice.get().preview;

    if (preview === null || (preview.answer === null && preview.error === null))
      return "Reading the conversation…";
    if (preview.error !== null) return preview.error;
    if (preview.answer!.targets.length === 0)
      return "No other harness is ready.";

    const chosen = target();

    return chosen === null
      ? "Choose a harness and model."
      : chosen.fits
        ? null
        : chosen.text;
  };

  const spec: DraftKindSpec = {
    kind: "continue",
    label: "Note for the new session",
    placeholder: () => "Note for the new session (optional)",
    button: (shown) => ({
      label: "Continue",
      title: WHAT,
      hidden: shown.phase !== "editing",
    }),
    note: (shown) => {
      const why = problem();
      const text =
        shown.phase === "sending"
          ? "Continuing…"
          : shown.phase === "unknown"
            ? (shown.error ??
              "The server did not answer, so the new session may have started.")
            : (shown.error ?? why);
      const spins =
        shown.phase === "sending" ||
        (shown.error === null && why === "Reading the conversation…");

      if (text === null) return null;

      return (
        <div class="session-note continue-note" role="status">
          <span
            class={`codicon codicon-${spins ? "loading codicon-modifier-spin" : "warning"} state-icon tone-${spins ? "muted" : "attention"}`}
            aria-hidden="true"
          ></span>
          <span class="session-note-text">{text}</span>
        </div>
      );
    },
    cancel: (shown, controls) => ({
      disabled: shown.phase === "sending",
      press: controls.cancel,
    }),
    chips: (shown) => {
      const targets = slice.get().preview?.answer?.targets ?? [];

      if (targets.length === 0) return null;

      return (
        <ChoiceChip
          name="Continue on"
          icon="arrow-swap"
          action="continue-target"
          values={targets.map((one) => ({
            value: one.id,
            label: `${one.harnessLabel} · ${one.modelLabel}`,
            note: null,
            ...(one.fits ? {} : { disabled: "Does not fit" }),
          }))}
          chosen={target()?.id ?? null}
          frozen={shown.phase !== "editing"}
          onChoose={(value) => {
            set({ chosen: value });
            drafts.keepFields();
          }}
        />
      );
    },
    dictates: true,
    // The note is optional; Continue waits for a preview of the note as typed, whose target fits.
    ready: (_shown, text) =>
      problem() === null && slice.get().preview?.note.trim() === text.trim(),
    async send(shown: ShownDraft, text: string): Promise<DraftOutcome> {
      const item = shown.target.item;
      const chosen = target();
      const note = text.trim() || null;
      const chosenBefore = selection.choice();

      if (chosen === null) return { refused: "Choose a harness and model." };

      // Each try names the work item the draft is for: one after the page moved to another goes with a scope generation the server refuses.
      const answer = await server.callRetrying(
        HANDOFF,
        () => ({
          scopeGen: shownIs(item) ? session.scope()!.scopeGen : -1,
          opId: shown.opId,
          harness: chosen.harness,
          model: chosen.model,
          note,
        }),
        ITEM_SESSION_STOP_MS + SEND_RETRY_MS,
      );

      if ("value" in answer) {
        // The server shows the new session, unless the operator chose another session or work item while it was sent.
        if (
          selection.wanted() !== null &&
          keyOf(selection.wanted()!) === item &&
          selection.latest(chosenBefore)
        ) {
          selection.followCurrent();
        }

        return { done: true };
      }

      const error = String(
        answer.failed.body["error"] ?? "Continue did not work.",
      );

      return transient(answer.failed.failure)
        ? { unknown: error }
        : { refused: error };
    },
    dropsOnLeave: true,
    typed(text) {
      const item = slice.get().item;

      if (item === null) return;
      if (waiting !== null) timers.clearTimeout(waiting);
      waiting = timers.setTimeout(() => {
        waiting = null;
        if (
          slice.get().item === item &&
          slice.get().preview?.note.trim() !== text.trim()
        )
          ask(item, text);
      }, PREVIEW_AFTER_MS);
    },
    opened(shown, kept) {
      const chosen = kept?.fields["target"];

      slice.set({
        item: shown.target.item,
        preview: null,
        chosen: typeof chosen === "string" ? chosen : null,
      });
      // A new draft's box is empty: `text()` still holds the reply it replaces.
      ask(shown.target.item, kept?.text ?? "");
    },
    fields: () =>
      slice.get().chosen === null ? {} : { target: slice.get().chosen },
    closed: () => {
      if (waiting !== null) timers.clearTimeout(waiting);
      waiting = null;
      slice.set(EMPTY);
    },
  };

  drafts.register(spec);

  return { get: slice.get, subscribe: slice.subscribe };
}

export type ContinueDraft = ReturnType<typeof continueDraft>;
