// The composer: its Sent line, its box with the `@` and `/` lists, the attached files, the text and the live words,
// the footer's controls, and the notes above it; each control with its handler.
import type { ComponentProps, RefObject, VNode } from 'preact';
import type { IconTone } from '@volant/shared/list/marks';
import type { PageRowIssue } from '@volant/shared/routes/listHeaderRoutes';
import type { EarlierReply, SessionView } from '@volant/shared/routes/sessionRoutes';
import { useRef } from 'preact/hooks';
import { FileIcon } from '../files/fileIcons.js';
import { ModelSelect } from '../list/modelSelect.js';
import { ModeSelect } from '../list/modeSelect.js';
import { ModelPicker } from '../models/modelPicker.js';
import type { SessionMode } from '@volant/shared/sessionMode';
import { handlersContext } from '../shell/handlersContext.js';
import { HarnessMark } from '../shell/harnessIcons.js';
import { AttachedFiles } from './attachments.js';
import type { Attached } from './attachments.js';
import { QuestionsChip } from './cardLinks.js';
import { ContextMeter } from './contextMeter.js';
import type { DraftKind } from './drafts.js';
import type { NewDraft } from './newDraft.js';
import { LiveWords, MicButton, useLiveWords } from './voiceControls.js';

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
  text: string;
  /** Dictated words that may still change; '' for none. */
  live: string;
  placeholder: string;
  disabled: boolean;
  /** While a message is on its way, the box is read-only until the server answers. */
  readOnly: boolean;
  /** Whether the + button takes files: a session the composer can talk to. */
  attach: boolean;
  send: boolean;
  /** The context meter, which a page with no session has none of, and the mic, shown only for a session it can talk to. */
  meter: ComponentProps<typeof ContextMeter> | null;
  /** The running session's model chip, null for a session with no model to show or a draft of another kind. */
  model: ComponentProps<typeof ModelPicker> | null;
  mic: ComponentProps<typeof MicButton> | null;
  /** The kind of draft the box holds (drafts.ts), and the box's accessible name for it. */
  kind: DraftKind;
  label: string;
  /** The send button: null for Send's arrow; else a text button named for what it does, such as Start. */
  button: { readonly label: string; readonly title: string; readonly hidden?: boolean } | null;
  /** The chips the draft's kind puts in the toolbar; null for none. */
  chips: VNode | null;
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
  /** The + button: opens the browser's file picker while the composer takes files. */
  pick(picker: HTMLInputElement): void;
  attach(files: readonly File[]): void;
  remove(id: number): void;
  /** The / button: starts a slash command in an empty box. */
  slash(): void;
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

