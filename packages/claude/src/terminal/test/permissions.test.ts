import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@volant/domain/model';
import type { Marker } from '../../hooks/hooks.js';
import { PERMISSION_PROMPT } from '../../view.js';
import { LEFT_MS, PERMISSION_LOG_KEEP_MS, TerminalPermissions, UNSEEN_MS, createPermissionLog, launchPermissions, permissionLogPath, permissionState, prunePermissionLogs } from '../permissions.js';

// Dialogs recorded from Claude Code 2.1.346 (the permission prompts spike), paths scrubbed.
const screen = (name: string): string => readFileSync(join(import.meta.dirname, 'fixtures', 'prompts', `${name}.txt`), 'utf8').split('\n').join('\r\n');
const SUBAGENT_DIALOG = screen('permission-subagent');
const MAIN_DIALOG = screen('permission-bash-rule');

/** The S1 requests as the hook writer logs them: the background subagent's `ping` and the main thread's `node -e`. */
const subagentAsk = { e: 'ask', at: 1_000, sid: 'native-1', agent: 'a7e6', agentType: 'general-purpose', tool: 'Bash', input: { command: 'ping -n 21 127.0.0.1 > s1c.txt', description: 'Run ping' }, hash: 'h-ping' };
const mainAsk = { e: 'ask', at: 1_000, sid: 'native-1', agent: null, agentType: null, tool: 'Bash', input: { command: 'node -e "console.log(1)"' }, hash: 'h-node' };

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe('launchPermissions', () => {
  it('opens a request per ask of the current session ID, and leaves questions, plans and earlier session IDs out', () => {
    const view = launchPermissions('L', 'native-1', [subagentAsk, { ...mainAsk, tool: 'ExitPlanMode' }, { ...mainAsk, sid: 'native-0' }]);

    expect(view.requests.map((one) => [one.id, one.status])).toEqual([['L:0', 'open'], ['L:2', 'ended']]);
  });

  it("ends an answered request on its call's batch, each call once, whatever the order of the lines, and never an open one", () => {
    const done = { e: 'done', at: 3_000, sid: 'native-1', agent: 'a7e6', calls: [{ tool: 'Bash', hash: 'h-ping', id: 'toolu_1' }] };
    const left = (index: number) => ({ e: 'left', id: `L:${index}`, how: 'answered-elsewhere', at: 2_000 });

    // A batch can land before the request it ends.
    expect(launchPermissions('L', 'native-1', [done, subagentAsk, left(1)]).requests.map((one) => one.status)).toEqual(['ended']);
    // One call ends one of two identical answered requests.
    expect(launchPermissions('L', 'native-1', [subagentAsk, subagentAsk, left(0), left(1), done]).requests.map((one) => one.status)).toEqual(['ended', 'answered']);
    // Another agent's batch, or one of the request's agent while its dialog still shows, ends nothing.
    expect(launchPermissions('L', 'native-1', [subagentAsk, left(0), { ...done, agent: 'b111' }]).requests.map((one) => one.status)).toEqual(['answered']);
    expect(launchPermissions('L', 'native-1', [subagentAsk, done]).requests.map((one) => one.status)).toEqual(['open']);
  });

  it('ends a request on its denial, and on a `left` line that is not an answer', () => {
    const denied = { e: 'denied', at: 2_000, sid: 'native-1', agent: 'a7e6', tool: 'Bash', hash: 'h-ping', reason: 'auto mode' };

    expect(launchPermissions('L', 'native-1', [subagentAsk, denied]).requests[0]?.status).toBe('ended');
    expect(launchPermissions('L', 'native-1', [subagentAsk, { e: 'left', id: 'L:0', how: 'withdrawn', at: 2_000 }]).requests[0]?.status).toBe('ended');
  });

  it('takes a denial for the request asked before it, not for a retry of the same call asked after it', () => {
    const lines = [subagentAsk, { e: 'left', id: 'L:0', how: 'gone', at: 1_200 }, { ...subagentAsk, at: 3_000 }, { e: 'denied', at: 1_500, sid: 'native-1', agent: 'a7e6', tool: 'Bash', hash: 'h-ping', reason: null }];

    expect(launchPermissions('L', 'native-1', lines).requests.map((one) => one.status)).toEqual(['ended', 'open']);
  });

  it("ends no request of the current session ID on an earlier one's denial or batch, as after /clear", () => {
    const old = { ...subagentAsk, sid: 'native-0' };
    const lines = [old, { e: 'denied', at: 1_500, sid: 'native-0', agent: 'a7e6', tool: 'Bash', hash: 'h-ping', reason: null }, subagentAsk, { e: 'left', id: 'L:2', how: 'answered-elsewhere', at: 2_000 }, { e: 'done', at: 2_500, sid: 'native-0', agent: 'a7e6', calls: [{ tool: 'Bash', hash: 'h-ping', id: 't' }] }];

    expect(launchPermissions('L', 'native-1', lines).requests.map((one) => [one.id, one.status])).toEqual([['L:0', 'ended'], ['L:2', 'answered']]);
  });
});

