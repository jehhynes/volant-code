import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '@volant/domain/model';
import { announceFolderArtifacts } from '../folderArtifacts.js';
import { migrated } from '../../test/migrated.js';
import { storeOwners } from '../../db/test/owners.js';
import { session } from '../../test/viewFixtures.js';
import type { Store } from '../../db/store.js';

let root: string;
let store: Store;

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'folder-artifacts-')));
  store = migrated.open();
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

/** Writes a file of work item `workItemId`'s artifact folder in `cwd` at `mtime` epoch milliseconds; its real path. */
function put(cwd: string, workItemId: number, name: string, mtime = 1_000_000): string {
  const path = join(cwd, '.wip', 'artifacts', `w${workItemId}`, ...name.split('/'));

  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `# ${name}`);
  utimesSync(path, mtime / 1000, mtime / 1000);

  return path;
}

describe('announceFolderArtifacts', () => {
  /** Runs the move over work items `pending`, with the store's own writes; the lines it logs. */
  function run(pending: number[]): { drafts: boolean; lines: string[]; moved: number[] } {
    const lines: string[] = [];
    const moved: number[] = [];
    const drafts = announceFolderArtifacts({
      conversations: { folderMoves: () => pending.filter((id) => !moved.includes(id)), folderMoved: (id) => moved.push(id), importArtifact: (...args) => store.conversations.importArtifact(...args) },
      sessions: store.sessions,
      work: store.work,
      pageState: store.pageState,
      transaction: (fn) => store.transaction(fn),
      log: (line) => lines.push(line),
    });

    return { drafts, lines, moved };
  }

  it("lists the files the latest session's artifact folder held under their former names, and renames the draft and tabs that named them", () => {
    const early = join(root, 'early');
    const late = join(root, 'late');

    storeOwners(store, [1, 2]);
    store.sessions.insertSession(session({ id: 'a', workItemId: 1, cwd: early, startedAt: 1 }) as Session);
    store.sessions.insertSession(session({ id: 'b', workItemId: 1, cwd: late, startedAt: 2 }) as Session);
    // An earlier session's folder, which the page did not list, a file deeper than <owner>/<file>, and a dotfile stay unlisted.
    put(early, 1, 'chat/old.md');
    const plan = put(late, 1, 'chat/plan.md', 2_000_000);
    const review = put(late, 1, 'review-pr/review.md', 3_000_000);

    put(late, 1, 'chat/plan/shot.png');
    put(late, 1, 'chat/.hidden.md');
    // A file a reply already named keeps its row and takes the name.
    store.conversations.announceArtifact(1, review, 'The review', null, 9_000_000);
    store.work.setApproval({ workItemId: 1, prompt: '/publish', summary: null, draft: 'review-pr/review.md', state: 'none', approved: false });
    store.pageState.setPageTabs(1, { tab: 'artifact:chat/plan.md', closed: [{ path: 'review-pr/review.md', updatedAt: 3_000_000 }, { path: 'chat/gone.md', updatedAt: 1 }] });

    const { drafts, lines, moved } = run([1, 2]);

    expect(store.conversations.artifacts(1)).toEqual([
      { id: 1, path: review, title: 'The review', kind: null, at: 9_000_000, announcedAt: 9_000_000, legacyName: 'review-pr/review.md' },
      { id: expect.any(Number), path: plan, title: null, kind: null, at: 2_000_000, announcedAt: 2_000_000, legacyName: 'chat/plan.md' },
    ]);

    const planId = store.conversations.artifacts(1)[1]!.id;

    expect(store.work.approval(1)?.draft).toBe('@1/review.md');
    expect(store.pageState.pageTabs(1)).toEqual({ tab: `artifact:@${planId}/plan.md`, closed: [{ path: '@1/review.md', updatedAt: 3_000_000 }, { path: 'chat/gone.md', updatedAt: 1 }] });
    expect(drafts).toBe(true);
    // Work item 2 has no session, so no folder: it is moved with nothing to list.
    expect(moved).toEqual([1, 2]);
    expect(store.conversations.artifacts(2)).toEqual([]);
    expect(lines).toEqual([`work item 1: 2 artifacts of ${join(late, '.wip', 'artifacts', 'w1')} listed as announced`]);
  });

  it("points a draft whose file is gone at the file's absolute path, which Open report opens in a file tab, and moves each work item once", () => {
    const cwd = join(root, 'wt');

    storeOwners(store, [1]);
    store.sessions.insertSession(session({ id: 'a', workItemId: 1, cwd }) as Session);
    put(cwd, 1, 'chat/plan.md');
    store.work.setApproval({ workItemId: 1, prompt: '/publish', summary: null, draft: 'review-pr/gone.md', state: 'none', approved: false });

    expect(run([1]).drafts).toBe(true);
    expect(store.work.approval(1)?.draft).toBe(join(cwd, '.wip', 'artifacts', 'w1', 'review-pr', 'gone.md'));
    // Once moved, a file written later into the folder is a draft no reply named.
    put(cwd, 1, 'chat/later.md');
    expect(run([]).drafts).toBe(false);
    expect(store.conversations.artifacts(1).map((one) => one.legacyName)).toEqual(['chat/plan.md']);
  });

  it("reads a work item with no session in its checkout's folder, as the page did", () => {
    const checkout = join(root, 'checkout');

    storeOwners(store, [1]);
    store.work.linkWorktree({ ticketId: store.work.workItem(1)!.ticketId, path: checkout, branch: 'b', linkedBy: 'report', linkedAt: 0 });
    const plan = put(checkout, 1, 'chat/plan.md');

    run([1]);
    expect(store.conversations.artifacts(1).map((one) => [one.path, one.legacyName])).toEqual([[plan, 'chat/plan.md']]);
  });

  it('leaves a folder it cannot read for a later start, rather than marking it moved', () => {
    const cwd = join(root, 'wt');
    const folder = join(cwd, '.wip', 'artifacts', 'w1');

    storeOwners(store, [1]);
    store.sessions.insertSession(session({ id: 'a', workItemId: 1, cwd }) as Session);
    mkdirSync(join(folder, '..'), { recursive: true });

    try {
      // A link to itself, which no read gets through.
      symlinkSync(folder, folder, 'dir');
    } catch (error) {
      // Windows makes a symlink only with Developer Mode or as an administrator.
      if (error instanceof Error && 'code' in error && error.code === 'EPERM') return;
      throw error;
    }

    const { moved, lines } = run([1]);

    expect(moved).toEqual([]);
    expect(lines).toEqual([`work item 1: the artifact folder ${folder} could not be read; its artifacts are listed at a later start`]);
  });

  it('gives a file and a link to it in the folder one artifact, under the name where the file is', () => {
    const cwd = join(root, 'wt');

    storeOwners(store, [1]);
    store.sessions.insertSession(session({ id: 'a', workItemId: 1, cwd }) as Session);
    const plan = put(cwd, 1, 'chat/plan.md');

    try {
      symlinkSync(plan, join(cwd, '.wip', 'artifacts', 'w1', 'chat', 'alias.md'), 'file');
    } catch (error) {
      // Windows makes a file symlink only with Developer Mode or as an administrator.
      if (error instanceof Error && 'code' in error && error.code === 'EPERM') return;
      throw error;
    }

    store.pageState.setPageTabs(1, { tab: 'artifact:chat/alias.md', closed: [] });
    run([1]);
    expect(store.conversations.artifacts(1).map((one) => [one.path, one.legacyName])).toEqual([[plan, 'chat/plan.md']]);
    expect(store.pageState.pageTabs(1)?.tab).toBe(`artifact:@${store.conversations.artifacts(1)[0]!.id}/plan.md`);
  });
});
