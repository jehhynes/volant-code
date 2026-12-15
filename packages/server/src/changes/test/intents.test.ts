import { describe, expect, it } from 'vitest';
import { answerSchema, BUDGET, classify, cutLine, intentsOf, message, parseBlocks, placeAnswer, systemPrompt } from '../intents.js';
import type { Block, BlockFile, Placed } from '../intents.js';

const PATCH = [
  'diff --git a/a.ts b/a.ts',
  'index 1111111..2222222 100644',
  '--- a/a.ts',
  '+++ b/a.ts',
  '@@ -1,9 +1,9 @@ function top',
  ' l1',
  ' l2',
  ' l3',
  '-old4',
  '+new4',
  ' l5',
  '-old6',
  '+new6',
  ' l7',
  ' l8',
  ' l9',
  'diff --git a/new.ts b/new.ts',
  'new file mode 100644',
  'index 0000000..3333333',
  '--- /dev/null',
  '+++ b/new.ts',
  '@@ -0,0 +1,2 @@',
  '+x = "one"',
  '+y = 2',
  'diff --git a/package-lock.json b/package-lock.json',
  '--- a/package-lock.json',
  '+++ b/package-lock.json',
  '@@ -1 +1 @@',
  '-"a": 1',
  '+"a": 2',
  '',
].join('\n');

const FACTS = { label: 'All changes since the base', title: 'Colour links', commits: ['abc1234 feat: colour links'] };

describe('parseBlocks and classify', () => {
  it('reads each run of changed lines with the unchanged lines around it, joined to the block before in one hunk', () => {
    const [a, added, lock] = parseBlocks(PATCH);

    expect(a!.blocks.map(({ lines, old, new: now, gap, joined, post, context }) => ({ lines, old, now, gap, joined, post, context }))).toEqual([
      { lines: ['-old4', '+new4'], old: 4, now: 4, gap: ['l1', 'l2', 'l3'], joined: false, post: [], context: 'function top' },
      { lines: ['-old6', '+new6'], old: 6, now: 6, gap: ['l5'], joined: true, post: ['l7', 'l8', 'l9'], context: 'function top' },
    ]);
    expect(added).toMatchObject({ path: 'new.ts', disp: 'added', generated: false });
    expect(lock).toMatchObject({ path: 'package-lock.json', generated: true });
  });

  it('folds blocks of one shape into a class, apart by disposition, and keeps a generated file one class', () => {
    const files = parseBlocks(PATCH);
    const classes = classify(files);
    const [first, second] = files[0]!.blocks;

    expect(first!.cls).toBe(second!.cls);
    expect(first!.hash).not.toBe(second!.hash);
    expect(files[1]!.blocks[0]!.cls).not.toBe(first!.cls);
    expect([...classes.keys()]).toEqual(['C1', 'C2', 'C3']);
  });
});

describe('parseBlocks on what git prints at the edges', () => {
  it("drops git's tab after a path with a space, keeps a no-newline mark with its line, and tells a binary file's versions apart", () => {
    const patch = (index: string) =>
      [
        'diff --git a/my file.ts b/my file.ts',
        '--- a/my file.ts\t',
        '+++ b/my file.ts\t',
        '@@ -1 +1 @@',
        '-old',
        '\\ No newline at end of file',
        '+new',
        '\\ No newline at end of file',
        'diff --git a/i.png b/i.png',
        `index ${index} 100644`,
        'Binary files a/i.png and b/i.png differ',
        '',
      ].join('\n');
    const [text, image] = parseBlocks(patch('1111111..2222222'));
    const [, other] = parseBlocks(patch('1111111..3333333'));

    classify([text!, image!]);
    classify([other!]);
    expect(text).toMatchObject({ path: 'my file.ts', blocks: [{ lines: ['-old', '\\ No newline at end of file', '+new', '\\ No newline at end of file'], dels: 1, adds: 1 }] });
    expect(image!.blocks[0]!.hash).not.toBe(other!.blocks[0]!.hash);
  });
});

describe('message', () => {
  it('names every class, the commits and the work item, with each long line cut around what changed', () => {
    const files = parseBlocks(PATCH);
    const text = message(FACTS, files, classify(files));

    expect(text).toMatchObject({ cut: false });
    expect('text' in text && text.text).toContain('Work item: "Colour links"');
    expect('text' in text && text.text).toContain('[C3] package-lock.json: generated, not shown');
    expect(cutLine(`-${'a'.repeat(300)}X${'b'.repeat(300)}`, `+${'a'.repeat(300)}Y${'b'.repeat(300)}`)).toBe(`-…${'a'.repeat(80)}X${'b'.repeat(80)}…`);
    expect(cutLine(`+${'a'.repeat(300)}`, undefined)).toHaveLength(301);
  });

  it('cuts text and never a class past the budget, down to headers alone', () => {
    const blocks: Block[] = [];
    const files: BlockFile[] = Array.from({ length: 600 }, (_, n) => {
      const block: Block = { hash: `h${n}`, cls: `C${n + 1}`, lines: Array.from({ length: 40 }, (_, line) => `+${String(line).padStart(200, `${n}`)}`), old: 1, new: 1, dels: 0, adds: 40, gap: [], joined: false, post: [], context: '' };

      blocks.push(block);
      return { path: `f${n}.ts`, disp: 'added', generated: false, binary: false, blocks: [block] };
    });
    const text = message(FACTS, files, new Map(blocks.map((block) => [block.cls, [block]])));

    expect(text).toMatchObject({ cut: true });
    expect('text' in text && text.text.length).toBeLessThanOrEqual(BUDGET);
    expect(blocks.every((block) => 'text' in text && text.text.includes(`[${block.cls}]`))).toBe(true);
    expect('text' in text && text.text).toContain('[text cut]');
    expect(systemPrompt(true)).toContain('do not describe what you cannot see');
  });

  it('names the class IDs once, as an enum, in a strict schema', () => {
    const schema = answerSchema(['C1', 'C2']);

    expect(JSON.stringify(schema).match(/"C1"/g)).toHaveLength(1);
    expect(schema).toMatchObject({ additionalProperties: false, required: ['intents', 'classes'] });
  });
});

