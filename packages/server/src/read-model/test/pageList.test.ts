import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approvalOf, item, NOW, pool, session, snapshot, triage } from '../../test/viewFixtures.js';
import { actionRowOf, pageList, pageHeader, pageProject, projectCatalog, questionSession, readModel, rowsOf } from '../readModel.js';
import { runAction } from '../../work-item-actions/workActions.js';
import type { RowOperatorEvent } from '../rows.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';
import { heldRecord } from '@volant/claude';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

describe('pageList', () => {
  const WINDOWS = 'C:/vc/windows';

  it.each([
    ['idle', 'idle', 'Idle'],
    ['ended', 'idle', 'Idle'],
    ['running', 'running', 'Working'],
  ] as const)('shows the phase of a prompted session work item whose session is %s', (state, kind, title) => {
    const held = session({ harnessRecord: heldRecord(true), state, promptless: false, released: state === 'ended', endedAt: state === 'ended' ? NOW : null });
    const view = snapshot([item(1, { session: true, taskPrompt: 'Reply with OK', playbook: null, sessions: [held] })]);
    const groups = pageList(readModel(view, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), view);

    expect(groups.find((group) => group.key === 'progress')?.rows).toMatchObject([{ mark: { kind, title }, details: [{ text: title }] }]);
  });

  it("lists the read model's groups in order with their titles and work item rows", () => {
    const own = item(1, { ticket: { ...item(1).ticket, title: 'Fix the badge' }, sessions: [session({ id: 's1', workItemId: 1, cwd: 'D:/w1' })] });
    const byFolder = item(4, { ticket: { ...item(4).ticket, title: 'Folder chat' } });
    const byWindow = item(5, { ticket: { ...item(5).ticket, title: 'Aside' } });
    const view = snapshot([own, byFolder, byWindow]);
    const projection = readModel(view, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS);
    const list = pageList(projection, view);

    expect(list.map((group) => [group.key, group.title])).toEqual([['review', 'Ready for review'], ['progress', 'In progress'], ['unstarted', 'Not started'], ['done', 'Done']]);
    expect(list.map((group) => group.glyph)).toEqual(projection.groups.map((group) => group.glyph));
    const shown = list.flatMap((group) => group.rows).find((row) => row.workItemId === 1)!;

    expect(shown).toMatchObject({ workItemId: 1, ticketId: null, title: 'Fix the badge', priority: null, time: { text: '0m', label: 'Started working', at: NOW }, ticket: 'gh 101', ref: '#101', sourceKind: 'github', url: 'https://github.com/o/r/issues/101', playbook: 'dev:develop', links: [], returned: 0, comment: null, mark: { kind: 'running', title: 'Working' }, details: [{ text: 'Working', title: null, tone: null }], stripe: null, dim: false, main: null, opens: [{ label: 'Open in VS Code', icon: 'vscode' }], search: 'Fix the badge · gh 101 · dev:develop · In progress', band: null, questions: 0, history: { ticketId: 1, key: 'gh 101' } });
    expect(shown.actions.map((one) => one.label)).toEqual(['Stop session', 'Mark done', 'Snooze…', 'Customize…', 'Pin…', 'Add comment…', 'Delete']);
    // Each work item's row carries its waiting questions as counted.
    const counted = pageList(projection, view, (one) => (one.id === 4 ? 3 : 0)).flatMap((group) => group.rows);

    expect(counted.map((row) => [row.workItemId, row.questions]).sort()).toEqual([
      [1, 0],
      [4, 3],
      [5, 0],
    ]);
    expect(shown).not.toHaveProperty('voice');
    // Its actions see the listed work item with its key; a work item no group lists has no row to act on.
    expect(actionRowOf(projection, view, { workItemId: 1 })).toEqual({ item: own, ticket: 'gh 101', labels: BUILT_IN_KEY_LABELS });
    expect(actionRowOf(projection, view, { workItemId: 77 })).toBeNull();
    // Each row in the read model's group, in its order, with its ordinary playbook.
    expect(list.map((group) => group.rows.map((row) => row.workItemId))).toEqual([[], [1, 4, 5], [], []]);
    expect(list.some((group) => (group.key as string) === 'conversations')).toBe(false);
  });
});

describe("the session a row's waiting questions open", () => {
  const task = session({ id: 's1', workItemId: 1, state: 'idle' });
  const earlier = session({ id: 's0', workItemId: 1, state: 'waiting' });
  const child = session({ id: 'c1', workItemId: 1, kind: 'child', parentId: 's1', state: 'waiting' });

  it("is the one that waits, marked for a child, whose prompt the current conversation has too", () => {
    expect(questionSession(item(1, { sessions: [earlier, task] }))).toEqual({ questionSession: 's0' });
    expect(questionSession(item(1, { sessions: [child, task] }))).toEqual({ questionSession: 'c1', questionsInCurrent: true });
    expect(questionSession(item(1, { sessions: [task] }))).toEqual({});
  });
});

