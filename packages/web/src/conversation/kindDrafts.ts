// The composer's drafts of kinds other than the reply, such as New session in this work item… and a start, each kept on the device apart from
// the reply and from each other (drafts.ts). The `kindDraft` slice holds the one shown; only this module writes it and the kept drafts of these kinds. Each
// kind's spec, added with `register`, decides the composer's note, its chips, its model chip, its Cancel, its box's name and placeholder, its button, whether the box can be
// sent, and what a send does; this module gives every kind the same draft rules: one send at a time with the draft's opId, read-only from the
// send until its answer, even over a reload; kept with why when refused, with a new opId for the next send, since the server keeps a refusal
// by its opId; and, with no answer, read-only until Cancel drops it. Nothing is sent
// again by itself: the server keeps an operation by its sign-in, which the page cannot tell has stayed the same, so a send again could be taken
// as new.
import type { SessionFile } from '@volant/shared/routes/newSessionRoutes';
import type { ComponentProps, VNode } from 'preact';
import type { ModelPicker } from '../models/modelPicker.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { Store } from '../shell/store.js';
import type { DraftKind, DraftTarget, KeptDraft } from './drafts.js';
import { emptyDraft, keepKindDraft, keepOpenKind, keptDraft, openKind } from './drafts.js';

/** A kind of draft other than the reply. */
export type OtherKind = Exclude<DraftKind, 'reply'>;
/** A draft target of a kind other than the reply. */
export type OtherTarget = DraftTarget;
/**
 * A draft's send: done, refused with why, or no answer, so whether it went is unknown. With `stays`, a draft done shows read-only until its owner
 * goes, as a pool ticket's does until the list has its work item.
 */
export type DraftOutcome = { readonly done: true; readonly stays?: true } | { readonly refused: string } | { readonly unknown: string };

/** The draft shown: what it is for, the opId its sends keep, and whether it is being edited, on its way, or sent with no answer yet. */
export interface ShownDraft {
  readonly target: OtherTarget;
  readonly opId: string;
  readonly phase: 'editing' | 'sending' | 'unknown';
  /** Why its last send was refused or went unanswered; null for none. */
  readonly error: string | null;
}

/** What the composer's note and chips can do with the draft shown. */
export interface DraftControls {
  /** Drops the draft and goes back to the reply as it was. */
  cancel(): void;
  /** Puts the focus back in the box, as after a choice in the note. */
  focus(): void;
  /** The box's text. */
  text(): string;
  /** Puts `text` in the box in place of what it holds, keeps it, and focuses the box. */
  setText(text: string): void;
}

/** Cancel in a draft's row: what a press does, and whether it waits, as while a send is on its way. */
export interface DraftCancel {
  readonly disabled: boolean;
  press(): void;
}

