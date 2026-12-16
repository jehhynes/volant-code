import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installCodexHooks, removeCodexHooks } from '../install.js';

let dir: string;
let codexHome: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'volant-codex-install-'));
  codexHome = join(dir, '.codex');
  mkdirSync(codexHome);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const hooksPath = () => join(codexHome, 'hooks.json');
const folder = (name: string) => join(dir, name, '.volant').replaceAll('\\', '/');
const group = (command: string) => ({ hooks: [{ type: 'command', command, timeout: 10 }] });
const contract = (volantFolder: string) => group(`node "${volantFolder}/contract.mjs"`);
const install = (volantFolder: string, running: (folder: string) => Promise<boolean>, log: (line: string) => void = () => {}) =>
  installCodexHooks({ launch: () => ({ file: 'codex', args: [], program: 'codex' }), nodePath: () => 'node', volantFolder, codexHome, env: {}, trust: async () => null, serverRunning: running, log });

describe('installCodexHooks', () => {
  it("removes and logs the entries of a Volant Code folder whose contract.mjs no longer exists, keeping an existing one's", async () => {
    const lines: string[] = [];

    mkdirSync(folder('kept-home'), { recursive: true });
    writeFileSync(join(folder('kept-home'), 'contract.mjs'), '');
    // A home whose deletion stopped part way, on a file another process held.
    mkdirSync(folder('partly-deleted-home'), { recursive: true });
    writeFileSync(hooksPath(), JSON.stringify({ hooks: { SessionStart: [contract(folder('deleted-home')), contract(folder('partly-deleted-home')), contract(folder('kept-home'))] } }));

    expect(await install(folder('test-home'), async () => false, (line) => lines.push(line))).toBeNull();
    expect(JSON.parse(readFileSync(hooksPath(), 'utf8')).hooks.SessionStart).toEqual([contract(folder('kept-home')), contract(folder('test-home'))]);
    expect(lines).toEqual(['deleted-home', 'partly-deleted-home'].map((name) => `hooks: removed the hook entries of ${folder(name)}, whose contract.mjs no longer exists, from ${hooksPath()}`));
  });
});

describe('installCodexHooks while another server starts', () => {
  it('keeps the entries of a folder made again while it checked the other folders, and logs no removal', async () => {
    const lines: string[] = [];

    writeFileSync(hooksPath(), JSON.stringify({ hooks: { SessionStart: [contract(folder('returning-home'))] } }));

    expect(
      await install(folder('test-home'), async () => {
        // A server starts in the folder after it was found missing, before this install writes.
        mkdirSync(folder('returning-home'), { recursive: true });
        writeFileSync(join(folder('returning-home'), 'contract.mjs'), '');
        return false;
      }, (line) => lines.push(line)),
    ).toBeNull();

    expect(JSON.parse(readFileSync(hooksPath(), 'utf8')).hooks.SessionStart).toEqual([contract(folder('returning-home')), contract(folder('test-home'))]);
    expect(lines).toEqual([]);
  });
});

describe('removeCodexHooks', () => {
  it("removes exactly this folder's entry, keeping other folders', the profile's and the user's own hooks", async () => {
    const profile = join(dir, 'profile');
    const own = folder('test-home');
    const theirs = group(`my-tool "${own}/contract.mjs"`);
    const lines: string[] = [];

    writeFileSync(hooksPath(), JSON.stringify({ other: true, hooks: { SessionStart: [contract(folder('profile')), contract(folder('other-home')), theirs] } }));
    expect(await install(own, async () => true)).toBeNull();

    removeCodexHooks(own, codexHome, (line) => lines.push(line), profile);

    expect(JSON.parse(readFileSync(hooksPath(), 'utf8'))).toEqual({ other: true, hooks: { SessionStart: [contract(folder('profile')), contract(folder('other-home')), theirs] } });
    expect(lines).toEqual([`hooks: removed this server's hook entries from ${hooksPath()}`]);
  });

  it("leaves the profile's own folder's entry alone", async () => {
    const profile = join(dir, 'profile');

    expect(await install(folder('profile'), async () => true)).toBeNull();
    const before = readFileSync(hooksPath(), 'utf8');

    removeCodexHooks(folder('profile'), codexHome, () => {}, profile);
    expect(readFileSync(hooksPath(), 'utf8')).toBe(before);
  });

  it("leaves hooks that only look like Volant Code's: another program, a hook that is not a command", () => {
    const own = folder('test-home');
    const lookalikes = [group(`echo>/tmp/node "${own}/contract.mjs"`), { hooks: [{ type: 'prompt', command: `node "${own}/contract.mjs"` }] }];

    writeFileSync(hooksPath(), JSON.stringify({ hooks: { SessionStart: lookalikes } }));
    removeCodexHooks(own, codexHome, () => {}, join(dir, 'profile'));

    expect(JSON.parse(readFileSync(hooksPath(), 'utf8'))).toEqual({ hooks: { SessionStart: lookalikes } });
  });

  it.runIf(process.platform === 'win32')('removes an entry whose script path differs only in case, as Windows names one file', () => {
    writeFileSync(hooksPath(), JSON.stringify({ hooks: { SessionStart: [contract(folder('TEST-HOME'))] } }));
    removeCodexHooks(folder('test-home'), codexHome, () => {}, join(dir, 'profile'));

    expect(JSON.parse(readFileSync(hooksPath(), 'utf8'))).toEqual({ hooks: {} });
  });

  it.each([
    ['an event that is not a list', {}],
    ['a group without a hooks list', [{ hooks: {} }]],
  ])('leaves hooks.json with %s untouched, though another event holds its entry, and logs why', (_case, stop) => {
    const lines: { line: string; level: string | undefined }[] = [];
    const text = JSON.stringify({ hooks: { Stop: stop, SessionStart: [contract(folder('test-home'))] } });

    writeFileSync(hooksPath(), text);
    removeCodexHooks(folder('test-home'), codexHome, (line, level) => lines.push({ line, level }), join(dir, 'profile'));

    expect(readFileSync(hooksPath(), 'utf8')).toBe(text);
    expect(lines).toEqual([{ line: `hooks: The Stop entry of Codex hooks.json is not a list of hook groups, so Volant Code left it alone. (${hooksPath()})`, level: 'warn' }]);
  });

  it('logs a hooks.json it cannot read and leaves it, rather than taking it as empty', () => {
    const lines: string[] = [];

    // A folder in the file's place, which reads fail on with EISDIR.
    mkdirSync(hooksPath());
    removeCodexHooks(folder('test-home'), codexHome, (line) => lines.push(line), join(dir, 'profile'));

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^hooks: could not remove this server's hook entries from .*hooks\.json: /);
  });

  it('leaves a malformed hooks.json untouched and logs why', () => {
    const lines: { line: string; level: string | undefined }[] = [];

    writeFileSync(hooksPath(), '{ broken');
    removeCodexHooks(folder('test-home'), codexHome, (line, level) => lines.push({ line, level }), join(dir, 'profile'));

    expect(readFileSync(hooksPath(), 'utf8')).toBe('{ broken');
    expect(lines).toEqual([{ line: `hooks: Codex hooks.json is not valid JSON, so Volant Code left it alone. (${hooksPath()})`, level: 'warn' }]);
  });
});
