import type { LinkCode, LinksView } from '@volant/shared/routes/linkRoutes';
import { timeAt } from '@volant/shared/time';
import type { Handlers } from '../settingsView.js';

/**
 * The link between environments as Settings shows it (docs/multi-environment.md § The link between servers): the environments paired with this
 * one, listed in Devices, and the pairing of a project that another environment manages, on that project's page.
 */
export interface LinkState {
  /** The links as the server last listed them, or null before Settings asked. */
  view: LinksView | null;
  /** The link code Pair an environment… shows, or null. */
  code: LinkCode | null;
  /** The code typed on each project's page, by project. */
  typed: Record<string, string>;
  /** Pair with an environment…'s address and code as typed, while its form shows; null while it does not. */
  pairAt: { address: string; code: string } | null;
  busy: boolean;
  error: string | null;
}

export const NO_LINKS = (): LinkState => ({ view: null, code: null, typed: {}, pairAt: null, busy: false, error: null });

function ErrorLine({ error }: { error: string | null }) {
  return error === null ? null : (
    <p class="settings-error" role="alert">
      {error}
    </p>
  );
}

/**
 * Devices' paired environments: each with its machine, its projects and when it last used its pairing, and Revoke; then Pair an environment….
 * Then the environments this one is paired with, each with Forget, and Pair with an environment…, by address and code.
 */
