import type { HarnessInstructions } from '@volant/domain/contract/harness';

/** What a Codex session is told beyond the shared conversation rules: how the composer's file mentions read. */
export const CODEX_INSTRUCTIONS: HarnessInstructions = {
  view: '- In a message, `@path` or `@"path with spaces"` names a file to read when needed; an image mention arrives attached.',
};
