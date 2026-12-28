import type { LinkCode, LinksView } from '@volant/shared/routes/linkRoutes';
import { timeAt, t } from '../../language/pageTexts.js';
import { CopyValue, PairCode } from '../../dialogs/copyValue.js';
import type { Handlers } from '../settingsView.js';
import { showWorking } from '../../shell/working.js';

/**
 * The pairings between environments as Settings shows them (docs/multi-environment.md § The link between servers): one list in Devices, Pair
 * an environment…'s panel, and the code a project's Managing environment row or a Join row takes for an environment not paired yet.
 */
export interface LinkState {
  /** The pairings as the server last listed them, or null before Settings asked. */
  view: LinksView | null;
  /** Pair an environment…'s panel while it shows: this side's code, or why it has none, and the other side's address and code as typed. */
  panel: { code: LinkCode | null; codeError: string | null; address: string; typed: string } | null;
  /** The code typed in a Managing environment row or a Join row, by project key. */
  typed: Record<string, string>;
  /** The project whose Join row asks for a code, its managing environment not being paired; null for none. */
  joining: string | null;
  busy: boolean;
  error: string | null;
  /** The environment that just paired, whose row stands out; null for none. */
  highlight: string | null;
}

export const NO_LINKS = (): LinkState => ({ view: null, panel: null, typed: {}, joining: null, busy: false, error: null, highlight: null });

/** Whether this environment is paired with the environment `id`; null while the pairings are not listed. */
export const pairedWith = (links: LinkState, id: string): boolean | null => (links.view === null ? null : links.view.paired.some((one) => one.environment === id));

/** What a code field for `machine` asks for. */
export const codeFrom = (machine: string): string => t('settings.link.codeFrom.tip', { machine });

export function ErrorLine({ error }: { error: string | null }) {
  return error === null ? null : (
    <p class="settings-error" role="alert">
      {error}
    </p>
  );
}

/** A code field and its button, which Enter presses; Escape runs `cancel` where given, as its Cancel does. */
export function CodeEntry({ label, value, busy, go, type, press, cancel }: { label: string; value: string; busy: boolean; go: string; type(text: string): void; press(): Promise<unknown> | void; cancel?: () => void }) {
  return (
    <span class="pair-code-entry" onKeyDown={(event) => (event.key === 'Enter' && value.trim() !== '' ? (event.preventDefault(), event.currentTarget.querySelector<HTMLButtonElement>('.emphasis')?.click()) : event.key === 'Escape' && cancel !== undefined ? (event.preventDefault(), event.stopPropagation(), cancel()) : undefined)}>
      <input class="settings-text" aria-label={label} data-tip={label} placeholder={t('settings.link.code.placeholder')} autocomplete="one-time-code" spellcheck={false} value={value} onInput={(event) => type((event.currentTarget as HTMLInputElement).value)} />
      <span class="control-group">
        {cancel === undefined ? null : (
          <button type="button" class="dialog-button" disabled={busy} onClick={cancel}>
            {t('common.cancel.label')}
          </button>
        )}
        <button type="button" class="dialog-button emphasis" disabled={busy || value.trim() === ''} onClick={(event) => showWorking(event.currentTarget, press)}>
          {go}
        </button>
      </span>
    </span>
  );
}

/**
 * Devices' Environments: each paired environment by its machine, when it was paired and last used, its ID as its tooltip, the switch that lets
 * its sessions message sessions here, and Forget, which ends the pairing on both sides. Then Pair an environment…, whose panel shows this side's address and code and takes the other side's.
 */
