import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { PermissionEnd, PermissionRequest } from '@volant/domain/contract/permission';
import type { Session } from '@volant/domain/model';
import { NotWritten } from '@volant/domain/harnesses/sessionWrites';
import { AgyPermissions, LEFT_MS, NOT_NOW, PERMISSION_READ_MS } from '../permissions.js';
import { emptyHooks, withEvent } from '../../sessions/events.js';
import type { HookEvent } from '../../sessions/events.js';

const FIXTURES = join(import.meta.dirname, '..', '..', 'test', 'fixtures');
/** A screen recorded from a held `agy` 1.5.31 at 120 by 40, scrubbed, as the holder's snapshot would replay it. */
const screen = (name: string) => readFileSync(join(FIXTURES, `screen-${name}.txt`), 'utf8').split('\n');
const session = (patch: Partial<Session> = {}): Session => ({ id: 's1', harness: 'antigravity', state: 'waiting', launchId: 'L1', ...patch }) as Session;
const asked = (patch: Partial<HookEvent> = {}): HookEvent => ({ e: 'PreToolUse', at: 500, cid: 'c1', root: 'c1', model: null, transcript: null, tool: 'run_command', step: 2, cmd: 'git status --short', args: null, inv: null, idle: null, reason: null, error: null, ...patch });

/** The tracker over a screen the test sets, a clock it moves, and the ends and writes it records. */
function tracker(first: string[], firstHook: HookEvent | null = asked()) {
  let rows = first;
  let hook = firstHook;
  let rev = 1;
  let keyAt: number | null = null;
  let now = 1_000;
  const ends: Array<{ request: PermissionRequest; end: PermissionEnd }> = [];
  const writes: Array<{ data: string; rev: number }> = [];
  const afterWrite = { rows: screen('running') };
  const changed = vi.fn();
  const subject = new AgyPermissions({
    screen: async () => ({ data: rows.join('\r\n'), cols: 120, rows: 40, rev, keyAt }),
    write: async (_id, data, at) => {
      if (at !== rev) throw new NotWritten('moved');
      writes.push({ data, rev: at });
      rows = afterWrite.rows;
      rev++;
      return { rev };
    },
    hooks: () => (hook === null ? emptyHooks() : withEvent(emptyHooks(), hook)),
    now: () => now,
    sleep: async () => {
      now += 50;
    },
    ended: (_id, request, end) => ends.push({ request, end }),
    changed,
  });
  const tick = async (ms = PERMISSION_READ_MS, live = [session()]) => {
    now += ms;
    await subject.refresh(live);
  };

  return {
    subject,
    ends,
    writes,
    changed,
    afterWrite,
    tick,
    show: (next: string[], typed: number | null = keyAt) => {
      rows = next;
      rev++;
      keyAt = typed;
    },
    now: () => now,
    asks: (next: HookEvent | null) => {
      hook = next;
    },
  };
}

const guard = { check: () => null };

