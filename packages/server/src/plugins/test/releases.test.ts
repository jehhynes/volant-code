import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempHome } from '../../test/helpers.js';
import { readInstall } from '../installs.js';
import { PluginIndex } from '../pluginIndex.js';
import { PluginReleases, repositoryName } from '../releases.js';
import type { ReleaseDeps } from '../releases.js';
import type { ScanPolicy } from '../scans.js';
import { commitOf, fakeGh, indexEntry, pluginRelease, releaseZip, scanRecord, sha256 } from './ghRelease.js';
import type { FakeRepository } from './ghRelease.js';
import type { ReleasePin } from '@volant/domain/settings/settings';
import type { EnvironmentInstall } from '@volant/shared/routes/settingsRoutes';

let temp: ReturnType<typeof tempHome>;

beforeEach(() => {
  temp = tempHome();
});

afterEach(() => {
  temp.remove();
});

const MANIFEST = { id: 'week-log', name: 'Week log', version: '1.0.0', server: 'server.mjs' };
const files = (version: string, extra: Record<string, string> = {}): Record<string, string> => ({
  'volant-plugin.json': JSON.stringify({ ...MANIFEST, version }),
  'server.mjs': `export default { create: () => ({ routes: { summary: async () => '${version}' } }) };`,
  ...extra,
});
const repository = (...releases: FakeRepository['releases']): FakeRepository => ({ full: 'octo/volant-week-log', id: 812345678, description: 'Shows the last seven days of finished work.', releases });

/** Releases over `repo`, with settings.json's entries in memory, an activation that answers as `failures` say, and the calls made. */
function releasesOf(repo: FakeRepository, deps: Partial<ReleaseDeps> = {}, gh: Parameters<typeof fakeGh>[2] = {}) {
  const entries = new Map<string, Record<string, unknown>>();
  const exec = fakeGh([repo], undefined, gh);
  const writeEntry = vi.fn(async (id: string, entry: Record<string, unknown> | undefined): Promise<string | null> => {
    if (entry === undefined) entries.delete(id);
    else entries.set(id, entry);
    return null;
  });
  const activate = vi.fn(async () => null);
  const failure = vi.fn((_id: string): string | null => null);
  const others = vi.fn(async (_id: string, pin: ReleasePin): Promise<EnvironmentInstall[]> => [{ machine: 'laptop', done: true, message: `${pin.tag} is on.` }]);
  let now = 1_700_000_000_000;
  const clock = { advance: (ms: number) => (now += ms) };
  const releases = new PluginReleases({ home: temp.home, exec, entry: (id) => entries.get(id), writeEntry, activate, failure, others, index: new PluginIndex(deps.exec ?? exec, () => now), now: () => now, ...deps });

  return { releases, entries, exec, writeEntry, activate, failure, others, clock };
}

const installed = (id = 'week-log'): string[] => readdirSync(join(temp.home, '.volant', 'plugins', id)).sort();

describe('repositoryName', () => {
  it("reads a repository's address in the forms GitHub shows it, and refuses others", () => {
    for (const typed of ['https://github.com/octo/volant-week-log', 'github.com/octo/volant-week-log.git', 'https://github.com/octo/volant-week-log/', ' octo/volant-week-log ']) {
      expect(repositoryName(typed)).toBe('octo/volant-week-log');
    }

    for (const typed of ['https://gitlab.com/octo/week-log', 'octo', 'https://github.com/octo/week-log/../x', '../../etc']) {
      expect(repositoryName(typed)).toBeNull();
    }
  });
});

