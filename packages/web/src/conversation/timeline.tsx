// The Agent tab: the cards of questions carried past retention, our messages, the replies with their primary
// responses and question cards, artifact rows, the turn row, and the prompt or request the session waits on.
import { EmptyPane } from '../shell/emptyState.js';
import type { PlainKey } from '@volant/shared/language/texts';
import { Component } from 'preact';
import type { ComponentChild, ComponentChildren, VNode } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { handlersContext } from '../shell/handlersContext.js';
import { LaunchStage } from '../shell/launchStage.js';
import { showWorking } from '../shell/working.js';
import { CopyButton } from '../shell/copyButton.js';
import { deliveryMark, HoverTime, MetaLine, StampTime, stamped, voiceMark } from './messageMeta.js';
import { askerText, PermissionCardView, ServerRequestView } from './permissionCard.js';
import { DetailsPreview, detailsOf, hasDetails, ReplyBody } from './replyBody.js';
import { replyText } from './questionDisplay.js';
import { TOOL_CALLS_MORE } from '@volant/shared/routes/conversationRoutes';
import type { ChapterView, ItemView, MessageView, ReplyView, TurnView } from '@volant/shared/routes/conversationRoutes';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import { hasTag } from '@volant/shared/conversation/questions';
import type { CardDraft as SharedDraft, LedgerCard, LedgerQuestion, QuestionsView } from '@volant/shared/routes/questionRoutes';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import type { NativeRequest, SessionView, ScreenPrompt, WaitingSession } from '@volant/shared/routes/sessionRoutes';
import { CARD_MIC_OFF } from './cardDictation.js';
import type { CardDictationState } from './cardDictation.js';
import { allClosed, CardActionsContext, QuestionCard } from './questionCard.js';
import type { CardActions } from './questionCard.js';
import { AnswerReference, AnswersBubble, isAnswerMessage } from './answersBubble.js';
import { ArtifactFileIcon } from '../files/artifactIcon.js';
import { awaitingReply, callsOnly, fromSession, inTurn, shownSpans, timeline, turnRows, withFinalReplies, workedFor, type Entry, type HeldChapter, type TurnFold } from './timelineModel.js';
import type { ToolCallsRead } from './toolCalls.js';
import { renderReply, settled } from '../markdown/markdown.js';
import { SentFiles, sentFiles } from './attachments.js';
import { placeName, replyPicture } from '../files/localLinks.js';
import type { ReplyPlace } from '../files/localLinks.js';
import { pageQuestions } from './pageQuestions.js';
import type { PageQuestions } from './pageQuestions.js';
import { MarkdownBody } from '../markdown/markdownLinks.js';
import { t, timeAgo as ago } from '../language/pageTexts.js';
import { RichText } from '../language/richText.js';
import { dayLabel } from './timelineText.js';
import type { CardDraft } from './cardDraft.js';
import type { ShownPrompt } from './interactions.js';
import { trusted } from '../markdown/trusted.js';
import { kept } from '../shell/island.js';
import { useCut } from '../shell/useCut.js';
import type { BackgroundCounts } from '@volant/shared/routes/sessionRoutes';
import type { MessageKey } from '@volant/shared/language/texts';
import { keyText } from '../connection/environment.js';
import { parseActivity, parseSender, type Activity, type SenderOutcome } from '@volant/domain/conversation/sender';
import { handoffNote } from '@volant/domain/conversation/handoff';
import type { Sender } from '@volant/domain/conversation/sender';

/** What the timeline's controls do, given by the conversation that draws it; the cards' own are `CardActions`. */
export interface TimelineActions {
  /** Puts an unconfirmed message's text back in the composer, to read and send again; never sends it, since the session may have it. */
  resend(message: MessageView): void;
  copyReply(reply: ReplyView): Promise<boolean> | void;
  /** Opens a folded reply, until Show less folds it again. */
  openReply(id: string): void;
  /** Folds an opened reply again. */
  closeReply(id: string): void;
  /** Reads the page of items before the oldest the page holds. */
  earlier(): Promise<unknown> | void;
  /** Reads a page of a chapter's tool calls (toolCalls.ts); null once the page shows another session. */
  toolCalls(chapterId: string, before: number | null): Promise<ToolCallsRead | null>;
  /** Presses one key of the prompt a session waits on in its terminal. */
  promptKey(key: string): Promise<void> | void;
  /**
   * A request's option chosen, or its field typed in, by `<request ID>:<question ID>`. Here and in the answers, `sessionId` names a waiting
   * session beside the one shown (`waitingSessions`).
   */
  requestValue(field: string, value: string, draw: boolean, sessionId?: string): void;
  /** Answers a request: a permission with its decision, questions (null) with every answer given; resolves once the server answered. */
  answerRequest(requestId: string, decision: string | null, sessionId?: string): Promise<void> | void;
  /** Answers a permission card with one of its decisions, with its reason when it takes one; resolves once the server answered. */
  answerPermission(requestId: string, decision: string, sessionId?: string): Promise<string | null>;
  /** Answers a message Volant Code holds for the operator's Allow; resolves with why the server refused it, or null once it answered. */
  answerServerRequest(requestId: number, decision: 'allow' | 'deny'): Promise<string | null>;
  /** Opens the session's Console tab; null while it has none. */
  openConsole: (() => void) | null;
  /** Opens the session dropdown, where a session's subagents are; null where the environment has none to show. */
  openSessions?: (() => void) | null;
  /** An artifact's card: opens its tab. */
  openArtifact(path: string): void;
  /** Shows a session of a work item: the shown work item's in place, another's by selecting it. */
  openSession(workItemId: number, sessionId: string): void;
  /** Copies a message's text. */
  copyText(text: string): Promise<boolean> | void;
}

/** The timeline actions of the conversation that draws the timeline. */
export const TimelineActionsContext = handlersContext<TimelineActions>('A timeline piece');

/**
 * One of our messages: its bubble over its meta line, under the bubble, ending at its right edge. With message details on, a dictated message's mark
 * shows too. A held or unconfirmed delivery shows its whole line always, as message details do; otherwise the line shows while hovered.
 */
function Message({ item, stamped: shown, details, answered, place }: { item: MessageView; stamped: boolean; details: boolean; answered: LedgerQuestion[]; place: ReplyPlace | null }) {
  const actions = TimelineActionsContext.use();
  // An answer message shows a line per question; any other message that answered questions, as one typed "slug B", quotes them above it.
  const bubble = isAnswerMessage(item.text);
  // An answer's questions are answered again on their card, not from the composer.
  const delivery = deliveryMark(item, bubble ? undefined : () => actions.resend(item), actions.openConsole);
  const marks = [voiceMark(item, details), delivery];
  const sent = sentFiles(item.text);

  return (
    <li class={`message${item.provisional ? ' provisional' : ''}`} data-id={item.id}>
      <div class="bubble">
        {bubble || answered.length === 0 ? null : <AnswerReference card={answered[0]!.card} lines={answered} />}
        {bubble ? (
          <div class="box answers">
            <AnswersBubble text={item.text} answered={answered} />
          </div>
        ) : (
          <div class="box">
            {sent.text}
            {sent.files.length === 0 ? null : <SentFiles files={sent.files} pageKey={place?.key ?? null} text={sent.text !== ''} />}
          </div>
        )}
        {/* Every message has its meta line, so its time, shown or shown while hovered, has room under the bubble at its right. */}
        <MetaLine marks={marks} at={item.at} shown={shown || delivery !== null} hover />
      </div>
    </li>
  );
}

/** What an agent line says: the other session's name with what happened, whether the message came or went, its text, and where the name opens. */
interface AgentSaid {
  /** What happened, with the session's name. */
  readonly what: string;
  readonly name: string;
  /** How a child's result ended, after its name. */
  readonly outcome: SenderOutcome | null;
  readonly sent: boolean;
  /** The other session's work item, where it is another. */
  readonly title: string | null;
  readonly body: string;
  readonly session: { readonly workItemId: number; readonly sessionId: string } | null;
}

