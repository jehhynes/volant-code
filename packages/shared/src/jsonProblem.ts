/** Why `file` is no JSON, from its parser's `message`: where only, since the message quotes the text, which can hold a key. */
export function jsonProblem(file: string, message: string): string {
  const at = /line \d+ column \d+|position \d+/.exec(message)?.[0];

  return `${file} is not valid JSON${at === undefined ? '' : ` at ${at}`}.`;
}
