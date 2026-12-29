// Verifying a listed plugin release's scan record (design § 2.5): one `gh attestation verify` call bound to the scan workflow, the
// release's tag and commit and the zip, then each returned record checked on its own against the bundled scan version policy, and one
// chosen whole; and the scan line the confirm and an installed plugin show.
import { t } from '@volant/shared/language/serverTexts';
import type { Exec } from '@volant/domain/contract/harness';
import type { InstallRecord } from './installs.js';

/** The workflow whose attestations are scan records, and their predicate type. */
export const SCAN_WORKFLOW = 'jehhynes/volant-code/.github/workflows/plugin-scan.yml';
export const SCAN_PREDICATE = 'https://github.com/jehhynes/volant-code/blob/main/tools/plugin-scan/predicate-v1.md';

export interface ScanPolicy {
  revision: number;
  versions: { version: string; commit: string; status: 'accepted' | 'withdrawn' }[];
}

/** The scan version policy this Volant Code release bundles: plugin-scan's scan-versions.json, which a test keeps equal. */
export const SCAN_POLICY: ScanPolicy = { revision: 4, versions: [{ version: '1.0.1', commit: 'ed568dca9fe26e8e28efdf77008cce6cce017689', status: 'accepted' }] };

export interface ScanHit {
  id: string;
  tool: string;
  rule: string;
  file: string | null;
  line: number | null;
  account: 'explained' | 'finding';
  reason: string;
}

export interface ScanFinding {
  file: string | null;
  line: number | null;
  kind: string;
  source: string;
  text: string;
  rule?: string;
}

/** A verified scan, as an install record keeps it and the scan line shows it. */
export interface ScanSummary {
  version: string;
  signerDigest: string;
  policyRevision: number;
  verifiedAt: string;
  runUrl: string;
  route: 'anthropic' | 'copilot';
  model: string;
  findings: ScanFinding[];
  /** The hits the model did not explain. */
  hits: ScanHit[];
  notRead: { path: string; type: string }[];
}

