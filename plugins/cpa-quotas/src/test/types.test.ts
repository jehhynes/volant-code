import { describe, expect, it } from 'vitest';
import { accountLevel, accountWeight, defaultTierWeight, quotaLevel, snapshotOf, weightedPool } from '../types.js';
import type { AccountQuota } from '../types.js';

const acc = (patch: Partial<AccountQuota>): AccountQuota => ({
  id: 'a1',
  label: 'Primary',
  tier: 'Pro',
  weight: 1,
  status: 'ok',
  windows: [
    { kind: 'five_hour', label: '5-hour', usedPercent: 20, resetsAt: null },
    { kind: 'weekly', label: 'Weekly', usedPercent: 30, resetsAt: null },
  ],
  ...patch,
});

describe('quota levels and weighting', () => {
  it('applies discrete thresholds: <75 normal, 75-99 warning, 100 or capped/error red', () => {
    expect([quotaLevel(0), quotaLevel(74.9), quotaLevel(75), quotaLevel(99.9), quotaLevel(100)]).toEqual(['normal', 'normal', 'warning', 'warning', 'error']);
    expect([quotaLevel(10, 'capped'), quotaLevel(10, 'error')]).toEqual(['error', 'error']);
  });

  it('infers tier weights and honors explicit overrides by label or auth_index', () => {
    expect([defaultTierWeight('claude', 'Max 20x'), defaultTierWeight('claude', 'Max 5x'), defaultTierWeight('claude', 'Pro'), defaultTierWeight('claude', null)]).toEqual([10, 5, 1, 1]);
    expect(['20x', '5x'].map((tier) => defaultTierWeight('claude', tier))).toEqual([10, 5]);
    expect(['Ultra', 'Max', 'Team (Max limits)', 'Enterprise (Ultra limits)'].map((tier) => defaultTierWeight('claude', tier))).toEqual([10, 5, 5, 10]);
    expect(['promax', 'Pro 500', 'Pro 200', 'Pro 100', 'edu_pro'].map((tier) => defaultTierWeight('codex', tier))).toEqual([25, 25, 10, 5, 1]);
    expect([defaultTierWeight('codex', 'Pro'), defaultTierWeight('codex', 'prolite'), defaultTierWeight('codex', 'Plus')]).toEqual([10, 5, 1]);
    expect([defaultTierWeight('antigravity', 'AI Ultra'), defaultTierWeight('antigravity', 'Pro')]).toEqual([5, 1]);
    expect(accountWeight('claude', 'auth-1', 'Primary', 'Pro', { Primary: 15 })).toBe(15);
    expect(accountWeight('claude', 'auth-1', 'Primary', 'Pro', { 'auth-1': 8 })).toBe(8);
  });

  it('includes weekly-only Ultra usage only in the weekly pool', () => {
    const accounts = [
      acc({ tier: 'Ultra', weight: 10, windows: [{ kind: 'weekly', label: 'Weekly', usedPercent: 90, resetsAt: null }] }),
      acc({ id: 'a2', tier: 'Max', weight: 5 }),
    ];

    expect(weightedPool(accounts, 'weekly')?.percent).toBe(70);
    expect(weightedPool(accounts, 'five_hour')?.percent).toBe(20);
  });

  it('computes cumulative weighted pool averages without letting a small capped account skew a large fresh one', () => {
    const proCapped = [
      acc({ id: 'c1', label: 'Primary', weight: 20, windows: [{ kind: 'five_hour', label: '5-hour', usedPercent: 10, resetsAt: null }] }),
      acc({ id: 'c2', label: 'Studio', weight: 5, windows: [{ kind: 'five_hour', label: '5-hour', usedPercent: 20, resetsAt: null }] }),
      acc({ id: 'c3', label: 'Backup', weight: 1, status: 'capped', windows: [{ kind: 'five_hour', label: '5-hour', usedPercent: 100, resetsAt: null }] }),
    ];
    const pool = weightedPool(proCapped, 'five_hour')!;

    // (20*10 + 5*20 + 1*100) / 26 = 400 / 26 = 15.38% -> normal
    expect(Math.round(pool.percent)).toBe(15);
    expect(pool.level).toBe('normal');
    expect(proCapped.map(accountLevel)).toEqual(['normal', 'normal', 'error']);
  });

  it('turns pool amber when the largest account caps while smaller accounts remain, and red only when all accounts cap', () => {
    const maxCapped = [
      acc({ id: 'c1', weight: 20, status: 'capped', windows: [{ kind: 'five_hour', label: '5-hour', usedPercent: 100, resetsAt: null }] }),
      acc({ id: 'c2', weight: 5, windows: [{ kind: 'five_hour', label: '5-hour', usedPercent: 30, resetsAt: null }] }),
      acc({ id: 'c3', weight: 1, windows: [{ kind: 'five_hour', label: '5-hour', usedPercent: 12, resetsAt: null }] }),
    ];
    const partial = weightedPool(maxCapped, 'five_hour')!;

    expect(Math.round(partial.percent)).toBe(83);
    expect(partial.level).toBe('warning');

    const allCapped = maxCapped.map((a) => ({ ...a, status: 'capped' as const, windows: [{ kind: 'five_hour' as const, label: '5-hour', usedPercent: 100, resetsAt: null }] }));
    const full = weightedPool(allCapped, 'five_hour')!;

    expect(full.percent).toBe(100);
    expect(full.level).toBe('error');
  });

  it('excludes disabled and errored accounts from the denominator and takes the highest bucket for multi-bucket accounts', () => {
    const accounts = [
      acc({
        id: 'g1',
        weight: 5,
        windows: [
          { kind: 'five_hour', label: 'Gemini', usedPercent: 30, resetsAt: null },
          { kind: 'five_hour', label: 'Other', usedPercent: 80, resetsAt: null },
        ],
      }),
      acc({ id: 'g2', weight: 5, status: 'error', error: 'Expired', windows: [] }),
      acc({ id: 'g3', weight: 5, status: 'disabled', windows: [] }),
    ];
    const pool = weightedPool(accounts, 'five_hour')!;

    expect(pool).toEqual({ percent: 80, level: 'warning' });
  });

  it('validates wire snapshots with snapshotOf', () => {
    expect(snapshotOf({ at: 1, stale: false, error: null, pips: 'always', providers: [] })).not.toBeNull();
    expect(snapshotOf({ at: 'bad', stale: false, error: null, pips: 'always', providers: [] })).toBeNull();
    expect(snapshotOf({ at: 1, stale: false, error: null, pips: 'bogus', providers: [] })).toBeNull();
  });
});
