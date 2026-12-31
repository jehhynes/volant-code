import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SourceIcon, PageGroup, PageHeader, PageRow } from '@volant/shared/routes/listHeaderRoutes';
import { vi } from 'vitest';
import type { Mock } from 'vitest';
import { h } from 'preact';
import { act } from 'preact/test-utils';
import { rendered } from './rendered.js';
import { withFakeDictation } from './fakeDictation.js';
import { askerOf, renderTimeline } from '../conversation/timeline.js';
import type { CardDictationState } from '../conversation/cardDictation.js';
import type { CardDraft as CardDraftShown } from '../conversation/cardDraft.js';
import type { ShownPrompt } from '../conversation/interactions.js';
import type { ReplyPlace } from '../files/localLinks.js';
import { MarkdownLinksContext } from '../markdown/markdownLinks.js';
import { Panes } from '../shell/panes.js';
import { DiagramsContext } from '../markdown/diagrams.js';
import type { Diagrams } from '../markdown/diagrams.js';
import type { TabPane } from '../tabs/tabs.js';
import { mount } from '../shell/island.js';
import type { ComponentChild } from 'preact';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';
import type { TimelineActions } from '../conversation/timeline.js';
import type { CardActions } from '../conversation/questionCard.js';
import { HARNESS_SETTINGS } from '../settings/test/harnessSettings.js';
import { questionLedger, questionsProjection } from '@volant/shared/conversation/questions';
import type { CarriedQuestion, LedgerItem } from '@volant/shared/conversation/questions';
import type { ChapterView, ItemView, MessageView, ReplyView, StateView, TurnView } from '@volant/shared/routes/conversationRoutes';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import type { CardDraft, QuestionsView, StoredAnswer } from '@volant/shared/routes/questionRoutes';
import type { FormField, PageAction, PageForm } from '@volant/shared/routes/workItemActionRoutes';
import type { IconShapes, TileColor } from '@volant/shared/list/workLook';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';

/**
 * What a test draws part of the page over, together: the connection's page key and whether it is connected, the list slice's groups and
 * header, the session slice's scope, session, items, pinned state and questions, the artifacts and the web settings.
 */
export interface Shown {
  readonly key: string | null;
  readonly connected: boolean;
  readonly groups: readonly PageGroup[];
  readonly header: PageHeader | null;
  readonly scope: ScopeView | null;
  readonly session: SessionView | null;
  readonly items: readonly Readonly<ItemView>[];
  readonly more: boolean;
  readonly state: StateView | null;
  readonly artifacts: readonly ArtifactView[];
  readonly unread: number;
  readonly questions: QuestionsView | null;
  readonly focusMode: boolean;
  readonly messageTimes: boolean;
}

/** Nothing shown: no page key, no list, no work item. */
export const NOTHING: Shown = { key: null, connected: false, groups: [], header: null, scope: null, session: null, items: [], more: false, state: null, artifacts: [], unread: 0, questions: null, focusMode: false, messageTimes: false };

/** The server's harness descriptors, with stub marks. */
/** Source kinds' logos as the server sends them in the header: a filled one with a key color for each theme, and an outline in one color. */
export const GITHUB_ICON: SourceIcon = { viewBox: '0 0 24 24', path: 'M12 0a12 12 0 1 0 0 24Z', color: { dark: '#f0f6fc', light: '#1f2328' }, keyColor: { dark: '#f0f6fc', light: '#1f2328' } };
/** A list header with GitHub's logo, so `listRow`'s rows draw it on line 1, where it links the ticket. */
export const GITHUB_HEADER = { notices: [], sources: [{ kind: 'github', icon: GITHUB_ICON, enabled: true, title: 'GitHub', sources: [] }], repos: [], autoStart: true, harnesses: [] };
export const ZOHO_ICON: SourceIcon = { viewBox: '11 2 28 35', path: 'M12 36 L15 18 L29.5 16Z', color: { dark: '#089949', light: '#07803c' }, outline: true, keyColor: { dark: '#089949', light: '#07803c' } };