/** What a message from another session says, by the line naming its sender (`parseSender`). */
function received(item: MessageView): AgentSaid {
  const { sender, body } = parseSender(item.text)!;
  const name = item.sender?.name ?? (sender.kind === 'volant' ? t('common.product.label') : sender.kind === 'other' && sender.machine !== undefined ? t('conversation.agent.onEnvironment.label', { session: `${sender.harness} ${sender.id}`, environment: sender.machine }) : `${sender.harness} ${sender.id}`);
  const workItemId = item.sender?.workItemId;
  const child = sender.kind === 'child';

  return {
    what: child ? name : t(sender.kind === 'parent' ? 'conversation.agent.messageFromParent.event' : 'conversation.agent.messageFrom.event', { session: name }),
    name,
    outcome: child ? sender.outcome : null,
    sent: false,
    title: sender.kind === 'other' ? sender.title : null,
    body,
    session: workItemId === undefined || item.fromSession === undefined ? null : { workItemId, sessionId: item.fromSession },
  };
}

const DID = { started: 'conversation.agent.started.event', messaged: 'conversation.agent.messaged.event', stopped: 'conversation.agent.stopped.event' } as const satisfies Record<Activity['kind'], MessageKey>;

/** What a note says its session did with another (`parseActivity`), named as the work item's sessions name it, else by its harness and ID. */
function noted(did: Activity, scope: ScopeView | null): AgentSaid {
  const entry = scope?.workItem ?? null;
  const listed = did.machine === undefined ? entry?.sessions?.find((one) => one.sessionId === did.id) : undefined;

  const name = listed?.title ?? (did.machine === undefined ? `${did.harness} ${did.id}` : t('conversation.agent.onEnvironment.label', { session: `${did.harness} ${did.id}`, environment: did.machine }));

  return {
    what: t(DID[did.kind], { session: name }),
    name,
    outcome: null,
    sent: true,
    title: did.title ?? null,
    body: did.body,
    session: listed === undefined || entry === null ? null : { workItemId: entry.workItemId, sessionId: did.id },
  };
}

/**
 * Work between agents (operator decision 2026-12-22), a message from another session or a note that this one started, messaged or stopped one: one
 * line at the left with an arrow for its direction, what happened, then muted its work item and first line, cut to fit, and its time. With text, it
 * is a fold as a reply's are, which opens to the whole text as Markdown, then Copy, Open <session> while the server still has it, and the time.
 */
function AgentLine({ item, scope, open, stamped: shown }: { item: MessageView | ReplyView; scope: ScopeView | null; open: boolean; stamped: boolean }) {
  const actions = TimelineActionsContext.use();
  const said = item.type === 'message' ? received(item) : noted(parseActivity(item.opening)!, scope);
  const { session } = said;
  // Blank lines around the text show nothing.
  const body = said.body.replace(/^(?:[ \t]*\n)+/, '').trimEnd();
  const gist = [said.title ?? '', body.split('\n').find((line) => line.trim() !== '')?.trim() ?? ''].filter((one) => one !== '').join(' · ');
  // A held or unconfirmed delivery shows with its time, as a message's line does.
  const delivery = item.type === 'message' ? deliveryMark(item, undefined, actions.openConsole) : null;
  const time = shown || delivery !== null ? <StampTime at={item.at} /> : <HoverTime at={item.at} />;
  const line = (
    <>
      <span class={`codicon codicon-chat-${said.sent ? 'export' : 'import'} from-icon`} aria-hidden="true"></span>
      <span class="from-who">
        {said.what}
      </span>
      {said.outcome === null ? null : <span class={`from-outcome ${said.outcome}`}> {t(OUTCOME_KEYS[said.outcome])}</span>}
      {gist === '' ? null : <span class="from-gist">· {gist}</span>}
      {body === '' ? null : <span class="codicon codicon-chevron-right fold-chevron" aria-hidden="true"></span>}
      {delivery}
      {time}
    </>
  );

  return (
    <li class={`from-session${item.provisional ? ' provisional' : ''}`} data-id={item.id}>
      {body === '' ? (
        <div class="from-line">{line}</div>
      ) : (
        <details class="fold from-fold" data-fold={`from:${item.id}`} open={open}>
          <summary class="from-line">
            {line}
          </summary>
          <div class="from-body">
            <MarkdownBody class="body from-text">{trusted(replyMarkdown(body, null, item.id))}</MarkdownBody>
            <div class="from-actions">
              <CopyButton class="copy" label={t('common.copy.label')} name={t('conversation.copyMessage.label')} onCopy={() => actions.copyText(body)} />
              {session === null ? null : (
                <button type="button" class="from-open" onClick={() => actions.openSession(session.workItemId, session.sessionId)}>
                  {t('app.openItem.label', { title: said.name })}
                </button>
              )}
              {time}
            </div>
          </div>
        </details>
      )}
    </li>
  );
}

/**
 * A note: one muted line, cut with an ellipsis where it does not fit. A note that is cut, or that has more lines, which its line ends with an
 * ellipsis for, is a fold of its own line: a click, a tap, Enter or Space shows the whole text in its place, wrapped, and another closes it.
 * A note that fits is plain text. One that starts with a Markdown heading, as the output of a slash command such as `/context` does, opens to
 * the rest drawn as Markdown under that heading's line.
 */
function Note({ item, open }: { item: ReplyView; open: boolean }) {
  const li = useRef<HTMLLIElement>(null);
  // Open as last toggled here: a toggle writes the fold without a redraw, so `open` may still say open after the note closed.
  const [opened, setOpened] = useState(open);

  useLayoutEffect(() => setOpened(open), [open]);
  const text = item.opening.trim();
  const [head = '', ...rest] = text.split(/\r?\n/);
  const more = rest.some((line) => line.trim() !== '');
  const heading = /^#{1,6}\s+(.+)$/.exec(head)?.[1];
  const first = heading ?? head;
  const document = heading !== undefined && more;
  // An open note wraps, so it keeps what was measured closed.
  const cut = useCut(li, (host) => {
    const line = host.querySelector<HTMLElement>('.note-text');

    return line === null || line.closest('details')?.open === true ? null : line.scrollWidth > line.clientWidth;
  });

  const closed = (
    <span class="note-closed">
      {first.trim()}
      {more && !(document && opened) ? ' …' : ''}
    </span>
  );

  return (
    <li ref={li} class="note" data-id={item.id}>
      {cut || more || opened ? (
        <details
          class={document ? 'note-fold note-document' : 'note-fold'}
          data-fold={`note:${item.id}`}
          open={opened}
          onToggle={(event) => setOpened(event.currentTarget.open)}
        >
          <summary>
            <span class="note-text">
              {closed}
              {document ? null : <span class="note-whole">{text}</span>}
            </span>
          </summary>
          {document ? <MarkdownBody class="body note-body">{trusted(replyMarkdown(rest.join('\n'), null, item.id))}</MarkdownBody> : null}
        </details>
      ) : (
        <span class="note-text">{closed}</span>
      )}
    </li>
  );
}

/** What does its own thing on a click inside a folded reply. */
const CONTROLS = 'a, button, summary, details, input, textarea, select, label'; // not UI text: a selector

/** The keys of what the commonest tools did, by the names their calls carry (`toolLabel`). */
const TOOL_KEYS = { Bash: 'conversation.call.ran.event', Shell: 'conversation.call.ran.event', Read: 'conversation.call.read.event', Edit: 'conversation.call.edited.event', Write: 'conversation.call.wrote.event' } as const;

/** A call as its line reads: "Ran npm test" for `Bash: npm test`, or as its label is for any other tool. */
export function callText(label: string): string {
  const [, tool = '', target = ''] = /^(\w+): (.*)$/.exec(label) ?? [];

  return Object.hasOwn(TOOL_KEYS, tool) ? t(TOOL_KEYS[tool as keyof typeof TOOL_KEYS], { what: target }) : label;
}

/** A chapter's calls as read: while read, gone from the harness's record, failed with why, or a page of them with how many earlier remain. */
type CallsShown = { reading: true } | { gone: true } | { error: string } | { calls: string[]; more: number };

/**
 * A page of calls joined to those shown, by their places in the chapter (`more` is the first one's): the newest page adds the calls made since,
 * and keeps the earlier ones the operator read; an `earlier` page goes before them. The newest page replaces calls it does not reach, or that the
 * chapter no longer has.
 */
export function joined(shown: { calls: string[]; more: number }, page: { calls: string[]; more: number }, earlier: boolean): { calls: string[]; more: number } {
  const [first, last] = earlier ? [page, shown] : [shown, page];
  const end = first.more + first.calls.length;

  if (first.more > last.more || end < last.more || end > last.more + last.calls.length) return earlier ? shown : page;

  return { calls: [...first.calls, ...last.calls.slice(end - last.more)], more: first.more };
}

