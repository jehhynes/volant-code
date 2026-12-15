import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { LATE_WATCH_MS } from '@volant/core/watchRules';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnnouncedArtifacts, ARTIFACT_NAME, artifactFile, artifactType, parseArtifact } from '../artifacts.js';
import type { Artifact } from '../artifacts.js';

let root: string;
let lists: AnnouncedArtifacts[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'artifacts-'));
  lists = [];
});

afterEach(() => {
  for (const list of lists) {
    list.close();
  }

  rmSync(root, { recursive: true, force: true });
});

type Change = { artifact: Artifact } | { path: string; removed: true };

/** An announced entry with no title, kind or former name, announced at 1 s, unless given. */
const entryOf = (one: { id: number; path: string; title?: string | null; kind?: string | null; announcedAt?: number; legacyName?: string | null }) => ({ title: null, kind: null, announcedAt: 1_000, legacyName: null, ...one });


describe('artifact files', () => {
  it('reads kind and title from front matter, else the first heading, an HTML title or the file name', () => {
    expect(parseArtifact('---\nkind: plan\ntitle: "How artifacts reach the view"\n---\n# Other', 'plan-feature/plan.md')).toEqual({ owner: 'plan-feature', kind: 'plan', title: 'How artifacts reach the view' });
    expect(parseArtifact('Intro\n# Speech engines\n', 'chat/comparison-speech.md')).toEqual({ owner: 'chat', kind: 'comparison', title: 'Speech engines' });
    expect(parseArtifact('<html><head><title>Voices</title></head></html>', 'chat/report-voices.html')).toEqual({ owner: 'chat', kind: 'report', title: 'Voices' });
    expect(parseArtifact('', 'chat/2026-shot.png')).toEqual({ owner: 'chat', kind: 'note', title: '2026-shot' });
    // Sessions write no front matter now: a Markdown file with no heading is titled by its name.
    expect(parseArtifact('Notes with no heading.\n## A subheading\n', 'chat/speech-engines.md')).toMatchObject({ title: 'speech-engines' });
  });

  it('types a file by its extension, and anything else as a file', () => {
    expect(['a.md', 'a.MARKDOWN', 'a.htm', 'a.svg', 'a.wav', 'a.webm', 'a.pdf', 'a'].map(artifactType)).toEqual(['markdown', 'markdown', 'html', 'image', 'audio', 'video', 'file', 'file']);
  });
});

