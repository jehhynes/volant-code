import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOOK_SOURCE } from '../hooks.js';
import { claudeSettingsPath, installHooks, MARKER_KEEP_MS, markerPass, pruneMarkers, readMarkers, removeHooks } from '../install.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'volant-install-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('claudeSettingsPath', () => {
  it('uses CLAUDE_CONFIG_DIR when set', () => {
    expect(claudeSettingsPath('C:/Users/me', {})).toBe(join('C:/Users/me', '.claude', 'settings.json'));
    expect(claudeSettingsPath('C:/Users/me', { CLAUDE_CONFIG_DIR: 'D:/claude' })).toBe(join('D:/claude', 'settings.json'));
  });
});

describe('installHooks', () => {
  it("writes the hook and adds its entries, keeping existing settings, and removes this folder's contract hook entry an earlier build added", async () => {
    const volantFolder = join(dir, '.volant');
    const settings = join(dir, '.claude', 'settings.json');
    const contract = { matcher: 'compact|resume', hooks: [{ type: 'command', command: 'node', args: [join(volantFolder, 'contract.mjs').replaceAll('\\', '/')], timeout: 10 }] };
    mkdirSync(join(dir, '.claude'));
    writeFileSync(settings, JSON.stringify({ theme: 'dark', hooks: { SessionStart: [contract] } }));

    expect(await installHooks(volantFolder, settings, 'node')).toBeNull();
    expect(readFileSync(join(volantFolder, 'hook.mjs'), 'utf8')).toBe(HOOK_SOURCE);
    expect(existsSync(join(volantFolder, 'contract.mjs'))).toBe(false);

    const written = JSON.parse(readFileSync(settings, 'utf8'));
    expect(written.theme).toBe('dark');
    expect(written.hooks.Stop[0].hooks[0].args).toEqual([join(volantFolder, 'hook.mjs').replaceAll('\\', '/')]);
    expect(written.hooks.SessionStart).toEqual([{ hooks: [{ type: 'command', command: 'node', args: [join(volantFolder, 'hook.mjs').replaceAll('\\', '/')], async: true, timeout: 5 }] }]);

    const before = readFileSync(settings, 'utf8');
    expect(await installHooks(volantFolder, settings, 'node')).toBeNull();
    expect(readFileSync(settings, 'utf8')).toBe(before);
  });

  it('creates missing settings, and leaves malformed settings untouched with the reason', async () => {
    const settings = join(dir, 'new', 'settings.json');

    expect(await installHooks(join(dir, 'vc'), settings, 'node')).toBeNull();
    expect(Object.keys(JSON.parse(readFileSync(settings, 'utf8')).hooks)).toHaveLength(13);

    writeFileSync(settings, '{ broken');
    expect(await installHooks(join(dir, 'vc'), settings, 'node')).toBe('Claude settings.json is not valid JSON, so Volant Code did not add its hooks.');
    expect(readFileSync(settings, 'utf8')).toBe('{ broken');
  });

  it("removes and logs the entries of a Volant Code folder whose hook scripts no longer exist, keeping one with either script and a running server's", async () => {
    const volantFolder = join(dir, '.volant');
    const settings = join(dir, '.claude', 'settings.json');
    const gone = join(dir, 'deleted-home', '.volant').replaceAll('\\', '/');
    // A home whose deletion stopped part way, on a file another process held.
    const partly = join(dir, 'partly-deleted-home', '.volant').replaceAll('\\', '/');
    const stopped = join(dir, 'kept-home', '.volant').replaceAll('\\', '/');
    // An older installation, which wrote contract.mjs alone.
    const older = join(dir, 'older-home', '.volant').replaceAll('\\', '/');
    const running = join(dir, 'moved-home', '.volant').replaceAll('\\', '/');
    const entry = (other: string) => ({ hooks: [{ type: 'command', command: 'node', args: [`${other}/hook.mjs`], async: true, timeout: 5 }] });
    const asked: string[] = [];
    const lines: string[] = [];

    mkdirSync(stopped, { recursive: true });
    writeFileSync(join(stopped, 'hook.mjs'), HOOK_SOURCE);
    mkdirSync(partly, { recursive: true });
    mkdirSync(older, { recursive: true });
    writeFileSync(join(older, 'contract.mjs'), '');
    mkdirSync(join(dir, '.claude'));
    writeFileSync(settings, JSON.stringify({ hooks: { Stop: [entry(gone), entry(partly), entry(stopped), entry(older), entry(running)] } }));

    expect(await installHooks(volantFolder, settings, 'node', async (other) => (asked.push(other), other === running), (line) => lines.push(line))).toBeNull();
    expect(JSON.parse(readFileSync(settings, 'utf8')).hooks.Stop).toEqual([entry(stopped), entry(older), entry(running), entry(volantFolder.replaceAll('\\', '/'))]);
    expect(asked.sort()).toEqual([gone, partly, running].sort());
    expect(lines).toEqual([gone, partly].map((folder) => `hooks: removed the hook entries of ${folder}, whose hook scripts no longer exist, from ${settings}`));
  });
});

