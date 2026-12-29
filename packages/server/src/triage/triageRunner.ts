import { t } from '@volant/shared/language/serverTexts';
import type { FlowAction, FlowEvent } from '../flow/flow.js';
import type { ActedOn } from '@volant/domain/transitions/triage';
import type { HarnessDetection } from '../harnesses/detection.js';
import type { LogLevel } from '@volant/domain/contract/log';
import type { HarnessDeclaration, HarnessKind } from '@volant/domain/contract/harness';
import type { Settings } from '@volant/domain/settings/settings';
import type { Registry } from '@volant/shared/registry';
import { nothingNew } from '@volant/domain/transitions/triage';
import { harnessValues } from '@volant/domain/harnesses/harness';
import { classifierPrompt, classifierSchema, triageChoice, validateClassification } from '@volant/domain/harnesses/classifier';
import { resolveChoice } from '@volant/domain/harnesses/models';
import { modelLayers } from '@volant/domain/transitions/sessionStart';
import type { SourcesService } from '../sources/service.js';

/** What running a triage reaches. */
export interface TriageRunnerDeps {
  sources: Pick<SourcesService, 'source'>;
  harnesses: Pick<Registry<HarnessDeclaration & Pick<HarnessKind, 'oneShot'>>, 'get' | 'all'>;
  settings(): Pick<Settings, 'models' | 'harnesses' | 'triage'>;
  /** Each harness's status: triage, which no one watches, runs only in a Ready harness, after one still Checking gets its result. */
  detection: Pick<HarnessDetection, 'settled' | 'status' | 'reason' | 'modelList'>;
  /** The folder the classifier runs in. */
  cwd: string;
  send(event: FlowEvent): void;
  /** Whether the server stopped, so an interrupted triage is left to run again at the next start. */
  stopped(): boolean;
  now(): number;
  log(line: string, level?: LogLevel): void;
}

/** How long triage waits for its harness, still Checking, to get its first result. */
const SETTLE_MS = 15_000;

/** Runs a triage action: reads the ticket's context from its source and has the configured harness classify it. */
export class TriageRunner {
  /** Triage model mismatches already logged since this server started. */
  private readonly warned = new Set<string>();

  constructor(private readonly deps: TriageRunnerDeps) {}

