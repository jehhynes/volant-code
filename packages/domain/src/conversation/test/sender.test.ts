import { describe, expect, it } from 'vitest';
import { resultMessage } from '../childResults.js';
import { otherLine, parentLine, parseSender, VOLANT_LINE } from '../sender.js';

describe('the line naming a message’s sender', () => {
  it('reads back the parent, the child with its outcome, and another work item’s session, with the text after the line', () => {
    expect(parseSender(`${parentLine('Claude', 's1')}\nReview the diff.\nThen reply.`)).toEqual({ sender: { kind: 'parent', harness: 'Claude', id: 's1' }, body: 'Review the diff.\nThen reply.' });
    expect(parseSender(resultMessage('Codex', 'c1', { outcome: 'done', reply: 'Two findings.', cause: null, artifacts: [] }))).toEqual({ sender: { kind: 'child', harness: 'Codex', id: 'c1', outcome: 'finished' }, body: 'Two findings.' });
    expect(parseSender(resultMessage('Codex', 'c1', { outcome: 'failed', reply: null, cause: 'Codex exited.', artifacts: [] }))).toEqual({ sender: { kind: 'child', harness: 'Codex', id: 'c1', outcome: 'failed' }, body: 'Codex exited.' });
    expect(parseSender(resultMessage('Codex', 'c1', { outcome: 'stopped', reply: null, cause: null, artifacts: [] }))).toEqual({ sender: { kind: 'child', harness: 'Codex', id: 'c1', outcome: 'stopped' }, body: 'stopped by the operator' });
    expect(parseSender(`${otherLine('Claude', 's3', 'Fix [the] login · bug')}\nIs the plan final?`)).toEqual({ sender: { kind: 'other', harness: 'Claude', id: 's3', title: 'Fix [the] login · bug' }, body: 'Is the plan final?' });
  });

  it("reads back a paired environment's session with its machine, and Volant Code", () => {
    expect(otherLine('Codex', 's-9', 'Port the importer', 'laptop')).toBe('[from Codex session s-9 on laptop · Port the importer]');
    expect(parseSender(`${otherLine('Codex', 's-9', 'Port · on laptop', 'desk.other.ts.net')}\nRun the Linux tests.`)).toEqual({ sender: { kind: 'other', harness: 'Codex', id: 's-9', machine: 'desk.other.ts.net', title: 'Port · on laptop' }, body: 'Run the Linux tests.' });
    expect(parseSender(`${VOLANT_LINE}\nYour message to laptop:s-51 was sent.`)).toEqual({ sender: { kind: 'volant' }, body: 'Your message to laptop:s-51 was sent.' });
    expect(parseSender('[from Volant Code] inline')).toBeNull();
    // A title with a line break stays on the sender's line.
    expect(parseSender(`${otherLine('Codex', 's-9', 'Port\r\nthe\u2028importer', 'laptop')}\nRun it.`)).toEqual({ sender: { kind: 'other', harness: 'Codex', id: 's-9', machine: 'laptop', title: 'Port the importer' }, body: 'Run it.' });
  });

  it('takes no other message for one from a session', () => {
    expect(parseSender('Review the diff.')).toBeNull();
    expect(parseSender('[from parent Claude session s1] and more\nReview.')).toBeNull();
    expect(parseSender(' [from parent Claude session s1]\nReview.')).toBeNull();
    expect(parseSender('[from Claude session s1]\nReview.')).toBeNull();
  });
});
