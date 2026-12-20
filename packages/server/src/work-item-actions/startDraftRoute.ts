// The page's `start-draft` route: the choices of the shown work item's start draft, and the prompt a playbook would send for it, filled as its
// task session's start fills it (startsStore.ts).
import { START_DRAFT } from '@volant/shared/routes/startDraftRoutes';
import type { StartDraft } from '@volant/shared/routes/startDraftRoutes';
import type { Playbook } from '@volant/domain/settings/playbook';
import { playbookChoices, taskPlaybook } from '@volant/domain/settings/playbook';
import type { Settings } from '@volant/domain/settings/settings';
import type { Ticket, WorkItem } from '@volant/domain/model';
import { repoOf } from '@volant/domain/git/repo';
import { renderTaskPrompt } from '@volant/domain/settings/template';
import { preference, templateValues } from '@volant/domain/transitions/sessionStart';
import { handleWorkItemRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';

export interface StartDraftDeps {
  config(): { settings: Settings; playbooks: ReadonlyMap<string, Playbook> };
  workItem(id: number): WorkItem | null;
  ticket(id: number): Ticket | null;
  /** The context of the work item's latest triage that chose a playbook; '' for none. */
  triageContext(workItemId: number): string;
  /** The report command a session's prompt names. */
  report(): string;
}

/**
 * The start draft of a work item: for Start, or Change start… with its pending choices, with `asked`'s prompt (triage's for null), and for New
 * session in this work item…, whose chip shows what its playbook's Run as or its own choice gives; why not, else.
 */
export function startDraft(deps: StartDraftDeps, workItemId: number, asked: string | null): StartDraft | { refused: string } {
  const item = deps.workItem(workItemId);
  const ticket = item === null ? null : deps.ticket(item.ticketId);

  if (item === null || ticket === null) {
    return { refused: 'The work item is gone.' };
  }

  const { settings, playbooks } = deps.config();
  const fallback = settings.models.default.harness;
  const pending = { mode: item.mode ?? null, startChoice: item.startChoice ?? null, guidance: item.guidance };
  const runAs = (name: string) => {
    const playbook = taskPlaybook(playbooks, name);

    return preference(playbook?.model, playbook?.effort, playbook?.speed, playbook?.harness ?? fallback);
  };

  if (item.playbook === null) {
    return { playbook: null, playbooks: [], own: preference(item.model, item.effort, item.speed, item.harness ?? fallback), ...pending, prompt: null };
  }

  const choices = playbookChoices(item.playbook, ticket.source, ticket.project, playbooks);
  const names = choices.length === 0 ? [item.playbook] : choices;
  const name = asked ?? item.playbook;
  const playbook = names.includes(name) ? taskPlaybook(playbooks, name) : null;

  // A playbook settings moved to another project renders no prompt, and the draft offers the ticket's project's playbooks in its place.
  if (playbook === null && asked === null && choices.length > 0) {
    return { playbook: item.playbook, playbooks: names.map((one) => ({ name: one, runAs: runAs(one) })), own: null, ...pending, prompt: null };
  }

  if (playbook === null) {
    return { refused: `${name} is not a playbook this work item can run.` };
  }

  // A started work item's draft is New session in this work item…'s, which needs no prompt, so a template that does not fill refuses nothing.
  if (item.status !== 'unstarted' && item.status !== 'queued') {
    return { playbook: item.playbook, playbooks: names.map((one) => ({ name: one, runAs: runAs(one) })), own: null, ...pending, prompt: null };
  }

  // A queued start's edited prompt runs in place of its playbook's template while the playbook stays (startsStore.ts).
  if (item.startPrompt != null && name === item.playbook) {
    return { playbook: item.playbook, playbooks: names.map((one) => ({ name: one, runAs: runAs(one) })), own: null, ...pending, prompt: item.startPrompt };
  }

  const rendered = renderTaskPrompt(playbook.template, templateValues(ticket, repoOf(settings, ticket), deps.triageContext(item.id), deps.report()));

  if ('error' in rendered) {
    return { refused: `Playbook ${playbook.name}: ${rendered.error}` };
  }

  return { playbook: item.playbook, playbooks: names.map((one) => ({ name: one, runAs: runAs(one) })), own: null, ...pending, prompt: rendered.text };
}

export function startDraftRoutes(deps: StartDraftDeps): RouteHandler[] {
  return [
    handleWorkItemRoute(START_DRAFT, async ({ playbook }, { workItemId }) => {
      const draft = startDraft(deps, workItemId, playbook);

      return 'refused' in draft ? { status: 409, body: { error: draft.refused } } : { status: 200, body: { ...draft, files: true as const } };
    }),
  ];
}