describe('row order', () => {
  /** Compares two rows' `order` in turn, as a page merging environments does. */
  const compare = (a: readonly number[], b: readonly number[]): number => {
    for (let at = 0; at < Math.max(a.length, b.length); at++) {
      const one = (a[at] ?? 0) - (b[at] ?? 0);

      if (one !== 0) return one;
    }

    return 0;
  };

  it("sorts each group's rows in the order the server lists them", () => {
    const view = snapshot(
      [
        item(1, { status: 'in-review', readyAt: NOW - 1000 }),
        item(2, { status: 'finished', readyAt: NOW - 3000 }),
        item(3, { status: 'unstarted', triage: triage({ immediacy: 'URGENT', severity: 'HIGH' }), ticket: { ...item(3).ticket, sortAt: NOW - 10 } }),
        item(4, { status: 'unstarted', ticket: { ...item(4).ticket, sortAt: NOW - 500 } }),
        item(5, { status: 'done', doneAt: NOW - 60_000 }),
        item(6, { status: 'done', doneAt: NOW - 5_000 }),
        item(7, { status: 'running', runStartedAt: NOW - 9_000, sessions: [session({ id: 's7', workItemId: 7 })] }),
        item(8, { status: 'running', runStartedAt: NOW - 2_000, sessions: [session({ id: 's8', workItemId: 8 })] }),
      ],
      { pool: [pool(9, { ticket: { ...pool(9).ticket, sortAt: NOW - 100 } })] },
    );
    const groups = pageList(readModel(view, NOW, 'C:/vc/windows', LINK_KINDS, WORK_ACTIONS), view);

    for (const group of groups) {
      const orders = group.rows.map((row) => row.order);

      expect([...orders].sort(compare), group.key).toEqual(orders);
    }

    // The values themselves, from the input: a page merges another server's rows by them.
    const orders = Object.fromEntries(groups.map((group) => [group.key, group.rows.map((row) => [row.workItemId ?? `pool ${row.ticketId}`, row.order])]));

    expect(orders['review']).toEqual([
      [2, [NOW - 3000]],
      [1, [NOW - 1000]],
    ]);
    expect(orders['done']).toEqual([
      [6, [-(NOW - 5_000)]],
      [5, [-(NOW - 60_000)]],
    ]);
    // An unrated item counts as rank 2; the urgent one ranks first.
    expect(orders['unstarted']![0]).toEqual([3, [expect.any(Number), NOW - 10]]);
    expect(orders['unstarted']!.slice(1)).toEqual([
      [4, [2, NOW - 500]],
      ['pool 9', [2, NOW - 100]],
    ]);
    // Each group above holds more than one row, so the check compares within each.
    expect(groups.filter((group) => group.rows.length > 1).map((group) => group.key)).toEqual(['review', 'progress', 'unstarted', 'done']);
  });
});

describe('pageProject', () => {
  it('names a project with its managing environment, or none for a key settings do not name', () => {
    const id = '6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f';

    expect(pageProject({ 'acme-storefront': { name: 'ACME Storefront', managedBy: { id, address: 'https://desktop.example.ts.net' } } }, 'acme-storefront')).toEqual({ key: 'acme-storefront', name: 'ACME Storefront', managedBy: id });
    expect(pageProject({ 'home-lab': { name: 'Home lab', managedBy: null } }, 'home-lab')).toEqual({ key: 'home-lab', name: 'Home lab', managedBy: null });
    expect(pageProject({}, 'home-lab')).toBeNull();
  });

  it("carries the tile's color and abbreviation where settings set them", () => {
    expect(pageProject({ contoso: { name: 'Contoso', managedBy: null, color: 'teal', abbreviation: 'CT' } }, 'contoso')).toEqual({ key: 'contoso', name: 'Contoso', managedBy: null, color: 'teal', abbreviation: 'CT' });
  });
});

/** acme's own auto-start is off. */
const projectOn = (project: string) => project !== 'acme';

