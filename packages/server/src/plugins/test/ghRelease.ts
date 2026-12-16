// A GitHub repository's plugin releases as the operator's gh reads them, for tests: `gh api` answers in the shapes gh 2.100 gave for real
// repositories (a 404 prints GitHub's JSON on stdout and "gh: Not Found (HTTP 404)" on stderr; an annotated tag's ref names a tag object
// whose `object` is the commit), and `gh release download` writes the assets into its --dir.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Exec, ExecResult } from '@volant/domain/contract/harness';
import { zip } from './archive/zip.mjs';

export interface FakeRelease {
  tag: string;
  /** Its assets by name; a zip given as files is zipped. */
  assets: Record<string, Buffer | string>;
  prerelease?: boolean;
  /** The tag is annotated, so its ref names a tag object. */
  annotated?: boolean;
}

export interface FakeRepository {
  full: string;
  id: number;
  description: string | null;
  /** Its releases, the latest last. */
  releases: FakeRelease[];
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

/** An `Exec` that answers `gh` for `repositories`, records each call's arguments, and hands any other program to `other`. */
export function fakeGh(repositories: FakeRepository[], other?: Exec): Exec & { calls: string[][] } {
  const calls: string[][] = [];
  const exec = async (file: string, args: string[], options: Parameters<Exec>[2]): Promise<ExecResult> => {
    if (file !== 'gh') return other === undefined ? { code: null, stdout: '', stderr: '', missing: true, timedOut: false } : other(file, args, options);

    calls.push(args);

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

    if (rest === '') return ok({ id: repository.id, full_name: repository.full, html_url: `https://github.com/${repository.full}`, description: repository.description, owner: { login: owner } });

    const latest = repository.releases.filter((one) => one.prerelease !== true).at(-1);
    const release = rest === '/releases/latest' ? latest : repository.releases.find((one) => rest === `/releases/tags/${encodeURIComponent(one.tag)}`);

    if (rest.startsWith('/releases/')) {
      return release === undefined ? notFound : ok({ tag_name: release.tag, draft: false, prerelease: release.prerelease === true, assets: Object.keys(release.assets).map((name) => ({ name })) });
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
