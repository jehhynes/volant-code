// CLIProxyAPI Management API client and provider quota parsers.
// Talks only to localhost CPA using the local management key; upstream OAuth tokens stay inside CPA via `$TOKEN$` injection.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { accountWeight, CAPPED_PERCENT, claudeTier, PROVIDER_NAMES, PROVIDER_ORDER } from './types.js';
import type { AccountQuota, PipsMode, ProviderId, ProviderQuota, QuotaSnapshot, QuotaWindow } from './types.js';

export const REQUEST_TIMEOUT_MS = 10_000;
export const REFRESH_COOLDOWN_MS = 10_000;
export const TIER_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CONCURRENCY = 6;

export interface CpaSettings {
  readonly cpaUrl: string;
  readonly keyFile: string;
  readonly pollSeconds: number;
  readonly pips: PipsMode;
  readonly weights: Readonly<Record<string, number>>;
}

export interface CpaCredential {
  readonly authIndex: string;
  readonly provider: ProviderId;
  readonly label: string;
  readonly tier: string | null;
  readonly disabled: boolean;
  readonly accountId: string | null;
  readonly projectId: string | null;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : null);

/** Expands a leading `~/` against `home`. */
export function expandHome(path: string, home: string = homedir()): string {
  if (path === '~') return home;
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(home, path.slice(2));
  return path;
}

/** Reads the CPA management key from `keyFile` or `CPA_MANAGEMENT_KEY`; null when neither is present (viewer-only mode). */
export function readManagementKey(
  keyFile: string,
  ports: { readFile?: (path: string) => string; env?: Readonly<Record<string, string | undefined>>; home?: string } = {},
): string | null {
  const read = ports.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
  const env = ports.env ?? process.env;

  if (keyFile.trim().length > 0) {
    try {
      const text = read(expandHome(keyFile.trim(), ports.home)).trim();

      if (text.length > 0) return text;
    } catch {
      // Missing key file means viewer-only unless CPA_MANAGEMENT_KEY is set.
    }
  }

  return str(env['CPA_MANAGEMENT_KEY']);
}

/** Normalizes a CPA provider/type string into one of the three supported providers, or null for others. */
export function providerOf(raw: string | null): ProviderId | null {
  if (raw === null) return null;
  const lower = raw.toLowerCase();

  if (lower.includes('claude') || lower.includes('anthropic')) return 'claude';
  if (lower.includes('codex') || lower.includes('openai') || lower.includes('chatgpt')) return 'codex';
  if (lower.includes('antigravity') || lower === 'agy') return 'antigravity';
  return null;
}

/** Parses CPA's `/v8/management/credentials` or `/v0/management/auth-files` JSON into normalized credentials, or an error for an unexpected shape. */
export function parseCredentials(json: unknown): CpaCredential[] | { error: string } {
  const list = Array.isArray(json)
    ? json
    : isRecord(json)
      ? (Array.isArray(json['credentials']) ? json['credentials'] : Array.isArray(json['files']) ? json['files'] : Array.isArray(json['auth_files']) ? json['auth_files'] : Array.isArray(json['data']) ? json['data'] : null)
      : null;

  if (list === null) return { error: 'CLI Proxy API returned credentials in an unexpected shape.' };

  const result: CpaCredential[] = [];

  for (const entry of list) {
    if (!isRecord(entry)) continue;

    const authIndex = str(entry['auth_index']) ?? str(entry['authIndex']) ?? str(entry['id']) ?? str(entry['name']);
    const provider = providerOf(str(entry['provider']) ?? str(entry['type']) ?? str(entry['vendor']) ?? str(entry['name']));

    if (authIndex === null || provider === null) continue;

    const meta = isRecord(entry['metadata']) ? entry['metadata'] : {};
    const label = str(entry['label']) ?? str(entry['email']) ?? str(entry['account']) ?? str(meta['email']) ?? str(entry['name']) ?? authIndex;
    const plan = str(entry['plan']) ?? str(entry['tier']) ?? str(entry['subscription']) ?? str(meta['plan']) ?? str(meta['tier']);
    const tier = provider === 'claude' && plan !== null ? claudeTier(plan) : plan;
    const disabled = entry['disabled'] === true || str(entry['status'])?.toLowerCase() === 'disabled';
    const accountId = str(entry['account_id']) ?? str(entry['chatgpt_account_id']) ?? str(meta['account_id']) ?? str(meta['chatgpt_account_id']);
    const projectId = str(entry['project_id']) ?? str(meta['project_id']) ?? str(meta['project']);

    result.push({ authIndex, provider, label, tier, disabled, accountId, projectId });
  }

  return result;
}

