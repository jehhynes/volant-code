import { describe, expect, it } from 'vitest';
import type { ExecResult } from '@volant/domain/contract/harness';
import { agyCandidates, agySignIn, agyVersion, detectAntigravity } from '../program.js';

const result = (patch: Partial<ExecResult>): ExecResult => ({ code: 0, stdout: '', stderr: '', missing: false, timedOut: false, ...patch });

describe('Antigravity detection', () => {
  it('reads the bare version `agy --version` prints', () => {
    expect(agyVersion('1.5.31\r\n')).toBe('1.5.31');
    expect(agyVersion('agy 1.5.31')).toBeNull();
  });

  it('reads the sign-in from `agy login --status`’s exit code, keeping a known method and never the account', () => {
    expect(agySignIn(0, 'Signed in as user@example.com (Google OAuth).')).toEqual({ signedIn: true, method: 'Google OAuth' });
    expect(agySignIn(0, 'Signed in as user@example.com (Some new way).')).toEqual({ signedIn: true });
    expect(agySignIn(1, 'Not signed in.')).toEqual({ signedIn: false });
    expect(agySignIn(2, '')).toBeNull();
  });

  it('detects the version and sign-in through the launch, and fails a launch that gives no version', async () => {
    const launch = { file: 'agy', args: [], program: 'agy' };
    const answers: Record<string, ExecResult> = { '--version': result({ stdout: '1.5.31\n' }), 'login --status': result({ stdout: 'Signed in as user@example.com (Google OAuth).\n' }) };

    expect(await detectAntigravity(launch, { exec: async (_file, args) => answers[args.join(' ')]! })).toEqual({ version: '1.5.31', signedIn: true, method: 'Google OAuth' });
    expect(await detectAntigravity(launch, { exec: async () => result({ missing: true, code: null }) })).toMatchObject({ error: expect.any(String) });
  });

  it('looks where the install scripts put agy on each platform', () => {
    expect(agyCandidates('win32', { LOCALAPPDATA: 'C:\\Users\\ada\\AppData\\Local' }, 'C:\\Users\\ada')).toEqual(['C:\\Users\\ada\\AppData\\Local\\agy\\bin\\agy.exe']);
    expect(agyCandidates('win32', {}, 'C:\\Users\\ada')).toEqual([]);
    expect(agyCandidates('linux', {}, '/home/ada')).toEqual(['/home/ada/.local/bin/agy']);
  });
});
