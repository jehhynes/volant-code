// The composer: its Sent line, the line on what Send will do, its box with the `@` and `/` lists, the attached files, the text and the live words,
// the footer's controls, a draft's row of chips above it, and the notes above that; each control with its handler.
import type { ComponentChildren, ComponentProps, RefObject, VNode } from 'preact';
import type { IconTone } from '@volant/shared/list/marks';
import type { PageRowIssue } from '@volant/shared/routes/listHeaderRoutes';
import type { EarlierReply, SessionView } from '@volant/shared/routes/sessionRoutes';
import { useRef } from 'preact/hooks';
import { FileIcon } from '../files/fileIcons.js';
import { ModelPicker } from '../models/modelPicker.js';
import { handlersContext } from '../shell/handlersContext.js';
import { SubagentMark } from '../shell/childSessionMark.js';
import { HarnessMark } from '../shell/harnessIcons.js';
import { AttachedFiles } from './attachments.js';
import type { Attached } from './attachments.js';
import { QuestionsChip } from './cardLinks.js';
import { ContextMeter } from './contextMeter.js';
import type { DraftKind } from './drafts.js';
import type { DraftCancel } from './kindDrafts.js';
import type { NewDraft } from './newDraft.js';
import { LiveWords, MicButton, useLiveWords } from './voiceControls.js';
import { Note } from './note.js';
import { PlaceChip } from './placeChip.js';
import type { PlaceView } from './placeChip.js';

const COMPOSER_MAX_PX = 200;

/** The composer box's tallest: 200 px, or a third of the visible height, the keyboard's room left out where the browser reports it (V5). */
export function composerMax(view: { innerHeight: number; visualViewport?: { height: number } | null }): number {
  const height = view.visualViewport?.height ?? view.innerHeight;

  return height > 0 ? Math.min(COMPOSER_MAX_PX, Math.round(height / 3)) : COMPOSER_MAX_PX;
}

/** What the composer's list shows: files and folders after `@`, or the session's slash commands after `/`. */
export type ComposerMenu = { readonly kind: 'files'; readonly items: ReadonlyArray<{ readonly path: string; readonly dir: boolean }> } | { readonly kind: 'commands'; readonly items: ReadonlyArray<{ readonly name: string; readonly description: string }> };

/** What the composer shows. */
export interface ComposerView {
  /** The chip of questions waiting over the composer. */
  chip: ComponentProps<typeof QuestionsChip>;
  /** Whether the Sent line shows, for a message sent from another tab. */
  sent: boolean;
  /** The `@` or `/` list open, with its active option. */
  menu: { readonly list: ComposerMenu; readonly active: number } | null;
  files: readonly Attached[];
  filesReadOnly?: boolean;
  text: string;
  /** Dictated words that may still change; '' for none. */
  live: string;
  placeholder: string;
  disabled: boolean;
  /** While a message is on its way, the box is read-only until the server answers. */
  readOnly: boolean;
  /** Whether the + button takes files: a session the composer can talk to. */
  attach: boolean;
  /** Whether Send, or Stop, takes a press. */
  send: boolean;
  /** Send shows as Stop: the box is empty while the session's turn runs, which Stop interrupts. */
  stop: boolean;
  /** The context meter, which a page with no session has none of, and the mic, shown only for a session it can talk to. */
  meter: ComponentProps<typeof ContextMeter> | null;
  /** Where a reply goes, after the context meter: the shown work item's environment and project; null for a draft and while it would name nothing. */
  place: PlaceView | null;
  /** The model chip: the running session's, or a draft's (`DraftKindSpec.model`); null for none. */
  model: ComponentProps<typeof ModelPicker> | null;
  /** The line above the box while Send will do more than send, as a choice the model chip holds: its codicon, words and Undo; null for none. */
  ahead: { readonly icon: string; readonly text: ComponentChildren; readonly disabled: boolean; undo(): void } | null;
  /** Send's name while it does more than send, as "Send in a new Codex session"; null for Send's own. */
  sendLabel: string | null;
  mic: ComponentProps<typeof MicButton> | null;
  /** The kind of draft the box holds (drafts.ts), and the box's accessible name for it. */
  kind: DraftKind;
  label: string;
  /** The send button: null for Send's arrow; else one named for what it does, such as Start, drawn as the arrow where `arrow` says so. */
  button: { readonly label: string; readonly title: string; readonly hidden?: boolean; readonly arrow?: boolean } | null;
  /** A draft's chips and its Cancel, in a row above the composer; null for none. */
  chips: VNode | null;
  cancel: DraftCancel | null;
  /** The box and the meter's host, which the composer's own code reads. */
  box: RefObject<HTMLTextAreaElement | null>;
  meterHost: RefObject<HTMLSpanElement | null>;
}

