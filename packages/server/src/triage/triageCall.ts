import { t } from '@volant/shared/language/serverTexts';
import type { HarnessDeclaration, HarnessKind, OneShotInput, OneShotResult } from '@volant/domain/contract/harness';
import type { Settings } from '@volant/domain/settings/settings';
import { triageChoice } from '@volant/domain/harnesses/classifier';
import { harnessValues } from '@volant/domain/harnesses/harness';
import { resolveChoice } from '@volant/domain/harnesses/models';
import { modelLayers } from '@volant/domain/transitions/sessionStart';
import type { Registry } from '@volant/shared/registry';
import type { HarnessDetection } from '../harnesses/detection.js';

export interface TriageCallDeps {
  settings(): Pick<Settings, 'models' | 'harnesses' | 'triage'>;
  harnesses: Pick<Registry<HarnessDeclaration & Pick<HarnessKind, 'oneShot'>>, 'get' | 'all'>;
  detection: Pick<HarnessDetection, 'status' | 'reason' | 'modelList'>;
  /** A folder with no project instructions. */
  cwd: string;
}

/**
 * A one-shot call with the caller's prompt on Settings › Triage's harness and model, resolved as triage resolves them: the model's name and
 * the answer, or why it cannot run, such as a harness that runs no one-shot call or one that is not Ready.
 */
export function triageCall(deps: TriageCallDeps, task: string, input: Pick<OneShotInput, 'systemPrompt' | 'message' | 'schema' | 'signal' | 'timeoutSeconds'>): { model: string; answer: Promise<OneShotResult> } | { error: string } {
  const settings = deps.settings();
  const { harness, preference } = triageChoice(settings, deps.harnesses.all());
  const kind = deps.harnesses.get(harness);
  const change = t('harness.triage.change.note');

  if (kind?.oneShot === undefined) {
    return { error: `${kind === undefined ? t('harness.notHarness.error', { harness }) : (kind.noTriage?.() ?? t('harness.triage.noOneShot.error', { harness: kind.label }))} ${change}` };
  }

  if (deps.detection.status(harness) !== 'ready') {
    return { error: deps.detection.reason(harness) ?? t('session.harness.notReady.error', { harness: kind.label }) };
  }

  const list = deps.detection.modelList(harness);
  const choice = resolveChoice(harness, [preference, ...modelLayers(settings, null, 'task', harness, kind.settings)], list);

  if ('error' in choice) {
    return choice;
  }

  const answer = kind.oneShot({ ...input, model: choice.launched, effort: choice.effort, cwd: deps.cwd, task }, harnessValues(settings.harnesses, harness));

  return { model: list?.models.find((one) => one.id === choice.launched)?.label ?? choice.launched, answer: answer.catch((error: unknown) => ({ error: t('harness.triage.taskFailed.error', { task, why: error instanceof Error ? error.message : String(error) }) })) };
}
