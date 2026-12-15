import type { HarnessInstructions } from '@volant/domain/contract/harness';

/** What a Claude session is told beyond the shared conversation rules: nothing. */
export const CLAUDE_INSTRUCTIONS: HarnessInstructions = { view: null };
