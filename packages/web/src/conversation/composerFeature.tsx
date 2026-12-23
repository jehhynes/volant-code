// The composer of the shown work item: what its box holds and what each of its controls does. The `composer`
// slice holds the work item whose draft the box holds, its text, the live words, whether a message is on its way and what was not sent; only
// this module writes it. It follows the session shown and the connection from their slices, and draws the composer again on each change of
// them, of its own slice or of its parts' slices. Its parts keep their own work: the kept drafts (drafts.ts), the sends (messageSends.ts), the
// attached files (attachments.tsx) and files dropped on the page (fileDrop.ts), dictation (dictation.ts), the `@` and `/` list
// (composerList.ts), the context meter's menu (contextMenu.ts), and the drafts of other kinds than the reply (kindDrafts.ts), such as New session
// in this work item…'s (newSessionDraft.ts) and a not-started work item's start (startDraft.tsx), each kind deciding the note, the chips, the
// box's name, the button and the send while it shows.
import type { SessionChoice } from '@volant/shared/models';
import { createRef } from 'preact';
import type { VNode } from 'preact';
import { useLayoutEffect } from 'preact/hooks';
import type { MessageView } from '@volant/shared/routes/conversationRoutes';
import { MAX_SESSION_FILE_BYTES, MAX_SESSION_FILES } from '@volant/shared/routes/newSessionRoutes';
import type { HarnessDescriptor, SessionFile } from '@volant/shared/routes/newSessionRoutes';
import { INTERRUPT } from '@volant/shared/routes/sessionInputRoutes';
import type { Restart } from '@volant/shared/routes/sessionInputRoutes';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { selectedKey } from '../connection/environment.js';
import { Confirm } from '../dialogs/confirm.js';
import { mount } from '../shell/island.js';
import { soon } from '../shell/soon.js';
import type { PageLayoutSlice } from '../shell/pageLayout.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Store } from '../shell/store.js';
import { clipboardImages } from '../shell/clipboard.js';
import { clearToast, showToast } from '../shell/toast.js';
import type { Pool } from '../tabs/linksFeature.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import { attachments, previewed } from './attachments.js';
import type { Attached } from './attachments.js';
import type { CardLinks } from './cardLinks.js';
import { Composer, EARLIER_NOTES } from './composer.js';
import type { ComposerActions } from './composer.js';
import type { PlaceView } from './placeChip.js';
import { mentionOf } from '@volant/shared/fileMention';
import { composerInput } from './composerInput.js';
import { composerList } from './composerList.js';
import type { Chosen } from './composerList.js';
import type { ComposerServer } from './composerServer.js';
import { contextMenu } from './contextMenu.js';
import { modelChip } from './modelChip.js';
import type { ChoiceOutcome, ChoiceSend } from './modelChip.js';
import { Dictation, HIDDEN_STOP, SEND_CHANGED, SESSION_STOP } from './dictation.js';
import type { DictationEnd } from './dictation.js';
import { draftOf, isDictated, keepDictated, keepDraft, keptDraft } from './drafts.js';
import { kindDrafts } from './kindDrafts.js';
import type { DraftControls, DraftKindSpec, OtherKind, OtherTarget } from './kindDrafts.js';
import { fileDrop } from './fileDrop.js';
import { messageSends } from './messageSends.js';
import type { SendOutcome } from './messageSends.js';
import { newSessionDraft } from './newSessionDraft.js';
import { startDraft } from './startDraft.js';
import type { StartDraftOwners } from './startDraft.js';
import { quietVoice } from './pageVoice.js';
import { HOLD_LOST, holdLost, keyLostWhy, pressHold } from './pressHold.js';
import type { KeyCalls } from './pressHold.js';
import type { PageVoice, PressEnd } from './pageVoice.js';
import type { SessionSlice } from './sessionSlice.js';
import { arrived, sentMessage } from './sentMessage.js';
import { composerTaps } from './composerTaps.js';
import type { ComposerTapsPorts, TapControl, TapState } from './composerTaps.js';
import type { SentMessage } from './sentMessage.js';
import { appendWords, joinWords } from './voiceControls.js';
import type { MicHold, MicState } from './voiceControls.js';

/** What a hold of the mic released while the page is offline says. */
export const HOLD_OFFLINE = 'Hold to talk sent nothing: the page is offline. What you said stays in the box.';
/** How long the composer says a message sent from the History or Artifacts tab went. */
export const SENT_NOTE_MS = 4_000;
const SENT = 'Sent.';

/** A message's text given back while a send was on its way, put back once it answered. */
interface Held {
  readonly text: string;
  readonly error: string;
  readonly workItemId: string | null;
  readonly dictated: boolean;
}

/** A message on its way from the composer, with the work item whose box sent it. */
export interface ComposerSent extends SentMessage {
  readonly from: string | null;
}

/** The composer's state. */
export interface ComposerState {
  /** The key of the work item whose draft the box holds: its environment's ID with its own (`itemKey`). */
  readonly workItemId: string | null;
  readonly text: string;
  /** Dictated words that may still change. */
  readonly live: string;
  /** Whether a message is on its way: the box is read-only until the server answers, and taken, it empties. */
  readonly sending: boolean;
  /** The messages on their way, shown in the conversation from Send until the server shows its own (`withSent`). */
  readonly pending: readonly ComposerSent[];
  /** Whether the Sent line shows, for a message sent from another tab. */
  readonly sent: boolean;
  readonly dictation: MicState;
  /** Why a message of another work item was not sent, shown when the composer shows that work item again. */
  readonly errors: ReadonlyMap<string, string>;
  /** Messages given back while the composer was sending. */
  readonly held: readonly Held[];
  /**
   * A hold of the mic: `held`, its release sends the box; `away`, slid clearly away, its release keeps the words unsent; `key`, held with the
   * hold-to-talk key, its release sends the box and Esc cancels; null while none is.
   */
  readonly micHold: 'held' | 'away' | 'key' | null;
}

/** What the composer is given from outside the page's state. */
export interface ComposerPorts {
  readonly store: Store;
  /** The composer's host. */
  readonly host: HTMLElement;
  readonly server: ComposerServer;
  /** Ends its listeners, dictation and its timer with the page. */
  readonly signal: AbortSignal;
  /** The page's mics, one listening at a time, and the log of their ends; a group of its own with no log where left out. */
  readonly voice?: PageVoice;
  /** Where the tap diagnostics read a control's box and the element at a point; the browser's own where left out. */
  readonly taps?: Pick<ComposerTapsPorts, 'box' | 'hit'>;
}

/**
 * The owners of the page's state the composer follows: the session shown, with its scope; the connection;
 * the page's choice of a work item or session, which New session in this work item… and the `@` list consult, and the work item being opened,
 * which keeps its composer's place; the layout, whose phone list leaves the conversation; the tab choice, for where a send or a drop shows; the
 * question cards' chip, which the composer draws; and, built after it, the pool ticket shown, which has no conversation.
 */
export interface ComposerOwners {
  readonly session: Pick<SessionSlice, 'scope' | 'session' | 'items' | 'subscribe'>;
  readonly connection: Pick<ConnectionSlice, 'connected' | 'key' | 'state' | 'check' | 'subscribe'>;
  readonly selection: Pick<SelectionSlice, 'choice' | 'latest' | 'followCurrent' | 'wanted' | 'placeholder' | 'subscribe'>;
  readonly layout: Pick<PageLayoutSlice, 'listing' | 'maximized' | 'maximize' | 'subscribe'>;
  readonly tabs: Pick<TabCommands, 'homeShown' | 'homeChosen' | 'showHome'>;
  readonly cards: Pick<CardLinks, 'chip' | 'subscribe'>;
  readonly parts: () => { readonly links: { readonly pool: Pick<Pool, 'row'> } };
  /** Where the shown work item runs, for the reply composer's chip (`placeOf`); null while it would name nothing. */
  readonly place: () => PlaceView | null;
  /** The key of a work item of the shown environment (`itemKey`), which its draft, files and sends are kept by; its ID as text when left out. */
  readonly keyOf?: (workItemId: number) => string;
  /** The shown environment's registered harnesses, whose marks the model chip shows for one its harness list leaves out. */
  readonly harnesses?: () => readonly HarnessDescriptor[];
  /**
   * What a not-started work item's start draft reads: the selected work item's row and its changes, and the starts sent to other environments;
   * with none, no start draft shows.
   */
  readonly starting?: Pick<StartDraftOwners, 'row' | 'starts' | 'environment' | 'harnessListAt'> & Partial<Pick<StartDraftOwners, 'rowByKey' | 'clientOf' | 'picked'>> & { subscribe(listener: () => void): () => void };
  /**
   * The draft shown in the conversation's place (newSession.ts), the list header's New session or a pool ticket's start: the owner it is kept by
   * and its kind while it shows, which the composer follows before the work item shown; null while none shows.
   */
  readonly cover?: { owner(): string | null; kind(): 'new-work-item' | 'pool-start' | null; subscribe(listener: () => void): () => void };
  /** Whether the conversation shows something that takes no message in its session's place, as a subagent: the box takes no words, files or Send. */
  readonly viewOnly?: { shown(): boolean; subscribe(listener: () => void): () => void };
}

function encodeFile(file: File): Promise<SessionFile> {
  const name = (file.name || 'Pasted file').slice(0, 255);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name, base64: String(reader.result).split(',')[1]! });
    reader.onerror = () => reject(`${name} could not be read.`);
    reader.readAsDataURL(file);
  });
}

