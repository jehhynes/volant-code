// The file viewer's renderers: one per kind of file the viewer draws, with the type its head names,
// its tools and its body. A reader names the renderer for the file it read (`ViewKind`); the viewer asks the renderer and tests no kind.
import type { PlainKey } from '@volant/shared/language/texts';
import type { VNode } from 'preact';
import { t } from '../language/pageTexts.js';
import type { Markup } from '../markdown/markdown.js';
import { trusted } from '../markdown/trusted.js';
import { MarkdownBody } from '../markdown/markdownLinks.js';

/** What a renderer's body draws: the file's name, Markdown's preview, already rendered with the reader's links, and the address of its bytes. */
export interface BodyInput {
  name: string;
  /** Markdown's preview, undefined while it is read, null when it could not be. */
  html?: Markup | null | undefined;
  rawUrl?: string | undefined;
}

/** How the viewer draws one kind of file. */
export interface FileRenderer {
  /** The key of the type the head names, for screen readers and as a tooltip, and its codicon. */
  readonly label: PlainKey;
  readonly icon: string;
  /** Drawn by the diff viewer's file view, with Wrap and Quote. */
  readonly code?: true;
  /** Has Source, which shows its text as code in place of its body. */
  readonly source?: true;
  /** Its body loads the file's bytes by their own address (`rawUrl`). */
  readonly raw?: true;
  /** Its body as the page draws it; a kind without one says it cannot be shown. */
  body?(input: BodyInput): VNode;
}

/**
 * A picture, an SVG artifact's too, which runs none of its scripts drawn as one; a press or Enter opens it in the picture viewer
 * (`view-picture`, pageFeatures.ts).
 */
const picture = ({ name, rawUrl }: BodyInput): VNode => <img class="media" alt={name} src={rawUrl} role="button" tabIndex={0} data-tip={t('conversation.attach.picture.tip')} data-action="view-picture" />;

/** A page, in a frame sandboxed to scripts with an opaque origin, so its scripts reach neither the page nor the network. */
const frame = ({ name, rawUrl }: BodyInput): VNode => <iframe class="artifact-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" src={rawUrl} title={name}></iframe>;

/** The renderers by the kind a reader names. */
export const FILE_RENDERERS = {
  code: { label: 'files.type.code.label', icon: 'file-text', code: true },
  markdown: {
    label: 'files.type.markdown.label',
    icon: 'markdown',
    source: true,
    body: ({ html }) => <MarkdownBody class="artifact-doc md-doc body">{html === undefined ? <p class="empty">{t('common.loading.status')}</p> : html === null ? <p class="empty">{t('files.fileUnread.error')}</p> : trusted(html)}</MarkdownBody>,
  },
  image: { label: 'files.type.picture.label', icon: 'file-media', raw: true, body: picture },
  pdf: { label: 'files.type.pdf.label', icon: 'file-pdf', raw: true, body: ({ name, rawUrl }) => <iframe class="artifact-frame artifact-pdf" referrerpolicy="no-referrer" src={rawUrl} title={name}></iframe> },
  html: { label: 'files.type.html.label', icon: 'globe', raw: true, body: frame },
  svg: { label: 'files.type.picture.label', icon: 'file-media', raw: true, body: picture },
  audio: { label: 'files.type.audio.label', icon: 'unmute', raw: true, body: ({ rawUrl }) => <audio class="media" controls preload="metadata" src={rawUrl}></audio> },
  video: { label: 'files.type.video.label', icon: 'device-camera-video', raw: true, body: ({ rawUrl }) => <video class="media" controls preload="metadata" src={rawUrl}></video> },
  none: { label: 'files.type.other.label', icon: 'file-binary' },
} as const satisfies Record<string, FileRenderer>;

/** The kind of file a reader names, by which the viewer finds its renderer. */
export type ViewKind = keyof typeof FILE_RENDERERS;

/** The renderer of a kind. */
export const rendererOf = (kind: ViewKind): FileRenderer => FILE_RENDERERS[kind];