/** The release whose zip `zip` (a file path) is checked: `owner/name`, the tag, the commit the tag resolved to, and the zip's SHA-256. */
export interface ScannedRelease {
  zip: string;
  repo: string;
  tag: string;
  commit: string;
  sha256: string;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string';
const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
const isLine = (value: unknown): boolean => value === null || (Number.isInteger(value) && (value as number) > 0);
const isFile = (value: unknown): boolean => value === null || isText(value);

/** Whether `predicate` matches the v1 predicate's full schema. */
function isPredicate(predicate: unknown): boolean {
  if (!isObject(predicate) || !isObject(predicate['tools']) || !isObject(predicate['files'])) return false;

  const { tools, files, hits, findings } = predicate as { tools: Record<string, unknown>; files: Record<string, unknown>; hits: unknown; findings: unknown };

  return (
    isText(predicate['scanVersion']) &&
    (predicate['route'] === 'anthropic' || predicate['route'] === 'copilot') &&
    isText(predicate['tag']) &&
    isText(predicate['commit']) &&
    isText(predicate['zipSha256']) &&
    ['model', 'guarddog', 'patterns', 'node'].every((key) => isText(tools[key])) &&
    tools['modelSource'] === 'provider-response' &&
    isCount(files['read']) &&
    Array.isArray(files['notRead']) &&
    files['notRead'].every((one) => isObject(one) && isText(one['path']) && isText(one['type'])) &&
    ['estTokens', 'chunks', 'transportRetries', 'runAttempt'].every((key) => isCount(predicate[key])) &&
    Array.isArray(hits) &&
    hits.every((one) => isObject(one) && ['id', 'tool', 'rule', 'reason'].every((key) => isText(one[key])) && isFile(one['file']) && isLine(one['line']) && (one['account'] === 'explained' || one['account'] === 'finding')) &&
    Array.isArray(findings) &&
    findings.every((one) => isObject(one) && ['kind', 'source', 'text'].every((key) => isText(one[key])) && isFile(one['file']) && isLine(one['line']) && (one['rule'] === undefined || isText(one['rule'])))
  );
}

type Checked = { standing: 'accepted' | 'withdrawn' | 'unknown'; at: number; summary: ScanSummary } | { standing: 'mismatch'; why: string };

/** One returned record checked on its own: its signer commit's standing in `policy`, its predicate's schema, and its tag, commit and zip. */
function check(record: unknown, release: ScannedRelease, policy: ScanPolicy): Checked {
  const result = isObject(record) ? record['verificationResult'] : undefined;
  const certificate = isObject(result) && isObject(result['signature']) ? result['signature']['certificate'] : undefined;
  const statement = isObject(result) ? result['statement'] : undefined;
  const signerDigest = isObject(certificate) ? certificate['buildSignerDigest'] : undefined;
  const runUrl = isObject(certificate) ? certificate['runInvocationURI'] : undefined;
  const times = isObject(result) && Array.isArray(result['verifiedTimestamps']) ? result['verifiedTimestamps'].map((one: unknown) => Date.parse(isObject(one) && isText(one['timestamp']) ? one['timestamp'] : '')) : [];
  const predicate = isObject(statement) ? statement['predicate'] : undefined;

  if (!isText(signerDigest) || !isText(runUrl) || times.length === 0 || times.some(Number.isNaN)) return { standing: 'mismatch', why: t('plugins.scan.noSigner.error') };
  if (!isObject(statement) || statement['predicateType'] !== SCAN_PREDICATE || !isPredicate(predicate)) return { standing: 'mismatch', why: t('plugins.scan.notRecord.error') };

  const scan = predicate as unknown as { scanVersion: string; route: ScanSummary['route']; tag: string; commit: string; zipSha256: string; tools: { model: string }; files: { notRead: ScanSummary['notRead'] }; hits: ScanHit[]; findings: ScanFinding[] };

  if (scan.tag !== release.tag || scan.commit !== release.commit || scan.zipSha256 !== release.sha256) return { standing: 'mismatch', why: t('plugins.scan.otherZip.error', { tag: scan.tag, commit: scan.commit.slice(0, 12), sum: scan.zipSha256.slice(0, 12) }) };

  const version = policy.versions.find((one) => one.commit === signerDigest);

  if (version !== undefined && version.version !== scan.scanVersion) return { standing: 'mismatch', why: t('plugins.scan.otherVersion.error', { version: scan.scanVersion, commitVersion: version.version }) };

  return {
    standing: version?.status ?? 'unknown',
    at: Math.max(...times),
    summary: {
      version: version?.version ?? scan.scanVersion,
      signerDigest,
      policyRevision: policy.revision,
      verifiedAt: new Date(Math.max(...times)).toISOString(),
      runUrl,
      route: scan.route,
      model: scan.tools.model,
      findings: scan.findings,
      hits: scan.hits.filter((hit) => hit.account === 'finding'),
      notRead: scan.files.notRead,
    },
  };
}

/**
 * Verifies the scan record of `release`'s zip with the operator's `gh`: the scan summary of the accepted record verified last, or why there
 * is none, with gh's own words as `diagnostic` where it refused.
 */
export async function verifyScan(exec: Exec, release: ScannedRelease, policy: ScanPolicy = SCAN_POLICY): Promise<{ scan: ScanSummary } | { error: string; diagnostic?: string }> {
  const args = ['attestation', 'verify', release.zip, '--repo', release.repo, '--signer-workflow', SCAN_WORKFLOW, '--source-ref', `refs/tags/${release.tag}`, '--source-digest', release.commit];
  const result = await exec('gh', [...args, '--predicate-type', SCAN_PREDICATE, '--deny-self-hosted-runners', '--format', 'json'], { timeoutMs: 60_000 });
  const said = result.stderr.trim();

  if (result.missing) return { error: t('plugins.gh.missing.error') };
  if (/gh auth login/.test(said)) return { error: t('plugins.gh.signIn.error') };
  if (result.timedOut) return { error: t('plugins.scan.ghNoAnswer.error') };
  if (result.code !== 0) return { error: t('plugins.scan.noRecord.error'), diagnostic: said || t('plugins.gh.exited.error', { code: String(result.code) }) };

  let records: unknown;

  try {
    records = JSON.parse(result.stdout);
  } catch {
    return { error: t('plugins.scan.noRecord.error'), diagnostic: t('plugins.scan.notJson.error') };
  }

  const checked = (Array.isArray(records) ? records : []).map((record) => check(record, release, policy));
  // The latest first; records verified in the same second go by run and signer, so gh's order never decides.
  const order = (a: { at: number; summary: ScanSummary }, b: { at: number; summary: ScanSummary }): number =>
    b.at - a.at || a.summary.runUrl.localeCompare(b.summary.runUrl) || a.summary.signerDigest.localeCompare(b.summary.signerDigest);
  const latest = (standing: 'accepted' | 'withdrawn' | 'unknown') => checked.flatMap((one) => (one.standing === standing ? [one] : [])).sort(order)[0];
  const accepted = latest('accepted');

  if (accepted !== undefined) return { scan: accepted.summary };
  if (latest('withdrawn') !== undefined) return { error: t('plugins.scan.withdrawn.error') };
  if (latest('unknown') !== undefined) return { error: t('plugins.scan.unknownVersion.error') };
  return { error: t('plugins.scan.noRecord.error'), diagnostic: checked.length === 0 ? t('plugins.scan.noRecords.error') : t('plugins.scan.records.error', { records: checked.flatMap((one) => (one.standing === 'mismatch' ? [one.why] : [])).join('; ') }) };
}

/** The standing of an installed release's scan under `policy`, as each Volant Code update re-checks it; null for a release with no scan. */
export function scanStanding(record: InstallRecord, policy: ScanPolicy = SCAN_POLICY): 'accepted' | 'withdrawn' | 'unknown' | null {
  const scan = record.release.scan;

  return scan === undefined ? null : (policy.versions.find((one) => one.commit === scan.signerDigest)?.status ?? 'unknown');
}

/** A model ID as people name it: claude-opus-5-5 is Claude Opus 5.5. */
export function modelName(id: string): string {
  const words = id.split('-');
  const numbers: string[] = [];

  while (words.length > 1 && /^\d+$/.test(words.at(-1)!)) numbers.unshift(words.pop()!);
  return [...words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)), numbers.join('.')].filter((part) => part !== '').join(' ');
}