describe('installHooks while another server changes the settings', () => {
  it('keeps a change made while it checked the other folders, such as another server removing its entries as it stopped', async () => {
    const volantFolder = join(dir, '.volant');
    const settings = join(dir, '.claude', 'settings.json');
    const stopping = join(dir, 'stopping-home', '.volant').replaceAll('\\', '/');
    const deleted = join(dir, 'deleted-home', '.volant').replaceAll('\\', '/');
    const entry = (other: string) => ({ hooks: [{ type: 'command', command: 'node', args: [`${other}/hook.mjs`] }] });

    mkdirSync(stopping, { recursive: true });
    mkdirSync(join(dir, '.claude'));
    writeFileSync(settings, JSON.stringify({ hooks: { Stop: [entry(stopping), entry(deleted)] } }));

    expect(
      await installHooks(volantFolder, settings, 'node', async () => {
        // The other server stops for good and removes its entry before this install writes.
        writeFileSync(settings, JSON.stringify({ hooks: { Stop: [entry(deleted)] } }));
        return false;
      }),
    ).toBeNull();

    expect(JSON.parse(readFileSync(settings, 'utf8')).hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: 'node', args: [`${volantFolder.replaceAll('\\', '/')}/hook.mjs`], async: true, timeout: 5 }] }]);
  });
});

describe('installHooks while another server starts', () => {
  it('keeps the entries of a folder made again while it checked the other folders, and logs no removal', async () => {
    const volantFolder = join(dir, '.volant');
    const settings = join(dir, '.claude', 'settings.json');
    const returning = join(dir, 'returning-home', '.volant').replaceAll('\\', '/');
    const entry = { hooks: [{ type: 'command', command: 'node', args: [`${returning}/hook.mjs`] }] };
    const lines: string[] = [];

    mkdirSync(join(dir, '.claude'));
    writeFileSync(settings, JSON.stringify({ hooks: { Stop: [entry] } }));

    expect(
      await installHooks(volantFolder, settings, 'node', async () => {
        // A server starts in the folder after it was found missing, before this install writes.
        mkdirSync(returning, { recursive: true });
        writeFileSync(join(returning, 'hook.mjs'), HOOK_SOURCE);
        return false;
      }, (line) => lines.push(line)),
    ).toBeNull();

    expect(JSON.parse(readFileSync(settings, 'utf8')).hooks.Stop[0]).toEqual(entry);
    expect(lines).toEqual([]);
  });
});