/**
 * A chapter's calls, read from its harness's record as its line opens: "Reading…", then its newest calls, one muted line each, cut with an
 * ellipsis and whole in the tooltip, under "Show N earlier", which reads up to `TOOL_CALLS_MORE` more each time; or that the list is no
 * longer available, or why it was not read, with Retry. A chapter that gained calls is read again from its newest.
 */
function CallList({ chapter }: { chapter: ChapterView }) {
  const actions = TimelineActionsContext.use();
  const [shown, setShown] = useState<CallsShown>({ reading: true });
  const alive = useRef(true);
  // The reads of the newest page: how many were made, and the newest of them that answered, after which an older one's answer is out of date.
  const asked = useRef(0);
  const answered = useRef(0);
  const read = (held: Extract<CallsShown, { calls: string[] }> | null): Promise<void> => {
    const own = held === null ? ++asked.current : null;

    return actions.toolCalls(chapter.id, held?.more ?? null).then((answer) => {
      if (own !== null) {
        if (own < answered.current) return;
        answered.current = own;
      }
      if (alive.current && answer !== null) setShown((now) => ('calls' in now && 'calls' in answer ? joined(now, answer, held !== null) : answer));
    });
  };

  useEffect(() => () => void (alive.current = false), []);
  useEffect(() => void read(null), [chapter.id, chapter.count]);

  if ('reading' in shown) {
    return <p class="calls-note">{t('conversation.calls.reading.status')}</p>;
  }

  if ('gone' in shown) {
    return <p class="calls-note">{t('conversation.calls.gone.note')}</p>;
  }

  if ('error' in shown) {
    return (
      <p class="calls-note">
        {shown.error}{' '}
        <button type="button" class="calls-link" onClick={() => { setShown({ reading: true }); void read(null); }}>
          {t('common.retry.label')}
        </button>
      </p>
    );
  }

  return (
    <>
      {shown.more === 0 ? null : (
        <button type="button" class="calls-link calls-earlier" onClick={(event) => showWorking(event.currentTarget, () => read(shown))}>
          {t('conversation.calls.showEarlier.label', { calls: Math.min(shown.more, TOOL_CALLS_MORE) })}
        </button>
      )}
      <CallLines calls={shown.calls} />
    </>
  );
}

/** Calls by their labels, one muted line each. */
function CallLines({ calls }: { calls: readonly string[] }) {
  return (
    <ol class="calls">
      {calls.map(callText).map((line) => (
        <li class="call" data-tip={line}>
          {line}
        </li>
      ))}
    </ol>
  );
}

/**
 * A chapter's calls line, "9 tool calls · 2 agent messages · 2m", or a calls-only turn's line: a fold, closed until the operator opens it whatever
 * Focus mode says, which holds the chapter's work between agents (`children`), then its calls, those the page holds (`HeldChapter`) or read as it opens (`CallList`). A chapter's line starts
 * with an `icon`, which tells it from the updates; a turn's has none.
 */
function CallsFold({ chapter, label, icon = null, open, children }: { chapter: ChapterView; label: ComponentChildren; icon?: string | null; open: boolean; children: ComponentChildren }) {
  // Open as last toggled here: a toggle writes the fold without a redraw.
  const [opened, setOpened] = useState(open);

  useLayoutEffect(() => setOpened(open), [open]);

  return (
    <details class="fold calls-fold" data-fold={chapter.id} open={opened} onToggle={(event) => setOpened(event.currentTarget.open)}>
      <summary>
        {icon === null ? null : <span class={`codicon codicon-${icon} calls-icon`} aria-hidden="true"></span>}
        <span class="calls-label">{label}</span>
        <span class="codicon codicon-chevron-right fold-chevron" aria-hidden="true"></span>
      </summary>
      {opened ? (
        <div class="calls-open">
          {children}
          {chapter.count === 0 ? null : 'calls' in chapter ? <CallLines calls={(chapter as HeldChapter).calls} /> : <CallList chapter={chapter} />}
        </div>
      ) : null}
    </details>
  );
}

const agentMessages = (count: number): string[] => (count === 0 ? [] : [t('conversation.turn.agentMessages.label', { count })]);

/** A chapter's calls, its messages between agents and how long the calls took, where their times say: "9 tool calls · 2 agent messages · 2m". */
const callsLabel = (chapter: ChapterView, messages: number): string =>
  [...(chapter.marker.kind === 'start' ? [t('conversation.turn.start.label')] : []), ...(chapter.count === 0 ? agentMessages(messages) : [t('conversation.turn.toolCalls.label', { count: chapter.count }), ...agentMessages(messages), ...(chapter.to > chapter.from ? [workedFor(chapter.to - chapter.from)] : [])])].join(' · ');

/**
 * A turn's line: "Worked for 32m · 27 updates · 266 tool calls", its counts muted and parts of none left out; a stage report
 * counts as an update. While part of the turn
 * still runs in place below it, it counts the chapters it holds. With no time between its start and end, as where an older server sends a
 * subagent's entries without times, it has its counts alone.
 */
function turnLabel({ turn, chapters, activity }: TurnFold): VNode {
  const { updates, calls, from, to } =
    turn.finished ? turn.totals : { updates: chapters.filter((chapter) => chapter.marker.kind !== 'start').length, calls: chapters.reduce((sum, chapter) => sum + chapter.count, 0), from: turn.totals.from, to: chapters.at(-1)!.to };
  const messages = [...activity.values()].reduce((sum, some) => sum + some.length, 0);
  const parts = ([[updates, 'conversation.turn.updates.label'], [calls, 'conversation.turn.toolCalls.label'], [messages, 'conversation.turn.agentMessages.label']] as const).filter(([count]) => count > 0);

  const counts = parts.map(([count, key]) => t(key, { count }));

  return to > from ? (
    <>
      {t('conversation.turn.workedFor.label', { time: workedFor(to - from) })}
      <span class="turn-counts">{counts.map((one) => ` · ${one}`).join('')}</span>
    </>
  ) : (
    <span class="turn-counts">{counts.join(' · ')}</span>
  );
}

/** A stage report heading a chapter: its headline, drawn as an update's text, with its time under it as an update's. */
function StageLine({ chapter, stamped: shown, inFold }: { chapter: ChapterView; stamped: boolean; inFold: boolean }) {
  return (
    <li class="stage-line" data-id={chapter.id}>
      <div class="stage-text">{chapter.marker.kind === 'stage' ? chapter.marker.headline : ''}</div>
      <MetaLine marks={[]} at={chapter.from} shown={shown} hover={!inFold} />
    </li>
  );
}

/**
 * A turn's fold (`turnRows`): one line under its message. It opens to its chapters, each update
 * or a stage report's line, each followed by its calls line (`CallsFold`), the Start chapter's first; Focus mode closes it, or opens it when
 * off, until the operator opens or closes it (`turn:<ID>`, `closed:turn:<ID>`). A turn whose only chapter is Start has its calls line as its line. It carries the unread updates it hides,
 * so seeing its line while it is closed marks them seen (seenMarks.ts).
 */
function TurnFoldRow({ fold, open, focusMode, between, children }: { fold: TurnFold; open: ReadonlySet<string>; focusMode: boolean; between: (chapter: ChapterView) => ComponentChildren; children: ComponentChildren }) {
  const { turn } = fold;
  const name = `turn:${turn.id}`;

  if (callsOnly(fold)) {
    return (
      <li class="turn" data-id={name}>
        <CallsFold chapter={fold.chapters[0]!} label={turnLabel(fold)} open={open.has(fold.chapters[0]!.id)}>
          {between(fold.chapters[0]!)}
        </CallsFold>
      </li>
    );
  }

  const opened = open.has(name) || (!focusMode && !open.has(`closed:${name}`));
  const unread = [...fold.updates.values()].flatMap((reply) => (reply.unread ? [reply.id] : []));

  return (
    <li class="turn" data-id={name} data-unread={unread.length === 0 ? undefined : unread.join(' ')}>
      <details class="fold turn-fold" data-fold={name} data-open={String(opened)} open={opened}>
        <summary>
          <span class="turn-label">{turnLabel(fold)}</span>
          <span class="codicon codicon-chevron-right fold-chevron" aria-hidden="true"></span>
        </summary>
        <ol class="turn-chapters">{children}</ol>
      </details>
    </li>
  );
}