/** Parses an ISO timestamp or epoch seconds/milliseconds into epoch ms, or null. */
function parseResetTime(value: unknown, now: number): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value <= 0) return null;
    // Epoch seconds (< 1e12) vs epoch ms
    return value < 1_000_000_000_000 ? Math.round(value * 1000) : Math.round(value);
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value);

    return Number.isNaN(parsed) ? null : parsed;
  }

  return now < 0 ? null : null;
}

/** Parses Anthropic `/api/oauth/usage` JSON into normalized windows. */
export function parseClaudeUsage(body: unknown, now: number): { windows: QuotaWindow[]; tier?: string } | { error: string } {
  if (!isRecord(body)) return { error: 'Claude usage returned an unexpected shape.' };

  const windows: QuotaWindow[] = [];
  const add = (entry: unknown, kind: QuotaWindow['kind'], label: string): void => {
    if (!isRecord(entry) || typeof entry['utilization'] !== 'number') return;
    const usedPercent = Math.round(entry['utilization'] * 10) / 10;

    windows.push({ kind, label, usedPercent: Math.min(100, Math.max(0, usedPercent)), resetsAt: parseResetTime(entry['resets_at'], now) });
  };

  add(body['five_hour'], 'five_hour', '5-hour');
  add(body['seven_day'], 'weekly', 'Weekly');

  if (Array.isArray(body['model_scoped'])) {
    for (const model of body['model_scoped']) {
      if (isRecord(model) && typeof model['display_name'] === 'string') {
        add(model, 'other', `Weekly (${model['display_name']})`);
      }
    }
  }

  if (windows.length === 0) return { error: 'Claude usage returned no rate-limit windows.' };
  const tier = str(body['plan']) ?? str(body['subscription_type']);

  return tier === null ? { windows } : { windows, tier: claudeTier(tier) };
}

/** Extracts a readable Claude subscription tier from Anthropic `/api/oauth/profile` JSON, or null if absent. */
export function parseClaudeProfileTier(body: unknown): string | null {
  if (!isRecord(body)) return null;

  const org = isRecord(body['organization']) ? body['organization'] : {};
  const account = isRecord(body['account']) ? body['account'] : {};
  const rate = str(org['rate_limit_tier']) ?? str(body['rate_limit_tier']);
  const type = str(org['organization_type']);
  const raw = rate ?? type ?? str(account['subscription_type']) ?? str(body['plan']);

  if (raw !== null) {
    const plan = claudeTier(raw);

    // Organization seats can share a personal plan's limits.
    if (type === 'claude_team' || type === 'claude_enterprise') {
      const organization = claudeTier(type);

      return plan === 'Max' || plan === 'Ultra' ? `${organization} (${plan} limits)` : organization;
    }
    return plan;
  }

  if (account['has_claude_max'] === true) return 'Max';
  if (account['has_claude_pro'] === true) return 'Pro';
  return null;
}

