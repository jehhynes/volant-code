import type { HarnessEvent } from '@volant/domain/contract/harness';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import type { DeliveryOutcome } from '@volant/domain/contract/conversation';
import type { Session } from '@volant/domain/model';
import { heldRecord } from '../../sessions/record.js';
import { StructuredInput } from '../input.js';
import { StructuredSessions } from '../live.js';
import type { StreamListener } from '../live.js';
import { recorded } from './fixtures.js';
import { ReplayHolder } from './replay.js';

export function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', harness: 'claude', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'C:/work/repo', state: 'idle', stateAt: 0,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [],
    retiredIds: [], harnessRecord: heldRecord(false, 'structured'), launchId: 'L1', ...patch,
  };
}

export function message(id: string): ConversationMessage {
  return { id, sessionId: 's1', workItemId: 1, at: 0, origin: 'page', text: 'hi', transcriptUuid: null, provisional: false, withdrawn: false, delivery: 'open', error: null, opId: null, pastedAt: null, launch: 'L1', ord: 1 } as unknown as ConversationMessage;
}

export const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A structured leg replaying the recorded run `name` under launch L1, followed by `StructuredSessions` with timers the test fires, and the
 * input that writes to it; the flow's events apply the state they carry to the stored session.
 */
export function setup(name: string, patch: Partial<Session> = {}) {
  const holder = new ReplayHolder(name);
  let stored = session(patch);
  const events: HarnessEvent[] = [];
  const timers: Array<{ run: () => void; ms: number; live: boolean }> = [];
  const heard: Array<[string, ...unknown[]]> = [];
  const logs: string[] = [];
  const warnings: string[] = [];
  let ids = 0;
  let clock = 1_000;
  const sessions = new StructuredSessions({
    holder: async () => ({ holder: holder.access() }),
    session: () => stored,
    send: (event) => {
      events.push(event);
      if (event.type === 'state-observed') stored = { ...stored, state: event.state, stateDetail: event.detail };
    },
    ending: () => false,
    transcriptLimit: () => null,
    now: () => clock,
    newId: () => `req-${++ids}`,
    setTimer: (run, ms) => {
      const timer = { run, ms, live: true };

      timers.push(timer);
      return { cancel: () => void (timer.live = false) };
    },
    log: (line, level) => (logs.push(line), level === 'warn' && warnings.push(line)),
  });
  const listener: StreamListener = {
    accepted: (...args) => heard.push(['accepted', ...args]),
    dropped: (...args) => heard.push(['dropped', ...args]),
    requests: () => heard.push(['requests']),
    note: (...args) => heard.push(['note', ...args]),
    mcpFailed: (...args) => heard.push(['mcpFailed', ...args]),
    text: (...args) => heard.push(['text', ...args]),
    activity: (...args) => heard.push(['activity', ...args]),
    finished: (...args) => heard.push(['finished', ...args]),
    permissionEnded: (...args) => heard.push(['ended', ...args]),
  };

  sessions.listen(listener);

  const input = new StructuredInput({ sessions, session: () => stored, now: () => 1_000, log: () => {} });
  /** Fires the live timers of `ms`, such as the ack's or a deadline. */
  const fire = (ms: number) => {
    for (const timer of timers.filter((one) => one.live && one.ms === ms)) {
      timer.live = false;
      timer.run();
    }
  };
  const send = async (id: string, text = 'hi') => {
    let outcome: DeliveryOutcome | null = null;

    await input.send(stored, message(id), text, (one) => (outcome = one), { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }), pasting: () => {} });
    return outcome as DeliveryOutcome | null;
  };

  const advance = (ms: number) => {
    clock += ms;
    fire(ms);
  };

  return { holder, sessions, input, events, heard, logs, warnings, fire, advance, send, stored: () => stored, setStored: (next: Partial<Session>) => (stored = { ...stored, ...next }) };
}

/** The `uuid` the recorded run's `index`-th written message had. */
export function recordedUuid(name: string, index: number): string {
  return String(recorded(name).filter((one) => one.dir === 'out' && one.e['type'] === 'user')[index]!.e['uuid']);
}
