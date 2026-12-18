import type { ModelPreference } from '@volant/shared/models';
import type { HarnessDescriptor, HarnessList } from '@volant/shared/routes/newSessionRoutes';
import type { StartDraft } from '@volant/shared/routes/startDraftRoutes';

/**
 * New session in this work item…'s choices: the work item its session will start in, the shown session's harness it inherits, the model choice,
 * and the harnesses the server offers (null while they load). Its text, its opId and whether it is on its way are the composer draft's
 * (`ShownDraft`).
 */
export interface NewDraft {
  readonly workItemId: string;
  /** The harness of the session shown when the draft opened, which it inherits while offered; '' for none. */
  readonly preset: string;
  /** The permission mode of the session shown when the draft opened, which it starts in; null for none. */
  readonly carried: string | null;
  /** The work item's start draft, whose pending choice and playbook's Run as or own choice the chip inherits, or why it was not read; null while it is read. */
  readonly inherits: { readonly answer: Readonly<StartDraft> | null; readonly error: string | null } | null;
  /** The Model and harness chip's choice; {} to inherit. */
  readonly choice: Readonly<ModelPreference>;
  readonly listed: {
    readonly sessionFiles?: boolean;
    readonly harnesses: ReadonlyArray<Readonly<HarnessDescriptor>>;
    /** The harness the draft inherits: the shown session's while offered, else the default while Ready, else the first Ready one (`harnessChoice`). */
    readonly base: string;
    /** Why the shown session's harness is not the one inherited, and which is; null when it is. */
    readonly baseNote: string | null;
    readonly lists: Readonly<NonNullable<HarnessList['lists']>>;
    readonly defaults: Readonly<NonNullable<HarnessList['defaults']>>;
    /** Whether the selector offers the effort levels above High (`ui.extremeEffort`). */
    readonly extremeEffort?: boolean;
    /** An offered harness's warning, such as a Signed out one's. */
    readonly warnings: Readonly<Record<string, string>>;
    /** Why no harness is offered; null when one is. */
    readonly error: string | null;
  } | null;
}