describe('PluginReleases.inspect', () => {
  it("stages the latest release: its pin, manifest and files' inventory, read as data with nothing run", async () => {
    const { releases, exec } = releasesOf(repository(pluginRelease('week-log', 'v0.9.0', files('0.9.0')), pluginRelease('week-log', 'v1.0.0', files('1.0.0'))));
    const staged = await releases.inspect('https://github.com/octo/volant-week-log');

    if (!('value' in staged)) throw new Error(staged.error);

    const zipBytes = releaseZip(files('1.0.0'));

    expect(staged.value.pin).toEqual({ repository: 'https://github.com/octo/volant-week-log', repoId: 812345678, tag: 'v1.0.0', commit: commitOf('v1.0.0'), sha256: sha256(zipBytes) });
    expect([staged.value.manifest.id, staged.value.owner, staged.value.description, staged.value.installed]).toEqual(['week-log', 'octo', 'Shows the last seven days of finished work.', null]);
    expect(staged.value.inventory).toEqual(Object.entries(files('1.0.0')).map(([path, text]) => ({ path, size: Buffer.byteLength(text), sha256: sha256(text) })).sort((a, b) => (a.path < b.path ? -1 : 1)));
    expect(readFileSync(join(staged.value.files, 'server.mjs'), 'utf8')).toBe(files('1.0.0')['server.mjs']);
    expect(exec.calls.map((call) => call.slice(0, 2).join(' '))).toEqual(['api repos/octo/volant-week-log', 'api repos/octo/volant-week-log/releases/latest', 'api repos/octo/volant-week-log/git/ref/tags/v1.0.0', 'api -H', 'release download']);
  });

  it("resolves an annotated tag to its commit, and reads a release by its tag for Reinstall", async () => {
    const { releases } = releasesOf(repository({ ...pluginRelease('week-log', 'v0.9.0', files('0.9.0')), annotated: true }, pluginRelease('week-log', 'v1.0.0', files('1.0.0'))));
    const staged = await releases.inspect('octo/volant-week-log', 'v0.9.0');

    expect('value' in staged && staged.value.pin).toMatchObject({ tag: 'v0.9.0', commit: commitOf('v0.9.0') });
  });

  it('keeps only the last release inspected, and deletes the staging folder of one refused', async () => {
    const repo = repository(pluginRelease('week-log', 'v1.0.0', files('1.0.0')));
    const { releases } = releasesOf(repo);
    const first = await releases.inspect('octo/volant-week-log');
    const second = await releases.inspect('octo/volant-week-log');

    expect('value' in first && existsSync(first.value.folder)).toBe(false);
    expect('value' in second && existsSync(second.value.folder)).toBe(true);

    repo.releases.push({ ...pluginRelease('week-log', 'v1.1.0', files('1.1.0')), assets: { ...pluginRelease('week-log', 'v1.1.0', files('1.1.0')).assets, 'checksums.txt': `${'0'.repeat(64)}  week-log-1.1.0.zip\n` } });
    expect(await releases.inspect('octo/volant-week-log')).toEqual({ error: expect.stringContaining("The SHA-256 of week-log-1.1.0.zip is") });
    expect(readdirSync(join(temp.home, '.volant', 'staging'))).toEqual([]);
  });

  const refusals: [string, FakeRepository | null, string, string?][] = [
    ['an address that is not GitHub', null, "Type a GitHub repository's address, such as https://github.com/octo/volant-week-log.", 'https://example.com/x'],
    ['a repository GitHub does not show', null, 'GitHub cannot find this repository, or your gh account cannot access the repository.'],
    ['a repository with no release', repository(), 'octo/volant-week-log has no published release.'],
    ['a tag not v<x.y.z>', repository({ tag: 'latest', assets: {} }), "The release latest of octo/volant-week-log is not a plugin release: the tag of a plugin release is v<x.y.z>."],
    ['a release without checksums.txt', repository({ tag: 'v1.0.0', assets: { 'week-log-1.0.0.zip': releaseZip(files('1.0.0')) } }), "The files of the release v1.0.0 of octo/volant-week-log must include one <plugin ID>-1.0.0.zip and a checksums.txt."],
    ['a zip checksums.txt does not list', repository({ tag: 'v1.0.0', assets: { 'week-log-1.0.0.zip': releaseZip(files('1.0.0')), 'checksums.txt': '' } }), 'checksums.txt does not list week-log-1.0.0.zip. The release: https://github.com/octo/volant-week-log/releases/tag/v1.0.0'],
    ['a zip that breaks the archive rules', repository(pluginRelease('week-log', 'v1.0.0', { ...files('1.0.0'), 'Server.mjs': '' })), 'week-log-1.0.0.zip breaks the rules for a plugin\'s zip file: server.mjs and Server.mjs are the same path on Windows and macOS. The release: https://github.com/octo/volant-week-log/releases/tag/v1.0.0'],
    ['a plugin whose ID is not its zip\'s', repository(pluginRelease('notes', 'v1.0.0', files('1.0.0'))), 'notes-1.0.0.zip contains the plugin week-log, but the file name says notes. The release: https://github.com/octo/volant-week-log/releases/tag/v1.0.0'],
    ['a page module that is not in the zip', repository(pluginRelease('week-log', 'v1.0.0', { ...files('1.0.0'), 'volant-plugin.json': JSON.stringify({ ...MANIFEST, page: 'page.mjs' }) })), "week-log-1.0.0.zip breaks the rules for a plugin's zip file: volant-plugin.json's page, \"page.mjs\", is not a file in the zip. The release: https://github.com/octo/volant-week-log/releases/tag/v1.0.0"],
  ];

  for (const [name, repo, error, typed] of refusals) {
    it(`refuses ${name}`, async () => {
      const { releases } = releasesOf(repo ?? { full: 'other/repo', id: 1, description: null, releases: [] });

      expect(await releases.inspect(typed ?? 'octo/volant-week-log')).toEqual({ error });
    });
  }

  it('refuses a zip over the archive size limit before reading it, naming the release', async () => {
    const big = Buffer.alloc(10 * 1024 * 1024 + 1);
    const { releases } = releasesOf(repository({ tag: 'v1.0.0', assets: { 'week-log-1.0.0.zip': big, 'checksums.txt': `${sha256(big)}  week-log-1.0.0.zip\n` } }));

    expect(await releases.inspect('octo/volant-week-log')).toEqual({ error: 'week-log-1.0.0.zip is larger than 10,485,760 bytes, the limit for a plugin\'s zip file. The release: https://github.com/octo/volant-week-log/releases/tag/v1.0.0' });
  });

  it('says to sign in to gh where it is missing or signed out, and passes on what else GitHub answers', async () => {
    const answer = (result: Partial<Awaited<ReturnType<ReleaseDeps['exec']>>>) => releasesOf(repository(), { exec: async () => ({ code: 1, stdout: '', stderr: '', missing: false, timedOut: false, ...result }) }).releases.inspect('octo/x');

    expect(await answer({ code: null, missing: true })).toEqual({ error: 'The GitHub CLI was not found. Install the GitHub CLI, run gh auth login, then run node "$HOME/.volant/server.js" restart in a new terminal.' });
    expect(await answer({ code: 4, stderr: 'To get started with GitHub CLI, please run:  gh auth login' })).toEqual({ error: 'Install the GitHub CLI, then run gh auth login.' });
    expect(await answer({ stderr: 'gh: API rate limit exceeded (HTTP 403)' })).toEqual({ error: 'GitHub answered: API rate limit exceeded (HTTP 403)' });
  });

  it('refuses a plugin ID settings.json pins to another repository', async () => {
    const { releases, entries } = releasesOf(repository(pluginRelease('week-log', 'v1.0.0', files('1.0.0'))));

    entries.set('week-log', { release: { repository: 'https://github.com/someone/else', repoId: 5 } });
    expect(await releases.inspect('octo/volant-week-log')).toEqual({ error: "The plugin week-log in settings.json comes from https://github.com/someone/else. Remove that plugin before you install the plugin of the same ID from https://github.com/octo/volant-week-log." });
  });

  it('refuses to stage through a staging folder that is a link', async () => {
    const { releases } = releasesOf(repository(pluginRelease('week-log', 'v1.0.0', files('1.0.0'))));
    const elsewhere = join(temp.home, 'elsewhere');

    mkdirSync(elsewhere);
    mkdirSync(join(temp.home, '.volant'), { recursive: true });
    symlinkSync(elsewhere, join(temp.home, '.volant', 'staging'), 'junction');
    expect(await releases.inspect('octo/volant-week-log')).toEqual({ error: '~/.volant/staging is a link or a file. Volant Code installs plugins only into its own folders.' });
    expect(readdirSync(elsewhere)).toEqual([]);
  });
});