/** Extracts a readable Google AI plan from Code Assist `loadCodeAssist` JSON (`paidTier`, else free `currentTier`), or null. */
export function parseAntigravityTier(body: unknown): string | null {
  if (!isRecord(body)) return null;

  const paid = isRecord(body['paidTier']) ? body['paidTier'] : {};
  const name = str(paid['name']);
  const id = str(paid['id']);

  for (const value of [name, id]) {
    const plan = value?.match(/\b(ultra|pro|plus)\b/i)?.[0];

    if (plan) return plan[0]!.toUpperCase() + plan.slice(1).toLowerCase();
  }
  if (name !== null || id !== null) return name ?? id;

  const current = isRecord(body['currentTier']) ? body['currentTier'] : {};

  return str(current['id'])?.toLowerCase().includes('free') ? 'Free' : null;
}

/** Parses ChatGPT/Codex `/backend-api/wham/usage` JSON into normalized windows. */
export function parseCodexUsage(body: unknown, now: number): { windows: QuotaWindow[]; tier?: string } | { error: string } {
  if (!isRecord(body)) return { error: 'Codex usage returned an unexpected shape.' };

  const rate = isRecord(body['rate_limit']) ? body['rate_limit'] : body;
  const windows: QuotaWindow[] = [];
  const add = (entry: unknown, fallbackKind: 'five_hour' | 'weekly', fallbackLabel: string): void => {
    if (!isRecord(entry) || typeof entry['used_percent'] !== 'number') return;
    const mins = typeof entry['limit_window_seconds'] === 'number' ? Math.round(entry['limit_window_seconds'] / 60) : null;
    const kind: QuotaWindow['kind'] = mins === 300 ? 'five_hour' : mins === 10_080 ? 'weekly' : fallbackKind;
    const label = mins === 300 ? '5-hour' : mins === 10_080 ? 'Weekly' : fallbackLabel;
    const resetAt =
      parseResetTime(entry['reset_at'], now) ??
      (typeof entry['reset_after_seconds'] === 'number' && entry['reset_after_seconds'] > 0 ? now + Math.round(entry['reset_after_seconds'] * 1000) : null);

    windows.push({ kind, label, usedPercent: Math.min(100, Math.max(0, Math.round(entry['used_percent'] * 10) / 10)), resetsAt: resetAt });
  };

  add(rate['primary_window'], 'five_hour', '5-hour');
  add(rate['secondary_window'], 'weekly', 'Weekly');

  if (windows.length === 0) return { error: 'Codex usage returned no rate-limit windows.' };
  const tier = str(body['plan_type']) ?? str(body['plan']);

  return tier === null ? { windows } : { windows, tier };
}

/** Maps an Antigravity model ID to its shared quota group, or null to skip internal autocomplete models. */
function antigravityGroup(modelId: string): string | null {
  const lower = modelId.toLowerCase();

  if (lower.startsWith('tab_')) return null;
  if (lower.includes('claude')) return 'Claude';
  if (lower.includes('flash') || lower.includes('lite') || lower.includes('nano') || lower.includes('hydrogen')) return 'Gemini Flash';
  if (lower.includes('gemini') || lower.includes('pro')) return 'Gemini Pro';
  return 'Other';
}

/** Shortens a `retrieveUserQuotaSummary` group display name for the 76 px window label column. */
function antigravitySummaryGroup(raw: string): string {
  const lower = raw.toLowerCase();

  if (lower.includes('gemini')) return 'Gemini';
  if (lower.includes('claude') || lower.includes('3p') || lower.includes('gpt')) return 'Claude';
  return raw;
}

// Non-Gemini groups (e.g. Claude / 3P) stay in the card breakdown without overriding Antigravity's primary Gemini summary.
function demoteNonGemini(windows: QuotaWindow[]): QuotaWindow[] {
  return windows.some((w) => w.label.startsWith('Gemini '))
    ? windows.map((w) => (w.label.startsWith('Gemini ') ? w : { ...w, kind: 'other' as const }))
    : windows;
}