export const HARNESSES = [
  { id: 'claude', label: 'Claude', icon: 'M1 1h22v22H1z' },
  { id: 'codex', label: 'Codex', icon: 'M2 2h20v20H2z' },
];
/** The answers the server stored on each message, which only {@link questionsOf} reads, as the server does; the page never gets them. */
const storedAnswers = new WeakMap<MessageView, StoredAnswer[]>();
/** A message as the page gets it; `answers` are the answers the server stored on it, kept off the message (`storedAnswers`). */
export const message = (id: string, ord: number, { answers, ...patch }: Partial<MessageView> & { answers?: StoredAnswer[] } = {}): MessageView => {
  const made: MessageView = { type: 'message', id, sessionId: 's', workItemId: 1, at: 1_000 + ord, ord, provisional: false, withdrawn: false, origin: 'typed', text: `text ${id}`, delivery: 'sent', error: null, ...patch };

  if (answers !== undefined) storedAnswers.set(made, answers);
  return made;
};
/** The server's answer to `send`: the message it stored, open until its typing settles. */
export const sendAnswer = (id: string, patch: Partial<MessageView> = {}): { message: MessageView } => ({ message: message(id, 100, { provisional: true, delivery: 'open', ...patch }) });
export const reply = (id: string, ord: number, patch: Partial<ReplyView> = {}): ReplyView => ({ type: 'reply', id, sessionId: 's', at: 1_000 + ord, ord, provisional: false, kind: 'reply', answers: null, opening: `reply ${id}`, withdrawn: false, unread: false, primaryResponse: null, ...patch });
/** A turn's chapter as the server sends it (`turnChapters`): its marker's, with `count` calls over a minute from `from`; an update with none is plain. */
const chapterOf = (id: string, marker: ChapterView['marker'], count: number, from: number): ChapterView => ({ id, marker, count, from, to: from + 60_000, ...(count === 0 ? { plain: true as const } : {}) });
/** A turn's Start chapter: its calls before its first update or state report. */
export const startChapter = (turnId: string, count: number, from = 1_000): ChapterView => chapterOf(`chapter:${turnId}:start`, { kind: 'start' }, count, from);
/** An update's chapter: the reply `replyId` and the calls after it. */
export const updateChapter = (replyId: string, count: number, from = 1_000): ChapterView => chapterOf(`chapter:${replyId}`, { kind: 'update', replyId }, count, from);
/** A state report's chapter: its headline and the calls after it. */
export const stageChapter = (stateId: string, headline: string, count: number, from = 1_000): ChapterView => chapterOf(`chapter:${stateId}`, { kind: 'stage', stateId, headline }, count, from);
/** A display turn of the message `messageId` with its chapters, finished unless `patch` says otherwise; its totals follow its chapters. */
export const turnView = (messageId: string, chapters: ChapterView[], patch: Partial<TurnView> = {}): TurnView => ({
  id: messageId,
  messageId,
  chapters,
  totals: {
    updates: chapters.filter((chapter) => chapter.marker.kind !== 'start').length,
    calls: chapters.reduce((sum, chapter) => sum + chapter.count, 0),
    from: 1_000,
    to: 1_000 + 32 * 60_000,
  },
  finished: true,
  finalReplyId: null,
  ...patch,
});
/**
 * A session's questions as the server sends them for its items: the ledger over them, with the dismissed keys and the questions carried past
 * retention given, and the drafts given.
 */
