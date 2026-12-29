import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@volant/domain/model';
import type { Marker } from '../../hooks/hooks.js';
import { PERMISSION_PROMPT } from '../../view.js';
import { createToolsLog, toolsLogPath } from '../tools.js';
import { LEFT_MS, PERMISSION_LOG_KEEP_MS, TerminalPermissions, UNSEEN_MS, createPermissionLog, identifies, launchPermissions, permissionLogPath, permissionState, prunePermissionLogs, shows } from '../permissions.js';
import type { TrackedRequest } from '../permissions.js';
import { readDialog } from '../prompt.js';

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

describe('shows and identifies', () => {
  const request = (tool: string, input: object): TrackedRequest => ({ id: 'L:0', agent: null, agentType: null, tool, input, hash: 'h', at: 1_000, current: true, status: 'open', end: null, noted: false, claimed: false, stalled: false, sent: null, notes: true });
  // Recorded from Claude Code 2.1.348 (M198), paths scrubbed.
  const dialog = (name: string) => readDialog(screen(name).split('\r\n'))!;

  it("answers a PowerShell dialog from its card only when it shows the request's whole command", () => {
    const shown = request('PowerShell', { command: "Start-Sleep -Seconds 45; 'slept'" });

    expect(identifies(dialog('permission-powershell'), shown)).toBe(true);
    expect(identifies(dialog('permission-powershell'), request('PowerShell', { command: 'Start-Sleep -Seconds 45' }))).toBe(false);
    expect(shows(dialog('permission-powershell'), request('Bash', { command: "Start-Sleep -Seconds 45; 'slept'" }))).toBe(false);
  });

  // Recorded from Claude Code 2.1.356 (M188): it draws "│" before each row of a long or multi-line command.
  it.each([
    ['permission-gutter', 'node "/tmp/vc-prompt-probe/none.js" report title 0ee495ce "Run one echo-only background subagent"'],
    ['permission-gutter-wrapped', 'node "/tmp/vc-prompt-probe/none.js" report title 0ee495ce "Run one echo-only background subagent"'],
    ['permission-gutter-lines', 'node -e "\nconst a = 1;\n\n  console.log(a)\n"'],
    ['permission-gutter-tabs', 'node -e "\n\tconst a = 1;\n\tif (a)\t{ console.log(\'x\ty  z\') }\n"'],
  ])('answers the dialog %s, whose command has a gutter, only for its own command', (name, command) => {
    const own = request('Bash', { command });
    const longer = request('Bash', { command: `${command} --more` });

    expect([shows(dialog(name), own), identifies(dialog(name), own)]).toEqual([true, true]);
    expect([shows(dialog(name), longer), identifies(dialog(name), longer)]).toEqual([false, false]);
  });

  it('leaves a dialog to the Console for a request whose command differs only in the whitespace within a row', () => {
    expect(identifies(dialog('permission-gutter'), request('Bash', { command: 'node "/tmp/vc-prompt-probe/none.js" report title 0ee495ce "Run one echo-only  background subagent"' }))).toBe(false);
    expect(identifies(dialog('permission-gutter'), request('Bash', { command: 'node "/tmp/vc-prompt-probe/none.js" report title 0ee495ce "Run one echo-onlybackground subagent"' }))).toBe(false);
  });

  it("reads a command's own row of dotted rule or bar behind the gutter as part of the command", () => {
    const rule = '╌'.repeat(20);
    const shown = { ...dialog('permission-gutter-lines'), text: [rule, ' │ echo a', ` │ ${rule}`, ' │ │ b', rule].join('\n') };

    expect(identifies(shown, request('Bash', { command: `echo a\n${rule}\n│ b` }))).toBe(true);
    expect(identifies(shown, request('Bash', { command: 'echo a' }))).toBe(false);
  });

  it("takes an Overwrite, Edit notebook or Read dialog for the request of its tool and file, and leaves its answer to the Console", () => {
    const overwrite = request('Write', { file_path: 'D:\\git\\widgets\\existing.txt', content: 'new' });
    const notebook = request('NotebookEdit', { notebook_path: 'D:\\git\\widgets\\nb.ipynb', cell_id: 'c1', new_source: 'print(2)' });
    const read = request('Read', { file_path: 'D:\\notes\\outside.txt' });

    expect([shows(dialog('permission-overwrite'), overwrite), shows(dialog('permission-notebook'), notebook), shows(dialog('permission-read'), read)]).toEqual([true, true, true]);
    expect(shows(dialog('permission-read'), request('Read', { file_path: 'D:\\notes\\other.txt' }))).toBe(false);
    expect([identifies(dialog('permission-overwrite'), overwrite), identifies(dialog('permission-notebook'), notebook), identifies(dialog('permission-read'), read)]).toEqual([false, false, false]);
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

describe('permissionState with a question in the foreground', () => {
  it('keeps the question’s own wait, so its prompt shows, while a background request is open', () => {
    const question = { state: 'waiting' as const, detail: 'question' };
    const view = launchPermissions('L', 'native-1', [subagentAsk]);

    expect(permissionState(question, undefined, view)).toEqual(question);
    expect(permissionState({ state: 'running', detail: null }, undefined, view)).toEqual({ state: 'waiting', detail: PERMISSION_PROMPT });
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
      session,
      statuses: () => permissions.view(session)!.requests.map((one) => one.status),
      left: () => readFileSync(permissionLogPath(folder, 'L'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line['e'] === 'left'),
    };
  }


  it("names the background subagents its own conversation's last Stop listed, not another conversation's", () => {
    const t = tracker([
      { e: 'tasks', at: 1_000, sid: 'native-1', agents: ['a1', 'a2'] },
      { e: 'tasks', at: 1_500, sid: 'native-1', agents: ['a2'] },
      { e: 'tasks', at: 1_600, sid: 'native-0', agents: ['z9'] },
    ]);

    expect([...t.permissions.backgroundAgents(t.session)]).toEqual(['a2']);
  });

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
  it('deletes the hour-old permission and tools logs of launches no active session runs', () => {
    const folder = mkdtempSync(join(tmpdir(), 'volant-permissions-'));
    const old = (Date.now() - PERMISSION_LOG_KEEP_MS - 60_000) / 1000;

    folders.push(folder);
    for (const launch of ['running', 'ended', 'fresh']) {
      createPermissionLog(folder, launch);
      createToolsLog(folder, launch);
    }
    for (const path of [permissionLogPath, toolsLogPath].flatMap((of) => ['running', 'ended'].map((launch) => of(folder, launch)))) utimesSync(path, old, old);

    expect(prunePermissionLogs(folder, new Set(['running']), Date.now())).toEqual({ removed: 2, failed: 0 });
    expect(['running', 'ended', 'fresh'].map((launch) => existsSync(permissionLogPath(folder, launch)))).toEqual([true, false, true]);
    expect(['running', 'ended', 'fresh'].map((launch) => existsSync(toolsLogPath(folder, launch)))).toEqual([true, false, true]);
  });
});

describe('TerminalPermissions cards and answers', () => {
  /** A tracker over a log that takes notes from its first line, with a screen the test sets and the ends it tells. */
  function cardTracker(lines: object[], restarted?: string) {
    const folder = restarted ?? mkdtempSync(join(tmpdir(), 'volant-permissions-'));
    let now = 2_000;
    let shown: string | null = '';
    const session = { id: 's1', launchId: 'L', nativeSessionId: 'native-1', state: 'waiting' } as Session;
    const ended: Array<[string, string, unknown]> = [];
    // The decisions a card offered, kept for answers sent once it offers none.
    const seen = new Map<string, string>();

    if (restarted === undefined) {
      folders.push(folder);
      createPermissionLog(folder, 'L');
      writeFileSync(permissionLogPath(folder, 'L'), [{ e: 'notes' }, ...lines].map((line) => `${JSON.stringify(line)}\n`).join(''));
    }

    const snapshot = () => (shown === null ? null : { data: shown, cols: 120, rows: 40, keyAt: null });
    const permissions = new TerminalPermissions({ volantFolder: folder, session: () => session, screen: async () => snapshot(), now: () => now, changed: () => {} });
    const read = async () => {
      const shot = snapshot();

      if (shot === null) return null;
      const { readPermissionDialog, screenRows } = await import('../prompt.js');
      const rows = await screenRows(shot);

      return { rows, rev: 7, keyAt: null, dialog: readPermissionDialog(rows, now) };
    };

    permissions.listen((sessionId, request, end) => ended.push([sessionId, request.id, end]));

    return {
      folder,
      permissions,
      session,
      ended,
      read,
      show: (value: string | null) => (shown = value),
      at: (time: number) => (now = time),
      refresh: () => permissions.refresh('s1'),
      cards: () => permissions.cards(session),
      /** The ID of the shown card's decision of a kind. */
      decision: (kind: string) => {
        const found = permissions.cards(session).flatMap((card) => card.decisions).find((one) => one.kind === kind)?.id ?? seen.get(kind)!;

        seen.set(kind, found);
        return found;
      },
      log: () => readFileSync(permissionLogPath(folder, 'L'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>),
    };
  }

  it('makes the request the dialog shows answerable, with its options as decisions, and keeps another queued behind it', async () => {
    const t = cardTracker([subagentAsk, mainAsk]);

    expect(t.cards().map((card) => card.notNow)).toEqual(['Reading the terminal…', 'Reading the terminal…']);
    t.show(MAIN_DIALOG);
    await t.refresh();

    const [queued, shown] = t.cards();

    expect(queued).toMatchObject({ id: 'L:1', asker: { kind: 'agent', label: 'general-purpose agent' }, notNow: 'Claude shows one prompt at a time. This prompt comes after the one on screen.', decisions: [] });
    expect(shown).toMatchObject({ id: 'L:2', tool: 'Bash', summary: 'node -e "console.log(1)"', asker: { kind: 'main' }, notNow: null, more: true });
    expect(shown!.decisions).toEqual([
      { id: expect.stringMatching(/^1:/), kind: 'allow-once', label: 'Allow once' },
      { id: expect.stringMatching(/^2:/), kind: 'allow-always', label: 'Allow `node *` in this project' },
      { id: expect.stringMatching(/^4:/), kind: 'deny', label: 'Deny', reason: { placeholder: 'Reason for "Deny" (optional)' } },
    ]);
    expect(t.permissions.blocker(t.session)).toEqual({ requestId: 'L:1' });
    t.permissions.close();
  });

  it('offers no answer for a dialog it does not recognize, two identical requests, or a screen it cannot read', async () => {
    const t = cardTracker([mainAsk]);

    t.show(MAIN_DIALOG.replace('4. No', '4. Maybe later'));
    await t.refresh();
    expect(t.cards()[0]).toMatchObject({ notNow: 'Volant Code does not recognize this prompt. Answer in the Console.', decisions: [] });
    expect(t.cards()[0]!.detail).toContain('Maybe later');

    const twice = cardTracker([mainAsk, mainAsk]);

    twice.show(MAIN_DIALOG);
    await twice.refresh();
    expect(twice.cards().map((card) => card.notNow)).toEqual(['Two identical requests are open. Answer in the Console.', 'Two identical requests are open. Answer in the Console.']);

    t.show(null);
    await t.refresh();
    expect(t.cards()[0]!.notNow).toBe('The terminal cannot be read now. Answer in the Console.');
    t.permissions.close();
    twice.permissions.close();
  });

  it('claims a request for an answer, notes the end once it took, and never notes it again', async () => {
    const t = cardTracker([mainAsk]);

    t.show(MAIN_DIALOG);
    await t.refresh();

    const out = await t.permissions.answer(t.session, 'L:1', { decision: t.decision('deny'), reason: 'Use pnpm' }, 'Phone', t.read);

    expect(out).toMatchObject({ steps: [{ data: '\u001b[B\u001b[B\u001b[B' }, { data: '\t' }, { data: '\u001b[200~Use pnpm\u001b[201~' }, { data: '\r' }] });
    expect(t.cards()[0]!.notNow).toBe('Volant Code is answering this prompt.');
    await expect(t.permissions.answer(t.session, 'L:1', { decision: t.decision('allow-once') }, 'Phone', t.read)).rejects.toThrow('Volant Code is answering this prompt.');

    // The keys all took; the dialog redraws for a moment, so the answer waits until it stays gone.
    out.wrote('confirmed');
    // The read the answer starts, of the dialog still on screen.
    await t.refresh();
    expect(t.cards()[0]!.notNow).toBe('Volant Code is answering this prompt.');
    expect(t.permissions.blocker(t.session)).toEqual({ requestId: 'L:1' });
    t.show('done\r\n');
    t.at(2_500);
    await t.refresh();
    t.show(MAIN_DIALOG);
    t.at(2_800);
    await t.refresh();
    expect(t.ended).toEqual([]);
    t.show('done\r\n');
    t.at(3_000);
    await t.refresh();
    t.at(3_000 + LEFT_MS);
    await t.refresh();
    expect(t.cards()).toEqual([]);
    expect(t.ended).toEqual([['s1', 'L:1', { how: 'answered', kind: 'deny', from: 'Phone' }]]);
    t.permissions.state(t.session, undefined, null);
    expect(t.ended).toHaveLength(1);
    expect(t.log().filter((line) => line['e'] === 'noted')).toEqual([{ e: 'noted', id: 'L:1' }]);
    t.permissions.close();
  });

  it('never presses a request again whose answer stopped partway, a restart included, and releases one it wrote nothing to', async () => {
    const t = cardTracker([mainAsk]);

    t.show(MAIN_DIALOG);
    await t.refresh();

    const none = await t.permissions.answer(t.session, 'L:1', { decision: t.decision('allow-once') }, 'Phone', t.read);

    none.wrote('none');
    expect(t.cards()[0]!.notNow).toBeNull();

    const partial = await t.permissions.answer(t.session, 'L:1', { decision: t.decision('deny') }, 'Phone', t.read);

    partial.wrote('partial');
    expect(t.cards()[0]!.notNow).toBe("Volant Code's answer stopped partway. Finish the answer in the Console.");
    await expect(t.permissions.answer(t.session, 'L:1', { decision: t.decision('allow-once') }, 'Phone', t.read)).rejects.toThrow();

    // A claim a restart cut off, with no word of how its keys went, counts as stopped partway.
    const cut = cardTracker([{ ...mainAsk, at: 900 }]);

    cut.show(MAIN_DIALOG);
    await cut.refresh();
    await cut.permissions.answer(cut.session, 'L:1', { decision: cut.decision('allow-once') }, 'Phone', cut.read);
    cut.permissions.close();

    const after = cardTracker([], cut.folder);

    after.show(MAIN_DIALOG);
    await after.refresh();
    expect(after.cards()[0]!.notNow).toBe("Volant Code's answer stopped partway. Finish the answer in the Console.");
    t.permissions.close();
    after.permissions.close();
  });

  it('keeps a card Console-only when the dialog cannot be told to be its request, and refuses a decision whose option changed', async () => {
    const cut = cardTracker([{ ...mainAsk, input: null }]);

    cut.show(MAIN_DIALOG);
    await cut.refresh();
    expect(cut.cards()[0]).toMatchObject({ notNow: 'This prompt may not be the request that Volant Code recorded. Answer in the Console.', decisions: [] });

    // A logged command that is only the start of the one on screen.
    const prefix = cardTracker([{ ...mainAsk, input: { command: 'node -e' } }]);

    prefix.show(MAIN_DIALOG);
    await prefix.refresh();
    expect(prefix.cards()[0]!.notNow).toBe('This prompt may not be the request that Volant Code recorded. Answer in the Console.');
    prefix.permissions.close();

    const t = cardTracker([mainAsk]);

    t.show(MAIN_DIALOG);
    await t.refresh();
    // The same digit now saves a broader rule; and a Deny loses its field.
    const always = t.decision('allow-always');
    const deny = t.decision('deny');

    t.show(MAIN_DIALOG.replace(/tab to amend · /i, ''));
    await expect(t.permissions.answer(t.session, 'L:1', { decision: deny, reason: 'Use pnpm' }, 'Phone', t.read)).rejects.toThrow('This prompt has changed. Answer the card again.');

    t.show(MAIN_DIALOG.replace('node *', 'node -e *'));
    await expect(t.permissions.answer(t.session, 'L:1', { decision: always }, 'Phone', t.read)).rejects.toThrow('This prompt has changed. Answer the card again.');
    cut.permissions.close();
    t.permissions.close();
  });

  it("holds nothing for a session that ended, and lets an unreadable log's failure reach the queue", async () => {
    const t = cardTracker([mainAsk]);

    expect(t.permissions.blocker(t.session)).toEqual({ requestId: 'L:1' });
    Object.assign(t.session, { state: 'ended' });
    expect(t.permissions.blocker(t.session)).toBeNull();
    expect(t.cards()).toEqual([]);
    Object.assign(t.session, { state: 'waiting' });
    rmSync(permissionLogPath(t.folder, 'L'));
    mkdirSync(permissionLogPath(t.folder, 'L'));
    expect(() => t.permissions.blocker(t.session)).toThrow();
    t.permissions.close();
  });

  it('tells the conversation view once the card can be answered, and not again for the same dialog', async () => {
    const t = cardTracker([mainAsk]);
    const viewChanged = vi.fn();

    t.permissions.listen(() => {}, viewChanged);
    t.show(MAIN_DIALOG);
    await t.refresh();
    await t.refresh();
    expect(viewChanged).toHaveBeenCalledTimes(1);
    t.show(null);
    await t.refresh();
    expect(viewChanged).toHaveBeenCalledTimes(2);
    t.permissions.close();
  });

  it('refuses an answer once the screen shows another request', async () => {
    const t = cardTracker([subagentAsk, mainAsk]);

    t.show(MAIN_DIALOG);
    await t.refresh();
    t.show(SUBAGENT_DIALOG);
    await expect(t.permissions.answer(t.session, 'L:2', { decision: t.decision('allow-once') }, 'Phone', t.read)).rejects.toThrow('This prompt has changed. Answer the card again.');
    expect(t.log().some((line) => line['e'] === 'claim')).toBe(false);
    t.permissions.close();
  });

  it('notes each end of a request asked after the log took notes, and none of one asked before', () => {
    const t = cardTracker([]);

    writeFileSync(permissionLogPath(t.folder, 'L'), [mainAsk, { e: 'notes' }, subagentAsk, { e: 'left', id: 'L:0', how: 'gone', at: 2_000 }, { e: 'left', id: 'L:2', how: 'withdrawn', at: 2_000 }].map((line) => `${JSON.stringify(line)}\n`).join(''));
    t.permissions.state(t.session, undefined, null);
    expect(t.ended).toEqual([['s1', 'L:2', { how: 'withdrawn', why: 'The agent was stopped.' }]]);
    t.permissions.close();
  });
});