describe('removeHooks', () => {
  const settingsPath = () => join(dir, '.claude', 'settings.json');
  const entry = (script: string, command = 'node') => ({ type: 'command', command, args: [script] });

  it("removes exactly this folder's entries, keeping other folders', the profile's and the user's own hooks", async () => {
    const volantFolder = join(dir, 'test-home', '.volant');
    const own = volantFolder.replaceAll('\\', '/');
    const other = join(dir, 'other-home', '.volant').replaceAll('\\', '/');
    const profile = join(dir, 'profile');
    const profileFolder = join(profile, '.volant').replaceAll('\\', '/');
    const lines: string[] = [];

    mkdirSync(join(dir, '.claude'));
    writeFileSync(settingsPath(), JSON.stringify({ theme: 'dark', hooks: { Stop: [{ hooks: [entry(`${profileFolder}/hook.mjs`)] }, { hooks: [entry(`${other}/hook.mjs`)] }] } }));
    expect(await installHooks(volantFolder, settingsPath(), 'node', async () => true)).toBeNull();

    // The user's own hooks that name this folder but are not Volant Code's entries.
    const settings = JSON.parse(readFileSync(settingsPath(), 'utf8'));
    settings.hooks.Stop.push({ hooks: [entry(`${own}/hook.mjs`, 'my-tool'), { type: 'command', command: `node ${own}/hook.mjs --mine` }] });
    settings.hooks.SessionStart.push({ hooks: [entry(`${own}/notes.mjs`)] });
    writeFileSync(settingsPath(), JSON.stringify(settings));

    removeHooks(volantFolder, settingsPath(), (line) => lines.push(line), profile);

    expect(JSON.parse(readFileSync(settingsPath(), 'utf8'))).toEqual({
      theme: 'dark',
      hooks: {
        Stop: [
          { hooks: [entry(`${profileFolder}/hook.mjs`)] },
          { hooks: [entry(`${other}/hook.mjs`)] },
          { hooks: [entry(`${own}/hook.mjs`, 'my-tool'), { type: 'command', command: `node ${own}/hook.mjs --mine` }] },
        ],
        SessionStart: [{ hooks: [entry(`${own}/notes.mjs`)] }],
      },
    });
    expect(lines).toEqual([`hooks: removed this server's hook entries from ${settingsPath()}`]);
  });

  it("leaves the profile's own folder's entries, and a missing settings file, alone", async () => {
    const profile = join(dir, 'profile');
    const lines: string[] = [];

    expect(await installHooks(join(profile, '.volant'), settingsPath(), 'node', async () => true)).toBeNull();
    const before = readFileSync(settingsPath(), 'utf8');

    removeHooks(join(profile, '.volant'), settingsPath(), (line) => lines.push(line), profile);
    expect(readFileSync(settingsPath(), 'utf8')).toBe(before);

    removeHooks(join(dir, 'test-home', '.volant'), join(dir, 'none', 'settings.json'), (line) => lines.push(line), profile);
    expect(existsSync(join(dir, 'none'))).toBe(false);
    expect(lines).toEqual([]);
  });

  it("leaves entries that only look like Volant Code's: another program, a hook that is not a command, a relative script", async () => {
    const volantFolder = join(dir, 'test-home', '.volant');
    const own = volantFolder.replaceAll('\\', '/');
    const lookalikes = [
      { type: 'command', command: 'echo>/tmp/node', args: [`${own}/hook.mjs`] },
      { type: 'prompt', command: 'node', args: [`${own}/hook.mjs`] },
    ];
    const relative = { type: 'command', command: 'node', args: ['./tools/.volant/hook.mjs'] };

    mkdirSync(join(dir, '.claude'));
    writeFileSync(settingsPath(), JSON.stringify({ hooks: { Stop: [{ hooks: lookalikes }, { hooks: [relative] }] } }));
    // The relative entry names a folder that does not exist from here, which an install must not take as gone.
    expect(await installHooks(volantFolder, settingsPath(), 'node', async () => false)).toBeNull();
    removeHooks(volantFolder, settingsPath(), () => {}, join(dir, 'profile'));

    expect(JSON.parse(readFileSync(settingsPath(), 'utf8'))).toEqual({ hooks: { Stop: [{ hooks: lookalikes }, { hooks: [relative] }] } });
  });

  it.runIf(process.platform === 'win32')('removes an entry whose script path differs only in case and slashes, as Windows names one file', () => {
    const volantFolder = join(dir, 'test-home', '.volant');
    const upper = join(dir, 'TEST-HOME', '.volant', 'hook.mjs');

    mkdirSync(join(dir, '.claude'));
    writeFileSync(settingsPath(), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node', args: [upper] }] }] } }));
    removeHooks(volantFolder, settingsPath(), () => {}, join(dir, 'profile'));

    expect(JSON.parse(readFileSync(settingsPath(), 'utf8'))).toEqual({ hooks: {} });
  });

  it.each([
    ['an event that is not a list', {}],
    ['a group without a hooks list', [{ hooks: {} }]],
  ])('leaves settings with %s untouched, though another event holds its entry, and logs why', (_case, sessionStart) => {
    const lines: { line: string; level: string | undefined }[] = [];
    const text = JSON.stringify({ hooks: { SessionStart: sessionStart, Stop: [{ hooks: [{ type: 'command', command: 'node', args: [`${join(dir, 'test-home', '.volant').replaceAll('\\', '/')}/hook.mjs`] }] }] } });

    mkdirSync(join(dir, '.claude'));
    writeFileSync(settingsPath(), text);
    removeHooks(join(dir, 'test-home', '.volant'), settingsPath(), (line, level) => lines.push({ line, level }), join(dir, 'profile'));

    expect(readFileSync(settingsPath(), 'utf8')).toBe(text);
    expect(lines).toEqual([{ line: `hooks: Claude settings.json has an unexpected hooks.SessionStart, so Volant Code left its hook entries in it. (${settingsPath()})`, level: 'warn' }]);
  });

  it('leaves malformed settings untouched and logs why', () => {
    const lines: { line: string; level: string | undefined }[] = [];

    mkdirSync(join(dir, '.claude'));
    writeFileSync(settingsPath(), '{ broken');
    removeHooks(join(dir, 'test-home', '.volant'), settingsPath(), (line, level) => lines.push({ line, level }), join(dir, 'profile'));

    expect(readFileSync(settingsPath(), 'utf8')).toBe('{ broken');
    expect(lines).toEqual([{ line: `hooks: Claude settings.json is not valid JSON, so Volant Code left its hook entries in it. (${settingsPath()})`, level: 'warn' }]);
  });
});

describe('readMarkers', () => {
  const fields = { cwd: null, promptTool: null, backgroundTypes: [] };
  const marker = (sessionId: string, event = 'Stop', at?: number) => ({ sessionId, event, ...fields, ...(at === undefined ? {} : { at }) });
  it('reads current markers by session ID and skips incomplete or unreadable ones', () => {
    expect(readMarkers(join(dir, 'none')).size).toBe(0);

    mkdirSync(join(dir, 'activity'));
    writeFileSync(join(dir, 'activity', 'a.json'), JSON.stringify(marker('a')));
    writeFileSync(join(dir, 'activity', 'b.json'), '{');
    writeFileSync(join(dir, 'activity', 'c.json.1.tmp'), '{}');
    writeFileSync(join(dir, 'activity', 'old.json'), JSON.stringify({ sessionId: 'old', event: 'Stop', backgroundTasks: 1 }));

    expect([...readMarkers(dir)]).toEqual([['a', marker('a')]]);
  });

  /** Writes a marker file whose mtime is an hour old, so a read does not count it as just written. */
  const writeOld = (file: string, text: string, mtime = new Date(Date.now() - 3_600_000)) => {
    writeFileSync(join(dir, 'activity', file), text);
    utimesSync(join(dir, 'activity', file), mtime, mtime);
  };

  it('reads a file again only when its stat changed', () => {
    mkdirSync(join(dir, 'activity'));
    const mtime = new Date(Date.now() - 3_600_000);
    writeOld('a.json', JSON.stringify(marker('a')), mtime);
    expect(readMarkers(dir).get('a')?.event).toBe('Stop');

    // Same size and mtime in the same file: the earlier read stands, which shows the file was not read again.
    writeOld('a.json', JSON.stringify(marker('a', 'Stap')), mtime);
    expect(readMarkers(dir).get('a')?.event).toBe('Stop');

    writeOld('a.json', JSON.stringify(marker('a', 'StopFailure')), mtime);
    expect(readMarkers(dir).get('a')?.event).toBe('StopFailure');

    writeOld('a.json', JSON.stringify(marker('a', 'StopFailurf')), new Date(mtime.getTime() + 1000));
    expect(readMarkers(dir).get('a')?.event).toBe('StopFailurf');
  });

  it('reads a replaced file of the same size and mtime again', () => {
    mkdirSync(join(dir, 'activity'));
    const mtime = new Date(Date.now() - 3_600_000);
    writeOld('a.json', JSON.stringify(marker('a')), mtime);
    expect(readMarkers(dir).get('a')?.event).toBe('Stop');

    // The hook writes a temporary file and renames it over the marker, which gives the marker a new file ID.
    writeOld('a.json.1.tmp', JSON.stringify(marker('a', 'Stap')), mtime);
    renameSync(join(dir, 'activity', 'a.json.1.tmp'), join(dir, 'activity', 'a.json'));
    expect(readMarkers(dir).get('a')?.event).toBe('Stap');
  });

  it('reads a file that failed to parse again on the next read, even with the same stat', () => {
    mkdirSync(join(dir, 'activity'));
    const mtime = new Date(Date.now() - 3_600_000);
    const text = JSON.stringify(marker('a'));
    writeOld('a.json', text.slice(0, -1) + 'x', mtime);
    writeOld('n.json', 'null', mtime);
    expect(readMarkers(dir).size).toBe(0);

    // Same size and mtime, in the same file.
    writeOld('a.json', text, mtime);
    expect([...readMarkers(dir).keys()]).toEqual(['a']);
  });

  it('sees a new file ID when a file of the same size and mtime is renamed over a marker, as the hook writes one', () => {
    mkdirSync(join(dir, 'activity'));
    const mtime = new Date(Date.now() - 3_600_000);
    const path = join(dir, 'activity', 'a.json');
    writeOld('a.json', JSON.stringify(marker('a')), mtime);
    const before = statSync(path, { bigint: true });

    writeOld('a.json.1.tmp', JSON.stringify(marker('a', 'Stap')), mtime);
    renameSync(join(dir, 'activity', 'a.json.1.tmp'), path);
    const after = statSync(path, { bigint: true });

    expect([after.size, after.mtimeNs]).toEqual([before.size, before.mtimeNs]);
    expect(after.ino).not.toBe(before.ino);
  });

  it('reads a just-written file again even when its stat is unchanged', () => {
    mkdirSync(join(dir, 'activity'));
    const mtime = new Date();
    writeOld('a.json', JSON.stringify(marker('a')), mtime);
    expect(readMarkers(dir).get('a')?.event).toBe('Stop');

    writeOld('a.json', JSON.stringify(marker('a', 'Stap')), mtime);
    expect(readMarkers(dir).get('a')?.event).toBe('Stap');
  });

  it('drops removed files, adds new ones and reads a fixed unreadable one', () => {
    mkdirSync(join(dir, 'activity'));
    writeOld('a.json', JSON.stringify(marker('a')));
    writeOld('b.json', '{');
    expect([...readMarkers(dir).keys()]).toEqual(['a']);

    rmSync(join(dir, 'activity', 'a.json'));
    writeOld('b.json', JSON.stringify(marker('b')));
    writeOld('c.json', JSON.stringify(marker('c')));
    expect([...readMarkers(dir).keys()].sort()).toEqual(['b', 'c']);

    rmSync(join(dir, 'activity'), { recursive: true });
    expect(readMarkers(dir).size).toBe(0);
  });

  it('keys markers by their session ID, not their file name, as before', () => {
    mkdirSync(join(dir, 'activity'));
    writeOld('x.json', JSON.stringify(marker('a', 'Stop', 1)));
    expect([...readMarkers(dir)]).toEqual([['a', marker('a', 'Stop', 1)]]);
  });

  it('answers every read in a pass from one read of the folder', () => {
    mkdirSync(join(dir, 'activity'));
    writeOld('a.json', JSON.stringify(marker('a')));

    const seen = markerPass(() => {
      const first = readMarkers(dir);
      first.delete('a');
      writeOld('b.json', JSON.stringify(marker('b')));
      const second = markerPass(() => readMarkers(dir));

      return [first.size, [...second.keys()]];
    });

    // A caller's change to its map does not reach the next caller, and the file written during the pass is read after it.
    expect(seen).toEqual([0, ['a']]);
    expect([...readMarkers(dir).keys()].sort()).toEqual(['a', 'b']);
  });

  it('ends a pass that throws', () => {
    mkdirSync(join(dir, 'activity'));
    expect(() => markerPass(() => { readMarkers(dir); throw new Error('boom'); })).toThrow('boom');
    writeOld('a.json', JSON.stringify(marker('a')));
    expect([...readMarkers(dir).keys()]).toEqual(['a']);
  });
});

describe('pruneMarkers', () => {
  const write = (file: string, text: string, ageMs: number) => {
    const path = join(dir, 'activity', file);
    writeFileSync(path, text);
    const at = new Date(Date.now() - ageMs);
    utimesSync(path, at, at);
  };
  const left = () => readdirSync(join(dir, 'activity')).sort();

  it('deletes only week-old markers of sessions nobody knows', () => {
    mkdirSync(join(dir, 'activity'));
    const old = MARKER_KEEP_MS + 60_000;
    write('gone.json', JSON.stringify({ sessionId: 'gone', event: 'Stop' }), old);
    write('bad.json', '{', old);
    write('known.json', JSON.stringify({ sessionId: 'known', event: 'Stop' }), old);
    // Known by the session ID inside, under another file name.
    write('renamed.json', JSON.stringify({ sessionId: 'retired', event: 'Stop' }), old);
    write('recent.json', JSON.stringify({ sessionId: 'recent', event: 'Stop' }), MARKER_KEEP_MS - 60_000);
    write('other.json.1.tmp', '{}', old);
    const known = new Set(['known', 'retired']);

    expect(pruneMarkers(dir, (id) => known.has(id), Date.now())).toEqual({ removed: 2, failed: 0 });
    expect(left()).toEqual(['known.json', 'other.json.1.tmp', 'recent.json', 'renamed.json']);
    expect(readMarkers(dir).has('gone')).toBe(false);
  });

  it('counts a marker it cannot delete, and reads no folder that is missing', () => {
    expect(pruneMarkers(join(dir, 'none'), () => false, Date.now())).toEqual({ removed: 0, failed: 0 });
    mkdirSync(join(dir, 'activity'));
    // A folder named like a marker cannot be removed as a file.
    mkdirSync(join(dir, 'activity', 'stuck.json'));
    const at = new Date(Date.now() - MARKER_KEEP_MS - 60_000);
    utimesSync(join(dir, 'activity', 'stuck.json'), at, at);

    expect(pruneMarkers(dir, () => false, Date.now())).toEqual({ removed: 0, failed: 1 });
    expect(existsSync(join(dir, 'activity', 'stuck.json'))).toBe(true);
  });
});