describe('PluginReleases.install', () => {
  const v1 = pluginRelease('week-log', 'v1.0.0', files('1.0.0'));
  const v2 = pluginRelease('week-log', 'v1.1.0', files('1.1.0'));

  async function staged(releases: PluginReleases, tag?: string): Promise<string> {
    const got = await releases.inspect('octo/volant-week-log', tag);

    if (!('value' in got)) throw new Error(got.error);
    return got.value.token;
  }

  it("moves the release into its digest folder, records it, pins it in settings.json, starts it and says it is on", async () => {
    const { releases, entries, activate } = releasesOf(repository(v1));

    entries.set('week-log', { path: '~/volant-plugins/week-log', off: true, days: 3 });
    expect(await releases.install(await staged(releases))).toEqual({ done: true, message: 'v1.0.0 is on.', others: [] });

    const digest = sha256(v1.assets['week-log-1.0.0.zip']!);
    const record = readInstall(temp.home, 'week-log');

    expect(installed()).toEqual([digest, 'install.json']);
    expect(record).toMatchObject({ id: 'week-log', source: 'release', release: { tag: 'v1.0.0', sha256: digest, folder: `~/.volant/plugins/week-log/${digest}`, listed: false, inventory: expect.arrayContaining([expect.objectContaining({ path: 'server.mjs' })]) } });
    // Install and turn on keeps the development folder and the plugin's keys, and turns it on.
    expect(entries.get('week-log')).toEqual({ path: '~/volant-plugins/week-log', days: 3, release: { repository: 'https://github.com/octo/volant-week-log', repoId: 812345678, tag: 'v1.0.0', commit: commitOf('v1.0.0'), sha256: digest } });
    expect(activate).toHaveBeenCalledTimes(1);
    expect(readdirSync(join(temp.home, '.volant', 'staging'))).toEqual([]);
  });

  it('deletes the previous release once the new one is on', async () => {
    const repo = repository(v1);
    const { releases } = releasesOf(repo);

    await releases.install(await staged(releases));
    repo.releases.push(v2);
    expect((await releases.inspect('octo/volant-week-log')) as unknown).toMatchObject({ value: { installed: 'v1.0.0' } });
    expect(await releases.install(await staged(releases))).toEqual({ done: true, message: 'v1.1.0 is on.', others: [] });
    expect(installed()).toEqual([sha256(v2.assets['week-log-1.1.0.zip']!), 'install.json']);
  });

  it('restores the previous release where the new one fails to start, and says it runs again', async () => {
    const repo = repository(v1);
    const { releases, entries, failure } = releasesOf(repo);

    await releases.install(await staged(releases));
    const before = entries.get('week-log');

    repo.releases.push(v2);
    failure.mockReturnValueOnce('the plugin\'s create function failed: no database');
    expect(await releases.install(await staged(releases))).toEqual({ done: false, message: 'Could not start v1.1.0: The plugin\'s create function failed: no database. v1.0.0 was restored and is running.', others: [] });
    expect(entries.get('week-log')).toEqual(before);
    expect(readInstall(temp.home, 'week-log')).toMatchObject({ release: { tag: 'v1.0.0' } });
    expect(installed()).toEqual([sha256(v1.assets['week-log-1.0.0.zip']!), 'install.json']);
  });

  it('says the previous release failed to restart and the plugin is off where both fail', async () => {
    const repo = repository(v1);
    const { releases, failure } = releasesOf(repo);

    await releases.install(await staged(releases));
    repo.releases.push(v2);
    failure.mockReturnValueOnce('the plugin\'s create function failed: no database').mockReturnValueOnce('the plugin\'s create function failed: port in use');
    expect(await releases.install(await staged(releases))).toEqual({ done: false, message: 'Could not start v1.1.0: The plugin\'s create function failed: no database. Could not start v1.0.0 again: The plugin\'s create function failed: port in use. The plugin is off.', others: [] });
  });

  it('takes a first install that fails to start out of settings.json, and restores a development folder that ran before', async () => {
    const { releases, entries, failure } = releasesOf(repository(v1));

    failure.mockReturnValueOnce('could not load the plugin\'s server module: SyntaxError');
    expect(await releases.install(await staged(releases))).toEqual({ done: false, message: 'Could not start v1.0.0: Could not load the plugin\'s server module: SyntaxError. The plugin was removed from settings.json, and nothing was installed.', others: [] });
    expect([entries.has('week-log'), readInstall(temp.home, 'week-log')]).toEqual([false, null]);

    entries.set('week-log', { path: '~/volant-plugins/week-log' });
    failure.mockReturnValueOnce('the plugin\'s create function failed: no database');
    expect(await releases.install(await staged(releases))).toEqual({ done: false, message: 'Could not start v1.0.0: The plugin\'s create function failed: no database. The development folder was restored and is running.', others: [] });
    expect(entries.get('week-log')).toEqual({ path: '~/volant-plugins/week-log' });
  });

  it('says the version before was restored and is off where it was off', async () => {
    const repo = repository(v1);
    const { releases, entries, failure } = releasesOf(repo);

    await releases.install(await staged(releases));
    entries.set('week-log', { ...entries.get('week-log'), off: true });
    repo.releases.push(v2);
    failure.mockReturnValueOnce('the plugin\'s create function failed: no database').mockReturnValueOnce('The Week log plugin is off.');
    expect(await releases.install(await staged(releases))).toEqual({ done: false, message: 'Could not start v1.1.0: The plugin\'s create function failed: no database. v1.0.0 was restored. The plugin is off, as before.', others: [] });
    expect(entries.get('week-log')).toMatchObject({ off: true });
  });

  it('keeps the new folder where its record could not be written back, since the record still names it', async () => {
    const repo = repository(v1);
    const { releases, writeEntry } = releasesOf(repo);
    const recordFile = join(temp.home, '.volant', 'plugins', 'week-log', 'install.json');

    // The pin's write fails, and so does the record's write back, where install.json is a folder.
    writeEntry.mockImplementationOnce(async () => {
      rmSync(recordFile);
      mkdirSync(join(recordFile, 'x'), { recursive: true });
      return 'settings.json changed on disk.';
    });

    const message = await releases.install(await staged(releases));

    expect(message).toMatchObject({ done: false, message: expect.stringContaining("Could not restore this computer's install record either") });
    expect(existsSync(join(temp.home, '.volant', 'plugins', 'week-log', sha256(v1.assets['week-log-1.0.0.zip']!)))).toBe(true);
  });

  it("says which write failed and what each copy says: the pin, or the restore", async () => {
    const repo = repository(v1);
    const { releases, writeEntry, failure } = releasesOf(repo);

    writeEntry.mockResolvedValueOnce('settings.json changed on disk.');
    expect(await releases.install(await staged(releases))).toEqual({ done: false, message: "Could not save the release pin in settings.json: settings.json changed on disk. This computer's install record has no release again.", others: [] });
    expect(readInstall(temp.home, 'week-log')).toBeNull();

    failure.mockReturnValueOnce('the plugin\'s create function failed: no database');
    writeEntry.mockResolvedValueOnce(null).mockResolvedValueOnce('settings.json is not valid JSON.');
    expect(await releases.install(await staged(releases))).toEqual({
      done: false,
      message: 'Could not start v1.0.0: The plugin\'s create function failed: no database. Could not restore the earlier state: could not write back settings.json (settings.json is not valid JSON.). Install the plugin again, or remove the plugin.',
      others: [],
    });
  });

  it('refuses a token it did not stage, and files changed after inspection', async () => {
    const { releases, entries } = releasesOf(repository(v1));

    expect(await releases.install('other')).toEqual({ refused: 'Volant Code keeps only the last release it inspected. Inspect this release again.' });

    const got = await releases.inspect('octo/volant-week-log');

    if (!('value' in got)) throw new Error(got.error);
    writeFileSync(join(got.value.files, 'server.mjs'), 'export default {};');
    writeFileSync(join(got.value.files, 'extra.js'), '');
    expect(await releases.install(got.value.token)).toEqual({ done: false, message: 'Nothing was installed: the installed files differ from the inspected files: server.mjs changed, extra.js added.', others: [] });
    expect([entries.has('week-log'), readInstall(temp.home, 'week-log')]).toEqual([false, null]);
  });

  it('reinstalls into a fresh folder, setting the damaged one aside and deleting it once the fresh one is on', async () => {
    const { releases } = releasesOf(repository(v1));

    await releases.install(await staged(releases));

    const digest = sha256(v1.assets['week-log-1.0.0.zip']!);

    writeFileSync(join(temp.home, '.volant', 'plugins', 'week-log', digest, 'server.mjs'), 'damaged');
    expect(await releases.install(await staged(releases, 'v1.0.0'))).toEqual({ done: true, message: 'v1.0.0 is on.', others: [] });
    expect(installed()).toEqual([digest, 'install.json']);
    expect(readFileSync(join(temp.home, '.volant', 'plugins', 'week-log', digest, 'server.mjs'), 'utf8')).toBe(files('1.0.0')['server.mjs']);
  });

  it('switches the source this computer runs, only once the release is installed and to a development folder settings.json names', async () => {
    const { releases, activate, entries } = releasesOf(repository(v1));

    expect(await releases.use('week-log', 'development')).toBe('First install the plugin\'s release on this computer.');
    await releases.install(await staged(releases));
    expect(await releases.use('week-log', 'development')).toBe('settings.json has no development folder for the plugin.');
    entries.set('week-log', { ...entries.get('week-log'), path: '~/volant-plugins/week-log' });
    expect(await releases.use('week-log', 'development')).toBeNull();
    expect(readInstall(temp.home, 'week-log')).toMatchObject({ source: 'development' });
    expect(activate).toHaveBeenCalledTimes(2);
  });
});

