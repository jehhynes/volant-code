import { describe, expect, it } from 'vitest';
import { credentialsOf, environmentUrl, keyText, otherEnvironment, ownEnvironment, streamInit } from '../environment.js';

describe("an environment's addresses (environment.ts)", () => {
  it("reaches the page's own environment by its paths with its own origin's cookie, and another at its address with that one's", () => {
    const own = ownEnvironment({ origin: 'https://desktop.example.ts.net', hostname: 'desktop.example.ts.net' });
    const other = otherEnvironment('https://laptop.example.ts.net');

    expect([environmentUrl(own, '/page/ping'), credentialsOf(own), streamInit(own)]).toEqual(['/page/ping', 'same-origin', undefined]);
    expect([environmentUrl(other, '/page/ping'), credentialsOf(other), streamInit(other)]).toEqual(['https://laptop.example.ts.net/page/ping', 'include', { withCredentials: true }]);
  });

  it('is local only for the page\'s own environment opened at a loopback address', () => {
    expect(ownEnvironment({ origin: 'http://127.0.0.1:47600', hostname: '127.0.0.1' }).local).toBe(true);
    expect(ownEnvironment({ origin: 'http://localhost:47600', hostname: 'localhost' }).local).toBe(true);
    expect(ownEnvironment({ origin: 'https://desktop.example.ts.net', hostname: 'desktop.example.ts.net' }).local).toBe(false);
    expect(otherEnvironment('http://127.0.0.1:47601').local).toBe(false);
  });

  it('tells apart the same page key from two environments as text', () => {
    const own = ownEnvironment({ origin: 'https://desktop.example.ts.net', hostname: 'desktop.example.ts.net' });
    const other = otherEnvironment('https://laptop.example.ts.net');

    expect(keyText({ environment: own, value: 'k' })).not.toBe(keyText({ environment: other, value: 'k' }));
    expect(keyText(null)).toBe('');
  });
});
