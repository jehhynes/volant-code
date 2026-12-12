import { describe, expect, it } from 'vitest';
import { listedRow, readModel } from '../../read-model/readModel.js';
import { approvalOf, item, NOW, snapshot } from '../../test/viewFixtures.js';
import { join } from 'node:path';
import { draftFile, pageOpens, rowOpenUrl, tabUrl } from '../pageOpens.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';

describe('page opens', () => {
  const WINDOWS = 'C:/vc/windows';
  const rowOf = (one: ReturnType<typeof item>) => listedRow(readModel(snapshot([one]), NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), { workItemId: one.id })!;
  const window = { name: 'gh-o-r-101', folders: ['D:/git/wt/101'], title: 'gh 101', file: 'C:/vc/windows/gh-o-r-101.code-workspace' };

  it("offers Open in VS Code for a row with a window, then the row's Open report with its draft's artifact, never History or Open changes", () => {
    const worktree = { id: 1, ticketId: 1, path: 'D:/git/wt/101', branch: '101', linkedBy: 'report' as const, linkedAt: 0 };
    const review = rowOf(item(1, { status: 'awaiting-approval', worktrees: [worktree], approval: approvalOf(1, { draft: 'review-pr/review.md' }) }));

    expect(review.opens).toEqual([{ label: 'Open in VS Code', icon: 'vscode' }, { label: 'Open report', icon: 'symbol-file', artifact: 'review-pr/review.md' }]);
    expect(pageOpens(window, '@4/reply.md')).toEqual([{ label: 'Open in VS Code', icon: 'vscode' }, { label: 'Open report', icon: 'symbol-file', artifact: '@4/reply.md' }]);
    // A draft stored as a file path, whose file was gone at the server's start, opens as that file.
    expect(pageOpens(window, 'D:/r.md')).toEqual([{ label: 'Open in VS Code', icon: 'vscode' }, { label: 'Open report', icon: 'symbol-file', file: 'D:/r.md' }]);
    expect(pageOpens(window, '/home/ada/r.md')).toEqual([{ label: 'Open in VS Code', icon: 'vscode' }, { label: 'Open report', icon: 'symbol-file', file: '/home/ada/r.md' }]);

    // A row with no window, or a window with no workspace file, opens nothing in VS Code, and still opens its report on the page.
    expect(pageOpens(null, 'chat/reply.md')).toEqual([{ label: 'Open report', icon: 'symbol-file', artifact: 'chat/reply.md' }]);
    expect(pageOpens({ ...window, file: null }, null)).toEqual([]);
    expect(pageOpens(window, '')).toEqual([{ label: 'Open in VS Code', icon: 'vscode' }]);
    // A row that is not awaiting approval has no report.
    expect(rowOf(item(1, { worktrees: [worktree], approval: approvalOf(1, { draft: 'review-pr/review.md' }) })).opens).toEqual([{ label: 'Open in VS Code', icon: 'vscode' }]);
    // A draft's artifact goes with its file, which the page opens once the artifact is gone; a draft stored as a path is its own file.
    expect(rowOf(item(1, { status: 'awaiting-approval', approval: approvalOf(1, { draft: '@4/reply.md' }), draftFile: 'D:/drafts/reply.md' })).opens).toEqual([{ label: 'Open report', icon: 'symbol-file', artifact: '@4/reply.md', file: 'D:/drafts/reply.md' }]);
    expect(pageOpens(null, 'D:/r.md', 'D:/other.md')).toEqual([{ label: 'Open report', icon: 'symbol-file', file: 'D:/r.md' }]);
  });

  it("finds a draft artifact's file: an external artifact's kept path by its ID, or its place in the artifact folder of the latest session's folder", () => {
    const external = [{ id: 3, path: 'D:/elsewhere/notes.md' }, { id: 4, path: 'D:/drafts/reply.md' }];

    expect(draftFile('@4/reply.md', 7, 'D:/git/wt', external)).toBe('D:/drafts/reply.md');
    expect(draftFile('review-pr/review.md', 7, 'D:/git/wt', external)).toBe(join('D:/git/wt', '.wip', 'artifacts', 'w7', 'review-pr', 'review.md'));
    // An external artifact not kept, a folder artifact with no session folder, or a draft that names no artifact has no file.
    expect(draftFile('@9/reply.md', 7, 'D:/git/wt', external)).toBeNull();
    expect(draftFile('review-pr/review.md', 7, null, external)).toBeNull();
    expect(draftFile('D:/r.md', 7, 'D:/git/wt', external)).toBeNull();
  });

  it("opens only the row's own http or https ticket URL or link, unchanged but for the URL parser's form", () => {
    const row = { url: 'https://github.com/o/r/issues/1', links: [{ url: 'https://example.test/a?b=1#top' }, { url: 'javascript:alert(1)' }, { url: 'file:///C:/x' }] };

    expect(rowOpenUrl(row, 'https://github.com/o/r/issues/1')).toBe('https://github.com/o/r/issues/1');
    expect(rowOpenUrl(row, 'https://example.test/a?b=1#top')).toBe('https://example.test/a?b=1#top');
    // A link the row holds but that is not http or https, or a URL the row does not hold, never opens.
    expect(rowOpenUrl(row, 'javascript:alert(1)')).toBeNull();
    expect(rowOpenUrl(row, 'file:///C:/x')).toBeNull();
    expect(rowOpenUrl(row, 'https://evil.test/')).toBeNull();
    expect(rowOpenUrl({ url: '', links: [] }, '')).toBeNull();
    // The parser's form goes out, so a space or quote cannot split the browser's argument.
    expect(tabUrl('https://example.test/a b"c')).toBe('https://example.test/a%20b%22c');
    expect(tabUrl('https://example.test/?q=1#x')).toBe('https://example.test/?q=1#x');
    expect(tabUrl('not a url')).toBeNull();
  });
});
