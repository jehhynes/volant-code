import { describe, expect, it } from 'vitest';
import type { CarriedEntry } from '../handoff.js';
import { entriesAfter, isSubagentId, SUBAGENT_ENTRY_CHARS, SUBAGENT_ERROR_CHARS, SUBAGENT_FIRST_ENTRIES } from '../subagents.js';
import type { SubagentRead } from '../subagents.js';

const CREDENTIAL = `vsc_${'a'.repeat(43)}`;
const read = (count: number, identity = 'i1'): SubagentRead => ({
  subagent: { id: 'a1', label: 'Explore agent', task: null, parent: null, startedAt: 1, state: 'running' },
  identity,
  entries: Array.from({ length: count }, (_, index): CarriedEntry => ({ role: 'tool', text: `Read: f${index}` })),
});

describe('entriesAfter', () => {
  it('answers a first read with the newest entries, reset, and a cursor of the identity and the count', () => {
    const first = entriesAfter(read(SUBAGENT_FIRST_ENTRIES + 5), null);

    expect([first.from, first.reset, first.cursor, first.entries.length]).toEqual([5, true, `i1:${SUBAGENT_FIRST_ENTRIES + 5}`, SUBAGENT_FIRST_ENTRIES]);
    expect(first.entries[0]!.text).toBe('Read: f5');
  });

  it('continues from the last entry the caller had, which may have grown, and sends it again when nothing was added', () => {
    const replies = { ...read(0), entries: ['a', 'b', 'c'].map((text) => ({ role: 'assistant' as const, text })) };

    expect(entriesAfter(replies, 'i1:2')).toMatchObject({ from: 1, reset: false, cursor: 'i1:3', entries: [{ text: 'b' }, { text: 'c' }] });
    expect(entriesAfter(replies, 'i1:3')).toMatchObject({ from: 2, reset: false, entries: [{ text: 'c' }] });
    expect(entriesAfter(read(0), 'i1:0')).toMatchObject({ from: 0, reset: false, entries: [] });
  });

  it('sends every call of a batch the caller had last again, since an earlier one may have failed after the caller read it', () => {
    const call = (text: string, error?: string): CarriedEntry => ({ role: 'tool', text, ...(error === undefined ? {} : { error }) });
    const batch = { ...read(0), entries: [call('Read: old'), { role: 'assistant' as const, text: 'Checking.' }, call('Bash: a', 'Exit code 1'), call('Bash: b'), { role: 'assistant' as const, text: 'Failed.' }] };

    expect(entriesAfter(batch, 'i1:4')).toMatchObject({ from: 2, reset: false, entries: [{ text: 'Bash: a', error: 'Exit code 1' }, { text: 'Bash: b' }, { text: 'Failed.' }] });
  });

  it('starts over with reset for another identity, a count past the end, or a cursor it cannot read', () => {
    for (const after of ['i0:3', 'i1:9', 'i1:x', 'i1:-1', 'nonsense', '']) {
      expect(entriesAfter(read(5), after)).toMatchObject({ from: 0, reset: true, cursor: 'i1:5' });
    }
  });

  it("clips and redacts each entry it sends, and the subagent's names", () => {
    const long: SubagentRead = {
      subagent: { id: 'a1', label: `x ${CREDENTIAL}`, task: null, parent: null, startedAt: null, state: 'unknown' },
      identity: 'i',
      entries: [
        { role: 'assistant', text: 'y'.repeat(SUBAGENT_ENTRY_CHARS + 10) },
        { role: 'tool', text: 'Bash: x', error: 'e'.repeat(10_000) },
        { role: 'user', text: `Use ${CREDENTIAL}` },
      ],
    };
    const { subagent, entries } = entriesAfter(long, null);

    expect(entries[0]!.text.length).toBe(SUBAGENT_ENTRY_CHARS);
    expect(entries[1]).toMatchObject({ error: expect.stringMatching(new RegExp(`^.{${SUBAGENT_ERROR_CHARS}}$`)) });
    expect(entries[2]!.text).not.toContain(CREDENTIAL);
    expect(subagent.label).not.toContain(CREDENTIAL);
  });
});

describe('isSubagentId', () => {
  it('takes as an ID only letters, digits, dots, dashes and underscores, never a path', () => {
    expect(['a1b2', 'agent-x_1.2'].every(isSubagentId)).toBe(true);
    expect(['', '.', '..', '../a', 'a/b', 'a\\b', 'a b', 'x'.repeat(129), 7].some(isSubagentId)).toBe(false);
  });
});
