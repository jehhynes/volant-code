import { afterEach, describe, expect, it, vi } from 'vitest';
import { draftOf, emptyDraft, keepDraft, keepKindDraft, keptDraft } from '../drafts.js';
import { Store } from '../../shell/store.js';
import { kindDrafts } from '../kindDrafts.js';
import type { DraftKindSpec, DraftOutcome, OtherKind, OtherTarget } from '../kindDrafts.js';

afterEach(() => localStorage.clear());

const START = { item: 'env-a/1', kind: 'start' } as const;
const CONTINUE = { item: 'env-a/1', kind: 'continue' } as const;
const targetOf =
  (item: string) =>
  (kind: OtherKind): OtherTarget | null =>
    kind === 'project-session' ? null : { item, kind };

/** The composer's drafts with two kinds whose sends the test answers one by one: a start, whose choices last for the page alone, and Continue, which keeps its choices. */
function draftsWith(connected = { on: true }) {
  const answers: Array<(outcome: DraftOutcome) => void> = [];
  const sent: Array<{ opId: string; text: string; dictated: boolean }> = [];
  let ops = 0;
  const drafts = kindDrafts(new Store(), () => `op${++ops}`, { connected: () => connected.on });
  const spec = (kind: OtherKind, change: Partial<DraftKindSpec> = {}): DraftKindSpec => ({
    kind,
    label: 'Guidance',
    placeholder: () => 'Guidance for the session (optional)',
    button: () => ({ label: 'Start', title: 'Start (Enter)' }),
    note: () => null,
    chips: () => null,
    dictates: true,
    ready: () => true,
    send: (draft, text, dictated) => (sent.push({ opId: draft.opId, text, dictated }), new Promise((resolve) => answers.push(resolve))),
    dropsOnLeave: false,
    opened: () => {},
    fields: () => null,
    closed: () => {},
    ...change,
  });

  drafts.register(spec('start'));
  drafts.register(spec('continue', { fields: () => ({ harness: 'codex' }) }));
  return { drafts, answers, sent };
}

