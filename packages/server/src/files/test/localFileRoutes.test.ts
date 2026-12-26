import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkItemScope } from '../../access/pageScopes.js';
import { uploadFolder, UPLOADED_NAME } from '../../conversation/uploads.js';
import { pageLocalFiles } from '../localFileRoutes.js';
import type { PageLocalFilesDeps } from '../localFileRoutes.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'server-local-routes-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

describe("the page's local files", () => {
  it("reads back a file attached in the page's work item, on any device, and never one attached in another or written before work items had folders, even inside the session's folder", async () => {
    const uploads = join(dir, 'volant-pasted');
    const attached = (workItemId: number | null, name: string): string => {
      const folder = workItemId === null ? uploads : uploadFolder(workItemId, uploads);

      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, name), 'x');
      return join(folder, name);
    };
    const own = attached(1, 'attached-20261212-101500-0a1b2c-mine.txt');
    const other = attached(2, 'attached-20261212-101500-0a1b2c-notes.txt');
    const flat = attached(null, 'attached-20261212-101500-ffffff-flat.txt');
    const work = join(dir, 'work');

    mkdirSync(work);
    const deps: PageLocalFilesDeps = {
      store: {
        work: { workItem: (id) => ({ id, ticketId: id }) as never, ticket: () => null, worktreesFor: () => [], reposBySource: () => ({}) },
        sessions: { sessionsFor: () => [] },
        conversations: { artifacts: () => [] },
      },
      settings: () => ({ sessions: { artifactsFolder: '' } }) as never,
      harnessRoots: async () => [],
      volantFolder: join(dir, 'volant'),
      artifactAt: () => null,
      uploads: { root: uploads, folder: (workItemId) => uploadFolder(workItemId, uploads), names: UPLOADED_NAME },
    };
    mkdirSync(deps.volantFolder);
    const open = pageLocalFiles(deps);
    const scope = (workItemId: number, folder = work) => ({ workItemId, folder, cwd: folder, sessionId: null }) as unknown as WorkItemScope;

    // `dir`, a session's folder that holds the upload folder, as a home folder holds the temporary folder on Windows.
    for (const folder of [work, dir]) {
      for (const paired of [false, true]) {
        expect((await open(scope(1, folder), own, paired))?.real).toBe(await realpath(own));
        expect(await open(scope(1, folder), other, paired)).toBeNull();
        expect(await open(scope(1, folder), flat, paired)).toBeNull();
      }
    }

    expect((await open(scope(2), other, false))?.real).toBe(await realpath(other));
    expect(await open(scope(2), own, false)).toBeNull();

    // Any work item's file in the shared artifact folder opens on this computer alone.
    const shared = join(deps.volantFolder, 'artifacts', 'w2', 'note.md');

    mkdirSync(join(shared, '..'), { recursive: true });
    writeFileSync(shared, 'note');
    expect((await open(scope(1), shared, false))?.real).toBe(await realpath(shared));
    expect(await open(scope(1), shared, true)).toBeNull();
  });
});
