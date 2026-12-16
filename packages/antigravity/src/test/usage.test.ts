import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Exec } from '@volant/domain/contract/harness';
import { AgyUsage, parseUsage, turnLimit, usageLimit, usageWindows, USAGE_FRESH_MS } from '../usage.js';

const result = (code: number, stdout: string) => ({ code, stdout, stderr: '', missing: false, timedOut: false });
const OUTPUT = readFileSync(join(import.meta.dirname, 'fixtures', 'agy-usage.json'), 'utf8');
const BUCKETS = parseUsage(OUTPUT)!;
const spent = BUCKETS.map((one) => (one.window === '5h' && one.group === 'Gemini Models' ? { ...one, remaining: 0 } : one));

describe('agy usage', () => {
  it('reads each group’s limits from agy usage --json, and nothing from other output', () => {
    expect(BUCKETS).toEqual([
      expect.objectContaining({ group: 'Gemini Models', window: 'weekly', remaining: 0.9869861602783203, resetsAt: Date.parse('2026-12-21T16:00:29Z') }),
      expect.objectContaining({ group: 'Gemini Models', window: '5h', remaining: 1, resetsAt: Date.parse('2026-12-16T04:20:40Z') }),
      expect.objectContaining({ group: 'Claude and GPT models', window: 'weekly', remaining: 1, resetsAt: null }),
      expect.objectContaining({ group: 'Claude and GPT models', window: '5h', remaining: 1, resetsAt: null }),
    ]);
    expect(BUCKETS[0]!.models).toContain('Gemini 4 Hydrogen');
    expect(parseUsage('Gemini Models\tWeekly')).toBeNull();
    expect(parseUsage('{"command":{}}')).toBeNull();
    expect(parseUsage(JSON.stringify({ command: { data: { groups: [{ name: 'G', buckets: [{ window: '2d', remaining_fraction: 0.5 }, { window: 'x' }] }] } } }))).toEqual([{ group: 'G', models: '', window: '2d', remaining: 0.5, resetsAt: null }]);
  });

  it('names every group’s windows for a model no group lists, and reads other window lengths', () => {
    expect(usageWindows(BUCKETS, null).map((one) => [one.minutes, one.limit])).toEqual([
      [300, 'Gemini Models'],
      [300, 'Claude and GPT models'],
      [10_080, 'Gemini Models'],
      [10_080, 'Claude and GPT models'],
    ]);
    expect(usageWindows([{ group: 'G', models: 'M', window: '2d', remaining: 0.25, resetsAt: null }, { group: 'G', models: 'M', window: 'odd', remaining: 1, resetsAt: null }], 'M')).toEqual([
      { minutes: 2_880, limit: null, usedPercent: 75, resetsAt: null },
      { minutes: null, limit: null, usedPercent: 0, resetsAt: null },
    ]);
  });

  it('finds a turn’s used-up limit of its model’s group only, none for a model of no known group, else a throttle its error names', () => {
    expect(usageLimit(BUCKETS, 'Gemini 4 Hydrogen')).toBeNull();
    expect(usageLimit(spent, 'Gemini 4 Hydrogen')).toEqual({ kind: 'usage', window: '5h', resetsAt: Date.parse('2026-12-16T04:20:40Z'), exact: true, cli: false, message: 'Gemini Models: 5h limit used up' });
    expect(usageLimit(spent, 'Claude Opus 5.5')).toBeNull();
    expect(usageLimit(spent, null)).toBeNull();
    expect(turnLimit(spent, 'Gemini 4 Neon', { state: 'idle', detail: null })).toEqual(expect.objectContaining({ kind: 'usage' }));
    expect(turnLimit(BUCKETS, 'Gemini 4 Neon', { state: 'failed', detail: 'RESOURCE_EXHAUSTED (429)' })).toEqual({ kind: 'throttle', window: null, resetsAt: null, exact: false, cli: false, message: 'RESOURCE_EXHAUSTED (429)' });
    expect(turnLimit(BUCKETS, 'Gemini 4 Neon', { state: 'failed', detail: 'The model failed.' })).toBeNull();
    expect(turnLimit(BUCKETS, 'Gemini 4 Neon', { state: 'idle', detail: null })).toBeNull();
  });

  it('runs agy usage --json at most once a minute, keeping the last read while a new one fails', async () => {
    let now = 0;
    const exec = vi.fn<Exec>(async () => result(0, OUTPUT));
    const usage = new AgyUsage({ exec, launch: () => ({ file: 'agy', args: [], program: 'agy' }), now: () => now });

    expect(await Promise.all([usage.read(), usage.read()])).toEqual([BUCKETS, BUCKETS]);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec.mock.calls[0]!.slice(0, 2)).toEqual(['agy', ['usage', '--json']]);

    now = USAGE_FRESH_MS;
    exec.mockResolvedValueOnce(result(1, ''));
    expect(await usage.read()).toEqual(BUCKETS);

    // A turn end asks for a read made since it, not the last one.
    expect(await usage.read(USAGE_FRESH_MS + 1)).toEqual({ error: 'agy usage did not answer since the turn ended.' });
    now = USAGE_FRESH_MS + 5;
    expect(await usage.read(USAGE_FRESH_MS + 1)).toEqual(BUCKETS);
    expect(await usage.read(USAGE_FRESH_MS + 1)).toEqual(BUCKETS);

    const fresh = new AgyUsage({ exec, launch: () => ({ file: 'agy', args: [], program: 'agy' }), now: () => now });

    exec.mockResolvedValueOnce(result(1, ''));
    expect(await fresh.read()).toEqual({ error: 'agy usage did not answer (exit code 1).' });
    exec.mockResolvedValueOnce(result(0, 'text'));
    expect(await fresh.read()).toEqual({ error: 'agy usage did not answer in a known form.' });
    exec.mockRejectedValueOnce(new Error('spawn failed'));
    expect(await fresh.read()).toEqual({ error: 'agy usage did not answer (exit code null).' });
  });
});
