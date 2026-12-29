import { t } from '@volant/shared/language/serverTexts';
import type { HarnessStatus } from '@volant/shared/harnessStatus';
import type { Detection, ProgramFound } from '../contract/harness.js';

/** What the last detection of a harness found on this computer, and when. */
export type DetectionResult =
  | { at: number; found: ProgramFound; detection: Detection }
  /** `path`: the override tried, which only this computer's page shows; `missing` names no path. */
  | { at: number; missing: string; path?: string }
  /** `path`: the program found that cannot run or did not answer, or null for none; `error` names no path. */
  | { at: number; error: string; path: string | null };

/**
 * Orders two dotted versions by their numbers, so `0.170.0` is older than `0.177.1`; -1, 0 or 1. Missing parts count as 0, and a prerelease
 * (`0.177.1-alpha.2`) is older than its release.
 */
export function compareVersions(a: string, b: string): number {
  const [aRelease = '', aPre] = a.split('-', 2);
  const [bRelease = '', bPre] = b.split('-', 2);
  const parts = (version: string) => (version.match(/\d+/g) ?? []).map(Number);
  const left = parts(aRelease);
  const right = parts(bRelease);

  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);

    if (difference !== 0) return difference < 0 ? -1 : 1;
  }

  if (aPre !== undefined && bPre === undefined) return -1;

  return aPre === undefined && bPre !== undefined ? 1 : 0;
}

/** A harness's status from its switch and its last detection: Off wins; no result is Checking. */
export function harnessStatus(enabled: boolean, result: DetectionResult | null, minVersion: string | undefined): HarnessStatus {
  if (!enabled) return 'off';
  if (result === null) return 'checking';
  if ('missing' in result) return 'not-found';
  if ('error' in result) return 'error';

  const { version, signedIn } = result.detection;

  if (version !== null && minVersion !== undefined && compareVersions(version, minVersion) < 0) return 'outdated';

  return signedIn === false ? 'signed-out' : 'ready';
}

/** Why work in a harness of this status waits or is refused, naming the harness; null when it is Ready. */
export function statusReason(label: string, status: HarnessStatus, result: DetectionResult | null, minVersion: string | undefined): string | null {
  switch (status) {
    case 'ready':
      return null;
    case 'checking':
      return t('harness.status.checking.note', { harness: label });
    case 'off':
      return t('harness.status.off.note', { harness: label });
    case 'not-found':
      return t('session.harness.notInstalled.error', { harness: label });
    case 'signed-out':
      return t('session.harness.signedOut.note', { harness: label });
    case 'outdated':
      return t('harness.status.old.note', { harness: label, version: (result !== null && 'detection' in result ? result.detection.version : null) ?? '', least: minVersion ?? '' });
    case 'error':
      return result !== null && 'error' in result ? result.error : t('harness.status.noAnswer.note', { harness: label });
  }
}

/**
 * How a start asks for a harness: `manual` from a form the operator sends, which takes a signed-out or still-checking harness; `continue`,
 * which stops a working session, and `unattended`, which no one watches, take only a Ready one.
 */
export type StartKind = 'manual' | 'continue' | 'unattended';

/** Whether a start of this kind may run in a harness of this status. */
export function startAllowed(status: HarnessStatus, kind: StartKind): boolean {
  return status === 'ready' || (kind === 'manual' && (status === 'signed-out' || status === 'checking'));
}