/** A reply's question card as the reply draws it, each part a prop of its own, so a reply whose card did not change is not drawn again. */
interface ReplyCard {
  card: LedgerCard | null;
  draft: SharedDraft | undefined;
  canAnswer: boolean;
  note: string | null;
  sending: boolean;
  error: string | null;
  /** The cards' mic as this card draws it; null without one. */
  mic: CardDictationState | null;
}

/**
 * What a reply draws: open, the folds opened (read in full, and added to for the newest reply), with olds naming those of this
 * reply, so a fold opened or closed draws it again. `child`: a child session's reply, which asks its parent and has no question markup, so its
 * text draws as written. `muted`: an update in its turn's fold; one in place looks as a reply, so nothing changes while a turn runs.
 * `growing`: the last reply of a running turn, whose text may go on (`settled`).
 * `inFold`: in its turn's fold, where its time shows only with message times on, and Copy with it, so no room is kept between it and its calls line.
 */
type ReplyProps = ReplyCard & { item: ReplyView; open: ReadonlySet<string>; stamped: boolean; focusMode: boolean; latest: boolean; growing: boolean; muted: boolean; inFold: boolean; place: ReplyPlace | null; child: boolean };

/**
 * A reply's Markdown, its pictures thumbnails read as its links open files (`replyPicture`) for the reply `id`; with no place, before the page
 * has a key, none shows.
 */
function replyMarkdown(text: string, place: ReplyPlace | null, id: string) {
  return place === null ? renderReply(text) : renderReply(text, `${keyText(place.key)}\n${placeName(place)}\n${id}`, (src) => replyPicture(place, src, id));
}

function Reply({ item, open: opened, stamped: shown, focusMode, latest, growing, muted, inFold, place, child, ...asked }: ReplyProps) {
  const actions = TimelineActionsContext.use();
  const reply = useRef<HTMLLIElement>(null);
  // Show less pressed: once folded, the reply's top comes back into view if it was scrolled above it. The scroll event goes at once, as the
  // operator's own scroll, so a conversation that followed its end stops following it rather than going back there after this draw.
  const folding = useRef(false);

  useLayoutEffect(() => {
    const scroller = folding.current ? reply.current?.closest<HTMLElement>('.scroll') : null;

    folding.current = false;
    if (scroller != null) {
      const above = reply.current!.getBoundingClientRect().top - scroller.getBoundingClientRect().top;

      if (above < 0) {
        scroller.scrollTop += above;
        scroller.dispatchEvent(new Event('scroll'));
      }
    }
  });
  const card = asked.card === null ? null : <QuestionCard card={asked.card} draft={asked.draft} render={{ canAnswer: asked.canAnswer, note: asked.note, sending: asked.sending, error: asked.error, mic: asked.mic }} />;

  // With Focus mode on: a reply shows its primary response first, then the first lines of its details fading out, and a
  // click or a tap on it opens it; the keyboard opens it with Show more, which shows only while it holds the keyboard's focus. The newest reply shows whole until a newer one comes. The primary response
  // keeps its place when the whole reply shows.
  // A reply with no [details] line is all primary response, question markup included, which shows no more than the text does. The card alone
  // shows a reply's questions, wherever it wrote them; tagged ones are left out before their card comes too, as the server sends it after the
  // reply. A child's text has none.
  const tagged = !child && hasTag(item.opening);
  const ids = (text: string): string => (child ? text : replyText(text, tagged || card !== null, tagged));
  const passage = item.kind === 'reply' && item.primaryResponse !== null && item.primaryResponse.trim() !== '' ? ids(item.primaryResponse) : null;
  const opening = ids(growing ? settled(item.opening) : item.opening);
  // A reply that does not start with its primary response, as an older reply's [speak] passage can, shows whole and never folds, so no text
  // shows twice.
  const folded = passage !== null && detailsOf(opening, passage) !== null && hasDetails(opening, passage);
  // An opened reply folds again with Show less; details too short to fold open for good (`short:`). The newest reply is open until a newer
  // reply makes it fold.
  const reopenable = folded && focusMode && !latest && opened.has(`more:${item.id}`);
  const expanded = !folded || !focusMode || latest || opened.has(`more:${item.id}`) || opened.has(`short:${item.id}`);
  const part = (skipped: boolean) => (text: string): ComponentChild => trusted(replyMarkdown(text, place, item.id), skipped);
  // With Focus mode on, details that follow the primary response draw in the fade's box, opened or not, so opening the reply, or
  // folding the newest once a newer reply comes, moves none of its lines; only the box's height and mask change.
  const rest = folded && focusMode && passage !== null ? detailsOf(opening, passage) : null;
  const trailing = rest !== null && rest.trim() !== '';
  const more = !((expanded && !trailing) || passage === null) && (detailsOf(opening, passage) ?? '').trim() !== '';
  // A click or a tap anywhere on a folded reply's text opens it, as one on its fade does; a link, a button or a fold in it does its own thing,
  // and a drag that selects text does nothing. Its links are the Markdown's (`MarkdownBody`).
  const click = (event: MouseEvent): void => {
    const target = event.target as HTMLElement;

    if (expanded || target.closest('a[href][target="_blank"]') !== null) {
      return;
    }

    // A link or a button in the fade's visible lines does its own thing and leaves the reply folded.
    if (target.closest('.reply-fade') !== null ? target.closest('a, button') === null : target.closest(CONTROLS) === null && (document.getSelection()?.isCollapsed ?? true)) {
      actions.openReply(item.id);
    }
  };
  // Show less, after Copy on an opened reply's meta line, folds it again. A folded reply shows no Show more, since the fold hides what is above the
  // control and a click on the reply opens it (operator decision 2026-12-19); the same button, kept for the keyboard and assistive readers,
  // shows only while it holds the keyboard's focus, and keeps the focus as it turns.
  const toggle = !more || (expanded && !reopenable) ? null : (
    <button type="button" class="reply-toggle" aria-expanded={expanded} onClick={() => {
      folding.current = expanded;
      (expanded ? actions.closeReply : actions.openReply)(item.id);
    }}>
      {t(expanded ? 'common.showLess.label' : 'common.showMore.label')}
    </button>
  );

  return (
    <li ref={reply} class={`reply${muted ? ' aside' : ''}${item.unread ? ' unread' : ''}${expanded ? '' : ' folded'}`} data-unread={item.unread ? item.id : undefined} data-id={item.id} tabIndex={-1}>
      <MarkdownBody class="body" onClick={click}>
        <ReplyBody opening={opening} primary={passage} folded={!expanded || trailing} markdown={part(false)} />
        {!more ? null : expanded ? (
          <div class="reply-more">
            <div class="reply-more-text">
              <DetailsPreview opening={opening} primary={passage!} markdown={part(false)} />
            </div>
          </div>
        ) : (
          // The fade's text is a glimpse hidden from screen readers, whose links and controls a click still reaches but the keyboard skips,
          // since Show more opens the reply for them.
          <div class="reply-more reply-fade" data-reply={item.id}>
            <div class="reply-more-text reply-fade-text" aria-hidden="true">
              <DetailsPreview opening={opening} primary={passage!} markdown={part(true)} />
            </div>
          </div>
        )}
      </MarkdownBody>
      {/* The card ends the reply, so the meta line stands under both. */}
      {card}
      <MetaLine
        marks={inFold && !shown ? [] : [<CopyButton class="copy" label={t('conversation.copyReply.label')} name={t('conversation.copyReply.tip')} onCopy={() => actions.copyReply(item)} />]}
        toggle={toggle}
        at={item.at}
        shown={shown}
        hover={!inFold}
      />
    </li>
  );
}

const NO_CARD: ReplyCard = { card: null, draft: undefined, canAnswer: false, note: null, sending: false, error: null, mic: null };
const KeptMessage = kept(Message);
const KeptAgentLine = kept(AgentLine);
const KeptReply = kept(Reply);
const KeptNote = kept(Note);
const NONE: LedgerQuestion[] = [];

/** Each reply's own open folds as last drawn, so a fold of another reply changes none of its props. */
const ownFolds = new WeakMap<ReplyView, ReadonlySet<string>>();

/**
 * The folds of a reply that are open, by name: its rest; the
 * same set as the last draw's while they are the same.
 */
function foldsOf(open: ReadonlySet<string>, item: ReplyView): ReadonlySet<string> {
  const own = new Set([...open].filter((one) => one === `more:${item.id}` || one === `short:${item.id}`));
  const before = ownFolds.get(item);

  if (before !== undefined && before.size === own.size && [...own].every((one) => before.has(one))) {
    return before;
  }

  ownFolds.set(item, own);
  return own;
}

