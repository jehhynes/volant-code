import { describe, expect, it } from 'vitest';
import type { Exec, ExecResult } from '@volant/domain/contract/harness';
import { tailscaleCli, tailscaleIdentity, tailscaleUnserved } from '../tailscale.js';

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

/** `tailscale serve status --json` as Tailscale 1.106 prints it after `tailscale serve --bg 47616`, with the machine's name replaced. */
const SERVED = `{
  "TCP": { "443": { "HTTPS": true } },
  "Web": { "pc.tail1234.ts.net:443": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:47616" } } } }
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

    expect(await tailscaleIdentity(fakeExec({ [windows]: result({ stdout: STATUS }), [mac]: result({ stdout: STATUS }) }, calls), tailscaleCli('linux'))).toEqual({ error: 'the tailscale command was not found. Install Tailscale from https://tailscale.com/download' });
    expect(calls.map((call) => call[0])).toEqual(['tailscale']);
  });

  it('says why when tailscale fails, is stopped, has no MagicDNS name, names no owner, or prints no JSON', async () => {
    const answer = async (over: Partial<ExecResult>) => tailscaleIdentity(fakeExec({ tailscale: result(over) }, []), tailscaleCli('linux'));

    expect(await answer({ code: 1, stderr: 'failed to connect to local tailscaled\n' })).toEqual({ error: 'tailscale status failed: failed to connect to local tailscaled' });
    expect(await answer({ stdout: STATUS.replace('"Running"', '"Stopped"') })).toEqual({ error: 'Tailscale is not running (Stopped). Start Tailscale and sign in' });
    expect(await answer({ stdout: STATUS.replace('PC.tail1234.ts.net.', '') })).toEqual({ error: 'Tailscale gave no machine name (none). Turn on MagicDNS' });
    expect(await answer({ stdout: STATUS.replace('"Alex@Example.com"', 'null') })).toEqual({ error: "Tailscale named no login for this machine's owner" });
    expect(await answer({ stdout: 'not json' })).toEqual({ error: 'the answer of tailscale status is not JSON' });
    // With no Self.UserID, a peer's user is never taken for the owner.
    expect(await answer({ stdout: STATUS.replace('"UserID": 9007199254740993, ', '') })).toEqual({ error: "Tailscale named no login for this machine's owner" });
    // Two users whose IDs read as the same number leave the owner unknown.
    expect(await answer({ stdout: STATUS.replace('"2": { "ID": 2,', '"9007199254740992": { "ID": 9007199254740992,') })).toEqual({ error: "Tailscale named no login for this machine's owner" });
  });
});

describe('tailscaleUnserved', () => {
  const HOST = 'pc.tail1234.ts.net';
  const ask = (over: Partial<ExecResult>) => tailscaleUnserved(fakeExec({ tailscale: result(over) }, []), tailscaleCli('linux'), HOST, async () => 47616);

  it('gives the command that serves the page while nothing is served at the root of its name', async () => {
    const why = `Tailscale does not serve this computer's page yet, so https://${HOST} will not open. Select "Set up Tailscale" in Settings › Devices, or run this command in a terminal on this computer, then try again: tailscale serve --bg 47616`;

    expect(await ask({ stdout: '{}\n' })).toBe(why);
    expect(await ask({ stdout: 'null' })).toBe(why);
    // Another app's path, port or name does not serve the page.
    expect(await ask({ stdout: SERVED.replace('"/":', '"/other":') })).toBe(why);
    expect(await ask({ stdout: SERVED.replace(':443"', ':8443"') })).toBe(why);
    expect(await ask({ stdout: SERVED.replace(HOST, 'old.tail1234.ts.net') })).toBe(why);
  });

  it('gives none while something is served there, in the background or by an open terminal, or when Tailscale does not say', async () => {
    expect(await ask({ stdout: SERVED })).toBeNull();
    expect(await ask({ stdout: `{ "Foreground": { "abc": ${SERVED} } }` })).toBeNull();
    expect(await ask({ stdout: SERVED.replace('"/":', '"/page":') })).toBeNull();
    expect(await ask({ code: 1, stderr: 'unknown subcommand' })).toBeNull();
    expect(await ask({ stdout: 'not json' })).toBeNull();
    expect(await ask({ code: null, missing: true })).toBeNull();
  });

  it('names no port to serve while the web UI is not on its own, which another program may hold', async () => {
    const why = await tailscaleUnserved(fakeExec({ tailscale: result({ stdout: '{}' }) }, []), tailscaleCli('linux'), HOST, async () => null);

    expect(why).toContain('set another web.port in settings.json');
    expect(why).not.toContain('serve --bg');
  });

  it("names a command that runs in the operator's terminal when tailscale is not on the server's PATH", async () => {
    for (const [platform, file, env, command] of [
      ['darwin', '/Applications/Tailscale.app/Contents/MacOS/Tailscale', { TAILSCALE_BE_CLI: '1' }, 'TAILSCALE_BE_CLI=1 /Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg 5000'],
      ['win32', 'C:\\Program Files\\Tailscale\\tailscale.exe', undefined, 'tailscale serve --bg 5000'],
    ] as const) {
      const envs: Array<Record<string, string> | undefined> = [];

      expect(await tailscaleUnserved(fakeExec({ [file]: result({ stdout: '{}' }) }, [], envs), tailscaleCli(platform), HOST, async () => 5000)).toMatch(new RegExp(`: ${command.replaceAll('.', '\\.')}$`));
      expect(envs).toEqual([undefined, env]);
    }
  });
});
