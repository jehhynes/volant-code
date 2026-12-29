// The page's `start-draft` and `pool-start-draft` routes: the choices of the shown work item's or a pool ticket's start draft, and the prompt a playbook would send for it, filled as its
// task session's start fills it (startsStore.ts).
import { t } from '@volant/shared/language/serverTexts';
import { POOL_START_DRAFT, START_DRAFT } from '@volant/shared/routes/startDraftRoutes';
import type { StartDraft } from '@volant/shared/routes/startDraftRoutes';
import type { TicketTriage } from '@volant/shared/routes/startTicketRoutes';
import type { Playbook } from '@volant/domain/settings/playbook';
import { playbookChoices, taskPlaybook } from '@volant/domain/settings/playbook';
import type { Settings } from '@volant/domain/settings/settings';
import type { Link, Ticket, Triage, WorkItem } from '@volant/domain/model';
import { repoOf } from '@volant/domain/git/repo';
import { renderTaskPrompt } from '@volant/domain/settings/template';
import { preference, runAs, templateValues } from '@volant/domain/transitions/sessionStart';
import { handleRoute, handleWorkItemRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';

export interface StartDraftDeps {
  config(): { settings: Settings; playbooks: ReadonlyMap<string, Playbook> };
  workItem(id: number): WorkItem | null;
  ticket(id: number): Ticket | null;
  /** The work item's latest triage that chose a playbook; null for none. */
  triage(workItemId: number): Triage | null;
  /** The pool ticket's latest triage that chose a playbook; null for none. */
  poolTriage(ticketId: number): Triage | null;
  links(ticketId: number): Link[];
}

/** A draft's fields but its playbooks and prompt: triage's playbook, and a work item's pending choices, none for a pool ticket. */
type Pending = Pick<StartDraft, 'mode' | 'startChoice' | 'guidance'>;

/**
 * The start draft of `ticket`, triaged to `triaged`, with `asked`'s prompt (triage's for null) as `prompt` gives it for a playbook, filled with
 * `context` where it gives undefined; why not, else.
 */
function playbookDraft(deps: Pick<StartDraftDeps, 'config'>, ticket: Ticket, triaged: string, asked: string | null, pending: Pending, context: string, prompt: (name: string) => string | null | undefined): StartDraft | { refused: string } {
  const { settings, playbooks } = deps.config();
  const choices = playbookChoices(triaged, ticket.source, ticket.project, playbooks);
  const names = choices.length === 0 ? [triaged] : choices;
  const name = asked ?? triaged;
  const playbook = names.includes(name) ? taskPlaybook(playbooks, name) : null;
  const draft = (text: string | null): StartDraft => ({ playbook: triaged, playbooks: names.map((one) => ({ name: one, runAs: runAs(settings, taskPlaybook(playbooks, one)) })), own: null, ...pending, prompt: text });

  if (playbook === null) {
    // A playbook settings moved to another project renders no prompt, and the draft offers the ticket's project's playbooks in its place.
    return asked === null && choices.length > 0 ? draft(null) : { refused: t('row.start.badPlaybook.error', { playbook: name }) };
  }

  const given = prompt(name);

  if (given !== undefined) {
    return draft(given);
  }

  const rendered = renderTaskPrompt(playbook.template, templateValues(ticket, repoOf(settings, ticket), context));

  return 'error' in rendered ? { refused: t('row.start.playbookError.error', { playbook: playbook.name, why: rendered.error }) } : draft(rendered.text);
}

/**
 * The start draft of a work item: for Start, or Change start… with its pending choices, with `asked`'s prompt (triage's for null), and for New
 * session in this work item…, whose chip shows what its playbook's Run as or its own choice gives; why not, else.
 */
export function startDraft(deps: StartDraftDeps, workItemId: number, asked: string | null): StartDraft | { refused: string } {
  const item = deps.workItem(workItemId);
  const ticket = item === null ? null : deps.ticket(item.ticketId);

  if (item === null || ticket === null) {
    return { refused: t('row.start.itemGone.error') };
  }

  const pending = { mode: item.mode ?? null, startChoice: item.startChoice ?? null, guidance: item.guidance };

  if (item.playbook === null) {
    return { playbook: null, playbooks: [], own: preference(item.model, item.effort, item.speed, item.harness ?? deps.config().settings.models.default.harness), ...pending, prompt: null };
  }

  return playbookDraft(deps, ticket, item.playbook, asked, pending, deps.triage(item.id)?.context ?? '', (name) =>
    // A started work item's draft is New session in this work item…'s, which needs no prompt, so a template that does not fill refuses nothing.
    item.status !== 'unstarted' && item.status !== 'queued'
      ? null
      : // A queued start's edited prompt runs in place of its playbook's template while the playbook stays (startsStore.ts).
        item.startPrompt != null && name === item.playbook
        ? item.startPrompt
        : undefined,
  );
}

/** The start draft of a pool ticket, filled from its pool triage, as `startDraft` gives a work item's. */
export function poolStartDraft(deps: StartDraftDeps, ticketId: number, asked: string | null): StartDraft | { refused: string } {
  const ticket = deps.ticket(ticketId);

  if (ticket === null || !ticket.pool) {
    return { refused: t('row.start.notInPool.error') };
  }

  const triage = deps.poolTriage(ticketId);

  return triage === null ? { refused: t('row.start.noTriage.error') } : playbookDraft(deps, ticket, triage.playbook!, asked, { mode: null, startChoice: null, guidance: null }, triage.context ?? '', () => undefined);
}

/** What a start of the work item in another environment sends of its triage. */
export function ticketTriage(deps: Pick<StartDraftDeps, 'workItem' | 'triage' | 'links'>, workItemId: number): TicketTriage | null {
  const item = deps.workItem(workItemId);
  const triage = deps.triage(workItemId);

  if (item === null || triage === null) {
    return null;
  }

  const { context, immediacy, severity, focus } = triage;

  return { playbook: triage.playbook!, context, immediacy, severity, focus, links: deps.links(item.ticketId).filter((link) => link.mentioned).map(({ label, target }) => ({ label, target })) };
}

export function startDraftRoutes(deps: StartDraftDeps): RouteHandler[] {
  return [
    handleWorkItemRoute(START_DRAFT, async ({ playbook }, { workItemId }) => {
      const draft = startDraft(deps, workItemId, playbook);

      return 'refused' in draft ? { status: 409, body: { error: draft.refused } } : { status: 200, body: { ...draft, triage: ticketTriage(deps, workItemId), files: true as const } };
    }),
    handleRoute(POOL_START_DRAFT, async ({ ticketId, playbook }) => {
      const draft = poolStartDraft(deps, ticketId, playbook);

      return 'refused' in draft ? { status: 409, body: { error: draft.refused } } : { status: 200, body: { ...draft, files: true as const } };
    }),
  ];
}