/** What the composer's controls do, given by the composer feature. */
export interface ComposerActions {
  /** The box's text changed by typing, a paste or an input method. */
  input(box: HTMLTextAreaElement): void;
  key(event: KeyboardEvent, box: HTMLTextAreaElement): void;
  paste(event: ClipboardEvent): void;
  /** An option of the list chosen with the pointer. */
  choose(index: number): void;
  send(): void;
  /** Stop: interrupts the session's turn. */
  stop(): void;
  /** The + button: opens the browser's file picker while the composer takes files. */
  pick(picker: HTMLInputElement): void;
  attach(files: readonly File[]): void;
  remove(id: number): void;
  /** The Sent line's Show: the Agent tab, where the reply shows. */
  showAgent(): void;
}

const ComposerActionsContext = handlersContext<ComposerActions>('A composer control');

/** The id of the composer list's option at `index`, which the box names as its active one. */
export const composerOptionId = (index: number): string => `composer-option-${index}`;

/** The composer's `@` or `/` list, the active option marked, or what found nothing as an option that cannot be chosen; a press chooses and keeps the focus in the box. */
function Menu({ list, active }: { list: ComposerMenu; active: number }) {
  const actions = ComposerActionsContext.use();
  const press = (index: number) => (event: MouseEvent) => {
    event.preventDefault();
    actions.choose(index);
  };

  if (list.items.length === 0) {
    return (
      <div class="menu-empty" role="option" aria-disabled="true" aria-selected="false">
        {list.kind === 'files' ? 'No matching files' : 'No matching commands'}
      </div>
    );
  }

  return (
    <>
      {list.kind === 'files'
        ? list.items.map((item, index) => (
            <div class={`menu-item${index === active ? ' active' : ''}`} id={composerOptionId(index)} role="option" aria-selected={index === active} data-index={String(index)} onMouseDown={press(index)}>
              {item.dir ? <span class="codicon codicon-folder" aria-hidden="true"></span> : <FileIcon path={item.path} />}
              <span class="menu-name">{item.path}</span>
            </div>
          ))
        : list.items.map((item, index) => (
            <div class={`menu-item command${index === active ? ' active' : ''}`} id={composerOptionId(index)} role="option" aria-selected={index === active} data-index={String(index)} onMouseDown={press(index)}>
              <span class="menu-label">/{item.name}</span>
              {item.description === '' ? null : <span class="menu-description">{item.description}</span>}
            </div>
          ))}
    </>
  );
}

/** Sizes the box to its text, up to `composerMax`. */
function size(box: HTMLTextAreaElement): void {
  box.style.height = 'auto';
  box.style.height = `${Math.min(box.scrollHeight, composerMax(window))}px`;
}

/**
 * The box: the text, and dictated words that may still change dimmed right after it, on its line, from a copy of the text laid out under the box.
 * It grows with its text at every draw, and new live words scroll into view at its end.
 */
