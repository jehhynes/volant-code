import { render } from 'preact';
import { describe, expect, it } from 'vitest';
import type { ShownModel } from '@volant/shared/models';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import type { PermissionSection } from '../../models/modelPicker.js';
import { Store } from '../../shell/store.js';
import type { Shown } from '../../test/pageFixtures.js';
import { NOTHING, scope, session } from '../../test/pageFixtures.js';
import { keyOf } from '../../test/pageKeys.js';
import { chipValue, modelChip, NOT_BACK, switchOf, TURN_LOCK } from '../modelChip.js';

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
const running: NonNullable<SessionView['model']> = { model: 'gpt-a', effort: 'high', speed: null, requested: { id: 'gpt-a' }, switches: { model: true, effort: true, speed: true }, readOnly: null, pending: null };
const terminal: NonNullable<SessionView['model']> = { model: 'opus', effort: null, speed: null, requested: { id: 'opus' }, switches: { model: true, effort: true, speed: false, restarts: true }, readOnly: null, pending: null };
const preview = { messages: 4, tokens: 900, targets: [{ id: 'claude opus', harness: 'claude', harnessLabel: 'Claude', model: 'opus', modelLabel: 'Opus 5.5', fits: true, text: 'fits' }, { id: 'claude sonnet', harness: 'claude', harnessLabel: 'Claude', model: 'sonnet', modelLabel: 'Sonnet 5.5', fits: false, text: 'About 900 tokens; Sonnet 5.5 takes 200.' }], chosen: 'claude opus', permissionModes: { claude: 'acceptEdits' } };
const claudeTerminal = { harness: 'claude', modes: { active: ['terminal' as const] } };

type Answer = { value: unknown } | { failed: { status: number; body: Record<string, unknown>; failure?: string } };

