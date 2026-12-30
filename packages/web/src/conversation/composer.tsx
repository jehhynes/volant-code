// The composer: its Sent line, the line on what Send will do, its box with the `@` and `/` lists, the attached files, the text and the live words,
// the footer's controls, a draft's row of chips above it, and the notes above that; each control with its handler.
import type { PlainKey } from '@volant/shared/language/texts';
import type { ComponentChildren, ComponentProps, RefObject, VNode } from 'preact';
import type { IconTone } from '@volant/shared/list/marks';
import type { PageRowIssue } from '@volant/shared/routes/listHeaderRoutes';
import type { EarlierReply, SessionView } from '@volant/shared/routes/sessionRoutes';
import { useRef } from 'preact/hooks';
import { t } from '../language/pageTexts.js';
import { FileIcon } from '../files/fileIcons.js';
import { ModelPicker } from '../models/modelPicker.js';
import { handlersContext } from '../shell/handlersContext.js';
import { HarnessMark } from '../shell/harnessIcons.js';
import { MenuButton, MenuRow } from '../shell/menu.js';
import { WORKING_MS, useReadDelay } from '../shell/readDelay.js';
import { showWorking } from '../shell/working.js';
import { promptAutocorrect } from '../shell/autocorrect.js';
import { AttachedFiles } from './attachments.js';
import type { Attached } from './attachments.js';
import { QuestionsChip } from './cardLinks.js';
import type { DraftKind } from './drafts.js';
import type { DraftCancel } from './kindDrafts.js';
import type { NewDraft } from './newDraft.js';
import { LiveBox, MicButton } from './voiceControls.js';
import { Note } from './note.js';
import { PlaceChip } from './placeChip.js';
import type { PlaceView } from './placeChip.js';

/** What the composer's list shows: files and folders after `@`, or the session's slash commands after `/`. */
export type ComposerMenu = { readonly kind: 'files'; readonly items: ReadonlyArray<{ readonly path: string; readonly dir: boolean }> } | { readonly kind: 'commands'; readonly items: ReadonlyArray<{ readonly name: string; readonly description: string; readonly file?: string }> };

/** What the composer shows. */
export interface ComposerView {
  /** The chip of questions waiting over the composer. */
  chip: ComponentProps<typeof QuestionsChip>;
  /** The `@` or `/` list open, with its active option. */
  menu: { readonly list: ComposerMenu; readonly active: number } | null;
  files: readonly Attached[];
  filesReadOnly?: boolean;
  text: string;
  /** Dictated words that may still change; '' for none. */
  live: string;
  placeholder: string;
  /** Whether the message on its way is from this box, whose placeholder says so once it takes long; null with none. */
  sending: boolean | null;
  disabled: boolean;
  /** While a draft of another kind is on its way or got no answer. */
  readOnly: boolean;
  /** Whether the attach button takes files: a session the composer can talk to. */
  attach: boolean;
  /** Whether Send, or Stop, takes a press. */
  send: boolean;
  /** Send shows as Stop: the box is empty while the session's turn runs, which Stop interrupts. */
  stop: boolean;
  /** A Stop is on its way: its spinner stays, whatever the box takes meanwhile, until it settles. */
  stopping: boolean;
  /** Send was pressed and waits for dictation's last words, the message still in the box. */
  waiting: boolean;
  /** Where a reply goes, after the paper clip: the shown work item's environment and project; null for a draft and while it would name nothing. */
  place: PlaceView | null;
  /** The model chip: the running session's, or a draft's (`DraftKindSpec.model`); null for none. */
  model: ComponentProps<typeof ModelPicker> | null;
  /** The line above the box while Send will do more than send, as a choice the model chip holds: its codicon, words and Undo; null for none. */
  ahead: { readonly icon: string; readonly text: ComponentChildren; readonly disabled: boolean; undo(): void } | null;
  /** Send's name while it does more than send, as "Send in a new Codex session"; null for Send's own. */
  sendLabel: string | null;
  /** The mic, shown only for a session the page can talk to. */
  mic: ComponentProps<typeof MicButton> | null;
  /** The kind of draft the box holds (drafts.ts), and the box's accessible name for it. */
  kind: DraftKind;
  label: string;
  /** The send button: null for Send's arrow; else one named for what it does, such as Start, drawn as the arrow where `arrow` says so. */
  button: { readonly label: string; readonly title: string; readonly hidden?: boolean; readonly arrow?: boolean } | null;
  /** A draft's chips and its Cancel, in a row above the composer; null for none. */
  chips: VNode | null;
  cancel: DraftCancel | null;
  /** The box, which the composer's own code reads. */
  box: RefObject<HTMLTextAreaElement | null>;
}

