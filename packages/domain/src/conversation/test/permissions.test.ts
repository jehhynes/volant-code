import { describe, expect, it } from 'vitest';
import type { PermissionRequest } from '../../contract/permission.js';
import { answerRefusal, endNote, endNoteKey } from '../permissions.js';

const request: PermissionRequest = {
  id: 'L:3',
  tool: 'Bash',
  summary: 'npm test',
  detail: null,
  asker: { kind: 'agent', label: 'general-purpose' },
  why: null,
  since: 1_000,
  expires: null,
  decisions: [
    { id: '1', kind: 'allow-once', label: 'Allow once' },
    { id: '2', kind: 'allow-always', label: 'Allow `npm *` in this project' },
    { id: '4', kind: 'deny', label: 'Deny', reason: { placeholder: 'Reason for Deny (optional)' } },
  ],
  more: true,
  notNow: null,
};

describe('answerRefusal', () => {
  it('takes an offered decision, with words only for one that takes them', () => {
    expect(answerRefusal(request, { decision: '1' })).toBeNull();
    expect(answerRefusal(request, { decision: '4', reason: 'Use pnpm instead. It is faster.' })).toBeNull();
    // Blank words count as none.
    expect(answerRefusal(request, { decision: '1', reason: '  ' })).toBeNull();
  });

  it('refuses a request that is gone or cannot be answered now, a decision not offered, words where none are taken and control characters', () => {
    expect(answerRefusal(undefined, { decision: '1' })).toBe('This prompt has changed; answer the card again.');
    expect(answerRefusal({ ...request, notNow: 'Claude shows one prompt at a time.' }, { decision: '1' })).toBe('Claude shows one prompt at a time.');
    expect(answerRefusal(request, { decision: '3' })).toBe('Choose one of the offered answers.');
    expect(answerRefusal(request, { decision: '1', reason: 'because' })).toBe('Allow once takes no reason.');
    expect(answerRefusal(request, { decision: '4', reason: 'stop\u001b[2J' })).toBe('The reason holds a control character.');
    // A line break would answer a terminal's field; the server turns them into spaces first.
    expect(answerRefusal(request, { decision: '4', reason: 'one\ntwo' })).toBe('The reason holds a control character.');
  });
});

describe('endNote', () => {
  it('says how each request ended, by whom where the evidence names them', () => {
    expect(endNote(request, { how: 'answered', kind: 'allow-once', from: 'Phone' })).toBe('You allowed Bash: `npm test` (from Phone).');
    expect(endNote(request, { how: 'answered', kind: 'allow-always', from: 'Desktop' })).toBe('You always allowed Bash: `npm test` (from Desktop).');
    expect(endNote(request, { how: 'answered', kind: 'deny', from: 'Desktop' })).toBe('You denied Bash: `npm test` (from Desktop).');
    expect(endNote(request, { how: 'answered-elsewhere', where: 'the Console' })).toBe('Answered in the Console: Bash: `npm test`.');
    expect(endNote(request, { how: 'result' })).toBe('A result of Bash: `npm test` came without an answer from here.');
    expect(endNote(request, { how: 'denied', reason: 'auto mode' })).toBe('Denied by the agent: Bash: `npm test` (auto mode).');
    expect(endNote(request, { how: 'withdrawn', why: 'The agent was stopped.' })).toBe('Withdrawn: Bash: `npm test`. The agent was stopped.');
    expect(endNote({ ...request, summary: 'echo `date`' }, { how: 'gone', why: 'The session ended.' })).toBe("Gone: Bash: `echo 'date'`. The session ended.");
  });

  it('keys a note by its session and request', () => {
    expect(endNoteKey('s1', 'L:3')).not.toBe(endNoteKey('s1', 'L:4'));
    expect(endNoteKey('s1', 'L:3')).not.toBe(endNoteKey('s2', 'L:3'));
  });
});