/** An artifact's card in the conversation: its file type icon, as its tab shows it, its title and when it changed. */
function ArtifactRow({ artifact, now }: { artifact: ArtifactView; now: number }) {
  const actions = TimelineActionsContext.use();

  return (
    <li class="artifact">
      <button class="artifact-open" type="button" data-action="artifact" data-path={artifact.path} data-tip={artifact.file ?? artifact.path} onClick={() => actions.openArtifact(artifact.path)}>
        <ArtifactFileIcon artifact={artifact} />
        <span class="artifact-title">{artifact.title}</span>
        <span class="artifact-age">{ago(artifact.updatedAt, now)}</span>
      </button>
    </li>
  );
}

/**
 * One option of a harness's question, drawn as a question card's option row is: its mark, a circle for one choice and a square for several,
 * then its text.
 */
function RequestOption({ option, multi, checked, pick }: { option: string; multi: boolean; checked: boolean; pick(): void }) {
  return (
    <button type="button" class={`qc-option${checked ? ' qc-selected' : ''}`} role={multi ? 'checkbox' : 'radio'} aria-checked={checked} data-value={option} onClick={pick}>
      <span class={`qc-mark qc-mark-${multi ? 'checkbox' : 'radio'}`} aria-hidden="true"></span>
      <span class="qc-option-body">
        <span class="qc-label">{option}</span>
      </span>
    </button>
  );
}

/** The cards of the Still open section: each card the server carried past retention whose reply the page does not hold, in ask order. */
export function stillOpenCards(state: Pick<TimelineData, 'items' | 'questions'>, questions: PageQuestions = pageQuestions(state)): string[] {
  const held = new Set(state.items.map((item) => item.id));

  return (state.questions?.carried ?? []).filter((key) => {
    const card = questions.cards.get(key);

    return card !== undefined && !held.has(card.replyId) && !allClosed(card);
  });
}

/** At the top of the conversation, the cards of questions still open whose replies retention deleted, which have no reply to sit under. */
function StillOpen({ keys, questions, data, canAnswer }: { keys: string[]; questions: PageQuestions; data: TimelineData; canAnswer: boolean }) {
  return (
    <section class="still-open" aria-labelledby="still-open-title" data-key="still-open">
      <h2 class="still-open-title" id="still-open-title" data-tip={t('conversation.stillOpen.tip')}>
        {t('conversation.stillOpen.label')}
      </h2>
      {keys.map((key) => (
        <div class="still-open-card" data-key={`still-open:${key}`} key={key}>
          {cardOf(key, questions, data, canAnswer)}
        </div>
      ))}
    </section>
  );
}

/**
 * Why a card takes no answer: the session's reason, as the composer's box shows it; null while the card takes answers, as an ended session's
 * does, since sending resumes it, and an earlier session's does, since its Send is a reply.
 */
export function cardNote(state: Pick<TimelineData, 'session'>): string | null {
  const session = state.session;

  return session?.conversation === 'full' && session.earlier !== 'read-only' ? null : (session?.reason ?? t('conversation.timeline.ended.note'));
}

/** How the card with this key is drawn, null for a reply that asks no questions (`ReplyCard`). */
function replyCard(key: string, questions: PageQuestions, data: TimelineData, canAnswer: boolean): ReplyCard {
  const card = questions.cards.get(key) ?? null;
  const ui = data.cards.get(key);
  const draft = ui?.local ?? data.questions?.drafts[key];

  return {
    card,
    draft,
    canAnswer,
    note: card !== null && !allClosed(card, draft) ? cardNote(data) : null,
    sending: ui?.sending === true,
    error: ui?.error ?? null,
    // Every card but the one taking dictation draws the same mic, so the live words draw that card alone again.
    mic: data.dictation === null ? null : data.dictation.card === key ? data.dictation : CARD_MIC_OFF,
  };
}

/** The card with this key, or null for a reply that asks no questions. */
function cardOf(key: string, questions: PageQuestions, data: TimelineData, canAnswer: boolean): VNode | null {
  const { card, draft, ...render } = replyCard(key, questions, data, canAnswer);

  return card === null ? null : <QuestionCard card={card} draft={draft} render={render} />;
}

/** The session's start after a handoff: its harness's name, its model's, and the work item's session before it, which the divider links to. */
export interface Continued {
  readonly harness: string;
  readonly model: string | null;
  readonly from: { readonly workItemId: number; readonly sessionId: string; readonly name: string } | null;
}

/**
 * A handoff's first message (`handoffNote`): a divider whose link, "Continued from the Claude session", names and opens the session before
 * it, a link's text being what it opens (operator decision 2026-12-19), then this session's harness and model,
 * then the operator's note as their message; the instruction to read the earlier sessions is not shown.
 */
function ContinuedRows({ item, note, continued, stamped: shown, details }: { item: MessageView; note: string; continued: Continued | null | undefined; stamped: boolean; details: boolean }) {
  const actions = TimelineActionsContext.use();
  const from = continued?.from ?? null;

  return (
    <>
      <li class="continued" role="separator" data-id={item.id}>
        <span>
          {from === null ? (
            <RichText text={t('conversation.continued.new.event', { harness: continued?.harness ?? t('conversation.continued.harness.label') })} />
          ) : (
            <>
              <button type="button" class="continued-from" data-action="open-continued" onClick={() => actions.openSession(from.workItemId, from.sessionId)}>
                {t('conversation.continued.from.label', { session: from.name })}
              </button>
              {' · '}
              <b>{continued?.harness ?? t('conversation.continued.harness.label')}</b>
            </>
          )}
          {continued?.model == null ? null : <> · {continued.model}</>}
        </span>
      </li>
      {note === '' ? null : <KeptMessage item={{ ...item, text: note }} stamped={shown} details={details} answered={NONE} place={null} />}
    </>
  );
}

/**
 * What the Agent tab draws: the session slice's scope, session, items, whether earlier ones remain and its questions; the artifacts; whether the page
 * is connected; the web settings Focus mode and Show message times and notes; who asks in the session's terminal (`askerOf`); whether New
 * session in this work item…'s draft shows; what the interactions draw (interactions.ts); the folds open; where the replies' pictures are read; and the time now.
 */
export interface TimelineData {
  readonly scope: ScopeView | null;
  readonly session: SessionView | null;
  readonly items: readonly Readonly<ItemView>[];
  readonly more: boolean;
  /** Why the last read of earlier messages failed; null or left out for none. */
  readonly earlierFailed?: string | null;
  /** The chapters of each turn with an item in `items` (`turnChapters`); none from an older server. */
  readonly chapters?: readonly TurnView[];
  readonly questions: QuestionsView | null;
  readonly artifacts: readonly ArtifactView[];
  readonly connected: boolean;
  readonly focusMode: boolean;
  readonly messageTimes: boolean;
  readonly asker: string;
  /** Where the session shown started, which a handoff's first message shows as a divider; null with no session. */
  readonly continued?: Continued | null;
  readonly drafting: boolean;
  /** A not-started work item's line: what Start runs, and how to add guidance; null otherwise (startDraft.tsx). */
  readonly start?: string | null;
  readonly prompt: ShownPrompt | null;
  /** The environment and session what is typed belongs to, so a card or request of another with the same ID is drawn anew. */
  readonly owner: string | null;
  readonly cards: ReadonlyMap<string, CardDraft>;
  readonly requestValues: ReadonlyMap<string, string>;
  /** The fields of the waiting sessions beside the one shown, by session ID; left out with none. */
  readonly besideValues?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** The cards' mic (cardDictation.ts); null where dictation is off or cannot run. */
  readonly dictation: CardDictationState | null;
  /**
   * The folds open, by name: a reply's rest (`more:`, or `short:` for details too short to fold), a
   * message from another session (`from:`), a turn (`turn:`, and `closed:turn:` for one the operator closed) and a chapter's calls (`chapter:`).
   */
  readonly open: ReadonlySet<string>;
  /** Where the replies' pictures are read, the same object while it stays; null before the page has a key or a work item. */
  readonly place: ReplyPlace | null;
  readonly now: number;
}

/**
 * The timeline, drawn again only when a part of what it draws changed, compared by `===`, or the day of `now` did, for the day dividers' Today
 * and Yesterday; so a draw of the page that changes nothing in it, such as a list change, costs nothing here.
 */
