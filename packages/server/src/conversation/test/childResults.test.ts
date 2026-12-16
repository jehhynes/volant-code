import { afterEach, describe, expect, it } from 'vitest';
import { RESULT_REPLY_CHARS, RESULT_SETTLE_MS } from '@volant/domain/conversation/childResults';
import type { ChildResult } from '@volant/domain/conversation/childResults';
import type { Store } from '../../db/store.js';
import { migrated } from '../../test/migrated.js';
import { storeOwners } from '../../test/owners.js';
import { ChildResults } from '../childResults.js';

const stores: Store[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

/** Child c1 of parent s1 in work item 1, idle since time 10, with the results service at time `clock.now`. */
function resulting() {
  const store = migrated.open();

  stores.push(store);
  storeOwners(store, [1], { s1: 1 });
  store.sessions.insertSession({ ...store.sessions.session('s1')!, id: 'c1', kind: 'child', parentId: 's1', state: 'idle', stateAt: 10, currentAt: undefined as never, currents: undefined as never });

  const clock = { now: 100 };
  const frozen: ChildResult[] = [];
  const files = new Map<string, string>();
  const later: Array<() => void> = [];
  const results = new ChildResults({
    results: store.results,
    sessions: store.sessions,
    conversations: store.conversations,
    folder: 'C:/home/.volant/results',
    writeFile: (path, text) => void files.set(path, text),
    now: () => clock.now,
    later: (_ms, check) => void later.push(check),
    frozen: (result) => frozen.push(result),
    log: () => {},
  });
  let ord = 0;
  const reply = (opening: string, kind: 'reply' | 'aside' = 'reply') => store.conversations.addReply({ id: `r${++ord}`, sessionId: 'c1', workItemId: 1, at: clock.now, kind, answers: null, opening, source: 'transcript', withdrawn: false, transcriptUuid: `r${ord}` });
  const message = (id: string, delivery: 'open' | 'sent', pastedAt: number | null) =>
    store.conversations.addMessage({ id, sessionId: 'c1', workItemId: 1, at: clock.now, origin: 'typed', text: `[from parent Claude session s1]\n${id}`, transcriptUuid: null, provisional: false, withdrawn: false, delivery, error: null, opId: id, pastedAt, fromSession: 's1' });
  const turn = (state: 'running' | 'idle' | 'failed', at = clock.now) => store.sessions.updateSession('c1', { state, stateAt: at });
  /** The turn's end stood long enough: the check `later` scheduled runs. */
  const settled = () => {
    clock.now += RESULT_SETTLE_MS;
    for (const check of later.splice(0)) check();
  };

  return { store, results, clock, frozen, files, reply, message, turn, settled };
}

describe('ChildResults', () => {
  it("freezes the start's result with the child's last reply once it is idle, and the artifacts it announced meanwhile", () => {
    const { store, results, clock, frozen, reply, turn, settled } = resulting();

    results.opened('c1', 's1', null);
    turn('running');
    reply('Reading the diff.', 'aside');
    results.announced('c1', 'D:/acme/.wip/review.md');
    results.announced('c1', 'D:/acme/.wip/review.md');
    reply('Two findings.');
    results.check();
    expect(frozen).toEqual([]);

    clock.now = 200;
    turn('idle');
    results.check();
    expect(frozen).toEqual([]);
    settled();
    expect(frozen).toEqual([expect.objectContaining({ childId: 'c1', parentId: 's1', outcome: 'done', reply: 'Two findings.', artifacts: ['D:/acme/.wip/review.md'], cause: null, frozenAt: 200 + RESULT_SETTLE_MS })]);
    expect(store.results.allOpen()).toEqual([]);
    // Frozen once.
    results.check();
    expect(frozen).toHaveLength(1);
  });

  it("joins a parent's later message into the open result, and gives a new message after the freeze its own, whose reply is after it", () => {
    const { store, results, clock, frozen, reply, message, turn, settled } = resulting();

    turn('running');
    message('m1', 'sent', 100);
    results.opened('c1', 's1', 'm1');
    clock.now = 110;
    message('m2', 'open', null);
    results.opened('c1', 's1', 'm2');
    reply('First answer.');
    clock.now = 120;
    turn('idle');
    results.check();
    // m2 is not written yet.
    expect(frozen).toEqual([]);

    // m2 is typed after that turn ended, so only the turn after it ends the result.
    clock.now = 130;
    store.conversations.updateMessage('m2', { delivery: 'sent', pastedAt: 130 });
    results.check();
    expect(frozen).toEqual([]);
    turn('running');
    reply('Second answer.');
    clock.now = 140;
    turn('idle');
    settled();
    expect(frozen).toEqual([expect.objectContaining({ outcome: 'done', reply: 'Second answer.' })]);

    clock.now = 150 + RESULT_SETTLE_MS;
    message('m3', 'sent', clock.now);
    results.opened('c1', 's1', 'm3');
    results.check();
    expect(frozen).toHaveLength(1);
    clock.now += 10;
    turn('idle');
    settled();
    // No reply after m3.
    expect(frozen[1]).toMatchObject({ outcome: 'done', reply: null, fromOrd: store.conversations.message('m3')!.ord });
  });

  it('cuts a long reply, writing the whole of it to a file it names, and fails a result whose message never reached the child', () => {
    const { store, results, clock, frozen, files, reply, message, turn, settled } = resulting();
    const long = 'x'.repeat(RESULT_REPLY_CHARS + 10);

    results.opened('c1', 's1', null);
    turn('running');
    reply(long);
    clock.now = 200;
    turn('idle');
    results.check();
    settled();
    const path = `C:/home/.volant/results/c1-${frozen[0]!.id}.md`;
    expect([...files.keys()].map((one) => one.replaceAll('\\', '/'))).toEqual([path]);
    expect([...files.values()]).toEqual([long]);
    expect(frozen[0]!.reply).toBe(`${'x'.repeat(RESULT_REPLY_CHARS)}\n\n[The reply is cut here; the whole reply is in ${path}.]`);

    message('m3', 'open', null);
    results.opened('c1', 's1', 'm3');
    results.lost(store.conversations.message('m3')!, 'The session ended.');
    expect(frozen[1]).toMatchObject({ outcome: 'failed', cause: 'The message did not reach the session: The session ended.' });
  });
});