function Box({ view }: { view: ComposerView }) {
  const actions = ComposerActionsContext.use();
  const mirror = useRef<HTMLDivElement>(null);
  const options = view.menu !== null && view.menu.list.items.length > 0;

  useLiveWords(view.box, mirror, view.live, size);

  return (
    <div class="composer-input">
      <LiveWords text={view.text} live={view.live} mirror={mirror} />
      {/* The box names the list it completes from and its active option, as a combobox does; a textarea may not take that role. */}
      <textarea
        ref={view.box}
        rows={1}
        aria-label={view.label}
        aria-autocomplete="list"
        aria-controls="composer-list"
        aria-activedescendant={options ? composerOptionId(view.menu!.active) : undefined}
        placeholder={view.placeholder}
        disabled={view.disabled}
        readOnly={view.readOnly}
        value={view.text}
        onInput={(event) => actions.input(event.currentTarget)}
        onKeyDown={(event) => actions.key(event, event.currentTarget)}
        onPaste={(event) => actions.paste(event)}
        onScroll={(event) => void (mirror.current!.scrollTop = event.currentTarget.scrollTop)}
      ></textarea>
    </div>
  );
}

/**
 * The composer: its Sent line and a draft's row of chips and Cancel over the box; in the box the list, the files, the text and live words, and
 * the footer's controls.
 */
export function Composer({ view, actions }: { view: ComposerView; actions: ComposerActions }) {
  const picker = useRef<HTMLInputElement>(null);
  const menu = view.menu;

  return (
    <ComposerActionsContext.Provider value={actions}>
      {/* While a card that can be answered is out of view, how many of its questions wait. */}
      <QuestionsChip {...view.chip} />
      <div class="composer-sent" role="status" hidden={!view.sent}>
        <span class="codicon codicon-check" aria-hidden="true"></span>
        <span>Sent.</span>
        <button type="button" class="mp-link" data-action="sent-show" onClick={actions.showAgent}>
          Show
        </button>
      </div>
      {view.chips === null && view.cancel === null ? null : (
        <div class="draft-choices">
          <div class="draft-chips" role="group" aria-label="Choices">
            {view.chips}
          </div>
          {view.cancel === null ? null : (
            <button type="button" class="dialog-button draft-cancel" data-action="draft-cancel" disabled={view.cancel.disabled} onClick={view.cancel.press}>
              Cancel
            </button>
          )}
        </div>
      )}
      <div class="composer" data-draft-kind={view.kind}>
        <div class="glass composer-menu" id="composer-list" role="listbox" hidden={menu === null} aria-label={menu === null ? undefined : menu.list.kind === 'files' ? 'Files' : 'Slash commands'}>
          {menu === null ? null : <Menu list={menu.list} active={menu.active} />}
        </div>
        {view.ahead === null ? null : (
          <div class="composer-ahead" role="status">
            <span class={`codicon codicon-${view.ahead.icon}`} aria-hidden="true"></span>
            <span class="composer-ahead-text">{view.ahead.text}</span>
            <button type="button" class="mp-link" data-action="held-undo" disabled={view.ahead.disabled} onClick={view.ahead.undo}>
              Undo
            </button>
          </div>
        )}
        <AttachedFiles files={view.files} onRemove={actions.remove} readOnly={view.filesReadOnly === true} />
        <Box view={view} />
        <div class="composer-footer">
          <div class="composer-controls">
            {/* The + button opens the browser's file picker, which a phone offers its camera and photos in too. */}
            <button class="composer-tool attach" type="button" data-tip="Attach files…" aria-label="Attach files" disabled={!view.attach} onClick={() => actions.pick(picker.current!)}>
              <span class="codicon codicon-attach" aria-hidden="true"></span>
            </button>
            <input
              ref={picker}
              class="attach-input"
              type="file"
              multiple
              hidden
              tabindex={-1}
              aria-hidden="true"
              onChange={(event) => {
                actions.attach([...(event.currentTarget.files ?? [])]);
                event.currentTarget.value = '';
              }}
            />
            <span class="context-meter" ref={view.meterHost}>
              {view.meter === null ? null : <ContextMeter {...view.meter} />}
            </span>
            {view.place === null ? null : <PlaceChip view={view.place} />}
            {view.model === null ? null : <ModelPicker {...view.model} />}
          </div>
          <div class="composer-end">
            <span class="composer-mic">{view.mic === null ? null : <MicButton {...view.mic} />}</span>
            {/* A press on Send or Stop leaves the focus in the box, so you can go on typing; Tab still reaches it. */}
            {view.button?.hidden === true ? null : <button
              class={view.button === null ? (view.stop ? 'send stop' : 'send') : view.button.arrow === true ? 'send' : 'send send-text'}
              type="button"
              data-tip={view.stop ? 'Stop' : (view.button?.title ?? view.sendLabel ?? 'Send (Enter)')}
              aria-label={view.stop ? 'Stop' : (view.button?.label ?? view.sendLabel ?? 'Send')}
              disabled={!view.send}
              onMouseDown={(event) => document.activeElement === view.box.current && event.preventDefault()}
              onClick={view.stop ? actions.stop : actions.send}
            >
              {view.button === null || view.button.arrow === true ? view.stop ? <span class="stop-square" aria-hidden="true"></span> : <span class="codicon codicon-arrow-up"></span> : view.button.label}
            </button>}
          </div>
        </div>
      </div>
    </ComposerActionsContext.Provider>
  );
}

