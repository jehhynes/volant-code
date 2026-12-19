import type { FlowEvent, FlowResult } from '../flow/flow.js';
import type { SessionQueries } from '../db/sessions.js';
import { pathKeyOn } from '../db/work.js';
import type { WorkQueries } from '../db/work.js';
import type { LogLevel } from '@volant/domain/contract/log';
import type { HarnessKind } from '@volant/domain/contract/harness';
import type { ReportReaders, ReportTool } from '@volant/domain/reports/reports';
import type { Session, Ticket } from '@volant/domain/model';
import type { Registry } from '@volant/shared/registry';
import { awaitsRecheck } from '@volant/domain/list/group';
import { keptFields } from '@volant/domain/reports/reports';
import { sessionContract } from '@volant/domain/settings/template';
import { reportedWorktree } from '../git/worktrees.js';
import type { Git } from '../git/command.js';
import { REPORT_CHECK_MS } from '../sources/service.js';
import type { SourcesService } from '../sources/service.js';
import type { ReportBody } from '@volant/shared/routes/controlRoutes';
import type { SessionStarts } from './sessionStarts.js';
import { callerRefused, REPORT_WORDS } from './callerCheck.js';
import { childRefusal } from '../reports/reportsStore.js';
import type { CredentialQueries } from '../db/credentials.js';
import { redactCredentials } from '@volant/domain/reports/credential';
import { contractTerms, reviewGateRefusal } from '@volant/domain/transitions/approval';
import type { GatePlaybooks } from '@volant/domain/transitions/approval';

/** When the source is read again after a done report it lists as assigned; GitHub issue search lags an unassignment by seconds. */
export const RECHECK_MS = 30_000;

/** How long a report may take from its receipt, inside the report command's 10-second wait, so the command never fails a report the server then applies. */
export const REPORT_DEADLINE_MS = 9_000;

/** What the session reports reach. */
export interface ReportServiceDeps {
  sessions: Pick<SessionQueries, 'session' | 'sessionsFor' | 'doneChecks'>;
  work: Pick<WorkQueries, 'workItem' | 'ticket' | 'worktreesFor' | 'approval'>;
  /** The loaded playbooks, read each time, which the review gate reads. */
  playbooks(): GatePlaybooks;
  /** The report tools: the reports the server takes, their checks and transitions. */
  reports: Registry<ReportTool>;
  harnesses: Pick<Registry<Pick<HarnessKind, 'session'>>, 'get'>;
  credentials: Pick<CredentialQueries, 'owner'>;
  sources: Pick<SourcesService, 'source' | 'assignedNow'>;
  starts: Pick<SessionStarts, 'unsettled' | 'reconcile'>;
  git: Git;
  /** Read each time, so a change to `sessions.nodePath` applies to the next contract. */
  nodePath(): string;
  volantFolder: string;
  send(event: FlowEvent): FlowResult;
  /** Records an event the server refused before the flow saw it. */
  refuse(event: FlowEvent, message: string): void;
  /** Whether the server stopped, so a second read after a done report reads no source. */
  stopped(): boolean;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** The name of the work item's artifact at `path`, with its session's folder `cwd`, or why it is none (`ConversationService.artifactNamed`). */
  artifactNamed(workItemId: number, cwd: string | null, path: string): { name: string } | { why: string };
  log(line: string, level?: LogLevel): void;
}

/** Session reports and the contract that offers them. */
export class ReportService {
  /** Attempt tokens of the done reports with a second read scheduled, so a startup scan and a report do not schedule two. */
  private readonly rechecks = new Set<number>();

  constructor(private readonly deps: ReportServiceDeps) {}

  /**
   * Logs a report the server refused before the flow saw it, such as a bad request or a worktree report naming no git worktree.
   * Only the report's kind and its short text fields are kept: never a prompt.
   */
  refuse(sessionId: string, fields: Record<string, unknown>, message: string): void {
    const kept = Object.fromEntries(keptFields(this.deps.reports).filter((key) => typeof fields[key] === 'string').map((key) => [key, redactCredentials(fields[key] as string)]));

    this.deps.refuse({ type: 'report', sessionId, report: kept } as unknown as FlowEvent, message);
  }

  /** The report command prefix sessions run. */
  reportCommand(): string {
    return `${this.deps.nodePath()} "${this.deps.volantFolder.replaceAll('\\', '/')}/server.js" report`;
  }

