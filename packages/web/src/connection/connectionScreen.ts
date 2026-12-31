// The connection as the page draws it: the banners and the screen in the page's place, each in its own host, Update ready in the toast, and
// the root's `stale`, `work-item-stale` and `unreachable` classes.
import { createPortal } from 'preact';
import type { ComponentChild } from 'preact';
import { useLayoutEffect, useState } from 'preact/hooks';
import { t } from '../language/pageTexts.js';
import type { Frame } from '../shell/shell.js';
import type { Toast } from '../shell/toast.js';
import type { ConnectionSlice } from './connectionSlice.js';
import { environmentName } from './environment.js';
import { renderBanner, renderEnvironmentBanner, renderScreen } from './connectionView.js';

export interface ConnectionScreen {
  /** In the page's tree: the banners and the screen; what the page shows dims while it is stale. `workItem`: a work item or its opening shows, with no other view over it. */
  Screen(props: { workItem: boolean }): ComponentChild;
}

/** `link` is the page's own environment's connection, `shown` the one of the environment that holds the work item shown, which may be the same. */
export function connectionScreen(root: HTMLElement, hosts: Pick<Frame, 'listBanner' | 'banners' | 'connection'>, link: Pick<ConnectionSlice, 'view' | 'local' | 'reload' | 'retryNow'>, shown: Pick<ConnectionSlice, 'environment' | 'view' | 'retryNow'>, toast: Pick<Toast, 'show' | 'clear'>, now: () => number): ConnectionScreen {
  /** Retry and Try now: the connection tries at once. */
  const retryNow = (): void => link.retryNow();

  return {
    Screen: ({ workItem }) => {
      const own = link.view();
      const at = now();
      const screen = renderScreen(own, link.local(), at, retryNow, () => link.reload());
      const offline = own.state === 'offline';
      const stale = offline && own.lastLiveAt !== null;
      // The page's own banner stands for both: with it offline, the page's network is the likely cause.
      const other = workItem && !offline && !shown.environment.own ? renderEnvironmentBanner(environmentName(shown.environment), shown.view(), at, () => shown.retryNow()) : null;
      const counting = offline || other !== null;
      const signedOut = own.state === 'signedOut';
      const [, tick] = useState(0);

      // The countdown to the next attempt is drawn again each second while a banner or the screen shows it.
      useLayoutEffect(() => {
        if (!counting) return undefined;

        const timer = setInterval(() => tick((count) => count + 1), 1_000);

        return () => clearInterval(timer);
      }, [counting]);
      // The server runs another build: the page reloads only when asked, so nothing typed, picked or playing is lost by surprise. The card
      // stays until dismissed, and comes again only for a newer build; signed out, the screen in the page's place says what to do instead.
      useLayoutEffect(() => {
        if (signedOut) toast.clear('primary');
        else if (own.update !== null) toast.show(t('app.connection.updateReady.status'), 'primary', { action: { label: t('common.reload.label'), run: () => link.reload(), stays: true }, icon: 'sync', sticky: true });
      }, [own.update, signedOut]);
      useLayoutEffect(() => {
        root.classList.toggle('stale', stale);
        root.classList.toggle('work-item-stale', other !== null);
        root.classList.toggle('unreachable', screen !== null);
      }, [stale, other !== null, screen !== null]);

      const banner = () => renderBanner(own, at, retryNow);

      return [createPortal(banner(), hosts.listBanner), ...hosts.banners.map((host) => createPortal(banner() ?? other, host)), createPortal(screen, hosts.connection)];
    },
  };
}
