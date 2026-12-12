import { harnessDescriptor } from '@volant/domain/harnesses/harness';
import type { HarnessKind } from '@volant/domain/contract/harness';
import type { HarnessStatus } from '@volant/shared/routes/harnessRoutes';
import type { Registry } from '@volant/shared/registry';
import type { SourceIcon } from '@volant/shared/routes/listHeaderRoutes';
import { canonicalFolder } from '../new-session/folders.js';
import type { Config } from '../settings/config.js';
import type { HeldSessions } from '../sessions/heldSessions.js';
import type { HookInstalls } from '../sessions/hookInstalls.js';
import type { SessionLanes } from '../sessions/lanes.js';
import type { SourcesService } from '../sources/service.js';
import type { KeyLabels } from './rows.js';
import type { SnapshotInputs } from './snapshot.js';

export interface SnapshotInputsDeps {
  config(): Config;
  sources: Pick<SourcesService, 'enabled' | 'view'>;
  held: Pick<HeldSessions, 'sessions' | 'state' | 'guarded'>;
  lanes: Pick<SessionLanes, 'resumingIds'>;
  hooks: Pick<HookInstalls, 'errors'>;
  harnesses: Pick<Registry<HarnessKind>, 'all'>;
  /** Why a queued start in each harness that is not Ready waits. */
  harnessWaits(): Record<string, string>;
  /** Each registered harness's status. */
  harnessStatus(id: string): HarnessStatus;
  /** The source kind's plugin label; undefined for a kind with no plugin. */
  kindInfo(kind: string): { label: string; icon?: SourceIcon } | undefined;
  /** The registered source kinds' key labels (`keyLabelsOf`). */
  keyLabels(): KeyLabels;
  /** The folder holding settings.json. */
  configDir: string;
  /** This environment's ID, which decides whether it manages the project. */
  environment?(): string;
  now(): number;
}

/** What the snapshot shows beyond the store, read as one structured-cloneable message for the snapshot worker. */
export function snapshotInputsOf(deps: SnapshotInputsDeps): () => SnapshotInputs {
  // The listed folders' real paths, read again only when the list changes.
  let folders: { repos: unknown; real: Record<string, string> } = { repos: undefined, real: {} };
  const realFolders = (repos: readonly { name: string; folder: string }[]): Record<string, string> => {
    if (folders.repos !== repos) {
      folders = { repos, real: Object.fromEntries(repos.flatMap(({ name, folder }) => {
        const real = canonicalFolder(folder);

        return real === null ? [] : [[name, real]];
      })) };
    }

    return folders.real;
  };

  return () => {
    const { settings, playbooks, settingsError, playbookErrors, repoMove } = deps.config();

    return {
      settings,
      playbooks: [...playbooks],
      // Settings loaded from memory because their moved file could not be written show why as the settings error.
      settingsError: settingsError ?? (repoMove !== undefined && 'unwritten' in repoMove ? repoMove.unwritten : null),
      reposMoved: repoMove !== undefined && 'written' in repoMove,
      playbookErrors: playbookErrors.map(({ name, error }) => ({ name, error })),
      enabled: [...deps.sources.enabled()],
      ...deps.sources.view(),
      ...(deps.environment === undefined ? {} : { environment: deps.environment() }),
      held: deps.held.sessions(),
      holder: deps.held.state(),
      guarded: deps.held.guarded(),
      resuming: deps.lanes.resumingIds(),
      ...deps.hooks.errors(),
      kinds: Object.fromEntries(Object.values(settings.sources).map(({ kind }) => [kind, deps.kindInfo(kind) ?? { label: kind }])),
      keyLabels: deps.keyLabels(),
      harnesses: deps.harnesses.all().map(harnessDescriptor),
      harnessWaits: deps.harnessWaits(),
      harnessStatuses: Object.fromEntries(deps.harnesses.all().map(([id]) => [id, deps.harnessStatus(id)])),
      now: deps.now(),
      configDir: deps.configDir,
      repoFolders: realFolders(settings.repos),
    };
  };
}
