// The report tools: one descriptor per report, from which the CLI's parsing and usage text, the server's parsing, the session's contract,
// the playbook editor's report options and History's line derive. Browser-safe: the web page reads the options.
import type { PlainKey } from '@volant/shared/language/texts';
import type { ConversationState } from '../conversation/conversation.js';
import { statusChangePatch } from '../transitions/domain.js';
import type { NewWorkItem, Outcome } from '../transitions/domain.js';
import { awaitsRecheck } from '../list/group.js';
import type { HistoryLine } from '../transitions/historyLine.js';
import type { Approval, DoneCheck, Link, Session, WorkItem, Worktree } from '../model.js';
import { reviewGateRefusal } from '../transitions/approval.js';
import type { ContractTerms, GatePlaybooks } from '../transitions/approval.js';
import { registry } from '@volant/shared/registry';
import type { Registry } from '@volant/shared/registry';
import type { ReportArg, ReportCommand } from '@volant/shared/reports/reportArgs';
import { english } from '@volant/shared/language/texts';

/** A report's line in History. */
export interface ReportLine {
  icon: string;
  text: string;
  /** A stage report's line is the state it set, in the States filter. */
  state?: true;
  tone?: 'warning' | 'success' | 'accent';
  detail?: string | null;
  /** Links to open: an http(s) URL or a file. */
  links?: readonly { label: string; target: string }[];
  /** A folder to open, such as a reported worktree. */
  folder?: string;
  /** The fields of the event's changes the line already says, or `*` for all, which History does not list again. */
  says?: readonly string[];
}

/** A report as History keeps it: its kind and fields without its prompt, which the log never stores. */
export function keptReport<R extends { kind: string; prompt?: unknown }>(report: R): Omit<R, 'prompt'> {
  const { prompt: _prompt, ...kept } = report;

  return kept;
}

/** What an applied report records in History: the report as History keeps it, which its tool's `history` words. */
export interface ReportFact {
  type: 'report';
  report: Readonly<Record<string, unknown>> & { kind: string };
}

/**
 * History's lines for the reports of an earlier server whose tools are gone: a session's task report queued a follow-up, and a Codex session's
 * question report asked the operator.
 */
const EARLIER_REPORTS: ReadonlyMap<string, NonNullable<ReportTool['history']>> = new Map<string, NonNullable<ReportTool['history']>>([
  ['task', (detail, ticketId) => ({
    icon: 'tasklist',
    text: detail['childTicketId'] === ticketId ? english.t('history.followUpQueuedHere.event') : detail['childTitle'] ? english.t('history.followUpQueuedNamed.event', { title: str(detail['childTitle']) }) : english.t('history.followUpQueued.event'),
    detail: detail['childRef'] && detail['childTicketId'] !== ticketId ? english.t('history.followUpRef.event', { ticket: str(detail['childRef']) }) : null,
  })],
  ['question', (detail) => ({ icon: 'question', text: english.t('history.asked.event', { question: str(detail['text']) }) })],
]);

/** A report's History entry: its tool's line from the kept report, an earlier server's line, or `Reported <kind>` for a tool without one. */
export function reportLine(tool: ReportTool | undefined, report: Readonly<Record<string, unknown>>, ticketId: number): HistoryLine {
  const line = (tool?.history ?? EARLIER_REPORTS.get(str(report['kind'])))?.(report, ticketId);

  if (line === undefined) {
    return { category: 'report', icon: 'comment', text: english.t('history.reported.event', { kind: str(report['kind']) }) };
  }

  const { state, ...rest } = line;

  return state === true ? { ...rest, category: 'state', stage: true } : { ...rest, category: 'report' };
}