/** The composer: its Sent line over the box; in the box the list, the files, the text and live words, and the footer's controls. */
export function Composer({ view, actions }: { view: ComposerView; actions: ComposerActions }) {
  const picker = useRef<HTMLInputElement>(null);
  const menu = view.menu;

  return (
    <ComposerActionsContext.Provider value={actions}>
      {/* While a card that can be answered is out of view, how many of its questions wait. */}
      <QuestionsChip {...view.chip} />
      <div class="composer-sent" role="status" hidden={!view.sent}>
        <span class="codicon codicon-check" aria-hidden="true"></span>
        <span>Sent. Its reply shows on the Agent tab.</span>
      </div>
      <div class="composer" data-draft-kind={view.kind}>
        <div class="glass composer-menu" id="composer-list" role="listbox" hidden={menu === null} aria-label={menu === null ? undefined : menu.list.kind === 'files' ? 'Files' : 'Slash commands'}>
          {menu === null ? null : <Menu list={menu.list} active={menu.active} />}
        </div>
        <AttachedFiles files={view.files} onRemove={actions.remove} />
        <Box view={view} />
        <div class="composer-footer">
          <div class="composer-controls">
            {/* The + button opens the browser's file picker, which a phone offers its camera and photos in too. */}
            <button class="composer-tool attach" type="button" title="Attach files…" aria-label="Attach files" disabled={!view.attach} onClick={() => actions.pick(picker.current!)}>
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
            <button class="composer-tool slash" type="button" title="Show slash commands (/)" aria-label="Show slash commands" onClick={actions.slash}>
              <span class="slash-glyph">/</span>
            </button>
            <span class="context-meter" ref={view.meterHost}>
              {view.meter === null ? null : <ContextMeter {...view.meter} />}
            </span>
            {view.model === null ? null : <ModelPicker {...view.model} />}
            {view.chips}
          </div>
          <div class="composer-end">
            <span class="composer-mic">{view.mic === null ? null : <MicButton {...view.mic} />}</span>
            {/* A press on Send leaves the focus in the box, so you can go on typing; Tab still reaches it. */}
            {view.button?.hidden === true ? null : <button
              class={view.button === null ? 'send' : 'send send-text'}
              type="button"
              title={view.button?.title ?? 'Send (Enter)'}
              aria-label={view.button?.label ?? 'Send'}
              disabled={!view.send}
              onMouseDown={(event) => document.activeElement === view.box.current && event.preventDefault()}
              onClick={actions.send}
            >
              {view.button === null ? <span class="codicon codicon-arrow-up"></span> : view.button.label}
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

/** The earlier session's note, by what a reply in it does (`SessionView.earlier`). */
const EARLIER_NOTES: Record<Exclude<EarlierReply, 'read-only'>, string> = {
  resumes: "Earlier session. Replying resumes it and makes it the work item's session.",
  beside: 'Earlier session. Replying resumes it beside the current session, which is still running in the same folder.',
  running: "Earlier session, still running. Replying makes it the work item's session again.",
};

const ISSUE_ICONS: Record<IconTone, string> = {
  error: 'error',
  attention: 'warning',
  muted: 'debug-pause',
};

/**
 * The note above the composer for an earlier session, an active work item error or warning, or an ended session, with Resume when resumable.
 * When a work item has an active error or warning and its session has ended, both combine into one calm note with Resume beside the message.
 */
export function renderEndedNote(session: SessionView | null, resuming: boolean, actions: EndedNoteActions, earlierOf: number | null = null, issue: PageRowIssue | null = null): VNode | null {
  // An earlier session of work item `earlierOf` offers no Resume, ended or not: a reply resumes it. It warns what a reply does, offers a way back
  // to the current session, and Stop session while it still runs; one that takes no reply is read-only, with why.
  if (earlierOf !== null && session !== null) {
    const reply = session.earlier ?? 'read-only';
    const text = reply === 'read-only' ? ['Earlier session, read-only.', session.reason].filter((one) => one !== null).join(' ') : EARLIER_NOTES[reply];

    return (
      <div class={`session-note${reply === 'read-only' ? '' : ' earlier-warning'}`} role="status">
        <span class={`codicon codicon-history state-icon tone-${reply === 'read-only' ? 'muted' : 'attention'}`} aria-hidden="true"></span>
        <span class="session-note-text">{text}</span>
        {reply === 'running' ? (
          <button type="button" class="session-resume" data-action="stop-earlier" onClick={() => actions.stop(session.id)}>
            Stop session
          </button>
        ) : null}
        <button type="button" class="session-resume" data-action="select" data-work-item={String(earlierOf)} onClick={() => actions.showCurrent(earlierOf)}>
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
  const text =
    issue !== null
      ? issue.text
      : session!.conversation === 'full'
        ? 'The session has ended. Send a message or press Resume to continue it.'
        : resumable
          ? 'The session has ended. Resume it to send a message.'
          : (session!.reason ?? 'The session has ended.');

  return (
    <div class="session-note" role="status">
      <span class={`codicon codicon-${icon} state-icon tone-${tone}`} aria-hidden="true"></span>
      <span class="session-note-text">{text}</span>
      {resumable ? (
        <button type="button" class="session-resume" data-action="resume" disabled={resuming} onClick={actions.resume}>
          {resuming ? 'Resuming…' : 'Resume'}
        </button>
      ) : null}
    </div>
  );
}

/**
 * The note above the composer while New session in this work item…'s draft shows: that nothing has started yet, the New session form's harness
 * switch while more than one harness is installed, its Model list once the harnesses are listed, its Mode select for a harness whose modes switch, and Cancel, which goes back to the current
 * session and starts nothing.
 */
export function DraftNote({ draft, phase, harness, model, otherModel, mode, cancel }: { draft: NewDraft; phase: 'editing' | 'sending' | 'unknown'; harness(id: string): void; model(model: string): void; otherModel(name: string): void; mode(mode: SessionMode): void; cancel(): void }) {
  const installed = draft.installed ?? [];
  // Its choices are the ones sent once it is sent; Cancel waits only while the send is on its way.
  const sending = phase !== 'editing';

  return (
    <div class="session-note draft-note" role="status">
      <span class="codicon codicon-add state-icon tone-muted" aria-hidden="true"></span>
      <span class="session-note-text">{phase === 'sending' ? 'Starting the session…' : phase === 'unknown' ? 'The server did not answer, so the session may have started. Cancel drops this draft.' : 'New session. It starts when you send the first message.'}</span>
      {installed.length > 1 ? (
        <div class="harness-switch" role="group" aria-label="Harness">
          {installed.map((one) => (
            <button type="button" class="harness-option" data-harness={one.id} aria-pressed={one.id === draft.harness} disabled={sending} onClick={() => harness(one.id)}>
              <HarnessMark harness={one.id} mark={one} class="harness-option-mark" />
              <span>{one.label}</span>
            </button>
          ))}
        </div>
      ) : null}
      {installed.length > 0 ? (
        <span class="draft-model">
          <ModelSelect shown={draft} disabled={sending} setModel={model} setOtherModel={otherModel} />
          <ModeSelect offered={draft.modes[draft.harness]} mode={draft.mode} disabled={sending} setMode={mode} />
        </span>
      ) : null}
      <button type="button" class="session-resume" disabled={phase === 'sending'} onClick={cancel}>
        Cancel
      </button>
    </div>
  );
}
