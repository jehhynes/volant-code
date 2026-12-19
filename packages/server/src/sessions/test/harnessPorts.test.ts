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
  it("resumes in the playbook's permission mode only in the work item's harness, else in the harness's settings, each session recording the model it launched", () => {
    const h = new Rig({ settings: settings({ harnesses: { claude: { model: 'claude-set' }, codex: { model: 'gpt-set', permissionMode: 'never' } } }) });
    const [triage] = h.poll(issue('7'));

    h.triaged(triage, 'dev:question');

    const own = startOf(h.act({ type: 'start', workItemId: 1 }));

    expect(own).toMatchObject({ model: 'opus', permissionMode: 'acceptEdits' });
    expect(resumed(h, own.sessionId)).toMatchObject({ permissionMode: 'acceptEdits' });
    expect(h.store.sessions.session(own.sessionId)).toMatchObject({ launched: 'opus' });
    h.store.sessions.updateSession(own.sessionId, { state: 'idle' });

    const other = startOf(h.act({ type: 'item-session', workItemId: 1, prompt: 'In Codex', harness: 'codex' }));

    expect(other).toMatchObject({ model: 'gpt-set', permissionMode: 'never' });
    expect(resumed(h, other.sessionId)).toMatchObject({ permissionMode: 'never' });
    expect(h.store.sessions.session(other.sessionId)).toMatchObject({ launched: 'gpt-set' });

    const adhoc = new Rig({ settings: settings({ harnesses: { claude: { model: 'claude-set' } } }) });
    const first = startOf(adhoc.act({ type: 'new-session', repoRoot: 'D:/scratch', harness: 'codex', model: { id: 'gpt-picked' }, prompt: 'Hello' }));

    expect(adhoc.store.sessions.session(first.sessionId)).toMatchObject({ launched: 'gpt-picked' });
    adhoc.store.sessions.updateSession(first.sessionId, { state: 'idle' });

    const claude = startOf(adhoc.act({ type: 'item-session', workItemId: 1, prompt: 'In Claude', harness: 'claude' }));

    expect(adhoc.store.sessions.session(claude.sessionId)).toMatchObject({ launched: 'claude-set' });
  });

  it('resumes a session work item with no name, as it started', () => {
    const h = new Rig();
    const start = startOf(h.act({ type: 'new-session', repoRoot: 'D:/scratch', prompt: 'Hello' }));

    expect(start.name).toBe('');
    expect(resumed(h, start.sessionId)).toMatchObject({ name: '', contract: 'contract' });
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