describe('AnnouncedArtifacts', () => {
  function external(entries: Array<{ id: number; path: string; title?: string | null; kind?: string | null; announcedAt?: number; legacyName?: string | null }>, rescanMs = 40) {
    const changes: Change[] = [];
    const list = new AnnouncedArtifacts(entries.map(entryOf), { onChange: (change) => changes.push(change), now: () => 9_000_000, log: () => {}, pollMs: 40, rescanMs, settleMs: 20 });

    lists.push(list);

    return { list, changes };
  }

  it("lists each named file with its type, the tag's title and kind or the file's own, and its time, by a name no folder artifact has", () => {
    const real = realpathSync.native(root);
    const report = join(real, 'research', 'report', 'summary.md');

    mkdirSync(join(report, '..'), { recursive: true });
    writeFileSync(report, '---\nkind: research\ntitle: Speech engines\n---\n# Other');
    utimesSync(report, 2_000, 2_000);
    writeFileSync(join(real, 'page.html'), '<title>A page</title>');
    utimesSync(join(real, 'page.html'), 3_000, 3_000);

    const { list } = external([{ id: 4, path: report }, { id: 5, path: join(real, 'page.html'), title: 'Tagged', kind: 'demo' }, { id: 6, path: join(real, 'missing.md') }]);

    expect(list.list()).toEqual([
      { path: '@5/page.html', owner: basename(real), kind: 'demo', title: 'Tagged', ext: 'html', type: 'html', updatedAt: 3_000_000, file: join(real, 'page.html').replaceAll('\\', '/'), announcedAt: 1_000 },
      { path: '@4/summary.md', owner: 'report', kind: 'research', title: 'Speech engines', ext: 'md', type: 'markdown', updatedAt: 2_000_000, file: report.replaceAll('\\', '/'), announcedAt: 1_000 },
    ]);
    expect(list.entry(4)?.path).toBe(report);
    expect(list.entry(6)).toBeNull();
    expect(list.at(report)?.id).toBe(4);
    expect(list.at(join(real, 'missing.md'))).toBeNull();
    expect(ARTIFACT_NAME.test('chat/plan.md')).toBe(false);
  });

  it('publishes a change, a removal when the file goes and its return, and a file named later', async () => {
    const real = realpathSync.native(root);
    const file = join(real, 'notes.md');

    writeFileSync(file, '# First');
    utimesSync(file, 2_000, 2_000);

    const { list, changes } = external([{ id: 1, path: file }]);

    writeFileSync(file, '# Second');
    utimesSync(file, 2_500, 2_500);
    await vi.waitFor(() => expect(changes.at(-1)).toEqual({ artifact: expect.objectContaining({ path: '@1/notes.md', title: 'Second', updatedAt: 2_500_000 }) }));
    rmSync(file);
    await vi.waitFor(() => expect(changes.at(-1)).toEqual({ path: '@1/notes.md', removed: true }));
    expect(list.list()).toEqual([]);
    writeFileSync(file, '# Back');
    await vi.waitFor(() => expect(changes.at(-1)).toEqual({ artifact: expect.objectContaining({ title: 'Back' }) }));

    const later = join(real, 'later.png');

    writeFileSync(later, '');
    list.set([entryOf({ id: 1, path: file }), entryOf({ id: 2, path: later })]);
    expect(changes.at(-1)).toEqual({ artifact: expect.objectContaining({ path: '@2/later.png', type: 'image', kind: 'later' }) });
    list.set([entryOf({ id: 2, path: later })]);
    expect(changes.at(-1)).toEqual({ path: '@1/notes.md', removed: true });
  });

  it('lists no file whose path became a link, or that lies in a .git folder', () => {
    const real = realpathSync.native(root);

    mkdirSync(join(real, '.git'));
    writeFileSync(join(real, '.git', 'config'), '');
    writeFileSync(join(real, 'target.md'), '');
    symlinkSync(join(real, 'target.md'), join(real, 'link.md'), 'file');

    expect(external([{ id: 1, path: join(real, '.git', 'config') }, { id: 2, path: join(real, 'link.md') }]).list.list()).toEqual([]);
  });

  it("reads the artifact's own file and any file under the folder it is in, never .git, a dot or parent segment, a Windows alias, or a link out", async () => {
    const real = realpathSync.native(root);
    const entry = entryOf({ id: 1, path: join(real, 'report.html') });

    mkdirSync(join(real, 'report', 'img'), { recursive: true });
    writeFileSync(entry.path, '');
    writeFileSync(join(real, 'report', 'img', 'a.png'), '');
    writeFileSync(join(real, 'secret.txt'), '');

    expect(artifactFile(entry, 'report.html')).toBe(entry.path);
    expect(artifactFile(entry, 'report/img/a.png')).toBe(join(real, 'report', 'img', 'a.png'));
    // The operator's decision: the whole folder the file is in, as an HTML report's screenshots/ beside it.
    expect(artifactFile(entry, 'secret.txt')).toBe(join(real, 'secret.txt'));
    expect(artifactFile(entry, 'other/a.png')).toBeNull();
    expect(artifactFile(entry, 'report/../secret.txt')).toBeNull();
    expect(artifactFile(entry, '../outside.txt')).toBeNull();
    expect(artifactFile(entry, 'report/.hidden')).toBeNull();
    expect(artifactFile(entry, 'report/img/a.png.')).toBeNull();
    expect(artifactFile(entry, 'report/img/NUL.png')).toBeNull();
    // A .git folder is never read, by its name or through a junction to it.
    mkdirSync(join(real, '.git'));
    writeFileSync(join(real, '.git', 'config'), '');
    symlinkSync(join(real, '.git'), join(real, 'repo'), 'junction');
    expect(artifactFile(entry, '.git/config')).toBeNull();
    expect(artifactFile(entry, 'repo/config')).toBeNull();
    // An NTFS stream, a backslash or a control character is no file it uses.
    expect(artifactFile(entry, 'report/img/a.png:x')).toBeNull();
    expect(artifactFile(entry, 'report/img\\a.png')).toBeNull();
    expect(artifactFile(entry, 'report/img/\x01a.png')).toBeNull();

    // A stem folder that is a junction out of the file's own folder serves nothing of where it leads.
    const away = mkdtempSync(join(tmpdir(), 'artifacts-away-'));

    try {
      writeFileSync(join(away, 'keys.json'), '{}');
      rmSync(join(real, 'report'), { recursive: true });
      symlinkSync(away, join(real, 'report'), 'junction');
      expect(artifactFile(entry, 'report/keys.json')).toBeNull();

      // Nor does its version read where the junction leads.
      const { list, changes } = external([entry]);

      writeFileSync(join(away, 'keys.json'), '{"changed": true}');
      await new Promise((done) => setTimeout(done, 150));
      expect(changes).toEqual([]);
      expect(list.list()).toHaveLength(1);
    } finally {
      rmSync(join(real, 'report'), { force: true, recursive: false });
      rmSync(away, { recursive: true, force: true });
    }
  });

  it("reads a used file whose name has spaces, # or other letters, and no stream, backslash, trailing dot or space, empty or dot segment, or Windows device", () => {
    const real = realpathSync.native(root);
    const entry = entryOf({ id: 1, path: join(real, 'report.html') });

    mkdirSync(join(real, 'report'), { recursive: true });
    writeFileSync(entry.path, '');
    writeFileSync(join(real, 'report', 'my shot #1 (é).png'), 'png');
    writeFileSync(join(real, 'report', 'a.png'), 'png');

    expect(artifactFile(entry, 'report/my shot #1 (é).png')).toBe(join(real, 'report', 'my shot #1 (é).png'));

    for (const name of ['report/a.png:x', 'report\\a.png', 'report\\..\\..\\w1/notes.md', 'report/a.png.', 'report/a.png ', 'report/NUL.png', 'report/con', 'report/COM1.txt', './report/a.png', 'report/./a.png', 'report//a.png', 'report/\x01a.png']) {
      expect(artifactFile(entry, name), name).toBeNull();
    }
  });

  it('ignores a named file rewritten with the same bytes and a new time, and reads one with different bytes', async () => {
    const real = realpathSync.native(root);
    const file = join(real, 'notes.md');

    writeFileSync(file, '# Same');
    utimesSync(file, 2_000, 2_000);

    const { list, changes } = external([{ id: 1, path: file }]);

    writeFileSync(file, '# Same');
    utimesSync(file, 3_000, 3_000);
    await new Promise((done) => setTimeout(done, 200));
    expect(changes).toEqual([]);
    expect(list.list()[0]!.updatedAt).toBe(2_000_000);
    writeFileSync(file, '# Changed');
    await vi.waitFor(() => expect(changes.at(-1)).toEqual({ artifact: expect.objectContaining({ title: 'Changed' }) }));
  });

  it("reads a tag's new title and kind on a named file rewritten with the same bytes, though the two would join to the same text", async () => {
    const real = realpathSync.native(root);
    const file = join(real, 'notes.md');

    writeFileSync(file, '# Same');
    utimesSync(file, 2_000, 2_000);

    const { list, changes } = external([{ id: 1, path: file, title: 'A:B', kind: 'C' }]);

    writeFileSync(file, '# Same');
    utimesSync(file, 3_000, 3_000);
    list.set([entryOf({ id: 1, path: file, title: 'A', kind: 'B:C' })]);
    await vi.waitFor(() => expect(changes.at(-1)).toEqual({ artifact: expect.objectContaining({ title: 'A', kind: 'B:C' }) }));
    expect(list.list()[0]).toMatchObject({ title: 'A', kind: 'B:C' });
  });

  it('marks an artifact changed when a file in the folder named after its stem changes, its own file unchanged', async () => {
    const real = realpathSync.native(root);
    const page = join(real, 'page.html');

    mkdirSync(join(real, 'page', 'img'), { recursive: true });
    writeFileSync(page, '<title>Page</title>');
    writeFileSync(join(real, 'page', 'img', 'a.png'), 'one');

    const { list, changes } = external([{ id: 1, path: page }]);
    const before = list.list()[0]!.updatedAt;

    writeFileSync(join(real, 'page', 'img', 'a.png'), 'two, longer');
    await vi.waitFor(() => expect(changes.at(-1)).toEqual({ artifact: expect.objectContaining({ path: '@1/page.html' }) }));
    expect(list.list()[0]!.updatedAt).toBeGreaterThan(before);
  });
});

