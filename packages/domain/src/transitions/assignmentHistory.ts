import { adhocIdentity } from '../sources/builtInSources.js';
import type { ModelPreference } from '@volant/shared/models';
import type { HistoryLine } from './historyLine.js';
import { choiceWords } from './commandHistory.js';

// The facts the assignment transitions (`assignment.ts`) and a session's claim report record, and their History entries, kept
// apart from the transitions so History's formatters import no settings or flow code.

/** What an assignment transition records in History. */
export type AssignmentFact =
  /** `playbook`: the operator's choice in place of triage's; `guidance`: the operator's guidance; `prompt`: the prompt sent with the start, absent for none; `choice`: the harness and model chosen, absent or null for none. */
  | { type: 'picked'; playbook: string | null; guidance: string | null; prompt?: string; choice?: ModelPreference | null }
  | { type: 'pool-retriaged' }
  /** The operator started the ticket here from a page, as another environment's ticket (docs/multi-environment.md § Starting a ticket in another environment). */
  | { type: 'started-here'; playbook: string | null; guidance: string | null; choice?: ModelPreference | null }
  /** Claims the poll released. */
  | { type: 'claim-released'; released: { ticketId: number; reason: 'unassigned' | 'reassigned' }[] }
  /** A session reported that it claims the ticket's assignment, or released it. */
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
      const text = `You picked it from the pool${fact.playbook === null ? '' : ` as ${fact.playbook}`}${choiceWords(fact.choice)}`;

      const joint = fact.choice == null ? ' ' : ', ';

      return fact.guidance !== null
        ? { category: 'you', icon: 'pin', text: `${text}${joint}with guidance`, detail: fact.guidance, tone: 'accent' }
        : fact.prompt !== undefined
          ? { category: 'you', icon: 'pin', text: `${text}${joint}with this prompt`, detail: fact.prompt, tone: 'accent' }
          : { category: 'you', icon: 'pin', text, tone: 'accent' };
    }
    case 'started-here': {
      const text = `You started it in this environment${fact.playbook === null ? ', after triage' : ` as ${fact.playbook}`}${choiceWords(fact.choice)}; its managing environment is told`;
      return fact.guidance === null ? { category: 'you', icon: 'play', text, tone: 'accent' } : { category: 'you', icon: 'play', text: `${text}, with guidance`, detail: fact.guidance, tone: 'accent' };
    }
    case 'pool-retriaged':
      return { category: 'you', icon: 'filter', text: 'You asked to triage the pool ticket again', tone: 'accent' };
    case 'claim-released': {
      const release = fact.released.find((entry) => entry.ticketId === ticketId);

      return release === undefined
        ? null
        : { category: 'ticket', icon: 'issues', text: release.reason === 'unassigned' ? 'Claim released: unassigned' : 'Claim released: assigned again', says: ['claimKey'] };
    }
    case 'claim-reported':
      return { category: 'report', icon: 'issues', text: fact.release ? 'Released the claim' : 'Claimed the assignment' };
    case 'environment-claimed':
      return fact.outcome === 'applied'
        ? { category: 'ticket', icon: 'issues', text: `Assignment claimed by environment ${fact.machine}`, says: ['claimKey'] }
        : fact.outcome === 'stale'
          ? { category: 'ticket', icon: 'issues', text: `Environment ${fact.machine} claimed an earlier assignment; nothing changed` }
          : { category: 'ticket', icon: 'issues', text: `Environment ${fact.machine} works on it too`, ...(fact.reason === null ? {} : { detail: fact.reason }) };
    // The ticket's own field changes are the move itself, so the entry lists none.
    case 'ticket-reported': {
      const target = `${key({ source: fact.source, sourceKey: fact.sourceKey })}${fact.playbook ? ` as ${fact.playbook}` : ''}`;

      return {
        category: 'report',
        icon: 'issues',
        text: fact.from === null ? `Asked to move this work to ${target}` : `Moved this work from ${key(adhocIdentity(fact.from.sourceKey, fact.from.repoRoot))} to ${target}`,
        says: ['*'],
      };
    }
  }
}
