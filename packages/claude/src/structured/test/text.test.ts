import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '@volant/domain/model';
import { heldRecord } from '../../sessions/record.js';
import { ClaudeConversationAdapter } from '../../conversation/adapter.js';
import { SessionConversation } from '../../conversation/conversation.js';
import { MemoryConversations, RecordingLog, settling } from '../../conversation/test/fakes.js';
import { ClaudeTranscripts, TranscriptFile } from '../../transcript/file.js';
import { StructuredInput } from '../input.js';
import { LIVE_TEXT_MS, StructuredSessions } from '../live.js';
import { recorded } from './fixtures.js';
import { ReplayHolder } from './replay.js';

/**
 * A structured leg's replies through the real boundaries: the recorded `multiturn` run replayed by the holder, followed by `StructuredSessions`,
 * whose stream copies and notes go to the session's `SessionConversation`, which reads the same run's recorded transcript
 * (`multiturn.transcript.jsonl`, Claude Code 2.1.345) as Claude Code wrote it.
 */

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'structured-text-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const TRANSCRIPT = readFileSync(join(import.meta.dirname, 'fixtures', 'multiturn.transcript.jsonl'), 'utf8')
  .split('\n')
  .filter((line) => line.trim() !== '');
/** The recorded run's messages' UUIDs, in order. */
const SENT = recorded('multiturn').flatMap((one) => (one.dir === 'out' && one.e['type'] === 'user' ? [String(one.e['uuid'])] : []));
const HELLO = 'msg_011ChurTiivpWWFaZXH6aF3z';
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function session(): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', provider: 'claude', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'C:/work/repo', state: 'idle', stateAt: 0,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [],
    retiredIds: [], providerRecord: heldRecord(false, 'structured'), launchId: 'L1',
  };
}

/** The server's side of a restart: a reader and a stream follower built afresh over the same store, holder and transcript. */
function setup(store = new MemoryConversations(), holder = new ReplayHolder('multiturn'), path = join(dir, 'native-1.jsonl')) {
  let stored = session();
  let clock = 1_000;
  const timers: Array<{ run: () => void; live: boolean }> = [];
  const log = new RecordingLog(store, 's1', 1);
  const conversation = new SessionConversation('s1', 1, { store, sessionLog: log, now: () => clock, newId: () => String(Math.random()), onChange: () => {}, delivery: (ids, evidence) => void store.settle('s1', ids, evidence), log: () => {} });
  const sessions = new StructuredSessions({
    holder: async () => ({ holder: holder.access() }),
    session: () => stored,
    send: (event) => {
      if (event.type === 'state-observed') stored = { ...stored, state: event.state, stateDetail: event.detail };
    },
    ending: () => false,
    transcriptLimit: () => null,
    now: () => clock,
    newId: () => `req-${Math.random()}`,
    setTimer: (run) => {
      const timer = { run, live: true };

      timers.push(timer);
      return { cancel: () => void (timer.live = false) };
    },
    log: () => {},
  });

  sessions.listen({
    accepted: (_session, uuid) => conversation.accept(`m-${uuid}`),
    dropped: () => {},
    requests: () => {},
    note: (_session, text, after) => conversation.note(text, after),
    leftCodeMode: () => {},
    text: (_session, messageId, blocks, command) => conversation.stream(messageId, blocks, command),
    activity: () => {},
    finished: (_session, _messageId, text) => conversation.finished(text),
    permissionEnded: () => {},
  });

  const input = new StructuredInput({ sessions, session: () => stored, now: () => clock, log: () => {} });
  const file = new TranscriptFile(path);
  /** The throttle's wait passes. */
  const wait = () => {
    clock += LIVE_TEXT_MS;
    for (const timer of timers.filter((one) => one.live)) {
      timer.live = false;
      timer.run();
    }
  };
  /** The operator sends the run's `index`-th message from the page, as the server stores it, and the run plays on to its next write. */
  const send = async (index: number) => {
    const id = `m-${SENT[index]}`;

    store.addMessage({ id, sessionId: 's1', workItemId: 1, at: clock, origin: 'typed', text: 'hi', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: null, pastedAt: clock, launch: 'L1' });
    await input.send(stored, store.message(id)!, 'hi', () => {}, { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }), pasting: () => {} });
  };
  /** Claude Code's transcript reaches the line `uuid`, and the reader reads it. */
  const transcriptTo = (uuid: string) => {
    const end = TRANSCRIPT.findIndex((line) => line.includes(`"uuid":"${uuid}"`)) + 1;
    const written = readFileSync(path, 'utf8').split('\n').filter((line) => line.trim() !== '').length;

    appendFileSync(path, TRANSCRIPT.slice(written, end).map((line) => `${line}\n`).join(''));
    conversation.readTranscript(file);
  };
  const replies = () => store.items('s1').filter((item) => item.type === 'reply');
  const shown = () => store.items('s1').map((item) => (item.type === 'message' ? `message ${item.id}` : `${item.kind} ${item.source}: ${item.opening}`));

  writeFileSync(path, '', { flag: 'a' });
  return { store, holder, path, log, conversation, sessions, input, send, wait, transcriptTo, replies, shown, stored: () => stored };
}