export const questionsOf = (items: ReadonlyArray<MessageView | ReplyView>, given: { drafts?: Record<string, CardDraft>; dismissed?: string[]; carried?: CarriedQuestion[]; sessionId?: string } = {}): QuestionsView => {
  const carried = given.carried ?? [];
  const stored = items.map((item) => (item.type === 'message' ? { ...item, answers: storedAnswers.get(item) ?? null } : item));
  const ledger = questionLedger(stored as unknown as LedgerItem[], { dismissed: given.dismissed ?? [], carried });

  return { sessionId: given.sessionId ?? 's', ...questionsProjection(ledger, carried), drafts: given.drafts ?? {} };
};
export const session = (patch: Partial<SessionView> = {}): SessionView => ({ id: 's', title: 'Task session s', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: [], modes: { active: ['terminal'] }, background: null, limit: null, ...patch });
export const scope = { kind: 'page' as const, key: 'pk', folder: 'D:/w', title: 'Fix it', scopeGen: 3, workItem: { workItemId: 1, title: 'Fix it', sessionId: 's', state: 'idle' as const, conversation: 'full' as const, unread: 0 }, workItemId: 1, cwd: 'D:/w', worktrees: ['D:/w'], sessionFolder: 'D:/w', sessionId: 's' };
export const listRow = (workItemId: number, patch: Partial<PageRow> = {}): PageRow => ({ workItemId, ticketId: null, title: `Item ${workItemId}`, priority: null, time: null, ticket: `gh ${workItemId}`, sourceKind: 'github', url: '', playbook: 'dev:build', links: [], returned: 0, comment: null, mark: null, details: [], stripe: null, dim: false, actions: [], main: null, search: '', opens: [], band: null, history: null, ...patch });
/** A form asking `question` that goes ahead with `action`, as the server sends it. */
export const pageForm = (question: string, action: string, patch: Partial<PageForm> = {}): PageForm => ({ question, subtitle: null, detail: null, action, danger: false, clear: null, fields: [], ...patch });
/** A form's main text box, holding `text` at first. */
export const mainText = (text: string | null = null): FormField => ({ kind: 'text', key: 'text', text });
/** A rocket's shapes, as a row or a form carries an icon's. */
export const ROCKET: IconShapes = [['path', { d: 'M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2' }], ['circle', { cx: '12', cy: '12', r: '3' }]];
/** What a work item's Customize… or Pin… form starts on. */
type Look = { ticketTitle?: string; icon?: string; letter?: string; color?: TileColor; pinned?: boolean };
/** The Tile and Color fields of Customize… and Pin…, the tile `required` in Pin…'s. */
const tileFields = (look: Look, required: boolean): FormField[] => [
  { kind: 'icon', key: 'icon', label: 'Tile', value: look.icon ?? null, shapes: look.icon === undefined ? null : ROCKET, required },
  { kind: 'letter', key: 'letter', value: look.letter ?? null },
  { kind: 'color', key: 'color', label: 'Color', value: look.color ?? null },
];
/**
 * Customize…'s form for a work item titled `title`, as the server sends it (builtInActions.ts): the ticket's title under the name and Reset
 * while it has a name, an icon, a letter or a color, but pinned only while it has a tile and a name or color.
 */
export const customizeForm = (title: string, look: Look = {}): PageForm =>
  pageForm('Customize work item', 'Save', {
    clear: (look.pinned ? (look.icon !== undefined || look.letter !== undefined) && (look.ticketTitle !== undefined || look.color !== undefined) : look.ticketTitle !== undefined || look.icon !== undefined || look.letter !== undefined || look.color !== undefined) ? 'Reset' : null,
    fields: [
      { kind: 'line', key: 'text', label: 'Name', text: title, max: 120, ...(look.ticketTitle === undefined ? {} : { note: `Ticket title: ${look.ticketTitle}` }) },
      ...tileFields(look, false),
      { kind: 'check', key: 'pinned', label: 'Pin to the side bar', value: look.pinned ?? false },
    ],
  });