/** The records a report transition can declare it reads, besides its session. */
export interface ReportReads {
  /** The ticket of the session's work item. */
  ticketId: number;
  /** The session's work item while the session is its latest and it is not done, else null. */
  latest: Pick<WorkItem, 'id' | 'playbook' | 'status' | 'readyAt'> | null;
  /** The session's work item. */
  item: Pick<WorkItem, 'id' | 'playbook' | 'status'>;
  /** The playbook catalog, by name. */
  playbooks: GatePlaybooks;
  /** The work item's approval, or null. */
  approval: Pick<Approval, 'state'> | null;
  /** The session's pending done check, or null. */
  doneCheck: DoneCheck | null;
}

/** What a report transition reads: its session and the records it declares. */
export type ReportRecords<R extends keyof ReportReads = keyof ReportReads> = {
  session: Pick<Session, 'id' | 'workItemId' | 'kind' | 'state' | 'released' | 'releasing' | 'outcome' | 'reports'>;
} & Pick<ReportReads, R>;

/** What a report transition writes. */
export interface ReportChanges {
  state?: ConversationState;
  worktree?: Omit<Worktree, 'id'>;
  link?: Omit<Link, 'id'>;
  /** The work item that reported the ticket's link to `target` as its own issue, or null when it reported the link without `--own`. */
  linkOwner?: { ticketId: number; target: string; workItemId: number | null };
  /** The work item's new playbook. */
  playbook?: { workItemId: number; playbook: string };
  /** The session whose outcome a done report sets. */
  reportedDone?: string;
  /** The session whose done report waits for the server's second read of its ticket, as a new attempt that replaces any earlier one. */
  doneCheck?: string;
  /** The session whose done report, awaiting its recheck, the report replaces, so the recheck settles nothing. */
  doneCheckDropped?: string;
  /** The work item a done report makes done, which the status write makes done after the report's other changes, ending its held sessions. */
  done?: number;
  /** The work item's approval, which replaces an earlier one. */
  approval?: Approval;
  /** The work item's writes, such as a new status with the times that change with it. */
  workItem?: { id: number; patch: Partial<NewWorkItem> };
  /** The session's new name, which also names its work item when it is the work item's naming session (`applyConversationTitle`). */
  sessionTitle?: { sessionId: string; workItemId: number; title: string };
}

/** The server's reads a report's check uses before its transition. */
export interface ReportReaders {
  /** The git worktree at `path`, or null when it is none. */
  worktree(path: string): Promise<{ path: string; branch: string | null } | null>;
  /** Whether the session's ticket already lists the worktree at `path`. */
  worktreeLinked(sessionId: string, path: string): boolean;
  /** Why the ticket's source refuses a link the session reports, or null. */
  linkRefusal(sessionId: string, target: string): Promise<string | null>;
  /** Why the session's review gate refuses its done report (`reviewGateRefusal`), or null. */
  reviewGateRefusal(sessionId: string): string | null;
  /** Whether a fresh read still lists the session's ticket as assigned; `unchecked` when the lookup failed, which the second read settles. */
  stillAssigned(sessionId: string): Promise<boolean | 'unchecked'>;
  /**
   * The name of the session's work item's artifact whose file is at `path`, which this announces as an artifact as an artifact tag does; or why
   * it is none.
   */
  artifact(sessionId: string, path: string): { name: string } | { refused: string };
}

export interface ReportTool<I = Record<string, unknown>, R extends keyof ReportReads = keyof ReportReads> extends ReportCommand {
  /** Its lines in the session's contract: its kind and arguments, which the contract's command takes, and when to send it. */
  contract: string;
  /** Its lines instead while the session's review gate is closed and it offers `review`. */
  closedContract?: string;
  /** Its lines instead where Approve runs a review's prompt in a new session (`approveInNewSession`). */
  newSessionContract?: string;
  /** Its checkbox in the playbook editor, for a report a playbook lists, in `order`. */
  option?: { order: number; label: PlainKey; help: PlainKey };
  /** Reads before the transaction, which can refuse the report or complete its input; a refusal leaves nothing written or asked of a source. */
  check?(input: I, sessionId: string, read: ReportReaders): Promise<{ refused: string } | { input: I }>;
  /** The records its transition reads, which the server loads and no others. */
  reads?: readonly R[];
  /** The transition. */
  apply(records: ReportRecords<R>, input: I, now: number): Outcome<ReportChanges>;
  /** Its History line, from the event's logged detail; History says `Reported <kind>` without one. */
  history?(detail: Readonly<Record<string, unknown>>, ticketId: number): ReportLine;
}

