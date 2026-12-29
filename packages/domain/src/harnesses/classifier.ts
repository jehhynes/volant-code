import { t } from '@volant/shared/language/serverTexts';
import { IMMEDIACIES, SEVERITIES } from '../model.js';
import type { Immediacy, Severity, Harness } from '../model.js';
import type { ClassifyResult, HarnessDeclarations } from '../contract/harness.js';
import type { TriageChoice } from '../transitions/triage.js';
import type { Settings } from '../settings/settings.js';
import { modelRefOf } from '@volant/shared/models';
import type { ModelPreference } from '@volant/shared/models';

/**
 * The harness triage runs in, `triage.harness` else `models.default.harness`, and its own choice there: its model and effort as set, each unset
 * one taking the harness's in Settings. A plain model ID set without a harness is dropped when another registered harness owns it, so the
 * harness's own model in Settings runs; `dropped` names it.
 */
export function triageChoice(settings: Pick<Settings, 'triage' | 'models'>, harnesses: HarnessDeclarations): { harness: Harness; preference: ModelPreference; dropped: string | null } {
  const harness = settings.triage.harness || settings.models.default.harness;
  const model = modelRefOf(settings.triage.model);
  const id = model !== undefined && 'id' in model ? model.id : null;
  const dropped = settings.triage.harness === '' && id !== null && harnesses.some(([other, declared]) => other !== harness && declared.ownsModel(id)) ? id : null;
  const effort = settings.triage.effort.trim();

  return { harness, preference: { ...(model === undefined || dropped !== null ? {} : { model }), ...(effort === '' ? {} : { effort }) }, dropped };
}

/** The classifier's system prompt: the rendered triage playbook, how to choose the focus when the context tags anchors, then where the ticket is. */
export function classifierPrompt(systemPrompt: string, focus: boolean): string {
  return [
    systemPrompt.trimEnd(),
    ...(focus
      ? [
          '',
          'Set focus to the bracketed id, such as c3, of the page or comment the operator should read first to do the chosen playbook\'s work; when several comments ask for that work, choose the earliest. A playbook marked (page: ...) is done on that page, so choose a comment on it, or the page itself.',
        ]
      : []),
    '',
    'The ticket follows as the user message.',
  ].join('\n');
}

/** The triage answer's schema: `focusIds` are the anchor ids the context tags; without `rates`, it has no immediacy or severity. */
export function classifierSchema(input: { choices: readonly TriageChoice[]; focusIds: string[]; rates: boolean }) {
  return {
    type: 'object',
    properties: {
      playbook: { type: 'string', enum: input.choices.map((choice) => choice.name) },
      ...(input.focusIds.length === 0 ? {} : { focus: { type: 'string', enum: input.focusIds } }),
      ...(input.rates ? { immediacy: { type: 'string', enum: IMMEDIACIES }, severity: { type: 'string', enum: SEVERITIES } } : {}),
    },
    required: ['playbook'],
    additionalProperties: false,
  };
}

export function validateClassification(value: unknown, choices: TriageChoice[], rates: boolean, focusIds: string[], harness: string): ClassifyResult {
  const { playbook, immediacy, severity, focus } = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};

  if (typeof playbook !== 'string') {
    return { error: t('harness.triage.noPlaybook.error', { harness }) };
  }

  if (!choices.some((choice) => choice.name === playbook)) {
    return { error: t('work.triage.unknownPlaybook.error', { playbook }) };
  }

  return {
    playbook,
    immediacy: rates && (IMMEDIACIES as readonly unknown[]).includes(immediacy) ? (immediacy as Immediacy) : null,
    severity: rates && (SEVERITIES as readonly unknown[]).includes(severity) ? (severity as Severity) : null,
    focus: typeof focus === 'string' && focusIds.includes(focus) ? focus : null,
  };
}
