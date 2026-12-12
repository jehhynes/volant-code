import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registry } from '@volant/shared/registry';
import type { HarnessKind } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';
import { sessionResumes } from '../sessionOps.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A folder for the test, removed after it. */
function folder(): string {
  const root = mkdtempSync(join(tmpdir(), 'volant-resume-'));

  roots.push(root);
  return root;
}

/** A harness whose sessions resume through `resume`, and the stored session in `cwd`. */
function resumable(cwd: string) {
  const resume = vi.fn(async (): Promise<string | null> => null);
  const harnesses = registry<HarnessKind>();
  const stored = { id: 's1', workItemId: 1, harness: 'acme', state: 'ended', cwd } as Session;

  harnesses.add('acme', { session: () => ({ resume }) } as unknown as HarnessKind);
  return { resume, harnesses, stored, sessions: { session: (id: string) => (id === stored.id ? stored : null) } };
}

describe('resuming a stored session', () => {
  it("refuses a resume in a folder deleted or replaced by a file, naming no path, before the harness's resume makes anything under it", async () => {
    const root = folder();
    const gone = join(root, 'deleted');
    const file = join(root, 'notes.txt');

    writeFileSync(file, 'x');

    for (const [cwd, why] of [[gone, "The session's folder does not exist."], [file, "The session's folder is a file, not a folder."]] as const) {
      const { resume, harnesses, sessions } = resumable(cwd);
      const resumes = sessionResumes(harnesses, sessions, () => null);

      // The page's Resume and a message's resume each check it; the holder restart's is HeldSessions' test.
      expect(await resumes.page('s1')).toBe(why);
      expect(await resumes.message('s1')).toBe(why);
      expect(resume).not.toHaveBeenCalled();
    }
  });

  it("resumes a session whose folder is there through its harness's resume", async () => {
    const { resume, harnesses, sessions } = resumable(folder());

    expect(await sessionResumes(harnesses, sessions, () => null).page('s1')).toBeNull();
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("refuses a resume in a harness a manual start may not use, with its reason, without running the harness's resume", async () => {
    const { resume, harnesses, sessions } = resumable(folder());
    const refusal = vi.fn((harness: string) => (harness === 'acme' ? 'Acme is not installed.' : null));
    const resumes = sessionResumes(harnesses, sessions, refusal);

    expect(await resumes.page('s1')).toBe('Acme is not installed.');
    expect(await resumes.message('s1')).toBe('Acme is not installed.');
    expect(resume).toHaveBeenCalledTimes(0);
  });
});
