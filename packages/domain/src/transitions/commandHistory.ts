import type { ModelPreference } from '@volant/shared/models';
import { modelName } from '@volant/shared/models';
import type { SessionMode } from '@volant/shared/sessionMode';
import type { HistoryLine } from './historyLine.js';
import { aboutTokens } from '../conversation/handoff.js';

// The facts the operator's commands that the flow still handles record, and their History entries, kept apart from the flow so History's
// formatters import no settings or flow code.

/** What an operator command records in History. */
export type CommandFact =
  /**
   * `playbook`: the operator's choice in place of triage's; `guidance` and `prompt`: what the operator added or edited; `choice`: the harness
   * and model chosen for the task session, absent or null for the playbook's.
   */
  | { type: 'started'; playbook: string | null; guidance: string | null; prompt: string | null; choice?: ModelPreference | null }
  /** Change start… on a queued work item: each choice it changed, left out when it stayed; null clears it. */
  | { type: 'start-changed'; playbook?: string | null; guidance?: string | null; choice?: ModelPreference | null; mode?: SessionMode | null }
  | { type: 'retried' }
  | { type: 'marked-done' }
  | { type: 'reopened' }
  | { type: 'stop-asked' }
  | { type: 'deleted' }
  | { type: 'adhoc-created' }
  /** Recorded only by earlier versions, which could run a schedule on request. */
  | { type: 'schedule-run' }
  /** A refused New session in this work item…; an accepted one is worded by the session it started. */
  | { type: 'item-session-asked' }
  /** New session in this work item… that stops the ticket's sessions in a turn first; the new session is worded by its start. */
  | { type: 'item-session-stopping' }
  /** A handoff to another harness: the session it started, in `harness` (its label) with `model`, carrying `messages` of about `tokens`. */
  | { type: 'continued'; harness: string; model: string; messages: number; tokens: number }
  /** A reply in an earlier session, `session` (its short ID), which made it the work item's session in place of `previous`. */
  | { type: 'session-picked'; session: string; previous: string };

/** A start's model choice as History words it after the playbook, such as ", in codex with gpt-9 · high"; empty for none. */
export function choiceWords(choice: ModelPreference | null | undefined): string {
  if (choice == null) {
    return '';
  }

  const model = choice.model === undefined ? null : 'follow' in choice.model ? `the newest ${choice.model.follow}` : modelName(choice.model.id);
  const levels = [model, choice.effort ?? null, choice.speed ?? null].filter((one) => one !== null).join(' · ');
  const words = [choice.harness === undefined ? null : `in ${choice.harness}`, levels === '' ? null : `with ${levels}`, choice.permission === undefined ? null : `using ${choice.permission.mode} permissions`].filter((one) => one !== null).join(' ');

  return words === '' ? '' : `, ${words}`;
}

/** A command fact's History entry. */
export function commandLine(fact: CommandFact): HistoryLine {
  const you = { category: 'you', tone: 'accent' } as const;

  switch (fact.type) {
    case 'started': {
      const text = `You started it${fact.playbook === null ? '' : ` as ${fact.playbook}`}${choiceWords(fact.choice)}`;
      const joint = fact.choice == null ? ' ' : ', ';

      return fact.guidance !== null
        ? { ...you, icon: 'play', text: `${text}${joint}with guidance`, detail: fact.guidance }
        : fact.prompt !== null
          ? { ...you, icon: 'play', text: `${text}${joint}with an edited prompt`, detail: fact.prompt }
          : { ...you, icon: 'play', text };
    }
    case 'start-changed': {
      const parts = [
        fact.playbook == null ? null : `as ${fact.playbook}`,
        fact.choice === undefined ? null : fact.choice === null ? "with the playbook's model" : choiceWords(fact.choice).slice(2),
        fact.mode === undefined ? null : fact.mode === null ? "in its harness's mode" : `in ${fact.mode} mode`,
        fact.guidance === undefined ? null : fact.guidance === null ? 'without guidance' : 'with guidance',
      ].filter((one) => one !== null);

      return { ...you, icon: 'edit', text: `You changed how it starts: ${parts.join(', ')}`, ...(fact.guidance == null ? {} : { detail: fact.guidance }) };
    }
    case 'retried':
      return { ...you, icon: 'refresh', text: 'You retried it' };
    case 'marked-done':
      return { ...you, icon: 'pass', text: 'You marked it done' };
    case 'reopened':
      return { ...you, icon: 'issue-reopened', text: 'You reopened it' };
    case 'stop-asked':
      return { ...you, icon: 'debug-stop', text: 'You asked to stop the session' };
    case 'deleted':
      return { ...you, icon: 'trash', text: 'You deleted a work item' };
    case 'adhoc-created':
      return { ...you, icon: 'add', text: 'You created a new session' };
    case 'schedule-run':
      return { ...you, icon: 'play', text: 'You ran the schedule now' };
    case 'item-session-asked':
      return { ...you, icon: 'add', text: 'You asked for a new session in this work item' };
    case 'item-session-stopping':
      return { ...you, icon: 'debug-stop', text: 'You asked for a new session in this work item, stopping the sessions in a turn first' };
    case 'session-picked':
      return { ...you, icon: 'history', text: `You replied in session ${fact.session}; it is now the work item's session in place of ${fact.previous}` };
    case 'continued':
      return { ...you, icon: 'arrow-swap', text: `You continued it on ${fact.harness} (${modelName(fact.model)}), carrying ${fact.messages} ${fact.messages === 1 ? 'message' : 'messages'} (about ${aboutTokens(fact.tokens)} tokens)` };
  }
}
