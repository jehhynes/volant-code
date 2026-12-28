import type { ModelPreference } from '@volant/shared/models';
import { modelName } from '@volant/shared/models';
import type { SessionMode } from '@volant/shared/sessionMode';
import type { HistoryLine } from './historyLine.js';
import { aboutTokens } from '../conversation/handoff.js';
import { english } from '@volant/shared/language/texts';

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

  const model = choice.model === undefined ? null : 'follow' in choice.model ? english.t('history.newestModel.label', { family: choice.model.follow }) : modelName(choice.model.id);
  const levels = [model, choice.effort ?? null, choice.speed ?? null].filter((one) => one !== null).join(' · ');
  const words = [choice.harness === undefined ? null : english.t('history.choiceHarness.event', { harness: choice.harness }), levels === '' ? null : english.t('history.choiceModel.event', { model: levels }), choice.permission === undefined ? null : english.t('history.choicePermissions.event', { mode: choice.permission.mode })].filter((one) => one !== null).join(' ');

  return words === '' ? '' : `, ${words}`;
}

/** A command fact's History entry. */
export function commandLine(fact: CommandFact): HistoryLine {
  const you = { category: 'you', tone: 'accent' } as const;

  switch (fact.type) {
    case 'started': {
      const text = `${fact.playbook === null ? english.t('history.youStarted.event') : english.t('history.youStartedAs.event', { playbook: fact.playbook })}${choiceWords(fact.choice)}`;
      const joint = fact.choice == null ? ' ' : ', ';

      return fact.guidance !== null
        ? { ...you, icon: 'play', text: `${text}${joint}${english.t('history.withGuidance.event')}`, detail: fact.guidance }
        : fact.prompt !== null
          ? { ...you, icon: 'play', text: `${text}${joint}${english.t('history.withPrompt.event')}`, detail: fact.prompt }
          : { ...you, icon: 'play', text };
    }
    case 'start-changed': {
      const parts = [
        fact.playbook == null ? null : english.t('history.changedPlaybook.event', { playbook: fact.playbook }),
        fact.choice === undefined ? null : fact.choice === null ? english.t('history.changedToPlaybookModel.event') : choiceWords(fact.choice).slice(2),
        fact.mode === undefined ? null : fact.mode === null ? english.t('history.changedToHarnessMode.event') : english.t('history.changedMode.event', { mode: fact.mode }),
        fact.guidance === undefined ? null : fact.guidance === null ? english.t('history.withoutGuidance.event') : english.t('history.withGuidance.event'),
      ].filter((one) => one !== null);

      return { ...you, icon: 'edit', text: english.t('history.youChangedStart.event', { changes: parts.join(', ') }), ...(fact.guidance == null ? {} : { detail: fact.guidance }) };
    }
    case 'retried':
      return { ...you, icon: 'refresh', text: english.t('history.youRetried.event') };
    case 'marked-done':
      return { ...you, icon: 'pass', text: english.t('history.youMarkedDone.event') };
    case 'reopened':
      return { ...you, icon: 'issue-reopened', text: english.t('history.youReopened.event') };
    case 'stop-asked':
      return { ...you, icon: 'debug-stop', text: english.t('history.youAskedToStop.event') };
    case 'deleted':
      return { ...you, icon: 'trash', text: english.t('history.youDeleted.event') };
    case 'adhoc-created':
      return { ...you, icon: 'add', text: english.t('history.youCreatedSession.event') };
    case 'schedule-run':
      return { ...you, icon: 'play', text: english.t('history.youRanSchedule.event') };
    case 'item-session-asked':
      return { ...you, icon: 'add', text: english.t('history.youAskedForSession.event') };
    case 'item-session-stopping':
      return { ...you, icon: 'debug-stop', text: english.t('history.youAskedForSessionStopping.event') };
    case 'session-picked':
      return { ...you, icon: 'history', text: english.t('history.youPickedSession.event', { session: fact.session, previous: fact.previous }) };
    case 'continued':
      return { ...you, icon: 'arrow-swap', text: english.t('history.youContinuedOn.event', { harness: fact.harness, model: modelName(fact.model), count: fact.messages, tokens: aboutTokens(fact.tokens) }) };
  }
}