async function started(world: ReturnType<typeof setup>) {
  const live = await world.sessions.follow('s1', 'L1', world.holder.access(), true);

  void world.sessions.control(live, { subtype: 'initialize' });
  await tick();
  return live;
}

describe('a structured reply streamed, then replaced by its transcript copy', () => {
  it('shows the reply as Claude writes it, then the transcript copy in its place: one reply, no withdrawal', async () => {
    const world = setup();

    await started(world);
    await world.send(0);
    expect(world.shown()).toEqual([`message m-${SENT[0]}`, 'reply stream: Hello there']);
    world.wait();
    expect(world.shown()).toEqual([`message m-${SENT[0]}`, 'reply stream: Hello there, friend.']);
    expect(world.replies()[0]?.answers).toBe(`m-${SENT[0]}`);

    world.transcriptTo('1cabae8a-86c0-4881-ae3f-18217f7f6fe0');
    expect(world.shown()).toEqual([`message m-${SENT[0]}`, 'reply transcript: Hello there, friend.']);
    expect(world.replies()).toMatchObject([{ id: 'r-1', transcriptUuid: '1cabae8a-86c0-4881-ae3f-18217f7f6fe0', answers: `m-${SENT[0]}`, withdrawn: false }]);
    expect(world.log.calls.filter((call) => 'withdraw' in call)).toEqual([]);
    // Every copy updated the one reply.
    expect(new Set(world.log.calls.map((call) => ('publish' in call ? call.publish.id : null)))).toEqual(new Set(['r-1']));
  });

  it('shows a stream copy no more once the transcript copy replaced it, so it never flicks back', async () => {
    const world = setup();

    await started(world);
    await world.send(0);
    world.transcriptTo('1cabae8a-86c0-4881-ae3f-18217f7f6fe0');
    // The throttle's last publish comes after the transcript copy.
    world.wait();
    expect(world.replies()).toMatchObject([{ source: 'transcript', opening: 'Hello there, friend.' }]);
    expect(world.log.calls.at(-1)).toMatchObject({ publish: { via: 'transcript' } });
  });

  it('replaces an interrupted reply with its partial transcript copy and places "Interrupted." after it', async () => {
    const world = setup();

    await started(world);
    for (const index of [0, 1, 2]) {
      await world.send(index);
      world.wait();
    }

    const interrupted = world.input.interrupt(world.stored(), { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) });

    // In the recorded run the interrupted command's `cancelled` came after the next message was written.
    await tick();
    await world.send(3);
    expect(await interrupted).toBeNull();
    world.wait();
    // Before the transcript shows the partial reply, the note waits after the stream copy, never above it.
    expect(world.shown().slice(-4)).toEqual(['reply stream: 1\n2\n3\n4', 'note stream: Interrupted.', `message m-${SENT[3]}`, 'reply stream: banana']);

    world.transcriptTo('fac13cdb-ca07-4fe9-915c-c7307e3e8dfd');
    expect(world.shown()).toContain('reply transcript: 1\n2\n3\n4');
    expect(world.shown().indexOf('note stream: Interrupted.')).toBeGreaterThan(world.shown().indexOf('reply transcript: 1\n2\n3\n4'));
    world.transcriptTo('a053691a-6a2e-4b15-af70-f754e201f31d');
    expect(world.shown().slice(-5)).toEqual([`message m-${SENT[2]}`, 'reply transcript: 1\n2\n3\n4', 'note transcript: Interrupted.', `message m-${SENT[3]}`, 'reply transcript: banana']);
    expect(world.replies().filter((reply) => reply.opening === '1\n2\n3\n4')).toHaveLength(1);
  });
});

