import { describe, expect, it } from 'vitest';
import type { ShownModel } from '@volant/shared/models';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { Store } from '../../shell/store.js';
import type { Shown } from '../../test/pageFixtures.js';
import { NOTHING, scope, session } from '../../test/pageFixtures.js';
import { keyOf } from '../../test/pageKeys.js';
import { chipValue, modelChip, switchOf, TURN_LOCK } from '../modelChip.js';

const listed = (harness: string, id: string, label: string, patch: Partial<ShownModel> = {}): ShownModel => ({ harness, id, label, coding: null, efforts: ['low', 'high'], speeds: ['standard', 'priority'], speedLabels: { priority: 'Fast' }, isDefault: false, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest', ...patch });
const lists = {
  harnesses: [{ id: 'codex', label: 'Codex', icon: 'M0 0' }, { id: 'claude', label: 'Claude', icon: 'M0 0' }],
  lists: {
    codex: { providers: [], models: [listed('codex', 'gpt-b', 'GPT B', { family: 'gpt' }), listed('codex', 'gpt-a', 'GPT A', { isDefault: true })] },
    claude: { providers: [], models: [listed('claude', 'opus', 'Opus 5.5', { isDefault: true, speeds: [] }), listed('claude', 'sonnet', 'Sonnet 5.5', { speeds: [] })] },
  },
  statuses: { codex: 'ready', claude: 'ready' },
  defaultHarness: 'codex', models: {}, modelChoices: {}, modes: { claude: { default: 'terminal' as const } },
};
const running: NonNullable<SessionView['model']> = { model: 'gpt-a', effort: 'high', speed: null, requested: { id: 'gpt-a' }, switches: { model: true, effort: true, speed: true }, readOnly: null, pending: null };
const terminal: NonNullable<SessionView['model']> = { model: 'opus', effort: null, speed: null, requested: { id: 'opus' }, switches: { model: true, effort: true, speed: false, restarts: true }, readOnly: null, pending: null };
const preview = { messages: 4, tokens: 900, targets: [{ id: 'claude opus', harness: 'claude', harnessLabel: 'Claude', model: 'opus', modelLabel: 'Opus 5.5', fits: true, text: 'fits' }, { id: 'claude sonnet', harness: 'claude', harnessLabel: 'Claude', model: 'sonnet', modelLabel: 'Sonnet 5.5', fits: false, text: 'About 900 tokens; Sonnet 5.5 takes 200.' }], chosen: 'claude opus' };

type Answer = { value: unknown } | { failed: { status: number; body: Record<string, unknown>; failure?: string } };

/** The chip over a session the page shows, whose requests the test answers with `answers` in turn, under a reply box holding `typed`. */
function start(view: NonNullable<SessionView['model']>, answers: Answer[] = [], patch: Partial<SessionView> = {}, typed = '', harnessLists: typeof lists = lists) {
  const page = { state: { ...NOTHING, key: 'pk', connected: true, scope, session: session({ harness: 'codex', model: view, ...patch }) } as Shown };
  const calls: Array<[string, unknown]> = [];
  const reply = { typed, sent: 0 };
  const followed: string[] = [];
  const answer = async (route: { path: string }, input: unknown): Promise<Answer> => {
    calls.push([route.path, input]);
    return route.path.endsWith('/harnesses') ? { value: harnessLists } : route.path.endsWith('/handoff-preview') ? { value: preview } : (answers.shift() ?? { value: { switched: 'pending' } });
  };
  const chip = modelChip(
    new Store(),
    {
      callRoute: answer as never,
      callRetrying: (async (route: { path: string }, build: () => unknown) => answer(route, build())) as never,
      newOp: () => 'op',
    },
    { scope: () => page.state.scope, session: () => page.state.session },
    { key: () => keyOf(page.state.key), connected: () => page.state.connected },
    { choice: () => 0, latest: () => true, wanted: () => 1, followCurrent: () => void followed.push('current') },
    String,
    { text: () => reply.typed, sent: () => void (reply.sent += 1) },
  );
  const sentTo = (path: string) => calls.filter(([one]) => one.endsWith(path)).map(([, input]) => input);

  return { chip, calls, page, reply, followed, sentTo };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a running session's model chip", () => {
  it("reads what runs, with a switch that waits over it, and sends only the fields a pick changed, a cleared one as the model's listed one", () => {
    expect(chipValue(running, 'codex')).toEqual({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high' });
    expect(chipValue({ ...running, pending: { model: { follow: 'gpt' }, effort: null } }, 'codex')).toEqual({ harness: 'codex', model: { follow: 'gpt' } });
    // An older build's session that its harness has not named a model for reads as none, never a default.
    expect(chipValue({ ...running, model: null, requested: null }, 'codex')).toEqual({ harness: 'codex', effort: 'high' });
    // A followed family shows the ID the session runs, so a newer list never renames it.
    expect(chipValue({ ...running, requested: { follow: 'gpt' } }, 'codex')).toMatchObject({ model: { id: 'gpt-a' } });
    expect(switchOf({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high' }, { harness: 'codex', model: { id: 'gpt-a' }, effort: 'high' })).toBeNull();
    expect(switchOf({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high' }, { harness: 'codex', model: { follow: 'gpt' }, speed: 'priority' })).toEqual({ model: { follow: 'gpt' }, effort: null, speed: 'priority' });
  });

  it("reads the lists once per page key, offers the session's harness first and every other one, and sends a pick in its own harness at once", async () => {
    const { chip, calls, sentTo } = start(running);

    chip.follow();
    chip.follow();
    await flush();
    expect(calls.filter(([path]) => path.endsWith('/harnesses'))).toHaveLength(1);
    expect(chip.chip()).toMatchObject({ variant: 'chip', base: null, value: { model: { id: 'gpt-a' }, effort: 'high' } });
    expect(chip.chip()!.harnesses.map((one) => one.id)).toEqual(['codex', 'claude']);
    expect(chip.chip()!.confirm!({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'low' })).toBeNull();
    chip.chip()!.onChange({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'low' });
    // While the request is on its way, the list shows the pick in place, with no line above it, and another pick is not sent.
    expect(chip.chip()).toMatchObject({ switching: { harness: 'codex', model: { id: 'gpt-a' }, effort: 'low' }, note: null });
    chip.chip()!.onChange({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high', speed: 'priority' });
    await flush();
    expect(chip.chip()!.switching).toBeUndefined();
    expect(sentTo('/switch-model')).toEqual([{ scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L', to: { effort: 'low' } }]);
  });

  it('shows a switch that waits with Undo, takes no pick while a turn runs, and shows a refusal with Retry, which sends it again', async () => {
    const waiting = start({ ...running, pending: { model: { id: 'gpt-b' } } });

    waiting.chip.follow();
    await flush();
    expect(waiting.chip.chip()).not.toHaveProperty('before');
    expect(waiting.chip.chip()).not.toHaveProperty('readOnly');

    // A turn running, or waiting on the operator mid-turn, locks the chip; background work alone after a turn does not.
    for (const [patch, locked] of [[{ state: 'running', background: null }, true], [{ state: 'waiting' }, true], [{ state: 'running', background: { agents: 1, shells: 0, other: 0 } }, false]] as const) {
      const turn = start(running, [], patch as Partial<SessionView>);

      turn.chip.follow();
      await flush();
      expect(turn.chip.chip()?.frozen === TURN_LOCK && turn.chip.chip()?.readOnly === undefined).toBe(locked);
    }
    expect(waiting.chip.chip()!.note).not.toBeNull();

    const refused = start(running, [{ failed: { status: 409, body: { error: 'GPT A takes no effort max.' } } }]);

    refused.chip.chip()!.onChange({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'max' });
    await flush();
    expect(refused.chip.chip()).toMatchObject({ warning: 'GPT A takes no effort max.' });
    expect(refused.chip.chip()!.note).not.toBeNull();
    expect(refused.chip.chip()!.switching).toBeUndefined();
    // Another session shown does not show it.
    refused.page.state = { ...refused.page.state, session: session({ id: 's2', harness: 'codex', model: running }) };
    expect(refused.chip.chip()!.warning).toBeUndefined();
  });

  it('is a plain label for an earlier session, saying a reply resumes it on its model, or with its harness’s reason; and absent with no model', async () => {
    expect(start({ ...running, switches: null, readOnly: 'Switch it in the console.' }).chip.chip()).toMatchObject({ readOnly: 'Switch it in the console.' });

    const earlier = start(running);

    earlier.chip.follow();
    await flush();
    earlier.page.state = { ...earlier.page.state, scope: { ...scope, earlier: true } };
    expect(earlier.chip.chip()).toMatchObject({ readOnly: 'A reply resumes this session on GPT A.' });

    const none = start(running);

    none.page.state = { ...none.page.state, session: session() };
    expect(none.chip.chip()).toBeNull();
  });

  it('says a session whose harness has not reported its model has not, never asking to choose one', async () => {
    const unknown = start({ ...running, model: null, requested: null });

    unknown.chip.follow();
    await flush();
    expect(unknown.chip.chip()).toMatchObject({ unresolved: 'Model not reported yet' });
    unknown.page.state = { ...unknown.page.state, scope: { ...scope, earlier: true } };
    expect(unknown.chip.chip()).toMatchObject({ readOnly: 'A reply resumes this session.' });
    expect(start(running).chip.chip()!.unresolved).toBeUndefined();
  });

  it("asks before handing off to another harness, the reply's text going as its note, disables the models the conversation does not fit, then shows the new session", async () => {
    const { chip, sentTo, reply, followed } = start(running, [{ value: { workItemId: 1, sessionId: 's9' } }], {}, 'Finish the tests.');

    chip.follow();
    await flush();
    chip.chip()!.onTab!('claude');
    await flush();
    expect(sentTo('/handoff-preview')).toEqual([{ scopeGen: 3 }]);
    expect(chip.chip()!.harnesses[1]!.refuses).toEqual({ sonnet: 'About 900 tokens; Sonnet 5.5 takes 200.' });
    expect(chip.chip()!.confirm!({ harness: 'claude', model: { id: 'opus' } })).toEqual({
      text: 'This stops this Codex session and starts a Claude session on Opus 5.5 from its messages. Your message goes with it. Continue?',
      go: 'Stop and continue in Claude',
    });
    chip.chip()!.onChange({ harness: 'claude', model: { id: 'opus' }, effort: 'high' });
    await flush();
    expect(sentTo('/handoff')).toEqual([{ scopeGen: 3, opId: 'op', harness: 'claude', model: 'opus', note: 'Finish the tests.', effort: 'high' }]);
    expect([reply.sent, followed]).toEqual([1, ['current']]);

    // Text typed after the handoff went is not the note, so the box keeps it.
    const typing = start(running, [{ value: { workItemId: 1, sessionId: 's9' } }], {}, 'Finish the tests.');

    typing.chip.follow();
    await flush();
    typing.chip.chip()!.onChange({ harness: 'claude', model: { id: 'opus' } });
    typing.reply.typed = 'And the docs.';
    await flush();
    expect(typing.reply.sent).toBe(0);
  });

  it('hands off at the effort and speed the list shows for the model picked, its listed ones where the pick names none, so no setting the chip does not show applies', async () => {
    const claude = { providers: [], models: [listed('claude', 'opus', 'Opus 5.5', { defaultEffort: 'low' }), listed('claude', 'sonnet', 'Sonnet 5.5', { speeds: [] })] };
    const { chip, sentTo } = start({ ...running, effort: 'xhigh' }, [{ value: { workItemId: 1, sessionId: 's9' } }, { value: { workItemId: 1, sessionId: 's10' } }], {}, '', { ...lists, lists: { ...lists.lists, claude } });

    chip.follow();
    await flush();
    // The running effort, which Opus does not take, falls to its listed one; it takes two speeds, so the standard one shows.
    chip.chip()!.onChange({ harness: 'claude', model: { id: 'opus' } });
    await flush();
    // A model that lists no default effort and takes one speed runs at neither.
    chip.chip()!.onChange({ harness: 'claude', model: { id: 'sonnet' }, speed: 'priority' });
    await flush();
    expect(sentTo('/handoff')).toEqual([
      { scopeGen: 3, opId: 'op', harness: 'claude', model: 'opus', note: null, effort: 'low', speed: 'standard' },
      { scopeGen: 3, opId: 'op', harness: 'claude', model: 'sonnet', note: null },
    ]);
  });

  it("stops and resumes a terminal session for a model, saying so first, with the turn it interrupts or the background work it ends, and switches its effort alone in place", async () => {
    const claudeTerminal = { harness: 'claude', modes: { active: ['terminal' as const] } };
    const quiet = start(terminal, [{ value: { switched: 'confirmed' } }], claudeTerminal);

    quiet.chip.follow();
    await flush();
    const asks = (one: ReturnType<typeof start>, choice: object) => one.chip.chip()!.confirm!({ harness: 'claude', ...choice })?.text;

    expect(asks(quiet, { model: { id: 'sonnet' } })).toBe('This stops this session and resumes it in the terminal with Sonnet 5.5. Continue?');
    // An effort alone switches in place, asking nothing and passing no consent.
    expect(asks(quiet, { model: { id: 'opus' }, effort: 'high' })).toBeUndefined();
    expect(asks(quiet, { model: { id: 'sonnet' }, effort: 'high' })).toBe('This stops this session and resumes it in the terminal with Sonnet 5.5 at High effort. Continue?');
    quiet.chip.chip()!.onChange({ harness: 'claude', model: { id: 'sonnet' } });
    await flush();
    expect(quiet.sentTo('/switch-model')).toEqual([{ scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L', to: { model: { id: 'sonnet' } } }]);

    const turn = start(terminal, [], { ...claudeTerminal, state: 'running' });

    turn.chip.follow();
    await flush();
    expect(asks(turn, { model: { id: 'sonnet' } })).toBe('This interrupts the turn, stops this session and resumes it in the terminal with Sonnet 5.5. Continue?');
    turn.chip.chip()!.onChange({ harness: 'claude', model: { id: 'sonnet' } });
    await flush();
    expect(turn.sentTo('/switch-model')).toEqual([expect.objectContaining({ interruptsTurn: true })]);
    turn.chip.chip()!.onChange({ harness: 'claude', model: { id: 'opus' }, effort: 'high' });
    await flush();
    expect(turn.sentTo('/switch-model').at(-1)).toEqual({ scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L', to: { effort: 'high' } });

    const background = start(terminal, [], { ...claudeTerminal, state: 'running', background: { agents: 0, shells: 1, other: 0 } });

    background.chip.follow();
    await flush();
    expect(asks(background, { model: { id: 'sonnet' } })).toBe('This ends its background work (1 shell), stops this session and resumes it in the terminal with Sonnet 5.5. Continue?');
  });

  it('stops and resumes a session for its effort alone where its harness restarts for an effort too, with the consent passed', async () => {
    const restarting = { ...terminal, switches: { model: true, effort: true, speed: false, restarts: true as const, effortRestarts: true as const } };
    const turn = start(restarting, [{ value: { switched: 'confirmed' } }], { harness: 'claude', state: 'running', modes: { active: ['terminal' as const] } });

    turn.chip.follow();
    await flush();
    expect(turn.chip.chip()!.confirm!({ harness: 'claude', model: { id: 'opus' }, effort: 'high' })?.text).toBe('This interrupts the turn, stops this session and resumes it in the terminal with Opus 5.5 at High effort. Continue?');
    turn.chip.chip()!.onChange({ harness: 'claude', model: { id: 'opus' }, effort: 'high' });
    await flush();
    expect(turn.sentTo('/switch-model')).toEqual([{ scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L', to: { effort: 'high' }, interruptsTurn: true }]);
  });

  it("works on an ended session without Resume: a pick in its harness is sent at once with no question, and another harness's asks to continue there, stopping nothing", async () => {
    const ended = start({ ...terminal, switches: { model: true, effort: true, speed: false } }, [{ value: { switched: 'confirmed' } }], { harness: 'claude', state: 'ended', modes: { active: ['terminal' as const] } });

    ended.chip.follow();
    await flush();
    expect(ended.chip.chip()!.readOnly).toBeUndefined();
    expect(ended.chip.chip()!.confirm!({ harness: 'claude', model: { id: 'sonnet' } })).toBeNull();
    expect(ended.chip.chip()!.confirm!({ harness: 'codex', model: { id: 'gpt-a' } })).toEqual({ text: "This starts a Codex session on GPT A from this Claude session's messages. Continue?", go: 'Continue in Codex' });
    ended.chip.chip()!.onChange({ harness: 'claude', model: { id: 'sonnet' } });
    await flush();
    expect(ended.sentTo('/switch-model')).toEqual([{ scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L', to: { model: { id: 'sonnet' } } }]);

    // One that cannot resume refuses each model of its harness, saying why, and still hands off.
    const stuck = start({ ...terminal, switches: null, readOnly: "Session ended; it can't be resumed." }, [], { harness: 'claude', state: 'ended' });

    stuck.chip.follow();
    await flush();
    expect(stuck.chip.chip()!.readOnly).toBeUndefined();
    expect(stuck.chip.chip()!.harnesses[0]!.refuses).toEqual({ opus: "Session ended; it can't be resumed.", sonnet: "Session ended; it can't be resumed." });
    expect(stuck.chip.chip()!.note).not.toBeNull();
    expect(stuck.chip.chip()!.harnesses[1]!.refuses).toBeUndefined();
  });

  it("shows the session's harness mark when its harness list failed, reading it again at the next follow, or leaves that harness out", async () => {
    const registered = [{ id: 'codex', label: 'Codex', icon: 'M1 1' }];
    const page = { state: { ...NOTHING, key: 'pk', connected: true, scope, session: session({ harness: 'codex', model: running }) } as Shown };
    const answers: Answer[] = [{ failed: { status: 0, body: { error: 'The server did not answer.' } } }, { value: { ...lists, harnesses: [lists.harnesses[1]!], lists: { claude: lists.lists.claude } } }];
    let reads = 0;
    const chip = modelChip(
      new Store(),
      { callRoute: (async () => (reads++, answers.shift()!)) as never, callRetrying: (async () => ({ value: {} })) as never, newOp: () => 'op' },
      { scope: () => page.state.scope, session: () => page.state.session },
      { key: () => keyOf(page.state.key), connected: () => page.state.connected },
      { choice: () => 0, latest: () => true, wanted: () => 1, followCurrent: () => undefined },
      String,
      { text: () => '', sent: () => undefined },
      () => registered,
    );

    chip.follow();
    await flush();
    expect(chip.chip()!.harnesses[0]!.mark).toEqual(registered[0]);

    // The same page key reads the list again, which leaves out the session's harness, as one no start may use now: it keeps its mark.
    chip.follow();
    await flush();
    expect(reads).toBe(2);
    expect(chip.chip()!.harnesses.map((one) => [one.id, one.mark.icon])).toEqual([['codex', 'M1 1'], ['claude', 'M0 0']]);
    chip.follow();
    expect(reads).toBe(2);
  });
});
