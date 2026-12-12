import { describe, expect, it } from 'vitest';
import type { Exec, ExecResult } from '@volant/domain/contract/provider';
import { tailscaleCli, tailscaleIdentity } from '../tailscale.js';

/** `tailscale status --json` as Tailscale 1.98 prints it, cut to the fields read, with another user's peer whose UserID comes later. */
const STATUS = `{
  "Version": "1.98.4",
  "BackendState": "Running",
  "Self": { "ID": "n1", "HostName": "PC", "DNSName": "PC.tail1234.ts.net.", "OS": "windows", "UserID": 9007199254740993, "TailscaleIPs": ["100.64.0.1", "fd7a:115c:a1e0::1"] },
  "Peer": { "k": { "DNSName": "phone.tail1234.ts.net.", "UserID": 2 } },
  "User": {
    "2": { "ID": 2, "LoginName": "other@example.com" },
    "9007199254740993": { "ID": 9007199254740993, "LoginName": "Alex@Example.com", "DisplayName": "Alex" }
  }
}`;

const result = (over: Partial<ExecResult>): ExecResult => ({ code: 0, stdout: '', stderr: '', missing: false, timedOut: false, ...over });

/** An exec that answers each file from `answers`, recording the calls. */
function fakeExec(answers: Record<string, ExecResult>, calls: string[][], envs: Array<Record<string, string> | undefined> = []): Exec {
  return async (file, args, options) => {
    calls.push([file, ...args]);
    envs.push(options.env);
    return answers[file] ?? result({ code: null, missing: true });
  };
}

describe('tailscaleIdentity', () => {
  it("reads this machine's name and its owner's login, a user ID beyond a JavaScript number included", async () => {
    const calls: string[][] = [];

    expect(await tailscaleIdentity(fakeExec({ tailscale: result({ stdout: STATUS }) }, calls), tailscaleCli('linux'))).toEqual({ host: 'pc.tail1234.ts.net', login: 'alex@example.com', addresses: ['100.64.0.1', 'fd7a:115c:a1e0::1'] });
    expect(calls).toEqual([['tailscale', 'status', '--json']]);
  });

  it("tries the Windows install folder or the macOS app's CLI when tailscale is not on PATH, and nothing more on Linux", async () => {
    const windows = 'C:\\Program Files\\Tailscale\\tailscale.exe';
    const mac = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';

    // The macOS app's executable is told to act as the CLI, since a server started at login has no terminal.
    for (const [platform, installed, env] of [['win32', windows, undefined], ['darwin', mac, { TAILSCALE_BE_CLI: '1' }]] as const) {
      const calls: string[][] = [];
      const envs: Array<Record<string, string> | undefined> = [];

      expect(await tailscaleIdentity(fakeExec({ [installed]: result({ stdout: STATUS }) }, calls, envs), tailscaleCli(platform))).toEqual({ host: 'pc.tail1234.ts.net', login: 'alex@example.com', addresses: ['100.64.0.1', 'fd7a:115c:a1e0::1'] });
      expect(calls.map((call) => call[0])).toEqual(['tailscale', installed]);
      expect(envs).toEqual([undefined, env]);
    }

    const calls: string[][] = [];

    expect(await tailscaleIdentity(fakeExec({ [windows]: result({ stdout: STATUS }), [mac]: result({ stdout: STATUS }) }, calls), tailscaleCli('linux'))).toEqual({ error: 'the tailscale command was not found' });
    expect(calls.map((call) => call[0])).toEqual(['tailscale']);
  });

  it('says why when tailscale fails, is stopped, has no MagicDNS name, names no owner, or prints no JSON', async () => {
    const answer = async (over: Partial<ExecResult>) => tailscaleIdentity(fakeExec({ tailscale: result(over) }, []), tailscaleCli('linux'));

    expect(await answer({ code: 1, stderr: 'failed to connect to local tailscaled\n' })).toEqual({ error: 'tailscale status failed: failed to connect to local tailscaled' });
    expect(await answer({ stdout: STATUS.replace('"Running"', '"Stopped"') })).toEqual({ error: 'Tailscale is not running (Stopped)' });
    expect(await answer({ stdout: STATUS.replace('PC.tail1234.ts.net.', '') })).toEqual({ error: 'Tailscale gave no machine name (none); turn on MagicDNS' });
    expect(await answer({ stdout: STATUS.replace('"Alex@Example.com"', 'null') })).toEqual({ error: "Tailscale named no login for this machine's owner" });
    expect(await answer({ stdout: 'not json' })).toEqual({ error: 'tailscale status did not answer JSON' });
    // With no Self.UserID, a peer's user is never taken for the owner.
    expect(await answer({ stdout: STATUS.replace('"UserID": 9007199254740993, ', '') })).toEqual({ error: "Tailscale named no login for this machine's owner" });
    // Two users whose IDs read as the same number leave the owner unknown.
    expect(await answer({ stdout: STATUS.replace('"2": { "ID": 2,', '"9007199254740992": { "ID": 9007199254740992,') })).toEqual({ error: "Tailscale named no login for this machine's owner" });
  });
});
