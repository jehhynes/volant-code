import { SETUP } from '@volant/shared/routes/pageEvents';
import type { Config } from '../settings/config.js';
import type { PageStateQueries } from '../db/pageState.js';
import type { PageEvents } from '../page/pageEvents.js';

/** The `pagePrefs` entry a new install holds while the page offers setup by itself. */
const OFFERED = 'setup-offered';

/** Whether settings.json holds work of the operator's: a source or a playbook. */
const configured = ({ settings, playbooks }: Pick<Config, 'settings' | 'playbooks'>): boolean => Object.keys(settings.sources).length > 0 || playbooks.size > 0;

/**
 * Whether the page opens Connect your process by itself: from a new install's first start until setup was started or skipped, or settings.json
 * holds a source or a playbook. Every page hears of it; only this computer's shows the dialog.
 */
export class SetupOffer {
  constructor(
    private readonly store: Pick<PageStateQueries, 'pagePref' | 'setPagePref' | 'dropPagePref'>,
    private readonly pageEvents: Pick<PageEvents, 'register' | 'pages' | 'notify'>,
    config: Pick<Config, 'settings' | 'playbooks'>,
    newInstall: boolean,
  ) {
    if (newInstall) store.setPagePref(OFFERED, '1');
    this.reloaded(config);
    pageEvents.register({ hello: () => ({ setup: this.offered() }) });
  }

  offered(): boolean {
    return this.store.pagePref(OFFERED) !== null;
  }

  /** Settings were read: one with a source or a playbook ends the offer. */
  reloaded(config: Pick<Config, 'settings' | 'playbooks'>): void {
    if (configured(config)) this.end();
  }

  end(): void {
    if (!this.offered()) return;

    this.store.dropPagePref(OFFERED);
    for (const key of this.pageEvents.pages()) this.pageEvents.notify(key, SETUP, { offered: false });
  }
}