/** A report's input as its arguments parse it (`reportInput`): each a string, or null when it is optional and left out. */
export type ArgsInput<A extends readonly ReportArg[]> = { [X in A[number] as X['key']]: X extends { optional: true } ? string | null : string };

/**
 * A report tool, its input typed from its `args` and the fields its `check` adds (`C`), and its records from its `reads`. The
 * registry holds it as a `ReportTool`, whose input is any parsed body.
 */
export function reportTool<const A extends readonly ReportArg[], C extends Record<string, unknown> = {}, R extends keyof ReportReads = never>(
  entry: Omit<ReportTool<ArgsInput<A> & C, R>, 'args' | 'check'> & {
    args: A;
    check?(input: ArgsInput<A>, sessionId: string, read: ReportReaders): Promise<{ refused: string } | { input: ArgsInput<A> & C }>;
  },
): ReportTool {
  return entry;
}

const str = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** `report <kind> <sessionId> …`, as the usage text shows it. */
export function usageLine(kind: string, entry: ReportTool): string {
  const args = entry.args.map((arg) => (arg.type === 'switch' ? `[--${arg.flag}]` : arg.flag === undefined ? `<${arg.meta}>` : arg.optional === true ? `[--${arg.flag} <${arg.meta}>]` : `--${arg.flag} <${arg.meta}>`));

  return ['report', kind, '<sessionId>', ...args].join(' ');
}

/** The `report` command's usage text: the reports it lists, one per line. */
export function reportUsage(tools: Registry<ReportTool>): string {
  return `Usage:\n${tools.all().map(([kind, entry]) => `  ${usageLine(kind, entry)}\n`).join('')}`;
}

/** The fields History keeps of a report the server refused. */
export function keptFields(tools: Registry<ReportTool>): string[] {
  return ['kind', ...new Set(tools.all().flatMap(([, entry]) => entry.args.filter((arg) => arg.kept === true).map((arg) => arg.key)))];
}

/** The reports a playbook lists, as the playbook editor shows them. */
export function playbookOptions(tools: Registry<ReportTool>): { kind: string; label: PlainKey; help: PlainKey }[] {
  return tools
    .all()
    .flatMap(([kind, entry]) => (entry.offer === 'playbook' && entry.option !== undefined ? [{ kind, ...entry.option }] : []))
    .sort((a, b) => a.order - b.order)
    .map(({ kind, label, help }) => ({ kind, label, help }));
}

/** The terms of a session that is not gated and whose review's prompt Approve sends to it. */
const NO_TERMS: ContractTerms = { gate: 'off', approveInNewSession: false };

/**
 * The session's contract lines: those of the reports it offers, in registry order, with the closed gate's lines where it can report `review`,
 * and the new session's where Approve runs a review's prompt in one.
 */
export function contractLines(tools: Registry<ReportTool>, reports: readonly string[], terms: ContractTerms = NO_TERMS): string[] {
  const closed = terms.gate === 'closed' && reports.includes('review');

  return tools.all().flatMap(([kind, entry]) => (reports.includes(kind) ? [(closed ? entry.closedContract : undefined) ?? (terms.approveInNewSession ? entry.newSessionContract : undefined) ?? entry.contract] : []));
}

