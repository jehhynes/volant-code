import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExecResult } from '@volant/domain/contract/harness';
import { tempHome } from '../../test/helpers.js';
import { readInstall, writeInstall } from '../installs.js';
import type { InstallRecord } from '../installs.js';
import { installedScanLine, modelName, SCAN_POLICY, scanDetails, scanLine, scanStanding, verifyScan } from '../scans.js';
import type { ScanPolicy } from '../scans.js';

const HERE = import.meta.dirname;
/** gh 2.100's `attestation verify --format json` answer for a public release's provenance, its bundle left out; scan records are made from it. */
const RECORDED = JSON.parse(readFileSync(join(HERE, 'fixtures', 'attestation-verify.json'), 'utf8'))[0];
/** gh 2.100's stderr where a record's source ref did not match. */
const REFUSED = readFileSync(join(HERE, 'fixtures', 'attestation-verify-failed.txt'), 'utf8');

const COMMIT = 'a1'.repeat(20);
const ZIP = 'b2'.repeat(32);
const RELEASE = { zip: '/staging/week-log-0.2.0.zip', repo: 'octo/volant-week-log', tag: 'v0.2.0', commit: COMMIT, sha256: ZIP };
const SIGNER = { v1: 'c3'.repeat(20), v2: 'd4'.repeat(20), old: 'e5'.repeat(20), unknown: 'f6'.repeat(20) };
const POLICY: ScanPolicy = {
  revision: 3,
  versions: [
    { version: '1.0.0', commit: SIGNER.old, status: 'withdrawn' },
    { version: '1.1.0', commit: SIGNER.v1, status: 'accepted' },
    { version: '1.2.0', commit: SIGNER.v2, status: 'accepted' },
  ],
};

const predicate = (fields: Record<string, unknown> = {}) => ({
  scanVersion: '1.1.0',
  route: 'anthropic',
  tag: 'v0.2.0',
  commit: COMMIT,
  zipSha256: ZIP,
  tools: { model: 'claude-opus-5-5', modelSource: 'provider-response', guarddog: '3.2.0', patterns: '1.0.0', node: 'v24.12.0' },
  files: { read: 14, notRead: [{ path: 'icon.png', type: 'png' }] },
  estTokens: 61000,
  chunks: 1,
  transportRetries: 0,
  hits: [
    { id: 'h1', tool: 'patterns', rule: 'network.fetch', file: 'index.mjs', line: 812, account: 'explained', reason: 'Calls the forum API named in the description' },
    { id: 'h2', tool: 'guarddog', rule: 'threat-runtime-obfuscation', file: 'index.mjs', line: 40, account: 'finding', reason: 'Decodes and runs a string' },
  ],
  findings: [{ file: 'index.mjs', line: 1204, kind: 'obfuscation', source: 'model', text: 'Builds a URL from character codes.' }],
  runAttempt: 1,
  ...fields,
});

/** A scan record in gh's shape: the recorded one with this workflow as signer at `signer`, verified at `at`, holding `body`. */
function record(signer: string, at: string, body: Record<string, unknown> = predicate(), predicateType = 'https://github.com/jehhynes/volant-code/blob/main/tools/plugin-scan/predicate-v1.md') {
  const result = structuredClone(RECORDED.verificationResult);
  const run = `https://github.com/octo/volant-week-log/actions/runs/${Date.parse(at) / 1000}/attempts/1`;

  Object.assign(result.signature.certificate, {
    buildSignerURI: 'https://github.com/jehhynes/volant-code/.github/workflows/plugin-scan.yml@refs/tags/plugin-scan/v1',
    buildSignerDigest: signer,
    sourceRepositoryURI: 'https://github.com/octo/volant-week-log',
    sourceRepositoryDigest: COMMIT,
    sourceRepositoryRef: 'refs/tags/v0.2.0',
    runInvocationURI: run,
  });
  result.verifiedTimestamps = [{ ...result.verifiedTimestamps[0], timestamp: at }];
  result.statement = { ...result.statement, subject: [{ name: 'week-log-0.2.0.zip', digest: { sha256: ZIP } }], predicateType, predicate: body };
  return { attestation: RECORDED.attestation, verificationResult: result };
}

