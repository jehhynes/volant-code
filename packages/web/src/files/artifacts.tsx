// An open artifact, in the tab strip or the column right of the conversation, as the file viewer (fileView.tsx) draws it.
import { t } from '../language/pageTexts.js';
import type { Markup } from '../markdown/markdown.js';
import { artifactKind, artifactUrl } from './artifactFiles.js';
import { versioned } from './localLinks.js';
import type { FileSpec } from './fileView.js';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import type { PageKey } from '../connection/environment.js';

/** An artifact's file's full path: its own where it is outside the artifact folder, else in `artifactsDir`. */
export function artifactFullPath(artifact: ArtifactView, artifactsDir: string | null): string {
  const folder = (artifactsDir ?? '').replaceAll('\\', '/').replace(/\/$/, '');

  return (artifact.file ?? (folder === '' ? artifact.path : `${folder}/${artifact.path}`)).replaceAll('\\', '/');
}

/**
 * An open artifact as the file viewer shows it: a page or an SVG in a frame sandboxed to scripts with
 * an opaque origin, pictures, recordings and videos in the page, Markdown as the page drew it from its text (`doc`, undefined while it loads),
 * text, data and code in the diff viewer's file mode, and for anything else a note that it cannot be shown. Each version loads its files again
 * (`?v=`). Its path is its real path, an external artifact's `file` or its place in `artifactsDir`, which the head shows by `shown`.
 */
export function artifactFileSpec(key: PageKey, artifact: ArtifactView, doc: { html: Markup | null | undefined; text?: string | null | undefined } | undefined, artifactsDir: string | null, shown: (path: string) => string = (path) => path): FileSpec {
  const kind = artifactKind(artifact);
  const url = versioned(artifactUrl(key, artifact.path), artifact.updatedAt);
  const path = artifactFullPath(artifact, artifactsDir);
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
    note: kind !== 'code' ? null : doc === undefined ? t('common.loading.status') : doc.text == null ? t('files.artifactUnread.error') : null,
    open: artifact.type === 'markdown' ? 'window' : { href: url },
    artifact: artifact.path,
  };
}
