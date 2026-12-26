import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agyEnvironment, launchSettings, modeArgs, resumeArgs, startArgs, writeLaunch } from '../launch.js';
import { agySettings } from '../../settings.js';
import { launchFiles } from '../../hooks/script.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the launch recipe', () => {
  it('maps each shared permission mode to agy’s, Bypass permissions as accept-edits with the skip flag, and defaults to Accept edits', () => {
    expect(modeArgs('acceptEdits')).toEqual(['--mode', 'accept-edits']);
    expect(modeArgs('auto')).toEqual(['--mode', 'auto']);
    expect(modeArgs('bypassPermissions')).toEqual(['--mode', 'accept-edits', '--dangerously-skip-permissions']);
    // A session an earlier build started keeps agy's own mode on a resume.
    expect(modeArgs('plan')).toEqual(['--mode', 'plan']);
    expect(resumeArgs('conv-1', 'gemini-4-neon-low', 'S.json', 'bypassPermissions')).toEqual(['--conversation', 'conv-1', '--model', 'gemini-4-neon-low', '--mode', 'accept-edits', '--dangerously-skip-permissions', '--settings', 'S.json']);
    const settings = agySettings('linux');
    expect([settings.permissionModes, settings.fields.find((field) => field.key === 'permissionMode')?.default]).toEqual([['acceptEdits', 'auto', 'bypassPermissions'], 'acceptEdits']);
  });

  it('starts with the prompt, the effort-named variant alone, accept-edits and the launch’s settings file, never --effort', () => {
    expect(startArgs('Fix it', 'gemini-4-hydrogen-low', 'S.json')).toEqual(['-i', 'Fix it', '--model', 'gemini-4-hydrogen-low', '--mode', 'accept-edits', '--settings', 'S.json']);
    expect(startArgs('', 'gemini-4-neon-high', 'S.json')).toEqual(['--model', 'gemini-4-neon-high', '--mode', 'accept-edits', '--settings', 'S.json']);
    expect(resumeArgs('conv-1', 'gemini-4-neon-low', 'S.json')).toEqual(['--conversation', 'conv-1', '--model', 'gemini-4-neon-low', '--mode', 'accept-edits', '--settings', 'S.json']);
  });

  it('trusts the session’s folder, draws in the alternate buffer lets it read every work item’s artifacts, and on Windows allows only the session’s report and session commands', () => {
    expect(launchSettings('C:/work/repo', 'node', 'C:\\h\\.volant', 's-1', 'win32')).toEqual({
      trustedWorkspaces: ['C:/work/repo'],
      altScreenMode: 'always',
      permissions: { allow: [`read_file(${join('C:\\h\\.volant', 'artifacts')})`, expect.stringMatching(/^command\(regex:\^node "C:\/h\/\\\.volant\/server\\\.js" \(report .* s-1\(/)] },
    });
  });

  it('allows no command without a prompt off Windows, whose shells the report rule was not measured against', () => {
    for (const platform of ['linux', 'darwin']) {
      expect(launchSettings('/work/repo', 'node', '/home/ada/.volant', 's-1', platform)).toEqual({ trustedWorkspaces: ['/work/repo'], altScreenMode: 'always', permissions: { allow: [`read_file(${join('/home/ada/.volant', 'artifacts')})`] } });
    }
  });

  it('gives the process the folder and launch the hook script checks, and none of an agent session’s markers', () => {
    const env = agyEnvironment({ PATH: 'C:\\bin', VSCODE_PID: '1', ANTIGRAVITY_CONVERSATION_ID: 'x', CLAUDE_ARTIFACTS_DIR: 'old', VOLANT_SESSION_TOKEN: 'inherited', KEEP: 'yes' }, 'agy', 'C:\\h\\.volant', 'L1', 'C:/art', 'vsc_own');

    expect(env).toMatchObject({ KEEP: 'yes', TERM: 'xterm-256color', VOLANT_FOLDER: 'C:/h/.volant', VOLANT_LAUNCH: 'L1', CLAUDE_ARTIFACTS_DIR: 'C:/art', VOLANT_SESSION_TOKEN: 'vsc_own' });
    expect(env).not.toHaveProperty('VSCODE_PID');
    expect(env).not.toHaveProperty('ANTIGRAVITY_CONVERSATION_ID');
  });

  it('writes the launch’s event log, instructions and settings before its spawn', () => {
    const folder = mkdtempSync(join(tmpdir(), 'volant-agy-'));

    dirs.push(folder);

    const settings = writeLaunch(folder, 'L1', 'Report with server.js.', { altScreenMode: 'always' });
    const files = launchFiles(folder, 'L1');

    expect(settings).toBe(files.settings);
    expect([readFileSync(files.events, 'utf8'), readFileSync(files.instructions, 'utf8'), JSON.parse(readFileSync(files.settings, 'utf8'))]).toEqual(['', 'Report with server.js.', { altScreenMode: 'always' }]);
  });
});