class KeptTimeline extends Component<TimelineData> {
  override shouldComponentUpdate(next: TimelineData): boolean {
    return (Object.keys(next) as Array<keyof TimelineData>).some((key) => (key === 'now' ? startOfDay(next.now) !== startOfDay(this.props.now) : next[key] !== this.props[key]));
  }

  override render(): VNode {
    return <Timeline data={this.props} />;
  }
}

/** The local midnight starting the day of a time. */
function startOfDay(at: number): number {
  const date = new Date(at);

  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * The Agent tab: why the page cannot talk to the session, earlier messages, and the timeline with its spinner; with `drafting`, New session in
 * this work item…'s draft shows in the shown work item instead.
 */
export function renderTimeline(data: TimelineData, actions: TimelineActions, cards: CardActions): VNode {
  return (
    <TimelineActionsContext.Provider value={actions}>
      <CardActionsContext.Provider value={cards}>
        <KeptTimeline {...data} />
      </CardActionsContext.Provider>
    </TimelineActionsContext.Provider>
  );
}

function Timeline({ data: state }: { data: TimelineData }): VNode {
  const actions = TimelineActionsContext.use();
  const { now, drafting, open, place } = state;

  // New session in this work item…'s draft is empty until its first message starts its session.
  if (drafting) {
    return <></>;
  }

  if (state.session === null) {
    // A not-started work item's Agent tab is the New session screen's stage over its start draft.
    return state.start == null ? <EmptyPane><p class="empty">{t('conversation.timeline.noSession.empty')}</p></EmptyPane> : <LaunchStage title={state.start} />;
  }

  const entries = withFinalReplies(timeline(state.items, state.artifacts, shownSpans(state)), state.chapters ?? []);
  const canAnswer = state.connected && state.session.conversation === 'full';
  const links = pageQuestions(state);
  // After the newest item, so replies written mid-turn show above it.
  const shownPrompt = state.prompt !== null && state.prompt.sessionId === state.session.id ? state.prompt : null;
  const spinner = turnRow(state.session, inTurn(state.session) || awaitingReply(state.items, state.session), state.asker, shownPrompt?.prompt != null) ?? backgroundRow(state.session, actions.openSessions);
  let lastDay: number | null = null;
  // The newest reply, not an aside or a note, which Focus mode leaves open until a newer one comes.
  // While a turn runs, text still being written and a question the turn asks fold nothing above them, and show whole after the newest reply.
  const running = (state.chapters ?? []).find((turn) => !turn.finished)?.messageId;
  const from = running == null ? entries.length : entries.findIndex((entry) => entry.type === 'message' && entry.item.id === running);
  const passing = (item: ReplyView, at: number): boolean => item.provisional || (at > from && links.cards.has(`reply:${item.id}`));
  const newest = entries.reduce((found, entry, at) => (entry.type === 'reply' && entry.item.kind === 'reply' && !passing(entry.item, at) ? at : found), 0);
  const whole = new Set(entries.slice(newest).flatMap((entry) => (entry.type === 'reply' ? [entry.item.id] : [])));
  // The last reply of the running turn, also after a message sent meanwhile; until the server names that turn, the last since the last message.
  const growing = inTurn(state.session)
    ? entries.reduce<string | null>((last, entry, at) => (running == null && entry.type === 'message' ? null : (running == null || at > from) && entry.type === 'reply' && entry.item.kind !== 'note' ? entry.item.id : last), null)
    : null;
  const focusMode = state.focusMode;
  const child = state.session.parent !== undefined;
  // An update in a fold has its time as any reply's (`stamped`), as work between agents has.
  const updateShown = stamped(true, state.messageTimes);
  const agentLine = (item: MessageView | ReplyView): VNode => <KeptAgentLine key={item.id} item={item} scope={state.scope} open={open.has(`from:${item.id}`)} stamped={updateShown} />;
  const replyRow = (item: ReplyView, shown: boolean, muted: boolean, inFold = false): VNode => {
    if (item.kind === 'note') {
      return parseActivity(item.opening) !== null ? agentLine(item) : <KeptNote key={item.id} item={item} open={open.has(`note:${item.id}`)} />;
    }

    const card = item.kind === 'reply' ? replyCard(`reply:${item.id}`, links, state, canAnswer) : NO_CARD;

    return <KeptReply key={item.id} item={item} open={foldsOf(open, item)} stamped={shown} {...card} focusMode={focusMode} latest={whole.has(item.id)} growing={item.id === growing} muted={muted} inFold={inFold} place={place} child={child} />;
  };
  // A row's divider: the first row shown, and each turn that starts on a later day than the turns before it, has one. The order is the
  // transcript's, not the items' times, so an item dated before the ones above it, such as one still queued from days ago, starts no divider
  // back in time.
  const dividerAt = (at: number, message: boolean): VNode | null => {
    const day = startOfDay(at);

    if (lastDay !== null && !(message && day > lastDay)) return null;

    lastDay = day;
    return (
      <li class="day" role="separator" key={`day:${day}`}>
        {dayLabel(at, now)}
      </li>
    );
  };
  const betweenAgents = (some: readonly Entry[] | undefined): VNode | null =>
    some === undefined ? null : <ol class="agent-lines">{some.map((entry) => (entry.type === 'artifact' ? null : agentLine(entry.item)))}</ol>;
  /** A chapter's calls line, in its turn's fold with the `messages` between agents that came in it, or `live` in place while the turn runs. */
  const callsRow = (chapter: ChapterView, messages: readonly Entry[] | undefined, live = false): VNode => (
    <li class={live ? 'chapter-calls live-calls' : 'chapter-calls'} key={`calls:${chapter.id}`} data-id={`calls:${chapter.id}`}>
      <CallsFold chapter={chapter} label={callsLabel(chapter, messages?.length ?? 0)} icon={chapter.count > 0 ? 'terminal' : 'chat-import'} open={open.has(chapter.id)}>
        {betweenAgents(messages)}
      </CallsFold>
    </li>
  );
  // A turn's fold holds its chapters: each update's reply where the page holds it, or a stage report's line, then its calls line.
  const chapterRows = ({ chapters, updates, activity }: TurnFold): VNode[] =>
    chapters.flatMap((chapter) => {
      const messages = activity.get(chapter.id);
      const calls = chapter.count === 0 && messages === undefined ? [] : [callsRow(chapter, messages)];
      const marker = chapter.marker;
      const update = marker.kind === 'update' ? updates.get(marker.replyId) : undefined;

      return marker.kind === 'stage' ? [<StageLine key={`stage:${chapter.id}`} chapter={chapter} stamped={updateShown} inFold />, ...calls] : update === undefined ? calls : [replyRow(update, updateShown, true, true), ...calls];
    });
  const rows = turnRows(entries, state.chapters ?? []).flatMap((row) => {
    if (row.type === 'turn') {
      const { fold } = row;
      // A fold that holds its turn's message starts a day as the message would.
      const divider = dividerAt(fold.turn.totals.from, !fold.headed);
      const line = (
        <TurnFoldRow key={`turn:${fold.turn.id}`} fold={fold} open={open} focusMode={focusMode} between={(chapter) => betweenAgents(fold.activity.get(chapter.id))}>
          {chapterRows(fold)}
        </TurnFoldRow>
      );

      return divider === null ? [line] : [divider, line];
    }

    if (row.type === 'calls') {
      return [callsRow(row.chapter, undefined, true)];
    }

    if (row.type === 'stage') {
      return [<StageLine key={`stage:${row.chapter.id}`} chapter={row.chapter} stamped={updateShown} inFold={false} />];
    }

    const entry = row.entry;

    if (entry.type === 'artifact') {
      return [<ArtifactRow key={`artifact:${entry.artifact.path}`} artifact={entry.artifact} now={now} />];
    }

    const divider = dividerAt(entry.item.at, entry.type === 'message');
    // With message details on, every item's line shows; otherwise it shows while the item is hovered, the first after a divider's too.
    const timed = entry.type === 'message' || entry.item.kind !== 'note';
    const shown = stamped(timed, state.messageTimes);
    const note = entry.type === 'message' ? handoffNote(entry.item.text) : null;
    const drawn =
      entry.type === 'message' && note !== null ? (
        <ContinuedRows key={entry.item.id} item={entry.item} note={note} continued={state.continued} stamped={shown} details={state.messageTimes} />
      ) : entry.type === 'message' && fromSession(entry.item) ? (
        agentLine(entry.item)
      ) : entry.type === 'message' ? (
        <KeptMessage key={entry.item.id} item={entry.item} stamped={shown} details={state.messageTimes} answered={links.answers.get(entry.item.id) ?? NONE} place={place} />
      ) : (
        // With no turns from an older server, an update has no fold to be muted in, so it is muted in place.
        replyRow(entry.item, shown, entry.item.kind === 'aside' && (state.chapters ?? []).length === 0)
      );

    return divider === null ? [drawn] : [divider, drawn];
  });
  const requests = state.session.interactions.filter((one) => one.shape === 'request');
  const terminalPrompt = state.session.interactions.find((one) => one.shape === 'terminal-prompt');
  const stillOpen = stillOpenCards(state, links);

  return (
    <>
      {/* An ended session's reason shows in the composer's placeholder instead. */}
      {state.session.reason === null || (state.session.state === 'ended' && state.session.gone !== true) ? null : <p class="notice">{state.session.reason}</p>}
      {stillOpen.length === 0 ? null : <StillOpen keys={stillOpen} questions={links} data={state} canAnswer={canAnswer} />}
      {state.more ? (
        <button key={`earlier:${state.owner ?? ''}`} class="earlier-items" type="button" onClick={(event) => showWorking(event.currentTarget, actions.earlier)}>
          {t('conversation.timeline.earlier.label')}
        </button>
      ) : null}
      {state.earlierFailed == null ? null : <p class="notice" role="alert">{state.earlierFailed}</p>}
      {rows.length === 0 && spinner === null ? (
        state.session.gone === true ? null : (
          <EmptyPane>
            <p class="empty">{t('conversation.timeline.noMessages.empty')}</p>
          </EmptyPane>
        )
      ) : (
        <ol class="timeline" aria-label={t('conversation.timeline.page.label')}>
          {rows}
          {spinner}
        </ol>
      )}
      {(state.session.permissions ?? []).map((card) => (
        <PermissionCardView key={`${state.owner ?? ''} ${card.id}`} card={card} who={state.asker} values={state.requestValues} actions={actions} now={() => Date.now()} />
      ))}
      {[...(state.session.serverRequests ?? []), ...(state.session.newWorkRequests ?? [])].map((request) => (
        <ServerRequestView key={`${state.owner ?? ''} ${request.kind}:${request.id}`} request={request} values={state.requestValues} answer={actions.answerServerRequest} requestValue={actions.requestValue} now={() => Date.now()} />
      ))}
      {requests.length > 0
        ? requests.map((request) => <Request key={`${state.owner ?? ''} ${request.id}`} request={request} values={state.requestValues} />)
        : shownPrompt?.prompt != null && terminalPrompt !== undefined
          ? <Prompt prompt={shownPrompt.prompt} title={terminalPrompt.title} waitingFor={state.session.waitingFor} sending={shownPrompt.sending} />
          : null}
      {(state.session.waitingSessions ?? []).map((one) => (
        <WaitingSessionView key={`${state.owner ?? ''} ${one.id}`} waiting={one} workItemId={state.scope?.workItemId ?? null} values={state.besideValues?.get(one.id) ?? NO_VALUES} />
      ))}
    </>
  );
}

const NO_VALUES: ReadonlyMap<string, string> = new Map();

/**
 * Another session of the work item that waits on the operator: its prompts, answered here as the shown session's own are, each titled with its
 * name, which opens it; with none to answer here, a line that says it waits.
 */
function WaitingSessionView({ waiting, workItemId, values }: { waiting: WaitingSession; workItemId: number | null; values: ReadonlyMap<string, string> }): VNode {
  const actions = TimelineActionsContext.use();
  const { id, name } = waiting;
  // Its console is its own conversation's, which Open shows.
  const own: TimelineActions = {
    ...actions,
    openConsole: null,
    requestValue: (field, value, draw) => actions.requestValue(field, value, draw, id),
    answerRequest: (requestId, decision) => actions.answerRequest(requestId, decision, id),
    answerPermission: (requestId, decision) => actions.answerPermission(requestId, decision, id),
  };

  const opener = (
    <button type="button" class="waiting-session-name" data-action="open-waiting-session" data-tip={t('app.openItem.label', { title: name })} onClick={() => workItemId !== null && actions.openSession(workItemId, id)}>
      {name}
    </button>
  );

  return (
    <section class="waiting-session" data-session={id} aria-label={t('conversation.waits.region.label', { session: name })}>
      {waiting.permissions.length + waiting.requests.length > 0 ? null : (
        <p class="waiting-session-line">
          <span class="codicon codicon-question" aria-hidden="true"></span>
          <span>
            <RichText text={t('conversation.waits.line.note', { session: name })} bold={() => opener} />
          </span>
        </p>
      )}
      <TimelineActionsContext.Provider value={own}>
        {waiting.permissions.map((card) => (
          <PermissionCardView key={card.id} card={card} who={name} title={<RichText text={askerText(card, '<b>…</b>')} bold={() => opener} />} values={values} actions={own} now={() => Date.now()} />
        ))}
        {waiting.requests.map((request) => (
          <Request key={request.id} request={request} values={values} from={opener} />
        ))}
      </TimelineActionsContext.Provider>
    </section>
  );
}

/** The names of a child session's outcomes. */
const OUTCOME_KEYS: Readonly<Record<'finished' | 'failed' | 'stopped', PlainKey>> = { finished: 'conversation.childResult.finished.status', failed: 'conversation.childResult.failed.status', stopped: 'conversation.childResult.stopped.status' };

/** Who asks in the session's terminal: its harness's name as the server describes it, else its ID. */
export function askerOf(header: PageHeader | null, session: SessionView | null): string {
  const harness = session?.harness;

  return header?.harnesses.find((one) => one.id === harness)?.label ?? harness ?? t('conversation.asker.session.label');
}

/**
 * The row at the end of the timeline while the session is in a turn: "Starting…" or "Thinking…" with the spinner while it works on a reply, or
 * what its harness reads it does, such as "Bash: npm test";
 * while it waits on the operator in the terminal, "Waiting for your answer", "Waiting for permission" or "Waiting in the terminal" with a still
 * icon in the warning color, and `who` asks there. A request the page answers, or the terminal's prompt drawn as a card (`prompted`), says
 * so itself, so no row repeats it (operator decision 2026-12-19).
 */
export function turnRow(session: SessionView | null, awaiting: boolean, who: string, prompted = false): VNode | null {
  const requested = session?.interactions.some((one) => one.shape === 'request') === true || (session?.permissions?.length ?? 0) > 0;

  if (session?.state === 'waiting' && session.waitingFor !== null && !requested) {
    if (prompted) return null;

    const label = t(session.waitingFor === 'question' ? 'conversation.session.waitsAnswer.status' : session.waitingFor === 'permission' ? 'conversation.session.waitsPermission.status' : 'conversation.session.waitsTerminal.status');
    const icon = session.waitingFor === 'permission' ? 'shield' : session.waitingFor === 'question' ? 'question' : 'terminal';

    return (
      <li class="working waiting" role="status" key="turn">
        <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
        <span class="working-label">{label}</span>
        <span class="working-detail">
          {t('conversation.working.inTerminal.note', { who })}
        </span>
      </li>
    );
  }

  // A request draws its own card, which may come before the session's waiting state; a warning shows above the composer (`renderSessionNote`).
  if (!awaiting || session === null || requested || session.turnWarning !== undefined) {
    return null;
  }

  return (
    <li class="working" key="turn">
      <span class={`codicon codicon-loading${session.state === 'waiting' ? '' : ' codicon-modifier-spin'}`} aria-hidden="true"></span>
      {session.state === 'running' && session.activity !== undefined ? <span class="working-label working-activity">{session.activity}</span> : <span>{t(session.state === 'starting' ? 'conversation.working.starting.status' : 'conversation.working.thinking.status')}</span>}
    </li>
  );
}

/**
 * The row at the end of the timeline while the session's turn has ended and its background agents or shell commands run, such as "3 agents
 * running", with the spinner, until they finish. A turn row, as for a message sent meanwhile, comes first.
 */
export function backgroundRow(session: SessionView | null, openSessions: (() => void) | null = null): VNode | null {
  const background = session?.background ?? null;

  if (background === null) {
    return null;
  }

  // With subagents to show, its label opens the session dropdown, where they are.
  return (
    <li class="working background" role="status" key="turn">
      <span class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></span>
      {openSessions === null || background.agents === 0 ? (
        <span class="working-label">{backgroundLabel(background)}</span>
      ) : (
        <button type="button" class="working-label working-link" data-action="show-subagents" data-tip={t('conversation.subagents.show.tip')} onClick={openSessions}>
          {backgroundLabel(background)}
        </button>
      )}
    </li>
  );
}

/** The line the conversation shows while a session's turn has ended and its background work runs, such as `3 agents running`. */
function backgroundLabel(counts: BackgroundCounts): string {
  const parts = [
    ...(counts.agents === 0 ? [] : [t('conversation.work.agents.label', { count: counts.agents })]),
    ...(counts.shells === 0 ? [] : [t('conversation.work.shells.label', { count: counts.shells })]),
    ...(counts.other === 0 ? [] : [t(counts.agents + counts.shells === 0 ? 'conversation.background.tasks.label' : 'conversation.background.otherTasks.label', { count: counts.other })]),
  ];

  return parts.length === 0 ? t('conversation.background.unknown.status') : t('conversation.background.running.status', { work: parts.join(' · ') });
}

/** Open console, for a prompt the page cannot answer; while the session has no Console tab, that its terminal answers it. */
function ConsoleLink(): VNode {
  const { openConsole } = TimelineActionsContext.use();

  return openConsole === null ? (
    <span class="prompt-note">{t('conversation.prompt.inTerminal.note')}</span>
  ) : (
    <button type="button" class="qc-secondary" data-action="open-console" onClick={openConsole}>
      {t('common.openConsole.label')}
    </button>
  );
}

/**
 * A permission prompt, question form or start prompt a session waits on in its terminal, as its screen shows it,
 * under its harness's `title`: the prompt's lines, a button per numbered option, which presses its digit, Next (→) on a question form, and
 * Cancel (Esc). Typed answers stay in the terminal, so with no option shown it offers Open console.
 */
export function Prompt({ prompt, title, waitingFor, sending }: { prompt: ScreenPrompt; title: string; waitingFor: string | null; sending: boolean }): VNode {
  const actions = TimelineActionsContext.use();
  const press = (event: MouseEvent, key: string): void => showWorking(event.currentTarget as Element, () => actions.promptKey(key));

  return (
    <div class="request question-card prompt-card" data-key="prompt" key="prompt" role="group" aria-label={title}>
      <div class="request-title">
        <span class={`codicon codicon-${waitingFor === 'permission' ? 'shield' : 'question'}`} aria-hidden="true"></span> {title}
      </div>
      <pre class="prompt-screen">{prompt.lines.join('\n')}</pre>
      {/* An option is a question card's row, pressed at once: its key in the mark's place, the terminal's current one outlined. */}
      <div class="qc-options" key={`options:${prompt.id}`}>
        {prompt.options.map((option) => (
          <button type="button" class={`qc-option${option.selected ? ' current' : ''}`} data-prompt-key={option.key} disabled={sending} onClick={(event) => press(event, option.key)}>
            <span class="prompt-key">{option.key}</span>{' '}
            <span class="qc-option-body">
              <span class="qc-label">{option.label}</span>
            </span>
          </button>
        ))}
      </div>
      <div class="qc-footer" key={`footer:${prompt.id}`}>
        {prompt.next ? (
          <button type="button" class="qc-secondary" data-prompt-key="next" disabled={sending} onClick={(event) => press(event, 'next')}>
            {t('conversation.prompt.next.label')}
          </button>
        ) : null}
        <button type="button" class="qc-secondary" data-prompt-key="escape" disabled={sending} onClick={(event) => press(event, 'escape')}>
          {t('conversation.prompt.cancel.label')}
        </button>
        {prompt.options.length > 0 ? null : <ConsoleLink />}
      </div>
    </div>
  );
}

/**
 * A request a session asks through its harness's protocol: a permission with its decisions as buttons under the harness's labels and, when its
 * harness takes one, a field whose text goes with one of them, such as a Deny's reason; or questions
 * with their options and a field for a typed answer, a secret one hidden; one the page cannot answer says to answer it in the terminal.
 */
/** `from`: the waiting session it is of, where the conversation shown is another's. */
function Request({ request, values, from }: { request: NativeRequest; values: ReadonlyMap<string, string>; from?: VNode }): VNode {
  const actions = TimelineActionsContext.use();
  // From a press of a decision, or of Submit (null), until the server answers: the request takes no other press meanwhile.
  const [sending, setSending] = useState(false);
  const answer = (event: MouseEvent, id: string | null): void =>
    showWorking(event.currentTarget as Element, () => {
      setSending(true);
      return Promise.resolve(actions.answerRequest(request.id, id)).finally(() => setSending(false));
    });
  const head = (
    <div class="request-title">
      <span class={`codicon codicon-${request.kind === 'permission' ? 'shield' : 'question'}`} aria-hidden="true"></span> <span>{from === undefined ? null : <>{from}: </>}{request.title}</span>
    </div>
  );
  const key = `request-${request.id}`;

  // Volant Code cannot tell whether the session still waits on it, so it is never answered from here.
  if (request.uncertain !== undefined) {
    return (
      <div class="request uncertain" data-key={key} key={key}>
        {head}
        <p class="empty">{request.uncertain}</p>
      </div>
    );
  }

  if (request.kind === 'unsupported') {
    return (
      <div class="request" data-key={key} key={key}>
        {head}
        {actions.openConsole === null ? null : <ConsoleLink />}
      </div>
    );
  }

  if (request.kind === 'permission') {
    const field = `${request.id}:reason`;
    const placeholder = request.decisions.find((decision) => decision.reason !== undefined)?.reason;

    return (
      <div class="request" data-key={key} key={key}>
        {head}
        {placeholder === undefined ? null : (
          <input class="question-other request-field request-reason" type="text" data-field={field} placeholder={placeholder} value={values.get(field) ?? ''} onInput={(event) => actions.requestValue(field, event.currentTarget.value, false)} />
        )}
        <div class="request-actions">
          {request.decisions.map((decision) => (
            <button type="button" class="request-button" data-decision={decision.id} disabled={sending} onClick={(event) => answer(event, decision.id)}>
              {decision.label}
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div class="request question-card" data-key={key} key={key}>
      {head}
      {request.questions.map((question) => {
        const field = `${request.id}:${question.id}`;
        const value = values.get(field) ?? '';
        // Several options of a question that takes them, joined as the answer sends them.
        const picked = question.multiple === true ? value.split(', ').filter((one) => question.options.includes(one)) : [];
        const toggle = (option: string): string => (picked.includes(option) ? picked.filter((one) => one !== option) : [...picked, option]).sort((a, b) => question.options.indexOf(a) - question.options.indexOf(b)).join(', ');

        if (question.multiple === true) {
          return (
            <div class="request-question" data-key={field} key={field}>
              <div class="qc-question">{question.question}</div>
              <div class="qc-options" role="group" aria-label={question.question}>
                {question.options.map((option) => (
                  <RequestOption option={option} multi={true} checked={picked.includes(option)} pick={() => actions.requestValue(field, toggle(option), true)} />
                ))}
              </div>
            </div>
          );
        }

        return (
          <div class="request-question" data-key={field} key={field}>
            <div class="qc-question">{question.question}</div>
            {question.options.length === 0 ? null : (
              <div class="qc-options" role="radiogroup" aria-label={question.question}>
                {question.options.map((option) => (
                  <RequestOption option={option} multi={false} checked={value === option} pick={() => actions.requestValue(field, option, true)} />
                ))}
              </div>
            )}
            <input class="question-other request-field" aria-label={question.options.length === 0 ? question.question : t('conversation.request.otherAnswer.label', { question: question.question })} type={(question.secret === true ? 'password' : 'text') as 'text'} data-field={field} placeholder={t(question.options.length === 0 ? 'conversation.request.answer.placeholder' : 'conversation.request.other.placeholder')} value={question.options.includes(value) ? '' : value} onInput={(event) => actions.requestValue(field, event.currentTarget.value, false)} />
          </div>
        );
      })}
      <div class="qc-footer">
        <button type="button" class="qc-primary" disabled={sending} onClick={(event) => answer(event, null)}>
          {t('conversation.request.submit.label')}
        </button>
      </div>
    </div>
  );
}
