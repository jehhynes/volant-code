/** A one-shot `exec` that reads and writes nothing: the read-only sandbox, never asking. */
export const READ_ONLY_ARGS = ['-c', 'approval_policy="never"', '-c', 'sandbox_mode="read-only"'];

/** A TOML basic string. JSON's escapes are valid TOML, except that TOML also forbids a raw DEL. */
export function tomlString(text: string): string {
  return JSON.stringify(text).replaceAll('\u007f', '\\u007F');
}

/**
 * A prompt that starts with a skill invocation, `/<name>`, starts with `$<name>` instead: Codex injects a `$` skill, while it
 * reads a `/` skill only if the model chooses to and its sandbox allows the read. A path has a second slash.
 */
export function codexPrompt(prompt: string): string {
  return prompt.replace(/^\/([A-Za-z0-9][\w:-]*)(?=\s|$)/, '$$$1');
}