describe('placeAnswer', () => {
  const CLASSES = { C1: ['h1'], C2: ['h2'], C3: ['h3'] };

  it('drops unknown IDs, duplicates and empty intents, counts the missing, and keeps a Medium or High only with its own evidence', () => {
    const placed = placeAnswer(
      {
        intents: [
          { id: 1, title: 'Add the (C1) sampler', summary: 'Reads C2 once.', risk: 'high', invariant: 'C1 never blocks', evidence: ['C2', 'C9'] },
          { id: 2, title: 'Document it', summary: '', risk: 'medium', invariant: 'Docs match', evidence: ['C2', 'C1'] },
          { id: 3, title: 'Unused', summary: '', risk: 'low', invariant: '', evidence: [] },
        ],
        classes: [
          { class: 'C1', intent: 1, also: 2 },
          { class: 'C1', intent: 2, also: null },
          { class: 'C7', intent: 1, also: null },
          { class: 'C2', intent: 2, also: 2 },
        ],
      },
      CLASSES,
    );

    expect(placed.audit).toEqual({ missing: 1, duplicated: 1, invented: 1 });
    expect(placed.intents).toEqual([
      { id: 1, title: 'Add the sampler', summary: 'Reads once.', risk: null, invariant: 'never blocks', evidence: [] },
      { id: 2, title: 'Document it', summary: '', risk: 'medium', invariant: 'Docs match', evidence: ['h2'] },
    ]);
    expect([...placed.byHash]).toEqual([
      ['h1', { intent: 1, also: 2 }],
      ['h2', { intent: 2, also: null }],
    ]);
  });

  it('reads an answer that is not one as placing nothing, and drops a link to an intent that holds no class', () => {
    expect(placeAnswer(null, CLASSES)).toMatchObject({ intents: [], audit: { missing: 3, duplicated: 0, invented: 0 } });
    expect(placeAnswer({ intents: [null, { id: 1, title: 'A', risk: 'low', evidence: [] }, { id: 2, title: 'B' }], classes: [{ class: 'C1', intent: 1, also: 2 }] }, CLASSES).byHash.get('h1')).toEqual({ intent: 1, also: null });
  });
});

describe('intentsOf', () => {
  it("draws a file split between intents as parts that stop short of the other's block, with a note naming it", () => {
    const files = parseBlocks(PATCH);

    classify(files);

    const [first, second] = files[0]!.blocks;
    const placed: Placed = {
      intents: [
        { id: 1, title: 'Read states', summary: '', risk: 'high', invariant: 'No state is wrong', evidence: [first!.hash, second!.hash] },
        { id: 2, title: 'Colour links', summary: '', risk: 'low', invariant: '', evidence: [] },
      ],
      byHash: new Map([
        [first!.hash, { intent: 1, also: 2 }],
        [second!.hash, { intent: 2, also: null }],
        [files[1]!.blocks[0]!.hash, { intent: 2, also: null }],
      ]),
      audit: { missing: 1, duplicated: 0, invented: 0 },
    };
    const { intents, notGrouped } = intentsOf(files, placed);
    const [ungrouped, read, colour] = intents;

    expect(notGrouped).toBe(1);
    expect(ungrouped).toMatchObject({ id: 0, title: 'Not grouped', blocks: 1, parts: [{ path: 'package-lock.json', at: 1, of: 1 }] });
    expect(read!.evidence).toEqual([{ path: 'a.ts', side: 'additions', start: 4, end: 4 }]);
    expect(read!.parts).toEqual([
      {
        path: 'a.ts',
        patch: ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -1,5 +1,5 @@', ' l1', ' l2', ' l3', '-old4', '+new4', ' l5', ''].join('\n'),
        notes: [
          { kind: 'next', side: 'additions', line: 5, intent: 2, start: 6, end: 6 },
          { kind: 'also', side: 'additions', line: 4, intent: 2, start: 4, end: 4 },
        ],
        additions: 1,
        deletions: 1,
        at: 1,
        of: 2,
      },
    ]);
    expect(colour!.parts[0]).toMatchObject({ path: 'a.ts', patch: expect.stringContaining('@@ -5,5 +5,5 @@\n l5\n-old6\n+new6\n l7\n l8\n l9\n'), notes: [{ kind: 'next', side: 'additions', line: 5, intent: 1, start: 4, end: 4 }], at: 2, of: 2 });
    expect(colour!.parts[1]).toMatchObject({ path: 'new.ts', patch: expect.stringContaining('new file mode 100644\n--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1,2 @@\n+x = "one"\n+y = 2\n') });
    expect(colour!.also).toEqual([{ path: 'a.ts', side: 'additions', start: 4, end: 4, intent: 1 }]);
  });
});
