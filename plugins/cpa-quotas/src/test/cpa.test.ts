import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CpaClient, parseAntigravityTier, parseAntigravityUsage, parseClaudeProfileTier, parseClaudeUsage, parseCodexUsage, parseCredentials, QuotaPoller, readManagementKey, REFRESH_COOLDOWN_MS, TIER_TTL_MS } from '../cpa.js';
import type { CpaSettings, FetchLike, PollerPages } from '../cpa.js';
import { accountLevel, weightedPool } from '../types.js';

const SETTINGS: CpaSettings = { cpaUrl: 'http://127.0.0.1:8317', keyFile: '~/.volant/cpa-management-key', pollSeconds: 60, pips: 'always', weights: {} };

const jsonResponse = (status: number, body: unknown) => Promise.resolve({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });

describe('CPA parsers and key loading', () => {
  it('reads management key from keyFile first, then CPA_MANAGEMENT_KEY, else null (viewer-only)', () => {
    expect(readManagementKey('~/key', { home: '/home/ada', readFile: (p) => (p === join('/home/ada', 'key') ? ' file-key \n' : ''), env: { CPA_MANAGEMENT_KEY: 'env-key' } })).toBe('file-key');
    expect(readManagementKey('~/missing', { home: '/home/ada', readFile: () => { throw new Error('ENOENT'); }, env: { CPA_MANAGEMENT_KEY: 'env-key' } })).toBe('env-key');
    expect(readManagementKey('~/missing', { home: '/home/ada', readFile: () => { throw new Error('ENOENT'); }, env: {} })).toBeNull();
  });

  it('parses Claude, Codex, and Antigravity usage responses and preserves low Claude percentages', () => {
    const now = 1_700_000_000_000;
    const claude = parseClaudeUsage({ five_hour: { utilization: 1, resets_at: '2026-12-16T20:00:00Z' }, seven_day: { utilization: 0.5, resets_at: null }, plan: 'Max 20x' }, now);

    expect(claude).toEqual({
      tier: 'Ultra',
      windows: [
        { kind: 'five_hour', label: '5-hour', usedPercent: 1, resetsAt: Date.parse('2026-12-16T20:00:00Z') },
        { kind: 'weekly', label: 'Weekly', usedPercent: 0.5, resetsAt: null },
      ],
    });

    const codex = parseCodexUsage({ plan_type: 'pro', rate_limit: { primary_window: { used_percent: 33, limit_window_seconds: 18_000, reset_after_seconds: 3600 }, secondary_window: { used_percent: 51, limit_window_seconds: 604_800, reset_at: 1_700_100_000 } } }, now);

    expect(codex).toEqual({
      tier: 'pro',
      windows: [
        { kind: 'five_hour', label: '5-hour', usedPercent: 33, resetsAt: now + 3_600_000 },
        { kind: 'weekly', label: 'Weekly', usedPercent: 51, resetsAt: 1_700_100_000_000 },
      ],
    });

    const agy = parseAntigravityUsage(
      {
        buckets: [
          { modelId: 'claude-opus-5-5-high', remainingFraction: 1, resetTime: null, window: '5h' },
          { modelId: 'claude-sonnet-5-5-low', remainingFraction: 1, resetTime: '2026-12-16T22:00:00Z', window: '5h' },
          { modelId: 'gemini-3-flash', remainingFraction: 0.9, resetTime: '2026-12-16T21:00:00Z', window: '5h' },
          { modelId: 'claude-sonnet-4-6', remainingFraction: 1, resetTime: '2026-12-16T22:00:00Z', window: '5h' },
          { modelId: 'claude-sonnet-4-6', remainingFraction: 0.4, resetTime: '2026-12-21T16:00:00Z', window: 'weekly' },
          { modelId: 'gemini-3.5-flash-lite', remainingFraction: 0.55, resetTime: '2026-12-16T22:00:00Z', window: '5h' },
          { modelId: 'gemini-2.5-pro', remainingFraction: 0.8, resetTime: '2026-12-16T23:00:00Z', window: '5h' },
          { modelId: 'gemini-2.5-pro', remainingFraction: 0.4, resetTime: '2026-12-20T00:00:00Z', window: 'weekly' },
          { modelId: 'custom-model-v1', remainingFraction: 0.75, resetTime: null, window: '5h' },
          { modelId: 'tab_flash_lite_preview', remainingFraction: 1, resetTime: null, window: '5h' },
        ],
      },
      now,
    );

    expect(agy).toEqual({
      windows: [
        { kind: 'five_hour', label: 'Gemini Pro', usedPercent: 20, resetsAt: Date.parse('2026-12-16T23:00:00Z') },
        { kind: 'weekly', label: 'Gemini Pro', usedPercent: 60, resetsAt: Date.parse('2026-12-20T00:00:00Z') },
        { kind: 'five_hour', label: 'Gemini Flash', usedPercent: 45, resetsAt: Date.parse('2026-12-16T22:00:00Z') },
        { kind: 'other', label: 'Claude', usedPercent: 0, resetsAt: Date.parse('2026-12-16T22:00:00Z') },
        { kind: 'other', label: 'Claude', usedPercent: 60, resetsAt: Date.parse('2026-12-21T16:00:00Z') },
        { kind: 'other', label: 'Other', usedPercent: 25, resetsAt: null },
      ],
    });

    const agyModels = parseAntigravityUsage(
      {
        models: {
          'gemini-2.5-pro': { quotaInfo: { remainingFraction: 0.7, resetTime: '2026-12-16T22:00:00Z' } },
          'gemini-2.5-pro-exp': { quotaInfo: { remainingFraction: 0.3, resetTime: '2026-12-16T22:30:00Z' } },
          tab_jump_flash: { quotaInfo: { remainingFraction: 0 } },
        },
      },
      now,
    );

    expect(agyModels).toEqual({
      windows: [{ kind: 'five_hour', label: 'Gemini Pro', usedPercent: 70, resetsAt: Date.parse('2026-12-16T22:30:00Z') }],
    });

    const agySummary = parseAntigravityUsage(
      {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.95, resetTime: '2026-12-21T16:00:00Z' },
              { bucketId: 'gemini-5h', window: '5h', resetTime: '2026-12-16T22:00:00Z' },
            ],
          },
          {
            display_name: 'Claude and GPT models',
            buckets: [
              { bucket_id: '3p-weekly', remaining_fraction: 0.8, reset_time: '2026-12-21T16:00:00Z' },
              { bucket_id: '3p-5h', remaining_fraction: 1 },
            ],
          },
        ],
      },
      now,
    );

    expect(agySummary).toEqual({
      windows: [
        { kind: 'five_hour', label: 'Gemini 5h', usedPercent: 100, resetsAt: Date.parse('2026-12-16T22:00:00Z') },
        { kind: 'weekly', label: 'Gemini wk', usedPercent: 5, resetsAt: Date.parse('2026-12-21T16:00:00Z') },
        { kind: 'other', label: 'Claude 5h', usedPercent: 0, resetsAt: null },
        { kind: 'other', label: 'Claude wk', usedPercent: 20, resetsAt: Date.parse('2026-12-21T16:00:00Z') },
      ],
    });
    expect(parseAntigravityUsage({ quota_groups: [{ display_name: 'Gemini Models', buckets: [{ bucket_id: 'gemini-weekly', reset_time: '2026-12-21T16:00:00Z' }] }] }, now)).toEqual({
      windows: [{ kind: 'weekly', label: 'Gemini wk', usedPercent: 100, resetsAt: Date.parse('2026-12-21T16:00:00Z') }],
    });
    expect(parseAntigravityUsage({ groups: [{ displayName: 'Claude and GPT models', buckets: [{ window: 'weekly', remainingFraction: 0.4 }] }] }, now)).toEqual({
      windows: [{ kind: 'weekly', label: 'Claude wk', usedPercent: 60, resetsAt: null }],
    });
  });

  it('normalizes credentials from v8 and v0 shapes, skips unknown providers, and rejects malformed responses', () => {
    const creds = parseCredentials({
      files: [
        { auth_index: 'a1', provider: 'claude', email: 'alex@example.test', plan: 'Max 20x' },
        { auth_index: 'a2', type: 'codex', label: 'Work', metadata: { account_id: 'acc-9' } },
        { auth_index: 'a3', provider: 'antigravity', label: 'Personal', disabled: true },
        { auth_index: 'a4', provider: 'unknown-vendor', label: 'Ignore' },
      ],
    });

    expect(Array.isArray(creds)).toBe(true);
    if (!Array.isArray(creds)) return;
    expect(creds).toHaveLength(3);
    expect(creds[0]?.tier).toBe('Ultra');
    expect(creds[1]?.accountId).toBe('acc-9');
    expect(creds[2]?.disabled).toBe(true);
    expect(parseCredentials(null)).toEqual({ error: 'CLI Proxy API returned credentials in an unexpected shape.' });
    expect(parseCredentials({ unexpected: true })).toEqual({ error: 'CLI Proxy API returned credentials in an unexpected shape.' });
  });

  it('extracts readable Claude subscription tiers from /api/oauth/profile payloads', () => {
    expect(parseClaudeProfileTier({ organization: { organization_type: 'claude_max', rate_limit_tier: 'default_claude_max_20x' } })).toBe('Ultra');
    expect(parseClaudeProfileTier({ organization: { organization_type: 'claude_max', rate_limit_tier: 'default_claude_max_5x' } })).toBe('Max');
    expect(parseClaudeProfileTier({ organization: { organization_type: 'claude_team', rate_limit_tier: 'default_claude_max_5x' } })).toBe('Team (Max limits)');
    expect(parseClaudeProfileTier({ organization: { organization_type: 'claude_enterprise', rate_limit_tier: 'default_claude_max_20x' } })).toBe('Enterprise (Ultra limits)');
    expect(parseClaudeUsage({ seven_day: { utilization: 40 }, plan: 'Team (Max limits)' }, 0)).toMatchObject({ tier: 'Team (Max limits)' });
    expect(parseClaudeProfileTier({ organization: { organization_type: 'claude_ultra' } })).toBe('Ultra');
    expect(parseClaudeProfileTier({ organization: { organization_type: 'claude_pro' } })).toBe('Pro');
    expect(parseClaudeProfileTier({ account: { has_claude_max: true } })).toBe('Max');
    expect(parseClaudeProfileTier({})).toBeNull();
  });

  it('extracts readable Google AI plans from loadCodeAssist payloads', () => {
    expect(parseAntigravityTier({ currentTier: { id: 'free-tier' }, paidTier: { id: 'g1-pro-tier', name: 'Google AI Pro' } })).toBe('Pro');
    expect(parseAntigravityTier({ paidTier: { id: 'g1-ultra-tier', name: 'Google AI Ultra' } })).toBe('Ultra');
    expect(parseAntigravityTier({ paidTier: { id: 'g1-plus-tier' } })).toBe('Plus');
    expect(parseAntigravityTier({ currentTier: { id: 'free-tier', name: 'Antigravity' } })).toBe('Free');
    expect(parseAntigravityTier({ paidTier: { name: 'Premium', id: 'g1-pro-tier' } })).toBe('Pro');
    expect(parseAntigravityTier({ currentTier: { id: 'standard-tier' } })).toBeNull();
  });
});

