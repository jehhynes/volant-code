import type { ModelPreference } from '@volant/shared/models';
import type { HarnessDescriptor, HarnessList } from '@volant/shared/routes/newSessionRoutes';
import type { SessionMode } from '@volant/shared/sessionMode';

/**
 * New session in this work item…'s choices: the work item its session will start in, the shown session's harness it inherits, the model choice
 * and mode, and the harnesses the server offers (null while they load). Its text, its opId and whether it is on its way are the composer draft's
 * (`ShownDraft`).
 */
export interface NewDraft {
  readonly workItemId: string;
  /** The harness of the session shown when the draft opened, which it inherits while offered; '' for none. */
  readonly preset: string;
  /** The Harness and model chip's choice; {} to inherit. */
  readonly choice: Readonly<ModelPreference>;
  /** The mode chosen with Runs as for this start, never kept; '' for the harness's default. */
  readonly mode: SessionMode | '';
  readonly listed: {
    readonly harnesses: ReadonlyArray<Readonly<HarnessDescriptor>>;
    /** The harness the draft inherits: the shown session's while offered, else the default while Ready, else the first Ready one (`harnessChoice`). */
    readonly base: string;
    /** Why the shown session's harness is not the one inherited, and which is; null when it is. */
    readonly baseNote: string | null;
    readonly lists: Readonly<NonNullable<HarnessList['lists']>>;
    readonly defaults: Readonly<NonNullable<HarnessList['defaults']>>;
    /** For each offered harness whose modes switch, the mode its setting gives a new session; null for any other. */
    readonly modes: HarnessList['modes'];
    /** An offered harness's warning, such as a Signed out one's. */
    readonly warnings: Readonly<Record<string, string>>;
    /** Why no harness is offered; null when one is. */
    readonly error: string | null;
  } | null;
}