  /** The session's report contract, with its review gate and what Approve does as they stand now. */
  sessionContract(session: Session): string {
    const item = this.deps.work.workItem(session.workItemId);
    const ticket = item === null ? null : this.deps.work.ticket(item.ticketId);
    const terms = item === null || ticket === null ? undefined : contractTerms(session.kind, item, ticket, this.deps.playbooks(), this.deps.work.approval(item.id));

    return sessionContract(session.id, this.reportCommand(), session.reports, this.deps.reports, session.kind, terms);
  }

  /**
   * A report from the `report` command, with its credential and the caller's variables its session's harness tells the reporting copy by. A
   * worktree must be one `git worktree list` shows in that path. Every wait shares one deadline, `REPORT_DEADLINE_MS` from receipt, and a report
   * past it is not applied.
   */
  async report(body: ReportBody, environment: Readonly<Record<string, string>> = {}, credential: string | null = null): Promise<{ refused: string | null }> {
    const deadline = this.deps.now() + REPORT_DEADLINE_MS;
    const { sessionId, kind, ...given } = body;
    // A report tool's refusal can quote a field, such as a worktree path.
    const refuse = (message: string) => {
      const refused = redactCredentials(message);

      this.refuse(sessionId, { kind, ...given }, refused);

      return { refused };
    };

    const recovering = this.deps.sessions.session(sessionId);
    if (recovering?.state === 'starting' && this.deps.starts.unsettled(recovering.id)) {
      await this.deps.starts.reconcile([recovering]);
      if (this.deps.sessions.session(recovering.id)?.state === 'starting') {
        return refuse('The session start is still unconfirmed; retry the report after it is identified.');
      }
    }

    // A roster read the harness asks for leaves the report tool's check its own time; checked again before the report is applied, because a
    // roster read can move the session's launch during the checks.
    const early = await callerRefused(this.deps, REPORT_WORDS, sessionId, credential, environment, deadline - REPORT_CHECK_MS - 500);

    if (early !== null) {
      return refuse(early);
    }

    const session = this.deps.sessions.session(sessionId);
    const working = session === null ? null : childRefusal(this.deps.sessions, kind, session.workItemId);

    if (working !== null) {
      return refuse(working);
    }

    const check = this.deps.reports.get(kind)?.check;
    const checked = check === undefined ? { input: given } : await check(given, sessionId, this.readers);

    if ('refused' in checked) {
      return refuse(checked.refused);
    }

    const late = await callerRefused(this.deps, REPORT_WORDS, sessionId, credential, environment, deadline - 250);

    if (late !== null) {
      return refuse(late);
    }

    if (this.deps.now() > deadline) {
      return refuse('Volant Code took too long to check the report, so it was not recorded. Report again.');
    }

    const refused = this.deps.send({ type: 'report', sessionId, report: { kind, ...checked.input } }).refused;

    // A done report can leave a done check waiting for the second read.
    this.recheckDoneReports();

    return { refused };
  }

  /** Starts the second read of each done report that waits for one, by its pending done check, once per attempt. */
  recheckDoneReports(): void {
    const { sessions, work } = this.deps;

    for (const check of sessions.doneChecks()) {
      const session = sessions.session(check.sessionId)!;
      const item = work.workItem(session.workItemId)!;

      if (sessions.sessionsFor(item.id).at(-1)?.id === session.id && awaitsRecheck(item, session, check) && !this.rechecks.has(check.attempt)) {
        this.rechecks.add(check.attempt);
        void this.recheck(session.id, check.attempt, work.ticket(item.ticketId)!).finally(() => this.rechecks.delete(check.attempt));
      }
    }
  }

  /** The reads the report tools' checks use. */
  private get readers(): ReportReaders {
    return {
      worktree: (path) => reportedWorktree(path, this.deps.git),
      worktreeLinked: (sessionId, path) => this.worktreeLinked(sessionId, path),
      linkRefusal: (sessionId, target) => this.linkRefusal(sessionId, target),
      reviewGateRefusal: (sessionId) => this.reviewGateRefusal(sessionId),
      stillAssigned: (sessionId) => this.stillAssigned(sessionId),
      artifact: (sessionId, path) => this.artifact(sessionId, path),
    };
  }

  /** Why the session's review gate refuses its done report, or null; the report's transition decides again in its transaction. */
  private reviewGateRefusal(sessionId: string): string | null {
    const session = this.deps.sessions.session(sessionId);
    const item = session === null ? null : this.deps.work.workItem(session.workItemId);

    return session === null || item === null ? null : reviewGateRefusal(session, item, this.deps.playbooks(), this.deps.work.approval(item.id));
  }