export function LinksBlock({ links, on }: { links: LinkState; on: Handlers }) {
  const code = links.code;
  const minutes = code === null ? 0 : Math.max(0, Math.ceil((code.expiresAt - Date.now()) / 60_000));
  const grants = links.view?.grants ?? null;
  const paired = links.view?.paired ?? null;
  const pairAt = links.pairAt;

  return (
    <div class="settings-links" data-key="settings-links">
      {grants === null ? (
        <p class="settings-help">Loading…</p>
      ) : grants.length === 0 ? (
        <p class="settings-help">No other environment is paired with this one.</p>
      ) : (
        <ul class="device-list">
          {grants.map((one) => (
            <li class="device" data-key={`link-${one.environment}`}>
              <span class="device-text">
                <span class="device-name">{one.machine}</span>
                <span class="device-detail">
                  Environment {one.environment}
                  {one.login === null ? ', a tagged machine' : ` as ${one.login}`}
                  {one.projects.length === 0 ? '' : ` · ${one.projects.join(', ')}`} · last used {timeAt(one.usedAt, Date.now())}
                </span>
              </span>
              <button type="button" class="dialog-button danger" title="End this environment's pairing, so its notices are refused" disabled={links.busy} onClick={() => on.revokeEnvironment(one.environment)}>
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" class="dialog-button emphasis" title="Show a one-time code another environment pairs with, for the projects this environment manages." disabled={links.busy} onClick={on.pairEnvironment}>
        {code === null ? 'Pair an environment…' : 'New code'}
      </button>
      {code === null ? null : (
        <div class="pair" data-key="link-code">
          <p class="settings-help">
            On the other environment's own computer, open Settings › Devices › Pair with an environment… and enter https://{code.host} and this code
            {code.projects.length === 0 ? '' : `, or enter the code in Settings › Projects › ${code.projects.join(', ')}`}:
          </p>
          <p class="pair-code">{code.code}</p>
          <p class="settings-help">{minutes > 0 ? `It works once, for ${minutes === 1 ? '1 more minute' : `${minutes} more minutes`}.` : 'It has expired. Choose New code.'}</p>
        </div>
      )}
      <h4 class="settings-subheading">This environment is paired with</h4>
      {paired === null ? null : paired.length === 0 ? (
        <p class="settings-help">No other environment.</p>
      ) : (
        <ul class="device-list">
          {paired.map((one) => (
            <li class="device" data-key={`paired-${one.environment}`}>
              <span class="device-text">
                <span class="device-name">{new URL(one.address).hostname.split('.')[0]}</span>
                <span class="device-detail">
                  {one.address} · environment {one.environment}
                  {one.projects.length === 0 ? '' : ` · ${one.projects.join(', ')}`} · paired {timeAt(one.pairedAt, Date.now())}
                </span>
              </span>
              <button type="button" class="dialog-button danger" title="Forget this pairing: this environment no longer relays pairing codes from it or sends it notices" disabled={links.busy} onClick={() => on.forgetEnvironment(one.environment)}>
                Forget
              </button>
            </li>
          ))}
        </ul>
      )}
      {pairAt === null ? (
        <button type="button" class="dialog-button emphasis" data-action="pair-at" title="Pair with another environment by its address and a code from Pair an environment… in its Settings › Devices" disabled={links.busy} onClick={on.openPairAt}>
          Pair with an environment…
        </button>
      ) : (
        <div class="pair-at" data-key="pair-at">
          <input class="settings-text" aria-label="Address of the other environment" placeholder="https://laptop.example.ts.net" type="url" spellcheck={false} value={pairAt.address} onInput={(event) => on.typePairAt('address', (event.currentTarget as HTMLInputElement).value)} />
          <input class="settings-text" aria-label="Code from the other environment" placeholder="ABCD-EFGH" autocomplete="one-time-code" spellcheck={false} value={pairAt.code} onInput={(event) => on.typePairAt('code', (event.currentTarget as HTMLInputElement).value)} />
          <button type="button" class="dialog-button" disabled={links.busy} onClick={on.cancelPairAt}>
            Cancel
          </button>
          <button type="button" class="dialog-button emphasis" disabled={links.busy || pairAt.address.trim() === '' || pairAt.code.trim() === ''} onClick={on.pairAt}>
            Pair
          </button>
        </div>
      )}
      <ErrorLine error={links.error} />
    </div>
  );
}

/** A project another environment manages: whether this environment is paired with it, its waiting notices, and the code entry to pair. */
export function ProjectLinkBlock({ links, project, on }: { links: LinkState; project: string; on: Handlers }) {
  const peer = links.view?.peers.find((one) => one.project === project) ?? null;
  const typed = links.typed[project] ?? '';

  if (links.view === null) {
    return links.error === null ? (
      <p class="settings-help">Loading…</p>
    ) : (
      <div class="settings-links" data-key="settings-project-link">
        <ErrorLine error={links.error} />
        <button type="button" class="dialog-button" disabled={links.busy} onClick={on.reloadLinks}>
          Try again
        </button>
      </div>
    );
  }

  if (peer === null) {
    return <p class="settings-help">Save the managing environment first.</p>;
  }

  const waiting = peer.waiting === 0 ? null : `${peer.waiting === 1 ? '1 notice waits' : `${peer.waiting} notices wait`}${peer.lastError === null ? '.' : `: ${peer.lastError}`}`;

  return (
    <div class="settings-links" data-key="settings-project-link">
      <p class="settings-help">
        {peer.paired ? `Paired with environment ${peer.manager}${peer.address === null ? '' : ` at ${peer.address}`}, which is told of the work started here.` : `Not paired with environment ${peer.manager}${peer.address === null ? '' : ` at ${peer.address}`}. Work started here still runs; the notices that tell it wait for the pairing.`}
      </p>
      {waiting === null ? null : <p class="settings-help">{waiting}</p>}
      {peer.paired ? (
        <button type="button" class="dialog-button danger" title="Forget this pairing; pair again with a new code" disabled={links.busy} onClick={() => on.forgetPairing(project)}>
          Forget pairing
        </button>
      ) : (
        <div class="pair-address">
          <input
            class="settings-text"
            aria-label="Code from the managing environment"
            placeholder="ABCD-EFGH"
            autocomplete="one-time-code"
            spellcheck={false}
            value={typed}
            onInput={(event) => on.typeLinkCode(project, (event.currentTarget as HTMLInputElement).value)}
          />
          <button type="button" class="dialog-button emphasis" title="Pair with the managing environment by the code from Pair an environment in its Settings › Devices" disabled={links.busy || typed.trim() === ''} onClick={() => on.pairWith(project)}>
            Pair
          </button>
        </div>
      )}
      <ErrorLine error={links.error} />
    </div>
  );
}