/** Parses Google Code Assist `retrieveUserQuotaSummary`, `retrieveUserQuota`, or `fetchAvailableModels` JSON. */
export function parseAntigravityUsage(body: unknown, now: number): { windows: QuotaWindow[]; tier?: string } | { error: string } {
  if (!isRecord(body)) return { error: 'Antigravity usage returned an unexpected shape.' };

  // Shape 0: retrieveUserQuotaSummary (`groups[]` with `buckets[]` carrying 5h and weekly limits per model family)
  const groups = Array.isArray(body['groups'])
    ? body['groups']
    : Array.isArray(body['quotaGroups'])
      ? body['quotaGroups']
      : Array.isArray(body['quota_groups'])
        ? body['quota_groups']
        : null;

  if (groups !== null) {
    const summaryWindows: QuotaWindow[] = [];

    for (const group of groups) {
      if (!isRecord(group) || !Array.isArray(group['buckets'])) continue;
      const groupName = antigravitySummaryGroup(str(group['displayName']) ?? str(group['display_name']) ?? str(group['name']) ?? 'Quota');
      const groupRows: QuotaWindow[] = [];

      for (const bucket of group['buckets']) {
        if (!isRecord(bucket)) continue;
        const frac =
          typeof bucket['remainingFraction'] === 'number'
            ? bucket['remainingFraction']
            : typeof bucket['remaining_fraction'] === 'number'
              ? bucket['remaining_fraction']
              : null;
        const win = (str(bucket['window']) ?? str(bucket['bucketId']) ?? str(bucket['bucket_id']) ?? str(bucket['id']) ?? '').toLowerCase();
        const resetAt = parseResetTime(bucket['resetTime'] ?? bucket['reset_time'], now);

        // Proto3 JSON omits 0.0 remainingFraction when a bucket is exhausted; treat omitted fraction as 0 only when window/reset is present.
        if (frac === null && (win.length === 0 || resetAt === null)) continue;
        const remaining = frac ?? 0;
        const usedPercent = Math.min(100, Math.max(0, Math.round((1 - remaining) * 1000) / 10));
        const kind: QuotaWindow['kind'] = win.includes('week') || win.includes('7d') ? 'weekly' : 'five_hour';
        const suffix = kind === 'weekly' ? 'wk' : '5h';

        groupRows.push({ kind, label: `${groupName} ${suffix}`, usedPercent, resetsAt: resetAt });
      }

      // Show 5-hour before Weekly within each group, matching Claude and Codex.
      groupRows.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'five_hour' ? -1 : 1));
      summaryWindows.push(...groupRows);
    }

    if (summaryWindows.length > 0) return { windows: demoteNonGemini(summaryWindows) };
  }

  const raw: QuotaWindow[] = [];

  // Shape 1: retrieveUserQuota (`buckets[]` with remainingFraction / resetTime / modelId / tokenType)
  if (Array.isArray(body['buckets'])) {
    for (const bucket of body['buckets']) {
      if (!isRecord(bucket) || typeof bucket['remainingFraction'] !== 'number') continue;
      const name = str(bucket['modelId']) ?? str(bucket['bucketId']) ?? str(bucket['tokenType']) ?? 'Quota';
      const group = antigravityGroup(name);

      if (group === null) continue;
      const usedPercent = Math.min(100, Math.max(0, Math.round((1 - bucket['remainingFraction']) * 1000) / 10));
      const win = str(bucket['window'])?.toLowerCase() ?? '';
      const kind: QuotaWindow['kind'] = win.includes('week') || win.includes('7d') ? 'weekly' : 'five_hour';

      raw.push({ kind, label: group, usedPercent, resetsAt: parseResetTime(bucket['resetTime'], now) });
    }
  }

  // Shape 2: fetchAvailableModels (`models` map with `quotaInfo: { remainingFraction, resetTime }`)
  if (raw.length === 0 && isRecord(body['models'])) {
    for (const [modelId, entry] of Object.entries(body['models'])) {
      if (!isRecord(entry) || !isRecord(entry['quotaInfo'])) continue;
      const info = entry['quotaInfo'];

      if (typeof info['remainingFraction'] !== 'number') continue;
      const group = antigravityGroup(modelId);

      if (group === null) continue;
      const usedPercent = Math.min(100, Math.max(0, Math.round((1 - info['remainingFraction']) * 1000) / 10));

      raw.push({ kind: 'five_hour', label: group, usedPercent, resetsAt: parseResetTime(info['resetTime'], now) });
    }
  }

  // Collapse identical model-family entries into one row per (group, kind), keeping the highest usage.
  const merged = new Map<string, QuotaWindow>();

  for (const win of raw) {
    const key = `${win.label}:${win.kind}`;
    const prev = merged.get(key);

    if (prev === undefined || win.usedPercent > prev.usedPercent || (win.usedPercent === prev.usedPercent && prev.resetsAt === null && win.resetsAt !== null)) {
      merged.set(key, win);
    }
  }

  const order = ['Gemini Pro', 'Gemini Flash', 'Claude', 'Other'];
  const windows = [...merged.values()].sort((a, b) => (order.indexOf(a.label) + 1 || 99) - (order.indexOf(b.label) + 1 || 99));

  if (windows.length === 0) return { error: 'Antigravity usage returned no quota buckets.' };
  return { windows: demoteNonGemini(windows) };
}