/** A kind's part of the composer while its draft shows. */
export interface DraftKindSpec {
  readonly kind: OtherKind;
  /** The box's accessible name, or what gives it for the draft shown. */
  readonly label: string | ((draft: ShownDraft) => string);
  placeholder(draft: ShownDraft): string;
  /**
   * The composer's button: null keeps Send's arrow; else one named for what it does, such as Start, Continue or Save, drawn as Send's arrow
   * where `arrow` says so and else as its name, left out while `hidden`.
   */
  button(draft: ShownDraft): { readonly label: string; readonly title: string; readonly hidden?: boolean; readonly arrow?: boolean } | null;
  /** The note above the composer, only for something the operator needs to know, such as a problem or a send on its way; null for none. */
  note(draft: ShownDraft, controls: DraftControls): VNode | null;
  /** The chips in the row above the composer; null for none. */
  chips(draft: ShownDraft, controls: DraftControls): VNode | null;
  /** The Model and harness chip in the composer, where a reply has its own; null or left out for none. */
  model?(draft: ShownDraft): ComponentProps<typeof ModelPicker> | null;
  /** Cancel at the end of the chips' row, and whether it waits; null for none now. */
  cancel(draft: ShownDraft, controls: DraftControls): DraftCancel | null;
  /** Whether the box takes dictation: the mic and a hold, whose release sends as in a reply. */
  readonly dictates: boolean;
  /** Whether the box takes pasted, picked or dropped files for the first message now, which `send` gets; none when left out. */
  attaches?(draft: ShownDraft): boolean;
  /** Whether the box's text, with dictated words that may still change, can be sent now. */
  ready(draft: ShownDraft, text: string, files: number): boolean;
  /** Sends the draft with its opId and the fields kept with it, so the server acts once however often the send arrives. */
  send(draft: ShownDraft, text: string, dictated: boolean, files: SessionFile[]): Promise<DraftOutcome>;
  /** The operator's choices `send` reads besides the text and files, as plain data, which tell a Send that waited whether they changed. */
  choices?(draft: ShownDraft): unknown;
  /** Whether the page choosing another work item or session drops the draft, as it does New session in this work item…'s. */
  readonly dropsOnLeave: boolean;
  /** Whether an empty box goes only from the button, not from Enter or a hold's release, as the list header's New session's. */
  readonly emptyByButton?: boolean;
  /** The draft's files changed, by an attach or a remove, while it shows. */
  filesChanged?(): void;
  /** The box's text changed, as by typing or dictation, while the draft shows. */
  typed?(text: string): void;
  /** The box's text of a new draft, such as an ad-hoc work item's saved prompt for its start; empty when left out. */
  initialText?(draft: ShownDraft): string;
  /** The draft shows, new with no kept draft, or kept; `text` gives the box's text when an answer it waits for comes. */
  opened(draft: ShownDraft, kept: KeptDraft | undefined, text: () => string): void;
  /** The kind's choices to keep on the device with the draft; null keeps none. */
  fields(): Readonly<Record<string, unknown>> | null;
  /** The draft no longer shows. */
  closed(): void;
}

