import type { SessionMode } from '@volant/shared/sessionMode';
import type { ModelShown } from '../list/modelSelect.js';

/**
 * New session in this work item…'s draft: the work item its session will start in, the harness and model chosen, the harnesses installed
 * with their models (null and empty while they load), the opId its send keeps across retries so the server starts one session, and whether
 * that send waits for its answer.
 */
export interface NewDraft extends ModelShown {
  readonly workItemId: string;
  /** For each installed harness whose modes switch, the mode its setting gives a new session; null for any other. */
  readonly modes: Readonly<Record<string, { default: SessionMode } | null>>;
  /** The mode chosen, or '' for the harness's default. */
  readonly mode: SessionMode | '';
  /** An offered harness's warning, such as a Signed out one's, by ID, which shows when the draft takes that harness. */
  readonly warnings: Readonly<Record<string, string>>;
  readonly opId: string;
  readonly sending: boolean;
}
