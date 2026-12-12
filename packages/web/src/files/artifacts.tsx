// The Artifacts tab and an open artifact, in the tab strip or the column right of the conversation; the file viewer
// (fileView.tsx) draws an open one.
import type { VNode } from 'preact';
import { useState } from 'preact/hooks';
import type { Markup } from '../markdown/markdown.js';
import { ArtifactIcon } from './artifactIcon.js';
import { timeAgo as ago } from '@volant/shared/time';
import { artifactKind, artifactUrl } from './artifactFiles.js';
import { byChange, changedAt } from './artifactState.js';
import type { FileSpec } from './fileView.js';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import type { PageKey } from '../connection/environment.js';

/** An artifact's row in the Artifacts tab: its type's icon, its title and when it last changed or was announced; a click opens it in the page. */
function ArtifactItem({ artifact, now, open }: { artifact: ArtifactView; now: number; open: (path: string) => void }) {
  return (
    <li>
      <button class="artifact-open" type="button" data-action="artifact" data-path={artifact.path} title={artifact.file ?? artifact.path} onClick={() => open(artifact.path)}>
        <ArtifactIcon artifact={artifact} named />
        <span class="artifact-title">{artifact.title}</span>
        <span class="artifact-age">{ago(changedAt(artifact), now)}</span>
      </button>
    </li>
  );
}

/** The Artifacts tab's list in More's order (`byChange`): the artifacts not archived, then a Show more row that shows the archived ones under it, collapsed at first. */
function ArtifactList({ artifacts, archived, now, open }: { artifacts: readonly ArtifactView[]; archived: ReadonlySet<string>; now: number; open: (path: string) => void }) {
  const [shown, setShown] = useState(false);
  const ordered = byChange(artifacts);
  const current = ordered.filter((one) => !archived.has(one.path));
  const old = ordered.filter((one) => archived.has(one.path));
  const label = shown ? 'Show less' : 'Show more';

  return (
    <ul class="artifact-list">
      {current.map((artifact) => (
        <ArtifactItem key={artifact.path} artifact={artifact} now={now} open={open} />
      ))}
      {old.length > 0 ? (
        <li key="archived">
          <button class="artifact-archived" type="button" data-action="archived-artifacts" aria-expanded={shown} aria-label={`${label}, ${old.length}`} onClick={() => setShown(!shown)}>
            <span class={`codicon codicon-chevron-${shown ? 'down' : 'right'}`} aria-hidden="true"></span>
            <span class="artifact-title">{label}</span>
            <span class="count">{old.length}</span>
          </button>
        </li>
      ) : null}
      {shown ? old.map((artifact) => <ArtifactItem key={artifact.path} artifact={artifact} now={now} open={open} />) : null}
    </ul>
  );
}

/**
 * The Artifacts tab: the work item's artifacts, the latest change or announcement first, those archived on this device (`archivedArtifacts`)
 * under a collapsed Show more row; a click opens one in the page.
 */
export function renderArtifacts(artifacts: readonly ArtifactView[], now: number, open: (path: string) => void, archived: ReadonlySet<string> = new Set()): VNode {
  if (artifacts.length === 0) {
    return <p class="empty">No artifacts yet. They appear here when the session names one in a reply.</p>;
  }

  return <ArtifactList artifacts={artifacts} archived={archived} now={now} open={open} />;
}

/**
 * An open artifact as the file viewer shows it: a page or an SVG in a frame sandboxed to scripts with
 * an opaque origin, pictures, recordings and videos in the page, Markdown as the page drew it from its text (`doc`, undefined while it loads),
 * text, data and code in the diff viewer's file mode, and for anything else a note that it cannot be shown. Each version loads its files again
 * (`?v=`). Its path is its real path, an external artifact's `file` or its place in `artifactsDir`, which the head shows by `shown`.
 */
export function artifactFileSpec(key: PageKey, artifact: ArtifactView, doc: { html: Markup | null | undefined; text?: string | null | undefined } | undefined, artifactsDir: string | null, shown: (path: string) => string = (path) => path): FileSpec {
  const kind = artifactKind(artifact);
  const url = `${artifactUrl(key, artifact.path)}?v=${artifact.updatedAt}`;
  const folder = (artifactsDir ?? '').replaceAll('\\', '/').replace(/\/$/, '');
  const path = (artifact.file ?? (folder === '' ? artifact.path : `${folder}/${artifact.path}`)).replaceAll('\\', '/');
  const read = kind === 'code' || kind === 'markdown';

  return {
    id: `artifact:${artifact.path}`,
    version: String(artifact.updatedAt),
    kind,
    title: artifact.title,
    path,
    shown: shown(path),
    line: null,
    changed: artifact.updatedAt,
    contents: doc?.text ?? null,
    markdown: kind === 'markdown' ? doc?.html : undefined,
    ...(read ? {} : { rawUrl: url }),
    note: kind !== 'code' ? null : doc === undefined ? 'Loading…' : doc.text == null ? 'This artifact could not be read.' : null,
    open: artifact.type === 'markdown' ? 'window' : { href: url },
    artifact: artifact.path,
  };
}