/** Unwraps CPA's `api-call` response envelope (`{ status_code, body }` or direct JSON). */
function unwrapApiCall(raw: unknown): { status: number; body: unknown } | { error: string } {
  if (!isRecord(raw)) return { error: 'CLI Proxy API api-call returned an unexpected response.' };

  const status = typeof raw['status_code'] === 'number' ? raw['status_code'] : typeof raw['status'] === 'number' ? raw['status'] : 200;
  let body: unknown = raw['body'] !== undefined ? raw['body'] : raw['data'] !== undefined ? raw['data'] : raw;

  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return status >= 400 ? { error: `Upstream returned HTTP ${status}.` } : { error: 'Upstream returned non-JSON usage data.' };
    }
  }

  if (status === 401 || status === 403) return { error: `Upstream refused credential (HTTP ${status}) — re-authenticate in CLI Proxy API.` };
  if (status === 429) return { error: 'Upstream rate-limited the quota check (HTTP 429).' };
  if (status >= 400) return { error: `Upstream returned HTTP ${status}.` };
  return { status, body };
}

// Cloud Code omits newer Gemini model groups for Antigravity User-Agents below 2.23.0.
const ANTIGRAVITY_HUB_USER_AGENT = 'antigravity/hub/2.23.0 darwin/arm64';

/** Upstream request for an account's plan when CPA does not store it; Codex reports its plan in the usage response. */
function tierRequestFor(provider: ProviderId): { method: 'GET' | 'POST'; url: string; header: Record<string, string>; data?: string } | null {
  if (provider === 'claude') {
    return {
      method: 'GET',
      url: 'https://api.anthropic.com/api/oauth/profile',
      header: { Authorization: 'Bearer $TOKEN$', 'anthropic-beta': 'oauth-2025-04-20' },
    };
  }

  if (provider === 'antigravity') {
    return {
      method: 'POST',
      url: 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist',
      header: { Authorization: 'Bearer $TOKEN$', 'Content-Type': 'application/json', 'User-Agent': ANTIGRAVITY_HUB_USER_AGENT },
      data: JSON.stringify({ metadata: { ideType: 'ANTIGRAVITY' } }),
    };
  }

  return null;
}

