import { adhocIdentity } from '../sources/builtInSources.js';
import type { ModelPreference } from '@volant/shared/models';
import type { HistoryLine } from './historyLine.js';
import { choiceWords } from './commandHistory.js';
import { english } from '@volant/shared/language/texts';

// The facts the assignment transitions (`assignment.ts`) record, and their History entries, kept apart from
// the transitions so History's formatters import no settings or flow code.

/** What an assignment transition records in History. */
export type AssignmentFact =
  /** `playbook`: the operator's choice in place of triage's; `guidance`: the operator's guidance; `prompt`: the prompt sent with the start, absent for none; `choice`: the harness and model chosen, absent or null for none. */
  | { type: 'picked'; playbook: string | null; guidance: string | null; prompt?: string; choice?: ModelPreference | null }
  | { type: 'pool-retriaged' }
  /** The operator started the ticket here from a page, as another environment's ticket (docs/multi-environment.md § Starting a ticket in another environment). */
  | { type: 'started-here'; playbook: string | null; guidance: string | null; choice?: ModelPreference | null }
  /** Claims the poll released. */
  | { type: 'claim-released'; released: { ticketId: number; reason: 'unassigned' | 'reassigned' }[] }
  /** A claim report an earlier server took: a session claimed the ticket's assignment, or released it. */
  | { type: 'claim-reported'; release: boolean }
  /** Another environment's notice claimed the ticket's assignment (docs/multi-environment.md § The link between servers), and what it did. */
  | { type: 'environment-claimed'; machine: string; outcome: 'applied' | 'refused' | 'stale'; reason: string | null }
  /**
   * A ticket report an earlier server took: the source's ticket and the playbook it names; `from`: the ad-hoc ticket the
   * work moved from, null for a report that moved nothing, such as a retry after a lost reply.
   */
  | { type: 'ticket-reported'; source: string; sourceKey: string; playbook: string | null; from: { sourceKey: string; repoRoot: string } | null };

/** A ticket as History names it: its source and key, or an ad-hoc ticket's folder and key. */
export type TicketKey = (ticket: { source: string; sourceKey: string; repoRoot?: string }) => string;

/** An assignment fact's History entry on the ticket `ticketId`, or null when the fact does not name it; `key` names a ticket. */
export function assignmentLine(fact: AssignmentFact, ticketId: number, key: TicketKey): HistoryLine | null {
  switch (fact.type) {
    case 'picked': {
      const text = `${fact.playbook === null ? english.t('history.youPicked.event') : english.t('history.youPickedAs.event', { playbook: fact.playbook })}${choiceWords(fact.choice)}`;

      const joint = fact.choice == null ? ' ' : ', ';

      return fact.guidance !== null
        ? { category: 'you', icon: 'pin', text: `${text}${joint}${english.t('history.withGuidance.event')}`, detail: fact.guidance, tone: 'accent' }
        : fact.prompt !== undefined
          ? { category: 'you', icon: 'pin', text: `${text}${joint}${english.t('history.withPrompt.event')}`, detail: fact.prompt, tone: 'accent' }
          : { category: 'you', icon: 'pin', text, tone: 'accent' };
    }
    case 'started-here': {
      const text = fact.playbook === null
        ? english.t('history.youStartedHere.event', { choice: choiceWords(fact.choice) })
        : english.t('history.youStartedHereAs.event', { playbook: fact.playbook, choice: choiceWords(fact.choice) });
      return fact.guidance === null ? { category: 'you', icon: 'play', text, tone: 'accent' } : { category: 'you', icon: 'play', text: `${text}, ${english.t('history.withGuidance.event')}`, detail: fact.guidance, tone: 'accent' };
    }
    case 'pool-retriaged':
      return { category: 'you', icon: 'filter', text: english.t('history.youRetriaged.event'), tone: 'accent' };
    case 'claim-released': {
      const release = fact.released.find((entry) => entry.ticketId === ticketId);

      return release === undefined
        ? null
        : { category: 'ticket', icon: 'issues', text: release.reason === 'unassigned' ? english.t('history.claimReleasedUnassigned.event') : english.t('history.claimReleasedReassigned.event'), says: ['claimKey'] };
    }
    case 'claim-reported':
      return { category: 'report', icon: 'issues', text: fact.release ? english.t('history.reportedRelease.event') : english.t('history.reportedClaim.event') };
    case 'environment-claimed':
      return fact.outcome === 'applied'
        ? { category: 'ticket', icon: 'issues', text: english.t('history.claimedByEnvironment.event', { environment: fact.machine }), says: ['claimKey'] }
        : fact.outcome === 'stale'
          ? { category: 'ticket', icon: 'issues', text: english.t('history.claimStale.event', { environment: fact.machine }) }
          : { category: 'ticket', icon: 'issues', text: english.t('history.claimRefused.event', { environment: fact.machine }), ...(fact.reason === null ? {} : { detail: fact.reason }) };
    // The ticket's own field changes are the move itself, so the entry lists none.
    case 'ticket-reported': {
      const ticket = key({ source: fact.source, sourceKey: fact.sourceKey });
      const target = fact.playbook ? english.t('history.moveTarget.event', { ticket, playbook: fact.playbook }) : ticket;

      return {
        category: 'report',
        icon: 'issues',
        text: fact.from === null ? english.t('history.askedToMove.event', { target }) : english.t('history.movedWork.event', { from: key(adhocIdentity(fact.from.sourceKey, fact.from.repoRoot)), target }),
        says: ['*'],
      };
    }
  }
}
