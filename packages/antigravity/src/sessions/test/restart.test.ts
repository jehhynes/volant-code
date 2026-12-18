import { describe, expect, it, vi } from 'vitest';
import type { HarnessEvent, SwitchAction, SwitchStep } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import type { SessionEntry } from '@volant/holder';
import { agyRecord } from '../../view.js';
import { AgyRestart } from '../restart.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Observed } from '../observer.js';

const entry = (launch: string, patch: Partial<SessionEntry> = {}): SessionEntry => ({ session: 's1', label: '', owner: { session: 's1', workItemId: 1, key: null, nativeSessionId: 'c1', role: 'agent', launch }, pid: 9, cwd: 'C:/work', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, starting: false, ...patch });

const session = (patch: Partial<Session> = {}): Session => ({ id: 's1', harness: 'antigravity', state: 'idle', launchId: 'L1', nativeSessionId: 'c1', launched: 'gemini-4-neon', effort: 'low', workItemId: 1, cwd: 'C:/work', harnessRecord: agyRecord(), ...patch }) as Session;

const screenOf = (name: string) => readFileSync(join(import.meta.dirname, '..', '..', 'test', 'fixtures', `screen-${name}.txt`), 'utf8').trimEnd().split('\n').join('\r\n');
const IDLE = screenOf('idle');

const action = (patch: Partial<SwitchAction> = {}): SwitchAction => ({ sessionId: 's1', to: 'terminal', launchId: 'L1', nextLaunchId: 'L2', endsBackgroundWork: false, interruptsTurn: false, ...patch });

/** A restart over a fake holder whose kill ends the launch and whose resume runs the next one; the stored session takes each step's record. */
function restart(options: { observed?: Observed | null; typedAt?: number | null; screen?: { data: string; cols: number; rows: number; keyAt: number | null } | null; killKeeps?: boolean; resume?: { launchId: string; unconfirmed?: string } | { error: string }; entries?: SessionEntry[]; listFails?: boolean } = {}) {
  let stored = session();
  let entries = options.entries ?? [entry('L1')];
  const steps: SwitchStep[] = [];
  const sent: HarnessEvent[] = [];
  const holder = {
    list: vi.fn(async () => {
      if (options.listFails === true) throw new Error('no answer');
      return entries;
    }),
    kill: vi.fn(async (_session: string, launch: string) => {
      if (options.killKeeps !== true) entries = entries.filter((one) => one.owner?.launch !== launch);
      return 0;
    }),
  };
  const resumeHeld = vi.fn(async (_session: Session, _mode: string, _label: string, launch: string | undefined) => {
    const result = options.resume ?? { launchId: launch! };

    if (!('error' in result)) entries = [...entries, entry(launch!)];
    return result;
  });
  const subject = new AgyRestart({
    session: () => stored,
    holder: async () => ({ holder: holder as never }),
    runner: { resumeHeld },
    screen: async () => (options.screen === undefined ? { data: IDLE, cols: 120, rows: 40, keyAt: options.typedAt ?? null } : options.screen),
    observer: { state: async () => ({ observed: options.observed === undefined ? { state: 'idle', detail: null } : options.observed, hooks: null as never }) },
    launch: () => ({ permissionMode: '', label: 'label', contract: 'contract' }) as never,
    send: (event) => sent.push(event),
    now: () => 100_000,
    log: () => {},
  });
  const settle = async (step: SwitchStep) => {
    steps.push(step);
    // The server records the new model once the restart has begun.
    stored = { ...stored, harnessRecord: step.harnessRecord, ...(step.step === 'begun' ? { launched: 'gemini-4-hydrogen', effort: 'high' } : {}), ...(step.step === 'done' ? { launchId: step.launchId } : {}) };
    return null;
  };

  return { subject, steps, sent, holder, resumeHeld, settle, current: { current: () => true }, set: (patch: Partial<Session>) => (stored = { ...stored, ...patch }) };
}