describe('the shared pin', () => {
  const v1 = pluginRelease('week-log', 'v1.0.0', files('1.0.0'));
  const v2 = pluginRelease('week-log', 'v1.1.0', files('1.1.0'));
  const pinOf = (release: typeof v1): ReleasePin => {
    const zipName = Object.keys(release.assets).find((name) => name.endsWith('.zip'))!;

    return { repository: 'https://github.com/octo/volant-week-log', repoId: 812345678, tag: release.tag, commit: commitOf(release.tag), sha256: sha256(release.assets[zipName]!) };
  };

  async function token(releases: PluginReleases, tag?: string, repo = 'octo/volant-week-log'): Promise<string> {
    const got = await releases.inspect(repo, tag);

    if (!('value' in got)) throw new Error(got.error);
    return got.value.token;
  }

  it("says where the pinned tag's commit or zip is not the one staged, against the pin and against this computer's install", async () => {
    const repo = repository(v1);
    const { releases, entries } = releasesOf(repo);

    await releases.install(await token(releases));
    expect(await releases.inspect('octo/volant-week-log', 'v1.0.0')).toMatchObject({ value: { changed: null } });

    // The author moves v1.0.0 to a rebuilt zip; settings.json still pins the first.
    const moved = pluginRelease('week-log', 'v1.0.0', files('1.0.0', { 'extra.mjs': '' }));

    repo.releases[0] = moved;
    expect(await releases.inspect('octo/volant-week-log', 'v1.0.0')).toMatchObject({ value: { changed: { commit: commitOf('v1.0.0'), sha256: pinOf(v1).sha256, since: 'pinned' } } });
    entries.delete('week-log');
    expect(await releases.inspect('octo/volant-week-log', 'v1.0.0')).toMatchObject({ value: { changed: { sha256: pinOf(v1).sha256, since: 'install' } } });
  });

  it('installs on the other environments only when asked, and only once the install here is on', async () => {
    const repo = repository(v1);
    const { releases, others, failure } = releasesOf(repo);

    expect(await releases.install(await token(releases))).toMatchObject({ done: true, others: [] });
    expect(others).not.toHaveBeenCalled();

    repo.releases.push(v2);
    failure.mockReturnValueOnce('the plugin\'s create function failed: no database');
    expect(await releases.install(await token(releases), { everywhere: true })).toMatchObject({ done: false, others: [] });
    expect(others).not.toHaveBeenCalled();

    expect(await releases.install(await token(releases), { everywhere: true })).toEqual({ done: true, message: 'v1.1.0 is on.', others: [{ machine: 'laptop', done: true, message: 'v1.1.0 is on.' }] });
    expect(others).toHaveBeenCalledWith('week-log', pinOf(v2));
  });

  it('Set release pin pins the release beside the development folder, installs nothing here and keeps the development folder running', async () => {
    const { releases, entries, activate, others } = releasesOf(repository(v1));

    expect(await releases.install(await token(releases), { pinOnly: true })).toEqual({ done: false, message: 'settings.json has no development folder for week-log. Install the release instead.', others: [] });

    entries.set('week-log', { path: '~/volant-plugins/week-log', days: 3 });
    expect(await releases.install(await token(releases), { pinOnly: true, everywhere: true })).toMatchObject({ done: true, message: 'settings.json pins v1.0.0. This computer still runs the development folder.', others: [{ machine: 'laptop' }] });
    expect(entries.get('week-log')).toEqual({ path: '~/volant-plugins/week-log', days: 3, release: pinOf(v1) });
    expect([readInstall(temp.home, 'week-log'), existsSync(join(temp.home, '.volant', 'plugins', 'week-log')), readdirSync(join(temp.home, '.volant', 'staging'))]).toEqual([null, false, []]);
    expect(activate).toHaveBeenCalledTimes(1);
    expect(others).toHaveBeenCalledWith('week-log', pinOf(v1));
  });

  describe("another environment's install of the pin", () => {
    it('installs the pin where settings.json here pins the plugin from that repository and this computer runs the release', async () => {
      const repo = repository(v1, v2);
      const { releases, entries } = releasesOf(repo);

      await releases.install(await token(releases, 'v1.0.0'));
      expect(await releases.installPin('week-log', pinOf(v2))).toEqual({ done: true, message: 'v1.1.0 is on.' });
      expect(entries.get('week-log')).toMatchObject({ release: pinOf(v2) });
      expect(readInstall(temp.home, 'week-log')).toMatchObject({ source: 'release', release: { tag: 'v1.1.0', sha256: pinOf(v2).sha256 } });
    });

    it('installs a pin this computer has not installed yet, where settings.json pins it with no development folder', async () => {
      const { releases, entries } = releasesOf(repository(v1));

      entries.set('week-log', { release: pinOf(v1) });
      expect(await releases.installPin('week-log', pinOf(v1))).toEqual({ done: true, message: 'v1.0.0 is on.' });
    });

    it('refuses a plugin settings.json here does not pin from that repository, and a computer that runs the development folder', async () => {
      const { releases, entries, exec } = releasesOf(repository(v1));
      const notPinned = { done: false, message: 'This environment\'s settings.json does not pin week-log from https://github.com/octo/volant-week-log.' };

      expect(await releases.installPin('week-log', pinOf(v1))).toEqual(notPinned);
      entries.set('week-log', { path: '~/volant-plugins/week-log' });
      expect(await releases.installPin('week-log', pinOf(v1))).toEqual(notPinned);
      entries.set('week-log', { release: { ...pinOf(v1), repository: 'https://github.com/someone/else', repoId: 5 } });
      expect(await releases.installPin('week-log', pinOf(v1))).toEqual(notPinned);
      // A pin the settings parser refuses, such as one holding only the repository's ID, admits nothing.
      entries.set('week-log', { release: { repoId: 812345678 } });
      expect(await releases.installPin('week-log', pinOf(v1))).toEqual(notPinned);
      expect(await releases.installPin('../x', pinOf(v1))).toEqual({ done: false, message: 'This environment\'s settings.json does not pin ../x from https://github.com/octo/volant-week-log.' });

      entries.set('week-log', { path: '~/volant-plugins/week-log', release: pinOf(v1) });
      expect(await releases.installPin('week-log', pinOf(v1))).toEqual({ done: false, message: 'This computer runs week-log from its development folder, so the release was not installed.' });
      expect(exec.calls).toEqual([]);
    });

    it('refuses a tag or zip that is not the one pinned, and installs nothing', async () => {
      const { releases, entries } = releasesOf(repository(v1));

      entries.set('week-log', { release: pinOf(v1) });
      expect(await releases.installPin('week-log', { ...pinOf(v1), sha256: '0'.repeat(64) })).toEqual({ done: false, message: "The v1.0.0 tag or zip changed since the release was pinned." });
      expect(await releases.installPin('week-log', { ...pinOf(v1), commit: '1'.repeat(40) })).toEqual({ done: false, message: "The v1.0.0 tag or zip changed since the release was pinned." });
      expect([readInstall(temp.home, 'week-log'), readdirSync(join(temp.home, '.volant', 'staging'))]).toEqual([null, []]);
    });

    it('refuses once staged where settings.json dropped the pin or chose the development folder while the release downloaded', async () => {
      const { releases, entries } = releasesOf(repository(v1));

      entries.set('week-log', { release: pinOf(v1) });

      const asked = releases.installPin('week-log', pinOf(v1));

      // The pin goes before the download ends: the gh calls are awaited, so the entry changes between them.
      entries.set('week-log', { path: '~/volant-plugins/week-log' });
      expect(await asked).toEqual({ done: false, message: 'This environment\'s settings.json does not pin week-log from https://github.com/octo/volant-week-log.' });
      expect([readInstall(temp.home, 'week-log'), readdirSync(join(temp.home, '.volant', 'staging')), entries.get('week-log')]).toEqual([null, [], { path: '~/volant-plugins/week-log' }]);
    });

    it("shows this computer's installed digest where a synced pin already names the replacement zip", async () => {
      const repo = repository(v1);
      const { releases, entries } = releasesOf(repo);

      await releases.install(await token(releases));

      const moved = pluginRelease('week-log', 'v1.0.0', files('1.0.0', { 'extra.mjs': '' }));

      repo.releases[0] = moved;
      entries.set('week-log', { release: pinOf(moved) });
      expect(await releases.inspect('octo/volant-week-log', 'v1.0.0')).toMatchObject({ value: { changed: { sha256: pinOf(v1).sha256, since: 'install' } } });
    });

    it("leaves the release this computer staged for its own confirm in place", async () => {
      const { releases, entries } = releasesOf(repository(v1, v2));

      entries.set('week-log', { release: pinOf(v1) });

      const mine = await token(releases, 'v1.1.0');

      expect(await releases.installPin('week-log', pinOf(v1))).toMatchObject({ done: true });
      expect(await releases.install(mine)).toMatchObject({ done: true, message: 'v1.1.0 is on.' });
    });
  });

  describe('updates', () => {
    const checked = (release: ReleasePin) => [{ id: 'week-log', release }];

    it('offers a later latest release, and nothing for the same or an earlier one', async () => {
      const repo = repository(v1, v2);
      const { releases } = releasesOf(repo);

      expect(await releases.updates(checked(pinOf(v1)))).toEqual([{ id: 'week-log', latest: 'v1.1.0', note: null }]);
      expect(await releases.updates(checked(pinOf(v2)), 'week-log')).toEqual([{ id: 'week-log', latest: null, note: null }]);
      repo.releases.push({ ...pluginRelease('week-log', 'v1.0.9', files('1.0.9')) });
      expect(await releases.updates(checked(pinOf(v2)), 'week-log')).toEqual([{ id: 'week-log', latest: null, note: null }]);
    });

    it('says where the installed tag now names another commit, and offers no update for it', async () => {
      const { releases } = releasesOf(repository(v1));

      expect(await releases.updates(checked({ ...pinOf(v1), commit: '1'.repeat(40) }))).toEqual([{ id: 'week-log', latest: null, note: 'The v1.0.0 tag or zip changed since the plugin was installed.', changed: true }]);
    });

    it("says why it could not check: gh's answer, or a latest release that is not a plugin release", async () => {
      const { releases } = releasesOf(repository({ tag: 'nightly', assets: {} }));

      expect(await releases.updates(checked(pinOf(v1)))).toEqual([{ id: 'week-log', latest: null, note: "The latest release of octo/volant-week-log, nightly, is not a plugin release: the tag of a plugin release is v<x.y.z>." }]);
      expect(await releasesOf(repository()).releases.updates(checked(pinOf(v1)))).toEqual([{ id: 'week-log', latest: null, note: 'Could not check for an update: octo/volant-week-log has no published release.' }]);
    });

    it("checks Settings › Plugins' list at most once a day, a plugin's page each time it opens, and again after an install", async () => {
      const repo = repository(v1);
      const { releases, exec, clock } = releasesOf(repo);
      const latestCalls = () => exec.calls.filter((call) => call[1]?.endsWith('/releases/latest')).length;

      await releases.updates(checked(pinOf(v1)));
      repo.releases.push(v2);
      expect(await releases.updates(checked(pinOf(v1)))).toEqual([{ id: 'week-log', latest: null, note: null }]);
      expect(await releases.updates(checked(pinOf(v1)), 'week-log')).toEqual([{ id: 'week-log', latest: 'v1.1.0', note: null }]);
      clock.advance(24 * 60 * 60_000);
      await releases.updates(checked(pinOf(v1)));
      expect(latestCalls()).toBe(3);

      await releases.install(await token(releases));
      await releases.updates(checked(pinOf(v2)));
      expect(latestCalls()).toBe(5);
    });
  });
});

