import type { ArtifactView } from '@volant/shared/routes/fileRoutes';


/**
 * The artifacts whose tabs are closed: each closed at its version, until a newer version opens its tab again.
 */
export function closedArtifacts(artifacts: readonly ArtifactView[], closed: ReadonlyArray<{ path: string; updatedAt: number }>): Set<string> {
  const at = new Map(closed.map((one) => [one.path, one.updatedAt]));

  return new Set(artifacts.filter((artifact) => at.has(artifact.path) && artifact.updatedAt <= at.get(artifact.path)!).map((artifact) => artifact.path));
}

/**
 * Which artifact versions this device has shown, kept in local storage under {@link ARTIFACTS_SEEN}: by work item,
 * each artifact's path and the `updatedAt` it last showed at. A work item's artifacts the device first saw count as shown, so the dot marks only
 * artifacts written or changed since, by the server's own file times, whatever the device's clock says.
 */
export type ArtifactsSeen = Record<string, Record<string, number>>;

export const ARTIFACTS_SEEN = 'volant.artifactsSeen';

/** The kept {@link ArtifactsSeen}, its readable entries, or none when nothing readable was kept. */
export function parseArtifactsSeen(text: string | null): ArtifactsSeen {
  try {
    const read: unknown = JSON.parse(text ?? 'null');

    if (typeof read === 'object' && read !== null && !Array.isArray(read)) {
      return Object.fromEntries(
        Object.entries(read).flatMap(([workItem, kept]): Array<[string, Record<string, number>]> =>
          typeof kept === 'object' && kept !== null && !Array.isArray(kept) && Object.values(kept).every((at) => typeof at === 'number') ? [[workItem, kept as Record<string, number>]] : [],
        ),
      );
    }
  } catch {
    // None below.
  }

  return {};
}

/** The version this device last showed of an artifact, kept under its name or, for an artifact named otherwise before, under its former name (`was`). */
const shownAt = (shown: Readonly<Record<string, number>>, artifact: Pick<ArtifactView, 'path' | 'was'>): number | undefined =>
  Object.hasOwn(shown, artifact.path) ? shown[artifact.path] : artifact.was !== undefined && Object.hasOwn(shown, artifact.was) ? shown[artifact.was] : undefined;

/** The work item's artifacts this device has not shown at their version; none for a work item it has not seen yet. */
export function unreadArtifacts(artifacts: readonly ArtifactView[], item: string | null, seen: ArtifactsSeen): Set<string> {
  const shown = item === null ? undefined : seen[item];

  return shown === undefined
    ? new Set()
    : new Set(
        artifacts
          .filter((artifact) => {
            const at = shownAt(shown, artifact);

            return at === undefined || artifact.updatedAt > at;
          })
          .map((artifact) => artifact.path),
      );
}

/**
 * When this device last opened each artifact, kept in local storage under {@link ARTIFACTS_OPENED}: by work item's key (`itemKey`), each
 * artifact's name and the device's time, for each artifact the work item still has. Read with `parseArtifactsSeen`, which reads the same shape.
 */
export type ArtifactsOpened = ArtifactsSeen;

export const ARTIFACTS_OPENED = 'volant.artifactsOpened';

/**
 * `opened` with the artifact opened now for the work item of key `item`, keeping the last opening of each artifact in `current`, the work item's
 * artifacts, since each ranks its artifact for the archive (`byActivity`); openings of artifacts it no longer has go.
 */
export function openedArtifact(opened: ArtifactsOpened, item: string, path: string, at: number, current: ReadonlySet<string>): ArtifactsOpened {
  const kept = Object.entries({ ...opened[item], [path]: at }).filter(([one]) => one === path || current.has(one));

  return { ...opened, [item]: Object.fromEntries(kept) };
}

/** How many artifacts, those with the latest activity, are never archived (operator decision 2026-12-12). */
export const ARCHIVE_KEEP = 10;

/**
 * The artifacts archived on this device: past the `keep` ({@link ARCHIVE_KEEP}) with the latest activity (`byActivity`), read at their version,
 * and not the one shown. So the ten with the latest activity and every unread artifact always show; a new version, a new tag or an opening on
 * this device brings one back.
 */
export function archivedArtifacts(artifacts: readonly ArtifactView[], unread: ReadonlySet<string>, shown: string | null, opened: Readonly<Record<string, number>> | undefined, keep = ARCHIVE_KEEP): Set<string> {
  return new Set(byActivity(artifacts, opened).filter((one, rank) => rank >= keep && !unread.has(one.path) && one.path !== shown).map((one) => one.path));
}

/** The artifacts by `at`, the latest first, then by name. */
const latestFirst = <A extends ArtifactView>(artifacts: readonly A[], at: (artifact: A) => number): A[] => {
  const times = new Map(artifacts.map((artifact) => [artifact.path, at(artifact)]));

  return [...artifacts].sort((a, b) => times.get(b.path)! - times.get(a.path)! || a.path.localeCompare(b.path));
};

/** The artifacts by their latest activity (`activityOf`), the latest first, then by name: the ranking that picks those archived. */
export function byActivity<A extends ArtifactView>(artifacts: readonly A[], opened: Readonly<Record<string, number>> | undefined): A[] {
  return latestFirst(artifacts, (artifact) => activityOf(artifact, opened));
}

/**
 * The artifacts by their last change or announcement (`changedAt`), the latest first, then by name: the one order of the artifact tabs, More's
 * artifact rows and the Artifacts tab's list. An opening does not move one (operator decision 2026-12-12).
 */
export function byChange<A extends ArtifactView>(artifacts: readonly A[]): A[] {
  return latestFirst(artifacts, changedAt);
}

/** When an artifact last changed or was announced, the later of the two. */
export function changedAt(artifact: ArtifactView): number {
  return Math.max(artifact.updatedAt, artifact.announcedAt ?? 0);
}

/** An artifact's latest activity: the latest of its last change, its latest announcement and this device's last opening of it. */
export function activityOf(artifact: ArtifactView, opened: Readonly<Record<string, number>> | undefined): number {
  return Math.max(changedAt(artifact), opened?.[artifact.path] ?? 0);
}

/**
 * `seen` with the artifacts shown for the work item at their versions, each the newer of the kept one and its own, so two pages' records merge;
 * an empty record marks the work item as seen. Null when nothing changes.
 */
export function openArtifactsSeen(seen: ArtifactsSeen, item: string, artifacts: ReadonlyArray<Pick<ArtifactView, 'path' | 'updatedAt'>>): ArtifactsSeen | null {
  const shown = seen[item];
  const added = artifacts.filter((artifact) => shown === undefined || !(artifact.path in shown) || artifact.updatedAt > shown[artifact.path]!);

  return shown !== undefined && added.length === 0 ? null : { ...seen, [item]: { ...shown, ...Object.fromEntries(added.map((artifact) => [artifact.path, artifact.updatedAt])) } };
}