const reported = (scan: ScanSummary): string => (scan.findings.length === 0 ? t('plugins.scan.noFindings.status') : t('plugins.scan.findings.status', { count: scan.findings.length }));

/** The confirm's scan line: "Author-run automated scan (v1, Claude Opus 5.5 via Anthropic) reported no findings". */
export function scanLine(scan: ScanSummary): string {
  return t('plugins.scan.line.note', { version: scan.version.split('.')[0]!, model: modelName(scan.model), route: scan.route === 'anthropic' ? 'Anthropic' : 'Copilot', result: reported(scan) });
}

/** The confirm's scan details: each finding, each hit the model did not explain, the files not read, and the scan version and policy revision. */
export function scanDetails(scan: ScanSummary): string[] {
  const at = (file: string | null, line: number | null): string => (file === null ? t('plugins.scan.theRelease.label') : line === null ? file : `${file}:${line}`);

  return [
    ...scan.findings.map((one) => t('plugins.scan.finding.note', { place: at(one.file, one.line), kind: one.kind, text: one.text })),
    ...scan.hits.map((one) => t('plugins.scan.hit.note', { tool: one.tool, rule: one.rule, place: at(one.file, one.line), reason: one.reason })),
    ...(scan.notRead.length === 0 ? [] : [t('plugins.scan.notRead.note', { files: scan.notRead.map((one) => `${one.path} (${one.type})`).join(', ') })]),
    t('plugins.scan.versions.note', { version: scan.version, policy: String(scan.policyRevision) }),
  ];
}

/**
 * An installed release's scan line, from its record and re-checked against `policy`: "Scan verified at install (2026-12-15): reported no
 * findings", with the withdrawn version said; null for a release with no scan.
 */
export function installedScanLine(record: InstallRecord, policy: ScanPolicy = SCAN_POLICY): string | null {
  const scan = record.release.scan;

  if (scan === undefined) return null;

  const line = t('plugins.scan.atInstall.note', { date: new Date(record.release.installedAt).toISOString().slice(0, 10), result: reported(scan) });

  return scanStanding(record, policy) === 'withdrawn' ? t('plugins.scan.withdrawnAtInstall.note', { scan: line }) : line;
}
