/** A string matched literally inside a regular expression. */
function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The pattern of the commands a session may run without a prompt: Volant Code's report and session commands for this session, as its contract
 * writes them (`<node> "<Volant Code folder>/server.js" report <command> <session> <arguments>`, or `session <start|new|send|stop|list> <session>
 * <arguments>`), anchored at both ends. `agy` matches a rule against
 * the whole command line without splitting it, and the agent's shell is PowerShell (AG23), so each argument is a double-quoted string with none of
 * the double quotes PowerShell ends a string at (`"` and the typographic `“`, `”`, `„`), `` ` `` or `$`, which it would expand, or a line break,
 * after which PowerShell runs the next line as a command, or a bare word of characters that start no operator, splat, expansion or comment (`#`,
 * which would hide the rest of the line and let a line break inside a later quote start a command); anything else,
 * such as an appended `; command`, `| pipe` or `$(…)`, falls outside the rule and gets `agy`'s own prompt.
 */
export function reportPattern(nodePath: string, volantFolder: string, sessionId: string): string {
  const folder = volantFolder.replaceAll('\\', '/');

  return `^${literal(nodePath)} "${literal(folder)}/server\\.js" (report [a-z][a-z-]*|session (start|new|send|stop|list)) ${literal(sessionId)}( ("[^"“”„\`$\\r\\n]*"|[A-Za-z0-9_./:,+=-]+))*$`;
}

/** The `permissions.allow` rule of a launch's `--settings`, which lets exactly the report and session commands run without a prompt. */
export function reportRule(nodePath: string, volantFolder: string, sessionId: string): string {
  return `command(regex:${reportPattern(nodePath, volantFolder, sessionId)})`;
}
