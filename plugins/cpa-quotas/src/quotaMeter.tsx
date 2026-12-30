// CPA quotas strip widget and flyout card: 36 px cumulative weighted dual rings (outer 5-hour, inner weekly) per provider,
// with account health pips and a glass flyout card placed to the strip's right.
import type { VNode } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { Menu, placeStripCard, useSlice } from '@volant/page';
import type { EnvironmentChoice } from '../../../packages/web/src/connection/dialogEnvironment.js';
import type { PluginSlice, PluginState } from '../../../packages/web/src/plugins/pluginPages.js';
import { accountLevel, quotaLevel, weightedPool } from './types.js';
import type { AccountQuota, ProviderId, ProviderQuota, QuotaLevel, QuotaSnapshot } from './types.js';

/** Exact 24x24 harness SVG paths matching Volant Code's Claude, Codex, and Antigravity harnesses. */
const PROVIDER_ICONS: Readonly<Record<ProviderId, string>> = {
  claude:
    'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z',
  codex:
    'M13.798 23.976a5.7 5.7 0 0 1-2.26-.456 6.1 6.1 0 0 1-1.903-1.27 5.7 5.7 0 0 1-1.88.311 5.75 5.75 0 0 1-2.95-.79 6.2 6.2 0 0 1-2.188-2.159q-.81-1.366-.809-3.045 0-.695.19-1.51a6.4 6.4 0 0 1-1.475-2.038A5.95 5.95 0 0 1 0 10.573Q0 9.278.547 8.08q.547-1.2 1.523-2.062a5.5 5.5 0 0 1 2.307-1.223A5.7 5.7 0 0 1 5.472 2.35 6.1 6.1 0 0 1 7.565.623 5.8 5.8 0 0 1 10.206 0q1.19 0 2.26.456a6.1 6.1 0 0 1 1.903 1.27 5.7 5.7 0 0 1 1.88-.311q1.594 0 2.95.79a6 6 0 0 1 2.165 2.159q.832 1.366.832 3.045 0 .695-.19 1.51a6.3 6.3 0 0 1 1.475 2.062q.523 1.15.523 2.422a5.9 5.9 0 0 1-.547 2.493q-.547 1.2-1.546 2.086a5.4 5.4 0 0 1-2.284 1.199 5.56 5.56 0 0 1-1.118 2.445 5.9 5.9 0 0 1-2.07 1.727 5.8 5.8 0 0 1-2.64.623m-5.876-2.997q1.19 0 2.07-.504l4.472-2.589a.53.53 0 0 0 .238-.455v-2.062L8.945 18.7a.96.96 0 0 1-1.047 0l-4.496-2.613a.7.7 0 0 1-.024.168v.287q0 1.224.571 2.254a4.24 4.24 0 0 0 1.642 1.583q1.047.6 2.331.599m.238-3.908a.6.6 0 0 0 .262.072q.118 0 .238-.072l1.784-1.031-5.734-3.357q-.522-.312-.523-.935V6.545a4.3 4.3 0 0 0-1.903 1.63 4.25 4.25 0 0 0-.714 2.398q0 1.176.595 2.254.594 1.08 1.546 1.63zm5.638 5.323q1.26 0 2.284-.576a4.3 4.3 0 0 0 1.618-1.582q.595-1.008.595-2.254v-5.179a.47.47 0 0 0-.238-.431l-1.808-1.055v6.689q0 .624-.524.935l-4.496 2.613a4.3 4.3 0 0 0 2.57.84m.904-8.776v-3.26l-2.688-1.535-2.712 1.535v3.26l2.712 1.535zM7.756 5.97q0-.623.523-.935l4.496-2.613a4.3 4.3 0 0 0-2.569-.84q-1.26 0-2.284.576A4.3 4.3 0 0 0 6.304 3.74q-.57 1.008-.57 2.254v5.155q0 .287.237.455l1.785 1.055zM19.84 17.43a4.16 4.16 0 0 0 1.88-1.63 4.33 4.33 0 0 0 .713-2.397q0-1.176-.595-2.254-.594-1.08-1.546-1.63l-4.449-2.59q-.143-.096-.261-.072a.46.46 0 0 0-.238.072L13.56 7.936l5.758 3.38a.9.9 0 0 1 .38.384q.143.216.143.528zM15.059 5.25q.524-.335 1.047 0l4.52 2.662V7.48q0-1.15-.57-2.181A4.14 4.14 0 0 0 18.46 3.62q-1.023-.623-2.379-.623-1.19 0-2.07.503L9.54 6.09a.53.53 0 0 0-.238.455v2.062z',
  antigravity:
    'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z',
};

