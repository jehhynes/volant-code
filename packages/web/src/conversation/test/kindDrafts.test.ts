import { afterEach, describe, expect, it, vi } from 'vitest';
import { draftOf, emptyDraft, keepDraft, keepKindDraft, keptDraft } from '../drafts.js';
import { Store } from '../../shell/store.js';
import { kindDrafts } from '../kindDrafts.js';
import type { DraftKindSpec, DraftOutcome } from '../kindDrafts.js';

afterEach(() => localStorage.clear());

const NEW = { item: 'env-a/1', kind: 'new-session' } as const;

/** The composer's drafts with a kind whose sends the test answers one by one, which keeps its choices unless `change` says otherwise. */
function draftsWith(change: Partial<DraftKindSpec> = {}, connected = { on: true }) {
  const answers: Array<(outcome: DraftOutcome) => void> = [];
  const sent: Array<{ opId: string; text: string; dictated: boolean }> = [];
  let ops = 0;
  const drafts = kindDrafts(new Store(), () => `op${++ops}`, { connected: () => connected.on });

  drafts.register({
    kind: 'new-session',
    label: 'Message',
    placeholder: () => 'First message',
    button: () => null,
    note: () => null,
    chips: () => null,
    dictates: true,
    ready: () => true,
    send: (draft, text, dictated) => (sent.push({ opId: draft.opId, text, dictated }), new Promise((resolve) => answers.push(resolve))),
    dropsOnLeave: false,
    opened: () => {},
    fields: () => ({ harness: 'codex' }),
    closed: () => {},
    ...change,
  });
  return { drafts, answers, sent };
}