  async run(action: Extract<FlowAction, { type: 'triage' }>): Promise<void> {
    const { deps } = this;
    // One settings read for the harness and the model, so an edit while the triage runs cannot mix them.
    const { harness, preference, dropped } = triageChoice(deps.settings(), deps.harnesses.all());
    const source = deps.sources.source(action.ticket.source);

    if (source === undefined) {
      deps.send({ type: 'triage-failed', triageId: action.triageId, error: t('harness.triage.sourceOff.error', { source: action.ticket.source }), context: null });
      return;
    }

    // The triage timeout covers the context read as well as the classifier.
    const limitMs = action.timeoutSeconds * 1000;
    const startedAt = deps.now();
    const context = await withDeadline(
      () => source.context(action.ticket),
      limitMs,
      { error: t('harness.triage.sourceSlow.error', { source: action.ticket.source, ticket: action.ticket.ref, seconds: String(action.timeoutSeconds) }) },
      (error) => ({ error: t('harness.triage.readFailed.error', { ticket: action.ticket.ref, why: messageOf(error) }) }),
    );

    // A triage the server's stop interrupted is not a failure: it runs again when the server starts.
    if (deps.stopped()) {
      return;
    }

    if ('error' in context) {
      deps.send({ type: 'triage-failed', triageId: action.triageId, error: context.error, context: null });
      return;
    }

    if (context.warning !== undefined) {
      deps.log(`triage context for ${action.ticket.ref}: ${context.warning}`, 'warn');
    }

    const stale = nothingNew(action.actedOn, context.activityAt);
    const text = triageText(context.context, deps.now(), action.actedOn, stale);
    if (dropped !== null && !this.warned.has(`${harness} ${dropped}`)) {
      // Once per server start: the setting does not change between triages.
      this.warned.add(`${harness} ${dropped}`);
      const label = deps.harnesses.get(harness)?.label ?? harness;
      deps.log(`triage: the model ${dropped} is not a ${label} model, so triage uses ${label}'s model in Settings › Models and harnesses. Change Settings › Triage › Model and harness.`, 'warn');
    }
    const kind = deps.harnesses.get(harness);
    const readMs = limitMs - (deps.now() - startedAt);

    // The wait for a harness still Checking counts against the triage's time, so the clock and the server's stop are read again after it.
    if (kind !== undefined && readMs > 0) {
      await deps.detection.settled(harness, Math.min(SETTLE_MS, readMs));

      if (deps.stopped()) {
        return;
      }
    }

    const leftMs = limitMs - (deps.now() - startedAt);
    // Resolved once detection settled, against the list it read; each part triage leaves unset takes the harness's in Settings, read now, since
    // the settle may have filled in its model (seedModel).
    const choice = resolveChoice(harness, [preference, ...modelLayers(deps.settings(), null, 'task', harness, kind?.settings)], deps.detection.modelList(harness));
    const runs = 'error' in choice ? null : choice;
    const focusIds = (context.anchors ?? []).map((anchor) => anchor.id);
    const input = {
      systemPrompt: classifierPrompt(action.systemPrompt, focusIds.length > 0),
      message: text,
      schema: classifierSchema({ choices: action.choices, focusIds, rates: action.rates }),
      model: runs?.launched ?? null,
      effort: runs?.effort ?? null,
      timeoutSeconds: Math.ceil(leftMs / 1000),
      cwd: deps.cwd,
      task: 'triage',
    };
    const unready = kind === undefined || deps.detection.status(harness) === 'ready' ? null : deps.detection.reason(harness);
    const refusal = unready ?? ('error' in choice ? choice.error : null);
    const classified = readMs <= 0
      ? Promise.resolve({ error: t('harness.triage.noTimeLeft.error', { seconds: String(action.timeoutSeconds), ticket: action.ticket.ref }) })
      : kind === undefined
        ? Promise.resolve({ error: t('harness.triage.needsHarness.error', { harness, setting: deps.settings().triage.harness === '' ? t('harness.triage.defaultSetting.note') : t('harness.triage.setting.note') }) })
        : kind.oneShot === undefined
          ? Promise.resolve({ error: t('harness.triage.cannotRunChange.error', { why: kind.noTriage?.() ?? t('harness.triage.none.error', { harness: kind.label }) }) })
          : refusal !== null
            ? Promise.resolve({ error: t('harness.triage.cannotRun.error', { why: refusal }) })
            : leftMs <= 0
              ? Promise.resolve({ error: t('harness.triage.slow.error', { seconds: String(action.timeoutSeconds) }) })
              : kind.oneShot(input, harnessValues(deps.settings().harnesses, harness)).then((answer) => ('error' in answer ? answer : validateClassification(answer.value, action.choices, action.rates, focusIds, kind.label)));
    const result = await classified.catch((error: unknown) => ({ error: t('harness.triage.failed.error', { why: messageOf(error) }) }));

    deps.send(
      'error' in result
        ? { type: 'triage-failed', triageId: action.triageId, error: result.error, context: text }
        : {
            type: 'triage-succeeded',
            triageId: action.triageId,
            context: text,
            playbook: result.playbook,
            immediacy: result.immediacy,
            severity: result.severity,
            model: input.model,
            links: context.links ?? [],
            focus: result.focus,
            anchors: context.anchors ?? [],
            stale,
          },
    );
  }
}

/** What `work` resolves, `failed` of what it throws, or `late` once `ms` pass first; the work itself goes on, and its late result is dropped. */
function withDeadline<T, L>(work: () => Promise<T>, ms: number, late: L, failed: (error: unknown) => L): Promise<T | L> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(late), ms).unref();
    const settle = (value: T | L) => {
      clearTimeout(timer);
      resolve(value);
    };

    try {
      work().then(settle, (error: unknown) => settle(failed(error)));
    } catch (error) {
      settle(failed(error));
    }
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The source's triage context led by the current UTC time, in the form sources use, so triage can judge how recent each event is, then by
 * the earlier work item's handling, saying when `stale` that nothing is newer.
 */
export function triageText(context: string, now: number, actedOn: ActedOn | null = null, stale = false): string {
  const earlier = actedOn === null ? '' : `Earlier work: ${actedOn.playbook === null ? 'a work item' : `a ${actedOn.playbook} work item`} for this ticket handled the activity up to ${utc(actedOn.at)} UTC, so that activity is background.`;
  const note = earlier === '' ? '' : `${earlier}${stale ? ' Nothing from anyone else in the activity below is newer, so nothing new asks for an action.' : ''}\n\n`;

  return `Current time: ${utc(now)} UTC\n\n${note}${context}`;
}

function utc(time: number): string {
  return new Date(time).toISOString().slice(0, 16).replace('T', ' ');
}