describe('permissionState', () => {
  const waiting = { state: 'waiting' as const, detail: PERMISSION_PROMPT };
  const marker = (patch: Partial<Marker>): Marker => ({ sessionId: 'native-1', event: 'PermissionRequest', at: 1_000, cwd: null, notificationType: null, source: null, toolName: 'Bash', promptTool: 'Bash', backgroundTasks: 0, backgroundTypes: [], error: null, errorMessage: null, ...patch });

  it("waits on a permission while any request is open, whatever the main thread's marker says", () => {
    const view = launchPermissions('L', 'native-1', [subagentAsk, { e: 'tasks', at: 2_000, sid: 'native-1', agents: ['a7e6'] }]);

    expect(permissionState({ state: 'running', detail: '1 agent' }, marker({ event: 'Stop', at: 2_000 }), view)).toEqual(waiting);
    expect(permissionState({ state: 'idle', detail: null }, marker({ event: 'Stop', at: 2_000 }), view)).toEqual(waiting);
  });

  it("reads a marker of a permission prompt that ended as running, or idle after a No in the terminal until the next hook, a late notification's too", () => {
    const answered = launchPermissions('L', 'native-1', [mainAsk, { e: 'left', id: 'L:0', how: 'answered-elsewhere', at: 2_000 }]);
    const refused = launchPermissions('L', 'native-1', [mainAsk, { e: 'left', id: 'L:0', how: 'answered-elsewhere', at: 2_000, idle: true }]);
    // A permission notification whose hook ran after the batch, so it names no tool.
    const late = marker({ event: 'Notification', notificationType: 'permission_prompt', promptTool: null, toolName: null, at: 1_500 });

    expect(permissionState(waiting, marker({}), answered)).toEqual({ state: 'running', detail: null });
    expect(permissionState({ state: 'waiting', detail: null }, late, answered)).toEqual({ state: 'running', detail: null });
    expect(permissionState(waiting, marker({}), refused)).toEqual({ state: 'idle', detail: null });
    expect(permissionState(waiting, marker({ event: 'Notification', notificationType: 'permission_prompt', toolName: null, promptAt: 1_000, at: 2_500 }), refused)).toEqual({ state: 'running', detail: null });
  });

  it("leaves a question's or a plan's wait, other states, and a launch without a log to the marker", () => {
    const answered = launchPermissions('L', 'native-1', [mainAsk, { e: 'left', id: 'L:0', how: 'answered-elsewhere', at: 2_000 }]);
    const question = { state: 'waiting' as const, detail: null };

    expect(permissionState(question, marker({ toolName: 'AskUserQuestion' }), answered)).toEqual(question);
    expect(permissionState(question, marker({ event: 'Notification', notificationType: 'permission_prompt', promptTool: 'ExitPlanMode', toolName: null }), answered)).toEqual(question);
    expect(permissionState(question, marker({ event: 'Notification', notificationType: 'agent_needs_input', toolName: null }), answered)).toEqual(question);
    expect(permissionState({ state: 'idle', detail: null }, marker({ event: 'Stop' }), answered)).toEqual({ state: 'idle', detail: null });
    expect(permissionState(waiting, marker({}), null)).toEqual(waiting);
    // A permission request the log has no line for, as when the hook could not write it, keeps its wait.
    expect(permissionState(waiting, marker({ at: 900 }), answered)).toEqual(waiting);
    // Nor does an earlier request of the same tool, of this session ID or the one before a /clear, stand for it.
    const earlier = launchPermissions('L', 'native-1', [{ ...mainAsk, at: 500 }, { ...mainAsk, sid: 'native-0' }, { e: 'left', id: 'L:0', how: 'answered-elsewhere', at: 600 }]);
    expect(permissionState(waiting, marker({}), earlier)).toEqual(waiting);
  });
});

