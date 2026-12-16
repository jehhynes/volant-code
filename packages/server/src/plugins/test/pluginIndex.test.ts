import { describe, expect, it } from 'vitest';
import { PluginIndex } from '../pluginIndex.js';
import { fakeGh, indexEntry } from './ghRelease.js';
import type { FakeIndex } from './ghRelease.js';

const REPO = { full: 'octo/volant-week-log', id: 812345678, description: null, releases: [] };
const ENTRY = indexEntry(REPO);
const STATUS = { 'week-log': { available: 'The repository is archived.', owner: 'octo', checkedAt: '2026-12-16T12:00:00.000Z' } };
const REPORTS = { 'week-log': { open: 1, url: 'https://github.com/jehhynes/volant-plugin-index/issues?q=week-log' } };

function indexOf(files: FakeIndex) {
  let now = 0;
  const exec = fakeGh([], undefined, { index: files });

  return { index: new PluginIndex(exec, () => now), exec, advance: (ms: number) => (now += ms) };
}

describe('PluginIndex', () => {
  it("reads plugins.json's entries as raw files with gh, and counts it unread where an entry is not one", async () => {
    const { index, exec } = indexOf({ 'plugins.json': [ENTRY] });

    expect(await index.entries()).toEqual({ value: [ENTRY] });
    expect(await indexOf({ 'plugins.json': [ENTRY, { ...ENTRY, id: 'other', repoId: 2, name: 3 }] }).index.entries()).toEqual({ error: 'Could not read the plugin index. Its plugins.json is not a list of entries.' });
    expect(exec.calls).toEqual([['api', '-H', 'Accept: application/vnd.github.raw+json', 'repos/jehhynes/volant-plugin-index/contents/plugins.json']]);
  });

  it('says it could not read the index, and why', async () => {
    expect(await indexOf(null).index.entries()).toEqual({ error: 'Could not read the plugin index. GitHub answered: error connecting to api.github.com' });
    expect(await indexOf({ 'plugins.json': {} }).index.entries()).toEqual({ error: 'Could not read the plugin index. Its plugins.json is not a list of entries.' });
    expect(await indexOf({}).index.read()).toEqual({ error: 'Could not read the plugin index. GitHub answered: Not Found (HTTP 404)' });
  });

  it('reads status and reports beside the entries, keeping a whole read for 10 minutes', async () => {
    const { index, exec, advance } = indexOf({ 'plugins.json': [ENTRY], 'status.json': { ...STATUS, other: { available: 3 }, later: { available: true, owner: 'octo', license: 'MIT', latest: { tag: 'v1.1.0', publishedAt: '2026-12-10T00:00:00Z' } } }, 'reports.json': { ...REPORTS, other: { open: 1, url: 'https://example.com' }, negative: { open: -1, url: REPORTS['week-log'].url } } });

    expect(await index.read()).toEqual({ value: { entries: [ENTRY], status: { 'week-log': { available: 'The repository is archived.', owner: 'octo', license: null, latest: null }, later: { available: true, owner: 'octo', license: 'MIT', latest: { tag: 'v1.1.0', publishedAt: '2026-12-10T00:00:00Z' } } }, reports: REPORTS } });
    advance(9 * 60_000);
    await index.read();
    expect(exec.calls).toHaveLength(3);
    advance(60_000);
    await index.read();
    expect(exec.calls).toHaveLength(6);
  });

  it('shows a status or reports file it could not read as unknown, and reads it again next time', async () => {
    const { index, exec } = indexOf({ 'plugins.json': [ENTRY], 'status.json': STATUS });

    expect(await index.read()).toEqual({ value: { entries: [ENTRY], status: { 'week-log': { available: 'The repository is archived.', owner: 'octo', license: null, latest: null } }, reports: null } });
    await index.read();
    expect(exec.calls).toHaveLength(6);
  });
});
