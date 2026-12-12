import { describe, expect, it } from 'vitest';
import type { FlowAction } from '../../flow/flow.js';
import { Rig, issue, settings } from '../../flow/test/flowRig.js';
import { harnessSettings } from '../../../../domain/src/harnesses/test/harnesses.js';
import { harnessDefects, harnessPorts } from '../harnessPorts.js';
import type { HarnessPortsDeps } from '../harnessPorts.js';

/** The resume launch of `sessionId` as the ports of its harness give it, read from the rig's store and settings. */
function resumed(h: Rig, sessionId: string) {
  const session = h.store.sessions.session(sessionId)!;
  // resumeLaunch reads only the store, the config, the harnesses' settings and the report contract.
  const deps = {
    store: h.store,
    config: () => ({ settings: h.settings, playbooks: h.playbooks }),
    harnesses: { get: (id: string) => ({ settings: harnessSettings(id) }) },
    reports: { sessionContract: () => 'contract' },
  } as unknown as HarnessPortsDeps;

  return harnessPorts(deps, session.harness, { settings: harnessSettings(session.harness)! } as never).resumeLaunch(session);
}

function startOf(actions: FlowAction[]): Extract<FlowAction, { type: 'start-session' }> {
  return actions.find((action) => action.type === 'start-session') as Extract<FlowAction, { type: 'start-session' }>;
}

describe('resumeLaunch', () => {
  it("resumes in the playbook's options and the work item's model only in the work item's harness, else in the harness's settings", () => {
    const h = new Rig({ settings: settings({ harnesses: { claude: { model: 'claude-set' }, codex: { model: 'gpt-set', permissionMode: 'never' } } }) });
    const [triage] = h.poll(issue('7'));

    h.triaged(triage, 'dev:question');

    const own = startOf(h.act({ type: 'start', workItemId: 1 }));

    expect(resumed(h, own.sessionId)).toMatchObject({ model: 'opus', permissionMode: 'plan' });
    h.store.sessions.updateSession(own.sessionId, { state: 'idle' });

    const other = startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'In Codex', harness: 'codex' }));

    expect(other).toMatchObject({ model: 'gpt-set', permissionMode: 'never' });
    expect(resumed(h, other.sessionId)).toMatchObject({ model: 'gpt-set', permissionMode: 'never' });

    const adhoc = new Rig({ settings: settings({ harnesses: { claude: { model: 'claude-set' } } }) });
    const first = startOf(adhoc.act({ type: 'new-session', repoRoot: 'D:/scratch', harness: 'codex', model: { id: 'gpt-picked' }, prompt: 'Hello' }));

    expect(resumed(adhoc, first.sessionId)).toMatchObject({ model: 'gpt-picked' });
    adhoc.store.sessions.updateSession(first.sessionId, { state: 'idle' });

    const claude = startOf(adhoc.act({ type: 'item-session', workItemId: 1, prompt: 'In Claude', harness: 'claude' }));

    expect(resumed(adhoc, claude.sessionId)).toMatchObject({ model: 'claude-set' });
  });
});

describe('harnessDefects', () => {
  it('logs each reason once, as a warning', () => {
    const lines: string[] = [];
    const defect = harnessDefects((line, level) => lines.push(`${level} ${line}`));

    defect('a');
    defect('b');
    defect('a');

    expect(lines).toEqual(['warn a', 'warn b']);
  });
});
