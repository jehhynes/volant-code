import { describe, expect, it } from 'vitest';
import { frameUrl, fromFrame } from '../pluginFrame.js';

describe('a plugin frame', () => {
  it('takes only the messages the protocol names, in their shapes, and drops the rest', () => {
    expect([
      fromFrame({ type: 'ready' }),
      fromFrame({ type: 'call', id: 3, route: 'summary', input: { days: 2 } }),
      fromFrame({ type: 'open', target: { workItem: 12 } }),
      fromFrame({ type: 'open', target: { url: 'https://example.test/a' } }),
      fromFrame({ type: 'open', target: { settings: true } }),
      fromFrame({ type: 'copy', text: 'Done: w12' }),
    ]).toEqual([
      { type: 'ready' },
      { type: 'call', id: 3, route: 'summary', input: { days: 2 } },
      { type: 'open', target: { workItem: 12 } },
      { type: 'open', target: { url: 'https://example.test/a' } },
      { type: 'open', target: { settings: true } },
      { type: 'copy', text: 'Done: w12' },
    ]);
    for (const message of [null, 'ready', { type: 'init' }, { type: 'call', id: 1.5, route: 'a' }, { type: 'call', id: 1, route: 'a'.repeat(101) }, { type: 'open', target: { url: 'javascript:alert(1)' } }, { type: 'open', target: { workItem: 0 } }, { type: 'open', target: { settings: 'yes' } }, { type: 'copy', text: 7 }, { type: 'copy', text: 'x'.repeat(1_000_001) }]) {
      expect(fromFrame(message)).toBeNull();
    }
  });

  it("is served from its environment's plugin route under the page key, each part of its path encoded", () => {
    const own = { address: 'http://127.0.0.1:47616', own: true, local: true } as never;
    const other = { address: 'https://laptop.example.ts.net', own: false, local: false } as never;

    expect(frameUrl({ environment: own, value: 'k/1' }, 'week-log', 'sub/app one.html')).toBe('/page/plugin/k%2F1/week-log/sub/app%20one.html');
    expect(frameUrl({ environment: other, value: 'k2' }, 'week-log', 'app.html')).toBe('https://laptop.example.ts.net/page/plugin/k2/week-log/app.html');
  });
});