describe('listed releases', () => {
  const SIGNER = 'c3'.repeat(20);
  const POLICY: ScanPolicy = { revision: 3, versions: [{ version: '1.0.0', commit: SIGNER, status: 'accepted' }] };
  const v1 = pluginRelease('week-log', 'v1.0.0', files('1.0.0'));
  const v2 = pluginRelease('week-log', 'v1.1.0', files('1.1.0'));
  const REPORTS = { 'week-log': { open: 2, url: 'https://github.com/jehhynes/volant-plugin-index/issues?q=week-log' } };
  const listedIn = (repo: FakeRepository) => ({ 'plugins.json': [indexEntry(repo)], 'status.json': {}, 'reports.json': REPORTS });
  const inspected = async (releases: PluginReleases, tag?: string) => {
    const got = await releases.inspect('octo/volant-week-log', tag);

    if (!('value' in got)) throw new Error(got.error);
    return got.value;
  };

  it('installs an unlisted release with no scan, and records it unlisted', async () => {
    const { releases, exec } = releasesOf(repository(v1));
    const staged = await inspected(releases);

    expect([staged.listed, staged.scan, staged.reports]).toEqual([false, null, null]);
    expect(exec.calls.some((args) => args[0] === 'attestation')).toBe(false);
    await releases.install(staged.token);
    expect(readInstall(temp.home, 'week-log')).toMatchObject({ release: { listed: false } });
    expect((readInstall(temp.home, 'week-log') as { release: object }).release).not.toHaveProperty('scan');
  });

  it("verifies a listed release's scan against the policy, reads its reports, and records both listing and scan", async () => {
    const repo = repository(v1);
    const { releases, exec } = releasesOf(repo, { policy: POLICY }, { index: listedIn(repo), attestations: [scanRecord(v1, SIGNER, 1)] });
    const staged = await inspected(releases);

    expect([staged.listed, staged.reports]).toEqual([true, REPORTS['week-log']]);
    expect(staged.scan).toMatchObject({ version: '1.0.0', signerDigest: SIGNER, policyRevision: 3, route: 'anthropic', model: 'claude-opus-5-5', findings: [{ file: 'server.mjs', line: 1 }] });
    expect(exec.calls.find((args) => args[0] === 'attestation')).toEqual(expect.arrayContaining(['--repo', 'octo/volant-week-log', '--source-ref', 'refs/tags/v1.0.0', '--source-digest', commitOf('v1.0.0')]));

    await releases.install(staged.token);
    expect(readInstall(temp.home, 'week-log')).toMatchObject({ release: { listed: true, scan: { version: '1.0.0', policyRevision: 3 } } });
  });

  it('refuses a listed release without a valid scan record, with gh\'s words, and one only an unknown scanner signed', async () => {
    const repo = repository(v1);
    const none = releasesOf(repo, { policy: POLICY }, { index: listedIn(repo) });

    expect(await none.releases.inspect('octo/volant-week-log')).toEqual({
      error: 'Could not verify a scan record for this zip. The GitHub CLI answered: Error: failed to fetch attestations: no attestations found The release: https://github.com/octo/volant-week-log/releases/tag/v1.0.0',
    });
    expect(readdirSync(join(temp.home, '.volant', 'staging'))).toEqual([]);

    // The bundled policy accepts no scanner commit until the first scan version is accepted.
    const bundled = releasesOf(repo, {}, { index: listedIn(repo), attestations: [scanRecord(v1, SIGNER)] });

    expect(await bundled.releases.inspect('octo/volant-week-log')).toEqual({ error: expect.stringMatching(/^This version of Volant Code does not recognize the scan version\. Update Volant Code, or ask the author to scan again\. The release: /) });
  });

  it('refuses a release of an ID Volant Code includes, before downloading it, and an install over the link of one', async () => {
    const repo = repository(v1);
    const { releases, exec } = releasesOf(repo, { includes: (id: string) => id === 'week-log' });

    expect(await releases.inspect('octo/volant-week-log')).toEqual({ error: 'Volant Code already includes a plugin with the ID week-log.' });
    expect(exec.calls.some((args) => args.includes('download'))).toBe(false);
    expect(await releases.installPin('week-log', { repository: 'https://github.com/octo/volant-week-log', repoId: repo.id, tag: 'v1.0.0', commit: commitOf('v1.0.0'), sha256: 'a'.repeat(64) })).toEqual({ done: false, message: 'Volant Code already includes a plugin with the ID week-log.' });
  });

  it("waits for the index where it cannot be read, unless this computer's record says listed, which keeps the listed rule", async () => {
    const repo = repository(v1, v2);
    const { releases } = releasesOf(repo, { policy: POLICY }, { index: listedIn(repo), attestations: [scanRecord(v1, SIGNER)] });

    await releases.install((await inspected(releases, 'v1.0.0')).token);

    const offline = releasesOf(repo, { policy: POLICY }, { index: null, attestations: [scanRecord(v2, SIGNER)] });

    expect(await offline.releases.inspect('octo/volant-week-log')).toMatchObject({ value: { listed: true, reports: null, scan: { version: '1.0.0' } } });

    temp.remove();
    temp = tempHome();
    expect(await releasesOf(repo, {}, { index: null }).releases.inspect('octo/volant-week-log')).toEqual({ error: 'Could not read the plugin index. GitHub answered: error connecting to api.github.com. Retry.' });
  });

  it('lists a renamed or transferred repository by its ID, and not a new repository at a listed address', async () => {
    const moved = { ...repository(v1), full: 'new-owner/week-log-renamed' };
    const listedOld = { 'plugins.json': [{ ...indexEntry(repository(v1)) }], 'status.json': {}, 'reports.json': {} };
    const renamed = releasesOf(moved, { policy: POLICY }, { index: listedOld });

    expect(await renamed.releases.inspect('new-owner/week-log-renamed')).toEqual({ error: expect.stringMatching(/^Could not verify a scan record for this zip\./) });

    const impostor = releasesOf({ ...repository(v1), id: 999 }, { policy: POLICY }, { index: listedOld });

    expect((await impostor.releases.inspect('octo/volant-week-log')) as object).toMatchObject({ value: { listed: false } });
  });

  it("uses the unlisted confirm once the index no longer lists an installed plugin, and leaves a missing report count unknown", async () => {
    const repo = repository(v1);
    const listed = releasesOf(repo, { policy: POLICY }, { index: { 'plugins.json': [indexEntry(repo)], 'status.json': {}, 'reports.json': {} }, attestations: [scanRecord(v1, SIGNER)] });
    const staged = await inspected(listed.releases);

    expect(staged.reports).toBeNull();
    await listed.releases.install(staged.token);
    expect((await releasesOf(repo, { policy: POLICY }).releases.inspect('octo/volant-week-log')) as object).toMatchObject({ value: { listed: false, scan: null } });
  });

  it('withholds an update of a plugin installed unlisted and listed since, until its release passes inspection', async () => {
    const repo = repository(v1);
    const unlisted = releasesOf(repo);
    const first = await inspected(unlisted.releases);

    await unlisted.releases.install(first.token);
    repo.releases.push(v2);

    const now = releasesOf(repo, { policy: POLICY }, { index: listedIn(repo) });

    expect(await now.releases.updates([{ id: 'week-log', release: first.pin }], 'week-log')).toEqual([{ id: 'week-log', latest: null, note: expect.stringMatching(/^v1\.1\.0 is not offered: Could not verify a scan record for this zip/) }]);
    expect(await releasesOf(repo, {}, { index: null }).releases.updates([{ id: 'week-log', release: first.pin }], 'week-log')).toEqual([
      { id: 'week-log', latest: null, note: 'Could not check for an update: Could not read the plugin index. GitHub answered: error connecting to api.github.com. Retry.' },
    ]);
  });

  it("refuses another environment's install of a listed pin without a valid scan, keeping this computer's install", async () => {
    const repo = repository(v1, v2);
    const { releases, entries } = releasesOf(repo, { policy: POLICY }, { index: listedIn(repo), attestations: [scanRecord(v1, SIGNER)] });

    await releases.install((await inspected(releases, 'v1.0.0')).token);

    const pinned = entries.get('week-log')!;
    const v2pin = { ...(pinned['release'] as ReleasePin), tag: 'v1.1.0', commit: commitOf('v1.1.0'), sha256: sha256(v2.assets['week-log-1.1.0.zip']!) };

    entries.set('week-log', { ...pinned, release: v2pin });
    expect(await releases.installPin('week-log', v2pin)).toEqual({ done: false, message: expect.stringMatching(/^Could not verify a scan record for this zip\./) });
    expect(readInstall(temp.home, 'week-log')).toMatchObject({ release: { tag: 'v1.0.0' } });
  });

  it('offers an update of a plugin installed as listed only once the new release passes inspection', async () => {
    const repo = repository(v1);
    const attestations = [scanRecord(v1, SIGNER)];
    const { releases } = releasesOf(repo, { policy: POLICY }, { index: listedIn(repo), attestations });
    const pin = (await inspected(releases)).pin;

    await releases.install((await inspected(releases)).token);
    repo.releases.push(v2);
    expect(await releases.updates([{ id: 'week-log', release: pin }], 'week-log')).toEqual([
      { id: 'week-log', latest: null, note: expect.stringMatching(/^v1\.1\.0 is not offered: Could not verify a scan record for this zip\./) },
    ]);

    attestations.push(scanRecord(v2, SIGNER));
    expect(await releases.updates([{ id: 'week-log', release: pin }], 'week-log')).toEqual([{ id: 'week-log', latest: 'v1.1.0', note: null }]);
    expect(readdirSync(join(temp.home, '.volant', 'staging'))).toEqual([]);
  });
});