describe('the "Interrupted." note of a reply whose text still waits for the throttle', () => {
  it('follows that reply on the page before the transcript places either', async () => {
    const world = setup();

    await started(world);
    for (const index of [0, 1]) {
      await world.send(index);
      world.wait();
    }

    // The interrupted reply's first text comes within 250 ms of the last publish, so it waits when the turn's result arrives.
    await world.send(2);

    const interrupted = world.input.interrupt(world.stored(), { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) });

    await tick();
    await world.send(3);
    expect(await interrupted).toBeNull();
    world.wait();
    expect(world.shown().filter((line) => line.includes('1\n2\n3\n4') || line.includes('Interrupted.'))).toEqual(['reply stream: 1\n2\n3\n4', 'note stream: Interrupted.']);
  });
});

describe('a stream copy across a restart and a switch', () => {
  it('is replaced in place by a transcript copy read after a server restart', async () => {
    const before = setup();

    await started(before);
    await before.send(0);
    before.wait();
    before.sessions.close();
    before.holder.disconnect();

    // The restarted server: a new reader and follower over the same store, holder and transcript.
    const after = setup(before.store, before.holder, before.path);

    await after.sessions.follow('s1', 'L1', after.holder.access(), false);
    after.transcriptTo('1cabae8a-86c0-4881-ae3f-18217f7f6fe0');
    expect(after.shown()).toEqual([`message m-${SENT[0]}`, 'reply transcript: Hello there, friend.']);
    expect(after.replies()).toHaveLength(1);
  });

  it('shows nothing again when a restart replays a reply its transcript copy already replaced', async () => {
    const before = setup();

    await started(before);
    await before.send(0);
    before.transcriptTo('1cabae8a-86c0-4881-ae3f-18217f7f6fe0');
    before.sessions.close();
    before.holder.disconnect();

    const after = setup(before.store, before.holder, before.path);

    await after.sessions.follow('s1', 'L1', after.holder.access(), false);
    after.wait();
    expect(after.log.calls).toEqual([]);
    expect(after.shown()).toEqual([`message m-${SENT[0]}`, 'reply transcript: Hello there, friend.']);
  });

  it('keeps a reply stored before its message ID was, after a stop between the two writes of its transcript copy', async () => {
    const world = setup();

    await started(world);
    await world.send(0);
    world.wait();
    // The transcript copy's block is stored, then the server stops before its line is.
    world.store.setApiMessage('r-1', HELLO, [{ uuid: '1cabae8a-86c0-4881-ae3f-18217f7f6fe0', text: 'Hello there, friend.' }]);

    const after = setup(world.store, world.holder, world.path);

    after.transcriptTo('1cabae8a-86c0-4881-ae3f-18217f7f6fe0');
    expect(after.shown()).toEqual([`message m-${SENT[0]}`, 'reply transcript: Hello there, friend.']);
  });

  it('is replaced by the transcript read after the switch to the terminal ended its stream, and no late text follows', async () => {
    const world = setup();

    await started(world);
    await world.send(0);
    // The switch ends the structured leg at its quiet point and stops following it, its throttle's wait still open.
    world.sessions.drop('s1');
    world.wait();
    expect(world.shown()).toEqual([`message m-${SENT[0]}`, 'reply stream: Hello there']);

    // The terminal leg's reader reads the transcript the structured leg wrote.
    world.transcriptTo('1cabae8a-86c0-4881-ae3f-18217f7f6fe0');
    expect(world.shown()).toEqual([`message m-${SENT[0]}`, 'reply transcript: Hello there, friend.']);
  });

  it('stays when the session ends before its transcript copy, which still replaces it once read', async () => {
    const world = setup();

    await started(world);
    await world.send(0);
    world.wait();
    world.conversation.end();
    expect(world.replies()).toMatchObject([{ source: 'stream', withdrawn: false }]);

    world.transcriptTo('1cabae8a-86c0-4881-ae3f-18217f7f6fe0');
    expect(world.replies()).toMatchObject([{ source: 'transcript', withdrawn: false, opening: 'Hello there, friend.' }]);
  });
});

