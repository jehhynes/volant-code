import { describe, expect, it } from 'vitest';
import type { ShownModel } from '@volant/shared/models';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { Store } from '../../shell/store.js';
import type { Shown } from '../../test/pageFixtures.js';
import { NOTHING, scope, session } from '../../test/pageFixtures.js';
import { keyOf } from '../../test/pageKeys.js';
import { chipValue, modelChip, switchOf } from '../modelChip.js';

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
function start(view: NonNullable<SessionView['model']>, answers: Answer[] = [], patch: Partial<SessionView> = {}, typed = '') {
  const page = { state: { ...NOTHING, key: 'pk', connected: true, scope, session: session({ harness: 'codex', model: view, ...patch }) } as Shown };
  const calls: Array<[string, unknown]> = [];
  const reply = { typed, sent: 0 };
  const followed: string[] = [];
  const answer = async (route: { path: string }, input: unknown): Promise<Answer> => {
    calls.push([route.path, input]);
    return route.path.endsWith('/harnesses') ? { value: lists } : route.path.endsWith('/handoff-preview') ? { value: preview } : (answers.shift() ?? { value: { switched: 'pending' } });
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
  it("reads what runs, with a switch that waits over it, and sends only the fields a pick changed, a cleared one as the model's own", () => {
    expect(chipValue(running, 'codex')).toEqual({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high' });
    expect(chipValue({ ...running, pending: { model: { follow: 'gpt' }, effort: null } }, 'codex')).toEqual({ harness: 'codex', model: { follow: 'gpt' } });
    expect(chipValue({ ...running, model: null, requested: null }, 'codex')).toMatchObject({ model: 'default' });
    expect(switchOf({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high' }, { harness: 'codex', model: { id: 'gpt-a' }, effort: 'high' })).toBeNull();
    expect(switchOf({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high' }, { harness: 'codex', model: { follow: 'gpt' }, speed: 'priority' })).toEqual({ model: { follow: 'gpt' }, effort: null, speed: 'priority' });
  });

  it("reads the lists once per page key, offers the session's harness first and every other one, and sends a pick in its own harness at once", async () => {
    const { chip, calls, sentTo } = start(running);

    chip.follow();
    chip.follow();
    await flush();
    expect(calls.filter(([path]) => path.endsWith('/harnesses'))).toHaveLength(1);
    expect(chip.chip()).toMatchObject({ variant: 'chip', inherited: null, value: { model: { id: 'gpt-a' }, effort: 'high' } });
    expect(chip.chip()!.harnesses.map((one) => one.id)).toEqual(['codex', 'claude']);
    expect(chip.chip()!.confirm!({ choice: { harness: 'codex', model: { id: 'gpt-a' }, effort: 'low' } })).toBeNull();
    chip.chip()!.onChange({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'low' });
    // While the request is on its way, another pick is not sent.
    chip.chip()!.onChange({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high', speed: 'priority' });
    await flush();
    expect(sentTo('/switch-model')).toEqual([{ scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L', to: { effort: 'low' } }]);
  });

  it('shows a switch that waits with the running model before the arrow and Undo, and a refusal with Retry, which sends it again', async () => {
    const waiting = start({ ...running, pending: { model: { id: 'gpt-b' } } });

    waiting.chip.follow();
    await flush();
    expect(waiting.chip.chip()).toMatchObject({ before: 'GPT A' });
    expect(waiting.chip.chip()!.note).not.toBeNull();

    const refused = start(running, [{ failed: { status: 409, body: { error: 'GPT A takes no effort max.' } } }]);

    refused.chip.chip()!.onChange({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'max' });
    await flush();
    expect(refused.chip.chip()).toMatchObject({ warning: 'GPT A takes no effort max.' });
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

  it("asks before handing off to another harness, the reply's text going as its note, disables the models the conversation does not fit, then shows the new session", async () => {
    const { chip, sentTo, reply, followed } = start(running, [{ value: { workItemId: 1, sessionId: 's9' } }], {}, 'Finish the tests.');

    chip.follow();
    await flush();
    chip.chip()!.onTab!('claude');
    await flush();
    expect(sentTo('/handoff-preview')).toEqual([{ scopeGen: 3 }]);
    expect(chip.chip()!.harnesses[1]!.refuses).toEqual({ sonnet: 'About 900 tokens; Sonnet 5.5 takes 200.' });
    expect(chip.chip()!.confirm!({ choice: { harness: 'claude', model: { id: 'opus' } } })).toEqual({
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

  it("stops and resumes a terminal session for a model or effort, saying so first, with the turn it interrupts or the background work it ends", async () => {
    const claudeTerminal = { harness: 'claude', modes: { active: ['terminal' as const], switchTo: 'structured' as const, switchRefusal: null } };
    const quiet = start(terminal, [{ value: { switched: 'confirmed' } }], claudeTerminal);

    quiet.chip.follow();
    await flush();
    const asks = (one: ReturnType<typeof start>, choice: object) => one.chip.chip()!.confirm!({ choice: { harness: 'claude', ...choice } })?.text;

    expect(asks(quiet, { model: { id: 'sonnet' } })).toBe('This stops this session and resumes it in the terminal with Sonnet 5.5. Continue?');
    expect(asks(quiet, { model: { id: 'opus' }, effort: 'high' })).toBe('This stops this session and resumes it in the terminal with High effort. Continue?');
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

    const background = start(terminal, [], { ...claudeTerminal, state: 'running', background: { agents: 0, shells: 1, other: 0 } });

    background.chip.follow();
    await flush();
    expect(asks(background, { model: { id: 'sonnet' } })).toBe('This ends its background work (1 shell), stops this session and resumes it in the terminal with Sonnet 5.5. Continue?');
  });

  it('switches Runs as after asking, with the consent the question named, and disables it with the refusal the session gives', async () => {
    expect(start(running).chip.chip()!.runsAs).toBeUndefined();

    const structured = { harness: 'claude', modes: { active: ['structured' as const], switchTo: 'terminal' as const, switchRefusal: null }, background: { agents: 2, shells: 0, other: 0 }, state: 'running' as const };
    const { chip, sentTo } = start(terminal, [{ failed: { status: 409, body: { error: 'Claude waits on a request; answer it first.' } } }], structured);

    chip.follow();
    await flush();
    // Claude starts its sessions in the terminal, so a structured one runs away from its default.
    expect(chip.chip()!.runsAs).toMatchObject({ mode: 'structured', default: 'terminal', refusal: null });
    expect(chip.chip()!.confirm!({ mode: 'terminal' })).toEqual({ text: 'This ends its background work (2 agents), stops this session and resumes it in the terminal. Continue?', go: 'Stop and resume' });
    chip.chip()!.runsAs!.set('terminal');
    expect(chip.chip()!.runsAs!.refusal).toBe('Switching…');
    await flush();
    expect(sentTo('/switch-mode')).toEqual([{ scopeGen: 3, opId: 'op', sessionId: 's', to: 'terminal', endsBackgroundWork: true }]);
    expect(chip.chip()!.warning).toBe('Claude waits on a request; answer it first.');

    const refused = start(running, [], { modes: { active: ['structured'], switchTo: 'terminal', switchRefusal: 'The session is starting.' } });

    expect(refused.chip.chip()!.runsAs).toMatchObject({ mode: 'structured', refusal: 'The session is starting.' });
  });
});
