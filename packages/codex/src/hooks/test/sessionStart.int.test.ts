import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_START_HOOK_SOURCE, SESSION_START_WAIT_MS, sessionStartHookSource } from '../hooks.js';

describe('session-start hook', () => {
  let dir: string;
  let httpServer: Server;
  let requests: { authorization: string | undefined; path: string | undefined; body: unknown }[];
  // false holds the request open without an answer.
  let answers: boolean;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'volant-session-start-'));
    writeFileSync(join(dir, 'contract.mjs'), SESSION_START_HOOK_SOURCE);
    requests = [];
    answers = true;
    httpServer = createServer((request, response) => {
      let text = '';

      request.on('data', (chunk: Buffer) => (text += chunk.toString()));
      request.on('end', () => {
        requests.push({ authorization: request.headers.authorization, path: request.url, body: JSON.parse(text) });

        if (answers) {
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ followed: true }));
        }
      });
    });
    await new Promise<void>((done) => httpServer.listen(0, '127.0.0.1', done));
    writeFileSync(join(dir, 'server.json'), JSON.stringify({ port: (httpServer.address() as AddressInfo).port, token: 't0k' }));
  });

  afterEach(async () => {
    httpServer.closeAllConnections();
    await new Promise((done) => httpServer.close(done));
    rmSync(dir, { recursive: true, force: true });
  });

  // Asynchronous, so the loopback server in this process can answer.
  function run(payload: unknown): Promise<{ status: number | null; stdout: string }> {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [join(dir, 'contract.mjs')]);
      let stdout = '';

      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
      child.on('close', (status) => resolve({ status, stdout }));
      child.stdin.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
    });
  }

  const resume = { session_id: 'thread-1', hook_event_name: 'SessionStart', source: 'resume' };

  it('tells the server a client resumed the thread, and prints nothing', async () => {
    expect(await run(resume)).toEqual({ status: 0, stdout: '' });
    expect(requests).toEqual([{ authorization: 'Bearer t0k', path: '/session-start', body: { nativeSessionId: 'thread-1' } }]);
  });

  it('asks nothing after a start or a compaction, or for bad input, and exits 0 when the server is gone', async () => {
    // Codex runs the hook on every SessionStart, having no matcher.
    for (const source of ['startup', 'compact', 'clear']) {
      expect(await run({ ...resume, source })).toEqual({ status: 0, stdout: '' });
    }

    expect(await run('not json')).toEqual({ status: 0, stdout: '' });
    expect(requests).toHaveLength(0);

    await new Promise((done) => httpServer.close(done));
    expect(await run(resume)).toEqual({ status: 0, stdout: '' });
    httpServer.listen(0, '127.0.0.1');

    rmSync(join(dir, 'server.json'));
    expect(await run(resume)).toEqual({ status: 0, stdout: '' });
  });

  it("stops waiting for a server that does not answer before Codex's 10-second hook timeout", async () => {
    // The installed hook waits 5 seconds; this run waits 300 ms, so the test does not sit out the real wait.
    expect(SESSION_START_WAIT_MS).toBe(5_000);
    expect(SESSION_START_HOOK_SOURCE).toContain('signal: AbortSignal.timeout(5000),');
    writeFileSync(join(dir, 'contract.mjs'), sessionStartHookSource(300));
    answers = false;
    const started = Date.now();

    expect(await run(resume)).toEqual({ status: 0, stdout: '' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(200);
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(requests).toHaveLength(1);
  });
});