describe('CpaClient and QuotaPoller', () => {
  it('falls back from v8 to v0 on 404, isolates per-account failures, and skips upstream calls for disabled accounts', async () => {
    const called: string[] = [];
    const fetchMock: FetchLike = async (url, init) => {
      called.push(url);
      if (url.endsWith('/v8/management/credentials')) return jsonResponse(404, {});
      if (url.endsWith('/v0/management/auth-files')) {
        return jsonResponse(200, {
          files: [
            { auth_index: 'c1', provider: 'claude', label: 'Primary', plan: 'Max 20x' },
            { auth_index: 'c2', provider: 'claude', label: 'Broken', plan: 'Pro' },
            { auth_index: 'c3', provider: 'claude', label: 'Off', disabled: true },
          ],
        });
      }
      if (url.endsWith('/v0/management/api-call')) {
        const body = JSON.parse(String(init?.body)) as { auth_index: string };

        if (body.auth_index === 'c1') return jsonResponse(200, { status_code: 200, body: { five_hour: { utilization: 25, resets_at: null } } });
        return jsonResponse(200, { status_code: 401, body: {} });
      }
      return jsonResponse(500, {});
    };

    const client = new CpaClient('http://127.0.0.1:8317', 'secret', fetchMock, () => 1000);
    const result = await client.poll(SETTINGS);

    expect('providers' in result).toBe(true);
    if (!('providers' in result)) return;
    expect(result.providers).toHaveLength(1);
    expect(result.providers[0]!.accounts.map((a) => [a.label, a.status, a.weight])).toEqual([
      ['Primary', 'ok', 10],
      ['Broken', 'error', 1],
      ['Off', 'disabled', 1],
    ]);
    // Disabled account never triggered api-call.
    expect(called.filter((u) => u.endsWith('/v0/management/api-call'))).toHaveLength(2);
  });

  it('fetches Claude tier from /api/oauth/profile when absent and caches it for 24 hours', async () => {
    let clock = 1_000;
    let profileCalls = 0;
    let profileStatus = 200;
    const fetchMock: FetchLike = async (url, init) => {
      if (url.endsWith('/v8/management/credentials')) {
        return jsonResponse(200, {
          credentials: [
            { auth_index: 'c1', provider: 'claude', label: 'Big' },
            { auth_index: 'c2', provider: 'claude', label: 'Small' },
          ],
        });
      }
      if (url.endsWith('/v8/management/requests/api-call')) {
        const body = JSON.parse(String(init?.body)) as { auth_index: string; url: string };

        if (body.url.endsWith('/api/oauth/profile')) {
          profileCalls++;
          if (profileStatus !== 200) return jsonResponse(200, { status_code: profileStatus, body: {} });
          return jsonResponse(200, {
            status_code: 200,
            body: { organization: { rate_limit_tier: body.auth_index === 'c1' ? 'default_claude_max_20x' : 'default_claude_max_5x' } },
          });
        }
        return jsonResponse(200, { status_code: 200, body: { five_hour: { utilization: 10, resets_at: null } } });
      }
      return jsonResponse(500, {});
    };

    const client = new CpaClient('http://127.0.0.1:8317', 'secret', fetchMock, () => clock);
    const first = await client.poll(SETTINGS);

    expect('providers' in first).toBe(true);
    if (!('providers' in first)) return;
    expect(first.providers[0]!.accounts.map((a) => [a.label, a.tier, a.weight])).toEqual([
      ['Big', 'Ultra', 10],
      ['Small', 'Max', 5],
    ]);
    expect(profileCalls).toBe(2);

    // Second poll within 24 hours reuses cached tiers.
    clock += 60_000;
    await client.poll(SETTINGS);
    expect(profileCalls).toBe(2);

    // After 24 hours, a 403 refusal preserves the previously known tiers and backs off for 24 hours.
    clock += TIER_TTL_MS;
    profileStatus = 403;
    const refused = await client.poll(SETTINGS);
    const afterRefusal = await client.poll(SETTINGS);

    expect(profileCalls).toBe(4);
    expect('providers' in refused && refused.providers[0]!.accounts.map((a) => a.tier)).toEqual(['Ultra', 'Max']);
    expect('providers' in afterRefusal && afterRefusal.providers[0]!.accounts.map((a) => a.tier)).toEqual(['Ultra', 'Max']);
  });

  it('uses stored Antigravity plans and keeps the last plan after a refused lookup', async () => {
    let clock = 0;
    const lookups: string[] = [];
    const client = new CpaClient(SETTINGS.cpaUrl, 'secret', async (url, init) => {
      if (url.endsWith('/credentials')) return jsonResponse(200, { credentials: [
        { auth_index: 'stored', provider: 'antigravity', plan: 'Pro' },
        { auth_index: 'missing', provider: 'antigravity' },
      ] });
      const body = JSON.parse(String(init?.body)) as { url: string; auth_index: string };

      if (body.url.endsWith(':loadCodeAssist')) {
        lookups.push(body.auth_index);
        return jsonResponse(200, { status_code: clock === 0 ? 200 : 400, body: clock === 0 ? { paidTier: { name: 'Ultra' } } : {} });
      }
      return jsonResponse(200, { body: { groups: [{ displayName: 'Gemini Models', buckets: [{ window: 'weekly', remainingFraction: 0.9 }] }] } });
    }, () => clock);

    await client.poll(SETTINGS);
    clock += TIER_TTL_MS;
    await client.poll(SETTINGS);
    const result = await client.poll(SETTINGS);

    expect(lookups).toEqual(['missing', 'missing']);
    expect('providers' in result && result.providers[0]!.accounts.map((account) => account.tier).sort()).toEqual(['Pro', 'Ultra']);
  });

  it('tries retrieveUserQuotaSummary for Antigravity, falls back to retrieveUserQuota on 404, keeps summary on 429, and reads the plan once', async () => {
    const upstreamUrls: string[] = [];
    const fetchMock: FetchLike = async (url, init) => {
      if (url.endsWith('/v8/management/credentials')) {
        return jsonResponse(200, { credentials: [{ auth_index: 'ag1', provider: 'antigravity', label: 'Main' }] });
      }
      if (url.endsWith('/v8/management/requests/api-call')) {
        const body = JSON.parse(String(init?.body)) as { url: string; method: string; data?: string };

        upstreamUrls.push(body.url);
        if (body.url.endsWith(':retrieveUserQuotaSummary')) return jsonResponse(200, { status_code: 404, body: {} });
        if (body.url.endsWith(':loadCodeAssist')) {
          expect([body.method, JSON.parse(body.data ?? '{}')]).toEqual(['POST', { metadata: { ideType: 'ANTIGRAVITY' } }]);
          return jsonResponse(200, { status_code: 200, body: { paidTier: { id: 'g1-ultra-tier', name: 'Google AI Ultra' } } });
        }
        return jsonResponse(200, { status_code: 200, body: { buckets: [{ modelId: 'gemini-3-flash', remainingFraction: 0.6, resetTime: null }] } });
      }
      return jsonResponse(500, {});
    };

    const client = new CpaClient('http://127.0.0.1:8317', 'secret', fetchMock, () => 1_000);
    const first = await client.poll(SETTINGS);
    const second = await client.poll(SETTINGS);

    expect('providers' in first && first.providers[0]!.accounts[0]!.windows[0]!.usedPercent).toBe(40);
    expect('providers' in second && second.providers[0]!.accounts[0]!.windows[0]!.usedPercent).toBe(40);
    expect('providers' in second && [second.providers[0]!.accounts[0]!.tier, second.providers[0]!.accounts[0]!.weight]).toEqual(['Ultra', 5]);
    expect(upstreamUrls).toEqual([
      'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary',
      'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota',
      'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist',
      'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota',
    ]);

    const summaryUrls: string[] = [];
    let mode: 'rate_limit' | 'ok' = 'rate_limit';
    const summaryClient = new CpaClient(
      'http://127.0.0.1:8317',
      'secret',
      async (url, init) => {
        if (url.endsWith('/v8/management/credentials')) return jsonResponse(200, { credentials: [{ auth_index: 'ag1', provider: 'antigravity', label: 'Main' }] });
        const body = JSON.parse(String(init?.body)) as { url: string };

        summaryUrls.push(body.url);
        if (mode === 'rate_limit') return jsonResponse(200, { status_code: 429, body: {} });
        return jsonResponse(200, { status_code: 200, body: { groups: [{ displayName: 'Gemini Models', buckets: [{ window: 'weekly', remainingFraction: 0.9 }] }] } });
      },
      () => 1_000,
    );
    const limited = await summaryClient.poll(SETTINGS);

    mode = 'ok';
    const ok = await summaryClient.poll(SETTINGS);

    expect('providers' in limited && limited.providers[0]!.accounts[0]!.status).toBe('error');
    expect('providers' in ok && ok.providers[0]!.accounts[0]!.windows).toEqual([{ kind: 'weekly', label: 'Gemini wk', usedPercent: 10, resetsAt: null }]);
    expect(summaryUrls).toEqual([
      'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary',
      'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary',
      'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist',
    ]);
  });

  it('does not mark an Antigravity account capped or turn primary pools red when only a non-primary bucket is at 100%', async () => {
    const client = new CpaClient(
      'http://127.0.0.1:8317',
      'secret',
      async (url, init) => {
        if (url.endsWith('/v8/management/credentials')) {
          return jsonResponse(200, { credentials: [{ auth_index: 'ag1', provider: 'antigravity', label: 'Main', plan: 'Pro' }] });
        }
        const body = JSON.parse(String(init?.body)) as { url: string };

        if (body.url.endsWith(':retrieveUserQuotaSummary')) {
          return jsonResponse(200, {
            status_code: 200,
            body: {
              groups: [
                {
                  displayName: 'Claude and GPT models',
                  buckets: [
                    { window: 'weekly', remainingFraction: 0 },
                    { window: '5h', remainingFraction: 0.5 },
                  ],
                },
                {
                  displayName: 'Gemini Models',
                  buckets: [
                    { window: 'weekly', remainingFraction: 0.65 },
                    { window: '5h', remainingFraction: 0.88 },
                  ],
                },
              ],
            },
          });
        }
        return jsonResponse(500, {});
      },
      () => 1_000,
    );

    const polled = await client.poll(SETTINGS);

    expect('providers' in polled).toBe(true);
    if (!('providers' in polled)) return;
    const accounts = polled.providers[0]!.accounts;
    const account = accounts[0]!;

    expect(account.status).toBe('ok');
    expect(weightedPool(accounts, 'five_hour')).toEqual({ percent: 12, level: 'normal' });
    expect(weightedPool(accounts, 'weekly')).toEqual({ percent: 35, level: 'normal' });
    expect(accountLevel(account)).toBe('error');
  });

  it('polls only while pages are open, keeps stale data on CPA failure, and enforces manual refresh cooldown', async () => {
    let clock = 10_000;
    let openedHandler: ((key: string, send: (data: unknown) => void) => void) | null = null;
    let closedHandler: ((key: string) => void) | null = null;
    const open = new Set<string>();
    const sent: unknown[] = [];
    const pages: PollerPages = {
      opened: (h) => { openedHandler = h; },
      closed: (h) => { closedHandler = h; },
      pages: () => [...open],
      send: (_key, data) => { sent.push(data); },
    };

    let mode: 'ok' | 'fail' = 'ok';
    const pollSpy = vi.fn(async () =>
      mode === 'ok'
        ? { providers: [{ id: 'claude' as const, name: 'Claude', accounts: [] }] }
        : { error: 'CLIProxyAPI could not be reached' },
    );

    const poller = new QuotaPoller({ poll: pollSpy }, SETTINGS, pages, () => clock);

    expect(pollSpy).not.toHaveBeenCalled();

    open.add('p1');
    openedHandler!('p1', (d) => sent.push(d));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(pollSpy).toHaveBeenCalledTimes(1);

    // Manual refresh inside cooldown does not re-poll.
    await poller.refreshNow();
    expect(pollSpy).toHaveBeenCalledTimes(2);
    clock += 1000;
    await poller.refreshNow();
    expect(pollSpy).toHaveBeenCalledTimes(2);

    // After cooldown, a failing poll keeps previous providers marked stale.
    clock += REFRESH_COOLDOWN_MS;
    mode = 'fail';
    const stale = await poller.refreshNow();

    expect([stale.stale, stale.error, stale.providers.length]).toEqual([true, 'CLIProxyAPI could not be reached', 1]);

    open.delete('p1');
    closedHandler!('p1');
    poller.stop();
  });
});