describe('an artifact whose folder changes', () => {
  it('serves nothing once the folder its file was announced in is replaced by a link elsewhere', () => {
    const real = realpathSync.native(root);
    const entry = entryOf({ id: 1, path: join(real, 'plans', 'page.html') });

    mkdirSync(join(real, 'plans'));
    writeFileSync(entry.path, '<title>Page</title>');
    expect(artifactFile(entry, 'page.html')).toBe(entry.path);

    // The folder moves away and a junction of its name leads to another folder holding a file of the same name.
    mkdirSync(join(real, 'other'));
    writeFileSync(join(real, 'other', 'page.html'), 'not the page');
    rmSync(join(real, 'plans'), { recursive: true });
    symlinkSync(join(real, 'other'), join(real, 'plans'), 'junction');
    expect(artifactFile(entry, 'page.html')).toBeNull();
  });

  it('reads a change scheduled before the entries were read again from the store', async () => {
    const real = realpathSync.native(root);
    const file = join(real, 'notes.md');

    writeFileSync(file, '# One');
    utimesSync(file, 2_000, 2_000);

    const changes: Change[] = [];
    const list = new AnnouncedArtifacts([entryOf({ id: 1, path: file })], { onChange: (change) => changes.push(change), now: () => 9_000_000, log: () => {}, settleMs: 100, pollMs: 1_000_000, rescanMs: 1_000_000 });

    lists.push(list);
    writeFileSync(file, '# Two');
    // Another artifact announced meanwhile: the store's entries come as new objects.
    list.set([entryOf({ id: 1, path: file }), entryOf({ id: 2, path: join(real, 'missing.md') })]);
    await vi.waitFor(() => expect(changes.at(-1)).toEqual({ artifact: expect.objectContaining({ title: 'Two' }) }));
  });

  it('reads the files a late-starting watch covers again LATE_WATCH_MS after it starts, for a change or removal made as it started', () => {
    const real = realpathSync.native(root);
    const notes = join(real, 'notes.md');
    const report = join(real, 'report', 'summary.md');

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });

    try {
      const opened = (late: boolean) => {
        mkdirSync(join(report, '..'), { recursive: true });
        writeFileSync(notes, '# One');
        writeFileSync(report, '# Report');
        utimesSync(notes, 2_000, 2_000);

        const changes: Change[] = [];
        const list = new AnnouncedArtifacts([entryOf({ id: 1, path: notes })], { onChange: (change) => changes.push(change), now: () => 9_000_000, log: () => {}, watchStartsLate: late });

        lists.push(list);
        // Announced later, in a folder not yet watched.
        list.set([entryOf({ id: 1, path: notes }), entryOf({ id: 2, path: report })]);
        expect(changes).toEqual([{ artifact: expect.objectContaining({ path: '@2/summary.md' }) }]);
        changes.length = 0;
        // No watch event reaches the list while the test holds the event loop, as none does from a macOS watch that has not started.
        writeFileSync(notes, '# Two');
        utimesSync(notes, 2_500, 2_500);
        rmSync(report);

        return { list, changes };
      };

      const late = opened(true);

      vi.advanceTimersByTime(LATE_WATCH_MS - 1);
      expect(late.changes).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(late.changes).toEqual([{ artifact: expect.objectContaining({ path: '@1/notes.md', title: 'Two' }) }, { path: '@2/summary.md', removed: true }]);
      late.list.close();

      const live = opened(false);

      vi.advanceTimersByTime(LATE_WATCH_MS);
      expect(live.changes).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('AnnouncedArtifacts, announced again', () => {
  it('publishes a new announcement, title or former name without a new version, and names the former name as `was`', async () => {
    const real = realpathSync.native(root);
    const file = join(real, 'notes.md');

    writeFileSync(file, '# Notes');
    utimesSync(file, 2_000, 2_000);

    const changes: Change[] = [];
    const list = new AnnouncedArtifacts([entryOf({ id: 1, path: file, legacyName: 'chat/notes.md' })], { onChange: (change) => changes.push(change), now: () => 9_000_000, log: () => {}, settleMs: 20 });

    lists.push(list);
    expect(list.list()[0]).toMatchObject({ path: '@1/notes.md', owner: 'chat', was: 'chat/notes.md', announcedAt: 1_000, updatedAt: 2_000_000 });
    list.set([entryOf({ id: 1, path: file, legacyName: 'chat/notes.md', announcedAt: 5_000 })]);
    expect(changes).toEqual([{ artifact: expect.objectContaining({ path: '@1/notes.md', announcedAt: 5_000, updatedAt: 2_000_000 }) }]);
    // The same entries again read nothing.
    list.set([entryOf({ id: 1, path: file, legacyName: 'chat/notes.md', announcedAt: 5_000 })]);
    expect(changes).toHaveLength(1);
  });
});