/** Adds the `kindDraft` slice to the store. `connected` says whether a send can go. */
export function kindDrafts(store: Store, newOp: () => string, connection: Pick<ConnectionSlice, 'connected'>) {
  const slice = store.own<'kindDraft', ShownDraft | null>('kindDraft', null);
  const specs = new Map<OtherKind, DraftKindSpec>();
  /** The opIds of the sends on their way. */
  const onTheirWay = new Set<string>();
  const specOf = (draft: ShownDraft | null): DraftKindSpec | null => (draft === null ? null : (specs.get(draft.target.kind) ?? null));
  const update = (change: Partial<ShownDraft>): void => {
    const draft = slice.get();

    if (draft !== null) {
      slice.set({ ...draft, ...change });
    }
  };
  /** Whether the draft shown is `target`'s with `opId`, however often it was shown again since its send. */
  const showing = (target: OtherTarget, opId: string): boolean => {
    const draft = slice.get();

    return draft !== null && draft.opId === opId && draft.target.kind === target.kind && draft.target.item === target.item;
  };
  /** Keeps a draft with `change` over what is kept, the kind's fields as they are now, and its opId. */
  const write = (draft: ShownDraft, change: Partial<KeptDraft>): void => {
    const kept = keptDraft(draft.target) ?? emptyDraft(draft.opId);

    keepKindDraft(draft.target, { ...kept, fields: specOf(draft)?.fields() ?? {}, ...change, opId: draft.opId });
  };
  const close = (): void => {
    const spec = specOf(slice.get());

    slice.set(null);
    spec?.closed();
  };
  /** A kept draft as it shows: read-only while its send is on its way from this page, or was sent with no answer. */
  const shownFrom = (target: OtherTarget, kept: KeptDraft): ShownDraft => ({ target, opId: kept.opId, phase: onTheirWay.has(kept.opId) ? 'sending' : kept.sent ? 'unknown' : 'editing', error: null });
  /** Shows `draft`, kept as `kept`. */
  const show = (draft: ShownDraft, kept: KeptDraft | undefined, text: () => string): void => {
    slice.set(draft);
    specOf(draft)!.opened(draft, kept, text);
  };
  /**
   * Settles `target`'s send with `opId` by its answer: done, its draft goes; refused, it is editable again with why; with no answer, it stays
   * read-only, kept as sent. A newer draft of the target, with another opId, stays as it is. True when the draft shown went.
   */
  const finish = (target: OtherTarget, opId: string, outcome: DraftOutcome): boolean => {
    const kept = keptDraft(target);

    // A refused send's next try is a new operation: the server answers a repeated opId with its first answer.
    const next = 'refused' in outcome ? newOp() : opId;

    if (kept?.opId === opId) {
      keepKindDraft(target, 'done' in outcome ? null : { ...kept, opId: next, sent: 'unknown' in outcome });
    }

    if (!showing(target, opId)) {
      return false;
    }

    if ('done' in outcome) {
      if (outcome.stays === true) return false;
      close();
      return true;
    }

    update('refused' in outcome ? { opId: next, phase: 'editing', error: outcome.refused } : { phase: 'unknown', error: outcome.unknown });
    return false;
  };
  /** Sends the draft shown with `text`; true when it went, so the box takes the owner's reply again. `settled` takes the answer, whatever shows by then. */
  const sendNow = async (text: string, files: SessionFile[], settled?: (outcome: DraftOutcome) => void): Promise<boolean> => {
    const draft = slice.get()!;
    const spec = specOf(draft)!;

    // Kept as sent before it goes, so a reload before its answer shows it read-only, not editable while it may have gone.
    update({ phase: 'sending', error: null });
    write(draft, { text, sent: true });
    onTheirWay.add(draft.opId);

    const outcome = await spec.send(slice.get()!, text, keptDraft(draft.target)?.dictated === true, files);

    onTheirWay.delete(draft.opId);
    settled?.(outcome);
    return finish(draft.target, draft.opId, outcome);
  };

  return {
    get: (): ShownDraft | null => slice.get(),
    subscribe: slice.subscribe,
    /** The spec of the kind shown; null while the reply shows. */
    spec: (): DraftKindSpec | null => specOf(slice.get()),
    /** Adds a kind's spec, so its drafts can show. */
    register(spec: DraftKindSpec): void {
      specs.set(spec.kind, spec);
    },
    /** Whether a draft shows for an owner, its work item's key, of `kind` when given. */
    drafting: (owner: string | null, kind?: OtherKind): boolean => {
      const draft = slice.get();

      return draft !== null && owner !== null && draft.target.item === owner && (kind === undefined || draft.target.kind === kind);
    },
    /** Whether the draft shown is on its way or waits for an answer, so it is read-only and cannot be sent again. */
    frozen: (): boolean => slice.get() !== null && slice.get()!.phase !== 'editing',
    /**
     * Opens a draft of `target` in place of the one shown, which stays kept unless its target is the same: the one kept for it, unless `fresh`,
     * else a new one with a new opId and its kind's first text; answers its text. Not while the draft shown is on its way or waits for an answer.
     */
    open(target: OtherTarget, text: () => string, fresh = true): string | undefined {
      if (!specs.has(target.kind) || (slice.get()?.phase ?? 'editing') !== 'editing') {
        return undefined;
      }

      close();

      const kept = fresh ? undefined : keptDraft(target);

      if (kept !== undefined) {
        keepOpenKind(target.item, target.kind);
        show(shownFrom(target, kept), kept, text);
        return kept.text;
      }

      const draft: ShownDraft = { target, opId: newOp(), phase: 'editing', error: null };
      const first = specs.get(target.kind)!.initialText?.(draft) ?? '';

      keepKindDraft(target, { ...emptyDraft(draft.opId), text: first });
      keepOpenKind(target.item, target.kind);
      show(draft, undefined, text);
      write(slice.get()!, {});
      return first;
    },
    /**
     * Another owner shows: the draft of another owner goes from view, and the draft of the kind the owner showed last, as before a
     * reload, shows again with its opId, read-only when it was sent with no answer; answers its text then.
     */
    follow(owner: string | null, text: () => string): string | undefined {
      const draft = slice.get();

      if (draft !== null && draft.target.item !== owner) {
        close();
      }

      const kind = owner === null || slice.get() !== null ? undefined : openKind(owner);
      const target = owner === null || kind === undefined || kind === 'reply' || !specs.has(kind) ? null : { item: owner, kind };
      const kept = target === null ? undefined : keptDraft(target);

      if (target === null || kept === undefined) {
        return undefined;
      }

      show(shownFrom(target, kept), kept, text);
      return kept.text;
    },
    /** Keeps the draft shown with the box's text; not while it is read-only, as its text is the one sent. */
    keep(text: string): void {
      const draft = slice.get();

      if (draft !== null && draft.phase === 'editing') {
        write(draft, { text });
        specOf(draft)?.typed?.(text);
      }
    },
    /** Keeps the draft shown with its kind's fields as they are now; not while it is read-only, as its fields are the ones sent. */
    keepFields(): void {
      const draft = slice.get();

      if (draft !== null && draft.phase === 'editing') {
        write(draft, {});
      }
    },
    /** Whether the draft shown's text holds dictated words. */
    dictated: (): boolean => {
      const draft = slice.get();

      return draft !== null && keptDraft(draft.target)?.dictated === true;
    },
    /** Marks the draft shown's text as holding dictated words, or not. */
    keepDictated(on: boolean): void {
      const draft = slice.get();

      if (draft !== null && draft.phase === 'editing') {
        write(draft, { dictated: on });
      }
    },
    /** Whether the draft shown can be sent with the box's text now. */
    ready(text: string, files = 0): boolean {
      const draft = slice.get();

      return draft !== null && draft.phase === 'editing' && connection.connected() && specOf(draft)!.ready(draft, text, files);
    },
    /**
     * Sends the draft shown, by Enter, the button or a hold's release alike, with its opId: read-only until the answer; done, it goes;
     * refused, it is editable again with why; with no answer, it stays read-only, kept as sent. True when the draft shown went, so the box takes
     * the owner's reply again.
     */
    async send(text: string, files: SessionFile[] = [], settled?: (outcome: DraftOutcome) => void): Promise<boolean> {
      const draft = slice.get();

      if (draft === null || draft.phase !== 'editing' || !connection.connected() || !specOf(draft)!.ready(draft, text, files.length)) {
        return false;
      }

      return sendNow(text, files, settled);
    },
    /**
     * Cancel: the draft shown goes, and the box goes back to the reply; not while it is on its way. One sent with no answer goes too, whatever
     * became of its send. True when one went.
     */
    cancel(): boolean {
      const draft = slice.get();

      if (draft === null || draft.phase === 'sending') {
        return false;
      }

      // A newer draft of the target, kept by another page of this device, stays.
      if (keptDraft(draft.target)?.opId === draft.opId) {
        keepKindDraft(draft.target, null);
      }

      close();
      return true;
    },
    /**
     * The page chose another work item or session: a draft of a kind that goes then, such as New session in this work item…'s, goes unsent unless
     * it is read-only; any other stays kept and goes from view only when another owner shows (`follow`). True when the draft shown went.
     */
    leave(): boolean {
      const draft = slice.get();

      if (draft === null || !specOf(draft)!.dropsOnLeave) {
        return false;
      }

      if (draft.phase === 'editing') {
        keepKindDraft(draft.target, null);
      }

      close();
      return true;
    },
  };
}

export type KindDrafts = ReturnType<typeof kindDrafts>;