/** Pin…'s form for a work item titled `title` with no tile, as the server sends it (builtInActions.ts). */
export const pinForm = (title: string, look: Pick<Look, 'color'> = {}): PageForm => pageForm('Pin work item', 'Pin', { subtitle: title, fields: tileFields(look, true) });
/** Customize…'s action on a row, with its form. */
export const customizeAction = (form: PageForm): PageAction => ({ id: 'customize', label: 'Customize…', icon: 'edit', group: 'notes', form });
/** Snooze…'s form over the row titled `title`, as the server sends it (builtInActions.ts). */
export const snoozeForm = (title: string): PageForm => pageForm('Snooze', 'Snooze', { subtitle: title, fields: [{ kind: 'wake', key: 'until', label: 'Snooze until' }] });
export const listGroup = (key: string, rows: PageRow[], patch: Partial<PageGroup> = {}): PageGroup => ({ key, title: key, glyph: '\u{ea70}', empty: null, rows, ...patch });
/** What the timeline draws beside the page's state: the folds open, what the interactions draw and where pictures are read, none at first. */
export interface TimelineUi {
  open: Set<string>;
  owner: string | null;
  cards: Map<string, CardDraftShown>;
  requestValues: Map<string, string>;
  prompt: ShownPrompt | null;
  dictation: CardDictationState | null;
  place: ReplyPlace | null;
}
export const timelineUi = (): TimelineUi => ({ open: new Set(), owner: null, cards: new Map(), requestValues: new Map(), prompt: null, dictation: null, place: null });
/** The Agent tab's timeline with handlers that do nothing, for a test that presses nothing in it. */
export const timelineOf = (state: Shown, ui: TimelineUi, now = Date.now()) =>
  h(MarkdownLinksContext.Provider, { value: markdownHandlers() }, renderTimeline({ ...state, ...ui, asker: askerOf(state.header, state.session), drafting: false, now }, timelineHandlers(), cardHandlers()));
/** Timeline handlers that do nothing. */
export const timelineHandlers = (): TimelineActions => ({ resend: vi.fn(), copyReply: vi.fn(), openReply: vi.fn(), closeReply: vi.fn(), earlier: vi.fn(), toolCalls: vi.fn(async () => null), promptKey: vi.fn(), requestValue: vi.fn(), answerRequest: vi.fn(), answerPermission: vi.fn(async () => null), answerServerRequest: vi.fn(async () => null), openConsole: null, openArtifact: vi.fn(), openSession: vi.fn(), copyText: vi.fn() });
/** Markdown link handlers that open nothing, leaving web links to the browser. */
export const markdownHandlers = (): MarkdownLinks => ({ openFile: vi.fn(), openWorktreeFile: vi.fn(), openArtifact: vi.fn(), openWebLink: vi.fn(() => false), openPicture: vi.fn() });
/** Question card handlers that do nothing. */
export const cardHandlers = (): CardActions => ({ pick: vi.fn(), step: vi.fn(), send: vi.fn(), dismissAll: vi.fn(), reopen: vi.fn(), comment: vi.fn(), dictate: vi.fn(), stopDictation: vi.fn(), typeOver: vi.fn(), key: vi.fn(), gotoCard: vi.fn(), gotoMessage: vi.fn() });
export const artifact = (path: string, type: ArtifactView['type'], ext: string): ArtifactView => ({ path, owner: 'chat', kind: 'page', title: path, ext, type, updatedAt: 1_500 });
/** History's filter chips, as the server lists them (packages/server/src/read-model/history.ts historyCategories). */
const HISTORY_CATEGORIES = [
  { key: 'state', label: 'States', icon: 'pulse' },
  { key: 'you', label: 'You', icon: 'account' },
  { key: 'session', label: 'Sessions', icon: 'terminal' },
  { key: 'report', label: 'Reports', icon: 'comment' },
  { key: 'triage', label: 'Triage', icon: 'filter' },
  { key: 'ticket', label: 'Ticket', icon: 'issues' },
];
/** The Ticket section the server draws for a ticket with nothing recorded yet. */
const EMPTY_TICKET_SECTION = { key: 'ticket', workItemId: null, title: 'Ticket', status: '', tone: null, facts: ['Assignment, pool, snoozes and worktree'], prompt: null, entries: [] };
/** GitHub's and Zoho's settings as the server sends them from their plugins' declarations. */
const SOURCE_FIELDS = JSON.parse(readFileSync(join(import.meta.dirname, '../settings/test/fixtures/sourceFields.json'), 'utf8')) as Record<string, unknown[]>;
/**
 * A `filePollMs` no test outlasts. The page's own poll is a real 2 s timer, so a test that counts a shown file's reads would count an extra one
 * whenever a busy machine stretches it past 2 s.
 */