const stage = reportTool({
  args: [{ key: 'stage', meta: 'headline', type: 'text', rest: true, kept: true }],
  offer: 'always',
  contract: "- `stage <headline>`, when you start a new phase of the work: it sets your state's headline, written as the `[state]` rule says.",
  reads: ['latest'],
  // The alias of a `[state]` headline.
  apply: ({ session, latest }, input, now) => {
    const headline = input.stage.trim();

    return { changes: latest === null || headline === '' ? {} : { state: { id: `stage-${session.id}-${now}`, sessionId: session.id, workItemId: latest.id, replyId: null, at: now, headline } } };
  },
  history: (detail) => ({ state: true, icon: 'pulse', text: str(detail['stage']).trim(), says: ['stage'] }),
});

/** The longest title a title report gives; a longer one is cut at a word. */
export const TITLE_MAX = 80;

/** A title cut to `TITLE_MAX` characters at a word. */
function cutTitle(title: string): string {
  if (title.length <= TITLE_MAX) return title;
  const short = title.slice(0, TITLE_MAX + 1).replace(/\s+\S*$/, '').trim();

  // A word longer than the cap is cut inside it.
  return short === '' || short.length > TITLE_MAX ? title.slice(0, TITLE_MAX).trim() : short;
}

/** A report, not a line in a reply, which Claude wrote before its tool calls as an empty progress reply (operator decision 2026-12-20). */
const title = reportTool({
  args: [{ key: 'title', meta: 'title', type: 'trimmed', rest: true, kept: true }],
  offer: 'task',
  contract: '- `title <title>`, at the start of your first turn and again when the operator redirects the work entirely: names this session with the whole goal in at most 8 words, such as `title Agent-written conversation titles`.',
  // The session's name, which names its work item too while it is the work item's naming session and no name given in its harness outranks it.
  apply: ({ session }, input) => ({ changes: { sessionTitle: { sessionId: session.id, workItemId: session.workItemId, title: cutTitle(input.title.replace(/\s+/g, ' ').trim()) } } }),
  // The name as the session got it, cut as `apply` cuts it, though History keeps the report as sent.
  history: (detail) => ({ icon: 'edit', text: english.t('history.reportedTitle.event', { title: cutTitle(oneLine(str(detail['title']))) }) }),
});

const worktree = reportTool({
  args: [{ key: 'path', meta: 'path', type: 'path', kept: true }],
  offer: 'playbook',
  contract: '- `worktree <path>`, when you create or move to a worktree.',
  option: { order: 3, label: 'settings.playbook.report.worktree.label', help: 'settings.playbook.report.worktree.help' },
  check: async (input, sessionId, read) => {
    const found = await read.worktree(input.path);

    // A path the ticket lists already moves to the top, which History words as a report again.
    return found === null ? { refused: `${input.path} is not a git worktree.` } : { input: { path: found.path, branch: found.branch, ...(read.worktreeLinked(sessionId, found.path) ? { again: true } : {}) } };
  },
  reads: ['ticketId'],
  // A worktree belongs to the ticket, so a returned ticket keeps it. A report adds the path to the ticket's worktrees or moves it to the top.
  apply: ({ ticketId }, input, now) => ({ changes: { worktree: { ticketId, path: input.path, branch: input.branch ?? null, linkedBy: 'report', linkedAt: now } } }),
  history: (detail) => ({ icon: 'repo', text: detail['again'] === true ? english.t('history.reportedWorktreeAgain.event', { path: str(detail['path']) }) : english.t('history.reportedWorktree.event', { path: str(detail['path']) }), folder: str(detail['path']), says: ['*'] }),
});