describe('AgyRestart', () => {
  it('ends the old process under its launch and resumes the conversation on the recorded model under the new one', async () => {
    const t = restart();

    expect(await t.subject.switchMode(action(), t.settle, t.current)).toBeNull();
    expect(t.steps.map((one) => one.step)).toEqual(['begun', 'done']);
    expect(t.steps[0]!.harnessRecord).toEqual(agyRecord({ from: 'L1', next: 'L2' }));
    expect(t.steps[1]).toEqual(expect.objectContaining({ launchId: 'L2', restart: true, harnessRecord: agyRecord() }));
    expect(t.holder.kill).toHaveBeenCalledWith('s1', 'L1');
    expect(t.resumeHeld).toHaveBeenCalledWith(expect.objectContaining({ launched: 'gemini-4-hydrogen', effort: 'high' }), '', 'label', 'L2', 'contract');
  });

  it('waits for a quiet point: no prompt, turn, background work or recent typing but what the operator agreed to end', async () => {
    const run = async (options: Parameters<typeof restart>[0], patch: Partial<SwitchAction> = {}) => {
      const t = restart(options);

      return { result: await t.subject.switchMode(action(patch), t.settle, t.current), steps: t.steps };
    };

    expect((await run({ observed: { state: 'waiting', detail: 'permission-prompt' } })).result).toEqual({ error: expect.stringContaining('prompt') });
    expect((await run({ observed: { state: 'running', detail: null } })).result).toEqual({ error: 'A turn runs.' });
    expect((await run({ observed: { state: 'running', detail: null } }, { interruptsTurn: true })).result).toBeNull();
    expect((await run({ observed: { state: 'running', detail: '1 background task' } })).result).toEqual({ error: '1 background task; switching ends it.', background: true });
    expect((await run({ observed: { state: 'running', detail: '1 background task' } }, { endsBackgroundWork: true })).result).toBeNull();
    expect((await run({ typedAt: 90_000 })).result).toEqual({ error: expect.stringContaining('typed') });
    expect((await run({ screen: { data: screenOf('draft'), cols: 120, rows: 40, keyAt: null } })).result).toEqual({ error: expect.stringContaining('draft') });
    expect((await run({ screen: { data: screenOf('running'), cols: 120, rows: 40, keyAt: null } })).result).toEqual({ error: 'A turn runs.' });
    expect((await run({ screen: { data: screenOf('permission'), cols: 120, rows: 40, keyAt: null } })).result).toEqual({ error: expect.stringContaining('prompt') });
    expect((await run({ screen: null })).result).toEqual({ error: expect.stringContaining('could not read') });
    expect((await run({ entries: [] })).result).toEqual({ error: expect.stringContaining('ended') });
    expect((await run({ listFails: true })).result).toEqual({ error: 'The terminal host did not answer.' });
  });

  it('refuses a session that changed, and one switch at a time', async () => {
    const t = restart();

    expect(await t.subject.switchMode(action({ launchId: 'L0' }), t.settle, t.current)).toEqual({ error: 'The session changed; try again.' });
    expect(await t.subject.switchMode(action({ to: 'structured' }), t.settle, t.current)).toEqual({ error: expect.stringContaining('Start a new session') });

    const first = t.subject.switchMode(action(), t.settle, t.current);

    expect(await t.subject.switchMode(action(), t.settle, t.current)).toEqual({ error: 'The session is restarting.' });
    expect(await first).toBeNull();
  });

  it('restarts a structured session on the same conversation in its permission mode, reading its state from ACP, never its screen', async () => {
    const structured = (options: Parameters<typeof restart>[0]) => {
      const t = restart({ screen: null, ...options });

      t.set({ harnessRecord: agyRecord(undefined, true) });
      return t;
    };
    const busy = structured({ observed: { state: 'running', detail: null } });

    expect(await busy.subject.switchMode(action({ to: 'structured', permissionMode: 'bypassPermissions' }), busy.settle, busy.current)).toEqual({ error: 'A turn runs.' });
    expect(await busy.subject.switchMode(action({ permissionMode: 'bypassPermissions' }), busy.settle, busy.current)).toEqual({ error: expect.stringContaining('Start a new session') });

    const t = structured({});

    expect(await t.subject.switchMode(action({ to: 'structured', permissionMode: 'bypassPermissions' }), t.settle, t.current)).toBeNull();
    expect(t.steps.map((one) => [one.step, one.to])).toEqual([['begun', 'structured'], ['done', 'structured']]);
    expect(t.steps[0]!.harnessRecord).toEqual(agyRecord({ from: 'L1', next: 'L2', permissionMode: 'bypassPermissions' }, true));
    expect(t.steps[1]).toEqual(expect.objectContaining({ launchId: 'L2', permissionMode: 'bypassPermissions', restart: true, harnessRecord: agyRecord(undefined, true) }));
    expect(t.resumeHeld).toHaveBeenCalledWith(expect.anything(), 'bypassPermissions', 'label', 'L2', 'contract');

    // A stopped server's next read settles it, the record staying structured.
    const left = restart({ entries: [entry('L2')] });

    await left.subject.recover([session({ harnessRecord: agyRecord({ from: 'L1', next: 'L2', permissionMode: 'acceptEdits' }, true) })]);
    expect(left.sent.map((event) => (event as { step: SwitchStep }).step)).toEqual([expect.objectContaining({ step: 'done', to: 'structured', permissionMode: 'acceptEdits', harnessRecord: agyRecord(undefined, true) })]);
  });

  it('keeps the session on its model when the old process does not end, and ends it when the resume fails or is cancelled', async () => {
    const kept = restart({ killKeeps: true });

    expect(await kept.subject.switchMode(action(), kept.settle, kept.current)).toEqual({ error: expect.stringContaining('still runs') });
    expect(kept.steps.at(-1)).toEqual(expect.objectContaining({ step: 'failed', harnessRecord: agyRecord() }));
    expect(kept.steps.at(-1)).not.toHaveProperty('ended');

    const failed = restart({ resume: { error: 'agy not found.' } });

    expect(await failed.subject.switchMode(action(), failed.settle, failed.current)).toEqual({ error: expect.stringContaining('agy not found.') });
    expect(failed.steps.at(-1)).toEqual(expect.objectContaining({ step: 'failed', ended: true }));

    const unconfirmed = restart({ resume: { launchId: 'L2', unconfirmed: 'no answer' } });

    expect(await unconfirmed.subject.switchMode(action(), unconfirmed.settle, unconfirmed.current)).toEqual({ error: expect.stringContaining('could not tell') });
    // The record keeps the restart for the next read to settle.
    expect(unconfirmed.steps.map((one) => one.step)).toEqual(['begun']);

    const cancelled = restart();
    let calls = 0;

    expect(await cancelled.subject.switchMode(action(), cancelled.settle, { current: () => ++calls < 3 })).toEqual({ error: expect.stringContaining('cancelled') });
    expect(cancelled.holder.kill).toHaveBeenLastCalledWith('s1', 'L2');
  });

  it('settles a restart a stopped server left from what the terminal host runs', async () => {
    const left = (launch: string | null, patch: Partial<SessionEntry> = {}) => {
      const t = restart({ entries: launch === null ? [] : [entry(launch, patch)] });

      return { t, run: () => t.subject.recover([session({ harnessRecord: agyRecord({ from: 'L1', next: 'L2', permissionMode: 'acceptEdits' }) }), session({ id: 's2' })]) };
    };
    const steps = async (launch: string | null, patch: Partial<SessionEntry> = {}) => {
      const one = left(launch, patch);

      await one.run();
      return one.t.sent.map((event) => (event as { step: SwitchStep }).step);
    };

    expect(await steps('L2')).toEqual([expect.objectContaining({ step: 'done', launchId: 'L2', restart: true, permissionMode: 'acceptEdits' })]);
    expect(await steps('L1')).toEqual([expect.objectContaining({ step: 'failed', error: expect.stringContaining('still runs') })]);
    expect((await steps('L1'))[0]).not.toHaveProperty('ended');
    expect(await steps(null)).toEqual([expect.objectContaining({ step: 'failed', ended: true })]);
    expect(await steps('L2', { starting: true })).toEqual([]);

    const unread = restart({ listFails: true });

    await unread.subject.recover([session({ harnessRecord: agyRecord({ from: 'L1', next: 'L2' }) })]);
    expect(unread.sent).toEqual([]);
  });
});