function upstreamRequestFor(
  cred: CpaCredential,
  agyEndpoint: 'summary' | 'legacy' = 'summary',
): { method: 'GET' | 'POST'; url: string; header: Record<string, string>; data?: string } {
  if (cred.provider === 'claude') {
    return {
      method: 'GET',
      url: 'https://api.anthropic.com/api/oauth/usage',
      header: { Authorization: 'Bearer $TOKEN$', 'anthropic-beta': 'oauth-2025-04-20' },
    };
  }

  if (cred.provider === 'codex') {
    return {
      method: 'GET',
      url: 'https://chatgpt.com/backend-api/wham/usage',
      header: {
        Authorization: 'Bearer $TOKEN$',
        ...(cred.accountId !== null ? { 'ChatGPT-Account-Id': cred.accountId } : {}),
      },
    };
  }

  return {
    method: 'POST',
    url:
      agyEndpoint === 'summary'
        ? 'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary'
        : 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota',
    header: { Authorization: 'Bearer $TOKEN$', 'Content-Type': 'application/json', 'User-Agent': ANTIGRAVITY_HUB_USER_AGENT },
    data: JSON.stringify(cred.projectId !== null ? { project: cred.projectId } : {}),
  };
}

/** Runs `work` over `items` with at most `limit` concurrent promises. */
async function mapBounded<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;

        results[index] = await work(items[index]!);
      }
    }),
  );

  return results;
}

type ApiVersion = 'v8' | 'v0';

export class CpaClient {
  #version: ApiVersion | null = null;
  #agyEndpoint: 'summary' | 'legacy' = 'summary';
  #tiers = new Map<string, { tier: string | null; at: number }>();

  constructor(
    private readonly baseUrl: string,
    private readonly key: string,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly now: () => number = Date.now,
    private readonly timeoutMs: number = REQUEST_TIMEOUT_MS,
  ) {}

