import { t } from '@volant/shared/language/serverTexts';
import type { BuildSource } from '@volant/domain/contract/plugin';
import type { Hello } from '@volant/shared/routes/pageEvents';

/**
 * The build a server runs, as its `hello` names it: a release's version and time, else the commit a build from source was made at and its time.
 * A build of no single commit, as with uncommitted changes, is told from another by its hash and has no time.
 */
export function buildShown({ release, source, build }: { release: { version: string; released: number | null } | null; source: BuildSource | null; build: string }): Pick<Hello, 'build' | 'buildAt'> {
  if (release !== null) return { build: release.version, ...(release.released === null ? {} : { buildAt: release.released }) };
  if (source?.commit == null) return { build: t('app.build.unknownCommit.status', { build }) };

  return { build: t('app.build.commit.status', { commit: source.commit.slice(0, 9) }), ...(source.committedAt === undefined ? {} : { buildAt: source.committedAt }) };
}
