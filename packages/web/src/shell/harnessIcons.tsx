import type { HarnessDescriptor } from '@volant/shared/routes/newSessionRoutes';

/**
 * A session's harness as its mark, with its name as the tooltip and the accessible name; a harness with no descriptor as its ID in text; an
 * absent one, as a conversation without a session has, as nothing.
 */
export function HarnessMark({ harness, mark, class: className = 'harness' }: { harness: string | undefined | null; mark: Omit<HarnessDescriptor, 'id'> | undefined; class?: string }) {
  if (harness === undefined || harness === null || harness === '') {
    return null;
  }

  if (mark === undefined) {
    return (
      <span class={className} data-tip="The session's harness">
        {harness}
      </span>
    );
  }

  const color = mark.color;
  const style = color && /^#[a-f0-9]{6}$/i.test(color.light) && /^#[a-f0-9]{6}$/i.test(color.dark) ? `--harness-color: light-dark(${color.light}, ${color.dark})` : undefined;

  return (
    <span class={className} role="img" style={style} data-tip={mark.label} aria-label={mark.label}>
      <svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" focusable="false">
        <path fill="currentColor" d={mark.icon} />
      </svg>
    </span>
  );
}