const done = reportTool({
  args: [],
  offer: 'playbook',
  contract: '- `done`, when every part of the work item is complete and this session has nothing left to do.',
  closedContract: '- `done`, only after your `review` report, when every part of the work item is complete and this session has nothing left to do.',
  option: { order: 1, label: 'settings.playbook.report.done.label', help: 'settings.playbook.report.done.help' },
  // A closed review gate refuses before the ticket's source is read.
  check: async (_input, sessionId, read) => {
    const refused = read.reviewGateRefusal(sessionId);

    return refused === null ? { input: { assigned: await read.stillAssigned(sessionId) } } : { refused };
  },
  reads: ['latest', 'item', 'playbooks', 'approval'],
  // A closed review gate refuses it, writing nothing. A read that still lists the ticket waits for the server's second read, because issue
  // search lags an unassignment. A superseded or setup session's report sets only its outcome.
  apply: ({ session, latest, item, playbooks, approval }, input) => {
    const refused = reviewGateRefusal(session, item, playbooks, approval);

    if (refused !== null) {
      return { refused };
    }

    if (latest === null || session.kind !== 'task') {
      return { changes: { reportedDone: session.id } };
    }

    return { changes: input.assigned === true || input.assigned === 'unchecked' ? { reportedDone: session.id, doneCheck: session.id } : { reportedDone: session.id, done: latest.id } };
  },
  history: (detail) =>
    detail['assigned'] === true
      ? { icon: 'warning', text: english.t('history.reportedDoneAssigned.event'), tone: 'warning', says: ['outcome'] }
      : detail['assigned'] === 'unchecked'
      ? { icon: 'warning', text: english.t('history.reportedDoneUnchecked.event'), tone: 'warning', says: ['outcome'] }
      : { icon: 'pass-filled', text: english.t('history.reportedDone.event'), tone: 'success', says: ['outcome'] },
});

/** The review report's contract lines, with what Approve does with the prompt. */
function reviewContract(approve: string): string {
  return `- \`review --summary <text> [--prompt <prompt>] [--caption <word>] [--report <absolute path>]\`, when all the work asked for is done and checked, leaving only the operator's acceptance or approval to publish, and not after a plan or other step unless that step was all that was asked; then give your final reply and wait for the operator.
  - The summary says what is ready in at most 8 words, without counts.
  - To get the operator's decision before you go on, ask a question instead.
  - Without --prompt, the operator replies in this session.
  - Give --prompt only when posting, publishing or applying the work needs the operator's approval: ${approve}
  - The caption names the Approve button in one word of at most 20 letters for what the prompt does, such as ship or publish; give it only with --prompt.
  - The report is the drafted text to review, written where you write artifacts; leave it out when nothing is drafted.`;
}

const review = reportTool({
  args: [
    { key: 'summary', flag: 'summary', meta: 'text', type: 'string', optional: true, bare: true },
    { key: 'prompt', flag: 'prompt', meta: 'prompt', type: 'prompt', optional: true },
    { key: 'caption', flag: 'caption', meta: 'word', type: 'word', optional: true, kept: true },
    { key: 'report', flag: 'report', meta: 'path', type: 'absolute', optional: true },
  ],
  offer: 'playbook',
  contract: reviewContract('Approve sends it to this session as the operator\'s next message, such as /review-pr pr:123 publish.'),
  newSessionContract: reviewContract('Approve runs it in a new session with no memory of this one, so it names what it acts on, such as /review-pr pr:123 publish.'),
  option: { order: 2, label: 'settings.playbook.report.review.label', help: 'settings.playbook.report.review.help' },
  // The draft is an artifact of the work item, by name, which Open report opens in its tab.
  check: async (input, sessionId, read) => {
    const named = input.report === null ? { name: null } : read.artifact(sessionId, input.report);

    return 'refused' in named ? named : { input: { ...input, artifact: named.name } };
  },
  reads: ['latest', 'doneCheck'],
  // The work is ready for review; with a prompt, Approve sends it to this session, or starts a new task session with it, and without one the
  // operator replies in the session. A review after a done report the server has not confirmed replaces it; a superseded or setup session changes nothing.
  apply: ({ session, latest, doneCheck }, input, now) => {
    if (latest === null || session.kind !== 'task') {
      return { changes: {} };
    }

    const headline = input.summary?.trim() ?? '';

    return {
      changes: {
        ...(awaitsRecheck(latest, session, doneCheck) ? { doneCheckDropped: session.id } : {}),
        // The summary is the session's state until its next one, so the list and the session menu show the same words.
        ...(headline === '' ? {} : { state: { id: `review-${session.id}-${now}`, sessionId: session.id, workItemId: latest.id, replyId: null, at: now, headline } }),
        // Direct callers may omit the caption. Ignore it without a prompt.
        approval: { workItemId: latest.id, prompt: input.prompt, caption: input.prompt === null ? null : (input.caption ?? null), summary: input.summary, draft: input.artifact ?? null, state: 'none', approved: false, sessionId: session.id, sending: null },
        workItem: { id: latest.id, patch: statusChangePatch(latest, { status: 'in-review', error: null }, now) },
      },
    };
  },
  history: (detail) => ({
    icon: 'verified',
    text: detail['summary'] ? english.t('history.reportedReviewSummary.event', { summary: oneLine(str(detail['summary'])) }) : english.t('history.reportedReview.event'),
    links: detail['report'] ? [{ label: english.t('history.draft.label'), target: str(detail['report']) }] : [],
    tone: 'accent',
    // The work item fields a review report logged before approvals were records.
    says: ['approvalSummary', 'approvalPrompt', 'approvalReport'],
  }),
});