/** Adds the composer's slices to the store and draws it into its host. */
export function composerFeature(
  { store, host, server, signal, voice = quietVoice(), taps }: ComposerPorts,
  { session, connection, selection, layout, tabs, cards, parts, place, keyOf = String, harnesses, starting, cover, viewOnly }: ComposerOwners,
) {
  const slice = store.own<'composer', ComposerState>('composer', { workItemId: null, text: '', live: '', sending: false, pending: [], sent: false, dictation: 'off', errors: new Map(), held: [], micHold: null });
  /** The choice of another work item or session waiting for the operator to discard the draft's message (`mayLeave`); null with none. */
  const asking = store.own<'leaveAsk', (() => void) | null>('leaveAsk', null);
  const set = (change: Partial<ComposerState>): void => slice.set({ ...slice.get(), ...change });
  const shown = (): string | null => slice.get().workItemId;
  const text = (): string => slice.get().text;
  const box = createRef<HTMLTextAreaElement>();
  const meterHost = createRef<HTMLSpanElement>();
  let sentTimer: ReturnType<typeof setTimeout> | undefined;
  /** The work item of the message on its way from the box, null with none. */
  let sendingFrom: string | null = null;
  /** For the tap diagnostics (composerTaps.ts): how often a button acted (a send dispatched, a refusal shown or an interrupt sent). */
  let acted = 0;
  /** Which send turned `sending` on, and when. */
  let sendingSince: { path: 'reply' | 'choice'; at: number } | null = null;
  /** When a draw first found the draft shown on its way or waiting for an answer. */
  let frozenSince: number | null = null;
  /** How many draws started and finished, which differ after one that threw. */
  const draws = { started: 0, finished: 0 };
  const editing = composerInput();
  const withError = (workItemId: string, error: string | null): ReadonlyMap<string, string> => {
    const errors = new Map(slice.get().errors);

    if (error === null) {
      errors.delete(workItemId);
    } else {
      errors.set(workItemId, error);
    }

    return errors;
  };
  /** Shows why something was refused or failed in the toast, or with null hides a refusal shown there. */
  const showError = (error: string | null): void => {
    if (error === null) {
      clearToast('danger');
    } else {
      acted++;
      showToast(error);
    }
  };

  /** Says why a work item's message or file was refused: above its box now, or when it shows again. */
  const refuse = (workItemId: string | null, error: string): void => {
    if (workItemId === shown()) {
      showError(error);
    } else if (workItemId !== null) {
      set({ errors: withError(workItemId, error) });
    }
  };
  const sends = messageSends(server);
  /** Drops the messages sent whose own the server shows, and those `gone` names. */
  const settlePending = (gone: (one: ComposerSent) => boolean = () => false): void => {
    const pending = slice.get().pending;
    const kept = pending.filter((one) => !gone(one) && !(one.messageId !== null && arrived(one, session.items())));

    if (kept.length !== pending.length) {
      set({ pending: kept });
    }
  };
  /**
   * Sends a work item's message to the session shown (`MessageSends.send`), showing it in the conversation from now until the server shows its
   * own; one not sent goes from there at once.
   */
  const sendShown = async (
    from: string | null,
    current: { id: string; launch: string | null },
    text: string,
    command: boolean,
    dictated: boolean,
    choice: SessionChoice | null = null,
    consent: Restart = {},
    opId?: string,
  ): Promise<SendOutcome> => {
    acted++;
    const shown: ComposerSent = { ...sentMessage(session.items(), { sessionId: current.id, workItemId: session.scope()?.workItemId ?? null, text, origin: dictated ? 'voice' : 'typed', at: Date.now() }), from };

    set({ pending: [...slice.get().pending, shown] });

    const answer = await sends.send(from, () => session.scope()?.scopeGen ?? -1, { sessionId: current.id, launch: current.launch }, text, command, dictated, choice, consent, opId);

    set({ pending: slice.get().pending.flatMap((one) => (one.id !== shown.id ? [one] : 'taken' in answer ? [{ ...one, messageId: answer.taken }] : [])) });
    settlePending();
    return answer;
  };
  const files = attachments(store, server.requests, connection, refuse);
  const shownFiles = (): readonly Attached[] => (shown() === null ? [] : files.of(shown()!));
  const kinds = kindDrafts(store, server.newOp, connection);
  type DraftFile = { size: number; chip: Attached; encoded: SessionFile | null };
  /**
   * The files of each draft in this page, by its kind and work item, as its kept draft is: a start's stay while another work item shows and
   * go with its kept draft, when it is sent, cancelled or dropped.
   */
  const draftFilesBy = new Map<string, DraftFile[]>();
  let draftFileId = 0;
  const filesKey = (target: OtherTarget): string => `${target.kind}\n${target.item}`;
  /** The files of the draft shown; none while the reply shows. */
  const shownDraftFiles = (): readonly DraftFile[] => ((target) => (target === undefined ? [] : (draftFilesBy.get(filesKey(target)) ?? [])))(kinds.get()?.target);
  /** Puts `files` as the files of the draft keyed `key`, revoking the previews of those it drops. */
  const putDraftFiles = (key: string, files: DraftFile[]): void => {
    for (const { chip } of draftFilesBy.get(key) ?? []) if (chip.preview !== null && !files.some((one) => one.chip === chip)) URL.revokeObjectURL(chip.preview);
    if (files.length === 0) draftFilesBy.delete(key);
    else draftFilesBy.set(key, files);
  };
  const clearDraftFiles = (): void => {
    for (const key of [...draftFilesBy.keys()]) putDraftFiles(key, []);
  };
  // A draft that is no longer kept takes its files with it; checked after the change, as a draft that closes drops its kept draft after it.
  kinds.subscribe(() =>
    soon(() => {
      for (const key of [...draftFilesBy.keys()]) {
        const [kind, item] = key.split('\n') as [OtherKind, string];

        if (keptDraft({ item, kind }) === undefined) putDraftFiles(key, []);
      }
    }),
  );
  const newSession = newSessionDraft(store, server, session, selection, kinds, keyOf);
  const start = startDraft(
    store,
    server,
    {
      session,
      connection,
      row: starting?.row ?? (() => null),
      rowByKey: starting?.rowByKey ?? (() => null),
      starts: starting?.starts ?? null,
      environment: starting?.environment ?? (() => ''),
      keyOf,
      ...(starting?.harnessListAt === undefined ? {} : { harnessListAt: starting.harnessListAt }),
      ...(starting?.clientOf === undefined ? {} : { clientOf: starting.clientOf }),
      picked: starting?.picked ?? (() => undefined),
      // An answer the draft waited for fills its box while nothing was typed in it.
      fill: (typed) => {
        if (text().trim() === '') controls.setText(typed);
      },
      replaceText: (item, typed) => {
        if (other()?.kind !== 'start' || shown() !== item || kinds.frozen()) return;
        set({ text: typed });
        editing.changed(typed);
        keep();
      },
      files: (item) => draftFilesBy.get(filesKey({ item, kind: 'start' }))?.length ?? 0,
    },
    kinds,
  );
  /** A press of Start that waits for its draft's reads starts once they answer, unless the draft went or something other than a read stops it. */
  const startWhenRead = (): void => {
    const item = start.waiting();

    if (item === null) return;
    if (other()?.kind !== 'start' || shown() !== item || kinds.frozen()) return start.wait(null);
    if (canSend()) {
      start.wait(null);
      void submit();
    } else if (!start.reading(item)) start.wait(null);
  };

  start.subscribe(startWhenRead);
  /** The spec of the kind of draft the box holds for the work item shown, other than the reply; null for the reply. */
  const other = (): DraftKindSpec | null => (kinds.drafting(shown()) ? kinds.spec() : null);
  /** Whether the box's draft holds dictated words: its kind's draft's, or the work item's reply's. */
  const dictatedNow = (): boolean => (other() !== null ? kinds.dictated() : shown() !== null && isDictated(shown()!));
  /** Marks the box's draft as holding dictated words, or not. */
  const markDictated = (on: boolean): void => {
    if (other() !== null) {
      kinds.keepDictated(on);
    } else if (shown() !== null) {
      keepDictated(shown()!, on);
    }
  };
  /** The kind of draft the work item shown holds by itself (`StartDraftFeature.base`) when it was last followed: undefined while not known. */
  let lastBase: 'start' | null | undefined;
  /** The owner of the draft shown in the conversation's place; null with none. */
  const covered = (): string | null => cover?.owner() ?? null;
  /**
   * Shows the draft an owner holds by itself, the one kept for it or a new one: the draft in the conversation's place for its owner, or a work
   * item's start draft while it waits for Start; answers its text, else undefined.
   */
  const showBase = (item: string): string | undefined =>
    item === covered() ? kinds.open({ item, kind: cover!.kind()! }, text, false) : start.base(item) === 'start' ? kinds.open({ item, kind: 'start' }, text, false) : undefined;
  /** Puts the work item's own draft back in the box once a draft of another kind left: its start draft while it is not started, else its reply. */
  const restoreBox = (): void => {
    set({ text: shown() === null ? '' : (showBase(shown()!) ?? draftOf(shown()!)) });
    editing.reset();
    showError(null);
  };
  /** Drops a start draft being edited once its work item no longer waits for Start, as when it started elsewhere; true when one went. */
  const dropStale = (item: string): boolean => {
    const draft = kinds.get();

    return start.base(item) === null && draft !== null && draft.target.kind === 'start' && draft.target.item === item && draft.phase === 'editing' && kinds.cancel();
  };
  /**
   * Whether the box takes words, whether or not the page is connected now: the session shown takes messages, or the draft of another kind shown
   * takes dictation.
   */
  const takesWords = (): boolean => viewOnly?.shown() !== true && (other() !== null ? other()!.dictates && boxOff() === null : session.session()?.conversation === 'full');
  /** Why the draft of another kind shown takes no text now, its text kept (`DraftKindSpec.off`); null while it takes text. */
  function boxOff(): string | null {
    return other()?.off?.(kinds.get()!) ?? null;
  }
  /** Whether the box takes words now, which the mic shows for. */
  const talks = (): boolean => connection.connected() && takesWords();
  /** Whether the session shown takes a reply from the box now, which files, the context meter, `@` and `/` and the hold-to-talk button are for. */
  const replies = (): boolean => talks() && other() === null;
  const list = composerList(store, server, session, connection, selection, editing);
  const meter = contextMenu(store, server, session, connection, meterHost, signal);
  const models = modelChip(store, server, session, connection, selection, keyOf, harnesses, sends.opIdOf);
  /** The `@` picker and the `/` list follow the text before the caret. */
  const follow = (): Promise<void> => list.follow(text(), box.current?.selectionStart ?? text().length, other() !== null);
  /** What a Send that waits for dictation's last words was pressed for (`boxNow`), those words since included; null while none waits. */
  let pressed: string | null = null;
  /** What Send would send, and to whom, as it stands. */
  const boxNow = (): string => {
    const spec = other();
    const draft = spec === null ? [shownFiles().map((one) => one.id), models.pending()] : [shownDraftFiles().map((one) => one.chip.id), kinds.get()!.opId, spec.choices?.(kinds.get()!)];

    return JSON.stringify([shown(), session.session()?.id, session.session()?.launch, text(), draft]);
  };
  // Dictation into the box; while it is on, the composer shows on every tab, so you see that it is on.
  const dictation = new Dictation({
    provider: voice.provider,
    lang: () => navigator.language,
    interim: (words) => set({ live: words }),
    final: (words) => {
      const element = box.current;
      const workItemId = shown();

      if (workItemId === null) {
        return;
      }

      // Heard words join the end of the box, and the caret and selection stay where they were; with no box drawn, or one off, the end of its text.
      const typed = element === null || boxOff() !== null ? joinWords(text(), words) : appendWords(element, words);

      const waits = pressed !== null && pressed === boxNow();

      markDictated(true);
      // The box's text first, so drawing it keeps the words and the selection; an open list was for the text before the words.
      set({ text: typed });
      if (waits) pressed = boxNow();
      editing.changed(typed);
      list.close();
      keep();
    },
    state: () => slice.get().dictation,
    set: (mic) => mic !== slice.get().dictation && set({ dictation: mic }),
    failed: (error) => showError(error),
    notice: (message) => showError(message),
    problem: (problem, trace) => voice.problem(holding === null ? 'composer' : 'hold', problem, trace),
    ended: (end) => {
      const hold = holding;

      // Dictation that paused by itself leaves the hold held, so its cancel still puts the box back.
      if (end.reason !== 'paused') {
        holding = null;
      }

      voice.report(hold === null ? 'composer' : 'hold', end, hold?.press);
      hold?.ended(end.reason);
    },
  });
  /**
   * The mic's hold dictating into the box, until the hold ends: what it is told of the end of its dictation, or of a Send that took its words,
   * and the press that ends it, for the log.
   */
  let holding: { ended(reason: DictationEnd['reason']): void; press?: PressEnd | undefined } | null = null;
  /** Ends dictation at once, its words still being heard added to the box, as when another of the page's mics starts. */
  const finishMine = (): void => dictation.finish('other-mic');

  signal.addEventListener('abort', voice.mics.join(finishMine));

  /** Keeps the box's text as the shown work item's reply, or as the draft of another kind shown, which is kept apart. */
  const keep = (): void => {
    const { workItemId, text: typed, sending } = slice.get();

    if (other() !== null) {
      kinds.keep(typed);
    } else if (workItemId !== null && !sending) {
      keepDraft(workItemId, typed);
    }
  };
  /**
   * Ends dictation and the mic's press before the box changes draft, so a hold's release, or a key held after the browser ended its dictation,
   * sends nothing into the draft that comes next.
   */
  const endPress = (cause: string): void => {
    dictation.finish(cause);
    dropMicHold();

    if (holding?.ended === micHoldEnded) {
      holding = null;
    }
  };
  /** What the note and chips of a draft of another kind can do. */
  const controls: DraftControls = {
    cancel: () => {
      endPress('draft-cancel');

      if (kinds.cancel()) {
        restoreBox();
      }
    },
    focus: () => box.current?.focus(),
    text: () => text(),
    setText: (typed) => {
      set({ text: typed });
      editing.changed(typed);
      keep();
      box.current?.focus();
    },
  };
  /**
   * Opens an empty draft of a kind in the shown work item, its composer focused, in place of the reply, which stays kept for when the draft
   * goes; nothing is sent until the draft is. Not while a draft shown is on its way or waits for an answer.
   */
  const openDraft = (kind: OtherKind): void => {
    const workItemId = session.scope()?.workItemId ?? null;

    if (workItemId === null || kinds.frozen()) {
      return;
    }

    // The words still being heard go to the draft they were said into.
    endPress(kind);
    keep();

    const opened = kinds.open({ item: keyOf(workItemId), kind }, text);

    if (opened === undefined) {
      return;
    }

    set({ text: opened });
    editing.reset();
    list.close();
    showError(null);
    box.current?.focus();
  };
  /** Whether the draft shown takes files now, by its kind's say (`attaches`), and goes with them. */
  const takesDraftFiles = (): boolean => {
    const spec = other();
    return spec !== null && spec.attaches?.(kinds.get()!) === true && spec.off?.(kinds.get()!) == null;
  };
  /** Whether the draft shown shows its files: while it takes them, and while it holds some it cannot send, so they can be removed. */
  const showsDraftFiles = (): boolean => takesDraftFiles() || (other() !== null && other()!.off?.(kinds.get()!) == null && shownDraftFiles().length > 0);
  const canAttach = (): boolean => viewOnly?.shown() !== true && connection.connected() && (takesDraftFiles()
    ? !kinds.frozen()
    : shown() !== null && connection.key() !== null && session.scope() !== null && session.session()?.conversation === 'full' && other() === null);
  // Dictated words that may still change go with the text, as they are when Send is pressed.
  // A handoff waiting in the model chip goes with an empty box too, from a session that takes no message, as an ended one handing off.
  const canSend = (): boolean =>
    viewOnly?.shown() !== true &&
    connection.connected() &&
    !slice.get().sending &&
    (other() !== null || (!models.busy() && models.ahead()?.blocked !== true)) &&
    (other() !== null
      ? (!takesDraftFiles() || shownDraftFiles().every(({ encoded }) => encoded !== null)) && kinds.ready(joinWords(text(), slice.get().live), showsDraftFiles() ? shownDraftFiles().length : 0)
      : !shownFiles().some((one) => one.path === null) &&
        (models.ahead()?.performs === true || (session.session()?.conversation === 'full' && (text().trim() !== '' || slice.get().live.trim() !== '' || shownFiles().length > 0))));
  /** An interrupt is on its way: Stop takes no press until it settles. */
  let interrupting = false;
  /**
   * Whether Send is Stop: the reply's box holds no text, live words or files while the current session shown is in a turn, waiting on the
   * operator or running with no background work alone after it. An earlier session still running is stopped from its note.
   */
  const stops = (): boolean => {
    const current = session.session();

    return (
      other() === null &&
      current != null &&
      (session.scope()?.earlier !== true || current.earlier === 'child') &&
      current.modes.active.length > 0 &&
      (current.state === 'waiting' || (current.state === 'running' && current.background === null)) &&
      text().trim() === '' &&
      slice.get().live.trim() === '' &&
      shownFiles().length === 0
    );
  };
  /** Stop: ends the turn of the session shown, keeping the session and its queued messages; a refusal shows as a toast. */
  const stop = async (): Promise<void> => {
    const current = session.session();

    if (current == null || interrupting || !connection.connected()) {
      return;
    }

    interrupting = true;
    acted++;
    draw();

    try {
      const reply = await server.callRoute(INTERRUPT, { scopeGen: session.scope()?.scopeGen ?? -1, opId: server.newOp(), sessionId: current.id });

      if ('failed' in reply) {
        showToast(String(reply.failed.body['error'] ?? 'The session did not confirm the interrupt.'));
      }
    } finally {
      interrupting = false;
      draw();
    }
  };
  /** The box's placeholder: what it types, or why it cannot send. */
  const placeholder = (full: boolean): string => {
    const shownSession = session.session();

    return other() !== null
      ? other()!.placeholder(kinds.get()!)
      : full
        ? session.scope()?.earlier === true
          ? (EARLIER_NOTES[shownSession?.earlier ?? 'resumes'][1] ?? 'Message…')
          : 'Message…'
        : (shownSession?.reason ??
          (shownSession?.state === 'ended' && shownSession.conversation === 'none'
            ? "Session ended; it can't be resumed."
            : connection.connected()
              ? 'No session has started yet.'
              : connection.state() === 'offline'
                ? 'Messages cannot be sent while offline.'
                : connection.state() === 'signedOut'
                  ? 'Signed out.'
                  : 'Connecting to the server…'));
  };
  /** Whether dictation is on or its last words are still to come. */
  const dictationGoing = (): boolean => slice.get().dictation !== 'off' || slice.get().live !== '';
  /**
   * Whether the mic shows: for a session the composer can talk to, and while dictation is on for one that takes messages, since dictation goes
   * on while the page is offline, its words going into the box; the draft's composer types the new conversation's first message.
   */
  const micShown = (): boolean => (talks() || (dictationGoing() && takesWords())) && dictation.supported;
  /** Draws the composer from the shown work item's state. */
  const draw = (): void => {
    const { workItemId, text: typed, live, sending, sent } = slice.get();
    // The box takes dictation while the page is offline; Send waits for the connection.
    const full = talks() || (connection.connected() && other() !== null) || (dictationGoing() && takesWords());
    const spec = other();
    const draft = kinds.get();
    const ahead = spec === null ? models.ahead() : null;
    const empty = joinWords(typed, live).trim() === '' && shownFiles().length === 0;
    // A draft whose box takes no text now shows why in its place, its text kept, and dictation into it ends.
    const off = boxOff();
    // A session that takes no message shows why in the placeholder, so the work item's draft, kept, does not cover it; a change waiting in the
    // model chip, such as a handoff, sends the draft, so it shows then.
    const shut = spec === null && ahead === null && (session.session()?.conversation ?? 'full') !== 'full';

    if (off !== null && slice.get().dictation !== 'off') {
      dictation.finish('no-messages');
    }

    // The mic went away under a hold whose dictation already ended, so no end of it comes to end the hold.
    if (!micShown() && (slice.get().micHold !== null || micPressed !== null)) {
      dropMicHold();
    }

    host.hidden = session.scope() === null && covered() === null;
    frozenSince = spec !== null && kinds.frozen() ? (frozenSince ?? performance.now()) : null;
    draws.started++;
    host.classList.toggle('sending', sending || (spec !== null && kinds.frozen()));
    // The message shows in the conversation from Send; the box keeps its text, hidden, for a send that fails.
    host.classList.toggle('message-out', sending && sendingFrom === workItemId);
    host.classList.toggle('live-showing', live !== '');
    mount(
      host,
      <Composer
        view={{
          chip: cards.chip(),
          sent,
          menu: list.shown(),
          files: spec === null ? previewed(shownFiles(), selectedKey(connection.key(), session.scope())) : showsDraftFiles() ? shownDraftFiles().map(({ chip }) => chip) : [],
          filesReadOnly: spec !== null && kinds.frozen(),
          text: off === null && !shut ? typed : '',
          live,
          placeholder: off ?? placeholder(full),
          disabled: !full || off !== null,
          readOnly: sending || (spec !== null && kinds.frozen()),
          attach: canAttach(),
          send: stops() ? connection.connected() && !interrupting : canSend(),
          stop: stops(),
          meter: spec === null ? meter.meter(replies(), (error) => refuse(workItemId, error)) : null,
          place: spec === null ? place() : null,
          model: spec === null ? models.chip() : (spec.model?.(draft!) ?? null),
          ahead: ahead === null ? null : { icon: ahead.icon, text: ahead.text, undo: ahead.undo, disabled: sending },
          sendLabel: ahead === null ? null : empty ? ahead.empty : ahead.label,
          mic: micShown() ? { state: slice.get().dictation, start: startDictation, stop: () => dictation.stop(), hold: { ...micPress, look: slice.get().micHold } } : null,
          kind: spec?.kind ?? 'reply',
          label: spec === null ? 'Message' : typeof spec.label === 'string' ? spec.label : spec.label(draft!),
          button: spec === null ? null : spec.button(draft!),
          chips: spec === null ? null : spec.chips(draft!, controls),
          cancel: spec === null ? null : spec.cancel(draft!, controls),
          box,
          meterHost,
        }}
        actions={actions}
      />,
    );
    draws.finished++;
  };
  /** Attaches files picked, pasted or dropped to the shown work item. */
  const attach = (picked: readonly File[]): void => {
    if (!canAttach() || picked.length === 0) {
      return;
    }

    if (takesDraftFiles()) {
      const key = filesKey(kinds.get()!.target);
      const held = (entry: DraftFile): boolean => (draftFilesBy.get(key) ?? []).includes(entry);
      const draftFiles = [...shownDraftFiles()];
      let size = draftFiles.reduce((sum, entry) => sum + entry.size, 0);
      const refused: string[] = [];

      for (const file of picked) {
        const name = file.name || 'Pasted file';
        if (draftFiles.length >= MAX_SESSION_FILES) {
          refused.push(`A message takes at most ${MAX_SESSION_FILES} files.`);
          break;
        }
        if (file.size === 0 || size + file.size > MAX_SESSION_FILE_BYTES) {
          refused.push(file.size === 0 ? `${name} is empty.` : 'Files in the first message must total at most 10 MB.');
          continue;
        }

        const image = file.type.startsWith('image/');
        const preview = image && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;
        const chip = { id: ++draftFileId, name, image, preview, path: name, abort: null };
        const entry: DraftFile = { size: file.size, chip, encoded: null };
        draftFiles.push(entry);
        size += file.size;

        // A file still encoding when its draft hides finishes into its draft's files.
        void encodeFile(file).then((encoded) => {
          if (!held(entry)) return;
          entry.encoded = encoded;
          draw();
        }, (error: unknown) => {
          if (!held(entry)) return;
          putDraftFiles(key, (draftFilesBy.get(key) ?? []).filter((one) => one !== entry));
          showError(String(error));
          draw();
        });
      }

      putDraftFiles(key, draftFiles);
      other()?.filesChanged?.();
      if (refused.length > 0) showError(refused.join(' '));
      draw();
      return;
    }

    const refused = files.add(shown()!, connection.key()!, session.scope()!.scopeGen, picked);

    if (refused.length > 0) {
      showError(refused.join(' '));
    }

    draw();
  };
  /** Attaches the clipboard's images, unless the composer shows another message by the time the browser gives them, as after its permission prompt. */
  const pasteImage = async (): Promise<void> => {
    const destination = (): string => JSON.stringify([connection.key(), shown(), kinds.get()?.target ?? null]);
    const from = destination();
    const images = await clipboardImages();

    if (images === null) {
      showError('Not pasted: the browser did not allow the clipboard.');
    } else if (images.length === 0) {
      showError('The clipboard holds no image.');
    } else if (destination() !== from) {
      showError('Not pasted: another message shows now.');
    } else {
      attach(images);
    }
  };
  /**
   * Whether no conversation shows, so neither does the composer: a pool ticket, or, while dictation is off, another tab where the tabs fold
   * into the conversation's, or the maximized column over the conversation; a work item being opened opens on the Agent tab there, so its
   * composer keeps its place meanwhile.
   */
  const hidden = (): boolean =>
    parts().links.pool.row() !== null || (covered() === null && session.scope() !== null && selection.placeholder() === null && !tabs.homeShown() && slice.get().dictation === 'off');
  /** A message sent from another tab leaves that tab shown, with a short line that it went. */
  const confirmSent = (): void => {
    clearTimeout(sentTimer);

    // Where the composer hides, off the Agent tab where the tabs fold into the conversation's or under the maximized column, the toast says it.
    if (hidden()) {
      set({ sent: false });
      showToast(SENT, 'default', { icon: 'check' });
      return;
    }

    // The maximized column shows a tab over the conversation, with the composer below it while the mic is on.
    set({ sent: !tabs.homeShown() });

    if (slice.get().sent) {
      sentTimer = setTimeout(() => set({ sent: false }), SENT_NOTE_MS);
    }
  };
  /**
   * Puts a message's text that was not sent back in its own work item's draft, below what is there, with why; dictated text keeps the draft
   * dictated. While a message of the work item is on its way, the text waits for its answer, which empties the draft once taken; New session in
   * this work item…'s draft keeps its own text, so the work item's own draft takes it.
   */
  const giveBack = (workItemId: string | null, message: string, error: string, dictated = false): void => {
    const below = (draft: string): string => (message === '' ? draft : draft.trim() === '' ? message : `${draft.replace(/\n+$/, '')}\n\n${message}`);
    const { workItemId: current, sending } = slice.get();
    // A message of no work item goes back to the one shown now; to its reply, not to a draft of another kind shown in its box.
    const owner = workItemId ?? current;

    if (sending && (owner === null || owner === current || owner === sendingFrom)) {
      set({ held: [...slice.get().held, { text: message, error, workItemId: owner, dictated }] });
      return;
    }

    if (owner === null || (owner === current && other() === null)) {
      if (dictated && message !== '' && current !== null) {
        keepDictated(current, true);
      }

      const typed = below(text());

      editing.changed(typed);
      list.close();
      showError(error);
      set({ text: typed });
      keep();
      return;
    }

    const draft = below(draftOf(owner));

    if (draft !== '') {
      keepDraft(owner, draft);
    }

    if (dictated && message !== '') {
      keepDictated(owner, true);
    }

    if (owner === current) {
      showError(error);
    } else {
      set({ errors: withError(owner, error) });
    }
  };
  /**
   * Dictation stops, and the words still being heard join the box as they are, so they go with what is sent and stay in the box if it is not
   * sent; words heard after the send are not part of it. A hold whose dictation the browser already ended is told the box was sent, too.
   */
  const finishForSend = (): void => {
    const hold = holding;

    dictation.finish('send');

    if (hold !== null && holding === hold) {
      holding = null;
      hold.ended('stopped');
    }
  };
  /** A send settled: the messages given back while it went return to their boxes, and the composer draws again. */
  const afterSend = (): void => {
    const held = slice.get().held;

    set({ held: [] });

    for (const one of held) {
      giveBack(one.workItemId, one.text, one.error, one.dictated);
    }

    editing.changed(text());
    draw();
  };
  /**
   * A refused send's text and files go back to its work item where its box lacks them, with why and which files the attachment limit kept out: a box or draft that still holds the text as it
   * went keeps it as it is, by the same check as a send taken (`sentAs`); any other gets the text below what it holds, as after an edit since or
   * once the box emptied. `words`: dictated words sent alone, which never were in the box.
   */
  const refusedBack = (from: string | null, typed: string, error: string, dictated: boolean, attached: readonly Attached[], words = false): void => {
    const left = from === null ? null : files.restore(from, attached);
    const why = left === null ? error : `${error} ${left}`;
    const holds = !words && from !== null && (from === shown() && other() === null ? text() : draftOf(from)) === typed;

    if (!holds) giveBack(from, typed, why, dictated);
    else if (from === shown()) showError(why);
    else set({ errors: withError(from!, why) });
  };
  /**
   * Sends the model chip's operation (`ChoiceSend`) as it was planned: a message with its choice and consent, or a handoff. Taken, its box
   * empties if it still holds what went; refused, the box keeps it, with why, and the next Send sends the box as it stands; with no answer, the
   * chip keeps it for Send or Retry to send again as itself.
   */
  const sendChoice = async (op: ChoiceSend): Promise<void> => {
    models.begin(op);
    sendingFrom = op.kind === 'message' ? op.from : null;
    sendingSince = { path: 'choice', at: performance.now() };
    set({ sending: true });

    let outcome: ChoiceOutcome | { taken: string };

    if (op.kind === 'message') {
      const answer = await sendShown(op.from, { id: op.sessionId, launch: op.launch }, op.text, op.command, op.dictated, op.choice, op.consent, op.opId);

      outcome = 'taken' in answer || 'refused' in answer ? answer : answer.lost ? { lost: answer.failed } : { refused: answer.failed };
    } else {
      acted++;
      outcome = await models.perform(op);
    }

    sendingFrom = null;
    sendingSince = null;
    set({ sending: false });
    models.settle(op, outcome);

    if ('taken' in outcome || 'done' in outcome) {
      sentAs(op);

      if ('taken' in outcome && op.from === shown()) {
        confirmSent();
      }
    } else if ('refused' in outcome) {
      refusedBack(op.from, op.typed, outcome.refused, op.dictated, op.attached, op.owns === 'words');
    }

    afterSend();
  };
  /** A Send with a choice went: its box empties where it still holds what went, and the files it carried go; dictated words sent alone leave the box as it is. */
  const sentAs = (op: ChoiceSend): void => {
    if (op.from === null || op.owns === 'words') {
      return;
    }

    const boxed = op.from === shown() && other() === null;

    keepDictated(op.from, false);

    if (boxed ? text() === op.typed : draftOf(op.from) === op.typed) {
      if (boxed) {
        set({ text: '' });
        editing.changed('');
        showError(null);
      }

      keepDraft(op.from, '');
    }

    files.sent(op.from, op.attached);
    keep();
  };
  /**
   * Whether the box is empty and goes only from its button: a draft of another kind's that says so, as the list header's New session's, or
   * the reply's while the model chip holds a handoff Send does.
   */
  const buttonOnly = (): boolean =>
    joinWords(text(), slice.get().live).trim() === '' &&
    (other() !== null ? other()!.emptyByButton === true && !(takesDraftFiles() && shownDraftFiles().length > 0) : models.ahead()?.performs === true && shownFiles().length === 0);
  /**
   * Waits for dictation's last words before a Send (`Dictation.settle`): whether they came and the box is still what Send was pressed for. The
   * words stay in the box unsent otherwise, as when dictation failed, which says why, or the operator edited the box or opened another. Another
   * Send meanwhile takes the box as it stands then, and goes with the first.
   */
  const lastWords = async (words: Promise<boolean>): Promise<boolean> => {
    const waits = pressed !== null;

    pressed = boxNow();
    if (waits) return false;
    acted++;

    const complete = await words;
    const same = boxNow() === pressed;

    pressed = null;
    if (complete && !same) showError(SEND_CHANGED);
    return complete && same;
  };
  /**
   * Sends the box, by Enter, the button or a hold's release alike: as a reply, or through the draft of another kind shown, whose empty box goes
   * only from the button (`button`) where its kind says so.
   */
  const submit = async (button = false): Promise<void> => {
    const words = dictation.settle();

    if (words !== null && !(await lastWords(words))) {
      return;
    }

    const spec = other();

    if (spec !== null) {
      if (!canSend() || (!button && buttonOnly())) {
        return;
      }

      const from = shown();

      if (spec.dictates) {
        finishForSend();
      }

      acted++;

      // The box takes the work item's own draft once the draft went, while the composer still shows its work item and no other draft.
      if ((await kinds.send(text(), takesDraftFiles() ? shownDraftFiles().map(({ encoded }) => encoded!) : [])) && shown() === from && other() === null) {
        restoreBox();
      }

      return;
    }

    const current = session.session();

    if (!canSend() || session.scope() === null || current === null || (!button && buttonOnly())) {
      return;
    }

    // A Send with a choice that got no answer goes again as it went, never as the box stands now.
    const again = models.again();

    if (again !== null) {
      await sendChoice(again);
      return;
    }

    finishForSend();

    // Attached files go as mentions after the text.
    const attached = shownFiles().slice();
    const typed = text();
    const mentions = attached.flatMap((one) => mentionOf(one.path!.replaceAll('\\', '/')) ?? []);
    const message = mentions.length === 0 ? typed : typed.trim() === '' ? mentions.join(' ') : `${typed.replace(/\s+$/, '')} ${mentions.join(' ')}`;
    const command = editing.asCommand(message);
    const from = shown();

    // A list open or asked for belongs to the text being sent.
    list.close();

    // A draft with dictated words goes as dictated.
    const dictated = dictatedNow();
    /** The box went: it empties while it still shows its work item, and that work item's draft and files sent go. */
    const went = (): void => {
      if (from !== null) {
        keepDictated(from, false);
      }

      if (from === shown()) {
        set({ text: '' });
        editing.changed('');
        showError(null);
      }

      if (from !== null) {
        keepDraft(from, '');
        // Files attached while it was sent stay for the next message.
        files.sent(from, attached);
      }

      keep();
    };
    // A change waiting in the model chip goes with what Send takes as one operation (`ModelChip.plan`); one it cannot go with says why, the box
    // and the choice kept.
    const plan = models.plan({ from, text: message, typed, attached, command, dictated, owns: 'box' });

    if (plan !== null) {
      if ('error' in plan) {
        if (from === shown()) showError(plan.error);
        draw();
      } else {
        await sendChoice(plan);
      }

      return;
    }

    // The conversation follows the composer's sends to its end.
    sendingFrom = from;
    sendingSince = { path: 'reply', at: performance.now() };
    set({ sending: true });

    const answer = await sendShown(from, current, message, command, dictated);

    sendingFrom = null;
    sendingSince = null;
    set({ sending: false });

    if ('taken' in answer) {
      went();

      if (from === shown()) {
        confirmSent();
      }
    } else if ('refused' in answer) {
      refusedBack(from, typed, answer.refused, dictated, attached);
    } else if (from === shown()) {
      showError(answer.failed);
    } else {
      giveBack(from, '', answer.failed);
    }

    afterSend();
  };
  /** A hold was released: the whole box is sent as Send sends it, the live words as they are; with nothing to send, dictation stops. */
  const holdSend = async (): Promise<void> => {
    const hold = holding;
    const words = dictation.settle();

    // Nothing more to end: another dictation may be on by now.
    if (words !== null && !(await lastWords(words))) {
      return;
    }

    if (canSend() && !buttonOnly()) {
      await submit();
    } else {
      dictation.finish('release');
    }

    if (holding === hold) {
      holding = null;
    }
  };
  /**
   * A hold ended before its release, as by `press`, or was slid away from (`cancel`): dictation stops, its words, those still being heard as
   * they are, kept in the box unsent, saying why with `said`.
   */
  const holdFinish = (cause: string, said: string | null, press?: PressEnd): void => {
    if (holding === null) {
      return;
    }

    holding.press = press;

    // After its dictation ended, only `said` is left to say; one stopped and still giving its last words finishes now, as one listening does.
    if (!dictation.running) {
      holding = null;

      if (said !== null) {
        showError(said);
      }
    } else {
      dictation.finish(cause, said);
    }
  };
  /**
   * The mic's press under way: whether dictation was on when it pressed, the work item and session it pressed in, whose box its release sends,
   * and whether it is still a tap, became a hold of the box, or is over, its hold ended before its release; whether the hold-to-talk key
   * pressed, and the box's text before the press, which Esc puts back; null with none.
   */
  let micPressed: {
    readonly on: boolean;
    readonly workItemId: string | null;
    readonly sessionId: string | null;
    phase: 'tap' | 'hold' | 'over';
    readonly key: boolean;
    readonly before: { readonly text: string; readonly dictated: boolean };
  } | null = null;
  /** Whether the work item or session shown is no longer the one a press of the mic pressed in. */
  const micMoved = (press: { workItemId: string | null; sessionId: string | null }): boolean => shown() !== press.workItemId || (session.session()?.id ?? null) !== press.sessionId;
  /**
   * The mic's hold's dictation ended, as by its release, a Send, another mic or the page hidden: its release does nothing more. One that
   * paused by itself leaves the hold held, so its release sends the box.
   */
  const micHoldEnded = (reason: DictationEnd['reason'] = 'stopped'): void => {
    if (reason === 'paused') {
      return;
    }

    if (micPressed?.phase === 'hold') {
      micPressed.phase = 'over';
    }

    if (slice.get().micHold !== null) {
      set({ micHold: null });
    }
  };
  /**
   * Forgets the mic's press and its look once the mic went away; the hold's own `holding` stays until its dictation's end is logged, and
   * `followShown` drops it once no end can come.
   */
  const dropMicHold = (): void => {
    micPressed = null;
    micHoldEnded();
  };
  /**
   * The mic's press began, by a pointer or by the hold-to-talk key (`key`): true takes it. A press of one never takes over the other's, so a
   * timer, release or cancel acts only on the press that started it (`ours`).
   */
  const micDown = (key: boolean, primary = false): boolean => {
    // A first finger's or the mouse's press during a pointer's hold means that hold's release never came (a second finger's is not primary):
    // that hold ends as a lost press, sending nothing, so the mic answers again, and the log says so.
    if (!key && primary && slice.get().micHold !== null && micPressed?.key !== true) {
      voice.problem(holding === null ? 'composer' : 'hold', 'lost-release', dictation.trace());

      if (micPressed !== null) {
        micLost({ ms: 0, movedPx: 0, offPx: 0 }, 'pointer-lost', HOLD_LOST.touch, false);
      } else {
        set({ micHold: null });
      }
    }

    // A second press during a hold changes nothing; a pointer's press whose release never came gives way to a new pointer's.
    if (slice.get().micHold !== null || (micPressed !== null && (key || micPressed.key))) {
      dictation.note(`press-refused:${slice.get().micHold ?? 'key'}`);
      return false;
    }

    const workItemId = shown();
    const before = { text: text(), dictated: dictatedNow() };
    const on = slice.get().dictation !== 'off';

    if (!on) {
      startDictation();

      if (slice.get().dictation === 'off') {
        return false;
      }
    }

    micPressed = { on, workItemId, sessionId: session.session()?.id ?? null, phase: 'tap', key, before };
    dictation.note(`press-down:${key ? 'key' : 'pointer'}${on ? ':on' : ''}`);
    return true;
  };
  /** Whether the press under way is the pointer's or, with `key`, the hold-to-talk key's. */
  const ours = (key: boolean): boolean => micPressed !== null && micPressed.key === key;
  /** Not while an earlier hold's dictation is still ending, or a message is on its way; then the press stays a tap. */
  const micHeld = (away: boolean, key: boolean): void => {
    if (!ours(key) || micPressed?.phase !== 'tap') {
      return;
    }

    if (slice.get().dictation === 'off') {
      micPressed.phase = 'over';
    } else if (holding === null && !slice.get().sending && !kinds.frozen()) {
      micPressed.phase = 'hold';
      holding = { ended: micHoldEnded };
      set({ micHold: away ? 'away' : micPressed.key ? 'key' : 'held' });
      if (!key) tapWatch.settle('mic');
    }
  };
  const micUp = (away: boolean, end: PressEnd, key: boolean): void => {
    if (!ours(key)) {
      return;
    }

    const press = micPressed;

    micPressed = null;
    dictation.note(`press-up:${press?.phase ?? 'none'}${away ? ':away' : ''}`);

    if (press === null || press.phase === 'over') {
      return;
    }

    // A tap: dictation the press started stays on, and dictation on before it stops.
    if (press.phase === 'tap') {
      if (press.on && slice.get().dictation !== 'off') dictation.stop();
      return;
    }

    set({ micHold: null });

    // The session changed under the hold, which the box's words were not meant for: nothing is sent, and the words stay in the box.
    if (!away && micMoved(press)) {
      holdFinish('lost-target', holdLost(HOLD_LOST.moved, false), end);
    } else if (!away) {
      if (!connection.connected() && (text().trim() !== '' || slice.get().live.trim() !== '')) showError(HOLD_OFFLINE);
      void holdSend();
    } else if (press.on) {
      // Slid away from a hold while dictation was on before it: dictation goes on.
      if (holding?.ended === micHoldEnded) holding = null;
    } else {
      holdFinish('cancel', null, end);
    }
  };
  /**
   * The press ended before its release (`cause`, `why`): nothing is sent, and dictation the press started stops, its words kept in the box,
   * saying why; dictation on before it goes on.
   */
  const micLost = (end: PressEnd, cause: string, why: string, key: boolean): void => {
    if (!ours(key)) {
      return;
    }

    const press = micPressed;

    micPressed = null;
    dictation.note(`press-lost:${cause}`);

    if (press === null || press.phase === 'over') {
      return;
    }

    set({ micHold: null });

    if (press.on) {
      if (holding?.ended === micHoldEnded) holding = null;
    } else if (press.phase === 'hold') {
      holdFinish(cause, holdLost(why, false), end);
    } else if (!key) {
      // A touch the browser took before it was a hold is a tap, whose dictation stays on: iOS cancels the touch as the microphone opens, so
      // stopping here stopped most taps there.
      dictation.note('tap-kept');
    } else {
      dictation.finish(cause, holdLost(why, false));
    }
  };
  /**
   * The mic's press (pressHold.ts, as the hold-to-talk button's): a tap turns dictation on or off; a press held past `HOLD_PRESS_MS` is a
   * hold, which dictates into the box and sends the whole box on its release; slid clearly away, its release sends
   * nothing and leaves the words in the box. Dictation starts as the press does, so no word is lost before it is a hold. A hold while dictation
   * was already on sends the box on its release too; slid away, dictation stays on, as it was before the press.
   */
  const micPress = pressHold({
    // The hold-to-talk button makes the same press, measured from its round part.
    disc: (zone) => zone.querySelector('.hold-talk-disc') ?? zone,
    down: (event) => micShown() && micDown(false, event.isPrimary === true),
    held: (away) => micHeld(away, false),
    slid: (away) => {
      if (ours(false) && micPressed?.phase === 'hold' && slice.get().micHold !== (away ? 'away' : 'held')) {
        set({ micHold: away ? 'away' : 'held' });
      }
    },
    up: (away, end) => micUp(away, end, false),
    // The browser took the press.
    lost: (end, cause) => micLost(end, cause, HOLD_LOST.touch, false),
  }) satisfies Omit<MicHold, 'look'>;
  /**
   * The mic's press made with the hold-to-talk key, while the composer shows: the same tap and hold, but Esc cancels, stopping dictation with
   * nothing added and putting back the box's text from before the press.
   */
  const micKey: KeyCalls = {
    down: () => micShown() && micDown(true),
    held: () => micHeld(false, true),
    up: (end) => micUp(false, end, true),
    // A tap whose dictation already ended, as when another mic started, has nothing left for Esc to cancel.
    active: () => ours(true) && micPressed?.phase !== 'over' && !(micPressed?.phase === 'tap' && slice.get().dictation === 'off'),
    cancel: (end) => {
      if (!ours(true)) {
        return;
      }

      const press = micPressed;

      micPressed = null;

      if (press === null || press.phase === 'over') {
        return;
      }

      set({ micHold: null });

      if (holding?.ended === micHoldEnded) {
        holding.press = end;
      }

      dictation.abort('cancel');

      // A hold whose dictation the browser already ended has no end to come.
      if (holding?.ended === micHoldEnded) {
        holding = null;
      }

      const workItemId = shown();

      if (!micMoved(press) && workItemId !== null) {
        markDictated(press.before.dictated);
        set({ text: press.before.text });
        editing.changed(press.before.text);
        list.close();
        keep();
      }
    },
    lost: (end, cause) => micLost(end, cause, keyLostWhy(cause), true),
  };
  /** The mic starts dictation; not while a message is on its way, whose box empties once it is taken. */
  const startDictation = (): void => {
    if (slice.get().sending || kinds.frozen()) {
      return;
    }

    showError(null);

    // One dictation at a time: the page's other mics stop first, their words kept.
    voice.mics.claim(finishMine);

    dictation.start();
  };
  /** Puts an option of the list in the box, before the list closes, so drawing it keeps the caret after a mention; the focus stays in the box. */
  const put = (chosen: Chosen, element: HTMLTextAreaElement): void => {
    set({ text: chosen.text });

    if (chosen.end) {
      element.setSelectionRange(element.value.length, element.value.length);
    }

    list.close();
    element.focus();
    keep();
  };
  const actions: ComposerActions = {
    input: (element) => {
      editing.changed(element.value);
      set({ text: element.value });
      keep();
      void follow();

      // A box emptied holds no dictated words any more.
      if (element.value === '') {
        markDictated(false);
      }
    },
    key: (event, element) => {
      // Keys an input method composes with are its own: they neither pick from the list nor send. Some browsers mark its Enter only with key code 229.
      if (event.isComposing || event.keyCode === 229) {
        return;
      }

      const used = list.key(event, element);

      if (typeof used === 'object') {
        put(used, element);
      }

      if (used !== false) {
        return;
      }

      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        void submit();
      }
    },
    // Files pasted with no text beside them are attached; text pasted with a picture, as from a web page, stays text.
    paste: (event) => {
      const data = event.clipboardData;
      const pasted = [...(data?.files ?? [])];

      if (!canAttach() || data === null || pasted.length === 0 || [...data.types].includes('text/plain')) {
        return;
      }

      event.preventDefault();
      attach(pasted);
    },
    choose: (index) => {
      const chosen = box.current === null ? null : list.choose(index, box.current);

      if (chosen !== null) {
        put(chosen, box.current!);
      }
    },
    send: () => void submit(true),
    stop: () => void stop(),
    pasteImage: () => void pasteImage(),
    pick: (picker) => {
      if (canAttach()) {
        picker.click();
      }
    },
    attach,
    // A chip's remove button drops its file and ends its upload.
    remove: (id) => {
      if (showsDraftFiles()) {
        if (kinds.frozen()) return;
        const entry = shownDraftFiles().find(({ chip }) => chip.id === id);
        if (entry === undefined) return;
        putDraftFiles(filesKey(kinds.get()!.target), shownDraftFiles().filter((one) => one !== entry));
        other()?.filesChanged?.();
      } else if (shown() === null || !files.remove(shown()!, id)) {
        return;
      }

      draw();
      box.current?.focus();
    },
    showAgent: () => tabs.showHome(),
  };

  /** The composer follows the work item shown: its own draft, enabled only for a session it can talk to. */
  const followShown = (): void => {
    const scoped = session.scope()?.workItemId ?? null;
    const id = covered() ?? (scoped === null ? null : keyOf(scoped));

    if (id !== shown()) {
      // Dictation belongs to the work item it was started in, whose draft takes its words still being heard.
      dictation.finish('work-item');
      if (id !== null) files.load(id);
      // Set first: following the drafts of other kinds comes back here, and such a draft belongs to the work item it was opened in.
      set({ workItemId: id });

      lastBase = id === null ? null : start.base(id);

      let restored = kinds.follow(id, text) ?? (id === null ? undefined : showBase(id));

      if (id !== null && dropStale(id)) {
        restored = draftOf(id);
      }

      const error = id === null ? null : (slice.get().errors.get(id) ?? null);

      set({ text: restored ?? (id === null ? '' : draftOf(id)), ...(id === null ? {} : { errors: withError(id, null) }) });
      editing.reset();
      showError(error);
      list.close();
      meter.reset();
      models.reset();
    } else if (id !== null && start.base(id) !== undefined && start.base(id) !== lastBase) {
      // The work item shown came to wait for Start, or stopped, as when it started: its start draft shows, or one being edited goes.
      lastBase = start.base(id);

      if (lastBase === 'start' && other() === null) {
        set({ text: showBase(id) ?? text() });
        editing.reset();
      } else if (dropStale(id)) {
        restoreBox();
      }
    }

    // Dictation stops, with why, when the session can no longer take a message; not while the page is offline, since its words go into the box.
    if (!takesWords()) {
      dictation.finish('no-messages', SESSION_STOP);
    }

    // A mic hold whose dictation the browser ended has no end to come once the mic went away.
    if (!micShown() && !dictation.running && holding?.ended === micHoldEnded) {
      holding = null;
    }

    meter.follow(replies());
    models.follow();
    draw();
  };

  // The composer follows each change of the scope or session shown, of the connection and of New session in this work item…'s draft; the
  // messages and replies a stream adds change nothing it draws, so a burst of them draws it no more than the page's frame does. It draws again
  // on each change of its state, its list's, its meter's, its files' and the questions chip's.
  session.subscribe((next, before) => (next.scope !== before.scope || next.session !== before.session) && followShown());
  session.subscribe((next, before) => next.items !== before.items && settlePending());
  // A message that carried the chip's change settles once it leaves the session's queue.
  session.subscribe((next, before) => next.items !== before.items && models.follow());
  models.retrying(() => void submit(true));
  for (const one of [connection, kinds]) one.subscribe(() => followShown());
  signal.addEventListener('abort', voice.subscribe(() => followShown()));
  // The selected row's changes decide whether the work item shown waits for Start.
  if (starting !== undefined) signal.addEventListener('abort', starting.subscribe(() => followShown()));
  if (cover !== undefined) signal.addEventListener('abort', cover.subscribe(() => followShown()));
  // A subagent shown in the session's place takes no words: dictation into the hidden box ends, and the composer draws again.
  if (viewOnly !== undefined) {
    signal.addEventListener(
      'abort',
      viewOnly.subscribe(() => {
        if (viewOnly.shown() && slice.get().dictation !== 'off') dictation.finish('no-messages');
        draw();
      }),
    );
  }
  // A change of the connection or of the selected row, which can move a start to another environment, reads what the draft then needs.
  connection.subscribe(() => start.follow());
  if (starting !== undefined) signal.addEventListener('abort', starting.subscribe(() => start.follow(true)));
  // A draft's choices, such as New session in this work item…'s model, decide whether Send can go.
  for (const one of [slice, list, meter, models, files, cards, newSession, start]) one.subscribe(() => draw());
  // Leaving the conversation for the phone's list (Back, a swipe right or the browser's back) leaves the work item, so dictation stops, its words
  // kept, unless its Stop already turned the mic off and the last words are still to come.
  let listing = layout.listing();
  const followListing = (): void => {
    const was = listing;

    listing = layout.listing();
    if (listing && !was && slice.get().dictation !== 'off') dictation.finish('list');
  };

  for (const one of [layout, selection]) one.subscribe(followListing);
  /**
   * In the page's tree, after the root's classes that show the composer or hide it (shell.css) are set: a box drawn while hidden measured no
   * height, so it is drawn again once it shows, and a box hidden gives up the focus.
   */
  const Shows = (): null => {
    const off = hidden();
    const shows = !layout.listing() && !off;

    useLayoutEffect(() => {
      if (shows) draw();
    }, [shows]);
    useLayoutEffect(() => {
      if (off && host.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    }, [off]);
    return null;
  };
  fileDrop(
    host,
    canAttach,
    // Files dropped on another tab, where the tabs fold and the composer hides, show the Agent tab, so their chips show; under the maximized
    // column the Agent tab is chosen already, and the column keeps its tab.
    (picked) => {
      if (hidden() && !tabs.homeChosen() && canAttach()) {
        tabs.showHome();
      }

      attach(picked);
    },
    signal,
  );
  // The keyboard opening or the phone turning changes the box's tallest.
  (typeof visualViewport === 'object' && visualViewport !== null ? visualViewport : window).addEventListener('resize', () => draw(), { signal });
  // Dictation stops, with why, when the page is hidden, as when you switch apps.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && dictation.finish('hidden', HIDDEN_STOP), { signal });
  // A press in a website's frame, an artifact's frame or another window sends the page no pointerdown, only its window's blur, so the list and the
  // meter's menu close then; a list still on its way is dropped.
  window.addEventListener(
    'blur',
    () => {
      list.dismiss();
      meter.close();
    },
    { signal },
  );
  signal.addEventListener('abort', () => {
    clearTimeout(sentTimer);
    clearDraftFiles();
    dictation.abort('closed');
  });
  followShown();

  /** The page chose another work item or session: a draft of a kind that goes then, as New session in this work item…'s, goes unsent, and the list closes. */
  const leave = (): void => {
    if (other()?.dropsOnLeave === true) {
      endPress('draft-leave');
    }

    if (kinds.leave()) {
      restoreBox();
    }

    list.close();
  };

  /** Shows the composer with the work item shown, on its Agent tab, its box focused. */
  const showComposer = (): void => {
    // The maximized column covers the conversation, which shows again.
    if (layout.maximized()) layout.maximize(false);
    if (!tabs.homeShown()) tabs.showHome();
    draw();
    (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (run: () => void) => setTimeout(run, 0))(() => box.current?.focus());
  };
  const controlOf = (which: TapControl): HTMLButtonElement | null => host.querySelector<HTMLButtonElement>(which === 'send' ? '.composer-end .send' : '.composer-mic .mic');
  /** Why a control may not act now, by the checks that draw it (`canSend`, `stops`, `startDictation`, `micDown`), for the tap diagnostics. */
  const tapState = (which: TapControl): TapState => {
    const why: string[] = [];
    const spec = other();
    const { sending, dictation: mic, micHold, live } = slice.get();
    const at = performance.now();
    const stopping = which === 'send' && stops();

    if (sending) why.push(`sending:${sendingSince?.path ?? 'unknown'}`);
    if (spec !== null && kinds.frozen()) why.push(`draft:${kinds.get()!.phase}`);
    if (!connection.connected()) why.push(`offline:${connection.state()}`);

    if (which === 'send') {
      if (interrupting) why.push('interrupting');

      if (spec === null && !stopping) {
        const conversation = session.session()?.conversation ?? 'none';

        if (models.busy()) why.push('busy');
        if (models.ahead()?.blocked === true) why.push('blocked');
        if (shownFiles().some((one) => one.path === null)) why.push('uploading');
        if (models.ahead()?.performs !== true && conversation !== 'full') why.push(`conversation:${conversation}`);
        if (models.ahead()?.performs !== true && text().trim() === '' && live.trim() === '' && shownFiles().length === 0) why.push('empty');
      } else if (spec !== null && !kinds.frozen() && !canSend()) {
        why.push('draft-not-ready');
      }
    } else if (!dictation.supported) {
      why.push('no-dictation');
    }

    if (micHold !== null) why.push(`mic-hold:${micHold}`);
    if (micPressed !== null) why.push(`mic-pressed:${micPressed.phase}:${micPressed.key ? 'key' : 'pointer'}`);
    if (holding !== null) why.push('holding');

    const ms = (since: number | null): string => (since === null ? '-' : String(Math.round(at - since)));

    return {
      mode: which === 'mic' ? `mic:${mic}` : stopping ? 'stop' : spec === null ? 'send' : `draft-${spec.kind}`,
      disabled: controlOf(which)?.disabled === true,
      why: why.map((one) => one.replace(/[^A-Za-z0-9:-]/g, '-')),
      detail: `sendingMs=${ms(sendingSince?.at ?? null)} draftMs=${ms(frozenSince)} conn=${connection.state().replace(/[^A-Za-z0-9-]/g, '-')}`,
    };
  };

  const tapWatch = composerTaps(
    {
      document,
      window,
      control: controlOf,
      box: taps?.box ?? ((element) => element.getBoundingClientRect()),
      hit: taps?.hit ?? ((x, y) => (typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null)),
      state: tapState,
      mark: (which) => (which === 'send' ? String(acted) : `${acted}/${slice.get().dictation}/${slice.get().micHold ?? '-'}`),
      drawn: () => `${draws.started}/${draws.finished}`,
      tail: (which) => (which === 'mic' ? dictation.trace() : ''),
      report: (problem, trace) => voice.problem('composer', problem, trace),
      now: () => performance.now(),
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    },
    signal,
  );

  return {
    // ---- Selectors ----
    /** The composer's state and its changes: the conversation follows the live words and the sends, and the page shows the composer on every tab while dictation is on. */
    get: (): ComposerState => slice.get(),
    subscribe: slice.subscribe,
    /**
     * The drafts of other kinds than the reply: whether one shows for a work item's key, of `kind` when given, as New session in this work
     * item…'s, which the page's header and Agent tab show in place of the current session.
     */
    drafts: {
      subscribe: kinds.subscribe,
      drafting: kinds.drafting,
      /** Adds a kind's spec, as the list header's New session's, built after the composer; the composer draws again on each of `changes`. */
      register(spec: DraftKindSpec, changes: (listener: () => void) => () => void): void {
        kinds.register(spec);
        signal.addEventListener('abort', changes(() => draw()));
      },
      /** The draft shown, with its phase as it is now; null while the reply shows. */
      shown: kinds.get,
    },
    /** Whether the mic is held, its release sending the box, so the hold-to-talk button and key wait for it. */
    micHeld: (): boolean => slice.get().micHold !== null,
    /** Whether dictation is on, which shows the composer on every tab. */
    dictating: (): boolean => slice.get().dictation !== 'off',
    /** The page's mics, one listening at a time, and the log of their ends, which the other mics share. */
    voice,
    /** The mic's press made with the hold-to-talk key while the composer shows. */
    micKey,
    /**
     * The mic's pointer handlers, which the hold-to-talk button shares while the composer shows outside the phone's layout, so one finger at a
     * time holds either.
     */
    micHandlers: micPress.handlers,
    micShown,
    /** Starts dictation into the box, as a tap of the mic does. */
    dictate: (): void => startDictation(),
    /** Whether the session shown takes a reply: Send's condition for a reply, which the hold-to-talk button shares. */
    talks: replies,
    hidden,
    Shows,
    /**
     * The note above the composer while a draft of another kind shows, such as a harness's warning, empty while it has nothing to say; null
     * without a draft. The page draws it, since the ended or earlier session's note shares its place and does not show under a draft.
     */
    draftNote(): VNode | null {
      const spec = other();

      return spec === null ? null : (spec.note(kinds.get()!, controls) ?? <></>);
    },

    // ---- Commands ----
    /** A quote of lines joins the end of the message being written, after a blank line, and the box takes the focus. */
    quote(lines: string): void {
      const typed = text().trim() === '' ? lines : `${text().replace(/\s+$/, '')}\n\n${lines}`;

      editing.changed(typed);
      set({ text: typed });
      box.current?.setSelectionRange(typed.length, typed.length);
      keep();
      box.current?.focus();
    },
    giveBack,
    /** The key of a work item of the shown environment, which `giveBack`, `sendWords` and the New session draft name it by. */
    keyOf,
    /** A model's name in a harness, as the model chip's lists name it. */
    modelLabel: (harness: string, id: string): string => models.label(harness, id),
    /**
     * Sends dictated words alone to a work item's current session, through Send's path, while the composer still shows that work item and
     * session and it takes a message; the box and its draft stay as they are. Words not sent go back below the draft, with why.
     */
    async sendWords(workItemId: string, sessionId: string, words: string): Promise<void> {
      const current = session.session();

      if (words.trim() === '' || shown() !== workItemId || current?.id !== sessionId || !replies()) {
        return;
      }

      // Words with a change waiting in the model chip go with it, as Send sends them.
      const plan = models.plan({ from: workItemId, text: words, typed: words, attached: [], command: false, dictated: true, owns: 'words' });

      if (plan !== null) {
        if ('error' in plan) giveBack(workItemId, words, plan.error, true);
        else await sendChoice(plan);
        return;
      }

      const answer = await sendShown(workItemId, current, words, false, true);

      if ('taken' in answer) {
        if (workItemId === shown()) {
          confirmSent();
        }
      } else {
        giveBack(workItemId, words, 'refused' in answer ? answer.refused : answer.failed, true);
      }
    },
    /**
     * A not-sent event for a message no card took: its text goes back to its own work item's draft when it is this page's or the server gives it
     * back; `item` names that work item's key in another environment than the one shown.
     */
    notSent(message: MessageView, error: string, back: boolean, item?: string): void {
      settlePending((one) => one.messageId === message.id);

      // A message that carried the model chip's change gives back what its box held, files too, with why, the change still waiting.
      const op = models.unsent(message.id);

      if (op !== null) {
        sends.notSent(message, error, true);
        refusedBack(op.from, op.typed, error, op.dictated, op.attached, op.owns === 'words');
        return;
      }

      if (sends.notSent(message, error, back)) {
        giveBack(item ?? (message.workItemId === null ? null : keyOf(message.workItemId)), message.text, error, message.origin === 'voice');
      }
    },
    takeUnsent: (messageId: string): string | undefined => sends.takeUnsent(messageId),
    /** The messages on their way, which the conversation shows until the server shows its own. */
    pending: (): readonly ComposerSent[] => slice.get().pending,
    /**
     * The dropdown's New session in this work item…: an empty draft in the shown work item, its composer focused; nothing starts until its first
     * message is sent. The work item's own draft is kept for when the page goes back to its session.
     */
    newSession: (): void => openDraft('new-session'),
    /** Change start… on the queued work item shown: its draft, its composer focused; nothing changes until it is saved. */
    changeStart: (): void => {
      openDraft('change-start');
      showComposer();
    },
    /**
     * The start draft of the work item shown (startDraft.tsx): the Agent tab's line before its start, whether a work item's start is on its way
     * or its draft differs from a press of Start alone, and Start itself.
     */
    start: {
      subscribe: start.subscribe,
      summary: (): string | null => (shown() === null ? null : start.summary(shown()!)),
      pending: start.pending,
      changed: start.changed,
      machine: start.machine,
      /** Whether the composer holds `item`'s start draft, editable, seen or not. */
      holds: (item: string): boolean => other()?.kind === 'start' && shown() === item && !kinds.frozen(),
      /** Whether the composer shows the start draft of `item` where the operator sees it. */
      inView: (item: string): boolean => other()?.kind === 'start' && shown() === item && !hidden() && !layout.listing(),
      /** Starts the work item shown through its draft's one send, as the composer's Start does. */
      send: async (): Promise<void> => {
        if (shown() !== null && other() === null) followShown();
        if (other()?.kind !== 'start') return;
        // A press on a work item just opened waits for its start draft's reads, then starts once.
        if (!canSend() && start.reading(shown()!)) start.wait(shown());
        else await submit();
      },
      show: showComposer,
      /**
       * Words a hold of the hidden composer heard for `item`'s start draft: they join its box, nothing is sent, and the composer shows; false when
       * that draft no longer shows, so the caller keeps them elsewhere.
       */
      words(item: string, words: string): boolean {
        if (other()?.kind !== 'start' || shown() !== item || kinds.frozen()) return false;

        const typed = joinWords(text(), words);

        kinds.keepDictated(true);
        set({ text: typed });
        editing.changed(typed);
        keep();
        showComposer();
        return true;
      },
    },
    leave,
    /**
     * Whether the page can choose another work item or session now: not while a New session draft, the list header's or in this work item…,
     * which goes then, holds a message, which the operator is asked to discard first; Discard drops it and runs `go`, the choice again.
     */
    mayLeave(go: () => void): boolean {
      if ((other()?.kind !== 'new-session' && other()?.kind !== 'new-work-item') || kinds.frozen() || (text().trim() === '' && shownDraftFiles().length === 0)) return true;

      asking.set(go);
      return false;
    },
    /** The question `mayLeave` asks, in the page's dialog host. */
    LeaveAsk: (): VNode | null => {
      const go = asking.get();

      if (go === null) return start.Ask();

      const keep = (): void => asking.set(null);

      return (
        <Confirm
          title="Discard the new session's first message?"
          titleId="leave-ask-title"
          go="Discard"
          action="leave-discard"
          danger
          keep="Keep"
          keepAction="leave-keep"
          onGo={() => {
            asking.set(null);
            leave();
            go();
          }}
          onKeep={keep}
        />
      );
    },
  };
}

export type ComposerFeature = ReturnType<typeof composerFeature>;
