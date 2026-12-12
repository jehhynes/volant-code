// A harness's detection status, which the domain's start rules and the route schemas both read.

/**
 * What detection last found for a harness: Ready, Not found, Outdated (older than the oldest version its module supports), Signed out, Off (the
 * operator's switch), Checking (no result yet) or Error (its program did not answer its version).
 */
export const HARNESS_STATUSES = ['checking', 'ready', 'not-found', 'outdated', 'signed-out', 'off', 'error'] as const;
export type HarnessStatus = (typeof HARNESS_STATUSES)[number];