/** What the composer's controls do, given by the composer feature. */
export interface ComposerActions {
  /** The box's text changed by typing, a paste or an input method. */
  input(box: HTMLTextAreaElement): void;
  /** Typing, a paste or a deletion is about to change the box's text. */
  beforeInput(): void;
  key(event: KeyboardEvent, box: HTMLTextAreaElement): void;
  paste(event: ClipboardEvent): void;
  /** An option of the list chosen with the pointer. */
  choose(index: number): void;
  send(): void;
  /** Stop: interrupts the session's turn. */
  stop(): void;
  /** Attaches the images the clipboard holds. */
  pasteImage(): void;
  /** Opens the browser's file picker while the composer takes files. */
  pick(picker: HTMLInputElement): void;
  attach(files: readonly File[]): void;
  remove(id: number): void;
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
        {t(list.kind === 'files' ? 'conversation.composer.noFiles.empty' : 'conversation.composer.noCommands.empty')}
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

/** The box: the text, and dictated words that may still change after it (`LiveBox`). */
function Box({ view }: { view: ComposerView }) {
  const actions = ComposerActionsContext.use();
  const options = view.menu !== null && view.menu.list.items.length > 0;
  const sending = useReadDelay(view.sending !== null, null, WORKING_MS) && view.sending === true;

  return (
    <LiveBox class="composer-input" text={view.text} live={view.live}>
      {/* The box names the list it completes from and its active option, as a combobox does; a textarea may not take that role. */}
      <textarea
        ref={view.box}
        rows={1}
        autocorrect={promptAutocorrect()}
        aria-label={view.label}
        aria-autocomplete="list"
        aria-controls="composer-list"
        aria-activedescendant={options ? composerOptionId(view.menu!.active) : undefined}
        placeholder={sending ? t('conversation.composer.sending.status') : view.placeholder}
        disabled={view.disabled}
        readOnly={view.readOnly}
        value={view.text}
        onBeforeInput={actions.beforeInput}
        onInput={(event) => actions.input(event.currentTarget)}
        onKeyDown={(event) => actions.key(event, event.currentTarget)}
        onPaste={(event) => actions.paste(event)}
      ></textarea>
    </LiveBox>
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
      {view.chips === null && view.cancel === null ? null : (
        <div class="draft-choices">
          <div class="draft-chips" role="group" aria-label={t('conversation.composer.choices.label')}>
            {view.chips}
          </div>
          {view.cancel === null ? null : (
            <button type="button" class="dialog-button draft-cancel" data-action="draft-cancel" disabled={view.cancel.disabled} onClick={view.cancel.press}>
              {t('common.cancel.label')}
            </button>
          )}
        </div>
      )}
      <div class="composer" data-draft-kind={view.kind}>
        <div class="glass composer-menu" id="composer-list" role="listbox" hidden={menu === null} aria-label={menu === null ? undefined : t(menu.list.kind === 'files' ? 'conversation.composer.files.label' : 'conversation.composer.commands.label')}>
          {menu === null ? null : <Menu list={menu.list} active={menu.active} />}
        </div>
        {view.ahead === null ? null : (
          <div class="composer-ahead" role="status">
            <span class={`codicon codicon-${view.ahead.icon}`} aria-hidden="true"></span>
            <span class="composer-ahead-text">{view.ahead.text}</span>
            <button type="button" class="mp-link" data-action="held-undo" disabled={view.ahead.disabled} onClick={view.ahead.undo}>
              {t('common.undo.label')}
            </button>
          </div>
        )}
        <AttachedFiles files={view.files} onRemove={actions.remove} readOnly={view.filesReadOnly === true} />
        <Box view={view} />
        <div class="composer-footer">
          <div class="composer-controls">
            <MenuButton as="span" anchor="menu-anchor attach-anchor" class="composer-tool attach" name={t('conversation.attach.open.label')} title={t('conversation.attach.open.tip')} icon="attach" disabled={!view.attach} menu="">
              {(close) => (
                <>
                  <MenuRow action="attach-paste" icon="clippy" label={t('conversation.attach.paste.label')} onClick={() => (close(true), actions.pasteImage())} />
                  {/* The browser's file picker, which a phone offers its camera and photos in too. */}
                  <MenuRow action="attach-pick" icon="folder-opened" label={t('conversation.attach.choose.label')} onClick={() => (close(true), actions.pick(picker.current!))} />
                </>
              )}
            </MenuButton>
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
            {view.place === null ? null : <PlaceChip view={view.place} />}
            {view.model === null ? null : <ModelPicker {...view.model} />}
          </div>
          <div class="composer-end">
            <span class="composer-mic">{view.mic === null ? null : <MicButton {...view.mic} />}</span>
            {/* A press on Send or Stop leaves the focus in the box, so you can go on typing; Tab still reaches it. */}
            {view.button?.hidden === true ? null : <button
              class={view.button === null ? (view.stop ? 'send stop' : 'send') : view.button.arrow === true ? 'send' : 'send send-text'}
              type="button"
              data-tip={view.stop ? t('conversation.composer.stop.label') : (view.button?.title ?? view.sendLabel ?? t('conversation.composer.send.tip'))}
              aria-label={view.stop ? t('conversation.composer.stop.label') : (view.button?.label ?? view.sendLabel ?? t('conversation.composer.send.label'))}
              aria-busy={view.stopping || view.waiting ? 'true' : undefined}
              disabled={!view.send}
              onMouseDown={(event) => document.activeElement === view.box.current && event.preventDefault()}
              onClick={view.stop ? actions.stop : actions.send}
            >
              {view.button === null || view.button.arrow === true ? view.stopping ? null : view.stop ? <span class="stop-square" aria-hidden="true"></span> : <span class="codicon codicon-arrow-up"></span> : view.button.label}
            </button>}
          </div>
        </div>
      </div>
    </ComposerActionsContext.Provider>
  );
}

/** What the note above the composer offers: the current session from an earlier one, and Stop session for an earlier one still running. */
export interface SessionNoteActions {
  showCurrent(workItemId: number): void;
  stop(sessionId: string): Promise<unknown> | void;
}

/** The keys of the earlier session's note, by what a reply in it does (`SessionView.earlier`), and of the box's placeholder, which says what a reply does. */
export const EARLIER_NOTES: Record<EarlierReply, [PlainKey, PlainKey?]> = {
  resumes: ['conversation.earlier.resumes.note', 'conversation.earlier.resumes.placeholder'],
  beside: ['conversation.earlier.beside.note', 'conversation.earlier.beside.placeholder'],
  running: ['conversation.earlier.running.note', 'conversation.earlier.running.placeholder'],
  'read-only': ['conversation.earlier.resumes.note'],
  // A child takes replies as itself: the header's link goes back to its parent, and a reply resumes an ended one as any session's does.
  child: ['conversation.earlier.child.note', 'conversation.earlier.child.placeholder'],
};

const ISSUE_ICONS: Record<IconTone, string> = {
  error: 'error',
  attention: 'warning',
  muted: 'debug-pause',
};

/**
 * What stands in the composer's place while a subagent shows, which takes no message: a link back to its parent, a subagent where it is
 * `nested`, else its session. While its session waits on the operator, a note says so and goes to the session, where the request is; a read
 * that failed says why, with Retry, as what the pane shows is not the subagent's latest.
 */
export function renderSubagentNote(owner: SessionView | null, nested: boolean, actions: { back(): void; session(): void; retry(): void }, error: string | null = null): VNode {
  const waits = owner !== null && (owner.waitingFor !== null || (owner.permissions?.length ?? 0) > 0 || owner.interactions.length > 0);
  const back = t(nested ? 'conversation.subagent.backToSubagent.label' : 'conversation.subagent.backToSession.label');

  if (error === null && !waits) {
    return (
      <button type="button" class="subagent-note subagent-link" data-action="subagent-back" onClick={actions.back}>
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
        {back}
      </button>
    );
  }

  return (
    <div class="session-note subagent-note earlier-warning" role="status">
      <span class={`codicon codicon-${waits ? 'shield' : 'warning'} state-icon tone-attention`} aria-hidden="true"></span>
      <span class="session-note-text">{[error, waits ? t('conversation.subagent.ownerWaits.note', { session: owner.title }) : null].filter((one) => one !== null).join(' ')}</span>
      {error === null ? null : (
        <button type="button" class="session-resume emphasis" data-action="subagent-retry" onClick={actions.retry}>
          {t('common.retry.label')}
        </button>
      )}
      <button type="button" class={`session-resume${error === null ? ' emphasis' : ''}`} data-action="subagent-back" data-tip={waits ? t('conversation.subagent.goToOwner.tip', { session: owner.title }) : back} onClick={waits ? actions.session : actions.back}>
        {t(waits ? 'conversation.subagent.goToOwner.label' : 'common.back.label')}
      </button>
    </div>
  );
}

/**
 * The note above the composer for an earlier session, a running turn's warning, or an active work item error or warning, in that order. An ended session has none: the header's icon shows
 * it ended, and a message resumes it or the box's placeholder says why it can't be resumed.
 */
export function renderSessionNote(session: SessionView | null, actions: SessionNoteActions, earlierOf: number | null = null, issue: PageRowIssue | null = null): VNode | null {
  const warning = session?.turnWarning;

  // An earlier session of work item `earlierOf` warns what a reply does, offers a way back
  // to the current session, and Stop session while it still runs; why one takes no reply is the box's placeholder.
  if (earlierOf !== null && session !== null && session.earlier !== 'child') {
    const reply = session.earlier ?? 'read-only';
    const text = [t(EARLIER_NOTES[reply][0]), warning].filter((one) => one !== undefined).join(' ');

    return (
      <div class={`session-note${reply === 'read-only' ? '' : ' earlier-warning'}`} role="status">
        <span class={`codicon codicon-history state-icon tone-${reply === 'read-only' ? 'muted' : 'attention'}`} aria-hidden="true"></span>
        <span class="session-note-text">{text}</span>
        {reply === 'running' ? (
          <button key={session.id} type="button" class="session-resume emphasis danger" data-action="stop-earlier" onClick={(event) => showWorking(event.currentTarget, () => actions.stop(session.id))}>
            {t('conversation.earlier.stop.label')}
          </button>
        ) : null}
        <button type="button" class="session-resume emphasis" data-action="select" data-work-item={String(earlierOf)} onClick={() => actions.showCurrent(earlierOf)}>
          {t('conversation.earlier.showCurrent.label')}
        </button>
      </div>
    );
  }

  if (warning !== undefined) return <Note icon="warning" tone="attention" text={warning} />;

  return issue === null ? null : <Note icon={ISSUE_ICONS[issue.tone]} tone={issue.tone} text={issue.text} />;
}

/**
 * The note above the composer while New session in this work item…'s draft shows, only with something to say: the session starting, a send
 * with no answer, or the warning of the harness it starts in (such as a Signed out one's) or why none is offered.
 */
export function DraftNote({ draft, phase, harness }: { draft: NewDraft; phase: 'editing' | 'sending' | 'unknown'; harness: string }) {
  const listed = draft.listed;
  const unread = draft.inherits?.error == null ? null : t('conversation.new.unread.error', { why: draft.inherits.error });
  const problem = listed?.error ?? unread ?? ([draft.choice.harness === undefined ? listed?.baseNote : null, listed?.warnings[harness]].filter((one) => one != null).join(' ') || null);
  const text = phase === 'sending' ? t('conversation.new.starting.status') : phase === 'unknown' ? t('conversation.new.noAnswer.error') : problem;

  if (text === null) {
    return null;
  }

  return (
    <Note icon={phase === 'sending' ? 'loading' : 'warning'} spin={phase === 'sending'} tone={phase === 'sending' ? 'muted' : 'attention'} text={text} />
  );
}