export function LinksBlock({ links, on }: { links: LinkState; on: Handlers }) {
  const paired = links.view?.paired ?? null;
  const panel = links.panel;

  return (
    <div class="settings-links" data-key="settings-links">
      <p class="settings-help">{t('settings.environments.help')}</p>
      {paired === null ? (
        links.error === null ? (
          <p class="settings-help">{t('common.loading.status')}</p>
        ) : (
          <button type="button" class="dialog-button" disabled={links.busy} onClick={(event) => showWorking(event.currentTarget, on.reloadLinks)}>
            {t('common.tryAgain.label')}
          </button>
        )
      ) : paired.length === 0 ? (
        <p class="settings-help">{t('settings.environments.none.empty')}</p>
      ) : (
        <ul class="device-list">
          {paired.map((one) => (
            <li class={`device${links.highlight === one.environment ? ' paired' : ''}`} data-key={`paired-${one.environment}`} data-tip={t('settings.environmentShown.tip', { id: one.environment })}>
              <span class="device-text">
                <span class="device-name">{one.machine.split('.')[0]}</span>
                <span class="device-detail">
                  {t('settings.link.times.status', { paired: timeAt(one.pairedAt, Date.now()), used: timeAt(one.usedAt, Date.now()) })}
                </span>
                <label class="device-detail link-messages" data-tip={t('settings.link.messages.tip', { machine: one.machine.split('.')[0]! })}>
                  <span class="settings-switch">
                    <input type="checkbox" role="switch" checked={one.takesMessages} disabled={links.busy} onChange={(event) => on.takeMessages(one.environment, (event.currentTarget as HTMLInputElement).checked)} />
                    <span class="settings-switch-track" aria-hidden="true"></span>
                  </span>
                  {t('settings.link.messages.label', { machine: one.machine.split('.')[0]! })}
                </label>
                <label class="device-detail link-work" data-tip={t('settings.link.work.tip', { machine: one.machine.split('.')[0]! })}>
                  <span class="settings-switch">
                    <input type="checkbox" role="switch" checked={one.takesWork} disabled={links.busy} onChange={(event) => on.takeWork(one.environment, (event.currentTarget as HTMLInputElement).checked)} />
                    <span class="settings-switch-track" aria-hidden="true"></span>
                  </span>
                  {t('settings.link.work.label', { machine: one.machine.split('.')[0]! })}
                </label>
              </span>
              <button type="button" class="dialog-button danger" data-tip={t('settings.link.endPairing.tip')} disabled={links.busy} onClick={(event) => showWorking(event.currentTarget, () => on.forgetEnvironment(one.environment))}>
                {t('settings.link.endPairing.label')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" class="dialog-button emphasis" data-action="pair-environment" aria-expanded={panel !== null} data-tip={t('settings.pairEnvironment.tip')} disabled={links.busy && panel === null} onClick={on.pairEnvironment}>
        {t('settings.pairEnvironment.label')}
      </button>
      {panel === null ? null : <PairPanel panel={panel} busy={links.busy} on={on} />}
      <ErrorLine error={links.error} />
    </div>
  );
}

/** Pair an environment…'s two halves: this side's address and code for the other server, or why there is none; and the other side's. Escape closes it. */
function PairPanel({ panel, busy, on }: { panel: NonNullable<LinkState['panel']>; busy: boolean; on: Handlers }) {
  const code = panel.code;
  const minutes = code === null ? 0 : Math.max(0, Math.ceil((code.expiresAt - Date.now()) / 60_000));

  return (
    <div class="pair-panel" data-key="pair-panel" onKeyDown={(event) => event.key === 'Escape' && (event.preventDefault(), event.stopPropagation(), on.closePair())}>
      <section class="pair" data-key="link-code">
        <h4 class="settings-subheading">{t('settings.link.giveCode.note')}</h4>
        {code === null ? (
          <p class="settings-help">{panel.codeError ?? t('common.loading.status')}</p>
        ) : (
          <>
            <CopyValue value={`https://${code.host}`} label={t('settings.address.label')} />
            <PairCode code={code.code} />
            <p class="settings-help">{minutes > 0 ? t('settings.pairing.minutesLeft.status', { count: minutes }) : t('settings.link.expired.status')}</p>
            {minutes > 0 ? null : (
              <button type="button" class="dialog-button emphasis" disabled={busy} onClick={(event) => showWorking(event.currentTarget, on.newLinkCode)}>
                {t('settings.pairing.newCode.label')}
              </button>
            )}
          </>
        )}
      </section>
      <section class="pair-at" data-key="pair-at">
        <h4 class="settings-subheading">{t('settings.link.takeCode.note')}</h4>
        <input class="settings-text" aria-label={t('settings.link.otherAddress.label')} placeholder={t('settings.link.otherAddress.placeholder')} type="url" spellcheck={false} value={panel.address} onInput={(event) => on.typePair('address', (event.currentTarget as HTMLInputElement).value)} />
        <input class="settings-text" aria-label={t('settings.link.otherCode.label')} placeholder={t('settings.link.code.placeholder')} autocomplete="one-time-code" spellcheck={false} value={panel.typed} onInput={(event) => on.typePair('code', (event.currentTarget as HTMLInputElement).value)} />
        <button type="button" class="dialog-button emphasis" disabled={busy || panel.address.trim() === '' || panel.typed.trim() === ''} onClick={(event) => showWorking(event.currentTarget, on.pairAt)}>
          {t('settings.link.pair.label')}
        </button>
      </section>
      <button type="button" class="dialog-button" data-action="pair-done" onClick={on.closePair}>
        {t('common.done.label')}
      </button>
    </div>
  );
}