export const NO_FILE_POLL = 1_000_000;

/** An `artifactsKept` that archives no artifact, for a test of the strip or the documents that is not about the archive. */
export const NO_ARCHIVE = Number.MAX_SAFE_INTEGER;

/** The worktrees the last scope a fake stream sent lists, which the fake `worktrees` route answers, as the server does. */
let shownWorktrees: readonly string[] = ['D:/w'];
let shownPick: string | null = null;

/** The worktrees and the pick of the scope a fake stream sent last. */
export const shownScope = (): { worktrees: readonly string[]; pick: string | null } => ({ worktrees: shownWorktrees, pick: shownPick });

/** Keeps the worktrees of a scope a fake stream sends (`hello` or `scope`), for the fake `worktrees` route. */
export function noteScope(data: unknown): void {
  const scope = (data as { scope?: { worktrees?: unknown; pick?: unknown } } | null)?.scope;

  if (Array.isArray(scope?.worktrees)) {
    shownWorktrees = scope.worktrees as string[];
    shownPick = typeof scope.pick === 'string' ? scope.pick : null;
  }
}

/**
 * An answer the server gives to a page command that succeeds, for a fake that answers every command: `select`, `seen`, `page-tabs`
 * answer as their declarations say (selectionRoutes.ts, tabRoutes.ts), with nothing else kept, and so do the shown session's routes
 * (sessionInputRoutes.ts, sessionRoutes.ts, conversationRoutes.ts, questionRoutes.ts), the worktree's `changes`, `intents`, `file`, `tree` and `stack` reads (changeRoutes.ts) and the work item's one worktree (worktreeRoutes.ts), for a worktree
 * with no changes on a detached HEAD whose files are empty, a ticket's History with nothing recorded (historyRoutes.ts), an empty
 * settings.json with no errors (settingsRoutes.ts), a file attached as text (sessionInputRoutes.ts), a pool ticket's start draft (startDraftRoutes.ts), no held sessions, which stop
 * and restart (heldRoutes.ts), no repositories for the worktree browser (worktreeRoutes.ts), no signed-in devices beside a pairing link (deviceRoutes.ts), and the New session form's one harness and empty
 * folders (newSessionRoutes.ts), and no subagents (subagentRoutes.ts); other commands answer `other`. The test setup fails a test whose answer a declaration
 * refuses (setup.ts).
 */
