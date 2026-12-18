import { render } from 'preact';
import { describe, expect, it } from 'vitest';
import type { ShownModel } from '@volant/shared/models';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import type { PermissionSection } from '../../models/modelPicker.js';
import { Store } from '../../shell/store.js';
import type { Shown } from '../../test/pageFixtures.js';
import { NOTHING, scope, session } from '../../test/pageFixtures.js';
import { keyOf } from '../../test/pageKeys.js';
import { chipValue, COMMAND_WAITS, modelChip, switchOf, TURN_LOCK } from '../modelChip.js';
import type { ChoiceOutcome } from '../modelChip.js';

const listed = (harness: string, id: string, label: string, patch: Partial<ShownModel> = {}): ShownModel => ({ harness, id, label, coding: null, efforts: ['low', 'high'], speeds: ['standard', 'priority'], speedLabels: { priority: 'Fast' }, isDefault: false, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest', ...patch });
const lists = {
  harnesses: [
    { id: 'codex', label: 'Codex', icon: 'M0 0', permissions: { modes: ['acceptEdits', 'auto', 'bypassPermissions'], default: 'auto' } },
    { id: 'claude', label: 'Claude', icon: 'M0 0', permissions: { modes: ['acceptEdits', 'auto', 'bypassPermissions'], default: 'auto' } },
  ],
  lists: {
    codex: { providers: [], models: [listed('codex', 'gpt-b', 'GPT B', { family: 'gpt' }), listed('codex', 'gpt-a', 'GPT A', { isDefault: true })] },
    claude: { providers: [], models: [listed('claude', 'opus', 'Opus 5.5', { isDefault: true, speeds: [] }), listed('claude', 'sonnet', 'Sonnet 5.5', { speeds: [] })] },
  },
  statuses: { codex: 'ready', claude: 'ready' },
  defaultHarness: 'codex', models: {}, modelChoices: {}, modes: { claude: { default: 'terminal' as const } },
};
const running: NonNullable<SessionView['model']> = { model: 'gpt-a', effort: 'high', speed: null, requested: { id: 'gpt-a' }, switches: { model: true, effort: true, speed: true }, readOnly: null };
const terminal: NonNullable<SessionView['model']> = { model: 'opus', effort: null, speed: null, requested: { id: 'opus' }, switches: { model: true, effort: true, speed: false }, readOnly: null };
/** A session whose harness switches its model only by restarting it, as a terminal Antigravity session's. */
const restarting: NonNullable<SessionView['model']> = { ...terminal, switches: { ...terminal.switches!, restarts: true } };
const preview = { revision: 'r1', stops: [{ sessionId: 's', name: 'Codex s', background: null }], messages: 4, tokens: 900, targets: [{ id: 'claude opus', harness: 'claude', harnessLabel: 'Claude', model: 'opus', modelLabel: 'Opus 5.5', fits: true, text: 'fits' }, { id: 'claude sonnet', harness: 'claude', harnessLabel: 'Claude', model: 'sonnet', modelLabel: 'Sonnet 5.5', fits: false, text: 'About 900 tokens; Sonnet 5.5 takes 200.' }], chosen: 'claude opus' };
const claudeTerminal = { harness: 'claude', modes: { active: ['terminal' as const] } };

type Answer = { value: unknown } | { failed: { status: number; body: Record<string, unknown>; failure?: string } };

/** The chip over a session the page shows, whose requests the test answers with `answers` in turn; a restart's wait fires only when the test says. */
function start(view: NonNullable<SessionView['model']>, answers: Answer[] = [], patch: Partial<SessionView> = {}, harnessLists: typeof lists = lists, previewed: object | (() => Promise<Answer>) = preview) {
  const page = { state: { ...NOTHING, key: 'pk', connected: true, scope, session: session({ harness: 'codex', model: view, ...patch }) } as Shown };
  const calls: Array<[string, unknown]> = [];
  const followed: string[] = [];
  let ops = 0;
  const answer = async (route: { path: string }, input: unknown): Promise<Answer> => {
    calls.push([route.path, input]);
    if (route.path.endsWith('/handoff-preview')) return typeof previewed === 'function' ? (previewed as () => Promise<Answer>)() : { value: previewed };
    return route.path.endsWith('/harnesses') ? { value: harnessLists } : (answers.shift() ?? { value: { applied: true } });
  };
  const chip = modelChip(
    new Store(),
    {
      callRoute: answer as never,
      callRetrying: (async (route: { path: string }, build: () => unknown) => answer(route, build())) as never,
      newOp: () => `op${++ops}`,
    },
    { scope: () => page.state.scope, session: () => page.state.session, items: () => page.state.items },
    { key: () => keyOf(page.state.key), connected: () => page.state.connected },
    { choice: () => 0, latest: () => true, wanted: () => 1, followCurrent: () => void followed.push('current') },
    String,
    () => [],
  );
  const sentTo = (path: string) => calls.filter(([one]) => one.endsWith(path)).map(([, input]) => input);
  /** The page shows the session changed, as the stream does, and the composer follows it. */
  const show = (change: Partial<SessionView>): void => {
    page.state = { ...page.state, session: { ...page.state.session!, ...change } };
    chip.follow();
  };
  /** The composer's line above the box, as text. */
  const line = (): string | null => {
    const ahead = chip.ahead();

    if (ahead === null) return null;

    const box = document.createElement('div');

    render(<>{ahead.text}</>, box);
    return box.textContent;
  };
  /** The permission rows the bar shows for `harness`. */
  const modes = (harness: string): PermissionSection | undefined => (chip.chip()!.permission as readonly PermissionSection[] | undefined)?.find((one) => one.harness === harness);

  /** Picks `next` in the open chip, as the selector does. */
  const pick = (next: object): void => chip.chip()!.onChange(next);
  /** The box Send takes, as the composer gives it to `plan`. */
  const box = (text: string, command = false) => ({ from: '1', text, typed: text, attached: [], command, dictated: false, owns: 'box' as const });
  /**
   * Sends as the composer does: an operation that got no answer again, else the plan; then a restart or handoff by the chip, or the message,
   * which the server takes as `m1` unless `message` says otherwise; answers the plan and what it came to.
   */
  const send = async (text: string, message: ChoiceOutcome | { taken: string } = { taken: 'm1' }) => {
    const plan = chip.again() ?? chip.plan(box(text));

    if (plan !== null && 'error' in plan) return { plan, outcome: null };

    if (plan === null || 'error' in plan) return { plan, outcome: null };
    chip.begin(plan);

    const outcome = plan.kind === 'message' ? message : await chip.perform(plan);

    chip.settle(plan, outcome);
    return { plan, outcome };
  };

  return { chip, calls, page, followed, sentTo, show, line, modes, pick, box, send };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const lost: Answer = { failed: { status: 0, body: { error: 'The server did not answer.' }, failure: 'network' } };
/** The chip's note under the list, as text, and whether it offers Retry. */
const noteOf = (chip: { chip(): { note?: unknown } | null }): { text: string; retry: boolean } => {
  const box = document.createElement('div');

  render(<>{chip.chip()!.note}</>, box);
  return { text: box.textContent ?? '', retry: [...box.querySelectorAll('button')].some((one) => one.textContent === 'Retry') };
};

describe("a running session's model chip", () => {
  const permissions = { permissionMode: { current: 'acceptEdits', choices: ['acceptEdits', 'auto', 'bypassPermissions'], restart: false, refusal: null } };

  it("reads what runs, and a switch of only the fields a pick changed, a cleared one as null, a family that resolves to the running ID as none", () => {
    expect(chipValue(running, 'codex')).toEqual({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high' });
    expect(switchOf({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high' }, { harness: 'codex', model: { id: 'gpt-b' } })).toEqual({ model: { id: 'gpt-b' }, effort: null });
    expect(switchOf({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high' }, { harness: 'codex', model: { id: 'gpt-a' }, effort: 'high' })).toBeNull();
    expect(switchOf({ harness: 'codex', model: { id: 'gpt-b' } }, { harness: 'codex', model: { follow: 'gpt' } }, lists.lists.codex.models)).toBeNull();
  });

  it("drops a waiting model once the session runs it, by ID or by the family that resolves to it", async () => {
    const t = start(running);

    t.chip.follow();
    await flush();
    t.pick({ harness: 'codex', model: { id: 'gpt-b' }, effort: 'high' });
    expect(t.chip.chip()!.held).toBe(true);
    // Another device switched the session to it.
    t.show({ model: { ...running, model: 'gpt-b', requested: { follow: 'gpt' } } });
    expect([t.chip.chip()!.held, t.chip.ahead(), t.chip.plan(t.box('Go on'))]).toEqual([false, null, null]);
    // The family that resolves to what runs waits as nothing.
    t.pick({ harness: 'codex', model: { follow: 'gpt' }, effort: 'high' });
    expect(t.chip.chip()!.held).toBe(false);
  });

  it("keeps a pick in its own harness waiting, tinted, for the next message, with the line and Undo; sends nothing until Send; and drops it when picked back", async () => {
    const t = start(running, [], permissions);

    t.chip.follow();
    await flush();
    expect(t.chip.chip()!.harnesses.map((one) => one.id)).toEqual(['codex', 'claude']);
    t.pick({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'low' });
    expect(t.calls.filter(([path]) => !path.endsWith('/harnesses'))).toEqual([]);
    expect(t.chip.chip()).toMatchObject({ held: true, value: { harness: 'codex', model: { id: 'gpt-a' }, effort: 'low' } });
    expect(t.line()).toBe('Your next message switches this session to Low effort.');
    // A live change goes with a message only.
    expect(t.chip.ahead()!.performs).toBe(false);
    expect(t.chip.plan(t.box('Go on'))).toMatchObject({ kind: 'message', choice: { effort: 'low' }, consent: {}, text: 'Go on' });
    // A permission mode joins the same choice.
    t.modes('codex')!.pick('auto');
    expect(t.line()).toBe('Your next message switches this session to Low effort and Auto permissions.');
    expect(t.chip.plan(t.box('Go on'))).toMatchObject({ choice: { effort: 'low', permissionMode: 'auto' } });
    // Picked back to what runs, nothing waits.
    t.pick({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high' });
    t.modes('codex')!.pick('acceptEdits');
    expect([t.chip.chip()!.held, t.chip.ahead(), t.chip.plan(t.box('Go on'))]).toEqual([false, null, null]);
    t.pick({ harness: 'codex', model: { id: 'gpt-b' } });
    t.chip.ahead()!.undo();
    expect(t.chip.plan(t.box('Go on'))).toBeNull();
  });

  it('refuses a slash command while a change waits, before it goes, and keeps the change', async () => {
    const t = start(running);

    t.chip.follow();
    await flush();
    t.pick({ harness: 'codex', model: { id: 'gpt-b' } });
    expect(t.chip.plan(t.box('/compact', true))).toEqual({ error: COMMAND_WAITS });
    expect(t.chip.chip()!.held).toBe(true);
  });

  it("freezes the chip while a Send with its choice is open, through a turn and a relaunch, and when the server gives its message back shows why with Retry", async () => {
    const t = start(running);

    t.chip.follow();
    await flush();
    t.pick({ harness: 'codex', model: { id: 'gpt-b' } });

    const plan = t.chip.plan(t.box('Go on'));

    if (plan === null || 'error' in plan) throw new Error('no plan');
    t.chip.begin(plan);
    expect(t.chip.chip()!.frozen).toBe('Your change is on its way with Send.');
    expect(t.chip.busy()).toBe(true);
    // Picks wait for it, and a second Send plans nothing new.
    t.pick({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'low' });
    expect(t.chip.chip()!.value).toMatchObject({ model: { id: 'gpt-b' } });
    expect(t.chip.plan(t.box('Again'))).toEqual({ error: 'A change is still on its way.' });
    t.chip.settle(plan, { taken: 'm1' });
    t.show({ ...t.page.state.session! });
    t.page.state = { ...t.page.state, items: [{ type: 'message', id: 'm1', delivery: 'open' } as never] };
    t.chip.follow();
    expect(t.chip.chip()!.frozen).toBeDefined();
    // A turn starts and the session relaunches with the message still open: the operation stays until its message settles.
    t.show({ state: 'running', background: null, launch: 'L2' });
    t.show({ state: 'idle' });
    expect(t.chip.busy()).toBe(true);
    // The message came back: the chip says why, once; Retry and Send send it again as a new operation with the choice and the message it carried.
    expect(t.chip.unsent('m2', 'Other.')).toBeNull();
    expect(t.chip.unsent('m1', 'Codex refused it.')).toBe(plan);
    expect(t.chip.unsent('m1', 'Codex refused it.')).toBeNull();
    expect(t.chip.chip()).toMatchObject({ warning: 'Codex refused it.' });
    expect([t.chip.chip()!.frozen, t.chip.busy(), noteOf(t.chip).retry]).toEqual([undefined, false, true]);
    expect(t.chip.ahead()).toMatchObject({ performs: true, label: 'Send again' });
    expect(t.chip.again()).toMatchObject({ text: 'Go on', launch: 'L2', choice: { model: { id: 'gpt-b' } } });
    expect(t.chip.again()).not.toMatchObject({ opId: plan.opId });
    // A pick replaces it: Send plans anew from the box.
    t.pick({ harness: 'codex', model: { id: 'gpt-b' } });
    expect(t.chip.again()).toBeNull();
    expect(t.chip.plan(t.box('Go on'))).toMatchObject({ choice: { model: { id: 'gpt-b' }, effort: null } });

    t.show({ state: 'running', background: null });
    expect(t.chip.chip()).toMatchObject({ frozen: TURN_LOCK, held: false });
    expect(t.chip.ahead()).toBeNull();
    t.show({ state: 'idle' });
    expect(t.chip.plan(t.box('Go on'))).toBeNull();
    t.pick({ harness: 'codex', model: { id: 'gpt-b' } });
    t.show({ launch: 'L9' });
    expect(t.chip.plan(t.box('Go on'))).toBeNull();
  });

  it('settles a message with its choice once it leaves the queue, the change no longer waiting once the session runs it', async () => {
    const t = start(running);

    t.chip.follow();
    await flush();
    t.pick({ harness: 'codex', model: { id: 'gpt-b' } });
    await t.send('Go on');
    t.page.state = { ...t.page.state, items: [{ type: 'message', id: 'm1', delivery: 'sent' } as never] };
    t.show({ model: { ...running, model: 'gpt-b', effort: null } });
    expect([t.chip.busy(), t.chip.chip()!.frozen, t.chip.chip()!.held]).toEqual([false, undefined, false]);
  });

  it('keeps a message with its choice whose answer was lost, and sends it again as it went, not as the box or chip stand, with Retry frozen in a turn', async () => {
    const t = start(running);
    let retried = 0;

    t.chip.retrying(() => void retried++);
    t.chip.follow();
    await flush();
    t.pick({ harness: 'codex', model: { id: 'gpt-b' } });

    const first = await t.send('Go on', { lost: 'Your message was not sent. The server did not answer.' });

    expect(t.chip.chip()).toMatchObject({ frozen: 'Your last Send got no answer, so it may have gone. Send tries it again as it went, never twice.', warning: 'Your message was not sent. The server did not answer.' });
    expect(t.chip.ahead()).toMatchObject({ performs: true, label: 'Send again', empty: 'Send again' });
    expect(noteOf(t.chip).retry).toBe(true);
    // A pick waits; the box changed; Send sends the operation as it went.
    t.pick({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'low' });
    expect(t.chip.again()).toBe(first.plan);

    const again = await t.send('Something else');

    expect(again.plan).toBe(first.plan);
    expect(again.plan).toMatchObject({ text: 'Go on', choice: { model: { id: 'gpt-b' }, effort: null } });
    expect(t.chip.again()).toBeNull();

    // Lost again, then a turn starts: Retry goes with the picks.
    await t.send('Go on', { lost: 'No answer.' });
    t.show({ state: 'running', background: null });
    expect(noteOf(t.chip).retry).toBe(false);
    expect(t.chip.ahead()).toBeNull();
    expect(retried).toBe(0);
  });

  it("restarts a session for a model its harness switches only by restarting, from an empty box, one restart with the background work's consent; a message carries the choice and the consent", async () => {
    const t = start(restarting, [], { ...claudeTerminal, background: { agents: 0, shells: 1, other: 0 }, state: 'running' });

    t.show({ state: 'running' });
    t.chip.follow();
    await flush();
    t.pick({ harness: 'claude', model: { id: 'sonnet' } });
    expect(t.line()).toBe('Sending restarts this session with Sonnet 5.5. This ends its background work (1 shell).');
    expect(t.chip.ahead()).toMatchObject({ performs: true, empty: 'Restart this session', label: 'Send and restart this session' });
    expect(t.chip.plan(t.box('Go on'))).toMatchObject({ kind: 'message', choice: { model: { id: 'sonnet' } }, consent: { endsBackgroundWork: true } });
    expect((await t.send('')).outcome).toEqual({ done: true });
    expect(t.sentTo('/apply-choice')).toEqual([{ scopeGen: scope.scopeGen, opId: 'op2', sessionId: 's', launch: t.page.state.session!.launch, choice: { model: { id: 'sonnet' } }, endsBackgroundWork: true }]);
    expect(t.chip.plan(t.box(''))).toBeNull();
  });

  it('sends a restart whose answer was lost again with the same operation ID, and one refused again as a new operation with the part that still does not run', async () => {
    const t = start(restarting, [lost, { value: { applied: true } }], claudeTerminal);

    t.chip.follow();
    await flush();
    t.pick({ harness: 'claude', model: { id: 'sonnet' } });
    expect((await t.send('')).outcome).toEqual({ lost: 'The server did not answer.' });
    expect((await t.send('')).outcome).toEqual({ done: true });
    expect(t.sentTo('/apply-choice').map((one) => (one as { opId: string }).opId)).toEqual(['op1', 'op1']);

    const refused = start(restarting, [{ failed: { status: 409, body: { error: 'Claude refused the effort.' }, failure: 'refused' } }], { ...claudeTerminal, permissionMode: { current: 'acceptEdits', choices: ['acceptEdits', 'auto'], restart: true, refusal: null } });

    refused.chip.follow();
    await flush();
    refused.pick({ harness: 'claude', model: { id: 'sonnet' }, effort: 'high' });
    refused.modes('claude')!.pick('auto');
    expect((await refused.send('')).outcome).toEqual({ refused: 'Claude refused the effort.' });
    expect([refused.chip.chip()!.held, noteOf(refused.chip)]).toEqual([true, { text: 'Claude refused the effort.Retry', retry: true }]);
    // The model and mode were applied before the effort failed: Retry sends only the effort, as a new operation.
    refused.show({ launch: 'L2', model: { ...restarting, model: 'sonnet', requested: { id: 'sonnet' } }, permissionMode: { current: 'auto', choices: ['acceptEdits', 'auto'], restart: true, refusal: null } });
    expect(refused.chip.again()).toMatchObject({ kind: 'restart', launch: 'L2', choice: { effort: 'high' } });
    expect(refused.chip.again()).not.toHaveProperty('choice.model');
    expect((await refused.send('')).outcome).toEqual({ done: true });
    expect(refused.sentTo('/apply-choice').map((one) => [(one as { opId: string }).opId, (one as { choice: object }).choice])).toEqual([['op1', { model: { id: 'sonnet' }, effort: 'high', permissionMode: 'auto' }], ['op4', { effort: 'high' }]]);
    // Disabled during a turn.
    expect(noteOf(refused.chip).retry).toBe(false);
  });

  it('routes a choice by the fields it changes: a terminal Claude model and an effort alone in place, an effort where its harness restarts for it, and a permission mode the session takes only by restarting', async () => {
    const live = start(terminal, [], claudeTerminal);

    live.chip.follow();
    await flush();
    live.pick({ harness: 'claude', model: { id: 'sonnet' } });
    expect(live.line()).toBe('Your next message switches this session to Sonnet 5.5.');
    expect(live.chip.ahead()!.performs).toBe(false);
    live.pick({ harness: 'claude', model: { id: 'opus' }, effort: 'high' });
    expect(live.chip.ahead()!.performs).toBe(false);

    const effortRestarts = start({ ...restarting, switches: { ...restarting.switches!, effortRestarts: true } }, [], claudeTerminal);

    effortRestarts.chip.follow();
    await flush();
    effortRestarts.pick({ harness: 'claude', model: { id: 'opus' }, effort: 'high' });
    expect(effortRestarts.chip.ahead()!.performs).toBe(true);

    const mode = start(running, [], { permissionMode: { current: 'acceptEdits', choices: ['acceptEdits', 'bypassPermissions'], restart: false, restarts: ['bypassPermissions'], refusal: null } });

    mode.chip.follow();
    await flush();
    mode.modes('codex')!.pick('bypassPermissions');
    expect(mode.line()).toBe('Sending restarts this session with Bypass permissions.');
    // An effort that goes in place joins the one restart.
    mode.pick({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'low' });
    expect(mode.line()).toBe('Sending restarts this session with Low effort and Bypass permissions.');
    expect((await mode.send('')).outcome).toEqual({ done: true });
    expect(mode.sentTo('/apply-choice')).toMatchObject([{ choice: { effort: 'low', permissionMode: 'bypassPermissions' } }]);
  });

  it("is a plain label for an earlier session: a reply resumes it on its model where it takes one, else the session's own reason; and absent with no model", async () => {
    expect(start({ ...running, switches: null, readOnly: 'Switch it in the console.' }).chip.chip()).toMatchObject({ readOnly: 'Switch it in the console.' });

    const earlier = start(running);

    earlier.chip.follow();
    await flush();
    earlier.page.state = { ...earlier.page.state, scope: { ...scope, earlier: true } };
    expect(earlier.chip.chip()).toMatchObject({ readOnly: 'A reply resumes this session on GPT A.' });
    earlier.show({ conversation: 'read-only', reason: 'A setup session takes no reply.' });
    expect(earlier.chip.chip()).toMatchObject({ readOnly: 'A setup session takes no reply.' });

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

  it("offers a child session its own harness only, as a handoff would replace the work item's session", async () => {
    const child = start(running, [], { earlier: 'child' });

    child.chip.follow();
    await flush();
    expect(child.chip.chip()!.harnesses.map((one) => one.id)).toEqual(['codex']);
  });

  it("keeps a pick in another harness waiting until Send, which hands off with the message as its note, the preview's revision and the mode the bar shows", async () => {
    const t = start(running, [{ value: { workItemId: 1, sessionId: 's9' } }], permissions);

    t.chip.follow();
    await flush();
    // A rail press only browses: nothing waits until a pick there.
    t.chip.chip()!.onTab!('claude');
    await flush();
    expect(t.chip.chip()!.held).toBe(false);
    expect(t.chip.chip()!.harnesses[1]!.refuses).toEqual({ sonnet: 'About 900 tokens; Sonnet 5.5 takes 200.' });
    // A permission pick there is the first pick: the harness becomes the choice's, on the model it shows.
    t.modes('claude')!.pick('bypassPermissions');
    expect(t.chip.chip()!.held).toBe(true);
    expect(t.line()).toBe('Sending continues in a new Claude session, with a summary of this one.');
    expect(t.chip.ahead()).toMatchObject({ performs: true, blocked: false, empty: 'Continue in a new Claude session' });
    t.pick({ harness: 'claude', model: { id: 'opus' } });
    expect((await t.send('Finish the tests.')).outcome).toEqual({ done: true });
    expect(t.sentTo('/handoff')).toEqual([{ scopeGen: scope.scopeGen, opId: 'op1', harness: 'claude', model: 'opus', note: 'Finish the tests.', permissionMode: 'bypassPermissions', revision: 'r1' }]);
    expect(t.followed).toEqual(['current']);
  });

  it('holds a handoff until a current preview answered: before it, after one failed until the chip opens again, and for a target the newest preview refuses', async () => {
    const answers: Array<(value: Answer) => void> = [];
    const t = start(running, [], {}, lists, () => new Promise<Answer>((resolve) => answers.push(resolve)));

    t.chip.follow();
    await flush();
    t.pick({ harness: 'claude', model: { id: 'opus' } });
    expect(t.chip.ahead()).toMatchObject({ blocked: true });
    expect(t.line()).toBe('Reading what a handoff to Claude carries…');
    expect(t.chip.plan(t.box('Go'))).toEqual({ error: 'Reading what a handoff to Claude carries…' });
    answers.shift()!({ failed: { status: 0, body: { error: 'The conversation could not be read.' }, failure: 'network' } });
    await flush();
    expect(t.line()).toBe('The conversation could not be read. Open the model chip to read it again.');
    t.chip.chip()!.onOpen!();
    await flush();
    expect(answers).toHaveLength(1);

    // The conversation moved on while the first answer was on its way: only the newest preview counts.
    t.page.state = { ...t.page.state, items: [{ type: 'message', id: 'm7', delivery: 'sent' } as never] };
    t.chip.follow();
    expect(answers).toHaveLength(2);
    answers.shift()!({ value: preview });
    await flush();
    expect(t.chip.ahead()).toMatchObject({ blocked: true });
    answers.shift()!({ value: { ...preview, revision: 'r2', targets: preview.targets.filter((one) => one.model !== 'opus') } });
    await flush();
    expect(t.line()).toBe('Claude cannot take this conversation here.');
    t.pick({ harness: 'claude', model: { id: 'sonnet' } });
    expect(t.line()).toBe('About 900 tokens; Sonnet 5.5 takes 200.');
  });

  it('hands off again with the same operation ID after a lost answer, and reads the preview again after a refusal', async () => {
    const t = start(running, [lost, { value: { workItemId: 1, sessionId: 's9' } }]);

    t.chip.follow();
    await flush();
    t.chip.chip()!.onTab!('claude');
    await flush();
    t.pick({ harness: 'claude', model: { id: 'opus' } });
    expect((await t.send('Note')).outcome).toEqual({ lost: 'The server did not answer.' });
    expect(t.line()).toBe('Your last Send got no answer, so it may have gone. Send tries it again as it went, never twice.');
    expect((await t.send('Changed note')).outcome).toEqual({ done: true });
    expect(t.sentTo('/handoff').map((one) => [(one as { opId: string }).opId, (one as { note: string }).note])).toEqual([['op1', 'Note'], ['op1', 'Note']]);

    const refused = start(running, [{ failed: { status: 409, body: { error: 'The conversation changed since its preview.' }, failure: 'refused' } }]);

    refused.chip.follow();
    await flush();
    refused.chip.chip()!.onTab!('claude');
    await flush();
    refused.pick({ harness: 'claude', model: { id: 'opus' } });
    await refused.send('Note');
    expect(refused.chip.chip()!.warning).toBe('The conversation changed since its preview.');
    // The preview is read again at once, with nothing else following the page; Retry hands off with its revision as a new operation.
    await flush();
    expect(refused.sentTo('/handoff-preview')).toHaveLength(2);
    expect(refused.chip.again()).toMatchObject({ kind: 'handoff', text: 'Note', handoff: { revision: 'r1', note: 'Note' } });
  });

  it('settles a message whose delivery the page showed before its answer came, and keeps each session\'s operation with its own operation ID', async () => {
    const t = start(running);

    t.chip.follow();
    await flush();
    t.pick({ harness: 'codex', model: { id: 'gpt-b' } });

    const plan = t.chip.plan(t.box('Go on'));

    if (plan === null || 'error' in plan) throw new Error('no plan');
    // The message operation owns its ID from the plan, as SEND takes it.
    expect(plan.opId).toBe('op1');
    t.chip.begin(plan);
    // The stream shows it delivered and the turn run before the answer to SEND comes.
    t.page.state = { ...t.page.state, items: [{ type: 'message', id: 'm1', delivery: 'sent' } as never] };
    t.show({ state: 'running', background: null });
    t.show({ state: 'idle' });
    t.chip.settle(plan, { taken: 'm1' });
    expect([t.chip.busy(), t.chip.chip()!.frozen]).toEqual([false, undefined]);

    // Another session's operation does not replace this one's.
    t.pick({ harness: 'codex', model: { id: 'gpt-b' } });

    const one = t.chip.plan(t.box('First'));

    if (one === null || 'error' in one) throw new Error('no plan');
    t.chip.begin(one);
    t.chip.settle(one, { lost: 'No answer.' });
    t.show({ id: 's2' });
    t.pick({ harness: 'codex', model: { id: 'gpt-b' } });

    const two = t.chip.plan(t.box('Second'));

    if (two === null || 'error' in two) throw new Error('no plan');
    t.chip.begin(two);
    expect([one.opId, two.opId]).toEqual(['op2', 'op3']);
    t.show({ id: 's' });
    expect(t.chip.again()).toBe(one);
  });

  it('keeps a lost Send visible in a turn without replacing an ordinary Send, which then sends the box', async () => {
    const t = start(running);

    t.chip.follow();
    await flush();
    t.pick({ harness: 'codex', model: { id: 'gpt-b' } });
    await t.send('Go on', { lost: 'No answer.' });
    t.show({ state: 'running', background: null });
    expect([t.chip.again(), t.chip.busy(), t.chip.ahead(), t.chip.plan(t.box('Other'))]).toEqual([null, false, null, null]);
    expect(t.chip.chip()).toMatchObject({ frozen: TURN_LOCK, warning: 'No answer.' });
    t.show({ state: 'idle' });
    expect(t.chip.again()).toMatchObject({ text: 'Go on' });
  });

  it('shows what runs when browsing back to the session\'s own harness, so picking its model keeps a non-default effort and speed', async () => {
    const fast = { ...running, speed: 'priority' };
    const t = start(fast);

    t.chip.follow();
    await flush();
    t.chip.chip()!.onTab!('claude');
    await flush();
    t.pick({ harness: 'claude', model: { id: 'opus' } });
    expect(t.chip.chip()!.bases).toMatchObject({ codex: { harness: 'codex', model: { id: 'gpt-a' }, effort: 'high', speed: 'priority' } });

    // The picker carries the levels its base shows to the model picked there (modelPicker.test.tsx): the running model at them is no change.
    t.pick({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high', speed: 'priority' });
    expect([t.chip.chip()!.held, t.chip.ahead()]).toEqual([false, null]);
  });

  it("blocks a waiting handoff to a harness that stopped being Ready, saying why", async () => {
    const t = start(running);

    t.chip.follow();
    await flush();
    t.chip.chip()!.onTab!('claude');
    await flush();
    t.pick({ harness: 'claude', model: { id: 'opus' } });
    expect(t.chip.ahead()!.blocked).toBe(false);
    // The lists are read again as the chip opens; Claude is no longer Ready.
    const page = t.chip as unknown as { chip(): { onOpen(): void } };

    lists.statuses.claude = 'missing';
    try {
      page.chip().onOpen();
      await flush();
      expect([t.chip.ahead()!.blocked, t.line()]).toEqual([true, 'Claude is not ready.']);
    } finally {
      lists.statuses.claude = 'ready';
    }
  });

  it("presets another harness's mode to the session's where it lists it, else that harness's Settings mode, and names the other sessions a handoff stops with their background work", async () => {
    const t = start(running, [], { permissionMode: { current: 'plan', choices: ['plan'], restart: false, refusal: null } }, lists, { ...preview, stops: [{ sessionId: 's', name: 'Codex s', background: null }, { sessionId: 's4', name: 'Codex s4', background: { agents: 0, shells: 2, other: 0 } }, { sessionId: 's5', name: 'lint', background: null }] });

    t.chip.follow();
    await flush();
    t.chip.chip()!.onTab!('claude');
    await flush();
    expect(t.modes('claude')!.chosen).toBe('auto');
    t.pick({ harness: 'claude', model: { id: 'opus' } });
    expect(t.line()).toBe('Sending continues in a new Claude session, with a summary of this one. It also stops Codex s4 (2 shells), lint.');
  });

  it('on an ended session that resumes, keeps the choice for the reply; one that cannot resume takes no pick in its harness, drops one waiting there, and still hands off', async () => {
    const t = start(running, [], { ...permissions, state: 'ended' });

    t.chip.follow();
    await flush();
    t.modes('codex')!.pick('auto');
    expect(t.line()).toBe('Your reply resumes this session with Auto permissions.');
    expect(t.chip.ahead()!.performs).toBe(false);
    expect(t.chip.plan(t.box('Go on'))).toMatchObject({ kind: 'message', choice: { permissionMode: 'auto' } });

    const stuck = start(running, [], { state: 'idle' });

    stuck.chip.follow();
    await flush();
    stuck.pick({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'low' });
    stuck.show({ state: 'ended', model: { ...running, readOnly: 'The session cannot resume.' } });
    expect(stuck.chip.plan(stuck.box('Go on'))).toBeNull();
    expect(stuck.chip.chip()!.harnesses.map((one) => [one.id, one.blocked])).toEqual([['codex', 'The session cannot resume.'], ['claude', undefined]]);
    expect(stuck.modes('codex')).toBeUndefined();
    // Its own harness takes no pick, levels included.
    stuck.pick({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'low' });
    expect(stuck.chip.chip()!.held).toBe(false);
  });

  it("shows the session's harness mark when its harness list failed, reading it again at the next follow, or leaves that harness out", async () => {
    const registered = [{ id: 'codex', label: 'Codex', icon: 'M1 1' }];
    const page = { state: { ...NOTHING, key: 'pk', connected: true, scope, session: session({ harness: 'codex', model: running }) } as Shown };
    const answers: Answer[] = [{ failed: { status: 0, body: { error: 'The server did not answer.' } } }, { value: { ...lists, harnesses: [lists.harnesses[1]!], lists: { claude: lists.lists.claude } } }];
    let reads = 0;
    const chip = modelChip(
      new Store(),
      { callRoute: (async () => (reads++, answers.shift()!)) as never, callRetrying: (async () => ({ value: {} })) as never, newOp: () => 'op' },
      { scope: () => page.state.scope, session: () => page.state.session, items: () => page.state.items },
      { key: () => keyOf(page.state.key), connected: () => page.state.connected },
      { choice: () => 0, latest: () => true, wanted: () => 1, followCurrent: () => undefined },
      String,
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
