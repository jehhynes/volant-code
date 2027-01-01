import { fstatSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { sendArtifact } from '../fileReplies.js';

it("closes an HTML artifact's file when the page leaves before it is whole", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'volant-artifact-'));
  const path = join(dir, 'page.html');
  const size = 32 * 1024 * 1024;

  writeFileSync(path, Buffer.alloc(size, 32));

  const fd = openSync(path, 'r');
  const { ino } = fstatSync(fd);
  const server = createServer((_request, response) => sendArtifact(response, { path, mime: 'text/html; charset=utf-8', sandboxed: true, fd, size }, { origin: undefined, range: undefined, files: '' }));

  try {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    await new Promise<void>((done) => {
      const asked = get({ host: '127.0.0.1', port: (server.address() as AddressInfo).port }, (response) => response.once('data', () => (asked.destroy(), done())));

      asked.on('error', () => {});
    });
    // The number may be another file's by now.
    await vi.waitFor(() => {
      let open = true;

      try {
        open = fstatSync(fd).ino === ino;
      } catch {
        open = false;
      }

      expect(open).toBe(false);
    });
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
