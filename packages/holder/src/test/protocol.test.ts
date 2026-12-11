import { describe, expect, it } from 'vitest';
import { LineReader, chunkData, parseClientMessage } from '../protocol.js';

describe('LineReader', () => {
  it('joins a line split across chunks and returns each complete line', () => {
    const reader = new LineReader(100);

    expect(reader.push(Buffer.from('{"a":'))).toEqual([]);
    expect(reader.push(Buffer.from('1}\n{"b":2}\n{"c"'))).toEqual(['{"a":1}', '{"b":2}']);
    expect(reader.push(Buffer.from(':3}\n'))).toEqual(['{"c":3}']);
  });

  it('keeps a multibyte character split between chunks', () => {
    const reader = new LineReader(100);
    const bytes = Buffer.from('é\n');

    expect(reader.push(bytes.subarray(0, 1))).toEqual([]);
    expect(reader.push(bytes.subarray(1))).toEqual(['é']);
  });

  it('refuses a line over the limit, complete or not', () => {
    expect(new LineReader(4).push(Buffer.from('12345\n'))).toEqual({ error: 'The message is too long.' });
    expect(new LineReader(4).push(Buffer.from('12345'))).toEqual({ error: 'The message is too long.' });
    expect(new LineReader(4).push(Buffer.from('1234\n'))).toEqual(['1234']);
  });
});

describe('chunkData', () => {
  it('splits so that each JSON-encoded part fits the limit', () => {
    const data = '\u001b[0m'.repeat(10);
    const parts = chunkData(data, 20);

    expect(parts.join('')).toBe(data);
    expect(parts.length).toBe(5);

    for (const part of parts) {
      expect(JSON.stringify(part).length - 2).toBeLessThanOrEqual(20);
    }
  });

  it('keeps a surrogate pair in one part', () => {
    const parts = chunkData('a😀b', 4);

    expect(parts).toEqual(['a', '😀', 'b']);
  });

  it('returns no parts for empty data', () => {
    expect(chunkData('')).toEqual([]);
  });
});

describe('parseClientMessage', () => {
  it('reads a valid spawn', () => {
    expect(parseClientMessage(JSON.stringify({ type: 'spawn', id: 1, session: 's', label: 'l', file: 'f', args: ['a'], cwd: 'c', env: { A: '1' }, cols: 80, rows: 24 }))).toEqual({
      type: 'spawn', id: 1, session: 's', label: 'l', file: 'f', args: ['a'], cwd: 'c', env: { A: '1' }, cols: 80, rows: 24,
    });
  });

  it("reads a spawn's owner, leaving out the fields it does not know", () => {
    const owner = { session: 's', workItemId: 7, key: 'gh 7', nativeSessionId: null, role: 'agent' };

    expect(parseClientMessage(JSON.stringify({ type: 'spawn', id: 1, session: 's', label: 'l', owner: { ...owner, terminal: 't' }, file: 'f', args: [], cwd: 'c', env: {}, cols: 80, rows: 24 }))).toEqual({
      type: 'spawn', id: 1, session: 's', label: 'l', owner, file: 'f', args: [], cwd: 'c', env: {}, cols: 80, rows: 24,
    });
  });

  it.each([
    ['not JSON', '{', 'The message is not JSON.'],
    ['an array', '[]', 'The message is not an object.'],
    ['an unknown type', '{"type":"dance"}', 'Unknown message type "dance".'],
    ['a spawn with a number in env', JSON.stringify({ type: 'spawn', id: 1, session: 's', label: 'l', file: 'f', args: [], cwd: 'c', env: { A: 1 }, cols: 80, rows: 24 }), 'Invalid spawn message.'],
    ['a spawn with zero columns', JSON.stringify({ type: 'spawn', id: 1, session: 's', label: 'l', file: 'f', args: [], cwd: 'c', env: {}, cols: 0, rows: 24 }), 'Invalid spawn message.'],
    ['a spawn whose owner is not an object', JSON.stringify({ type: 'spawn', id: 1, session: 's', label: 'l', owner: 'Ada', file: 'f', args: [], cwd: 'c', env: {}, cols: 80, rows: 24 }), 'Invalid spawn message.'],
    ['a spawn whose owner has no role', JSON.stringify({ type: 'spawn', id: 1, session: 's', label: 'l', owner: { session: 's', workItemId: 7, key: null, nativeSessionId: null }, file: 'f', args: [], cwd: 'c', env: {}, cols: 80, rows: 24 }), 'Invalid spawn message.'],
    ['a spawn whose owner has a text work item', JSON.stringify({ type: 'spawn', id: 1, session: 's', label: 'l', owner: { session: 's', workItemId: '7', key: null, nativeSessionId: null, role: 'agent' }, file: 'f', args: [], cwd: 'c', env: {}, cols: 80, rows: 24 }), 'Invalid spawn message.'],
    ['a kill without a session', '{"type":"kill","id":2}', 'Invalid kill message.'],
    ['a list without an id', '{"type":"list"}', 'Invalid list message.'],
    ['input that is not text', '{"type":"input","data":5}', 'Invalid input message.'],
    ['a resize of 3000 rows', '{"type":"resize","cols":80,"rows":3000}', 'Invalid resize message.'],
    ['a hello without a token', '{"type":"hello"}', 'Invalid hello message.'],
  ])('refuses %s', (_name, line, error) => {
    expect(parseClientMessage(line)).toEqual({ error });
  });
});

