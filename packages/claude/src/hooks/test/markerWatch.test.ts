import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withinTest } from '../../../../../tools/vitest-wait.js';
import { LATE_WATCH_MS } from '@volant/core/watchRules';
import { PERMISSION_LOG_KEEP_MS } from '../../terminal/permissions.js';
import { MARKER_KEEP_MS } from '../install.js';
import { MARKER_MS, MARKER_SETTLE_MS, MARKER_WATCH_RETRY_MS, MarkerWatch } from '../markerWatch.js';
import type { MarkerWatchPorts } from '../markerWatch.js';

let dir: string;
let watch: MarkerWatch | null;
/** Fake time the waits advanced, which stays below the fallback read's `MARKER_MS`. */
let advanced: number;
const realTimeout = globalThis.setTimeout;

// Timers are fake and only the watch's own settle and retry timeouts are fired, so a read comes from the file system's event, never from the
// fallback timer.
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-markers-'));
  watch = null;
  advanced = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  watch?.close();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

function advance(ms: number): void {
  advanced += ms;
  expect(advanced).toBeLessThan(MARKER_MS);
  vi.advanceTimersByTime(ms);
}

/** Waits in real time for `check` to pass as file system events arrive, firing a settle timeout an event started (one past the two intervals). */
async function eventually(check: () => void): Promise<void> {
  const deadline = Date.now() + withinTest().timeout;

  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
    }

    if (vi.getTimerCount() > 2) advance(MARKER_SETTLE_MS);
    await new Promise((resolve) => realTimeout(resolve, 10));
  }
}

/** Writes the marker of session `id`, `ageMs` old. */
function marker(id: string, ageMs = 0): void {
  const path = join(dir, 'activity', `${id}.json`);

  writeFileSync(path, JSON.stringify({ sessionId: id, event: 'Stop' }));
  const at = new Date(Date.now() - ageMs);
  utimesSync(path, at, at);
}

/** A watch over `dir` whose store knows `known` and whose active sessions run `launches`, opened. */
function opened(options: { pruneMs?: number; watchStartsLate?: boolean } = {}, known = new Set<string>(), launches = new Set<string>()) {
  const ports = { volantFolder: dir, nativeSessionIds: () => known, launches: () => launches, read: vi.fn<() => void>(), active: () => true, log: vi.fn<MarkerWatchPorts['log']>(), ...options };

  watch = new MarkerWatch(ports);
  watch.open();
  return ports;
}

const OLD = MARKER_KEEP_MS + 60_000;

describe("the watch over the hooks' activity markers", () => {
  it('reads the markers soon after a hook writes one', async () => {
    const ports = opened();

    marker('native-1');
    await eventually(() => expect(ports.read).toHaveBeenCalled());
  });

  it('reads once after a watch that starts late has started, which catches a marker written as it started, and not after one that starts live', () => {
    const late = opened({ watchStartsLate: true });

    advance(LATE_WATCH_MS);
    expect(late.read).toHaveBeenCalledTimes(1);
    watch?.close();

    const live = opened({ watchStartsLate: false });

    advance(LATE_WATCH_MS);
    expect(live.read).not.toHaveBeenCalled();
  });

  it("deletes week-old markers of sessions the store does not hold at its start and on its timer, logging how many", async () => {
    mkdirSync(join(dir, 'activity'));
    marker('gone-1', OLD);
    marker('known', OLD);
    marker('recent');

    const ports = opened({ pruneMs: 20 }, new Set(['known']));

    expect(existsSync(join(dir, 'activity', 'gone-1.json'))).toBe(false);
    expect(existsSync(join(dir, 'activity', 'known.json'))).toBe(true);
    expect(existsSync(join(dir, 'activity', 'recent.json'))).toBe(true);
    expect(ports.log).toHaveBeenCalledWith('removed 1 activity markers a week old of sessions the store does not hold');

    marker('gone-2', OLD);
    vi.advanceTimersByTime(20);
    expect(existsSync(join(dir, 'activity', 'gone-2.json'))).toBe(false);
  });

  it('deletes the old permission logs of launches no longer running, logging how many', () => {
    mkdirSync(join(dir, 'activity'));
    const at = new Date(Date.now() - PERMISSION_LOG_KEEP_MS - 60_000);

    for (const launch of ['L1', 'L2']) {
      writeFileSync(join(dir, 'activity', `${launch}.permissions.jsonl`), '');
      utimesSync(join(dir, 'activity', `${launch}.permissions.jsonl`), at, at);
    }

    const ports = opened({}, new Set(), new Set(['L2']));

    expect(existsSync(join(dir, 'activity', 'L1.permissions.jsonl'))).toBe(false);
    expect(existsSync(join(dir, 'activity', 'L2.permissions.jsonl'))).toBe(true);
    expect(ports.log).toHaveBeenCalledWith('removed 1 permission and tools logs of launches that no longer run');
  });

  it('logs markers it could not delete', () => {
    mkdirSync(join(dir, 'activity', 'stuck.json'), { recursive: true });
    const at = new Date(Date.now() - OLD);
    utimesSync(join(dir, 'activity', 'stuck.json'), at, at);

    expect(opened().log).toHaveBeenCalledWith('removed 0 activity markers a week old of sessions the store does not hold; 1 could not be removed');
  });

  it('watches the folder again once it is removed, warning once', async () => {
    const ports = opened();

    marker('native-1');
    await eventually(() => expect(ports.read).toHaveBeenCalled());
    rmSync(join(dir, 'activity'), { recursive: true, force: true });
    // Linux and macOS report the folder gone; Windows may report it as a watch error, whose message it logs.
    await eventually(() => expect(ports.log).toHaveBeenCalledWith(expect.stringMatching(/^marker watch stopped: /), 'warn'));
    // The retry makes the folder again and watches it.
    advance(MARKER_WATCH_RETRY_MS);
    expect(existsSync(join(dir, 'activity'))).toBe(true);
    ports.read.mockClear();
    marker('native-2');
    await eventually(() => expect(ports.read).toHaveBeenCalled());
    expect(ports.log.mock.calls.filter(([, level]) => level === 'warn')).toHaveLength(1);
  });

  it('retries a watch that cannot start until the folder can be made', async () => {
    // A file where the folder belongs.
    writeFileSync(join(dir, 'activity'), '');

    const ports = opened();

    expect(ports.log).toHaveBeenCalledWith(expect.stringMatching(/^marker watch stopped: /), 'warn');
    rmSync(join(dir, 'activity'));
    advance(MARKER_WATCH_RETRY_MS);
    expect(existsSync(join(dir, 'activity'))).toBe(true);
    marker('native-1');
    await eventually(() => expect(ports.read).toHaveBeenCalled());
  });
});
