import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExecResult } from '@volant/domain/contract/harness';
import { RemoteAccessReader } from '../remoteAccess.js';
import { setUpTailscale } from '../tailscaleSetup.js';
import { tailscaleCli } from '../tailscale.js';

const STATUS = JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'pc.tail1234.ts.net.', UserID: 7 }, User: { '7': { LoginName: 'alex@example.com' } } });
const served = (proxy: string): string => JSON.stringify({ Web: { 'pc.tail1234.ts.net:443': { Handlers: { '/': { Proxy: proxy } } } } });
const result = (over: Partial<ExecResult>): ExecResult => ({ code: 0, stdout: '', stderr: '', missing: false, timedOut: false, ...over });

/** Runs the setup with what Tailscale serves before it and how `serve --bg` answers; `ran` lists the serve runs and the settings write, in order. */
async function run({ before = '{}', serve = {}, status = STATUS, port = 47616 as number | null } = {}) {
  const ran: string[] = [];
  const done = await setUpTailscale({
    exec: async (_file, args) => {
      if (args[0] === 'status') return result({ stdout: status });
      if (args[1] === 'status') return result({ stdout: before });
      ran.push(args.join(' '));
      return result(serve);
    },
    cli: tailscaleCli('linux'),
    port: async () => port,
    turnOn: async () => {
      ran.push('turnOn');
      return null;
    },
  });

  return { done, ran };
}

describe('setUpTailscale', () => {
  it('serves the page, then turns web.tailscale on', async () => {
    expect(await run()).toEqual({ done: { address: 'https://pc.tail1234.ts.net' }, ran: ['serve --bg 47616', 'turnOn'] });
  });

  it('only turns web.tailscale on when the page is served already', async () => {
    expect((await run({ before: served('http://127.0.0.1:47616') })).ran).toEqual(['turnOn']);
  });

  it('leaves something else served there, and changes nothing', async () => {
    // A port that starts with the web UI's digits is another service.
    const split = JSON.stringify({ Web: { 'pc.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:47616' }, '/page': { Proxy: 'http://127.0.0.1:3000' } } } } });

    for (const before of [served('http://127.0.0.1:3000'), served('http://127.0.0.1:476160'), split]) {
      const { done, ran } = await run({ before });

      expect([done, ran]).toEqual([{ error: expect.stringContaining('already serves something else at https://pc.tail1234.ts.net') }, []]);
    }
  });

  it('changes no setting when Tailscale refuses, and says what to do', async () => {
    const link = 'https://login.tailscale.com/f/serve?node=n1';

    // The CLI waits for the approval until its time is up.
    const approval = await run({ serve: { code: null, timedOut: true, stdout: `Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         ${link}\n\n` } });

    expect(approval).toEqual({ done: { error: expect.stringMatching(/approve the request, then try again: https:\/\/login\.tailscale\.com\/f\/serve\?node=n1$/) }, ran: ['serve --bg 47616'] });

    const denied = await run({ serve: { code: 1, stderr: 'error: Access denied: serve config denied' } });

    expect(denied).toEqual({ done: { error: expect.stringContaining('sudo tailscale set --operator=$USER') }, ran: ['serve --bg 47616'] });
    expect((await run({ serve: { code: 1, stderr: 'boom' } })).done).toEqual({ error: 'tailscale serve failed: boom' });
  });

  it('runs nothing while Tailscale is signed out, the web UI is off its port, or serve status is unreadable', async () => {
    expect(await run({ status: STATUS.replace('Running', 'NeedsLogin') })).toEqual({ done: { error: 'Tailscale is not ready: Tailscale is not running (NeedsLogin). Start Tailscale and sign in.' }, ran: [] });
    expect(await run({ port: null })).toEqual({ done: { error: expect.stringContaining('The web UI is not on its port') }, ran: [] });
    expect(await run({ before: 'nonsense' })).toEqual({ done: { error: expect.stringContaining('Nothing was changed') }, ran: [] });
  });
});

describe('RemoteAccessReader.refresh', () => {
  afterEach(() => void vi.useRealTimers());

  it('asks Tailscale now though the settings did not change, before the retry is due', async () => {
    vi.useFakeTimers();

    const web = { allowedHosts: [], allowedLogins: [], tailscale: true };
    let status = STATUS.replace('Running', 'NeedsLogin');
    const reader = new RemoteAccessReader({ exec: async () => result({ stdout: status }), log: () => {}, port: async () => 47616 });

    expect(await reader.refresh(web)).toContain('NeedsLogin');
    status = STATUS;
    expect(await reader.refresh(web)).toBeNull();
    expect(reader.current().hosts).toEqual(['pc.tail1234.ts.net']);
    reader.stop();
  });
});
