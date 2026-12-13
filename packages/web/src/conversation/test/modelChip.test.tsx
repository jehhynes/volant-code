import { render } from 'preact';
import { describe, expect, it } from 'vitest';
import type { ShownModel } from '@volant/shared/models';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { Store } from '../../shell/store.js';
import type { Shown } from '../../test/pageFixtures.js';
import { NOTHING, scope, session } from '../../test/pageFixtures.js';
import { keyOf } from '../../test/pageKeys.js';
import { chipValue, EARLIER_READ_ONLY, modelChip, switchOf } from '../modelChip.js';

const listed = (id: string, label: string, patch: Partial<ShownModel> = {}): ShownModel => ({ harness: 'codex', id, label, coding: null, efforts: ['low', 'high'], speeds: ['standard', 'priority'], speedLabels: { priority: 'Fast' }, isDefault: false, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest', ...patch });
const lists = { harnesses: [{ id: 'codex', label: 'Codex', icon: 'M0 0' }], lists: { codex: { providers: [], models: [listed('gpt-b', 'GPT B', { family: 'gpt' }), listed('gpt-a', 'GPT A')] } }, defaultHarness: 'codex', models: {}, modelChoices: {}, modes: {} };
const running: NonNullable<SessionView['model']> = { model: 'gpt-a', effort: 'high', speed: null, requested: { id: 'gpt-a' }, switches: { model: true, effort: true, speed: true }, readOnly: null, pending: null };

/** The chip over a Codex session the page shows, whose switches the test answers with `answers` in turn. */
function start(view: NonNullable<SessionView['model']>, answers: Array<{ value: unknown } | { failed: { status: number; body: Record<string, unknown> } }> = [], patch: Partial<SessionView> = {}) {
  const page = { state: { ...NOTHING, key: 'pk', connected: true, scope, session: session({ harness: 'codex', model: view, ...patch }) } as Shown };
  const calls: Array<[string, unknown]> = [];
  const chip = modelChip(
    new Store(),
    {
      callRoute: (async (route: { path: string }, input: unknown) => {
        calls.push([route.path, input]);
        return route.path.endsWith('/harnesses') ? { value: lists } : (answers.shift() ?? { value: { switched: 'pending' } });
      }) as never,
      newOp: () => 'op',
    },
    { scope: () => page.state.scope, session: () => page.state.session },
    { key: () => keyOf(page.state.key), connected: () => page.state.connected },
  );

  return { chip, calls, page };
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

  it('reads the lists once per page key, and sends a pick for the launch the page shows', async () => {
    const { chip, calls } = start(running);

    chip.follow();
    chip.follow();
    await flush();
    expect(calls.filter(([path]) => path.endsWith('/harnesses'))).toHaveLength(1);
    expect(chip.chip()).toMatchObject({ scope: 'codex', variant: 'chip', speeds: true, value: { model: { id: 'gpt-a' }, effort: 'high' } });
    chip.chip()!.onChange({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'low' });
    // While the request is on its way, another pick is not sent.
    chip.chip()!.onChange({ harness: 'codex', model: { id: 'gpt-a' }, effort: 'high', speed: 'priority' });
    await flush();
    expect(calls.filter(([path]) => path.endsWith('/switch-model')).map(([, input]) => input)).toEqual([{ scopeGen: 3, opId: 'op', sessionId: 's', launch: 'L', to: { effort: 'low' } }]);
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

  it('is read-only with its reason for a session its harness switches nothing of here, and absent for one with no model', () => {
    expect(start({ ...running, switches: null, readOnly: 'Switch it in the console.' }).chip.chip()).toMatchObject({ readOnly: 'Switch it in the console.' });

    const earlier = start(running);

    earlier.page.state = { ...earlier.page.state, scope: { ...scope, earlier: true } };
    expect(earlier.chip.chip()).toMatchObject({ readOnly: EARLIER_READ_ONLY });

    const none = start(running);

    none.page.state = { ...none.page.state, session: session() };
    expect(none.chip.chip()).toBeNull();
  });

  it('offers Runs as only for a harness whose modes switch, and switches the mode, offering to end background work when that refuses it', async () => {
    expect(start(running).chip.chip()!.runsAs).toBeUndefined();

    const structured = { modes: { active: ['structured' as const], switchTo: 'terminal' as const, switchRefusal: null } };
    const { chip, calls } = start(running, [{ failed: { status: 409, body: { error: 'One background shell runs.', code: 'background-work' } } }, { value: { switched: true } }], structured);
    const switches = () => calls.filter(([path]) => path.endsWith('/switch-mode')).map(([, input]) => input);

    expect(chip.chip()!.runsAs).toMatchObject({ mode: 'structured', refusal: null, note: null });
    chip.chip()!.runsAs!.set('terminal');
    expect(chip.chip()!.runsAs!.refusal).toBe('Switching…');
    await flush();
    expect(switches()).toEqual([{ scopeGen: 3, opId: 'op', sessionId: 's', to: 'terminal' }]);
    expect(chip.chip()!.runsAs!.note).not.toBeNull();

    const note = document.createElement('div');

    render(<>{chip.chip()!.runsAs!.note}</>, note);
    expect(note.textContent).toContain('One background shell runs.');
    note.querySelector<HTMLButtonElement>('[data-action="switch-terminal-ending-work"]')!.click();
    await flush();
    expect(switches().at(-1)).toEqual({ scopeGen: 3, opId: 'op', sessionId: 's', to: 'terminal', endsBackgroundWork: true });
    expect(chip.chip()!.runsAs!.note).toBeNull();
  });

  it("shows Runs as disabled with the session's refusal, and on a terminal session's read-only chip", () => {
    const refused = start(running, [], { modes: { active: ['structured'], switchTo: 'terminal', switchRefusal: 'A turn runs.' } });

    expect(refused.chip.chip()!.runsAs).toMatchObject({ mode: 'structured', refusal: 'A turn runs.' });

    const terminal = start({ ...running, switches: null, readOnly: 'Claude Code switches its model only with /model.' }, [], { modes: { active: ['terminal'], switchTo: 'structured', switchRefusal: null } });

    expect(terminal.chip.chip()).toMatchObject({ readOnly: 'Claude Code switches its model only with /model.', runsAs: { mode: 'terminal', refusal: null } });
  });
});