const link = reportTool({
  args: [
    { key: 'label', flag: 'label', meta: 'text', type: 'trimmed', kept: true },
    { key: 'target', flag: 'target', meta: 'http(s) url', type: 'link', kept: true },
    { key: 'own', flag: 'own', meta: '', type: 'switch', optional: true, kept: true },
  ],
  offer: 'always',
  contract: '- `link --label <text> --target <url> [--own]`, for each GitHub issue or pull request that tracks or delivers this work, but not a related, base or parent one. Add `--own` only for the issue this work itself is for, such as one you created for its fix, never for a follow-up.',
  check: async (input, sessionId, read) => {
    const refused = await read.linkRefusal(sessionId, input.target);

    return refused === null ? { input } : { refused };
  },
  reads: ['ticketId'],
  // Links belong to the ticket, so a returned ticket keeps them.
  apply: ({ session, ticketId }, input, now) => ({
    changes: {
      link: { ticketId, label: input.label, target: input.target, reportedAt: now, mentioned: false },
      linkOwner: { ticketId, target: input.target, workItemId: input.own ? session.workItemId : null },
    },
  }),
  history: (detail) => ({ icon: 'link', text: english.t('history.reportedLink.event', { link: str(detail['label']) }), links: [{ label: str(detail['label']), target: str(detail['target']) }], says: ['*'] }),
});

const playbook = reportTool({
  args: [{ key: 'playbook', meta: 'name', type: 'text', kept: true }],
  offer: 'playbook',
  contract: "- `playbook <name>`, when you hand the work to another playbook's skill, such as dev:review-pr.",
  option: { order: 4, label: 'settings.playbook.report.playbook.label', help: 'settings.playbook.report.playbook.help' },
  reads: ['latest', 'playbooks'],
  // Only to a task playbook in the work item's namespace; a superseded or setup session changes nothing.
  apply: ({ session, latest, playbooks }, input) => {
    if (latest === null || session.kind !== 'task') {
      return { changes: {} };
    }

    const namespace = latest.playbook?.split(':')[0];

    return playbooks.get(input.playbook)?.kind !== 'task' || input.playbook.split(':')[0] !== namespace
      ? { refused: `${input.playbook} is not a task playbook in the ${namespace} namespace.` }
      : { changes: { playbook: { workItemId: latest.id, playbook: input.playbook } } };
  },
  history: (detail) => ({ icon: 'arrow-right', text: english.t('history.reportedPlaybook.event', { playbook: str(detail['playbook']) }), says: ['playbook'] }),
});

/** The built-in report tools, in the order of the usage text and the contract. */
export function reportTools(): Registry<ReportTool> {
  const tools = registry<ReportTool>();

  for (const [kind, entry] of Object.entries({ stage, title, worktree, done, review, link, playbook })) {
    tools.add(kind, entry);
  }

  return tools;
}