export const serverAnswer = (url: string, init?: unknown, other: Record<string, unknown> = {}): Record<string, unknown> => {
  const body = (init as { body?: unknown } | undefined)?.body;
  const sent = (typeof body === 'string' ? JSON.parse(body) : {}) as Record<string, unknown>;

  switch (url.split('?')[0]!.split('/').at(-1)) {
    case 'ping':
      return { build: '', signedIn: true };
    case 'select':
      return { scopeGen: 4 };
    case 'seen':
      return { unread: 0 };
    case 'page-tabs':
      return { tabs: { tab: typeof sent['tab'] === 'string' ? sent['tab'] : null, closed: sent['close'] === undefined ? [] : [sent['close']] } };
    case 'send':
      return sendAnswer('m1', typeof sent['text'] === 'string' ? { text: sent['text'] } : {});
    case 'page-projects':
      return { projects: Array.isArray(sent['projects']) ? sent['projects'] : [] };
    case 'answer':
      return { answered: true };
    case 'pool-start-draft':
      return { playbook: 'dev:fix', playbooks: [{ name: 'dev:fix', runAs: { harness: 'claude' } }], own: null, prompt: 'Fix the ticket.', files: true };
    case 'prompt':
      return { prompt: null };
    case 'prompt-key':
    case 'console-input':
    case 'card-draft':
    case 'card-dismiss':
    case 'session-stop':
      return { done: true };
    case 'commands':
      return { commands: [] };
    case 'upload':
      return { path: 'C:/Temp/volant-pasted/attached-1-notes.txt', image: false };
    case 'intents':
      return { blocks: 0, grouping: null, running: null, error: null };
    case 'changes': {
      const query = new URLSearchParams(url.split('?')[1] ?? '');

      const from = query.get('from') === 'auto' ? 'base' : (query.get('from') ?? 'base');

      return { scopeGen: scope.scopeGen, base: null, head: 'c'.repeat(40), from, to: query.get('to') ?? 'worktree', start: 'c'.repeat(40), baseRef: { ref: null, source: 'default', repository: null }, upstream: null, commits: [], commitsMore: false, rows: [], stages: { committed: 0, staged: 0, working: 0, untracked: 0 }, shown: 0, total: 0 };
    }
    case 'file': {
      const query = new URLSearchParams(url.split('?')[1] ?? '');

      return { path: query.get('path'), side: query.get('side'), contents: '', binary: false, tooLarge: false, bytes: 0, media: null, digest: 'd0' };
    }
    case 'tree':
      return { scopeGen: scope.scopeGen, paths: [], ignored: [], more: false };
    case 'worktrees':
      return { scopeGen: scope.scopeGen, pick: shownPick, rows: shownWorktrees.map((path, index) => ({ path, name: path.split('/').at(-1) ?? path, repo: 'w', branch: null, head: 'c'.repeat(40), upstream: null, ahead: null, behind: null, changed: 0, fresh: false, session: index === shownWorktrees.length - 1, stamp: 's0' })) };
    case 'worktree-pick':
      return { path: sent['path'] ?? null };
    case 'worktree-seen':
      return { path: sent['path'] };
    case 'page-history':
      return { view: { key: `gh ${String(sent['ticketId'])}`, title: 'Fix it', url: '', repo: null, status: '', tone: null, playbook: null, facts: [], links: [], sections: [EMPTY_TICKET_SECTION] }, categories: HISTORY_CATEGORIES };
    case 'page-settings-read':
      return { settings: { path: 'C:/cfg/settings.json', version: 'v1', value: {}, error: null }, harnesses: ['claude', 'codex'], harnessLabels: { claude: 'Claude', codex: 'Codex' }, harnessSettings: HARNESS_SETTINGS, templateVariables: [], sourceKinds: ['github', 'zoho'], sourceLabels: { github: 'GitHub', zoho: 'Zoho Desk' }, sourceFields: SOURCE_FIELDS, inUse: {}, enabled: {}, configDir: 'C:/cfg' };
    case 'page-settings-check':
      return { issues: [] };
    case 'held-list':
      return { held: [] };
    case 'repositories':
      return { repos: [], errors: [] };
    case 'held-stop':
      return { stopped: sent['id'] };
    case 'page-holder-restart':
      return { started: true };
    case 'page-pair':
      return { url: `https://pc.tail.ts.net/page?t=${'a'.repeat(64)}`, code: 'ABCD-EFGH', host: 'pc.tail.ts.net', expiresAt: 5 * 60_000 };
    case 'page-devices':
      return { devices: [] };
    case 'harnesses':
      return { defaultHarness: 'claude', harnesses: [{ id: 'claude', label: 'Claude', icon: 'claude' }], models: {}, modelChoices: {}, modes: {}, lists: {}, defaults: {} };
    // A start draft's playbooks and its playbook's prompt.
    case 'start-draft':
      return { playbook: 'dev:build', playbooks: [{ name: 'dev:build', runAs: { harness: 'claude' } }], own: null, mode: null, prompt: 'Build the change.', triage: { playbook: 'dev:build', context: 'The cache is stale.', immediacy: null, severity: null, focus: null, links: [] } };
    case 'page-folders':
      return typeof sent['path'] === 'string' ? { path: sent['path'], parent: null, folders: [], more: false } : { recent: [], repos: [], worktrees: [], computer: [] };
    case 'page-device-revoke':
      return { revoked: 1 };
    // No subagent in any session; one read names the subagent asked for, as finished with nothing said.
    case 'subagents':
      return { subagents: [] };
    case 'subagent-conversation':
      return { subagent: { id: String(sent['id']), label: 'subagent', task: null, parent: null, startedAt: null, state: 'finished' }, cursor: 'r0:0', from: 0, reset: true, entries: [] };
    case 'stack':
      return { scopeGen: scope.scopeGen, repo: 'w', root: 'D:/w', branch: null, head: 'c'.repeat(40), commitIds: [], infos: [], more: false, incomplete: false, pending: false, notice: null, links: [], main: { ref: null, source: 'default', repository: null, behind: null, fetchedAt: null }, upstream: null, refs: { remote: [], local: [] } };
    default:
      return other;
  }
};
/**
 * A change route's address without its worktree, which every read names (`wt`): the work item's one worktree in these fakes, which tests of the
 * worktree check apart (worktrees.test.ts).
 */