/** What the page holds of one environment: its host name, stream key, and latest quota snapshot (null for viewer-only environments). */
export interface Kept {
  readonly host: string | null;
  readonly key: string | null;
  readonly snapshot: QuotaSnapshot | null;
  /** The environment said it collects nothing: it has no management key. */
  readonly viewerOnly?: boolean;
}

export interface QuotaMeterDeps {
  choices(): readonly EnvironmentChoice[];
  connected(address: string): boolean;
  state(address: string): PluginState;
  refresh(address: string): Promise<unknown>;
  now?(): number;
}

function at(percent: number, radius: number): [number, number] {
  const angle = ((148 + (244 * Math.min(100, Math.max(0, percent))) / 100) * Math.PI) / 180;

  return [18 + radius * Math.cos(angle), 18 + radius * Math.sin(angle)];
}

function arc(percent: number, radius: number): string {
  const clamped = Math.min(100, Math.max(percent > 0 ? 3 : 0, percent));
  const [x0, y0] = at(0, radius);
  const [x1, y1] = at(clamped, radius);

  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${radius} ${radius} 0 ${(244 * clamped) / 100 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

function formatReset(resetsAt: number | null, now: number): string {
  if (resetsAt === null) return '';
  const diffMin = Math.round((resetsAt - now) / 60_000);

  if (diffMin <= 0) return 'now';
  if (diffMin < 60) return `in ${diffMin}m`;
  if (diffMin < 24 * 60) {
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;

    return m === 0 ? `in ${h}h` : `in ${h}h ${m}m`;
  }

  return new Date(resetsAt).toLocaleDateString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatAge(atMs: number, now: number): string {
  const sec = Math.max(0, Math.round((now - atMs) / 1000));

  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);

  return `${min}m ago`;
}

/** One provider's 36 px cumulative weighted dual-ring gauge with centered logo and optional bottom account pips. */
export function DualRing({ provider, pips }: { provider: ProviderQuota; pips: QuotaSnapshot['pips'] }): VNode {
  const outer = weightedPool(provider.accounts, 'five_hour');
  const inner = weightedPool(provider.accounts, 'weekly');
  const allErrored = provider.accounts.length > 0 && provider.accounts.every((a) => a.status === 'error');
  const outerPct = outer?.percent ?? (allErrored ? 100 : 0);
  const outerLvl: QuotaLevel = outer?.level ?? (allErrored ? 'error' : 'normal');

  const levels = provider.accounts.map(accountLevel);
  const pipList = pips === 'off' ? [] : pips === 'issues' ? levels.filter((l) => l !== 'normal') : provider.accounts.length > 1 ? levels : [];
  const spacing = 5.2;
  const x0 = 18 - ((pipList.length - 1) * spacing) / 2;

  return (
    <span class="quota-ring-wrap" aria-hidden="true">
      <svg class="quota-ring" viewBox="0 0 36 36">
        <path class="quota-track quota-outer-track" d={arc(100, 15.8)} />
        {outer !== null || allErrored ? <path class={`quota-outer ${outerLvl}`} data-value={String(Math.round(outerPct))} d={arc(outerPct, 15.8)} /> : null}
        <path class="quota-track quota-inner-track" d={arc(100, 11.8)} />
        {inner !== null ? <path class={`quota-inner ${inner.level}`} data-value={String(Math.round(inner.percent))} d={arc(inner.percent, 11.8)} /> : null}
        {pipList.map((level, i) => (
          <circle key={i} class={`quota-pip ${level}`} cx={(x0 + i * spacing).toFixed(1)} cy="33.0" r="1.75" />
        ))}
      </svg>
      <span class={`quota-logo brand-${provider.id}`}>
        <svg viewBox="0 0 24 24">
          <path fill="currentColor" d={PROVIDER_ICONS[provider.id]} />
        </svg>
      </span>
    </span>
  );
}

function providerTip(provider: ProviderQuota): string {
  const outer = weightedPool(provider.accounts, 'five_hour');
  const inner = weightedPool(provider.accounts, 'weekly');
  const parts = [
    ...(outer === null ? [] : [`5-hour ~${Math.round(outer.percent)}% used`]),
    ...(inner === null ? [] : [`Weekly ~${Math.round(inner.percent)}% used`]),
  ];

  return `${provider.name}: ${parts.length > 0 ? parts.join(' · ') : 'No readings'} (${provider.accounts.length} ${provider.accounts.length === 1 ? 'subscription' : 'subscriptions'})`;
}

// Match Codex /status (codex-rs/tui/src/subscription.rs). Pool weights use the raw codes.
const CODEX_PLAN_NAMES = new Map([
  ['free', 'Free'],
  ['go', 'Go'],
  ['plus', 'Plus'],
  ['pro', 'Pro 200'],
  ['prolite', 'Pro 100'],
  ['promax', 'Pro 500'],
  ['team', 'Business'],
  ['self_serve_business_usage_based', 'Business'],
  ['self_serve_business_prolite', 'Business Premium'],
  ['business', 'Enterprise'],
  ['enterprise', 'Enterprise'],
  ['ent26', 'Enterprise'],
  ['enterprise_cbp_usage_based', 'Enterprise'],
  ['enterprise_cbp_automation', 'Enterprise (Automation)'],
  ['edu', 'Edu'],
  ['edu_plus', 'Edu Plus'],
  ['edu_pro', 'Edu Pro'],
  ['hc', 'Enterprise'],
  ['hc_consumption', 'Enterprise'],
  ['law', 'Enterprise'],
  ['finserv', 'Enterprise'],
  ['education', 'Edu'],
  ['sci', 'Academic Researchers'],
  ['sci_plus', 'Academic Researchers Plus'],
]);

function AccountRow({ provider, account, totalWeight, showShare, now }: { provider: ProviderId; account: AccountQuota; totalWeight: number; showShare: boolean; now: number }): VNode {
  let tier = account.tier;

  if (tier !== null && provider === 'codex') tier = CODEX_PLAN_NAMES.get(tier.toLowerCase()) ?? tier;
  if (tier !== null && provider === 'claude') tier = tier.replace(/ \((Max|Ultra) limits\)$/i, '');
  const share = totalWeight > 0 ? Math.round((account.weight / totalWeight) * 100) : 0;
  const meta = account.status === 'error' ? 'Error' : account.status === 'disabled' ? 'Disabled' : showShare ? `~${share}% of pool` : '';

  return (
    <div class="quota-account" data-status={account.status}>
      <div class="quota-account-head">
        <span class="quota-account-name">
          <span class="quota-account-label">{account.label}</span>
          <span class="quota-account-tier">{tier === null ? ` · ${account.weight}x` : ` · ${tier} (${account.weight}x)`}</span>
        </span>
        {meta.length > 0 ? <span class={`quota-account-meta${account.status === 'error' ? ' error' : ''}`}>{meta}</span> : null}
      </div>
      {account.status === 'error' && account.error !== undefined ? (
        <div class="quota-account-why">{account.error}</div>
      ) : account.status === 'disabled' ? (
        <div class="quota-account-disabled">Disabled in CLI Proxy API.</div>
      ) : (
        <div class="quota-windows">
          {account.windows.map((window, i) => {
            const level = quotaLevel(window.usedPercent);
            const reset = formatReset(window.resetsAt, now);

            return (
              <>
                <span key={`l${i}`} class="quota-win-label">{window.label}</span>
                <span key={`b${i}`} class="quota-bar">
                  <span class={`quota-bar-fill ${level}`} style={{ width: `${Math.min(100, Math.max(0, window.usedPercent))}%` }}></span>
                </span>
                <span key={`v${i}`} class={`quota-win-val ${level}`}>
                  {`${Math.round(window.usedPercent)}%`}
                </span>
                <span key={`r${i}`} class="quota-win-reset">
                  {reset}
                </span>
              </>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function quotaMeter(slice: PluginSlice<ReadonlyMap<string, Kept>>, deps: QuotaMeterDeps) {
  const now = deps.now ?? Date.now;
  const kept = (address: string): Kept => slice.get().get(address) ?? { host: null, key: null, snapshot: null };
  const keep = (address: string, change: Partial<Kept>): void => slice.set(new Map(slice.get()).set(address, { ...kept(address), ...change }));

  /** Picks the first reached environment running this plugin that has sent a quota snapshot (in picker order). */
  const active = (): { address: string; name: string; snapshot: QuotaSnapshot } | null => {
    for (const choice of deps.choices()) {
      if (!deps.connected(choice.address) || deps.state(choice.address) !== 'on') continue;
      const entry = kept(choice.address);

      if (entry.snapshot !== null) {
        const name = choice.name === 'This computer' && entry.host !== null ? entry.host : choice.name;

        return { address: choice.address, name, snapshot: entry.snapshot };
      }
    }

    return null;
  };

  /** The card's contents, in the flyout and on Server's Subscriptions page: the head (with the title in the flyout alone), the error and the providers. */
  const Details = ({ address, name, snapshot, titled = false }: { address: string; name: string; snapshot: QuotaSnapshot; titled?: boolean }): VNode => {
    const [refreshing, setRefreshing] = useState(false);
    const [refreshError, setRefreshError] = useState<string | null>(null);
    const providers = snapshot.providers;
    const onRefresh = (): void => {
      if (refreshing) return;
      setRefreshing(true);
      setRefreshError(null);
      void deps
        .refresh(address)
        .catch((error: unknown) => setRefreshError(error instanceof Error ? error.message : String(error)))
        .finally(() => setRefreshing(false));
    };
    const ts = now();
    const bannerError = refreshError ?? snapshot.error;

    return (
      <>
        <div class="quota-card-head">
          <span class="quota-card-title">
            {titled ? <span>Subscriptions</span> : null}
            <span class="quota-card-host">{`CLI Proxy API · ${name}`}</span>
          </span>
          <span class="quota-card-actions">
            <span class={`quota-card-age${snapshot.stale ? ' stale' : ''}`}>
              {refreshing ? 'Refreshing…' : snapshot.stale ? `${formatAge(snapshot.at, ts)} (stale)` : formatAge(snapshot.at, ts)}
            </span>
            <button type="button" class="icon" data-action="quota-refresh" aria-label="Refresh quotas" data-tip="Refresh quotas" disabled={refreshing} onClick={onRefresh}>
              <span class={`codicon codicon-refresh${refreshing ? ' codicon-modifier-spin' : ''}`} aria-hidden="true"></span>
            </button>
          </span>
        </div>
        {bannerError !== null ? <div class="quota-card-error" role="alert">{bannerError}</div> : null}
        <div class="quota-card-body">
          {providers.map((provider) => {
            const outer = weightedPool(provider.accounts, 'five_hour');
            const inner = weightedPool(provider.accounts, 'weekly');
            const activeCount = provider.accounts.filter((a) => a.status === 'ok').length;
            const totalWeight = provider.accounts.filter((a) => a.status !== 'disabled' && a.status !== 'error').reduce((s, a) => s + a.weight, 0);

            return (
              <div class="quota-section" key={provider.id} data-provider={provider.id}>
                <div class="quota-section-head">
                  <span class="quota-section-name">
                    <span class={`quota-section-logo brand-${provider.id}`} aria-hidden="true">
                      <svg viewBox="0 0 24 24">
                        <path fill="currentColor" d={PROVIDER_ICONS[provider.id]} />
                      </svg>
                    </span>
                    <span class="icon-text">{provider.name}</span>
                    {provider.accounts.length > 1 ? <span class="quota-section-count icon-text">{`${activeCount}/${provider.accounts.length} active`}</span> : null}
                  </span>
                  {outer !== null || inner !== null ? (
                    <span class="quota-section-summary">
                      {outer !== null ? (
                        <span class="quota-section-stat">
                          <span>5-hour</span>
                          <span class={`quota-section-pct ${outer.level}`}>{`${Math.round(outer.percent)}% used`}</span>
                        </span>
                      ) : null}
                      {inner !== null ? (
                        <span class="quota-section-stat">
                          <span>Weekly</span>
                          <span class={`quota-section-pct ${inner.level}`}>{`${Math.round(inner.percent)}% used`}</span>
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                </div>
                {provider.accounts.map((account) => (
                  <AccountRow key={account.id} provider={provider.id} account={account} totalWeight={totalWeight} showShare={provider.accounts.length > 1} now={ts} />
                ))}
              </div>
            );
          })}
        </div>
      </>
    );
  };

  const Strip = (): VNode | null => {
    useSlice(slice);
    const current = active();
    const pressed = useRef(0);

    if (current === null) return null;

    const { address, name, snapshot } = current;
    const providers = snapshot.providers;

    if (providers.length === 0 && snapshot.error === null) return null;

    return (
      <Menu
        class="quota-anchor"
        place={(anchor) => placeStripCard(anchor, '.quota-card')}
        closeOn={String(providers.length)}
        button={(open, toggle) => (
          <span class="quota-rings">
            {providers.length === 0 ? (
              <button
                type="button"
                class={`icon-strip-button quota-meter${open ? ' active' : ''}`}
                data-action="quota-meter"
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={`Subscriptions error: ${snapshot.error}`}
                data-tip={`Subscriptions: ${snapshot.error}`}
                onClick={(event) => {
                  pressed.current = 0;
                  toggle(event);
                }}
              >
                <span class="codicon codicon-warning" style={{ color: 'var(--vc-status-error)' }} aria-hidden="true"></span>
              </button>
            ) : (
              providers.map((provider, index) => {
                const expanded = open && pressed.current === index;

                return (
                  <button
                    type="button"
                    key={provider.id}
                    class={`icon-strip-button quota-meter${expanded ? ' active' : ''}`}
                    data-action="quota-meter"
                    data-provider={provider.id}
                    aria-haspopup="menu"
                    aria-expanded={expanded}
                    aria-label={`${provider.name} subscriptions`}
                    data-tip={providerTip(provider)}
                    onClick={(event) => {
                      pressed.current = index;
                      toggle(event);
                    }}
                  >
                    <DualRing provider={provider} pips={snapshot.pips} />
                  </button>
                );
              })
            )}
          </span>
        )}
      >
        {() => (
          <div class="menu glass quota-card placed-in-box" role="menu" aria-label="Subscriptions">
            <Details address={address} name={name} snapshot={snapshot} titled />
          </div>
        )}
      </Menu>
    );
  };

  /** Whether a reached environment runs this plugin with a management key and has not sent its first reading yet. */
  const reading = (): boolean =>
    deps.choices().some((choice) => deps.connected(choice.address) && deps.state(choice.address) === 'on' && kept(choice.address).viewerOnly !== true && kept(choice.address).snapshot === null);

  /**
   * Server's Subscriptions page: the quotas of the environment that collects them, as the strip picks it, whatever Server's picker chose,
   * since only the environment that runs CLI Proxy API reads them; or why it shows none.
   */
  const Page = (): VNode => {
    useSlice(slice);
    const current = active();
    const why =
      current === null
        ? reading()
          ? 'Reading quotas…'
          : 'No environment reads CLI Proxy API quotas. Set the management key file in Settings › Plugins on the environment that runs CLI Proxy API.'
        : current.snapshot.providers.length === 0 && current.snapshot.error === null
          ? 'CLI Proxy API lists no subscriptions.'
          : null;

    return (
      <div class="quota-page">
        {why !== null || current === null ? <p class="quota-page-empty" role="status">{why}</p> : <Details key={current.address} address={current.address} name={current.name} snapshot={current.snapshot} />}
      </div>
    );
  };

  return {
    hello: (address: string, hello: { key: string | null; host: string | null }): void => {
      const before = kept(address);

      keep(address, { host: hello.host ?? before.host, key: hello.key ?? before.key, ...(hello.key !== null && hello.key !== before.key ? { snapshot: null, viewerOnly: false } : {}) });
    },
    reading: (address: string, snapshot: QuotaSnapshot): void => {
      keep(address, { snapshot, viewerOnly: false });
    },
    /** The environment collects nothing (viewer-only): its readings go, and its page says why. */
    clear: (address: string): void => {
      if (kept(address).snapshot !== null || kept(address).viewerOnly !== true) keep(address, { snapshot: null, viewerOnly: true });
    },
    Strip,
    Page,
  };
}