/** A `gh` that answers `records` as JSON, or fails as given; and the arguments it ran with. */
function gh(answer: unknown[] | Partial<ExecResult>) {
  const calls: string[][] = [];
  const exec = async (file: string, args: string[]): Promise<ExecResult> => {
    calls.push([file, ...args]);
    return Array.isArray(answer) ? { code: 0, stdout: JSON.stringify(answer), stderr: '', missing: false, timedOut: false } : { code: 1, stdout: '', stderr: '', missing: false, timedOut: false, ...answer };
  };

  return { exec, calls };
}

describe('verifyScan', () => {
  it('runs one gh call bound to the scan workflow, the tag, its commit, the predicate type and hosted runners', async () => {
    const { exec, calls } = gh([record(SIGNER.v1, '2026-12-15T10:00:00Z')]);

    await verifyScan(exec, RELEASE, POLICY);
    expect(calls).toEqual([
      [
        'gh', 'attestation', 'verify', '/staging/week-log-0.2.0.zip', '--repo', 'octo/volant-week-log',
        '--signer-workflow', 'jehhynes/volant-code/.github/workflows/plugin-scan.yml', '--source-ref', 'refs/tags/v0.2.0', '--source-digest', COMMIT,
        '--predicate-type', 'https://github.com/jehhynes/volant-code/blob/main/tools/plugin-scan/predicate-v1.md', '--deny-self-hosted-runners', '--format', 'json',
      ],
    ]);
  });

  it('uses the accepted record verified last, whole, among withdrawn, unknown and mismatched ones', async () => {
    const { exec } = gh([
      record(SIGNER.v1, '2026-12-14T09:00:00Z'),
      record(SIGNER.v2, '2026-12-15T09:00:00Z', predicate({ scanVersion: '1.2.0', route: 'copilot', findings: [] })),
      record(SIGNER.old, '2026-12-16T09:00:00Z', predicate({ scanVersion: '1.0.0' })),
      record(SIGNER.unknown, '2026-12-17T09:00:00Z', predicate({ scanVersion: '2.0.0' })),
      record(SIGNER.v2, '2026-12-18T09:00:00Z', predicate({ scanVersion: '1.2.0', zipSha256: 'f'.repeat(64) })),
    ]);

    expect(await verifyScan(exec, RELEASE, POLICY)).toEqual({
      scan: {
        version: '1.2.0',
        signerDigest: SIGNER.v2,
        policyRevision: 3,
        verifiedAt: '2026-12-15T09:00:00.000Z',
        runUrl: `https://github.com/octo/volant-week-log/actions/runs/${Date.parse('2026-12-15T09:00:00Z') / 1000}/attempts/1`,
        route: 'copilot',
        model: 'claude-opus-5-5',
        findings: [],
        hits: [predicate().hits[1]],
        notRead: [{ path: 'icon.png', type: 'png' }],
      },
    });
  });

  it('chooses the same record of two verified in the same second, whatever order gh gives them in', async () => {
    const one = record(SIGNER.v1, '2026-12-15T09:00:00Z');
    const two = record(SIGNER.v2, '2026-12-15T09:00:00Z', predicate({ scanVersion: '1.2.0', findings: [] }));

    two.verificationResult.signature.certificate.runInvocationURI = 'https://github.com/octo/volant-week-log/actions/runs/1/attempts/2';

    const first = await verifyScan(gh([one, two]).exec, RELEASE, POLICY);

    expect(first).toEqual(await verifyScan(gh([two, one]).exec, RELEASE, POLICY));
    expect(first).toMatchObject({ scan: { version: '1.2.0', findings: [] } });
  });

  it('says a withdrawn scan version asks for a rescan where no record is accepted', async () => {
    const { exec } = gh([record(SIGNER.old, '2026-12-16T09:00:00Z', predicate({ scanVersion: '1.0.0' })), record(SIGNER.unknown, '2026-12-17T09:00:00Z')]);

    expect(await verifyScan(exec, RELEASE, POLICY)).toEqual({ error: 'The zip was scanned only by a withdrawn scan version. Ask the author to scan again.' });
  });

  it('says this Volant Code does not recognize a scan version that its policy does not name', async () => {
    const { exec } = gh([record(SIGNER.unknown, '2026-12-17T09:00:00Z', predicate({ scanVersion: '1.3.0' }))]);

    expect(await verifyScan(exec, RELEASE, POLICY)).toEqual({ error: 'This version of Volant Code does not recognize the scan version. Update Volant Code, or ask the author to scan again.' });
  });

  it('recognizes no scan version under the bundled policy, before any is accepted', async () => {
    const { exec } = gh([record(SIGNER.v1, '2026-12-15T10:00:00Z')]);

    expect(await verifyScan(exec, RELEASE)).toEqual({ error: expect.stringContaining('does not recognize the scan version') });
  });

  const mismatched: [string, ReturnType<typeof record>, string][] = [
    ['another tag', record(SIGNER.v1, '2026-12-15T10:00:00Z', predicate({ tag: 'v0.1.0' })), 'a record of v0.1.0'],
    ['another commit', record(SIGNER.v1, '2026-12-15T10:00:00Z', predicate({ commit: '0'.repeat(40) })), 'at 000000000000'],
    ['another zip', record(SIGNER.v1, '2026-12-15T10:00:00Z', predicate({ zipSha256: '0'.repeat(64) })), 'with zip 000000000000'],
    ['a predicate missing a field', record(SIGNER.v1, '2026-12-15T10:00:00Z', predicate({ hits: undefined })), 'whose predicate is not a scan record'],
    ['a hit with an unknown account', record(SIGNER.v1, '2026-12-15T10:00:00Z', predicate({ hits: [{ ...predicate().hits[0], account: 'ignored' }] })), 'whose predicate is not a scan record'],
    ['a model taken from its own text', record(SIGNER.v1, '2026-12-15T10:00:00Z', predicate({ tools: { ...predicate().tools, modelSource: 'model-text' } })), 'whose predicate is not a scan record'],
    ['another predicate type', record(SIGNER.v1, '2026-12-15T10:00:00Z', predicate(), 'https://slsa.dev/provenance/v1'), 'whose predicate is not a scan record'],
    ['a version its signer commit is not', record(SIGNER.v1, '2026-12-15T10:00:00Z', predicate({ scanVersion: '1.2.0' })), 'says scan version 1.2.0 but comes from the commit of version 1.1.0'],
  ];

  for (const [name, one, why] of mismatched) {
    it(`finds no valid record in one with ${name}`, async () => {
      const result = await verifyScan(gh([one]).exec, RELEASE, POLICY);

      expect(result).toEqual({ error: 'Could not verify a scan record for this zip.', diagnostic: expect.stringContaining(why) });
    });
  }

  it('finds no valid record where gh refuses, with its message as the diagnostic', async () => {
    expect(await verifyScan(gh({ code: 1, stderr: REFUSED }).exec, RELEASE, POLICY)).toEqual({
      error: 'Could not verify a scan record for this zip.',
      diagnostic: 'Error: expected SourceRepositoryRef to be refs/tags/v0.0.1, got refs/heads/trunk',
    });
  });

  it('asks for gh where it is missing or signed out', async () => {
    expect(await verifyScan(gh({ missing: true, code: null }).exec, RELEASE, POLICY)).toEqual({ error: 'The GitHub CLI was not found. Install the GitHub CLI, run gh auth login, then run node "$HOME/.volant/server.js" restart in a new terminal.' });
    expect(await verifyScan(gh({ code: 4, stderr: 'To get started with GitHub CLI, please run:  gh auth login' }).exec, RELEASE, POLICY)).toEqual({ error: 'Install the GitHub CLI, then run gh auth login.' });
  });
});

