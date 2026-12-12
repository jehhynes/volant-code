import { describe, expect, it } from 'vitest';
import { ARCHIVE_KEEP, archivedArtifacts, byActivity, byChange, closedArtifacts, openArtifactsSeen, openedArtifact, parseArtifactsSeen, unreadArtifacts } from '../artifactState.js';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';

const artifact = (index: number): ArtifactView => ({ path: `chat/a${index}.md`, owner: 'chat', kind: 'note', title: `Note ${index}`, ext: 'md', type: 'markdown', updatedAt: 1_000 + index });
const eight = [0, 1, 2, 3, 4, 5, 6, 7].map(artifact);
describe('closedArtifacts', () => {
  it('counts an artifact closed at its version, and open again once a newer version comes', () => {
    expect([...closedArtifacts(eight, [{ path: 'chat/a1.md', updatedAt: 1_001 }, { path: 'chat/a2.md', updatedAt: 900 }, { path: 'chat/gone.md', updatedAt: 1 }])]).toEqual(['chat/a1.md']);
  });
});

describe('the artifact versions this device showed', () => {
  it('reads the readable entries of what was kept, none of an earlier list of paths, and none from nothing or something unreadable', () => {
    expect(parseArtifactsSeen(JSON.stringify({ '1': { 'chat/a1.md': 1_001 }, '2': 'bad', '3': [4], '4': { 'chat/a1.md': 'x' }, '5': ['chat/a5.md'] }))).toEqual({ '1': { 'chat/a1.md': 1_001 } });
    expect(parseArtifactsSeen(null)).toEqual({});
    expect(parseArtifactsSeen('{')).toEqual({});
    expect(parseArtifactsSeen('[["chat/a1.md"]]')).toEqual({});
  });

  it('counts as unread the artifacts of a seen work item not shown or changed since, and none of a work item not seen yet', () => {
    // a5 and a7 shown at their versions, a6 at an older one; a4 never.
    const seen = { '1': { 'chat/a5.md': 1_005, 'chat/a6.md': 1_000, 'chat/a7.md': 1_007, 'chat/a0.md': 1_000 }, '2': { 'chat/a4.md': 1_004 } };

    expect([...unreadArtifacts(eight.slice(4), '1', seen)]).toEqual(['chat/a4.md', 'chat/a6.md']);
    expect([...unreadArtifacts(eight, '3', seen)]).toEqual([]);
    expect([...unreadArtifacts(eight, null, seen)]).toEqual([]);
  });

  it("reads an artifact's mark kept under the name it had before artifacts were announced, its own name first", () => {
    const moved = (index: number, patch: Partial<ArtifactView> = {}): ArtifactView => ({ ...artifact(index), path: `@${index}/a${index}.md`, was: `chat/a${index}.md`, ...patch });
    const seen = { '1': { 'chat/a1.md': 1_001, 'chat/a2.md': 1_000, 'chat/a3.md': 1_003, '@3/a3.md': 900 } };

    // a1 read under its former name; a2 read at an older version; a3's own mark wins over its former one; a4 never read.
    expect([...unreadArtifacts([moved(1), moved(2), moved(3), moved(4)], '1', seen)]).toEqual(['@2/a2.md', '@3/a3.md', '@4/a4.md']);
  });

  it('records each version shown, keeping the newer of two, records a work item seen with none, and leaves the record it was given alone', () => {
    const seen = { '1': { 'chat/a1.md': 1_001, 'chat/a3.md': 5_000, 'chat/a4.md': 900 } };

    expect(openArtifactsSeen(seen, '1', [eight[2]!, eight[1]!, eight[3]!, eight[4]!])).toEqual({ '1': { 'chat/a1.md': 1_001, 'chat/a2.md': 1_002, 'chat/a3.md': 5_000, 'chat/a4.md': 1_004 } });
    expect(openArtifactsSeen(seen, '1', [{ path: 'chat/a1.md', updatedAt: 2_000 }])).toEqual({ '1': { 'chat/a1.md': 2_000, 'chat/a3.md': 5_000, 'chat/a4.md': 900 } });
    expect(openArtifactsSeen(seen, '3', [])).toEqual({ ...seen, '3': {} });
    expect(openArtifactsSeen(seen, '1', [eight[1]!])).toBeNull();
    expect(seen).toEqual({ '1': { 'chat/a1.md': 1_001, 'chat/a3.md': 5_000, 'chat/a4.md': 900 } });
  });
});