  /** Whether the session's ticket lists the worktree at `path` already, compared as `linkWorktree` compares them. */
  private worktreeLinked(sessionId: string, path: string): boolean {
    const session = this.deps.sessions.session(sessionId);
    const item = session === null ? null : this.deps.work.workItem(session.workItemId);
    const key = pathKeyOn();

    return item !== null && this.deps.work.worktreesFor(item.ticketId).some((worktree) => key(worktree.path) === key(path));
  }

  /** The session's work item's artifact at `path`, by name, or why the report naming it is refused. */
  private artifact(sessionId: string, path: string): { name: string } | { refused: string } {
    const session = this.deps.sessions.session(sessionId);
    const named = session === null ? { why: 'its session is gone' } : this.deps.artifactNamed(session.workItemId, session.cwd || null, path);

    return 'why' in named ? { refused: `${path} is not an artifact: ${named.why}.` } : named;
  }

  /**
   * Whether a fresh read of the ticket's source lists it as assigned: a poll in the managing environment, false when it fails, `late` when it takes
   * longer than REPORT_CHECK_MS; the ticket lookup in another environment, `failed` with the cause when it fails or is late.
   */
  private assigned(ticket: Ticket): Promise<boolean | 'late' | { failed: string }> {
    return this.deps.sources.assignedNow(ticket);
  }

  /**
   * Whether a fresh read lists a task session's ticket as assigned when it reports done, or `unchecked` when the lookup failed; either way
   * `recheck` settles the report. False when the managing environment's read fails or takes longer than REPORT_CHECK_MS, which keeps the reply
   * inside the report CLI's 10-second timeout.
   */
  private async stillAssigned(sessionId: string): Promise<boolean | 'unchecked'> {
    const session = this.deps.sessions.session(sessionId);
    const item = session === null ? null : this.deps.work.workItem(session.workItemId);

    if (session?.kind !== 'task' || item === null || item.status === 'done') {
      return false;
    }

    const ticket = this.deps.work.ticket(item.ticketId)!;
    // In the managing environment a source turned off reads as not assigned; elsewhere a failed lookup settles nothing (`assignedNow`).
    const assigned = await this.assigned(ticket);

    if (assigned === 'late') {
      this.deps.log(`session ${sessionId}: accepted its done report for ${ticket.ref} without checking ${ticket.source}, which took over ${REPORT_CHECK_MS / 1000} s to answer`, 'warn');
    }

    // A failed lookup leaves the report to the second read, which settles it.
    return typeof assigned === 'object' ? 'unchecked' : assigned === true;
  }

  /**
   * After RECHECK_MS, reads the ticket's source again, behind any read in flight, and sends whether it still lists the ticket as assigned, or why
   * the lookup failed, which blocks the work item until the next poll or Mark done settles it. A read over REPORT_CHECK_MS in the managing
   * environment, or a source turned off there, accepts the done report; a stop leaves it for the next start.
   */
  private async recheck(sessionId: string, attempt: number, ticket: Ticket): Promise<void> {
    await this.deps.sleep(RECHECK_MS);

    if (this.deps.stopped()) {
      return;
    }

    const assigned = await this.assigned(ticket);

    if (assigned === 'late') {
      this.deps.log(`session ${sessionId}: accepted its done report for ${ticket.ref} without a second check of ${ticket.source}, which took over ${REPORT_CHECK_MS / 1000} s to answer`, 'warn');
    }

    if (!this.deps.stopped()) {
      this.deps.send({ type: 'done-checked', sessionId, attempt, ...(typeof assigned === 'object' ? { failed: assigned.failed } : { assigned: assigned === true }) });
    }
  }

  /**
   * Why the ticket's source refuses a link the session reports, or null. A failed check, or one that takes longer than
   * REPORT_CHECK_MS, accepts the link, so a GitHub outage does not block a session.
   */
  private async linkRefusal(sessionId: string, target: string): Promise<string | null> {
    const session = this.deps.sessions.session(sessionId);
    const ticket = session === null ? null : this.deps.work.ticket(this.deps.work.workItem(session.workItemId)!.ticketId)!;
    const source = ticket === null ? undefined : this.deps.sources.source(ticket.source);

    if (ticket === null || source?.checkLink === undefined) {
      return null;
    }

    const check = await Promise.race([source.checkLink(ticket, target).catch(() => ({ error: 'the check failed' })), this.deps.sleep(REPORT_CHECK_MS).then(() => 'late' as const)]);

    if (check === 'late' || 'error' in check) {
      this.deps.log(`link report for ${ticket.ref} accepted unchecked: ${check === 'late' ? `the ${ticket.source} check took over ${REPORT_CHECK_MS / 1000} seconds` : check.error}`, 'warn');
      return null;
    }

    return check.refused;
  }
}
