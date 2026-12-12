import { parseSettings } from '@volant/domain/settings/settings';
import type { ProviderDeclarations } from '@volant/domain/contract/provider';
import type { Issue } from '@volant/shared/settings/issue';
import { readRefs, resolveBase, resolveName } from '../changes/baseRef.js';
import { nodeGit } from '../git/command.js';
import type { Git } from '../git/command.js';

/** The most remote branches Settings suggests for one repository's Base. */
export const MAX_SUGGESTED = 500;

/**
 * Each listed repository's remote branches, by its folder, for the Base field's suggestions: `for-each-ref refs/remotes`, without the remotes'
 * `HEAD`; none for a folder git cannot read.
 */
export async function repoBranches(repos: ReadonlyArray<{ folder: string }>, git: Git = nodeGit): Promise<Record<string, string[]>> {
  const read = await Promise.all(
    repos.map(async ({ folder }) => {
      const listed = await git(['for-each-ref', '--format=%(refname:short)', 'refs/remotes'], folder, { timeoutMs: 5_000 });
      const names = listed.code !== 0 ? [] : listed.stdout.toString('utf8').split('\n').filter((name) => name !== '' && !name.endsWith('/HEAD') && name.includes('/'));

      return [folder, names.slice(0, MAX_SUGGESTED)] as const;
    }),
  );

  return Object.fromEntries(read);
}

/**
 * A warning for each listed repository whose `base` its main checkout cannot use, resolved as the Changes tab resolves it: not in this clone
 * yet, or sharing no history with its HEAD, saying which base is used meanwhile. A warning never refuses a save, since a fetch may bring it.
 */
export async function repoBaseIssues(value: unknown, providers: ProviderDeclarations, git: Git = nodeGit): Promise<Issue[]> {
  const parsed = parseSettings(JSON.stringify(value), providers);

  if ('errors' in parsed) {
    return [];
  }

  const issues = await Promise.all(
    parsed.settings.repos.map(async ({ folder, base }, index): Promise<Issue[]> => {
      const table = base === undefined ? null : await readRefs(folder, git, { view: null, repository: base });

      if (base === undefined || table === null) {
        return [];
      }

      const resolved = await resolveBase(folder, table, { view: null, repository: base }, git);

      if (resolved.missing === undefined) {
        return [];
      }

      const used = resolved.ref === null ? 'only the uncommitted changes show, since no default branch shares its history either' : `changes are compared against ${resolved.ref}`;
      const message = resolveName(table, base) === null ? `${base} is not in this clone yet; ${used} until a fetch brings it.` : `${base} shares no history with ${folder}; ${used}.`;

      return [{ path: `repos[${index}].base`, message, scope: 'warning' }];
    }),
  );

  return issues.flat();
}
