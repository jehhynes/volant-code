/**
 * A reply's body as the web page draws it: its primary response at the size of the operator's messages, then its details at the theme's text
 * size (bubbles.css).
 */
import type { ComponentChild } from 'preact';

/** A part of a reply's text drawn as Markdown. */
export type MarkdownPart = (text: string) => ComponentChild;

/** The text after a reply's primary response, its details; null when the reply does not start with it, as an older reply's `[speak]` passage. */
export function detailsOf(opening: string, primary: string): string | null {
  const start = opening.trimStart();

  return start.startsWith(primary.trim()) ? start.slice(primary.trim().length) : null;
}

/** Whether a reply has text besides its primary response, which focused mode folds. */
export function hasDetails(opening: string, primary: string): boolean {
  return opening.trim() !== primary.trim();
}

/**
 * A reply's body: only the primary response while folded (focused mode), else the primary response and then the details. A reply that does not
 * start with its primary response, or that has none (null), as one still being written, shows whole as its primary response, so no text shows twice
 * and none moves once its primary response is known.
 */
export function ReplyBody({ opening, primary, folded, markdown }: { opening: string; primary: string | null; folded: boolean; markdown: MarkdownPart }) {
  if (folded && primary !== null) {
    return <div class="reply-primary">{markdown(primary)}</div>;
  }

  const details = primary === null ? null : detailsOf(opening, primary);

  if (primary === null || details === null) {
    return <div class="reply-primary">{markdown(opening)}</div>;
  }

  return (
    <>
      <div class="reply-primary">{markdown(primary)}</div>
      {details.trim() === '' ? null : <div class="reply-details">{markdown(details)}</div>}
    </>
  );
}

/** The details a folded reply leaves out, for its fade; null with none. */
export function DetailsPreview({ opening, primary, markdown }: { opening: string; primary: string; markdown: MarkdownPart }) {
  const details = detailsOf(opening, primary) ?? '';

  return details.trim() === '' ? null : <div class="reply-details">{markdown(details)}</div>;
}