describe('the archived artifacts', () => {
  const HOUR = 60 * 60 * 1000;
  /** Fourteen artifacts changed an hour apart, a13 the newest, each announced when it changed. */
  const fourteen = Array.from({ length: 14 }, (_, index): ArtifactView => ({ ...artifact(index), path: `chat/a${index}.md`, updatedAt: 100 * HOUR + index * HOUR }));
  const archived = (list: readonly ArtifactView[], unread: string[] = [], shown: string | null = null, opened?: Record<string, number>, keep?: number) => [...archivedArtifacts(list, new Set(unread), shown, opened, keep)].sort();
  const paths = (...indexes: number[]) => indexes.map((index) => `chat/a${index}.md`).sort();

  it(`keeps the ${ARCHIVE_KEEP} with the latest activity, however old, and archives the read ones past them`, () => {
    expect(archived(fourteen)).toEqual(paths(0, 1, 2, 3));
    expect(archived(fourteen.slice(4))).toEqual([]);
    expect(archived(fourteen, [], null, undefined, 2)).toEqual(paths(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11));
  });

  it('never archives an unread artifact or the one shown, which still take their places among the newest', () => {
    // a13 unread takes a place among the ten, so a3 is still archived; a0 unread and a1 shown stay out of the archive.
    expect(archived(fourteen, ['chat/a13.md', 'chat/a0.md'], 'chat/a1.md')).toEqual(paths(2, 3));
  });

  it('counts a later announcement or a later opening on this device as activity', () => {
    const announced = fourteen.map((one) => (one.path === 'chat/a0.md' ? { ...one, announcedAt: 200 * HOUR } : one));

    expect(archived(announced, [], null, { 'chat/a1.md': 300 * HOUR })).toEqual(paths(2, 3, 4, 5));
  });
});

describe('the artifacts by activity', () => {
  it('ranks them for the archive by the latest of their change, their announcement and their opening on this device, then by name', () => {
    const list = [0, 1, 2, 3, 4].map((index): ArtifactView => ({ ...artifact(index), updatedAt: 100 + index }));
    const announced = list.map((one) => (one.path === 'chat/a1.md' ? { ...one, announcedAt: 500 } : one));

    expect(byActivity(announced, { 'chat/a0.md': 600, 'chat/a2.md': 104 }).map((one) => one.path)).toEqual(['chat/a0.md', 'chat/a1.md', 'chat/a2.md', 'chat/a4.md', 'chat/a3.md']);
    expect(byActivity(list, undefined).map((one) => one.path)).toEqual(['chat/a4.md', 'chat/a3.md', 'chat/a2.md', 'chat/a1.md', 'chat/a0.md']);
  });

  it('orders them for the strip, More and the Artifacts tab by the later of their change and their announcement alone, then by name', () => {
    const list = [0, 1, 2, 3, 4].map((index): ArtifactView => ({ ...artifact(index), updatedAt: 100 + index }));
    const announced = list.map((one) => (one.path === 'chat/a1.md' ? { ...one, announcedAt: 500 } : one));

    expect(byChange(announced).map((one) => one.path)).toEqual(['chat/a1.md', 'chat/a4.md', 'chat/a3.md', 'chat/a2.md', 'chat/a0.md']);
    expect(byChange([...list, { ...artifact(9), path: 'chat/b.md', updatedAt: 104 }]).map((one) => one.path)).toEqual(['chat/a4.md', 'chat/b.md', 'chat/a3.md', 'chat/a2.md', 'chat/a1.md', 'chat/a0.md']);
  });
});

describe("the artifacts this device opened", () => {
  it("records an opening at its time, keeping every opening of the work item's artifacts, however many, and the other work items as they were", () => {
    const many = Object.fromEntries(Array.from({ length: 80 }, (_, index) => [`chat/a${index}.md`, 100 + index]));
    const current = new Set([...Object.keys(many), 'chat/new.md']);
    const next = openedArtifact({ '1': { ...many, 'chat/gone.md': 5_000 }, '2': { 'chat/b.md': 5 } }, '1', 'chat/new.md', 1_000, current);

    expect(Object.keys(next['1']!)).toHaveLength(81);
    expect(next['1']!['chat/new.md']).toBe(1_000);
    expect(next['1']!['chat/a0.md']).toBe(100);
    expect(next['1']!['chat/gone.md']).toBeUndefined();
    expect(next['2']).toEqual({ 'chat/b.md': 5 });
    expect(openedArtifact({}, '3', 'chat/a.md', 7, new Set())).toEqual({ '3': { 'chat/a.md': 7 } });
  });
});
