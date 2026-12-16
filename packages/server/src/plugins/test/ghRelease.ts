// A GitHub repository's plugin releases as the operator's gh reads them, for tests: `gh api` answers in the shapes gh 2.100 gave for real
// repositories (a 404 prints GitHub's JSON on stdout and "gh: Not Found (HTTP 404)" on stderr; an annotated tag's ref names a tag object
// whose `object` is the commit), and `gh release download` writes the assets into its --dir. It serves the plugin index's files, and
// `gh attestation verify` answers the scan records given.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Exec, ExecResult } from '@volant/domain/contract/harness';
import { INDEX_REPO } from '../pluginIndex.js';
import { SCAN_PREDICATE } from '../scans.js';
import { zip } from './archive/zip.mjs';

export interface FakeRelease {
  tag: string;
  /** Its assets by name; a zip given as files is zipped. */
  assets: Record<string, Buffer | string>;
  prerelease?: boolean;
  /** The tag is annotated, so its ref names a tag object. */
  annotated?: boolean;
  /** When GitHub says it was published; 2026-12-01 by default. */
  publishedAt?: string;
}

export interface FakeRepository {
  full: string;
  id: number;
  description: string | null;
  /** Its releases, the latest last. */
  releases: FakeRelease[];
  /** Its license's SPDX ID, or none. */
  license?: string;
  archived?: boolean;
}

/** A release zip of `files`, each a path and its text. */
export const releaseZip = (files: Record<string, string>): Buffer => zip(Object.entries(files).map(([name, data]) => ({ name, data })));

export const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

/** A plugin's release `tag`: `<id>-<x.y.z>.zip` of `files`, and checksums.txt listing it. */
export function pluginRelease(id: string, tag: string, files: Record<string, string>): FakeRelease {
  const name = `${id}-${tag.slice(1)}.zip`;
  const bytes = releaseZip(files);

  return { tag, assets: { [name]: bytes, 'checksums.txt': `${sha256(bytes)}  ${name}\n` } };
}

/** A commit SHA for a tag, the same for the same tag. */
export const commitOf = (tag: string): string => sha256(`commit ${tag}`).slice(0, 40);

const ok = (value: unknown): ExecResult => ({ code: 0, stdout: JSON.stringify(value), stderr: '', missing: false, timedOut: false });
const notFound: ExecResult = { code: 1, stdout: '{"message":"Not Found","status":"404"}', stderr: 'gh: Not Found (HTTP 404)\n', missing: false, timedOut: false };

/** The plugin index's files by name (a missing one answers 404), or null where GitHub cannot be reached. */
export type FakeIndex = Partial<Record<'plugins.json' | 'status.json' | 'reports.json', unknown>> | null;

/** An index entry listing `repository`. */
export const indexEntry = (repository: FakeRepository, id = 'week-log') => ({ id, name: 'Week log', description: 'Shows the last seven days of finished work.', author: repository.full.split('/')[0], repository: `https://github.com/${repository.full}`, repoId: repository.id });

/** gh 2.100's `attestation verify --format json` answer for a public release's provenance, its bundle left out. */
const RECORDED = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'attestation-verify.json'), 'utf8'))[0];

/** A scan record of `release`'s zip by the scanner commit `signer`, with `findings` model findings, in gh's shape. */
export function scanRecord(release: FakeRelease, signer: string, findings = 0) {
  const result = structuredClone(RECORDED.verificationResult);
  const zipped = Object.entries(release.assets).find(([name]) => name.endsWith('.zip'))!;

  Object.assign(result.signature.certificate, { buildSignerDigest: signer, runInvocationURI: 'https://github.com/octo/volant-week-log/actions/runs/123/attempts/1' });
  result.verifiedTimestamps = [{ ...result.verifiedTimestamps[0], timestamp: '2026-12-15T10:00:00Z' }];
  result.statement = {
    ...result.statement,
    predicateType: SCAN_PREDICATE,
    predicate: {
      scanVersion: '1.0.0',
      route: 'anthropic',
      tag: release.tag,
      commit: commitOf(release.tag),
      zipSha256: sha256(zipped[1]),
      tools: { model: 'claude-opus-5-5', modelSource: 'provider-response', guarddog: '2.7.1', patterns: '1.0.0', node: 'v24.12.0' },
      files: { read: 2, notRead: [] },
      estTokens: 400,
      chunks: 1,
      transportRetries: 0,
      hits: [],
      findings: Array.from({ length: findings }, (_, at) => ({ file: 'server.mjs', line: at + 1, kind: 'network', source: 'model', text: 'Calls an address it builds.' })),
      runAttempt: 1,
    },
  };
  return { attestation: RECORDED.attestation, verificationResult: result };
}