  #url(path: string): string {
    return `${this.baseUrl.replace(/\/+$/, '')}${path}`;
  }

  async #request(path: string, init: RequestInit): Promise<{ ok: boolean; status: number; json: unknown; text: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchImpl(this.#url(path), {
        ...init,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${this.key}`,
          'Content-Type': 'application/json',
          ...(init.headers as Record<string, string> | undefined),
        },
      });
      const text = await response.text();
      let json: unknown = null;

      try {
        json = text.length > 0 ? JSON.parse(text) : null;
      } catch {
        json = null;
      }

      return { ok: response.ok, status: response.status, json, text };
    } finally {
      clearTimeout(timer);
    }
  }

  async #listCredentials(): Promise<{ version: ApiVersion; credentials: CpaCredential[] } | { error: string }> {
    const order: ApiVersion[] = this.#version === 'v0' ? ['v0', 'v8'] : ['v8', 'v0'];

    for (const version of order) {
      const path = version === 'v8' ? '/v8/management/credentials' : '/v0/management/auth-files';
      let response: { ok: boolean; status: number; json: unknown; text: string };

      try {
        response = await this.#request(path, { method: 'GET' });
      } catch (error) {
        return { error: `CLI Proxy API could not be reached at ${this.baseUrl}: ${error instanceof Error ? error.message : String(error)}` };
      }

      if (response.status === 404 && version === order[0]) continue;
      if (response.status === 401 || response.status === 403) return { error: 'CLI Proxy API refused the management key.' };
      if (response.status === 404) return { error: 'CLI Proxy API management API is disabled (HTTP 404).' };
      if (!response.ok) return { error: `CLI Proxy API returned HTTP ${response.status}.` };

      const parsed = parseCredentials(response.json);

      if ('error' in parsed) return parsed;
      this.#version = version;
      return { version, credentials: parsed };
    }

    return { error: 'CLI Proxy API management API is disabled (HTTP 404).' };
  }

  async #fetchAccount(version: ApiVersion, cred: CpaCredential, weights: Readonly<Record<string, number>>): Promise<AccountQuota> {
    const weight = accountWeight(cred.provider, cred.authIndex, cred.label, cred.tier, weights);

    if (cred.disabled) {
      return { id: cred.authIndex, label: cred.label, tier: cred.tier, weight, status: 'disabled', windows: [] };
    }

    const endpoints: Array<'summary' | 'legacy'> = cred.provider === 'antigravity' && this.#agyEndpoint === 'summary' ? ['summary', 'legacy'] : [this.#agyEndpoint];
    const apiCallPath = version === 'v8' ? '/v8/management/requests/api-call' : '/v0/management/api-call';
    let lastError = 'CLI Proxy API api-call failed.';
    let parsed: { windows: QuotaWindow[]; tier?: string } | null = null;

    for (const endpoint of endpoints) {
      const req = upstreamRequestFor(cred, endpoint);
      let response: { ok: boolean; status: number; json: unknown; text: string };

      try {
        response = await this.#request(apiCallPath, {
          method: 'POST',
          body: JSON.stringify({
            auth_index: cred.authIndex,
            method: req.method,
            url: req.url,
            header: req.header,
            ...(req.data !== undefined ? { data: req.data } : {}),
          }),
        });
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        break;
      }

      if (!response.ok) {
        lastError = `CLI Proxy API api-call failed (HTTP ${response.status}).`;
        break;
      }

      const unwrapped = unwrapApiCall(response.json);

      if ('error' in unwrapped) {
        lastError = unwrapped.error;
        if (
          cred.provider === 'antigravity' &&
          endpoint === 'summary' &&
          (unwrapped.error.includes('404') || unwrapped.error.includes('400') || unwrapped.error.includes('501') || unwrapped.error.includes('non-JSON'))
        ) {
          this.#agyEndpoint = 'legacy';
          continue;
        }
        break;
      }

      const now = this.now();
      const attempt =
        cred.provider === 'claude'
          ? parseClaudeUsage(unwrapped.body, now)
          : cred.provider === 'codex'
            ? parseCodexUsage(unwrapped.body, now)
            : parseAntigravityUsage(unwrapped.body, now);

      if ('error' in attempt) {
        lastError = attempt.error;
        if (cred.provider === 'antigravity' && endpoint === 'summary') {
          this.#agyEndpoint = 'legacy';
          continue;
        }
        break;
      }

      parsed = attempt;
      break;
    }

    if (parsed === null) {
      return { id: cred.authIndex, label: cred.label, tier: cred.tier, weight, status: 'error', error: lastError, windows: [] };
    }

    let tier = parsed.tier ?? cred.tier;

    if (tier === null) tier = await this.#fetchTier(version, cred);

    const resolvedWeight = accountWeight(cred.provider, cred.authIndex, cred.label, tier, weights);
    const primary = parsed.windows.filter((w) => w.kind !== 'other');
    const capped = (primary.length > 0 ? primary : parsed.windows).some((w) => w.usedPercent >= CAPPED_PERCENT);

    return {
      id: cred.authIndex,
      label: cred.label,
      tier,
      weight: resolvedWeight,
      status: capped ? 'capped' : 'ok',
      windows: parsed.windows,
    };
  }

  /** Fetches a Claude or Antigravity account's plan from its provider, cached per account for 24 hours. */
  async #fetchTier(version: ApiVersion, cred: CpaCredential): Promise<string | null> {
    const req = tierRequestFor(cred.provider);

    if (req === null) return null;

    const authIndex = cred.authIndex;
    const now = this.now();
    const cached = this.#tiers.get(authIndex);

    if (cached !== undefined && now - cached.at < TIER_TTL_MS) return cached.tier;

    const apiCallPath = version === 'v8' ? '/v8/management/requests/api-call' : '/v0/management/api-call';

    try {
      const response = await this.#request(apiCallPath, {
        method: 'POST',
        body: JSON.stringify({ auth_index: authIndex, ...req }),
      });

      if (!response.ok) return cached?.tier ?? null;

      const unwrapped = unwrapApiCall(response.json);

      if ('error' in unwrapped) {
        // Cache permanent request failures so we don't repeat them every poll, preserving any previously known tier.
        if (/HTTP (400|403|404|501)\b/.test(unwrapped.error)) {
          this.#tiers.set(authIndex, { tier: cached?.tier ?? null, at: now });
        }
        return cached?.tier ?? null;
      }

      const tier = cred.provider === 'claude' ? parseClaudeProfileTier(unwrapped.body) : parseAntigravityTier(unwrapped.body);

      this.#tiers.set(authIndex, { tier, at: now });
      return tier;
    } catch {
      return cached?.tier ?? null;
    }
  }

  /** Reads all supported subscriptions from CPA and groups them by provider (largest weight first). */
  async poll(settings: Pick<CpaSettings, 'pips' | 'weights'>): Promise<{ providers: ProviderQuota[] } | { error: string }> {
    const listed = await this.#listCredentials();

    if ('error' in listed) return listed;

    const accounts = await mapBounded(listed.credentials, MAX_CONCURRENCY, (cred) => this.#fetchAccount(listed.version, cred, settings.weights));
    const grouped = new Map<ProviderId, AccountQuota[]>();

    for (let i = 0; i < listed.credentials.length; i++) {
      const provider = listed.credentials[i]!.provider;
      const list = grouped.get(provider) ?? [];

      list.push(accounts[i]!);
      grouped.set(provider, list);
    }

    const providers: ProviderQuota[] = [];

    for (const id of PROVIDER_ORDER) {
      const list = grouped.get(id);

      if (list === undefined || list.length === 0) continue;
      list.sort((a, b) => b.weight - a.weight || a.label.localeCompare(b.label));
      providers.push({ id, name: PROVIDER_NAMES[id], accounts: list });
    }

    return { providers };
  }
}

export interface PollerPages {
  opened(handler: (key: string, send: (data: unknown) => void) => void): void;
  closed(handler: (key: string) => void): void;
  pages(): readonly string[];
  send(key: string, data: unknown): void;
}

/**
 * Polls CPA on `pollSeconds` while at least one page stream is open, broadcasts snapshots to every open page,
 * deduplicates concurrent polls, and guards manual refreshes with a 10 s cooldown.
 */
export class QuotaPoller {
  #timer: ReturnType<typeof setInterval> | null = null;
  #last: QuotaSnapshot | null = null;
  #inFlight: Promise<QuotaSnapshot> | null = null;
  #lastManualAt = 0;

  constructor(
    private readonly client: Pick<CpaClient, 'poll'>,
    private readonly settings: CpaSettings,
    private readonly pages: PollerPages,
    private readonly now: () => number = Date.now,
  ) {
    pages.opened((_key, send) => {
      if (this.#last !== null) send(this.#last);
      this.#start();
    });
    pages.closed(() => {
      if (pages.pages().length === 0) this.stop();
    });
    if (pages.pages().length > 0) this.#start();
  }

  stop(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
  }

  #start(): void {
    if (this.#timer !== null) return;
    this.#timer = setInterval(() => void this.poll(), this.settings.pollSeconds * 1000);
    this.#timer.unref?.();
    if (this.#last === null) void this.poll();
  }

  async poll(): Promise<QuotaSnapshot> {
    if (this.#inFlight !== null) return this.#inFlight;

    this.#inFlight = (async () => {
      const result = await this.client.poll(this.settings);
      const at = this.now();
      const snapshot: QuotaSnapshot =
        'error' in result
          ? {
              at: this.#last?.at ?? at,
              stale: this.#last !== null,
              error: result.error,
              pips: this.settings.pips,
              providers: this.#last?.providers ?? [],
            }
          : {
              at,
              stale: false,
              error: null,
              pips: this.settings.pips,
              providers: result.providers,
            };

      this.#last = snapshot;
      for (const key of this.pages.pages()) this.pages.send(key, snapshot);
      return snapshot;
    })().finally(() => {
      this.#inFlight = null;
    });

    return this.#inFlight;
  }

  /** Manual refresh triggered by the flyout card; returns the cached snapshot during the cooldown window. */
  async refreshNow(): Promise<QuotaSnapshot> {
    const t = this.now();

    if (this.#last !== null && t - this.#lastManualAt < REFRESH_COOLDOWN_MS) {
      return this.#last;
    }

    this.#lastManualAt = t;
    return this.poll();
  }
}
