import type { HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';

/**
 * A session's harness as its mark, with its name as the accessible name and, unless `tip` is false, the tooltip; a harness with no descriptor as
 * its ID in text; an absent one, as a conversation without a session has, as nothing. `part` names it to a row's card (rowCard.tsx).
 */
export function HarnessMark({ harness, mark, class: className = 'harness', tip = true, part }: { harness: string | undefined | null; mark: Omit<HarnessDescriptor, 'id'> | undefined; class?: string; tip?: boolean; part?: string }) {
  if (harness === undefined || harness === null || harness === '') {
    return null;
  }

  if (mark === undefined) {
    return (
      <span class={className} data-tip={tip ? "The session's harness" : undefined} data-part={part}>
        {harness}
      </span>
    );
  }

  const color = mark.color;
  const style = color && /^#[a-f0-9]{6}$/i.test(color.light) && /^#[a-f0-9]{6}$/i.test(color.dark) ? `--harness-color: light-dark(${color.light}, ${color.dark})` : undefined;

  return (
    <span class={className} role="img" style={style} data-tip={tip ? mark.label : undefined} aria-label={mark.label} data-part={part}>
      <svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" focusable="false">
        <path fill="currentColor" d={mark.icon} />
      </svg>
    </span>
  );
}
