import { render } from 'preact';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { NativeRequest, SessionView } from '@volant/shared/routes/sessionRoutes';
import { cardHandlers, NOTHING, scope, session, timelineHandlers, timelineUi } from '../../test/pageFixtures.js';
import { WORKING_MS } from '../../shell/readDelay.js';
import { renderTimeline } from '../timeline.js';

const STRUCTURED = { active: ['structured'] } as const;

/** Draws the timeline of `shown` with `values` typed in its requests; gives the host and the actions it calls. */
function drawn(shown: SessionView, values: ReadonlyMap<string, string> = new Map()) {
  const actions = timelineHandlers();
  const host = document.body.appendChild(document.createElement('div'));

  render(renderTimeline({ ...NOTHING, connected: true, scope, session: shown, items: [], focusMode: true, ...timelineUi(), requestValues: values, asker: 'Claude', drafting: false, now: Date.now() }, actions, cardHandlers()), host);
  return { host, actions };
}

describe("a structured session's timeline", () => {
  it('draws a request Volant Code may have missed with its reason, and no decision', () => {
    const request: NativeRequest = { shape: 'request', id: 'L1:r1', title: 'Bash: rm -rf build', kind: 'permission', questions: [], decisions: [], uncertain: 'Volant Code may have missed a question from Claude.' };
    const { host } = drawn(session({ state: 'waiting', waitingFor: 'permission', interactions: [request], modes: STRUCTURED }));

    expect(host.querySelector('.request.uncertain')?.textContent).toContain('Volant Code may have missed a question from Claude.');
    expect(host.querySelector('[data-decision]')).toBeNull();
  });

  it('lets several options of a question that takes them be chosen, in their order, and dropped again', () => {
    const request: NativeRequest = { shape: 'request', id: 'L1:r2', title: 'Claude asks', kind: 'question', questions: [{ id: 'q0', question: 'Which fruits?', options: ['apple', 'pear', 'plum'], multiple: true }], decisions: [] };
    const shown = session({ state: 'waiting', interactions: [request], modes: STRUCTURED });
    const option = (host: HTMLElement, value: string) => host.querySelector<HTMLButtonElement>(`[data-value="${value}"]`)!;
    const first = drawn(shown, new Map([['L1:r2:q0', 'plum']]));

    expect(option(first.host, 'plum').getAttribute('aria-checked')).toBe('true');
    option(first.host, 'apple').click();
    expect(vi.mocked(first.actions.requestValue).mock.calls.at(-1)).toEqual(['L1:r2:q0', 'apple, plum', true]);

    const second = drawn(shown, new Map([['L1:r2:q0', 'apple, plum']]));

    option(second.host, 'plum').click();
    expect(vi.mocked(second.actions.requestValue).mock.calls.at(-1)).toEqual(['L1:r2:q0', 'apple', true]);
  });

  it("draws a harness's questions with the question card's rows in named groups, a typed answer's field outside its group, and one Submit", () => {
    const request: NativeRequest = { shape: 'request', id: 'L1:r5', title: 'Codex asks', kind: 'question', questions: [{ id: 'q0', question: 'Which fruits?', options: ['apple', 'pear'], multiple: true }, { id: 'q1', question: 'Which port?', options: ['8765', '8799'] }, { id: 'q2', question: 'Key?', options: [], secret: true }], decisions: [] };
    const { host } = drawn(session({ state: 'waiting', interactions: [request], modes: STRUCTURED }), new Map([['L1:r5:q0', 'pear'], ['L1:r5:q1', '8799']]));
    const groups = [...host.querySelectorAll('.request .qc-options')];

    // A question that takes several is a group of checkboxes, one that takes one a radio group, each named by its question; one with no option has none.
    expect(groups.map((group) => [group.getAttribute('role'), group.getAttribute('aria-label'), [...group.children].map((option) => `${option.getAttribute('role')} ${option.getAttribute('aria-checked')} ${option.className}`)])).toEqual([
      ['group', 'Which fruits?', ['checkbox false qc-option', 'checkbox true qc-option qc-selected']],
      ['radiogroup', 'Which port?', ['radio false qc-option', 'radio true qc-option qc-selected']],
    ]);
    expect([...host.querySelectorAll('.request .qc-mark')].map((mark) => mark.className)).toEqual(['qc-mark qc-mark-checkbox', 'qc-mark qc-mark-checkbox', 'qc-mark qc-mark-radio', 'qc-mark qc-mark-radio']);
    expect([...host.querySelectorAll<HTMLInputElement>('.request .question-other')].map((field) => [field.closest('.qc-options') === null, field.getAttribute('aria-label'), field.type])).toEqual([[true, 'Which port?: other answer', 'text'], [true, 'Key?', 'password']]);
    expect([...host.querySelectorAll('.request .qc-footer button')].map((button) => `${button.className} ${button.textContent}`)).toEqual(['qc-primary Submit']);
  });

  it('shows Submit working under its own label after a second, until the server answers', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());

    const request: NativeRequest = { shape: 'request', id: 'L1:r6', title: 'Codex asks', kind: 'question', questions: [{ id: 'q0', question: 'Which port?', options: ['8765'] }], decisions: [] };
    const { host, actions } = drawn(session({ state: 'waiting', interactions: [request], modes: STRUCTURED }), new Map([['L1:r6:q0', '8765']]));
    const submit = host.querySelector<HTMLButtonElement>('.request .qc-primary')!;
    const look = () => [submit.textContent, submit.getAttribute('aria-busy'), submit.disabled];
    let answered = (): void => undefined;

    vi.mocked(actions.answerRequest).mockReturnValue(new Promise<void>((done) => (answered = done)));
    expect(look()).toEqual(['Submit', null, false]);
    submit.click();
    await vi.advanceTimersByTimeAsync(WORKING_MS - 1);
    expect(look()).toEqual(['Submit', null, true]);
    await vi.advanceTimersByTimeAsync(1);
    expect(look()).toEqual(['Submit', 'true', true]);
    answered();
    await vi.advanceTimersByTimeAsync(20);
    expect(look()).toEqual(['Submit', null, false]);
  });

  it('shows what the running turn does in place of Thinking, and Thinking without it', () => {
    expect(drawn(session({ state: 'running', modes: STRUCTURED, activity: 'Bash: npm test' })).host.querySelector('.working')?.textContent).toContain('Bash: npm test');
    expect(drawn(session({ state: 'running', modes: STRUCTURED, activity: 'Bash: npm test' })).host.querySelector('.working')?.textContent).not.toContain('Thinking');
    expect(drawn(session({ state: 'running', modes: STRUCTURED, turnWarning: 'Codex is trying again.' })).host.querySelector('.working')).toBeNull();
    expect(drawn(session({ state: 'running', modes: STRUCTURED })).host.querySelector('.working')?.textContent).toContain('Thinking…');
  });

  it("draws the card's field for a decision that takes the operator's words, with that decision's placeholder", () => {
    const request: NativeRequest = { shape: 'request', id: 'L1:r3', title: 'Bash: npm publish', kind: 'permission', questions: [], decisions: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny', reason: 'Reason for "Deny" (optional)' }] };
    const { host, actions } = drawn(session({ state: 'waiting', waitingFor: 'permission', interactions: [request], modes: STRUCTURED }), new Map([['L1:r3:reason', 'Not yet.']]));
    const field = host.querySelector<HTMLInputElement>('.request .request-field[data-field="L1:r3:reason"]')!;

    expect(field.placeholder).toBe('Reason for "Deny" (optional)');
    expect(field.value).toBe('Not yet.');
    field.value = 'Not yet, run the tests.';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    expect(vi.mocked(actions.requestValue).mock.calls.at(-1)).toEqual(['L1:r3:reason', 'Not yet, run the tests.', false]);

    const plain: NativeRequest = { ...request, id: 'L1:r4', decisions: [{ id: 'accept', label: 'Allow once' }, { id: 'decline', label: 'Deny' }] };

    expect(drawn(session({ state: 'waiting', waitingFor: 'permission', interactions: [plain] })).host.querySelector('.request .request-field')).toBeNull();
  });
});