/** What the note above the composer offers: Resume, the current session from an earlier one, and Stop session for an earlier one still running. */
export interface EndedNoteActions {
  resume(): void;
  showCurrent(workItemId: number): void;
  stop(sessionId: string): void;
}

/** The earlier session's note, by what a reply in it does (`SessionView.earlier`), and the box's placeholder, which says what a reply does. */
export const EARLIER_NOTES: Record<EarlierReply, [string, string?]> = {
  resumes: ['Earlier session.', "Reply to make it the current session…"],
  beside: ['Earlier session. The current one still runs in this folder.', "Reply to make it current beside the other…"],
  running: ['Earlier session, still running.', "Reply to make it current again…"],
  'read-only': ['Earlier session.'],
  // A child takes replies as itself: the header's link goes back to its parent, and an ended one offers Resume as any session does.
  child: ['Child session.', 'Message the child session…'],
};

const ISSUE_ICONS: Record<IconTone, string> = {
  error: 'error',
  attention: 'warning',
  muted: 'debug-pause',
};

/**
 * The note in the composer's place while a subagent shows: it takes no message, and Back shows what it ran under. While its session waits on
 * the operator, the note says so and goes to the session, where the request is.
 */
export function renderSubagentNote(owner: SessionView | null, parent: string, actions: { back(): void; session(): void; retry(): void }, error: string | null = null): VNode {
  const waits = owner !== null && (owner.waitingFor !== null || (owner.permissions?.length ?? 0) > 0 || owner.interactions.length > 0);

  // A read that failed says why, with Retry, before anything else: what the pane shows is not the subagent's latest. While the session waits on
  // the operator, the note still says so and goes to it, so the wait stays in reach.
  if (error !== null) {
    return (
      <div class="session-note subagent-note earlier-warning" role="status">
        <span class={`codicon codicon-${waits ? 'shield' : 'warning'} state-icon tone-attention`} aria-hidden="true"></span>
        <span class="session-note-text">{waits ? `${error} ${owner.title} waits on you.` : error}</span>
        <button type="button" class="session-resume emphasis" data-action="subagent-retry" onClick={actions.retry}>
          Retry
        </button>
        <button type="button" class="session-resume" data-action="subagent-back" onClick={waits ? actions.session : actions.back}>
          {waits ? `Go to ${owner.title}` : `Back to ${parent}`}
        </button>
      </div>
    );
  }

  return (
    <div class={`session-note subagent-note${waits ? ' earlier-warning' : ''}`} role="status">
      {waits ? <span class="codicon codicon-shield state-icon tone-attention" aria-hidden="true"></span> : <SubagentMark class="state-icon tone-muted" />}
      <span class="session-note-text">{waits ? `${owner.title} waits on you.` : `Subagent of ${parent}. View-only: a subagent takes no messages.`}</span>
      <button type="button" class={`session-resume${waits ? ' emphasis' : ''}`} data-action="subagent-back" onClick={waits ? actions.session : actions.back}>
        {waits ? `Go to ${owner.title}` : `Back to ${parent}`}
      </button>
    </div>
  );
}