/**
 * An `Exec` that answers `gh` for `repositories`, records each call's arguments, and hands any other program to `other`; it serves `index` as
 * the plugin index (an empty one by default) and answers `gh attestation verify` with `attestations`, or as gh does with none.
 */
export function fakeGh(repositories: FakeRepository[], other?: Exec, { index = { 'plugins.json': [], 'status.json': {}, 'reports.json': {} }, attestations = [] }: { index?: FakeIndex; attestations?: unknown[] } = {}): Exec & { calls: string[][] } {
  const calls: string[][] = [];
  const exec = async (file: string, args: string[], options: Parameters<Exec>[2]): Promise<ExecResult> => {
    if (file !== 'gh') return other === undefined ? { code: null, stdout: '', stderr: '', missing: true, timedOut: false } : other(file, args, options);

    calls.push(args);

    if (args[0] === 'attestation') {
      return attestations.length === 0 ? { code: 1, stdout: '', stderr: 'Error: failed to fetch attestations: no attestations found\n', missing: false, timedOut: false } : ok(attestations);
    }

    const raw = /^repos\/(.+)\/contents\/(.+)$/.exec(args[0] === 'api' && args[1] === '-H' ? (args[3] ?? '') : '');

    if (raw?.[1] === INDEX_REPO) {
      if (index === null) return { code: 1, stdout: '', stderr: 'error connecting to api.github.com\n', missing: false, timedOut: false };

      const answer = index[raw[2] as keyof NonNullable<FakeIndex>];

      return answer === undefined ? notFound : ok(answer);
    }

    if (args[0] === 'release' && args[1] === 'download') {
      const repository = repositories.find((one) => one.full === args[args.indexOf('--repo') + 1]);
      const release = repository?.releases.find((one) => one.tag === args[2]);
      const dir = args[args.indexOf('--dir') + 1]!;
      const wanted = args.flatMap((arg, at) => (args[at - 1] === '--pattern' ? [arg] : []));

      if (release === undefined) return notFound;
      mkdirSync(dir, { recursive: true });
      for (const name of wanted.filter((one) => Object.hasOwn(release.assets, one))) writeFileSync(join(dir, name), release.assets[name]!);
      return ok({});
    }

    const path = args[1] ?? '';
    const repository = repositories.find((one) => path === `repos/${one.full}` || path.startsWith(`repos/${one.full}/`));

    if (args[0] !== 'api' || repository === undefined) return notFound;

    const rest = path.slice(`repos/${repository.full}`.length);
    const [owner] = repository.full.split('/');

    if (rest === '') return ok({ id: repository.id, full_name: repository.full, html_url: `https://github.com/${repository.full}`, description: repository.description, owner: { login: owner }, license: repository.license === undefined ? null : { key: repository.license.toLowerCase(), spdx_id: repository.license }, archived: repository.archived === true, disabled: false });

    const latest = repository.releases.filter((one) => one.prerelease !== true).at(-1);
    const release = rest === '/releases/latest' ? latest : repository.releases.find((one) => rest === `/releases/tags/${encodeURIComponent(one.tag)}`);

    if (rest.startsWith('/releases/')) {
      return release === undefined ? notFound : ok({ tag_name: release.tag, draft: false, prerelease: release.prerelease === true, published_at: release.publishedAt ?? '2026-12-01T00:00:00Z', assets: Object.keys(release.assets).map((name) => ({ name })) });
    }

    const tagged = repository.releases.find((one) => rest === `/git/ref/tags/${encodeURIComponent(one.tag)}`);

    if (tagged !== undefined) {
      return ok({ ref: `refs/tags/${tagged.tag}`, object: tagged.annotated === true ? { sha: sha256(`tag ${tagged.tag}`).slice(0, 40), type: 'tag' } : { sha: commitOf(tagged.tag), type: 'commit' } });
    }

    const annotated = repository.releases.find((one) => rest === `/git/tags/${sha256(`tag ${one.tag}`).slice(0, 40)}`);

    return annotated === undefined ? notFound : ok({ sha: sha256(`tag ${annotated.tag}`).slice(0, 40), object: { sha: commitOf(annotated.tag), type: 'commit' } });
  };

  return Object.assign(exec, { calls });
}
