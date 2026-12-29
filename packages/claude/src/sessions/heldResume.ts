import { t } from '@volant/shared/language/serverTexts';
import { HeldResume as CoreHeldResume } from '@volant/core/sessions/heldResume';
import type { HeldResumePorts as CoreHeldResumePorts } from '@volant/core/sessions/heldResume';
import type { HolderLookup } from '@volant/holder';
import { isHeld } from './record.js';

/** The ports resuming a held Claude session uses. */
export interface HeldResumePorts extends Omit<CoreHeldResumePorts, 'held' | 'notHeld' | 'holder'> {
  /** The running holder; with `start`, one is started when none runs. */
  holder(start: boolean): Promise<HolderLookup>;
}

/** Resumes held Claude sessions; one an earlier server did not hold is refused with why. */
export class HeldResume extends CoreHeldResume {
  constructor(ports: HeldResumePorts) {
    super({ ...ports, held: isHeld, notHeld: t('harness.notHeld.note') });
  }
}
