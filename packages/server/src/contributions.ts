import type { LinkKinds } from '@volant/domain/links/linkKinds';
import type { HarnessContributions } from '@volant/domain/contract/harness';
import type { HolderLookup } from '@volant/holder';
import type { WorkActions } from './work-item-actions/workActions.js';

/**
 * What the composition root registers besides its sources and code hosts: the harnesses sessions run in, the link kinds that name links and the
 * work item actions rows offer. One value, which the root gives the server and the snapshot worker it runs alike, so both threads show the same.
 */
export interface Contributions {
  /** In registration order; the first is the default `models.default.harness`. */
  harnesses: HarnessContributions<HolderLookup>;
  /** In the order a URL is tried. */
  linkKinds: LinkKinds;
  /** In menu order. */
  workActions: WorkActions;
}