export const withoutWt = (url: string): string => url.replace(/([?&])wt=[^&]*&?/, '$1').replace(/[?&]$/, '');

/** Sets the page's width and tells the page, as a window resize does. */
export const resizeTo = (width: number): void => {
  window.innerWidth = width;
  window.dispatchEvent(new Event('resize'));
};

/** The page's event stream: a fake, since the page adds its listeners once and the test emits events to them later. */
export class FakeSource {
  static last: FakeSource | null = null;
  readonly listeners = new Map<string, Array<(event: { data: string }) => void>>();
  closed = false;

  constructor(readonly url: string) {
    FakeSource.last = this;
  }

  addEventListener(type: string, listener: (event: { data: string }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, data: unknown): void {
    noteScope(data);

    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify({ type, ...(withFakeDictation(type, data) as object) }) });
    }
  }

  close(): void {
    this.closed = true;
  }
}

/** The extension's host page as the page's parent window: it records each message the page posts. */
export const extensionHost = (): Window & { postMessage: Mock } => ({ postMessage: vi.fn() }) as unknown as Window & { postMessage: Mock };

/** What a pane's tree gives what it shows, as the page's does: its host's classes, its Markdown links and its diagrams. */
export interface PaneTreeOptions {
  classes?: readonly string[];
  links?: MarkdownLinks;
  diagrams?: Diagrams | null;
}

/**
 * Shows `content` in a pane host as the page does (panes.tsx): in a pane box the host holds, with the page's Markdown links and diagrams. `tree`
 * is the root the panes' tree is drawn in, which a test keeps across its draws, so the pane keeps its components.
 */
export const showPane = (tree: HTMLElement, host: HTMLElement, content: ComponentChild, options: PaneTreeOptions = {}): void =>
  mount(
    tree,
    h(DiagramsContext.Provider, { value: options.diagrams ?? null }, h(MarkdownLinksContext.Provider, { value: options.links ?? markdownHandlers() }, h(Panes, { hosts: [[host, { id: 'pane', classes: options.classes ?? [], content }]] }))),
  );

/** Shows a kind's pane for a work item in a pane host, as `showPane` does. */
export const showKindPane = (tree: HTMLElement, host: HTMLElement, pane: TabPane, workItemId: number | null = 1, options: PaneTreeOptions = {}): void =>
  showPane(tree, host, h(pane.Pane, { workItemId }), { classes: pane.classes?.() ?? [], ...options });

/** A row of the Changes bar's View options, which holds Hide viewed, Wrap, Collapse all, Expand all and Refresh: opens the menu first when it is closed. */
export async function viewOption(root: ParentNode, action: string): Promise<HTMLElement> {
  if (root.querySelector('.changes-more-menu') === null) {
    act(() => root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click());
    await rendered();
  }

  return root.querySelector<HTMLElement>(`.changes-more-menu [data-action="${action}"]`)!;
}
