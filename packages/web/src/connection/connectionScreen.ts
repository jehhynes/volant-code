// The connection as the page draws it: the banners and the screen in the page's place, each in its own host, Update ready in the toast, and
// the root's `stale` and `unreachable` classes.
import { createPortal } from 'preact';
import type { ComponentChild } from 'preact';
import { useLayoutEffect, useState } from 'preact/hooks';
import { t } from '../language/pageTexts.js';
import type { Frame } from '../shell/shell.js';
import type { Toast } from '../shell/toast.js';
import type { ConnectionSlice } from './connectionSlice.js';
import { renderBanner, renderScreen } from './connectionView.js';

export interface ConnectionScreen {
  /** In the page's tree: the banners and the screen; what the page shows dims while it is stale. */
  Screen(): ComponentChild;
}

export function connectionScreen(root: HTMLElement, hosts: Pick<Frame, 'banners' | 'connection'>, link: Pick<ConnectionSlice, 'view' | 'local' | 'reload' | 'retryNow'>, toast: Pick<Toast, 'show' | 'clear'>, now: () => number): ConnectionScreen {
  /** Retry and Try now: the connection tries at once. */
  const retryNow = (): void => link.retryNow();

  return {
    Screen: () => {
      const shown = link.view();
      const at = now();
      const screen = renderScreen(shown, link.local(), at, retryNow, () => link.reload());
      const offline = shown.state === 'offline';
      const stale = offline && shown.lastLiveAt !== null;
      const signedOut = shown.state === 'signedOut';
      const [, tick] = useState(0);

      // The countdown to the next attempt is drawn again each second while offline.
      useLayoutEffect(() => {
        if (!offline) return undefined;

        const timer = setInterval(() => tick((count) => count + 1), 1_000);

        return () => clearInterval(timer);
      }, [offline]);
      // The server runs another build: the page reloads only when asked, so nothing typed, picked or playing is lost by surprise. The card
      // stays until dismissed, and comes again only for a newer build; signed out, the screen in the page's place says what to do instead.
      useLayoutEffect(() => {
        if (signedOut) toast.clear('primary');
        else if (shown.update !== null) toast.show(t('app.connection.updateReady.status'), 'primary', { action: { label: t('common.reload.label'), run: () => link.reload(), stays: true }, icon: 'sync', sticky: true });
      }, [shown.update, signedOut]);
      useLayoutEffect(() => {
        root.classList.toggle('stale', stale);
        root.classList.toggle('unreachable', screen !== null);
      }, [stale, screen !== null]);
      return [...hosts.banners.map((host) => createPortal(renderBanner(shown, at, retryNow), host)), createPortal(screen, hosts.connection)];
    },
  };
}
