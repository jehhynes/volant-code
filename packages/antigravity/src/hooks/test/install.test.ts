import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agyHooksPath, HOOK_EVENTS, hookName, installAgyHooks, planAgyHookRemoval, planAgyHooks, removeAgyHooks } from '../install.js';
import { HOOK_SOURCE } from '../script.js';

// Absolute on the platform running the test, since only an absolute script path names a Volant Code folder.
const ROOT = process.platform === 'win32' ? 'C:/Users/ada' : '/home/ada';
const OWN = `${ROOT}/.volant/agy.mjs`;
const OTHER = `${ROOT}/test/.volant/agy.mjs`;
const OPERATOR = { 'lint-checker': { PostToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: './lint.sh', timeout: 10 }] }] } };
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('agy hook entries', () => {
  it('names one hook per folder in the case the platform compares', () => {
    expect(hookName('C:/Users/Ada/.volant/agy.mjs', 'win32')).toBe(hookName('c:/users/ada/.volant/agy.mjs', 'win32'));
    expect(hookName('/Users/Ada/.volant/agy.mjs', 'darwin')).toBe(hookName('/users/ada/.volant/agy.mjs', 'darwin'));
    expect(hookName('/home/Ada/.volant/agy.mjs', 'linux')).not.toBe(hookName('/home/ada/.volant/agy.mjs', 'linux'));
  });

  it('adds one named hook per installation with a handler for every event, keeping the operator’s and another installation’s', () => {
    const other = JSON.parse((planAgyHooks(null, OTHER, 'node') as { text: string }).text) as Record<string, unknown>;
    const plan = planAgyHooks(JSON.stringify({ ...OPERATOR, ...other }), OWN, 'node');
    const written = JSON.parse((plan as { text: string }).text) as Record<string, Record<string, unknown[]>>;
    const own = written[hookName(OWN)]!;

    expect(Object.keys(written)).toEqual(['lint-checker', hookName(OTHER), hookName(OWN)]);
    expect(Object.keys(own)).toEqual(HOOK_EVENTS.map(([event]) => event));
    expect(own['SessionStart']).toEqual([{ type: 'command', command: `node "${OWN}"`, timeout: 10 }]);
    expect(own['PreToolUse']).toEqual([{ matcher: '*', hooks: [{ type: 'command', command: `node "${OWN}"`, timeout: 10 }] }]);
    expect(planAgyHooks((plan as { text: string }).text, OWN, 'node')).toEqual({ unchanged: true });
  });

  it('replaces its own entry for another Node.js, drops a gone installation’s, and removes only its own', () => {
    const before = (planAgyHooks(JSON.stringify(OPERATOR), OWN, 'node') as { text: string }).text;
    const withOther = (planAgyHooks(before, OTHER, 'node') as { text: string }).text;
    const moved = JSON.parse((planAgyHooks(withOther, OWN, 'C:/node/node.exe', (folder) => folder === `${ROOT}/test/.volant`) as { text: string }).text) as Record<string, Record<string, Array<{ command: string }>>>;

    expect(Object.keys(moved)).toEqual(['lint-checker', hookName(OWN)]);
    expect(moved[hookName(OWN)]!['Stop']![0]!.command).toBe(`C:/node/node.exe "${OWN}"`);
    expect(JSON.parse((planAgyHookRemoval(withOther, OWN) as { text: string }).text)).toEqual({ ...OPERATOR, [hookName(OTHER)]: expect.any(Object) });
    expect(planAgyHookRemoval(JSON.stringify(OPERATOR), OWN)).toEqual({ unchanged: true });
  });

  it('leaves a file it cannot read alone, since agy drops a whole file with a bad entry', () => {
    expect(planAgyHooks('{', OWN, 'node')).toEqual({ error: expect.stringContaining('not valid JSON') });
    expect(planAgyHooks('[]', OWN, 'node')).toEqual({ error: expect.stringContaining('not a JSON object') });
    expect(planAgyHooks('{"x": 1}', OWN, 'node')).toEqual({ error: expect.stringContaining('The x entry') });
    expect(planAgyHookRemoval('{', OWN)).toMatchObject({ error: expect.any(String) });
  });

  it('installs the script and its entry under the settings lock, and removes the entry when a test home stops', async () => {
    const home = mkdtempSync(join(tmpdir(), 'volant-agy-home-'));
    const volantFolder = join(home, 'test', '.volant');
    const logged: string[] = [];

    dirs.push(home);
    mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
    writeFileSync(agyHooksPath(home), JSON.stringify(OPERATOR));

    expect(await installAgyHooks({ volantFolder, home, nodePath: () => 'node', serverRunning: async () => false })).toBeNull();
    expect(readFileSync(join(volantFolder, 'agy.mjs'), 'utf8')).toBe(HOOK_SOURCE);
    expect(Object.keys(JSON.parse(readFileSync(agyHooksPath(home), 'utf8')) as object)).toHaveLength(2);

    removeAgyHooks(volantFolder, home, (line) => logged.push(line), join(home, 'profile'));
    expect(JSON.parse(readFileSync(agyHooksPath(home), 'utf8'))).toEqual(OPERATOR);
    expect(logged).toEqual([expect.stringContaining("removed this server's hook entries")]);

    writeFileSync(agyHooksPath(home), '{');
    expect(await installAgyHooks({ volantFolder, home, nodePath: () => 'node', serverRunning: async () => false })).toContain('not valid JSON');
  });

  it("removes and logs the entries of Volant Code folders whose agy.mjs no longer exists, keeping a live one's, a running server's and the operator's", async () => {
    const home = mkdtempSync(join(tmpdir(), 'volant-agy-home-'));
    const folder = (name: string) => join(home, name, '.volant').replaceAll('\\', '/');
    const volantFolder = folder('test');
    const logged: string[] = [];

    dirs.push(home);
    mkdirSync(folder('kept'), { recursive: true });
    writeFileSync(join(folder('kept'), 'agy.mjs'), HOOK_SOURCE);
    // A home whose deletion stopped part way, on a file another process held.
    mkdirSync(folder('partly-deleted'), { recursive: true });

    let text = JSON.stringify(OPERATOR);

    for (const name of ['deleted', 'partly-deleted', 'kept', 'running']) {
      text = (planAgyHooks(text, `${folder(name)}/agy.mjs`, 'node') as { text: string }).text;
    }

    mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
    writeFileSync(agyHooksPath(home), text);

    expect(await installAgyHooks({ volantFolder, home, nodePath: () => 'node', serverRunning: async (other) => other === folder('running'), log: (line) => logged.push(line) })).toBeNull();
    expect(Object.keys(JSON.parse(readFileSync(agyHooksPath(home), 'utf8')) as object)).toEqual(['lint-checker', ...['kept', 'running', 'test'].map((name) => hookName(`${folder(name)}/agy.mjs`))]);
    expect(logged).toEqual(['deleted', 'partly-deleted'].map((name) => `hooks: removed the hook entries of ${folder(name)}, whose agy.mjs no longer exists, from ${agyHooksPath(home)}`));
  });
});