describe("the composer's drafts of other kinds", () => {
  it('keeps each kind of a work item apart from the reply and from each other, the one shown last showing again with its work item', () => {
    const { drafts } = draftsWith();

    keepDraft('env-a/1', 'A reply');
    drafts.open(START, () => '');
    drafts.keep('Start with the tests');
    drafts.open(CONTINUE, () => '');
    drafts.keep('Read the plan first');

    expect(draftOf('env-a/1')).toBe('A reply');
    expect(keptDraft(START)?.text).toBe('Start with the tests');
    expect(keptDraft(CONTINUE)).toMatchObject({ text: 'Read the plan first', fields: { harness: 'codex' } });

    // Another work item shows, then this one again, as after a reload.
    expect(drafts.follow('env-a/2', targetOf('env-a/2'), () => '')).toBeUndefined();
    expect(drafts.get()).toBeNull();
    expect(draftsWith().drafts.follow('env-a/1', targetOf('env-a/1'), () => '')).toBe('Read the plan first');
  });

  it('keeps no choices of a kind that keeps none, and keeps its draft when the page chooses another session', () => {
    const { drafts } = draftsWith();

    drafts.open(START, () => '');
    drafts.keep('Guidance');
    expect(keptDraft(START)?.fields).toEqual({});

    expect(drafts.leave()).toBe(false);
    expect(drafts.drafting('env-a/1', 'start')).toBe(true);
    expect(keptDraft(START)?.text).toBe('Guidance');
  });

  it('sends once, read-only until the answer, by Enter, the button or a hold alike; done, the draft goes', async () => {
    const { drafts, answers, sent } = draftsWith();

    drafts.open(START, () => '');
    drafts.keepDictated(true);
    const first = drafts.send('', 'enter');

    // A second Enter, the button and a hold's release while it is on its way send nothing, and the box's edits are not kept.
    expect(drafts.ready('', 'button')).toBe(false);
    expect(await drafts.send('', 'button')).toBe(false);
    expect(await drafts.send('', 'hold')).toBe(false);
    drafts.keep('Typed while sending');
    expect(keptDraft(START)).toMatchObject({ text: '', sent: true });
    expect(sent).toEqual([{ opId: 'op1', text: '', dictated: true }]);

    answers.shift()!({ done: true });
    expect(await first).toBe(true);
    expect(drafts.get()).toBeNull();
    expect(keptDraft(START)).toBeUndefined();
  });

  it('keeps a refused draft with its text and why, editable again', async () => {
    const { drafts, answers } = draftsWith();

    drafts.open(START, () => '');
    drafts.keep('Guidance');
    const send = drafts.send('Guidance', 'button');

    answers.shift()!({ refused: 'The ticket is no longer assigned to you.' });
    expect(await send).toBe(false);
    expect(drafts.get()).toMatchObject({ phase: 'editing', error: 'The ticket is no longer assigned to you.' });
    expect(keptDraft(START)).toMatchObject({ text: 'Guidance', sent: false });
    expect(drafts.ready('Guidance', 'enter')).toBe(true);
  });

  it('freezes a draft with no answer, sending nothing again by itself, until its kind settles it by its opId; Cancel drops it', async () => {
    const { drafts, answers, sent } = draftsWith();

    drafts.open(START, () => '');
    const send = drafts.send('Guidance', 'button');

    expect(drafts.cancel()).toBe(false);
    answers.shift()!({ unknown: 'The server did not answer.' });
    expect(await send).toBe(false);
    expect(drafts.frozen()).toBe(true);
    expect(await drafts.send('Guidance', 'button')).toBe(false);
    expect(sent).toHaveLength(1);

    // A settlement for another send of the same work item changes nothing; refused by this one's opId, it is editable again.
    expect(drafts.settle(START, 'op-other', { done: true })).toBe(false);
    expect(drafts.frozen()).toBe(true);
    expect(drafts.settle(START, 'op1', { refused: 'Snoozed.' })).toBe(false);
    expect(drafts.get()).toMatchObject({ phase: 'editing', error: 'Snoozed.' });

    // Sent again, it is settled by its own answer while on its way, then by the kind's.
    const again = drafts.send('Guidance', 'button');

    expect(drafts.settle(START, 'op1', { done: true })).toBe(false);
    answers.shift()!({ unknown: 'The server did not answer.' });
    expect(await again).toBe(false);
    expect(drafts.settle(START, 'op1', { done: true })).toBe(true);
    expect(drafts.get()).toBeNull();
    expect(keptDraft(START)).toBeUndefined();

    // One sent with no answer can be dropped.
    drafts.open(START, () => '');
    void drafts.send('Guidance', 'button');
    answers.shift()!({ unknown: 'The server did not answer.' });
    await vi.waitFor(() => expect(drafts.get()?.phase).toBe('unknown'));
    expect(drafts.cancel()).toBe(true);
    expect(keptDraft(START)).toBeUndefined();
  });

  it('settles a draft shown again while its send was on its way when that send answers', async () => {
    const { drafts, answers } = draftsWith();

    drafts.open(START, () => '');
    const send = drafts.send('Guidance', 'button');

    // The page shows another work item and comes back before the answer: the draft shows read-only.
    drafts.follow('env-a/2', targetOf('env-a/2'), () => '');
    expect(drafts.follow('env-a/1', targetOf('env-a/1'), () => '')).toBe('Guidance');
    expect(drafts.get()).toMatchObject({ opId: 'op1', phase: 'sending' });
    expect(drafts.cancel()).toBe(false);

    answers.shift()!({ done: true });
    expect(await send).toBe(true);
    expect(drafts.get()).toBeNull();
  });

  it('drops on Cancel only the draft it shows, not a newer one another page of the device kept', () => {
    const { drafts } = draftsWith();

    drafts.open(START, () => '');
    keepKindDraft(START, { ...emptyDraft('op-other-page'), text: 'Newer' });
    expect(drafts.cancel()).toBe(true);
    expect(keptDraft(START)?.text).toBe('Newer');
  });

  it("keeps an edited prompt apart from the draft's text", () => {
    const { drafts } = draftsWith();

    drafts.open(START, () => '');
    drafts.keep('Guidance');
    drafts.keepPrompt('The edited prompt');
    expect(keptDraft(START)).toMatchObject({ text: 'Guidance', prompt: 'The edited prompt' });
    expect(drafts.prompt()).toBe('The edited prompt');
    drafts.keepPrompt(null);
    expect(drafts.prompt()).toBeNull();

    // A device that refuses to keep it still has it for the page.
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Refused', 'QuotaExceededError');
    });
    drafts.keepPrompt('Kept for the page');
    expect(drafts.prompt()).toBe('Kept for the page');
    vi.restoreAllMocks();
  });

  it('does not open another draft while one is on its way, and Cancel goes back to the reply', async () => {
    const { drafts, answers } = draftsWith();

    drafts.open(START, () => '');
    const send = drafts.send('', 'button');

    drafts.open(CONTINUE, () => '');
    expect(drafts.get()?.target).toEqual(START);
    answers.shift()!({ refused: 'No.' });
    await send;

    drafts.open(CONTINUE, () => '');
    expect(drafts.cancel()).toBe(true);
    expect(drafts.get()).toBeNull();
    expect(keptDraft(CONTINUE)).toBeUndefined();
    expect(keptDraft(START)).toMatchObject({ sent: false });
  });
});
