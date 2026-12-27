// Without the weekday `timeAt` gives, which a build's line has no room for (operator decision, 2026-12-27).
const AT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const AT_YEAR = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** An environment's build as its `hello` names it, with when it was packed or committed in this device's time zone, when the server knows. */
export function buildText(build: string, at: number | undefined, now = Date.now()): string {
  if (at === undefined) return build;

  return `${build} · ${(new Date(at).getFullYear() === new Date(now).getFullYear() ? AT : AT_YEAR).format(at)}`;
}
