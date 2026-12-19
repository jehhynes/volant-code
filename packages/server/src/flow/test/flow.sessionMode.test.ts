import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../flow.js';
import { Rig, issue, settings } from './flowRig.js';
import { legacyPrompt } from '../../test/legacyPrompt.js';

type Start = Extract<FlowAction, { type: 'start-session' }>;

/** The one start among `actions`. */
function startOf(actions: FlowAction[]): Start {
  const starts = actions.filter((action): action is Start => action.type === 'start-session');

  expect(starts).toHaveLength(1);
  return starts[0]!;
}

/** A rig whose Claude switches modes, with `mode` as its setting for new sessions. */
function switching(mode: 'terminal' | 'structured'): Rig {
  return new Rig({ modes: { claude: { run: 'switch' } }, settings: settings({ harnesses: { claude: { mode } } }) });
}

/** An ad-hoc task in `harness` waiting for Start, with `mode` kept for its next session; returns its work item. */
function waiting(h: Rig, harness: string, mode: 'terminal' | 'structured' | null): number {
  legacyPrompt(h.store.work, { prompt: 'Write hello.txt', repoRoot: 'D:/scratch', harness }, h.now);
  h.store.work.updateWorkItem(1, { mode });
  return 1;
}

describe("a new session's mode", () => {
  it("is the harness's one mode, and structured for a harness that runs both together", () => {
    const h = new Rig();

    expect(startOf(h.act({ type: 'start', workItemId: waiting(h, 'claude', null) })).mode).toBe('terminal');

    const codex = new Rig();

    expect(startOf(codex.act({ type: 'start', workItemId: waiting(codex, 'codex', null) })).mode).toBe('structured');
  });

  it("is the setting's for a harness that switches modes, unless a mode was kept for the session, which its start clears", () => {
    const h = switching('structured');

    expect(startOf(h.act({ type: 'start', workItemId: waiting(h, 'claude', null) })).mode).toBe('structured');

    const kept = switching('structured');
    const item = waiting(kept, 'claude', 'terminal');

    expect(startOf(kept.act({ type: 'start', workItemId: item })).mode).toBe('terminal');
    expect(kept.item(item).mode).toBeNull();
  });

  it('is cleared and ignored for a harness that does not switch modes', () => {
    const h = new Rig({ modes: { claude: { run: 'only', mode: 'terminal' } } });
    const item = waiting(h, 'claude', 'structured');

    expect(startOf(h.act({ type: 'start', workItemId: item })).mode).toBe('terminal');
    expect(h.item(item).mode).toBeNull();
  });

  it("is kept through a setup session, which starts in the setting's mode, for the task session after it", () => {
    const h = switching('terminal');
    const [triage] = h.poll(issue('15619'));

    h.store.work.updateWorkItem(1, { mode: 'structured' });

    const setup = startOf(h.triaged(triage, 'dev:develop'));

    expect(setup).toMatchObject({ kind: 'setup', mode: 'terminal' });
    expect(h.item(1).mode).toBe('structured');

    const setupId = h.started(setup);

    h.report(setupId, { kind: 'worktree', path: 'D:/git/widgets-wt/15619', branch: '15619-fix' });
    h.report(setupId, { kind: 'done' });

    const task = startOf(h.act({ type: 'state-observed', sessionId: setupId, state: 'idle', detail: null }));

    expect(task).toMatchObject({ kind: 'task', mode: 'structured' });
    expect(h.item(1).mode).toBeNull();
  });
});