describe('TerminalPermissions', () => {
  function tracker(lines: object[]) {
    const folder = mkdtempSync(join(tmpdir(), 'volant-permissions-'));
    let now = 2_000;
    let shown: { data: string; keyAt: number | null } | null = { data: '', keyAt: null };
    const session = { id: 's1', launchId: 'L', nativeSessionId: 'native-1', state: 'waiting' } as Session;
    const changed = vi.fn();

    folders.push(folder);
    createPermissionLog(folder, 'L');
    writeFileSync(permissionLogPath(folder, 'L'), lines.map((line) => `${JSON.stringify(line)}\n`).join(''));

    const permissions = new TerminalPermissions({
      volantFolder: folder,
      session: (id) => (id === 's1' ? session : null),
      screen: async () => (shown === null ? null : { ...shown, cols: 120, rows: 40 }),
      now: () => now,
      changed,
    });

    return {
      permissions,
      changed,
      show: (value: typeof shown) => (shown = value),
      at: (time: number) => (now = time),
      read: async () => permissions.refresh('s1'),
      end: () => Object.assign(session, { state: 'ended' }),
      statuses: () => permissions.view(session)!.requests.map((one) => one.status),
      left: () => readFileSync(permissionLogPath(folder, 'L'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line['e'] === 'left'),
    };
  }


  it('answers a request the screen showed once two reads a second apart no longer show it after a key in the terminal, then ends it on its batch', async () => {
    const t = tracker([subagentAsk]);

    t.show({ data: SUBAGENT_DIALOG, keyAt: null });
    await t.read();
    t.show({ data: 'done\r\n', keyAt: 1_500 });
    await t.read();
    expect(t.statuses()).toEqual(['open']);
    t.at(2_000 + LEFT_MS);
    await t.read();

    expect(t.left()).toEqual([expect.objectContaining({ id: 'L:0', how: 'answered-elsewhere' })]);
    expect(t.statuses()).toEqual(['answered']);
    expect(t.changed).toHaveBeenCalledTimes(1);
    t.permissions.close();
  });

  it("withdraws a subagent's request when the screen says its background agent was stopped", async () => {
    const t = tracker([subagentAsk]);

    t.show({ data: SUBAGENT_DIALOG, keyAt: null });
    await t.read();
    // As S2 recorded: the dialog leaves, and Claude notes the stop under what showed above it.
    const above = SUBAGENT_DIALOG.split('\r\n').filter((row) => !/^\s*$/.test(row));
    const stopped = [...above.slice(0, above.findIndex((row) => /^─{10,}/.test(row))), '∷ Background agents stopped', '❯ Background agent "Run ping" was stopped by the user.'];

    t.show({ data: stopped.join('\r\n'), keyAt: 1_500 });
    await t.read();
    t.at(2_000 + LEFT_MS);
    await t.read();

    expect(t.left()).toEqual([expect.objectContaining({ how: 'withdrawn' })]);
    expect(t.statuses()).toEqual(['ended']);
    t.permissions.close();
  });

  it("marks a main-thread request answered No in the terminal as leaving the session idle, by Claude's Interrupted line", async () => {
    const t = tracker([mainAsk]);

    t.show({ data: MAIN_DIALOG, keyAt: null });
    await t.read();
    t.show({ data: '● Bash(node -e "console.log(1)")\r\n  ⎿  Interrupted · What should Claude do instead?\r\n', keyAt: 1_500 });
    await t.read();
    t.at(2_000 + LEFT_MS);
    await t.read();

    expect(t.left()).toEqual([expect.objectContaining({ how: 'answered-elsewhere', idle: true })]);
    t.permissions.close();
  });

  it('keeps a request queued behind another dialog open, and ends one never shown only after no dialog showed for a while', async () => {
    const t = tracker([mainAsk, subagentAsk]);

    // The subagent's dialog shows; the main thread's waits its turn however long.
    t.show({ data: SUBAGENT_DIALOG, keyAt: null });
    await t.read();
    t.at(2_000 + 10 * UNSEEN_MS);
    await t.read();
    expect(t.statuses()).toEqual(['open', 'open']);

    // With no dialog at all, the never-shown request is gone after UNSEEN_MS, the shown one after LEFT_MS.
    t.show({ data: 'idle\r\n', keyAt: null });
    t.at(100_000);
    await t.read();
    t.at(100_000 + LEFT_MS);
    await t.read();
    expect(t.left().map((line) => line['id'])).toEqual(['L:1']);
    t.at(100_000 + UNSEEN_MS);
    await t.read();
    expect(t.left()).toEqual([expect.objectContaining({ id: 'L:1' }), expect.objectContaining({ id: 'L:0', how: 'gone' })]);
    t.permissions.close();
  });

  it("does not take an earlier Interrupted line on the screen for the answer to the request that just left", async () => {
    const t = tracker([{ ...mainAsk, tool: 'Write', input: { file_path: 'D:\\git\\widgets\\new.txt', content: 'hi' } }]);
    const dialog = screen('permission-write');

    t.show({ data: dialog, keyAt: null });
    await t.read();
    // Allowed in the terminal: the dialog leaves, and the earlier Bash call's Interrupted line stays above.
    t.show({ data: dialog.split('\r\n').slice(0, 14).join('\r\n'), keyAt: 1_500 });
    await t.read();
    t.at(2_000 + LEFT_MS);
    await t.read();

    expect(t.left()).toEqual([{ e: 'left', id: 'L:0', how: 'answered-elsewhere', at: 2_000 + LEFT_MS }]);
    t.permissions.close();
  });

  it('ends nothing while a menu it does not take for a permission dialog shows, as one cut off at the top of a short terminal', async () => {
    const t = tracker([mainAsk]);
    const cut = MAIN_DIALOG.split('\r\n').slice(-10).join('\r\n');

    t.show({ data: cut, keyAt: null });
    await t.read();
    t.at(2_000 + 10 * UNSEEN_MS);
    await t.read();
    expect(t.statuses()).toEqual(['open']);
    t.permissions.close();
  });

  it('stops reading once the session ended, and writes nothing a read under way finds after the end', async () => {
    const t = tracker([subagentAsk]);

    t.show({ data: 'idle\r\n', keyAt: 1_500 });
    await t.read();
    t.end();
    t.at(1_000_000);
    await t.read();
    expect(t.left()).toEqual([]);
    t.permissions.close();
  });

  it('reads a No typed before any read showed the dialog under the call it answered', async () => {
    const t = tracker([mainAsk]);

    t.show({ data: 'Use the Bash tool\r\n\r\n● Bash(node -e "console.log(1)")\r\n  ⎿  Interrupted · What should Claude do instead?\r\n', keyAt: 1_500 });
    await t.read();
    t.at(2_000 + UNSEEN_MS);
    await t.read();

    expect(t.left()).toEqual([expect.objectContaining({ how: 'answered-elsewhere', idle: true })]);
    t.permissions.close();
  });

  it('lets a dialog it showed leave when a question form takes its place', async () => {
    const t = tracker([mainAsk]);

    t.show({ data: MAIN_DIALOG, keyAt: null });
    await t.read();
    t.show({ data: screen('question-form'), keyAt: 1_500 });
    await t.read();
    t.at(2_000 + LEFT_MS);
    await t.read();

    expect(t.statuses()).toEqual(['answered']);
    t.permissions.close();
  });

  it('ends nothing while the screen cannot be read', async () => {
    const t = tracker([subagentAsk]);

    t.show(null);
    await t.read();
    t.at(1_000_000);
    await t.read();
    expect(t.statuses()).toEqual(['open']);
    t.permissions.close();
  });

  it('reads the screen again a second later while a request is open, and reads nothing once closed', async () => {
    const t = tracker([subagentAsk]);
    const refresh = vi.spyOn(t.permissions, 'refresh');

    t.show({ data: SUBAGENT_DIALOG, keyAt: null });
    await t.read();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2), { timeout: 3_000 });
    t.permissions.close();
    t.show({ data: 'idle\r\n', keyAt: 1_500 });
    t.at(1_000_000);
    await t.read();
    await t.read();
    expect(t.statuses()).toEqual(['open']);
  });
});

describe('prunePermissionLogs', () => {
  it('deletes the hour-old logs of launches no active session runs', () => {
    const folder = mkdtempSync(join(tmpdir(), 'volant-permissions-'));
    const old = (Date.now() - PERMISSION_LOG_KEEP_MS - 60_000) / 1000;

    folders.push(folder);
    for (const launch of ['running', 'ended', 'fresh']) createPermissionLog(folder, launch);
    utimesSync(permissionLogPath(folder, 'running'), old, old);
    utimesSync(permissionLogPath(folder, 'ended'), old, old);

    expect(prunePermissionLogs(folder, new Set(['running']), Date.now())).toEqual({ removed: 1, failed: 0 });
    expect(['running', 'ended', 'fresh'].map((launch) => existsSync(permissionLogPath(folder, launch)))).toEqual([true, false, true]);
  });
});