describe('protocol 4 messages', () => {
  const spawn = { type: 'spawn', id: 1, session: 's1', label: 'l', file: 'claude', args: ['-p'], cwd: 'D:/work', env: {} };
  const owner = { session: 's1', workItemId: 1, key: null, nativeSessionId: null, role: 'agent', launch: 'L1' };

  it('reads a pipe spawn that names its launch, and a pseudo-terminal spawn with or without io', () => {
    expect(parseClientMessage(JSON.stringify({ ...spawn, owner, io: 'pipe', cols: 80 }))).toEqual({ ...spawn, owner, io: 'pipe' });
    expect(parseClientMessage(JSON.stringify({ ...spawn, cols: 80, rows: 24 }))).toEqual({ ...spawn, cols: 80, rows: 24 });
    expect(parseClientMessage(JSON.stringify({ ...spawn, io: 'pty', cols: 80, rows: 24 }))).toEqual({ ...spawn, cols: 80, rows: 24 });
  });

  it('refuses a pipe spawn without a launch, a terminal spawn without a size and an unknown io', () => {
    const invalid = { error: 'Invalid spawn message.' };
    const { launch: _launch, ...unlaunched } = owner;

    expect(parseClientMessage(JSON.stringify({ ...spawn, io: 'pipe' }))).toEqual(invalid);
    expect(parseClientMessage(JSON.stringify({ ...spawn, owner: unlaunched, io: 'pipe' }))).toEqual(invalid);
    expect(parseClientMessage(JSON.stringify({ ...spawn, io: 'pty' }))).toEqual(invalid);
    expect(parseClientMessage(JSON.stringify({ ...spawn, owner, io: 'socket', cols: 80, rows: 24 }))).toEqual(invalid);
  });

  it('reads tail, ack and a write that names its launch', () => {
    expect(parseClientMessage('{"type":"tail","session":"s1","launch":"L1","after":null}')).toEqual({ type: 'tail', session: 's1', launch: 'L1', after: null });
    expect(parseClientMessage('{"type":"tail","session":"s1","launch":"L1","after":7}')).toEqual({ type: 'tail', session: 's1', launch: 'L1', after: 7 });
    expect(parseClientMessage('{"type":"ack","id":2,"session":"s1","launch":"L1","seq":0}')).toEqual({ type: 'ack', id: 2, session: 's1', launch: 'L1', seq: 0 });
    expect(parseClientMessage('{"type":"write","id":3,"session":"s1","data":"x\\n","launch":"L1"}')).toEqual({ type: 'write', id: 3, session: 's1', data: 'x\n', launch: 'L1' });
  });

  it('refuses a tail or ack without a launch or with a seq that is not a count', () => {
    expect(parseClientMessage('{"type":"tail","session":"s1","after":null}')).toEqual({ error: 'Invalid tail message.' });
    expect(parseClientMessage('{"type":"tail","session":"s1","launch":"L1"}')).toEqual({ error: 'Invalid tail message.' });
    expect(parseClientMessage('{"type":"tail","session":"s1","launch":"L1","after":-1}')).toEqual({ error: 'Invalid tail message.' });
    expect(parseClientMessage('{"type":"ack","id":2,"session":"s1","launch":"L1","seq":1.5}')).toEqual({ error: 'Invalid ack message.' });
    expect(parseClientMessage('{"type":"ack","id":2,"session":"s1","seq":1}')).toEqual({ error: 'Invalid ack message.' });
    expect(parseClientMessage('{"type":"write","id":3,"session":"s1","data":"x","launch":""}')).toEqual({ error: 'Invalid write message.' });
  });
});