describe('pageHeader', () => {
  const PROJECTS = { acme: { name: 'ACME', managedBy: null }, contoso: { name: 'Contoso', managedBy: null } };
  const SETTINGS = { projects: PROJECTS, sessions: { autoStart: true } } as never;
  const view = snapshot([], {
    sourceStates: [
      { name: 'acme-board', project: 'acme', kind: 'github', label: 'GitHub', enabled: true },
      { name: 'contoso-desk', project: 'contoso', kind: 'zoho', label: 'Zoho Desk', enabled: false },
    ],
    repos: [{ name: 'acme/app', folder: 'D:/git/acme', project: 'acme' }, { name: 'contoso/app', folder: 'D:/git/contoso', project: 'contoso' }],
    schedules: [{ name: 'nightly', playbook: 'dev:sweep', project: 'contoso' }],
  });
  const projection = readModel(view, NOW, 'C:/vc/windows', LINK_KINDS, WORK_ACTIONS);

  it("carries the notices it is given, and the sources, repositories, schedules, auto-start and name of the project the page shows", () => {
    const notices = [{ id: 'settings', class: 'action' as const, text: 'Settings: settings.json is not valid JSON.', at: 5, dismissible: false }];

    expect(pageHeader(projection, view, notices, SETTINGS, ['contoso'], projectOn)).toEqual({
      notices,
      sources: [{ kind: 'zoho', label: 'Zoho Desk', enabled: false, title: 'contoso-desk: off', sources: [{ name: 'contoso-desk', enabled: false, project: 'contoso' }] }],
      repos: [{ name: 'contoso/app', folder: 'D:/git/contoso', project: 'contoso' }],
      schedules: [{ name: 'nightly', playbook: 'dev:sweep', project: 'contoso' }],
      autoStart: true,
      autoStartAllowed: true,
      harnesses: projection.harnesses,
      project: { key: 'contoso', name: 'Contoso', managedBy: null },
    });
    // Off on this environment, nothing here starts by itself, and the header says so.
    expect(pageHeader(projection, view, [], { projects: PROJECTS, sessions: { autoStart: false } } as never, ['contoso'], projectOn)).toMatchObject({ autoStart: false, autoStartAllowed: false });
    expect(pageHeader(projection, view, [], SETTINGS, ['acme'], projectOn)).toMatchObject({ sources: [{ kind: 'github' }], repos: [{ name: 'acme/app' }], schedules: [], autoStart: false, project: { key: 'acme' } });
  });

  it('shows nothing of a project for a page whose projects this environment does not run', () => {
    expect(pageHeader(projection, view, [], SETTINGS, [], projectOn)).toMatchObject({ sources: [], repos: [], schedules: [], project: null });
  });
});

describe('rowsOf and projectCatalog', () => {
  const acme = item(1, { ticket: { ...item(1).ticket, project: 'acme' }, status: 'in-review', approval: approvalOf(1) });
  const contoso = item(2, { ticket: { ...item(2).ticket, project: 'contoso' } });
  const view = snapshot([acme, contoso]);
  const groups = pageList(readModel(view, NOW, 'C:/vc/windows', LINK_KINDS, WORK_ACTIONS), view);

  it("keeps only the rows of the projects a page shows, each row naming its project", () => {
    expect(rowsOf(groups, ['contoso']).flatMap((group) => group.rows.map((row) => [row.workItemId, row.project]))).toEqual([[2, 'contoso']]);
    expect(rowsOf(groups, []).flatMap((group) => group.rows)).toEqual([]);
  });

  it("lists every project settings name, with whether a row of it is the operator's turn and its auto-start", () => {
    const settings = (autoStart: boolean) => ({ projects: { acme: { name: 'ACME', managedBy: null }, contoso: { name: 'Contoso', managedBy: null } }, sessions: { autoStart } }) as never;

    expect(projectCatalog(settings(true), groups, projectOn)).toEqual([
      { key: 'acme', name: 'ACME', managedBy: null, waiting: true, autoStart: false },
      { key: 'contoso', name: 'Contoso', managedBy: null, waiting: false, autoStart: true },
    ]);
    expect(projectCatalog(settings(false), groups, projectOn).map((one) => one.autoStart)).toEqual([false, false]);
  });
});

describe('pageList pool rows', () => {
  it("lists a pool ticket's row in its group, by its ticket, with Start or Triage again and its menu's other controls", () => {
    const ticket = { ...item(9).ticket, id: 9, pool: true, assigned: false, url: 'https://github.com/o/r/issues/9' };
    const picked = { ticket, triage: triage({ ticketId: 9, workItemId: null, playbook: 'dev:build' }), focus: null, links: [], returned: 0, playbookChoices: ['dev:build', 'dev:fix'], repository: null };
    const failed = { ...picked, ticket: { ...ticket, id: 10 }, triage: triage({ ticketId: 10, workItemId: null, playbook: null, error: 'Triage failed' } as never) };
    const view = snapshot([], { pool: [picked, failed] } as never);
    const projection = readModel(view, NOW, 'C:/vc/windows', LINK_KINDS, WORK_ACTIONS);
    const rows = pageList(projection, view).flatMap((group) => group.rows);
    const nine = rows.find((row) => row.ticketId === 9)!;

    expect(nine).toMatchObject({ workItemId: null, ticketId: 9, title: ticket.title, url: 'https://github.com/o/r/issues/9', main: 'Start', opens: [], history: { ticketId: 9, key: 'gh 109' } });
    expect(nine.actions.map((one) => [one.label, one.group])).toEqual([['Start', 'main'], ['Snooze…', 'state']]);
    const sent: RowOperatorEvent[] = [];
    const run = (id: string, extra: { text?: string; choice?: string } = {}) => runAction(WORK_ACTIONS, actionRowOf(projection, view, { ticketId: 9 })!, id, { until: null, ...extra }, { send: (event) => (sent.push(event), null) });

    expect(run('start')).toBeNull();
    expect(run('start', { text: 'Use staging', choice: 'dev:fix' })).toBeNull();
    expect(sent).toEqual([{ type: 'pick', ticketId: 9 }, { type: 'pick', ticketId: 9, guidance: 'Use staging', playbook: 'dev:fix' }]);
    expect(actionRowOf(projection, view, { ticketId: 1 })).toBeNull();
    expect(rows.find((row) => row.ticketId === 10)?.actions.map((one) => one.label)).toEqual(['Triage again', 'Snooze…']);
  });
});

