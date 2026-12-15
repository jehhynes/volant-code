import { describe, expect, it } from 'vitest';
import { auditShape, cliVersion } from '../shapes.js';

describe('auditShape', () => {
  it('logs a shape neither read nor ignored once per process, with the line’s version or the detected one', () => {
    const logs: Array<[string, string | undefined]> = [];
    const log = (line: string, level?: string) => logs.push([line, level]);
    const read = new Set(['known']);
    const ignored = { skipped: 'Not shown.' };

    cliVersion('test-cli', '1.2.3');
    auditShape(log, 'test-cli', 'known', read, ignored);
    auditShape(log, 'test-cli', 'skipped', read, ignored);
    auditShape(log, 'test-cli', 'new-shape', read, ignored);
    auditShape(log, 'test-cli', 'new-shape', read, ignored);
    auditShape(log, 'test-cli', 'other-shape', read, ignored, '1.2.4');
    cliVersion('test-cli', null);
    auditShape(log, 'test-cli', 'third-shape', read, ignored);
    // An inherited property is no ignored shape.
    auditShape(log, 'test-cli', 'toString', read, ignored);

    expect(logs).toEqual([
      ['test-cli 1.2.3 sent new-shape, which Volant Code neither reads nor ignores', 'info'],
      ['test-cli 1.2.4 sent other-shape, which Volant Code neither reads nor ignores', 'info'],
      ['test-cli (version unknown) sent third-shape, which Volant Code neither reads nor ignores', 'info'],
      ['test-cli (version unknown) sent toString, which Volant Code neither reads nor ignores', 'info'],
    ]);
  });
});
