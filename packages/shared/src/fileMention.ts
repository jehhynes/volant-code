/** The mention of a path as Claude Code writes it: `@path`, or `@"path"` for one with a space or a colon or an odd end; null for one with a quote. */
export function mentionOf(path: string): string | null {
  if (path === '' || /["\r\n]/.test(path)) {
    return null;
  }

  return !/[\s:]/.test(path) && /\w$/.test(path.replace(/\/+$/, '')) ? `@${path}` : `@"${path}"`;
}