describe('pageList recorded rows', () => {
  // Done times are local; the recorded rows are in UTC.
  const zone = process.env['TZ'];

  beforeAll(() => {
    process.env['TZ'] = 'UTC';
  });
  afterAll(() => {
    if (zone === undefined) {
      delete process.env['TZ'];
    } else {
      process.env['TZ'] = zone;
    }
  });

  it("matches the recorded page rows, with every row action's offer, group, order and main control", async () => {
    const adhoc = { ...item(22).ticket, source: 'adhoc', sourceKey: '22', url: '' };
    const worktree = { id: 1, ticketId: 21, path: 'D:/git/widgets/.worktrees/121-fix', branch: '121-fix', linkedBy: 'report' as const, linkedAt: 0 };
    const view = snapshot(
      [
        item(21, { status: 'unstarted', playbookChoices: ['dev:develop', 'dev:other'], worktrees: [worktree] }),
        item(22, { status: 'unstarted', playbook: null, taskPrompt: 'Write hello.txt', ticket: adhoc, focus: null }),
        item(23, { status: 'in-review', approval: approvalOf(23, { draft: 'D:/drafts/reply.md' }) }),
        item(24, { sessions: [session({ id: 's24', workItemId: 24, harnessRecord: heldRecord(true) })] }),
        item(25, { status: 'failed', error: 'Setup ended without a worktree.' }),
        item(26, { status: 'done', doneAt: NOW - 60_000, sessions: [session({ id: 's26', workItemId: 26, state: 'ended' })] }),
        item(27, { status: 'done', doneAt: NOW - 120_000, reopenable: false }),
        item(28, { status: 'blocked', ticket: { ...item(28).ticket, snoozed: true, snoozedUntil: NOW + 3_600_000 } }),
        item(29, { status: 'finished', readyAt: NOW - 3 * 3_600_000 }),
        item(30, { status: 'finished', readyAt: NOW - 2 * 3_600_000 }),
        item(31, { status: 'finished', readyAt: NOW - 3_600_000 }),
        item(32, { sessions: [session({ id: 's32', workItemId: 32, harnessRecord: heldRecord(true), state: 'waiting' })] }),
        item(33, { sessions: [session({ id: 's33', workItemId: 33, harnessRecord: heldRecord(true), state: 'starting', shortId: null })] }),
        item(34, { status: 'blocked', leftovers: [4242], sessions: [session({ id: 's34', workItemId: 34, harnessRecord: heldRecord(true), state: 'ended' })] }),
        item(35, { status: 'failed', ticket: { ...item(35).ticket, source: 'schedule', sourceKey: 'cleanup' }, focus: null }),
        item(36, { sessions: [session({ id: 's36', workItemId: 36, state: 'starting', shortId: null })] }),
      ],
      {
        pool: [
          pool(40, { triage: triage({ ticketId: 40, workItemId: null, playbook: 'dev:develop' }), playbookChoices: ['dev:develop', 'dev:other'] }),
          pool(41, { triage: triage({ ticketId: 41, workItemId: null, playbook: null, error: 'Triage timed out.' }) }),
          pool(42, { ticket: { ...pool(42).ticket, snoozed: true, snoozedUntil: NOW + 3_600_000 } }),
          pool(43, { triage: triage({ ticketId: 43, workItemId: null, playbook: null, endedAt: null }) }),
        ],
      },
    );
    const rows = pageList(readModel(view, NOW, 'C:/vc/windows', LINK_KINDS, WORK_ACTIONS), view);

    await expect(`${JSON.stringify(rows, null, 2)}\n`).toMatchFileSnapshot('./fixtures/page-rows.json');
  });
});
