import type { LinkCode, LinksView } from '@volant/shared/routes/linkRoutes';
import { timeAt } from '@volant/shared/time';
import { CopyValue } from '../../dialogs/copyValue.js';
import type { Handlers } from '../settingsView.js';

/**
 * The link between environments as Settings shows it (docs/multi-environment.md § The link between servers): the environments paired with this
 * one, listed in Devices, and the pairing of a project that another environment manages, on that project's General page.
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
 * Devices' environments that reach this one: each with its machine, its projects and when it last used its pairing, and Revoke; then Pair an
 * environment…. Then the environments this one reaches, each with Forget, and Pair with an environment…, by address and code. Each row's
 * environment ID is its tooltip, since its machine heads it. `name` gives a project's name by its key.
 */
export function LinksBlock({ links, on, name }: { links: LinkState; on: Handlers; name: (key: string) => string }) {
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
            <li class="device" data-key={`link-${one.environment}`} title={`Environment ${one.environment}`}>
              <span class="device-text">
                <span class="device-name">{one.machine}</span>
                <span class="device-detail">
                  As {one.login}
                  {one.projects.length === 0 ? '' : ` · ${one.projects.map(name).join(', ')}`} · last used {timeAt(one.usedAt, Date.now())}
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
        // Done or Esc hides the code; Esc there never closes Settings.
        <div class="pair" data-key="link-code" onKeyDown={(event) => event.key === 'Escape' && (event.preventDefault(), event.stopPropagation(), on.closeLinkCode())}>
          <p class="settings-help">
            On the other environment's own computer, open Settings › Devices › Pair with an environment… and enter this address and code
            {code.projects.length === 0 ? '' : `, or enter the code on the General page of ${code.projects.map(name).join(', ')} in its Settings`}:
          </p>
          <CopyValue value={`https://${code.host}`} label="the address" />
          <p class="pair-code">{code.code}</p>
          <p class="settings-help">{minutes > 0 ? `It works once, for ${minutes === 1 ? '1 more minute' : `${minutes} more minutes`}.` : 'It has expired. Choose New code.'}</p>
          <button type="button" class="dialog-button" data-action="link-code-done" onClick={on.closeLinkCode}>
            Done
          </button>
        </div>
      )}
      <h4 class="settings-subheading">Environments this one reaches</h4>
      {paired === null ? null : paired.length === 0 ? (
        <p class="settings-help">No other environment.</p>
      ) : (
        <ul class="device-list">
          {paired.map((one) => (
            <li class="device" data-key={`paired-${one.environment}`} title={`Environment ${one.environment}`}>
              <span class="device-text">
                <span class="device-name">{new URL(one.address).hostname.split('.')[0]}</span>
                <span class="device-detail">
                  {one.address}
                  {one.projects.length === 0 ? '' : ` · ${one.projects.map(name).join(', ')}`} · paired {timeAt(one.pairedAt, Date.now())}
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
        // Esc cancels the form, as Cancel does, rather than closing Settings.
        <div class="pair-at" data-key="pair-at" onKeyDown={(event) => event.key === 'Escape' && (event.preventDefault(), event.stopPropagation(), on.cancelPairAt())}>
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