/**
 * The note above the composer for an earlier session, an active work item error or warning, or an ended session, with Resume when resumable.
 * When a work item has an active error or warning and its session has ended, both combine into one calm note with Resume beside the message.
 */
export function renderEndedNote(session: SessionView | null, resuming: boolean, actions: EndedNoteActions, earlierOf: number | null = null, issue: PageRowIssue | null = null): VNode | null {
  // An earlier session of work item `earlierOf` offers no Resume, ended or not: a reply resumes it. It warns what a reply does, offers a way back
  // to the current session, and Stop session while it still runs; why one takes no reply is the box's placeholder.
  if (earlierOf !== null && session !== null && session.earlier !== 'child') {
    const reply = session.earlier ?? 'read-only';
    const [text] = EARLIER_NOTES[reply];

    return (
      <div class={`session-note${reply === 'read-only' ? '' : ' earlier-warning'}`} role="status">
        <span class={`codicon codicon-history state-icon tone-${reply === 'read-only' ? 'muted' : 'attention'}`} aria-hidden="true"></span>
        <span class="session-note-text">{text}</span>
        {reply === 'running' ? (
          <button type="button" class="session-resume emphasis danger" data-action="stop-earlier" onClick={() => actions.stop(session.id)}>
            Stop session
          </button>
        ) : null}
        <button type="button" class="session-resume emphasis" data-action="select" data-work-item={String(earlierOf)} onClick={() => actions.showCurrent(earlierOf)}>
          Show current session
        </button>
      </div>
    );
  }

  const ended = session?.state === 'ended';

  if (!ended && issue === null) {
    return null;
  }

  const resumable = ended && session.conversation !== 'none';
  const icon = issue !== null ? ISSUE_ICONS[issue.tone] : 'stop-circle';
  const tone = issue !== null ? issue.tone : 'muted';
  const text = issue !== null ? issue.text : resumable ? 'Session ended.' : (session!.reason ?? "Session ended; it can't be resumed.");

  return (
    <Note icon={icon} tone={tone} text={text}>
      {resumable ? (
        <button type="button" class="session-resume emphasis" data-action="resume" disabled={resuming} onClick={actions.resume}>
          {resuming ? 'Resuming…' : 'Resume'}
        </button>
      ) : null}
    </Note>
  );
}

/**
 * The note above the composer while New session in this work item…'s draft shows, only with something to say: the session starting, a send
 * with no answer, or the warning of the harness it starts in (such as a Signed out one's) or why none is offered.
 */
export function DraftNote({ draft, phase, harness }: { draft: NewDraft; phase: 'editing' | 'sending' | 'unknown'; harness: string }) {
  const listed = draft.listed;
  const unread = draft.inherits?.error == null ? null : `What the new session runs with could not be read: ${draft.inherits.error} Trying again…`;
  const problem = listed?.error ?? unread ?? ([draft.choice.harness === undefined ? listed?.baseNote : null, listed?.warnings[harness]].filter((one) => one != null).join(' ') || null);
  const text = phase === 'sending' ? 'Starting the session…' : phase === 'unknown' ? 'No answer: the session may have started.' : problem;

  if (text === null) {
    return null;
  }

  return (
    <Note icon={phase === 'sending' ? 'loading' : 'warning'} spin={phase === 'sending'} tone={phase === 'sending' ? 'muted' : 'attention'} text={text} />
  );
}
