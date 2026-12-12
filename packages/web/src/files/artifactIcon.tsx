// An artifact's type, by what the file is and how the page shows it, which the page shows in place of the kind its session gave it, and its file
// type icon, the same in its tab, More, its head and its card.
import type { VNode } from 'preact';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import { artifactKind } from './artifactFiles.js';
import { FileIcon } from './fileIcons.js';
import { rendererOf } from './fileRenderers.js';

/** An artifact's type as the page names it, and its codicon: its renderer's (`FileRenderer`). */
export function artifactType(artifact: ArtifactView): { name: string; icon: string } {
  const { label, icon } = rendererOf(artifactKind(artifact));

  return { name: label, icon };
}

/** The path an artifact's file type icon is picked by: an external artifact's real path, else its place in the artifact folder. */
export const artifactIconPath = (artifact: ArtifactView): string => artifact.file ?? artifact.path;

/** An artifact's file type icon, named by its type for screen readers, for where nothing else around it names the type. */
export function ArtifactFileIcon({ artifact }: { artifact: ArtifactView }): VNode {
  return <FileIcon path={artifactIconPath(artifact)} name={artifactType(artifact).name} className="artifact-type" />;
}

/** An artifact's type icon: named by its type where `named`, as where nothing else around it names the type, else hidden from screen readers. */
export function ArtifactIcon({ artifact, named = false }: { artifact: ArtifactView; named?: boolean }): VNode {
  const { name, icon } = artifactType(artifact);

  return named ? <span class={`codicon codicon-${icon} artifact-type`} role="img" aria-label={name} title={name}></span> : <span class={`codicon codicon-${icon} artifact-type`} aria-hidden="true"></span>;
}