describe('the bundled scan policy', () => {
  it('is plugin-scan\'s scan-versions.json', () => {
    expect(SCAN_POLICY).toEqual(JSON.parse(readFileSync(join(HERE, '..', '..', '..', '..', '..', 'tools', 'plugin-scan', 'scan-versions.json'), 'utf8')));
  });
});

describe('an installed scan', () => {
  let temp: ReturnType<typeof tempHome>;

  beforeEach(() => {
    temp = tempHome();
  });

  afterEach(() => {
    temp.remove();
  });

  it('is kept in the install record and re-checked against the policy', async () => {
    const verified = await verifyScan(gh([record(SIGNER.v1, '2026-12-15T10:00:00Z')]).exec, RELEASE, POLICY);

    if (!('scan' in verified)) throw new Error(verified.error);

    const { scan } = verified;
    const installed: InstallRecord = {
      id: 'week-log',
      source: 'release',
      release: { repository: 'https://github.com/octo/volant-week-log', repoId: 812345678, tag: 'v0.2.0', commit: COMMIT, sha256: ZIP, folder: `~/.volant/plugins/week-log/${ZIP}`, inventory: [], listed: true, installedAt: 1, scan },
    };

    writeInstall(temp.home, 'week-log', installed);

    const read = readInstall(temp.home, 'week-log') as InstallRecord;

    expect(read.release.scan).toEqual(scan);
    expect(scanStanding(read, POLICY)).toBe('accepted');
    expect(scanStanding(read, { revision: 4, versions: POLICY.versions.map((one) => ({ ...one, status: 'withdrawn' as const })) })).toBe('withdrawn');
    expect(scanStanding(read, SCAN_POLICY)).toBe('unknown');
    const { scan: _scan, ...unscanned } = read.release;

    expect(scanStanding({ ...read, release: unscanned })).toBeNull();
  });
});