describe("the composer's drafts of other kinds", () => {
  it("keeps a work item's draft apart from its reply, with the kind's choices, showing again with its work item", () => {
    const { drafts } = draftsWith();

    keepDraft('env-a/1', 'A reply');
    drafts.open(NEW, () => '');
    drafts.keep('Read the plan first');

    expect(draftOf('env-a/1')).toBe('A reply');
    expect(keptDraft(NEW)).toMatchObject({ text: 'Read the plan first', fields: { harness: 'codex' } });

    // Another work item shows, then this one again, as after a reload.
    expect(drafts.follow('env-a/2', () => '')).toBeUndefined();
    expect(drafts.get()).toBeNull();
    expect(draftsWith().drafts.follow('env-a/1', () => '')).toBe('Read the plan first');
  });

  it("opens the draft kept for a target unless asked for a fresh one, and a new one with its kind's first text", () => {
    const { drafts } = draftsWith({ initialText: () => 'Write hello.txt' });

    expect(drafts.open(NEW, () => '', false)).toBe('Write hello.txt');
    drafts.keep('Write bye.txt');
    const opId = drafts.get()!.opId;

    expect(drafts.open(NEW, () => '', false)).toBe('Write bye.txt');
    expect(drafts.get()!.opId).toBe(opId);
    expect(drafts.open(NEW, () => '')).toBe('Write hello.txt');
    expect(drafts.get()!.opId).not.toBe(opId);
  });

  it("keeps no choices of a kind that keeps none, and keeps its draft when the page chooses another session unless the kind drops it", () => {
    const { drafts } = draftsWith({ fields: () => null });

    drafts.open(NEW, () => '');
    drafts.keep('Guidance');
    expect(keptDraft(NEW)?.fields).toEqual({});

    expect(drafts.leave()).toBe(false);
    expect(drafts.drafting('env-a/1', 'new-session')).toBe(true);
    expect(keptDraft(NEW)?.text).toBe('Guidance');

    const dropping = draftsWith({ dropsOnLeave: true }).drafts;

    dropping.open(NEW, () => '');
    expect(dropping.leave()).toBe(true);
    expect(keptDraft(NEW)).toBeUndefined();
  });

  it('sends once, read-only until the answer, by Enter, the button or a hold alike; done, the draft goes', async () => {
    const { drafts, answers, sent } = draftsWith();

    drafts.open(NEW, () => '');
    drafts.keepDictated(true);
    const first = drafts.send('', 'enter');

    // A second Enter, the button and a hold's release while it is on its way send nothing, and the box's edits are not kept.
    expect(drafts.ready('', 'button')).toBe(false);
    expect(await drafts.send('', 'button')).toBe(false);
    expect(await drafts.send('', 'hold')).toBe(false);
    drafts.keep('Typed while sending');
    expect(keptDraft(NEW)).toMatchObject({ text: '', sent: true });
    expect(sent).toEqual([{ opId: 'op1', text: '', dictated: true }]);

    answers.shift()!({ done: true });
    expect(await first).toBe(true);
    expect(drafts.get()).toBeNull();
    expect(keptDraft(NEW)).toBeUndefined();
  });

  it('keeps a refused draft with its text and why, editable again', async () => {
    const { drafts, answers } = draftsWith();

    drafts.open(NEW, () => '');
    drafts.keep('Guidance');
    const send = drafts.send('Guidance', 'button');

    answers.shift()!({ refused: 'The ticket is no longer assigned to you.' });
    expect(await send).toBe(false);
    expect(drafts.get()).toMatchObject({ phase: 'editing', error: 'The ticket is no longer assigned to you.' });
    expect(keptDraft(NEW)).toMatchObject({ text: 'Guidance', sent: false });
    expect(drafts.ready('Guidance', 'enter')).toBe(true);
  });

  it('freezes a draft with no answer, sending nothing again by itself, over a reload too, and even when the page leaves; Cancel drops it', async () => {
    const { drafts, answers, sent } = draftsWith({ dropsOnLeave: true });

    drafts.open(NEW, () => '');
    const send = drafts.send('Guidance', 'button');

    expect(drafts.cancel()).toBe(false);
    answers.shift()!({ unknown: 'The server did not answer.' });
    expect(await send).toBe(false);
    expect(drafts.frozen()).toBe(true);
    expect(await drafts.send('Guidance', 'button')).toBe(false);
    expect(sent).toHaveLength(1);
    expect(drafts.leave()).toBe(true);
    expect(keptDraft(NEW)).toMatchObject({ sent: true });

    const reloaded = draftsWith().drafts;

    expect(reloaded.follow('env-a/1', () => '')).toBe('Guidance');
    expect(reloaded.get()).toMatchObject({ opId: 'op1', phase: 'unknown' });
    expect(reloaded.cancel()).toBe(true);
    expect(keptDraft(NEW)).toBeUndefined();
  });

  it('settles a draft shown again while its send was on its way when that send answers', async () => {
    const { drafts, answers } = draftsWith();

    drafts.open(NEW, () => '');
    const send = drafts.send('Guidance', 'button');

    // The page shows another work item and comes back before the answer: the draft shows read-only.
    drafts.follow('env-a/2', () => '');
    expect(drafts.follow('env-a/1', () => '')).toBe('Guidance');
    expect(drafts.get()).toMatchObject({ opId: 'op1', phase: 'sending' });
    expect(drafts.cancel()).toBe(false);

    answers.shift()!({ done: true });
    expect(await send).toBe(true);
    expect(drafts.get()).toBeNull();
  });

  it('drops on Cancel only the draft it shows, not a newer one another page of the device kept', () => {
    const { drafts } = draftsWith();

    drafts.open(NEW, () => '');
    keepKindDraft(NEW, { ...emptyDraft('op-other-page'), text: 'Newer' });
    expect(drafts.cancel()).toBe(true);
    expect(keptDraft(NEW)?.text).toBe('Newer');
  });

  it('does not open another draft while one is on its way, and Cancel goes back to the reply', async () => {
    const { drafts, answers } = draftsWith();

    drafts.open(NEW, () => '');
    const send = drafts.send('', 'button');

    expect(drafts.open({ item: 'env-a/1', kind: 'new-session' }, () => '')).toBeUndefined();
    expect(drafts.get()?.opId).toBe('op1');
    answers.shift()!({ refused: 'No.' });
    await send;

    expect(drafts.open(NEW, () => '')).toBe('');
    // The refusal gave the refused draft op2 for its next send; the new draft takes op3.
    expect(drafts.get()?.opId).toBe('op3');
    expect(drafts.cancel()).toBe(true);
    expect(drafts.get()).toBeNull();
    expect(keptDraft(NEW)).toBeUndefined();
  });

  it('keeps the draft for the page where the device refuses to keep it', () => {
    const { drafts } = draftsWith();

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Refused', 'QuotaExceededError');
    });
    expect(drafts.open(NEW, () => '')).toBe('');
    expect(drafts.drafting('env-a/1')).toBe(true);
    vi.restoreAllMocks();
  });
});
