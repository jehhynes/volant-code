// What the page shows of its connection: a dot in the heads, a banner once offline, and a screen in the page's place when it never connected
// or is signed out. Nothing changes during the grace period.
import type { VNode } from 'preact';
import { timeAt } from '../language/pageTexts.js';
import { DEVICE_OFF } from '@volant/shared/routes/deviceRoutes';
import type { ConnectionState, Outdated } from './connection.js';

/** How long offline before the dot turns from amber to gray. */
export const GRAY_MS = 60_000;

/** The connection as the page draws it. */
export interface ConnectionView {
  readonly state: ConnectionState;
  readonly since: number;
  readonly lastLiveAt: number | null;
  readonly nextAt: number | null;
  /** The server's build, once it runs another than the page's. */
  readonly update: string | null;
  /** For an incompatible environment, which computer to update. */
  readonly outdated: Outdated | null;
  /** Whether the server said the page is on its computer; null before it answered. */
  readonly local: boolean | null;
  /** Whether `signedOut` is because Devices turned this device off; absent for false. */
  readonly deviceOff?: boolean;
}

/** The dot's color and words: none before the page first connected. */
export interface DotView {
  tone: 'live' | 'waiting' | 'off';
  label: string;
}

const clock = (at: number): string => timeAt(at, Date.now());

export function dotView(view: ConnectionView, now: number): DotView | null {
  if (view.state === 'connecting') {
    return null;
  }

  if (view.state === 'live' || view.state === 'reconnecting') {
    return { tone: 'live', label: 'Connected' };
  }

  if (view.state === 'signedOut') {
    return { tone: 'off', label: view.deviceOff === true ? 'Turned off' : 'Signed out' };
  }

  return now - view.since < GRAY_MS ? { tone: 'waiting', label: 'Offline. Reconnecting…' } : { tone: 'off', label: 'Offline' };
}

export function ConnectionDot({ dot }: { dot: DotView | null | undefined }): VNode | null {
  return dot == null ? null : <span class={`conn-dot ${dot.tone}`} role="img" data-tip={dot.label} aria-label={dot.label}></span>;
}

/** When the next attempt runs, in words. */
function retryText(view: ConnectionView, now: number): string {
  return view.nextAt === null ? 'Trying now…' : `Trying again in ${Math.max(1, Math.ceil((view.nextAt - now) / 1000))} s.`;
}

/**
 * Over the list and the conversation once a page that was live is offline: what it shows is as it was when the connection was lost, and the
 * countdown to the next attempt, outside the status so a screen reader does not read each second; Retry tries now, busy while an attempt runs.
 */
export function renderBanner(view: ConnectionView, now: number, retry: () => void): VNode | null {
  if (view.state !== 'offline' || view.lastLiveAt === null) {
    return null;
  }

  return (
    <div class="conn-banner">
      <span class="conn-banner-text">
        <span role="status">Offline. Showing what was here at {clock(view.lastLiveAt)}.</span> <span class="conn-next">{retryText(view, now)}</span>
      </span>
      <button type="button" class="conn-retry" data-action="conn-retry" aria-busy={view.nextAt === null ? 'true' : undefined} onClick={retry}>
        Retry
      </button>
    </div>
  );
}

/**
 * In the page's place: Can't reach Volant Code while a page that never connected is offline, with Start Volant Code on this computer only, which
 * can start it; Signed out once the server says this browser's sign-in is gone, with Pair again away from this computer; Turned off, with Try
 * again, once it says Devices turned this device off, which keeps its sign-in. Both buttons reload the page, which the server answers with the
 * pairing page or lets in, and show a spinner until then. No work items show on any, since the page keeps none.
 */
export function renderScreen(view: ConnectionView, local: boolean, now: number, retry: () => void, reload: () => void): VNode | null {
  if (view.state === 'signedOut') {
    const off = view.deviceOff === true;

    return (
      <div class="conn-screen" role="alert">
        <div class="conn-screen-body">
          <img class="conn-screen-icon" src="icons/icon-48.png" srcset="icons/icon-96.png 2x, icons/icon-144.png 3x" alt="" width="48" height="48" />
          <h2>{off ? 'Turned off' : 'Signed out'}</h2>
          <p>{off ? `${DEVICE_OFF} Turn it on there, then try again.` : local ? 'This browser is signed out. Run node ~/.volant/server.js web on this computer and open the link it prints.' : 'This device is signed out. Pair it again to continue.'}</p>
          {local && !off ? null : (
            <button
              type="button"
              class="conn-primary"
              onClick={(event) => {
                event.currentTarget.setAttribute('aria-busy', 'true');
                reload();
              }}
            >
              {off ? 'Try again' : 'Pair again'}
            </button>
          )}
        </div>
      </div>
    );
  }

  if (view.state !== 'offline' || view.lastLiveAt !== null) {
    return null;
  }

  return (
    <div class="conn-screen" role="alert">
      <div class="conn-screen-body">
        <img class="conn-screen-icon" src="icons/icon-48.png" srcset="icons/icon-96.png 2x, icons/icon-144.png 3x" alt="" width="48" height="48" />
        <h2>The server is not reachable</h2>
        <p class="conn-screen-status">{retryText(view, now)}</p>
        <button type="button" class="conn-primary" data-action="conn-retry" aria-busy={view.nextAt === null ? 'true' : undefined} onClick={retry}>
          Try now
        </button>
        {local ? (
          <p class="conn-screen-start">
            <a href="volant:start">Start Volant Code</a>
          </p>
        ) : null}
      </div>
    </div>
  );
}