describe('AgyPermissions', () => {
  it('opens a card for a command’s prompt, with the hook’s command and each option as a decision', async () => {
    const t = tracker(screen('permission'));

    await t.tick();

    const [card] = t.subject.cards(session());

    expect(card).toMatchObject({ id: 'L1:500', tool: 'run_command', summary: 'git status --short', detail: null, asker: { kind: 'main' }, why: null, more: true, notNow: null });
    expect(card!.decisions.map((one) => [one.kind, one.label])).toEqual([
      ['allow-once', 'Allow once'],
      ['allow-always', 'Allow commands starting with `git status --short` in this conversation'],
      ['allow-always', "Always allow commands starting with `git status --short` (saved in Antigravity's settings.json)"],
      ['deny', 'Deny'],
    ]);
    expect(t.subject.blocker(session())).toEqual({ requestId: 'L1:500' });
    expect(t.subject.cards(session({ launchId: 'L2' }))).toEqual([]);
  });

  it('answers with the option’s digit on the screen it read, and ends the request as answered once the prompt stays gone', async () => {
    const t = tracker(screen('permission'));

    await t.tick();

    const card = t.subject.cards(session())[0]!;

    await t.subject.answer(session(), card.id, { decision: card.decisions[2]!.id }, 'this computer', guard);

    expect(t.writes).toEqual([{ data: '3', rev: 1 }]);
    expect(t.subject.cards(session())[0]!.notNow).toBe(NOT_NOW.answering);
    await expect(t.subject.answer(session(), card.id, { decision: card.decisions[0]!.id }, 'this computer', guard)).rejects.toThrow(NOT_NOW.answering);

    await t.tick();
    expect(t.ends).toEqual([]);
    await t.tick(LEFT_MS);
    expect(t.ends).toEqual([{ request: expect.objectContaining({ id: 'L1:500' }), end: { how: 'answered', kind: 'allow-always', from: 'this computer' } }]);
    expect(t.subject.blocker(session())).toBeNull();
  });

  it('refuses an answer to a request no longer open or a decision it does not offer, and writes nothing to a changed screen', async () => {
    const t = tracker(screen('permission'));

    await t.tick();

    const card = t.subject.cards(session())[0]!;

    await expect(t.subject.answer(session(), 'L1:1', { decision: card.decisions[0]!.id }, 'phone', guard)).rejects.toThrow('This prompt has changed');
    await expect(t.subject.answer(session(), card.id, { decision: 'nine' }, 'phone', guard)).rejects.toThrow('Choose one of the offered answers.');

    t.show(screen('permissionLong'));
    await expect(t.subject.answer(session(), card.id, { decision: card.decisions[0]!.id }, 'phone', guard)).rejects.toThrow('The terminal now shows something else');
    expect(t.writes).toEqual([]);
    // Nothing was written, so the card is open again until the next read sees the new prompt.
    expect(t.subject.cards(session())[0]!.notNow).toBeNull();
  });

  it('ends a prompt answered in the Console, one withdrawn by an interrupt, and one gone with no evidence', async () => {
    const console = tracker(screen('permission'));

    await console.tick();
    console.show(screen('running'), console.now() + 10);
    await console.tick();
    await console.tick(LEFT_MS);
    expect(console.ends[0]!.end).toEqual({ how: 'answered-elsewhere', where: 'the Console' });

    const declined = tracker(screen('permission'));

    await declined.tick();
    declined.show(screen('declined'));
    await declined.tick();
    await declined.tick(LEFT_MS);
    expect(declined.ends[0]!.end).toEqual({ how: 'withdrawn', why: 'The turn was interrupted.' });

    const gone = tracker(screen('permission'));

    await gone.tick();
    gone.show(screen('running'));
    await gone.tick();
    await gone.tick(LEFT_MS);
    expect(gone.ends[0]!.end).toMatchObject({ how: 'gone' });
  });

  it('replaces a request at once when another prompt shows, never reusing its ID, and ends one whose session left', async () => {
    const t = tracker(screen('permission'));

    await t.tick();
    t.show(screen('permissionLong'));
    await t.tick();

    const next = t.subject.cards(session())[0]!;

    expect(t.ends[0]!.request.id).toBe('L1:500');
    // The hook of the second prompt was not read, so the screen's command stands and the prompt names the request.
    expect(next).toMatchObject({ id: expect.stringMatching(/^L1:[0-9a-f]{16}$/), summary: expect.stringMatching(/^Write-Output "alpha .* zulu"$/) });

    await t.tick(PERMISSION_READ_MS, []);
    expect(t.ends[1]).toEqual({ request: expect.objectContaining({ id: next.id }), end: { how: 'gone', why: "The session's process ended." } });
  });

  it('opens a subagent’s panel as a card that names the subagent and approves with Ctrl+K', async () => {
    const t = tracker(screen('subagentPanel'), asked({ cid: 'sub', root: 'c1', cmd: 'Get-Date -Format yyyy' }));

    await t.tick();

    const card = t.subject.cards(session())[0]!;

    expect(card).toMatchObject({ tool: 'Bash', summary: 'Get-Date -Format yyyy', asker: { kind: 'agent', label: 'self' }, decisions: [{ kind: 'allow-once', label: 'Approve' }] });
    t.afterWrite.rows = screen('subagentIdle');
    await t.subject.answer(session(), card.id, { decision: card.decisions[0]!.id }, 'this computer', guard);
    expect(t.writes.map((one) => one.data)).toEqual(['\u000b']);
  });

  it('shows a prompt with an option it does not know as answered in the Console, and opens nothing on an unreadable screen', async () => {
    const odd = screen('permission').map((row) => row.replace('4. No, cancel', '4. No, and tell agy why'));
    const t = tracker(odd, null);

    await t.tick();
    expect(t.subject.cards(session())[0]).toMatchObject({ decisions: [], notNow: NOT_NOW.unrecognized, detail: expect.stringContaining('Requesting permission for:') });

    const none = new AgyPermissions({ screen: async () => null, write: async () => ({}), hooks: () => emptyHooks(), now: () => 0, ended: () => {}, changed: () => {} });

    await none.refresh([session()]);
    expect(none.cards(session())).toEqual([]);
  });

  it('reads a screen only for a waiting session or an open request, at most every second', async () => {
    const t = tracker(screen('permission'));

    await t.tick(PERMISSION_READ_MS, [session({ state: 'running' })]);
    expect(t.subject.cards(session())).toEqual([]);
    await t.tick();
    await t.tick(10);
    expect(t.changed).toHaveBeenCalledTimes(1);
  });
  it('shows the screen’s command when the latest hook’s differs, even with the same start', async () => {
    const t = tracker(screen('permissionLong'), asked({ cmd: 'Write-Output "alpha bravo charlie delta echo foxtrot ORIGINAL"' }));

    await t.tick();
    expect(t.subject.cards(session())[0]!.summary).toMatch(/ zulu"$/);
  });

  it('opens a new request for the same command asked again after an answer, by its newer hook', async () => {
    const t = tracker(screen('permission'));

    await t.tick();

    const first = t.subject.cards(session())[0]!;

    await t.subject.answer(session(), first.id, { decision: first.decisions[0]!.id }, 'phone', guard);
    // Within a second the agent asks for the same command again.
    t.show(screen('permission'));
    t.asks(asked({ at: 900 }));
    await t.tick(PERMISSION_READ_MS / 2);
    await t.tick();

    const second = t.subject.cards(session())[0]!;

    expect(t.ends.map((one) => [one.request.id, one.end.how])).toEqual([['L1:500', 'answered']]);
    expect(second).toMatchObject({ id: 'L1:900', notNow: null });
    expect(t.subject.blocker(session())).toEqual({ requestId: 'L1:900' });
  });

  it('names a request no hook matches by its prompt, the same after a restart and whatever the latest hook', async () => {
    const one = tracker(screen('permissionLong'));
    const other = tracker(screen('permissionLong'), asked({ at: 4_000, cid: 'sub', root: 'c1', cmd: 'Get-Date' }));

    await one.tick();
    await other.tick();
    expect(other.subject.cards(session())[0]!.id).toBe(one.subject.cards(session())[0]!.id);
  });
});
