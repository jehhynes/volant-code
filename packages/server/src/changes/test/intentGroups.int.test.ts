import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ciTimeouts } from '../../../../../tools/vitest-timeouts.js';
import type { OneShotInput, OneShotResult } from '@volant/domain/contract/harness';
import type { StoredGrouping } from '../../db/pageState.js';
import { nodeGit } from '../../git/command.js';
import { NO_BASES } from '../baseRef.js';
import { ALL_CHANGES } from '../changes.js';
import { IntentGroups } from '../intentGroups.js';
import { classify, readBlocks } from '../intents.js';
import { isolateGit, lines, makeRepo, removeRepos } from './gitFixture.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const gitTimeout = { timeout: ciTimeouts.testTimeout ?? (process.platform === 'win32' ? 20_000 : 8_000) };

type Asked = Pick<OneShotInput, 'systemPrompt' | 'message' | 'schema' | 'signal'>;

/** An answer that puts every class the schema offers in one intent. */
const oneIntent = (asked: Asked): OneShotResult => {
  const ids = ((asked.schema.properties['classes'] as { items: { properties: { class: { enum: string[] } } } }).items.properties.class.enum);

  return { value: { intents: [{ id: 1, title: 'Edit the lines', summary: 'Edits them.', risk: 'low', invariant: '', evidence: [] }], classes: ids.map((id) => ({ class: id, intent: 1, also: null })) } };
};

/** A grouping service over a store in memory, whose calls `answer` answers. */
function groups(answer: (asked: Asked) => Promise<OneShotResult> = async (asked) => oneIntent(asked)) {
  const stored = new Map<string, StoredGrouping>();
  const asked: Asked[] = [];
  const changed = vi.fn();
  const service = new IntentGroups({
    git: nodeGit,
    store: { grouping: (id, worktree, range) => stored.get(`${id} ${worktree} ${range}`) ?? null, setGrouping: (id, worktree, range, grouping) => void stored.set(`${id} ${worktree} ${range}`, grouping) },
    call: (input) => (asked.push(input), { model: 'Sonnet 5.5', answer: answer(input) }),
    title: () => 'Colour links',
    changed,
    now: () => 1_000,
    log: () => undefined,
  });

  return { service, stored, asked, changed };
}

/** A repository whose working tree edits two places of `a.ts` and one of `b.md`. */
function edited() {
  const repo = makeRepo({ 'a.ts': lines(20), 'b.md': lines(6, 'word') });

  repo.write('a.ts', lines(20).replace('line 3\n', 'line three\n').replace('line 15\n', 'line fifteen\n'));
  repo.write('b.md', lines(6, 'word').replace('word 2\n', 'a word\n'));
  return repo;
}

