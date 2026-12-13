import { afterEach, describe, expect, it, vi } from 'vitest';
import { CARD_DRAFT } from '@volant/shared/routes/questionRoutes';
import { PROMPT } from '@volant/shared/routes/sessionRoutes';
import { PROMPT_KEY } from '@volant/shared/routes/sessionInputRoutes';
import { Store } from '../../shell/store.js';
import { COMMENT_SETTLE_MS, interactions } from '../interactions.js';
import type { InteractionServer } from '../interactions.js';
import { sessionSlice } from '../sessionSlice.js';
import { questionsOf, reply, scope, session } from '../../test/pageFixtures.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// The interactions over a session slice the test feeds with events, a server that answers every call, and no page around them.
describe('the interactions slice (interactions.ts)', () => {
  const pages: AbortController[] = [];

  afterEach(() => pages.splice(0).forEach((page) => page.abort()));

  const build = () => {
    const page = new AbortController();
    const store = new Store();
    const shown = sessionSlice(store);
    const calls: Array<{ route: unknown; input: Record<string, unknown> }> = [];
    const server: InteractionServer = {
      callRoute: (async (route: unknown, input: Record<string, unknown>) => (calls.push({ route, input }), { value: { prompt: null } })) as InteractionServer['callRoute'],
      callRetrying: (async () => ({ value: {} })) as unknown as InteractionServer['callRetrying'],
      newOp: () => 'op',
    };
    const asked = reply('r1', 1, { opening: '1. Port? {#port}\n   - A) 8765\n   - B) 8799' });

    shown.apply({ type: 'hello', key: 'k', groups: [], scope, sessions: [session()], items: [asked], questions: questionsOf([asked]), more: false, state: null, artifacts: [] });

    pages.push(page);
    const feature = interactions(store, server, page.signal, shown, { connected: () => true }, { takeUnsent: () => undefined });
    const draws = vi.fn();

    feature.subscribe(draws);
    return { shown, feature, calls, draws, asked };
  };

  it("asks for a draw when a pick or a comment changes whether the question is answered, and holds a comment typed after that without one", () => {
    const { feature, draws } = build();

    feature.cards.comment('reply:r1', 'port', 'E');
    expect(draws).toHaveBeenCalledTimes(1);
    feature.cards.pick('reply:r1', 'port', 'B');
    expect(draws).toHaveBeenCalledTimes(2);

    feature.cards.comment('reply:r1', 'port', 'Either works.');
    expect(feature.shown().cards.get('reply:r1')?.local?.picks['port']).toMatchObject({ letters: ['B'], other: 'Either works.' });
    expect(draws).toHaveBeenCalledTimes(2);
  });

  it("drops the page's own draft once a questions event carries the draft it sent", async () => {
    const { shown, feature, calls, asked } = build();

    feature.cards.pick('reply:r1', 'port', 'A');
    await tick();
    const sent = calls.find((one) => one.route === CARD_DRAFT)!.input;

    expect(sent).toMatchObject({ card: 'reply:r1', draft: { picks: { port: { letters: ['A'] } } } });
    expect(feature.shown().cards.get('reply:r1')?.local).toEqual(sent['draft']);
    shown.apply({ type: 'questions', questions: questionsOf([asked], { drafts: { 'reply:r1': { step: 'port', picks: { port: { letters: ['A'], other: null } } } } }) });
    expect(feature.shown().cards.get('reply:r1')?.local).toBeNull();
  });

  it("gives a card's late Send answer to the environment it was sent from, not to another's card of the same key shown since", async () => {
    const store = new Store();
    const shown = sessionSlice(store);
    const page = new AbortController();
    const asked = reply('r1', 1, { opening: '1. Port? {#port}\n   - A) 8765\n   - B) 8799' });
    const show = () => shown.apply({ type: 'hello', key: 'k', groups: [], scope, sessions: [session()], items: [asked], questions: questionsOf([asked]), more: false, state: null, artifacts: [] });
    let environment = 'env-a';
    let answerSend: (answer: unknown) => void = () => {};
    const server: InteractionServer = {
      callRoute: (async () => ({ value: {} })) as unknown as InteractionServer['callRoute'],
      callRetrying: (() => new Promise((resolve) => (answerSend = resolve))) as unknown as InteractionServer['callRetrying'],
      newOp: () => 'op',
    };

    pages.push(page);
    show();
    const feature = interactions(store, server, page.signal, shown, { connected: () => true }, { takeUnsent: () => undefined }, (id) => `${environment}/${id}`);

    feature.cards.pick('reply:r1', 'port', 'A');
    feature.cards.send('reply:r1');
    expect(feature.shown().cards.get('reply:r1')?.sending).toBe(true);

    // The page opens the other environment's session of the same ID, with a card of the same key.
    environment = 'env-b';
    shown.clear();
    show();
    expect(feature.shown().cards.get('reply:r1')).toBeUndefined();
    answerSend({ failed: { status: 409, body: { error: 'The session moved on.' } } });
    await vi.waitFor(() => expect([...feature.get().cards.values()].map((one) => one.error)).toContain('The session moved on.'));
    expect(feature.shown().cards.get('reply:r1')).toBeUndefined();

    environment = 'env-a';
    shown.clear();
    show();
    expect(feature.shown().cards.get('reply:r1')).toMatchObject({ sending: false, error: 'The session moved on.' });
  });

  it("keeps a comment whose post the page skipped while it reached another environment, and posts it with the next edit", async () => {
    const store = new Store();
    const shown = sessionSlice(store);
    const page = new AbortController();
    const asked = reply('r1', 1, { opening: '1. Port? {#port}\n   - A) 8765\n   - B) 8799' });
    const show = () => shown.apply({ type: 'hello', key: 'k', groups: [], scope, sessions: [session()], items: [asked], questions: questionsOf([asked]), more: false, state: null, artifacts: [] });
    let environment = 'env-a';
    const drafts: Array<[string, unknown]> = [];
    const server: InteractionServer = {
      callRoute: (async (route: unknown, input: Record<string, unknown>) => (route === CARD_DRAFT && drafts.push([environment, input['draft']]), { value: {} })) as InteractionServer['callRoute'],
      callRetrying: (async () => ({ value: {} })) as unknown as InteractionServer['callRetrying'],
      newOp: () => 'op',
    };

    pages.push(page);
    show();
    const feature = interactions(store, server, page.signal, shown, { connected: () => true }, { takeUnsent: () => undefined }, (id) => `${environment}/${id}`);

    vi.useFakeTimers();

    try {
      feature.cards.comment('reply:r1', 'port', 'Either works.');
      // The page reaches the other environment, without leaving the card first, before the typing pauses.
      environment = 'env-b';
      shown.clear();
      show();
      vi.advanceTimersByTime(COMMENT_SETTLE_MS);
      expect(drafts).toEqual([]);

      environment = 'env-a';
      shown.clear();
      show();
      await vi.runAllTimersAsync();
      // Showing the card again posts nothing; the comment stays on the card.
      expect(drafts).toEqual([]);
      expect(feature.shown().cards.get('reply:r1')?.local).toMatchObject({ picks: { port: expect.objectContaining({ other: 'Either works.' }) } });

      feature.cards.comment('reply:r1', 'port', 'Either works, 8765 first.');
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
    }

    expect(drafts).toEqual([['env-a', expect.objectContaining({ picks: { port: expect.objectContaining({ other: 'Either works, 8765 first.' }) } })]]);
  });

  it("does not post its draft again over another device's newer one after its post got no answer", async () => {
    const store = new Store();
    const shown = sessionSlice(store);
    const page = new AbortController();
    const asked = reply('r1', 1, { opening: '1. Port? {#port}\n   - A) 8765\n   - B) 8799' });
    const drafts: unknown[] = [];
    const server: InteractionServer = {
      callRoute: (async (route: unknown, input: Record<string, unknown>) => (route === CARD_DRAFT ? (drafts.push(input['draft']), { failed: { status: 0, body: {} } }) : { value: {} })) as InteractionServer['callRoute'],
      callRetrying: (async () => ({ value: {} })) as unknown as InteractionServer['callRetrying'],
      newOp: () => 'op',
    };

    pages.push(page);
    shown.apply({ type: 'hello', key: 'k', groups: [], scope, sessions: [session()], items: [asked], questions: questionsOf([asked]), more: false, state: null, artifacts: [] });
    const feature = interactions(store, server, page.signal, shown, { connected: () => true }, { takeUnsent: () => undefined });

    feature.cards.pick('reply:r1', 'port', 'A');
    await vi.waitFor(() => expect(drafts).toHaveLength(1));
    await tick();
    shown.apply({ type: 'questions', questions: questionsOf([asked], { drafts: { 'reply:r1': { step: 'port', picks: { port: { letters: ['B'], other: null } } } } }) });
    await tick();
    expect(drafts).toHaveLength(1);
  });

  it("shows a terminal prompt read for one environment's session only for it, not for another's session of the same ID shown since", async () => {
    const store = new Store();
    const shown = sessionSlice(store);
    const page = new AbortController();
    const waiting = session({ state: 'waiting', waitingFor: 'permission', interactions: [{ shape: 'terminal-prompt', title: 'Claude asks you' }] });
    const show = () => shown.apply({ type: 'hello', key: 'k', groups: [], scope, sessions: [waiting], items: [], more: false, state: null, artifacts: [] });
    let environment = 'env-a';
    const reads: Array<{ environment: string; answer: (id: string) => void }> = [];
    const server: InteractionServer = {
      callRoute: ((route: unknown) => {
        const from = environment;

        return route === PROMPT ? new Promise((resolve) => reads.push({ environment: from, answer: (id) => resolve({ value: { prompt: { id, lines: ['Allow?'], options: [], next: false } } } as never) })) : Promise.resolve({ value: {} });
      }) as unknown as InteractionServer['callRoute'],
      callRetrying: (async () => ({ value: {} })) as unknown as InteractionServer['callRetrying'],
      newOp: () => 'op',
    };

    pages.push(page);
    const feature = interactions(store, server, page.signal, shown, { connected: () => true }, { takeUnsent: () => undefined }, (id) => `${environment}/${id}`);

    show();
    expect(reads.map((one) => one.environment)).toEqual(['env-a']);
    environment = 'env-b';
    shown.clear();
    show();
    reads[0]!.answer('p-a');
    await vi.waitFor(() => expect(reads.map((one) => one.environment)).toEqual(['env-a', 'env-b']));
    expect(feature.get().prompt).toBeNull();
    reads[1]!.answer('p-b');
    await vi.waitFor(() => expect(feature.get().prompt).toMatchObject({ owner: 'env-b/s', prompt: { id: 'p-b' } }));
  });

  it("reads the prompt in the session's terminal when the session shown comes to wait on one", () => {
    const { shown, calls } = build();

    expect(calls.filter((one) => one.route === PROMPT)).toEqual([]);
    shown.apply({ type: 'session', session: session({ state: 'waiting', waitingFor: 'permission', interactions: [{ shape: 'terminal-prompt', title: 'Claude asks you' }] }) });
    expect(calls.filter((one) => one.route === PROMPT).map((one) => one.input)).toEqual([{ scopeGen: 3, sessionId: 's' }]);
  });

  it("lets only the latest key press's answer free the prompt for the next press", async () => {
    const store = new Store();
    const shown = sessionSlice(store);
    const waiting = (id: string) => session({ id, state: 'waiting', waitingFor: 'permission', interactions: [{ shape: 'terminal-prompt', title: 'Claude asks you' }] });
    const show = (id: string) => shown.apply({ type: 'hello', key: 'k', groups: [], scope: { ...scope, sessionId: id }, sessions: [waiting(id)], items: [], more: false, state: null, artifacts: [] });
    const answers: Array<() => void> = [];
    const server: InteractionServer = {
      callRoute: (async (route: unknown, input: Record<string, unknown>) => {
        if (route === PROMPT_KEY) {
          return new Promise((resolve) => answers.push(() => resolve({ value: {} } as never)));
        }

        return { value: { prompt: { id: `p-${String(input['sessionId'])}`, lines: ['Allow?'], options: [{ key: '1', label: 'Yes', selected: true }], next: false } } };
      }) as InteractionServer['callRoute'],
      callRetrying: (async () => ({ value: {} })) as unknown as InteractionServer['callRetrying'],
      newOp: () => 'op',
    };
    const page = new AbortController();

    pages.push(page);
    show('a');
    const feature = interactions(store, server, page.signal, shown, { connected: () => true }, { takeUnsent: () => undefined });

    show('b');
    await tick();
    show('a');
    await tick();
    feature.pressPromptKey('1');
    expect(feature.get().prompt).toMatchObject({ sessionId: 'a', sending: true });
    // The page shows another session and comes back while the key is on its way; the prompt read again takes another press.
    show('b');
    await tick();
    show('a');
    await tick();
    expect(feature.get().prompt).toMatchObject({ sessionId: 'a', sending: false });
    feature.pressPromptKey('1');
    expect(answers).toHaveLength(2);
    answers[0]!();
    await tick();
    expect(feature.get().prompt).toMatchObject({ sessionId: 'a', sending: true });
    answers[1]!();
    await tick();
    expect(feature.get().prompt?.sending).toBe(false);
  });
});