describe('scan lines', () => {
  const summary = async () => {
    const verified = await verifyScan(gh([record(SIGNER.v1, '2026-12-15T10:00:00Z')]).exec, RELEASE, POLICY);

    if (!('scan' in verified)) throw new Error(verified.error);
    return verified.scan;
  };

  it('names the model as people do', () => {
    expect(modelName('claude-opus-5-5')).toBe('Claude Opus 5.5');
    expect(modelName('gpt-5')).toBe('Gpt 5');
  });

  it("says the scan's version, model and route with its findings, then each finding, unexplained hit and unread file", async () => {
    const scan = await summary();

    expect(scanLine(scan)).toBe('Author-run automated scan (v1, Claude Opus 5.5 via Anthropic) reported 1 finding');
    expect(scanLine({ ...scan, findings: [] })).toBe('Author-run automated scan (v1, Claude Opus 5.5 via Anthropic) reported no findings');
    expect(scanDetails(scan)).toEqual([
      'Finding at index.mjs:1204 (obfuscation): Builds a URL from character codes.',
      'Unexplained guarddog hit threat-runtime-obfuscation at index.mjs:40: Decodes and runs a string',
      'Not read: icon.png (png)',
      'Scan version 1.1.0, policy revision 3',
    ]);
  });

  it("says an installed release's scan at its install date, and a withdrawn version", async () => {
    const scan = await summary();
    const installed = (signerDigest: string) => ({
      id: 'week-log',
      source: 'release' as const,
      release: { repository: 'https://github.com/octo/volant-week-log', repoId: 1, tag: 'v0.2.0', commit: COMMIT, sha256: ZIP, folder: '', inventory: [], listed: true, installedAt: Date.parse('2026-12-15T23:00:00Z'), scan: { ...scan, signerDigest } },
    });

    expect(installedScanLine(installed(SIGNER.v1), POLICY)).toBe('Scan verified at install (2026-12-15): reported 1 finding');
    expect(installedScanLine(installed(SIGNER.old), POLICY)).toBe('Scan verified at install (2026-12-15): reported 1 finding. The scan verified at install used a withdrawn scan version');
    const { scan: _scan, ...unscanned } = installed(SIGNER.v1).release;

    expect(installedScanLine({ ...installed(SIGNER.v1), release: unscanned })).toBeNull();
  });
});
