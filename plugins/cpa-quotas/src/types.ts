// Shared wire types and pure aggregation rules for the CPA quotas plugin.
// Thresholds: < 75% normal (grey), 75%–99% warning (amber, nearing cap), 100% / capped / error (red).

export type ProviderId = 'claude' | 'codex' | 'antigravity';
export type QuotaLevel = 'normal' | 'warning' | 'error';
export type PipsMode = 'always' | 'issues' | 'off';

export const WARNING_PERCENT = 75;
export const CAPPED_PERCENT = 100;

export const PROVIDER_ORDER: readonly ProviderId[] = ['claude', 'codex', 'antigravity'];
export const PROVIDER_NAMES: Readonly<Record<ProviderId, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
};

export interface QuotaWindow {
  readonly kind: 'five_hour' | 'weekly' | 'other';
  readonly label: string;
  readonly usedPercent: number;
  readonly resetsAt: number | null;
}

export interface AccountQuota {
  readonly id: string;
  readonly label: string;
  readonly tier: string | null;
  readonly weight: number;
  readonly status: 'ok' | 'capped' | 'disabled' | 'error';
  readonly error?: string | undefined;
  readonly windows: readonly QuotaWindow[];
}

export interface ProviderQuota {
  readonly id: ProviderId;
  readonly name: string;
  readonly accounts: readonly AccountQuota[];
}

export interface QuotaSnapshot {
  readonly at: number;
  readonly stale: boolean;
  readonly error: string | null;
  readonly pips: PipsMode;
  readonly providers: readonly ProviderQuota[];
}

/** Discrete level for a percentage: normal (<75), warning (75-99), error (100 or capped/error status). */
export function quotaLevel(percent: number, status: AccountQuota['status'] = 'ok'): QuotaLevel {
  if (status === 'error' || status === 'capped' || percent >= CAPPED_PERCENT) return 'error';
  if (percent >= WARNING_PERCENT) return 'warning';
  return 'normal';
}

const RANK: Readonly<Record<QuotaLevel, number>> = { normal: 0, warning: 1, error: 2 };

export const worseLevel = (a: QuotaLevel, b: QuotaLevel): QuotaLevel => (RANK[a] >= RANK[b] ? a : b);

// Anthropic kept the Max 20x rate-limit code after renaming the plan to Ultra.
export function claudeTier(raw: string): string {
  const lower = raw.toLowerCase();

  if (/^(team|enterprise) \((max|ultra) limits\)$/.test(lower)) return raw;
  if (lower.includes('team')) return 'Team';
  if (lower.includes('enterprise')) return 'Enterprise';
  if (lower.includes('ultra') || lower === '20x' || lower === '10x' || /max[ _-]?20x\b/.test(lower)) return 'Ultra';
  if (lower.includes('max') || lower === '5x') return 'Max';
  if (/(^|[ _-])pro($|[ _-])/.test(lower)) return 'Pro';
  return raw;
}

/** Infers a default relative pool weight from a provider and plan tier label; falls back to 1. */
export function defaultTierWeight(provider: ProviderId, tier: string | null): number {
  if (tier === null) return 1;
  const lower = tier.toLowerCase();

  if (provider === 'claude') {
    const plan = claudeTier(tier);

    if (plan === 'Ultra' || lower.endsWith('(ultra limits)')) return 10;
    if (plan === 'Max' || lower.endsWith('(max limits)')) return 5;
    return 1;
  }

  if (provider === 'codex') {
    if (lower === 'promax' || lower === 'pro 500') return 25;
    if (lower === 'pro 100' || lower.includes('prolite') || lower.includes('pro_lite') || lower.includes('pro-lite')) return 5;
    if (lower === 'pro' || lower === 'pro 200') return 10;
    return 1;
  }

  if (provider === 'antigravity') {
    if (lower.includes('ultra')) return 5;
    return 1;
  }

  return 1;
}

/** Resolves an account's pool weight: explicit override by label or auth_index, else tier default, else 1. */
export function accountWeight(provider: ProviderId, id: string, label: string, tier: string | null, overrides: Readonly<Record<string, number>>): number {
  const explicit = overrides[label] ?? overrides[id];

  if (explicit !== undefined && Number.isFinite(explicit) && explicit > 0) return explicit;
  return defaultTierWeight(provider, tier);
}

/** Highest-used percentage for a window kind on one account (handles multi-bucket providers like Antigravity); null if absent. */
export function accountWindowPercent(account: AccountQuota, kind: 'five_hour' | 'weekly'): number | null {
  if (account.status === 'disabled' || account.status === 'error') return null;

  let peak: number | null = null;

  for (const window of account.windows) {
    if (window.kind !== kind) continue;
    peak = peak === null ? window.usedPercent : Math.max(peak, window.usedPercent);
  }

  return peak;
}

/**
 * Cumulative weighted pool reading for one window kind across a provider's active accounts.
 * Excludes disabled/errored accounts from the denominator; returns null when no account has a reading for that window.
 */
export function weightedPool(accounts: readonly AccountQuota[], kind: 'five_hour' | 'weekly'): { percent: number; level: QuotaLevel } | null {
  let weighted = 0;
  let totalWeight = 0;
  let anyCapped = false;
  let allCapped = true;

  for (const account of accounts) {
    const pct = accountWindowPercent(account, kind);

    if (pct === null) continue;
    const clamped = Math.min(100, Math.max(0, pct));

    weighted += clamped * account.weight;
    totalWeight += account.weight;
    if (clamped >= CAPPED_PERCENT || account.status === 'capped') anyCapped = true;
    else allCapped = false;
  }

  if (totalWeight <= 0) return null;

  const percent = weighted / totalWeight;
  const level: QuotaLevel = allCapped && anyCapped ? 'error' : quotaLevel(percent);

  return { percent, level };
}

/** Worst level for a single account across its windows and status (used for its bottom status pip). */
export function accountLevel(account: AccountQuota): QuotaLevel {
  if (account.status === 'error' || account.status === 'capped') return 'error';
  if (account.status === 'disabled') return 'normal';

  let worst: QuotaLevel = 'normal';

  for (const window of account.windows) {
    worst = worseLevel(worst, quotaLevel(window.usedPercent));
  }

  return worst;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Decodes a plugin page event into a `QuotaSnapshot`, or null for any other shape. */
export function snapshotOf(value: unknown): QuotaSnapshot | null {
  if (!isRecord(value)) return null;
  if (typeof value['at'] !== 'number' || typeof value['stale'] !== 'boolean' || !Array.isArray(value['providers'])) return null;
  if (value['error'] !== null && typeof value['error'] !== 'string') return null;

  const pips = value['pips'];

  if (pips !== 'always' && pips !== 'issues' && pips !== 'off') return null;

  return value as unknown as QuotaSnapshot;
}
