import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EnvironmentChoice } from '../../../../packages/web/src/connection/dialogEnvironment.js';
import type { PluginSlice } from '../../../../packages/web/src/plugins/pluginPages.js';
import { parseAntigravityUsage } from '../cpa.js';
import { quotaMeter } from '../quotaMeter.js';
import type { Kept } from '../quotaMeter.js';
import { defaultTierWeight } from '../types.js';
import type { QuotaSnapshot } from '../types.js';

function makeSlice<T>(initial: T): PluginSlice<T> {
  let value = initial;
  const listeners = new Set<(next: T, prev: T) => void>();

  return {
    get: () => value,
    set: (next) => {
      const prev = value;

      value = next;
      for (const listener of listeners) listener(next, prev);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

const SNAPSHOT: QuotaSnapshot = {
  at: 1_700_000_000_000,
  stale: false,
  error: null,
  pips: 'always',
  providers: [
    {
      id: 'claude',
      name: 'Claude',
      accounts: [
        {
          id: 'c1',
          label: 'Primary',
          tier: 'Max',
          weight: 5,
          status: 'capped',
          windows: [
            { kind: 'five_hour', label: '5-hour', usedPercent: 100, resetsAt: 1_700_003_600_000 },
            { kind: 'weekly', label: 'Weekly', usedPercent: 80, resetsAt: null },
          ],
        },
        {
          id: 'c2',
          label: 'Backup',
          tier: 'Pro',
          weight: 1,
          status: 'ok',
          windows: [
            { kind: 'five_hour', label: '5-hour', usedPercent: 10, resetsAt: null },
            { kind: 'weekly', label: 'Weekly', usedPercent: 20, resetsAt: null },
          ],
        },
      ],
    },
  ],
};

const CHOICES: EnvironmentChoice[] = [
  { address: 'https://dev.ts.net', name: 'dev-box', icon: 'linux', local: true, reached: true },
  { address: 'https://cpa.ts.net', name: 'mac-mini', icon: 'apple', local: false, reached: true },
];

const roots: HTMLElement[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) render(null, root);
});

describe('quotaMeter', () => {
  it('renders nothing while no reached environment has sent a snapshot', () => {
    const meter = quotaMeter(makeSlice<ReadonlyMap<string, Kept>>(new Map()), {
      choices: () => CHOICES,
      connected: () => true,
      state: () => 'on',
      refresh: vi.fn(),
      now: () => 1_700_000_010_000,
    });
    const root = document.createElement('div');

    roots.push(root);
    act(() => render(<meter.Strip />, root));
    expect(root.innerHTML).toBe('');
  });

  it('shows Codex status labels and preserves unknown plan codes', () => {
    const meter = quotaMeter(makeSlice<ReadonlyMap<string, Kept>>(new Map()), {
      choices: () => CHOICES,
      connected: () => true,
      state: () => 'on',
      refresh: vi.fn(),
      now: () => SNAPSHOT.at,
    });
    const accounts = ['prolite', 'pro', 'promax', 'team', 'futurePlan', null].map((tier) => ({
      ...SNAPSHOT.providers[0]!.accounts[1]!, id: tier ?? 'unknown', tier,
      weight: tier === null ? 7 : tier === 'team' ? 3 : defaultTierWeight('codex', tier),
    }));

    meter.hello('https://cpa.ts.net', { key: 'k1', host: 'mac-mini' });
    meter.reading('https://cpa.ts.net', { ...SNAPSHOT, providers: [{ id: 'codex', name: 'Codex', accounts }] });
    const root = document.createElement('div');

    roots.push(root);
    act(() => render(<meter.Strip />, root));
    act(() => root.querySelector<HTMLButtonElement>('[data-provider="codex"]')!.click());
    expect([...root.querySelectorAll('.quota-account-tier')].map((el) => el.textContent)).toEqual([
      ' · Pro 100 (5x)', ' · Pro 200 (10x)', ' · Pro 500 (25x)', ' · Business (3x)', ' · futurePlan (1x)', ' · 7x',
    ]);
  });

  it('renders a remote CPA collector snapshot on a viewer-only machine, applies 75%/100% levels, and routes Refresh to the CPA host', () => {
    const refresh = vi.fn(async () => SNAPSHOT);
    const meter = quotaMeter(makeSlice<ReadonlyMap<string, Kept>>(new Map()), {
      choices: () => CHOICES,
      connected: () => true,
      state: () => 'on',
      refresh,
      now: () => 1_700_000_010_000,
    });

    meter.hello('https://cpa.ts.net', { key: 'k1', host: 'mac-mini' });
    meter.reading('https://cpa.ts.net', SNAPSHOT);

    const root = document.createElement('div');

    roots.push(root);
    act(() => render(<meter.Strip />, root));

    const btn = root.querySelector<HTMLButtonElement>('[data-action="quota-meter"][data-provider="claude"]');

    expect(btn).not.toBeNull();
    // Weighted 5-hour = (5*100 + 1*10)/6 = 85% -> warning (amber), NOT red because Backup still has headroom.
    expect(btn!.querySelector('.quota-outer')?.classList.contains('warning')).toBe(true);
    // Two pips: first capped (error), second ok (normal).
    const pips = [...btn!.querySelectorAll('.quota-pip')];

    expect(pips.map((p) => p.classList.contains('error'))).toEqual([true, false]);

    // Open flyout card and click Refresh -> calls refresh on the remote CPA environment address.
    act(() => btn!.click());
    expect(root.querySelector('.quota-account-tier')?.textContent).toBe(' · Max (5x)');
    expect(root.querySelector('.quota-card-host')?.textContent).toBe('CLI Proxy API · mac-mini');
    const refreshBtn = root.querySelector<HTMLButtonElement>('[data-action="quota-refresh"]')!;

    act(() => refreshBtn.click());
    expect(refresh).toHaveBeenCalledWith('https://cpa.ts.net');
  });

  it('scrolls only the card body: the head and the error banner sit outside it, the provider sections inside', () => {
    const meter = quotaMeter(makeSlice<ReadonlyMap<string, Kept>>(new Map()), {
      choices: () => CHOICES,
      connected: () => true,
      state: () => 'on',
      refresh: async () => SNAPSHOT,
      now: () => 1_700_000_010_000,
    });

    meter.hello('https://cpa.ts.net', { key: 'k1', host: 'mac-mini' });
    meter.reading('https://cpa.ts.net', { ...SNAPSHOT, error: 'CLI Proxy API timed out' });

    const root = document.createElement('div');

    roots.push(root);
    act(() => render(<meter.Strip />, root));
    act(() => root.querySelector<HTMLButtonElement>('[data-action="quota-meter"]')!.click());

    const card = root.querySelector('.quota-card')!;
    const body = card.querySelector('.quota-card-body')!;

    expect([...card.children].map((child) => child.className)).toEqual(['quota-card-head', 'quota-card-error', 'quota-card-body']);
    expect(body.querySelectorAll('.quota-section').length).toBe(1);
  });

  it("draws Server's Subscriptions page from the environment that collects the quotas, as the strip does, and refreshes that environment", () => {
    const refresh = vi.fn(async () => SNAPSHOT);
    const meter = quotaMeter(makeSlice<ReadonlyMap<string, Kept>>(new Map()), { choices: () => CHOICES, connected: () => true, state: () => 'on', refresh, now: () => 1_700_000_010_000 });
    const root = document.createElement('div');

    // dev-box, the environment the page is on, has no management key; mac-mini runs CLI Proxy API.
    meter.hello('https://dev.ts.net', { key: 'k0', host: 'dev-box' });
    meter.clear('https://dev.ts.net');
    meter.hello('https://cpa.ts.net', { key: 'k1', host: 'mac-mini' });
    meter.reading('https://cpa.ts.net', SNAPSHOT);
    roots.push(root);
    act(() => render(<meter.Page />, root));

    expect([root.querySelector('.quota-card-title')?.textContent, root.querySelectorAll('.quota-page > .quota-card-body .quota-section').length]).toEqual(['CLI Proxy API · mac-mini', 1]);
    act(() => root.querySelector<HTMLButtonElement>('[data-action="quota-refresh"]')!.click());
    expect(refresh).toHaveBeenCalledWith('https://cpa.ts.net');
  });

  it('says why the page shows no quotas: still reading, no environment with a management key, or none listed', () => {
    const states = new Map<string, 'on' | 'off'>([['https://dev.ts.net', 'on']]);
    const meter = quotaMeter(makeSlice<ReadonlyMap<string, Kept>>(new Map()), {
      choices: () => CHOICES,
      connected: (address) => address === 'https://dev.ts.net',
      state: (address) => states.get(address) ?? 'absent',
      refresh: async () => SNAPSHOT,
    });
    const root = document.createElement('div');
    const said = (): string | null | undefined => {
      act(() => render(<meter.Page />, root));
      return root.querySelector('.quota-page-empty')?.textContent;
    };

    roots.push(root);
    meter.hello('https://dev.ts.net', { key: 'k1', host: 'desk' });
    expect(said()).toBe('Reading quotas…');
    meter.reading('https://dev.ts.net', { ...SNAPSHOT, providers: [] });
    expect(said()).toBe('CLI Proxy API lists no subscriptions.');
    meter.clear('https://dev.ts.net');
    expect(said()).toBe('No environment reads CLI Proxy API quotas. Set the management key file in Settings › Plugins on the environment that runs CLI Proxy API.');
    // A snapshot whose read failed still shows, with its error.
    meter.reading('https://dev.ts.net', { ...SNAPSHOT, providers: [], error: 'CLI Proxy API returned HTTP 500.' });
    expect([said(), root.querySelector('.quota-card-error')?.textContent]).toEqual([undefined, 'CLI Proxy API returned HTTP 500.']);
    // Turned off, its readings no longer count.
    states.set('https://dev.ts.net', 'off');
    expect(said()).toBe('No environment reads CLI Proxy API quotas. Set the management key file in Settings › Plugins on the environment that runs CLI Proxy API.');
  });

  it('hides cached readings when the collector switches off or clears to viewer-only, and surfaces refresh failures in the card', async () => {
    let pluginState: 'on' | 'off' = 'on';
    const refresh = vi.fn(async () => {
      throw new Error('CPA collector timed out.');
    });
    const meter = quotaMeter(makeSlice<ReadonlyMap<string, Kept>>(new Map()), {
      choices: () => CHOICES,
      connected: () => true,
      state: (addr) => (addr === 'https://cpa.ts.net' ? pluginState : 'on'),
      refresh,
      now: () => 1_700_000_010_000,
    });

    meter.hello('https://cpa.ts.net', { key: 'k1', host: 'mac-mini' });
    meter.reading('https://cpa.ts.net', SNAPSHOT);

    const root = document.createElement('div');

    roots.push(root);
    act(() => render(<meter.Strip />, root));
    act(() => root.querySelector<HTMLButtonElement>('[data-action="quota-meter"]')!.click());
    act(() => root.querySelector<HTMLButtonElement>('[data-action="quota-refresh"]')!.click());
    await vi.waitFor(() => expect(root.querySelector('.quota-card-error')?.textContent).toBe('CPA collector timed out.'));

    // Switching the collector plugin off hides the stale widget immediately.
    pluginState = 'off';
    act(() => render(<meter.Strip />, root));
    expect(root.innerHTML).toBe('');

    // Re-enabling and clearing (collector -> viewer-only transition) also leaves it hidden.
    pluginState = 'on';
    meter.clear('https://cpa.ts.net');
    act(() => render(<meter.Strip />, root));
    expect(root.innerHTML).toBe('');
  });

  it('uses primary Gemini stats for the Antigravity tooltip, rings, and section header while listing all rows in the card', () => {
    const parsed = parseAntigravityUsage(
      {
        groups: [
          {
            displayName: 'Claude and GPT models',
            buckets: [
              { window: 'weekly', remainingFraction: 0.43, resetTime: '2026-12-24T19:00:00Z' },
              { window: '5h', remainingFraction: 0.56 },
            ],
          },
          {
            displayName: 'Gemini Models',
            buckets: [
              { window: 'weekly', remainingFraction: 0.65, resetTime: '2026-12-28T16:00:00Z' },
              { window: '5h', remainingFraction: 0.88, resetTime: '2026-12-24T16:00:00Z' },
            ],
          },
        ],
      },
      Date.parse('2026-12-24T11:00:00Z'),
    );

    expect('windows' in parsed).toBe(true);
    if (!('windows' in parsed)) return;

    const meter = quotaMeter(makeSlice<ReadonlyMap<string, Kept>>(new Map()), {
      choices: () => CHOICES,
      connected: () => true,
      state: () => 'on',
      refresh: vi.fn(),
      now: () => Date.parse('2026-12-24T11:00:00Z'),
    });

    meter.hello('https://cpa.ts.net', { key: 'k1', host: 'mac-mini' });
    meter.reading('https://cpa.ts.net', {
      ...SNAPSHOT,
      providers: [
        {
          id: 'antigravity',
          name: 'Antigravity',
          accounts: [{ id: 'ag1', label: 'alex@example.test', tier: 'Pro', weight: 1, status: 'ok', windows: parsed.windows }],
        },
      ],
    });

    const root = document.createElement('div');

    roots.push(root);
    act(() => render(<meter.Strip />, root));

    const btn = root.querySelector<HTMLButtonElement>('[data-action="quota-meter"][data-provider="antigravity"]')!;

    expect(btn.getAttribute('data-tip')).toBe('Antigravity: 5-hour ~12% used · Weekly ~35% used (1 subscription)');
    expect(btn.querySelector('.quota-outer')?.getAttribute('data-value')).toBe('12');
    expect(btn.querySelector('.quota-inner')?.getAttribute('data-value')).toBe('35');

    act(() => btn.click());
    expect([...root.querySelectorAll('.quota-section-pct')].map((el) => el.textContent)).toEqual(['12% used', '35% used']);
    expect([...root.querySelectorAll('.quota-win-label')].map((el) => el.textContent)).toEqual(['Claude 5h', 'Claude wk', 'Gemini 5h', 'Gemini wk']);
    expect([...root.querySelectorAll('.quota-win-val')].map((el) => el.textContent)).toEqual(['44%', '57%', '12%', '35%']);
  });
});