/** The chip over a session the page shows, whose requests the test answers with `answers` in turn; a restart's wait fires only when the test says. */
function start(view: NonNullable<SessionView['model']>, answers: Answer[] = [], patch: Partial<SessionView> = {}, harnessLists: typeof lists = lists, previewed: object = preview) {
  const page = { state: { ...NOTHING, key: 'pk', connected: true, scope, session: session({ harness: 'codex', model: view, ...patch }) } as Shown };
  const calls: Array<[string, unknown]> = [];
  const followed: string[] = [];
  const timers: Array<() => void> = [];
  const answer = async (route: { path: string }, input: unknown): Promise<Answer> => {
    calls.push([route.path, input]);
    return route.path.endsWith('/harnesses') ? { value: harnessLists } : route.path.endsWith('/handoff-preview') ? { value: previewed } : (answers.shift() ?? { value: { switched: 'pending' } });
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
    () => [],
    { setTimeout: (run) => timers.push(run), clearTimeout: () => {} },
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

  return { chip, calls, page, followed, sentTo, show, line, modes, timers };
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
    const { chip, calls, sentTo, line } = start(running);

    chip.follow();
    chip.follow();
    await flush();
    expect(calls.filter(([path]) => path.endsWith('/harnesses'))).toHaveLength(1);
    expect(chip.chip()).toMatchObject({ variant: 'chip', base: null, held: false, value: { model: { id: 'gpt-a' }, effort: 'high' } });
    expect(chip.chip()!.harnesses.map((one) => one.id)).toEqual(['codex', 'claude']);
    chip.chip()!.onChange({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'low' });
    // While the request is on its way, the list shows the pick in place, with no line above it, and another pick is not sent.
    expect(chip.chip()).toMatchObject({ switching: { harness: 'codex', model: { id: 'gpt-a' }, effort: 'low' }, note: null });
    chip.chip()!.onChange({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high', speed: 'priority' });
    await flush();
    expect(chip.chip()!.switching).toBeUndefined();
    expect(sentTo('/switch-model')).toEqual([{ scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L', to: { effort: 'low' } }]);
    expect(line()).toBeNull();
  });

  it('shows a switch its harness keeps for the next message tinted, with the line above the box and its Undo, takes no pick while a turn runs, and shows a refusal with Retry', async () => {
    const waiting = start({ ...running, pending: { model: { id: 'gpt-b' } } });

    waiting.chip.follow();
    await flush();
    expect(waiting.chip.chip()).toMatchObject({ held: true, value: { model: { id: 'gpt-b' } } });
    expect(waiting.chip.chip()).not.toHaveProperty('readOnly');
    expect(waiting.line()).toBe('Sending switches this session to GPT B · High.');
    // Send sends the message as before: the harness takes the switch with it.
    expect(waiting.chip.ahead()).toMatchObject({ performs: false, label: null });
    waiting.chip.ahead()!.undo();
    await flush();
    expect(waiting.sentTo('/switch-model')).toEqual([{ scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L', to: null }]);

    // A turn running, or waiting on the operator mid-turn, locks the chip; background work alone after a turn does not.
    for (const [patch, locked] of [[{ state: 'running', background: null }, true], [{ state: 'waiting' }, true], [{ state: 'running', background: { agents: 1, shells: 0, other: 0 } }, false]] as const) {
      const turn = start(running, [], patch as Partial<SessionView>);

      turn.chip.follow();
      await flush();
      expect(turn.chip.chip()?.frozen === TURN_LOCK && turn.chip.chip()?.readOnly === undefined).toBe(locked);
    }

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

  it("holds a pick in another harness tinted until Send, which hands off with the message as its note in the mode the bar shows, then shows the new session", async () => {
    const { chip, sentTo, followed, line, modes } = start(running, [{ value: { workItemId: 1, sessionId: 's9' } }], { permissionMode: { current: 'acceptEdits', choices: ['acceptEdits', 'auto', 'bypassPermissions'], restart: false, refusal: null } });

    chip.follow();
    await flush();
    chip.chip()!.onTab!('claude');
    await flush();
    expect(sentTo('/handoff-preview')).toEqual([{ scopeGen: 3 }]);
    expect(chip.chip()!.harnesses[1]!.refuses).toEqual({ sonnet: 'About 900 tokens; Sonnet 5.5 takes 200.' });
    // The bar shows Claude's modes for Claude, carrying the session's Accept edits, which every harness lists under one ID.
    expect([modes('claude')?.choices.map((one) => one.value), modes('claude')?.chosen]).toEqual([['acceptEdits', 'auto', 'bypassPermissions'], 'acceptEdits']);
    chip.chip()!.onChange({ harness: 'claude', model: { id: 'opus' }, effort: 'high' });
    expect(sentTo('/handoff')).toEqual([]);
    expect(chip.chip()).toMatchObject({ held: true, value: { harness: 'claude', model: { id: 'opus' }, effort: 'high' } });
    expect(line()).toBe('Sending continues in a new Claude session, with a summary of this one.');
    expect(chip.ahead()).toMatchObject({ performs: true, label: 'Send in a new Claude session', empty: 'Continue in a new Claude session' });
    modes('claude')!.pick('bypassPermissions');
    expect(chip.chip()!.permission).toEqual(expect.arrayContaining([expect.objectContaining({ harness: 'claude', chosen: 'bypassPermissions', bypass: 'Bypass permissions' })]));

    expect(await chip.sendHeld('Finish the tests.')).toEqual({ handedOff: true });
    expect(sentTo('/handoff')).toEqual([{ scopeGen: 3, opId: 'op', harness: 'claude', model: 'opus', note: 'Finish the tests.', effort: 'high', permissionMode: 'bypassPermissions' }]);
    expect(followed).toEqual(['current']);
    expect([chip.chip()!.held, line()]).toEqual([false, null]);
  });

  it("presets another harness's mode to the one a handoff starts in there, else its Settings default, and hands off with an empty box", async () => {
    const claude = { providers: [], models: [listed('claude', 'opus', 'Opus 5.5', { defaultEffort: 'low' }), listed('claude', 'sonnet', 'Sonnet 5.5', { speeds: [] })] };
    const { chip, sentTo, modes } = start({ ...running, effort: 'xhigh' }, [{ value: { workItemId: 1, sessionId: 's9' } }, { value: { workItemId: 1, sessionId: 's10' } }], { permissionMode: { current: 'dontAsk', choices: ['acceptEdits', 'auto', 'bypassPermissions'], restart: false, refusal: null } }, { ...lists, lists: { ...lists.lists, claude } });

    chip.follow();
    await flush();
    // Before the preview: Claude's Settings default, as no harness lists the session's retired Do not ask.
    expect(modes('claude')?.chosen).toBe('auto');
    chip.chip()!.onTab!('claude');
    await flush();
    expect(modes('claude')?.chosen).toBe('acceptEdits');
    // The running effort, which Opus does not take, falls to its listed one; it takes two speeds, so the standard one shows.
    chip.chip()!.onChange({ harness: 'claude', model: { id: 'opus' } });
    expect(await chip.sendHeld('')).toEqual({ handedOff: true });
    // A model that lists no default effort and takes one speed runs at neither.
    chip.chip()!.onChange({ harness: 'claude', model: { id: 'sonnet' }, speed: 'priority' });
    await chip.sendHeld('');
    expect(sentTo('/handoff')).toEqual([
      { scopeGen: 3, opId: 'op', harness: 'claude', model: 'opus', note: null, effort: 'low', speed: 'standard', permissionMode: 'acceptEdits' },
      { scopeGen: 3, opId: 'op', harness: 'claude', model: 'sonnet', note: null, permissionMode: 'acceptEdits' },
    ]);
  });

  it('drops a held choice on Undo, on a pick back on what runs, on another work item, on another session and once a turn starts', async () => {
    const one = start(running, [], { state: 'idle' });

    one.chip.follow();
    await flush();
    const holdClaude = () => one.chip.chip()!.onChange({ harness: 'claude', model: { id: 'opus' } });

    holdClaude();
    one.chip.ahead()!.undo();
    expect(one.chip.chip()!.held).toBe(false);
    holdClaude();
    one.chip.chip()!.onChange({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high' });
    expect(one.chip.chip()!.held).toBe(false);
    holdClaude();
    one.chip.reset();
    expect(one.chip.chip()!.held).toBe(false);
    holdClaude();
    one.show({ id: 's2' });
    one.show({ id: 's' });
    expect(one.chip.chip()!.held).toBe(false);
    holdClaude();
    one.show({ state: 'running' });
    expect([one.chip.chip()!.held, one.chip.chip()!.frozen, one.line()]).toEqual([false, TURN_LOCK, null]);
    one.show({ state: 'idle' });
    expect(one.chip.chip()!.held).toBe(false);
    expect(one.sentTo('/switch-model')).toEqual([]);
  });

  it('drops a held model whole when the model that runs is picked back, carrying none of the held effort to the session', async () => {
    const back = start(terminal, [], claudeTerminal);

    back.chip.follow();
    await flush();
    back.chip.chip()!.onChange({ harness: 'claude', model: { id: 'sonnet' }, effort: 'high' });
    expect(back.line()).toBe('Sending restarts this session with Sonnet 5.5 at High effort.');
    // The picker carries the held pick's effort onto the row picked back.
    back.chip.chip()!.onChange({ harness: 'claude', model: { id: 'opus' }, effort: 'high' });
    expect([back.chip.chip()!.held, back.line()]).toEqual([false, null]);
    expect(back.sentTo('/switch-model')).toEqual([]);
  });

  it("holds a model whose switch restarts a terminal session until Send, which restarts it with the background work's consent and answers the session running again; an effort alone switches in place", async () => {
    const quiet = start(terminal, [{ value: { switched: 'confirmed' } }], claudeTerminal);

    quiet.chip.follow();
    await flush();
    quiet.chip.chip()!.onChange({ harness: 'claude', model: { id: 'sonnet' }, effort: 'high' });
    expect(quiet.sentTo('/switch-model')).toEqual([]);
    expect(quiet.line()).toBe('Sending restarts this session with Sonnet 5.5 at High effort.');
    expect(quiet.chip.ahead()).toMatchObject({ label: 'Send and restart this session', empty: 'Restart this session' });

    const sent = quiet.chip.sendHeld('Go on.');

    await flush();
    expect(quiet.sentTo('/switch-model')).toEqual([{ scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L', to: { model: { id: 'sonnet' }, effort: 'high' } }]);
    // It answers once the page shows the session running again on its new launch.
    quiet.show({ launch: 'L2', state: 'starting' });
    quiet.show({ state: 'idle' });
    expect(await sent).toEqual({ restarted: expect.objectContaining({ launch: 'L2' }) });
    expect(quiet.chip.chip()!.held).toBe(false);

    // An effort alone switches in place, at once, with no consent.
    quiet.chip.chip()!.onChange({ harness: 'claude', model: { id: 'opus' }, effort: 'high' });
    await flush();
    expect(quiet.sentTo('/switch-model').at(-1)).toEqual({ scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L2', to: { effort: 'high' } });

    const background = start(terminal, [{ value: { switched: 'confirmed' } }], { ...claudeTerminal, state: 'running', background: { agents: 0, shells: 1, other: 0 } });

    background.chip.follow();
    await flush();
    background.chip.chip()!.onChange({ harness: 'claude', model: { id: 'sonnet' } });
    expect(background.line()).toBe('Sending restarts this session with Sonnet 5.5. This ends its background work (1 shell).');

    const late = background.chip.sendHeld('');

    await flush();
    expect(background.sentTo('/switch-model')).toEqual([{ scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L', to: { model: { id: 'sonnet' } }, endsBackgroundWork: true }]);
    // The session does not run again in time: the message stays for the operator to send.
    background.timers.shift()!();
    expect(await late).toEqual({ error: NOT_BACK });
  });

  it('holds an effort alone where its harness restarts for an effort too', async () => {
    const restarting = { ...terminal, switches: { model: true, effort: true, speed: false, restarts: true as const, effortRestarts: true as const } };
    const idle = start(restarting, [{ value: { switched: 'confirmed' } }], claudeTerminal);

    idle.chip.follow();
    await flush();
    idle.chip.chip()!.onChange({ harness: 'claude', model: { id: 'opus' }, effort: 'high' });
    expect(idle.line()).toBe('Sending restarts this session with High effort.');
    void idle.chip.sendHeld('');
    await flush();
    expect(idle.sentTo('/switch-model')).toEqual([{ scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L', to: { effort: 'high' } }]);
  });

  it('holds a permission mode a terminal session takes only by restarting until Send, and changes one a structured session takes live at once', async () => {
    const view = (restart: boolean) => ({ permissionMode: { current: 'auto', choices: ['acceptEdits', 'auto', 'bypassPermissions'], restart, refusal: null } });
    const held = start(terminal, [{ value: { switched: true } }], { ...claudeTerminal, ...view(true) });

    held.chip.follow();
    await flush();
    held.modes('claude')!.pick('bypassPermissions');
    expect(held.sentTo('/switch-permissions')).toEqual([]);
    expect([held.modes('claude')?.chosen, held.chip.chip()!.held, held.line()]).toEqual(['bypassPermissions', true, 'Sending restarts this session with Bypass permissions.']);
    // A model held with it restarts first, then the mode.
    held.chip.chip()!.onChange({ harness: 'claude', model: { id: 'sonnet' } });
    expect(held.line()).toBe('Sending restarts this session with Sonnet 5.5 and Bypass permissions.');

    const sent = held.chip.sendHeld('');

    await flush();
    held.show({ launch: 'L2' });
    await flush();
    held.show({ launch: 'L3' });
    expect(await sent).toMatchObject({ restarted: { launch: 'L3' } });
    expect(held.calls.filter(([path]) => /switch-(model|permissions)$/.test(path))).toEqual([
      [expect.stringMatching(/switch-model$/), { scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L', to: { model: { id: 'sonnet' } } }],
      [expect.stringMatching(/switch-permissions$/), { scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L2', mode: 'bypassPermissions', restart: true }],
    ]);

    const live = start(terminal, [{ value: { switched: true } }], { harness: 'claude', modes: { active: ['structured'] }, ...view(false) });

    live.chip.follow();
    await flush();
    live.modes('claude')!.pick('acceptEdits');
    await flush();
    expect(live.sentTo('/switch-permissions')).toEqual([{ scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L', mode: 'acceptEdits' }]);
    expect([live.chip.chip()!.held, live.line()]).toEqual([false, null]);

    // A structured session that takes only Bypass permissions by restarting holds that one for Send.
    const some = start(terminal, [{ value: { switched: true } }], { harness: 'claude', modes: { active: ['structured'] }, permissionMode: { ...view(false).permissionMode, restarts: ['bypassPermissions'] } });

    some.chip.follow();
    await flush();
    some.modes('claude')!.pick('bypassPermissions');
    expect(some.sentTo('/switch-permissions')).toEqual([]);
    expect(some.line()).toBe('Sending restarts this session with Bypass permissions.');
    // The mode that runs, picked back, drops the held one and sends nothing.
    some.modes('claude')!.pick(view(false).permissionMode!.current!);
    expect([some.chip.chip()!.held, some.line(), some.sentTo('/switch-permissions')]).toEqual([false, null, []]);
  });

  it("works on an ended session without Resume: a pick in its harness is sent at once, and another harness's waits for Send, stopping nothing", async () => {
    const ended = start({ ...terminal, switches: { model: true, effort: true, speed: false } }, [{ value: { switched: 'confirmed' } }], { harness: 'claude', state: 'ended', conversation: 'read-only', modes: { active: ['terminal' as const] } });

    ended.chip.follow();
    await flush();
    expect(ended.chip.chip()!.readOnly).toBeUndefined();
    ended.chip.chip()!.onChange({ harness: 'claude', model: { id: 'sonnet' } });
    await flush();
    expect(ended.sentTo('/switch-model')).toEqual([{ scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L', to: { model: { id: 'sonnet' } } }]);
    ended.chip.chip()!.onChange({ harness: 'codex', model: { id: 'gpt-a' } });
    expect(ended.line()).toBe('Sending continues in a new Codex session, with a summary of this one.');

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