describe('IntentGroups', gitTimeout, () => {
  it("reads the same blocks whatever the operator's diff config says", async () => {
    const repo = edited();
    const read = async () => JSON.stringify(await readBlocks(repo.root, 'HEAD', null, new Map(), nodeGit));
    const plain = await read();

    for (const [key, value] of [['diff.context', '0'], ['diff.noprefix', 'true'], ['diff.algorithm', 'patience'], ['diff.renames', 'false'], ['color.diff', 'always'], ['diff.relative', 'true'], ['diff.interHunkContext', '20']]) {
      repo.git('config', key!, value!);
    }

    expect(await read()).toBe(plain);
  });

  it('groups a range once asked, and keeps each unchanged block in its intent while a new one waits under Not grouped', async () => {
    const repo = edited();
    const { service, asked, stored } = groups();

    expect(await service.view(1, repo.root, ALL_CHANGES, NO_BASES)).toMatchObject({ status: 200, body: { blocks: 3, grouping: null, running: null, error: null } });
    expect(await service.group(1, repo.root, ALL_CHANGES, NO_BASES)).toBeNull();
    await vi.waitFor(() => expect(stored.size).toBe(1));

    expect(asked[0]!.message).toContain('Work item: "Colour links"');
    expect((await service.view(1, repo.root, ALL_CHANGES, NO_BASES)).body).toMatchObject({ grouping: { model: 'Sonnet 5.5', notGrouped: 0, intents: [{ id: 1, title: 'Edit the lines', blocks: 3 }] } });
    expect(service.summary(1, repo.root, { view: { from: 'base', to: 'worktree' } } as never)).toEqual({ intents: 1, high: 0 });

    // A commit keeps the blocks; another edit is a new block.
    repo.git('commit', '-qam', 'edit a and b');
    repo.write('b.md', lines(6, 'word').replace('word 2\n', 'a word\n').replace('word 5\n', 'five words\n'));

    const after = (await service.view(1, repo.root, ALL_CHANGES, NO_BASES)).body;

    expect(after).toMatchObject({ blocks: 4, grouping: { notGrouped: 1, intents: [{ id: 0, title: 'Not grouped', blocks: 1, parts: [{ path: 'b.md' }] }, { id: 1, blocks: 3 }] } });
    expect(asked).toHaveLength(1);
  });

  it('groups All changes on entry into Ready for review once, and skips a range its grouping places whole', async () => {
    const repo = edited();
    const { service, asked, stored } = groups();
    const bases = async () => NO_BASES;

    service.reviewed([{ workItemId: 1, folder: repo.root, groupChanges: true }], bases);
    service.reviewed([{ workItemId: 1, folder: repo.root, groupChanges: true }, { workItemId: 2, folder: repo.root, groupChanges: false }], bases);
    expect(asked).toHaveLength(0);

    service.reviewed([], bases);
    service.reviewed([{ workItemId: 1, folder: repo.root, groupChanges: true }], bases);
    await vi.waitFor(() => expect([...stored.keys()].map((key) => key.split(' ').slice(-2).join(' '))).toEqual(['base worktree']));

    service.reviewed([], bases);
    service.reviewed([{ workItemId: 1, folder: repo.root, groupChanges: true }], bases);
    await vi.waitFor(async () => expect((await service.view(1, repo.root, ALL_CHANGES, NO_BASES)).body).toMatchObject({ running: null }));
    expect(asked).toHaveLength(1);
  });

  it('runs one call at a time, keeps a failure to show and never retries it, and cancels', async () => {
    const [first, second] = [edited(), edited()];
    const answers: ((result: OneShotResult) => void)[] = [];
    const { service, asked } = groups((input) => new Promise((resolve) => (answers.push(resolve), input.signal?.addEventListener('abort', () => resolve({ error: 'stopped' })))));

    await service.group(1, first.root, ALL_CHANGES, NO_BASES);
    await service.group(2, second.root, ALL_CHANGES, NO_BASES);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect((await service.view(2, second.root, ALL_CHANGES, NO_BASES)).body).toMatchObject({ running: { since: 1_000, model: '' } });

    answers[0]!({ error: 'Claude Code did not finish within 300 seconds.' });
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    expect((await service.view(1, first.root, ALL_CHANGES, NO_BASES)).body).toMatchObject({ grouping: null, running: null, error: 'Claude Code did not finish within 300 seconds.' });

    service.cancel(2, second.root);
    await vi.waitFor(async () => expect((await service.view(2, second.root, ALL_CHANGES, NO_BASES)).body).toMatchObject({ running: null, error: 'Cancelled.' }));
    expect(asked).toHaveLength(2);
  });

  it('keeps the grouping before when an answer has another shape, and says so', async () => {
    const repo = edited();
    let shape: 'whole' | 'broken' = 'whole';
    const { service, asked } = groups(async (input) => (shape === 'whole' ? oneIntent(input) : { value: { intents: 'none' } }));

    await service.group(1, repo.root, ALL_CHANGES, NO_BASES);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await vi.waitFor(async () => expect((await service.view(1, repo.root, ALL_CHANGES, NO_BASES)).body).toMatchObject({ running: null, grouping: { intents: [{ id: 1 }] } }));

    shape = 'broken';
    await service.group(1, repo.root, ALL_CHANGES, NO_BASES);
    await vi.waitFor(async () => expect((await service.view(1, repo.root, ALL_CHANGES, NO_BASES)).body).toMatchObject({ running: null, error: "Sonnet 5.5 answered in another form than the grouping's schema.", grouping: { intents: [{ id: 1 }] } }));
  });

  it('starts nothing once closed, and ends the grouping running', async () => {
    const repo = edited();
    const { service, asked } = groups((input) => new Promise((resolve) => input.signal?.addEventListener('abort', () => resolve({ error: 'stopped' }))));

    await service.group(1, repo.root, ALL_CHANGES, NO_BASES);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await service.close();
    expect(await service.group(2, repo.root, ALL_CHANGES, NO_BASES)).toEqual({ error: 'The server is stopping.' });
    expect(asked).toHaveLength(1);
  });

  it('groups a range of one class with no call', async () => {
    const repo = makeRepo({ 'a.ts': lines(4) });
    const { service, asked, stored } = groups();

    repo.write('a.ts', lines(4).replace('line 2\n', 'line two\n'));
    expect(classify((await readBlocks(repo.root, 'HEAD', null, new Map(), nodeGit)) as never).size).toBe(1);
    await service.group(1, repo.root, ALL_CHANGES, NO_BASES);
    await vi.waitFor(() => expect(stored.size).toBe(1));

    expect((await service.view(1, repo.root, ALL_CHANGES, NO_BASES)).body).toMatchObject({ grouping: { model: '', intents: [{ id: 1, title: 'All changes since the base', risk: null }] } });
    expect(asked).toHaveLength(0);
  });
});