describe("Claude's adapter for a structured session", () => {
  it('publishes the stream copy through the session conversation, and tells the page of the running tool of the current launch only', async () => {
    const store = new MemoryConversations();
    const holder = new ReplayHolder('multiturn');
    let stored: Session = { ...session(), state: 'running' };
    let changed = 0;
    const sessions = new StructuredSessions({
      holder: async () => ({ holder: holder.access() }),
      session: () => stored,
      send: () => {},
      ending: () => false,
      transcriptLimit: () => null,
      now: () => 1_000,
      setTimer: () => ({ cancel: () => {} }),
      log: () => {},
    });
    const input = new StructuredInput({ sessions, session: () => stored, now: () => 1_000, log: () => {} });
    const adapter = new ClaudeConversationAdapter(
      {
        store: { sessions: { session: () => stored }, work: { workItem: () => null, ticket: () => null }, conversations: store },
        transcripts: new ClaudeTranscripts(join(dir, 'projects')),
        claudeConfig: join(dir, '.claude.json'),
        screen: async () => null,
        input: { reserve: async () => ({ current: () => true, release: () => {} }), write: async () => ({ rev: 0 }), cannotType: () => null },
        now: () => 1_000,
        newId: () => String(Math.random()),
        sessionLog: (one) => new RecordingLog(store, one.id, one.workItemId),
        delivery: settling(store),
        viewChanged: () => void changed++,
        structured: { sessions, input },
        log: () => {},
      },
      () => {},
    );
    const live = await sessions.follow('s1', 'L1', holder.access(), true);

    void sessions.control(live, { subtype: 'initialize' });
    await tick();
    store.addMessage({ id: `m-${SENT[0]}`, sessionId: 's1', workItemId: 1, at: 1_000, origin: 'typed', text: 'hi', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: null, pastedAt: 1_000, launch: 'L1' });
    await input.send(stored, store.message(`m-${SENT[0]}`)!, 'hi', () => {}, { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }), pasting: () => {} });
    expect(store.items('s1').filter((item) => item.type === 'reply')).toMatchObject([{ source: 'stream', opening: 'Hello there' }]);

    // The second turn up to the Read call's assistant line, held before its result.
    store.addMessage({ id: `m-${SENT[1]}`, sessionId: 's1', workItemId: 1, at: 1_000, origin: 'typed', text: 'hi', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: null, pastedAt: 1_000, launch: 'L1' });
    await input.send(stored, store.message(`m-${SENT[1]}`)!, 'hi', () => {}, { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }), pasting: () => {} });
    expect(changed).toBeGreaterThanOrEqual(3);
    expect(adapter.activity({ ...stored, launchId: 'L2' })).toBeNull();
    expect(adapter.activity({ ...stored, providerRecord: heldRecord(false, 'terminal') })).toBeNull();
    adapter.close();
    sessions.close();
  });
});
