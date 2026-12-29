import { describe, expect, it } from 'vitest';
import { Rig, issue } from '../../flow/test/flowRig.js';
import { buildSnapshot } from '../../read-model/snapshot.js';
import { listedRow, readModel } from '../../read-model/readModel.js';
import { inputs } from '../../read-model/test/snapshotFixtures.js';
import { BUILT_IN_HARNESSES } from '../../test/harnesses.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';
import { historyView } from '../../read-model/history.js';
import { HISTORY_HARNESSES } from '../../test/viewFixtures.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

/** The work item's row as the page lists it now. */
function rowOf(h: Rig, id: number) {
  const snapshot = buildSnapshot(h.store, { ...inputs(), settings: h.settings, playbooks: [...h.playbooks], now: h.now }, BUILT_IN_HARNESSES);

  return listedRow(readModel(snapshot, h.now, 'C:/w', LINK_KINDS, WORK_ACTIONS), { workItemId: id })!;
}

describe('Customize', () => {
  it("shows the name in place of the ticket's title, with the ticket's title beside it, and keeps it while a poll changes the ticket's title", () => {
    const h = new Rig();
    h.poll(issue('1'));

    expect(h.send({ type: 'customize', workItemId: 1, name: '  Inbox badge  ' }).refused).toBeNull();
    expect(h.item(1).name).toBe('Inbox badge');
    expect(rowOf(h, 1)).toMatchObject({ title: 'Inbox badge', sourceTitle: 'Issue 1' });

    h.poll({ ...issue('1'), title: 'Badge counts archived threads' });

    expect(h.store.work.ticket(1)?.title).toBe('Badge counts archived threads');
    expect(rowOf(h, 1)).toMatchObject({ title: 'Inbox badge', sourceTitle: 'Badge counts archived threads' });
    expect(rowOf(h, 1).search).toMatch(/^Inbox badge · Badge counts archived threads · /);
  });

  it("clears the name with null, a blank name or the ticket's own title, so the ticket's title shows and follows the source again", () => {
    const h = new Rig();
    h.poll(issue('1'));

    for (const name of [null, '   ', 'Issue 1']) {
      h.act({ type: 'customize', workItemId: 1, name: 'Mine' });
      expect(h.send({ type: 'customize', workItemId: 1, name }).refused).toBeNull();
      expect(h.item(1).name).toBeNull();
    }

    h.poll({ ...issue('1'), title: 'Renamed at the source' });

    const row = rowOf(h, 1);

    expect([row.title, 'sourceTitle' in row]).toEqual(['Renamed at the source', false]);
  });

  it('refuses a name over 120 characters, one of several lines, or an unknown work item, and changes nothing', () => {
    const h = new Rig();
    h.poll(issue('1'));
    h.act({ type: 'customize', workItemId: 1, name: 'Mine' });

    expect(h.send({ type: 'customize', workItemId: 1, name: 'x'.repeat(121) }).refused).toBe('The name can have at most 120 characters.');
    expect(h.send({ type: 'customize', workItemId: 1, name: 'One\nTwo' }).refused).toBe('Write the name on one line.');
    expect(h.send({ type: 'customize', workItemId: 9, name: 'Mine' }).refused).toBe('Unknown work item 9.');
    expect(h.item(1).name).toBe('Mine');
    expect(h.send({ type: 'customize', workItemId: 1, name: 'x'.repeat(120) }).refused).toBeNull();
  });

  it("keeps a standalone session's name over its harness's titles, and shows the harness's title again once cleared", () => {
    const h = new Rig();
    h.act({ type: 'new-session', repoRoot: 'D:/git/widgets-app', harness: 'codex', prompt: 'Find the badge bug' });
    h.act({ type: 'customize', workItemId: 1, name: 'Badge' });
    h.act({ type: 'conversation-title', workItemId: 1, text: 'Inbox badge fix', origin: 'harness-manual' });

    expect(rowOf(h, 1)).toMatchObject({ title: 'Badge', sourceTitle: 'Inbox badge fix' });

    h.act({ type: 'customize', workItemId: 1, name: null });

    expect(rowOf(h, 1).title).toBe('Inbox badge fix');
  });

  it('records each rename in History as yours, with the name, and the cleared name', () => {
    const h = new Rig();
    h.poll(issue('1'));
    h.act({ type: 'customize', workItemId: 1, name: 'Inbox badge' });
    h.act({ type: 'customize', workItemId: 1, name: null });

    expect(h.store.ticketHistory(1)!.events.filter((event) => event.type === 'customize')).toMatchObject([
      { actor: 'operator', workItemId: 1, fact: { type: 'customized', name: 'Inbox badge' } },
      { actor: 'operator', workItemId: 1, fact: { type: 'customized', name: null } },
    ]);

    // The name's own change is not listed again under the line that says it, and History's head shows the name while it is set.
    const view = historyView(h.store.ticketHistory(1)!, h.now, HISTORY_HARNESSES, BUILT_IN_KEY_LABELS);
    const renames = view.sections.flatMap((section) => section.entries).filter((entry) => entry.icon === 'edit');

    expect(renames.map((entry) => [entry.text, entry.detail, entry.lines])).toEqual([
      ['You renamed the work item', 'Inbox badge', []],
      ['You cleared the work item\'s name', null, []],
    ]);
    expect(view.title).toBe('Issue 1');

    h.act({ type: 'customize', workItemId: 1, name: 'Inbox badge' });
    expect(historyView(h.store.ticketHistory(1)!, h.now, HISTORY_HARNESSES, BUILT_IN_KEY_LABELS).title).toBe('Inbox badge');
  });

  it("shows the icon's shapes on the tile in its color, gray without one, and a color alone on a tile with no icon", () => {
    const h = new Rig();
    h.poll(issue('1'));

    expect('tile' in rowOf(h, 1)).toBe(false);

    h.act({ type: 'customize', workItemId: 1, icon: 'rocket' });
    const rocket = rowOf(h, 1).tile;

    expect(rocket?.color).toBe('gray');
    expect(rocket?.icon?.length).toBeGreaterThan(0);
    expect(rocket?.icon?.every(([tag, attributes]) => tag === 'path' && typeof attributes['d'] === 'string')).toBe(true);

    h.act({ type: 'customize', workItemId: 1, icon: null, color: 'teal' });
    expect(rowOf(h, 1).tile).toEqual({ icon: null, letter: null, color: 'teal' });
  });

  it('shows a letter on the tile in place of the icon, kept to two characters in capitals, and an icon in place of the letter', () => {
    const h = new Rig();
    h.poll(issue('1'));
    h.act({ type: 'customize', workItemId: 1, icon: 'rocket', color: 'green' });

    h.act({ type: 'customize', workItemId: 1, letter: ' v2x ' });
    expect(rowOf(h, 1).tile).toEqual({ icon: null, letter: 'V2', color: 'green' });
    expect(h.item(1)).toMatchObject({ icon: null, letter: 'V2' });

    h.act({ type: 'customize', workItemId: 1, icon: 'bug' });
    expect(h.item(1)).toMatchObject({ icon: 'bug', letter: null });
    expect(h.send({ type: 'customize', workItemId: 1, icon: 'rocket', letter: 'R' }).refused).toBe('Choose an icon or a letter, not both.');

    h.act({ type: 'customize', workItemId: 1, icon: null, letter: 'R', color: null });
    expect(rowOf(h, 1).tile).toEqual({ icon: null, letter: 'R', color: 'gray' });
  });

  it('refuses an icon the page has not, and a color outside the list, and changes nothing', () => {
    const h = new Rig();
    h.poll(issue('1'));

    expect(h.send({ type: 'customize', workItemId: 1, icon: 'not-an-icon' }).refused).toBe('There is no icon named not-an-icon.');
    expect(h.send({ type: 'customize', workItemId: 1, color: 'orange', icon: 'bug' }).refused).toBe('Choose one of the offered colors.');
    expect(h.item(1)).toMatchObject({ icon: null, color: null });
  });

  it('pins up to five work items, in the order pinned, refuses a sixth, and takes it once another is unpinned', () => {
    const h = new Rig();

    h.poll(...['1', '2', '3', '4', '5', '6'].map((n) => issue(n)));
    for (const id of [3, 1, 5, 2, 4]) {
      h.now += 1_000;
      expect(h.send({ type: 'customize', workItemId: id, letter: String(id), pinned: true }).refused).toBeNull();
    }

    expect(h.store.work.pinnedWorkItems()).toEqual([3, 1, 5, 2, 4]);
    expect(h.send({ type: 'customize', workItemId: 6, letter: '6', pinned: true }).refused).toBe('At most 5 work items can be pinned. First unpin a work item.');
    expect(h.item(6).pinnedAt).toBeNull();

    h.act({ type: 'customize', workItemId: 1, pinned: false });
    h.now += 1_000;
    h.act({ type: 'customize', workItemId: 6, letter: '6', pinned: true });

    expect(h.store.work.pinnedWorkItems()).toEqual([3, 5, 2, 4, 6]);
    expect(rowOf(h, 6).pinnedAt).toBe(h.item(6).pinnedAt);
    expect('pinnedAt' in rowOf(h, 1)).toBe(false);
  });

  it('keeps a work item pinned and listed once it is done, and drops the pin with a deleted work item', () => {
    const h = new Rig();
    h.poll(issue('1'), issue('2'));
    h.act({ type: 'customize', workItemId: 1, letter: '1', pinned: true });
    h.act({ type: 'customize', workItemId: 2, letter: '2', pinned: true });
    h.act({ type: 'mark-done', workItemId: 1 });
    // Weeks later, past Done's listed weeks.
    h.now += 60 * 86_400_000;

    expect(h.item(1)).toMatchObject({ status: 'done' });
    expect(rowOf(h, 1).pinnedAt).toBe(h.item(1).pinnedAt);

    h.act({ type: 'delete', workItemId: 2 });

    expect(h.store.work.pinnedWorkItems()).toEqual([1]);
  });

  it('refuses a pin without an icon or a letter, and a pinned work item without its tile', () => {
    const h = new Rig();

    h.poll(issue('1'));
    expect(h.send({ type: 'customize', workItemId: 1, color: 'green', pinned: true }).refused).toBe('Choose an icon or a letter to pin a work item.');
    expect(h.item(1)).toMatchObject({ pinnedAt: null, color: null });
    h.act({ type: 'customize', workItemId: 1, icon: 'rocket', pinned: true });
    expect(h.send({ type: 'customize', workItemId: 1, icon: null }).refused).toBe('Choose an icon or a letter to pin a work item.');
    expect(h.item(1)).toMatchObject({ icon: 'rocket', pinnedAt: h.now });
  });

  it('records a pin and a whole customize in History as yours', () => {
    const h = new Rig();
    h.poll(issue('1'));
    h.act({ type: 'customize', workItemId: 1, name: 'Release', icon: 'rocket', color: 'green' });
    h.act({ type: 'customize', workItemId: 1, pinned: true });
    h.act({ type: 'customize', workItemId: 1, icon: null, letter: 'r' });

    const view = historyView(h.store.ticketHistory(1)!, h.now, HISTORY_HARNESSES, BUILT_IN_KEY_LABELS);
    const entries = view.sections.flatMap((section) => section.entries).filter((entry) => entry.icon === 'pinned' || entry.icon === 'symbol-color');

    expect(entries.map((entry) => [entry.text, entry.detail, entry.lines])).toEqual([
      ['You customized the work item', 'Name: Release · Icon: rocket · Color: green', []],
      ['You pinned the work item', null, []],
      ['You customized the work item', 'Icon: none · Letter: R', []],
    ]);
  });
});
