import { describe, expect, it } from 'vitest';
import type { HarnessStatus } from '@volant/shared/harnessStatus';
import type { Detection, ProgramFound } from '../../contract/harness.js';
import { queueWaits } from '../../transitions/starts.js';
import type { QueuedItem } from '../../transitions/starts.js';
import { compareVersions, harnessStatus, startAllowed, statusReason } from '../detection.js';
import type { DetectionResult, StartKind } from '../detection.js';

const PATH = '/opt/acme/bin/acme';
const found: ProgramFound = { found: 'path', path: PATH, launch: { file: PATH, args: [], program: PATH } };
const detected = (detection: Partial<Detection>): DetectionResult => ({ at: 1, found, detection: { version: '2.0.0', signedIn: true, ...detection } });
const missing: DetectionResult = { at: 1, missing: 'Acme is not on the PATH.', path: PATH };
const failed: DetectionResult = { at: 1, error: 'Acme did not answer --version.', path: PATH };

describe('compareVersions', () => {
  it('orders versions by their numbers', () => {
    expect(compareVersions('0.170.0', '0.177.1')).toBe(-1);
    expect(compareVersions('0.177.10', '0.177.9')).toBe(1);
    expect(compareVersions('2.1.346', '2.1.346')).toBe(0);
  });

  it('counts missing parts as 0', () => {
    expect(compareVersions('2.1', '2.1.0')).toBe(0);
    expect(compareVersions('2.1', '2.1.1')).toBe(-1);
  });

  it('orders a prerelease before its release', () => {
    expect(compareVersions('0.177.1-alpha.2', '0.177.1')).toBe(-1);
    expect(compareVersions('0.177.1', '0.177.1-alpha.2')).toBe(1);
    expect(compareVersions('0.177.2-alpha.1', '0.177.1')).toBe(1);
  });
});

describe('harnessStatus', () => {
  it('is off when switched off, whatever detection found', () => {
    for (const result of [null, missing, failed, detected({}), detected({ signedIn: false })]) expect(harnessStatus(false, result, '1.0.0')).toBe('off');
  });

  it('is checking with no result', () => {
    expect(harnessStatus(true, null, '1.0.0')).toBe('checking');
  });

  it('is not-found or error from a failed lookup', () => {
    expect(harnessStatus(true, missing, '1.0.0')).toBe('not-found');
    expect(harnessStatus(true, failed, '1.0.0')).toBe('error');
  });

  it('is outdated below the oldest supported version, even when signed out', () => {
    expect(harnessStatus(true, detected({ version: '1.9.9' }), '2.0.0')).toBe('outdated');
    expect(harnessStatus(true, detected({ version: '1.9.9', signedIn: false }), '2.0.0')).toBe('outdated');
    expect(harnessStatus(true, detected({ version: '2.0.0' }), '2.0.0')).toBe('ready');
  });

  it('is signed-out when its program says so, and ready when it cannot tell', () => {
    expect(harnessStatus(true, detected({ signedIn: false }), '1.0.0')).toBe('signed-out');
    expect(harnessStatus(true, detected({ signedIn: null }), '1.0.0')).toBe('ready');
    expect(harnessStatus(true, detected({ signedIn: true }), undefined)).toBe('ready');
  });
});

describe('statusReason', () => {
  const cases: [HarnessStatus, DetectionResult | null][] = [
    ['checking', null],
    ['off', detected({})],
    ['not-found', missing],
    ['signed-out', detected({ signedIn: false })],
    ['outdated', detected({ version: '1.9.9' })],
  ];

  it('is null when ready', () => {
    expect(statusReason('Acme', 'ready', detected({}), '1.0.0')).toBeNull();
  });

  it.each(cases)('names the harness and no path when %s', (status, result) => {
    const reason = statusReason('Acme', status, result, '2.0.0');

    expect(reason).toContain('Acme');
    expect(reason).not.toContain(PATH);
  });

  it('names both versions when outdated', () => {
    const reason = statusReason('Acme', 'outdated', detected({ version: '1.9.9' }), '2.0.0');

    expect(reason).toContain('1.9.9');
    expect(reason).toContain('2.0.0');
  });

  it("gives the lookup's or the program's error, which names no path", () => {
    expect(statusReason('Acme', 'error', failed, '1.0.0')).toBe('Acme did not answer --version.');
  });
});

describe('startAllowed', () => {
  const statuses: HarnessStatus[] = ['checking', 'ready', 'not-found', 'outdated', 'signed-out', 'off', 'error'];
  const allowed: Record<StartKind, HarnessStatus[]> = { manual: ['ready', 'signed-out', 'checking'], continue: ['ready'], unattended: ['ready'] };

  it.each(Object.entries(allowed) as [StartKind, HarnessStatus[]][])('lets a %s start run only in its statuses', (kind, expected) => {
    expect(statuses.filter((status) => startAllowed(status, kind)).sort()).toEqual([...expected].sort());
  });
});

describe('queueWaits with harness waits', () => {
  const item = (harness: string): QueuedItem => ({ id: 1, ticketId: 10, queuedAt: 100, playbook: null, ticket: { snoozed: false, blockers: [], claimKey: null }, harness, approved: false });
  const records = { concurrency: 2, playbooks: new Map(), live: [], harnessWaits: { acme: 'Acme is signed out.' } };

  it('waits on a harness that is not ready', () => {
    expect(queueWaits(records, item('acme'), 0)).toEqual([{ kind: 'harness', harness: 'acme', reason: 'Acme is signed out.' }]);
  });

  it('does not wait on another harness', () => {
    expect(queueWaits(records, item('beta'), 0)).toEqual([]);
  });
});
