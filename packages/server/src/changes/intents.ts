/**
 * Grouping a range's changes by intent: the range's change blocks (runs of changed lines between unchanged ones) read with git's diff settings
 * pinned, folded into shape classes, sent in one message the model answers with an intent per class, and the stored answer checked again on
 * each read against the blocks the range has now, so a block that came since waits under Not grouped.
 */
import { createHash } from 'node:crypto';
import { devNull } from 'node:os';
import type { Intent, IntentLines, IntentNote, IntentPart, IntentRisk } from '@volant/shared/routes/changeRoutes';
import type { Git } from '../git/command.js';

/** A run of changed lines, with the unchanged lines git printed before it (`gap`, joined to the block before in one hunk) and after it (`post`). */
export interface Block {
  hash: string;
  cls: string;
  lines: string[];
  /** The next old and new line numbers where it starts, and how many lines it deletes and adds. */
  old: number;
  new: number;
  dels: number;
  adds: number;
  gap: string[];
  joined: boolean;
  post: string[];
  /** git's function context of its hunk. */
  context: string;
}

export interface BlockFile {
  path: string;
  from?: string;
  disp: 'added' | 'deleted' | 'modified' | 'renamed';
  generated: boolean;
  binary: boolean;
  /** git's `index` line, the blobs' IDs, which tell one version of a binary file from another. */
  index?: string;
  blocks: Block[];
}

/** The Changes tab's generated files (changesWindow.ts), each one class shown by its header alone. */
const GENERATED = /(^|\/)(package-lock\.json|[^/]*\.lock|[^/]*\.min\.[^/]+|[^/]*\.snap)$|(^|\/)dist\//;

/** git's diff settings pinned, so the operator's diff config cannot change a block or its hash; `-U3` keeps the context the parts show. */
export const PINNED_DIFF = [
  '-c', 'diff.suppressBlankEmpty=false', '-c', `core.attributesFile=${devNull}`, '-c', 'core.autocrlf=false',
  'diff', '-U3', '--diff-algorithm=myers', '--indent-heuristic', '--inter-hunk-context=0', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative',
  '--ignore-submodules=none', '--find-renames=50%', '--src-prefix=a/', '--dst-prefix=b/',
];

const hashOf = (path: string, lines: readonly string[]): string => createHash('sha1').update(`${path}\0${lines.join('\n')}`).digest('hex').slice(0, 16);

/** Strings, numbers and identifiers of four or more characters made alike, as differential's shape classes do. */
const shape = (line: string): string =>
  line[0] +
  line
    .slice(1)
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, '"S"')
    .replace(/\b\d+\b/g, 'N')
    .replace(/[A-Za-z_][A-Za-z0-9_-]{3,}/g, 'I')
    .replace(/\s+/g, ' ')
    .trim();

/** Each file's blocks in a `-U3` patch with `a/` and `b/` prefixes; classes are given by {@link classify}. */
export function parseBlocks(patch: string): BlockFile[] {
  const files: BlockFile[] = [];
  let file: BlockFile | null = null;
  let block: Block | null = null;
  let last: Block | null = null;
  let gap: string[] = [];
  let joined = false;
  let old = 0;
  let now = 0;
  let context = '';
  let inHunk = false;
  const endHunk = (): void => {
    if (last !== null) last.post = gap;
    [block, last, gap, joined, inHunk] = [null, null, [], false, false];
  };

  for (const text of patch.split('\n')) {
    const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(text);

    if (text.startsWith('diff --git ')) {
      endHunk();
      file = { path: text.slice(text.lastIndexOf(' b/') + 3), disp: 'modified', generated: false, binary: false, blocks: [] };
      files.push(file);
    } else if (file === null) {
      continue;
    } else if (head !== null) {
      endHunk();
      // A side of no lines names the line before it, as git writes `-0,0` for an added file.
      [old, now, context, inHunk] = [Number(head[1]) + (head[2] === '0' ? 1 : 0), Number(head[3]) + (head[4] === '0' ? 1 : 0), head[5]!.trim(), true];
    } else if (!inHunk) {
      if (text.startsWith('new file mode')) file.disp = 'added';
      else if (text.startsWith('deleted file mode')) file.disp = 'deleted';
      else if (text.startsWith('rename from ')) [file.from, file.disp] = [text.slice(12), 'renamed'];
      else if (text.startsWith('rename to ')) file.path = text.slice(10);
      // git ends a path that holds a space with a tab.
      else if (text.startsWith('+++ b/')) file.path = text.slice(6).replace(/\t$/, '');
      else if (text.startsWith('--- a/') && file.disp === 'deleted') file.path = text.slice(6).replace(/\t$/, '');
      else if (text.startsWith('index ')) file.index = text.slice(6);
      else if (text.startsWith('Binary files ') || text === 'GIT binary patch') file.binary = true;
    } else if (text.startsWith('-') || text.startsWith('+')) {
      if (block === null) {
        block = { hash: '', cls: '', lines: [], old, new: now, dels: 0, adds: 0, gap, joined, post: [], context };
        file.blocks.push(block);
        [gap, joined, last] = [[], true, block];
      }

      block.lines.push(text);
      text[0] === '-' ? (old++, block.dels++) : (now++, block.adds++);
    } else if (text.startsWith('\\') && block !== null) {
      // `\ No newline at end of file` after a changed line belongs to it, and counts as no line.
      block.lines.push(text);
    } else if (text.startsWith(' ')) {
      block = null;
      gap.push(text.slice(1));
      [old, now] = [old + 1, now + 1];
    }
  }

  endHunk();

  for (const one of files) {
    one.generated = GENERATED.test(one.path);

    if (one.binary || one.blocks.length === 0) {
      one.blocks = [{ hash: '', cls: '', lines: [], old: 0, new: 0, dels: 0, adds: 0, gap: [], joined: false, post: [], context: '' }];
    }
  }

  return files;
}

/** An untracked file, all added, as one block. */
export function addedFile(path: string, text: string, binary: boolean): BlockFile {
  const lines = text.split('\n');

  lines.at(-1) === '' && lines.pop();
  return { path, disp: 'added', generated: GENERATED.test(path), binary, blocks: [{ hash: '', cls: '', lines: binary ? [] : lines.map((one) => `+${one}`), old: 1, new: 1, dels: 0, adds: binary ? 0 : lines.length, gap: [], joined: false, post: [], context: '' }] };
}

/** Gives each block its hash and its shape class, `C1` and on in the order classes first appear; the classes' block hashes. */
export function classify(files: readonly BlockFile[]): Map<string, Block[]> {
  const byKey = new Map<string, Block[]>();
  const ids = new Map<string, string>();

  for (const file of files) {
    for (const block of file.blocks) {
      const key = file.generated || file.binary ? `file:${file.path}` : `${file.disp}|${block.lines.map(shape).sort().join('\n')}`;

      block.hash = hashOf(file.path, file.binary ? [`(binary ${file.index ?? ''})`] : block.lines);
      block.cls = ids.get(key) ?? `C${ids.size + 1}`;
      ids.set(key, block.cls);
      byKey.set(block.cls, [...(byKey.get(block.cls) ?? []), block]);
    }
  }

  return byKey;
}

/** Reads the range's blocks: git's pinned diff from `ref` to `to` (null for disk), and each untracked file, all added. */
export async function readBlocks(root: string, ref: string, to: string | null, untracked: ReadonlyMap<string, Buffer | null>, git: Git): Promise<BlockFile[] | { error: string }> {
  const read = await git([...PINNED_DIFF, ref, ...(to === null ? [] : [to])], root, { maxBytes: 64 * 1024 * 1024, timeoutMs: 60_000 });

  if (read.code !== 0) {
    return { error: read.tooLarge ? 'This range is too large to group.' : `git could not read the range: ${read.stderr.trim()}` };
  }

  const files = parseBlocks(read.stdout.toString('utf8'));

  for (const [path, bytes] of untracked) {
    files.push(addedFile(path, bytes?.toString('utf8') ?? '', bytes === null || bytes.includes(0)));
  }

  return files;
}

/** The most bytes of the message; past it text is cut, never a class. */
export const BUDGET = 300_000;
/** The most classes one call names: Codex's strict mode allows about 1,000 enum values, and Claude's schema travels on Windows' command line. */
export const MAX_CLASSES = 1_000;
/** Lines longer than this are cut to the part that differs from their paired line. */
const LONG_LINE = 240;
const AROUND = 80;

/** A long line cut to a window around where it differs from `other`, its paired line on the block's other side; whole without one. */
export function cutLine(line: string, other: string | undefined): string {
  if (line.length <= LONG_LINE || other === undefined) {
    return line;
  }

  let start = 1;
  let end = 0;

  while (start < line.length && start < other.length && line[start] === other[start]) start++;
  while (end < line.length - start && end < other.length - start && line[line.length - 1 - end] === other[other.length - 1 - end]) end++;

  const from = Math.max(1, start - AROUND);
  const to = Math.min(line.length, line.length - end + AROUND);

  return `${line[0]}${from > 1 ? '…' : ''}${line.slice(from, to)}${to < line.length ? '…' : ''}`;
}

/** A block's lines, each long line cut around its change. */
function shownLines(block: Block): string[] {
  const dels = block.lines.filter((one) => one[0] === '-');
  const adds = block.lines.filter((one) => one[0] === '+');
  let [del, add] = [0, 0];

  return block.lines.map((line) => (line[0] === '-' ? cutLine(line, adds[del++]) : line[0] === '+' ? cutLine(line, dels[add++]) : line));
}

export interface RangeFacts {
  label: string;
  title: string | null;
  /** `<sha> <subject>`, newest first. */
  commits: string[];
}

const where = (block: Block): string => `@@ -${block.old},${block.dels} +${block.new},${block.adds} @@${block.context === '' ? '' : ` ${block.context}`}`;

function render(facts: RangeFacts, files: readonly BlockFile[], classes: ReadonlyMap<string, Block[]>, cap: number, headerOnly: ReadonlySet<string>): string {
  const fileOf = new Map(files.flatMap((file) => file.blocks.map((block) => [block, file] as const)));
  const out = [`Range: ${facts.label}, ${facts.commits.length} ${facts.commits.length === 1 ? 'commit' : 'commits'}.`, ...(facts.title === null ? [] : [`Work item: "${facts.title}"`]), 'Commits (newest first):', ...facts.commits.map((one) => `  ${one}`), '', 'FILES:'];

  for (const file of files) {
    const count = new Set(file.blocks.map((block) => block.cls)).size;

    out.push(`  ${file.path} (${file.disp}${file.from === undefined ? '' : ` from ${file.from}`}${file.generated ? ', generated' : ''}${file.binary ? ', binary' : ''}, ${count} ${count === 1 ? 'class' : 'classes'})`);
  }

  out.push('', 'CLASSES:');

  for (const [id, blocks] of classes) {
    const file = fileOf.get(blocks[0]!)!;

    if (file.generated || file.binary) {
      out.push(`[${id}] ${file.path}: ${file.binary ? 'binary' : 'generated'}, not shown`);
      continue;
    }

    if (headerOnly.has(id)) {
      out.push(`[${id}] ${file.path} ${where(blocks[0]!)}: ${blocks.length} ${blocks.length === 1 ? 'block' : 'blocks'} [text cut]`);
      continue;
    }

    // Identical edits show once, with every place.
    const same = new Map<string, Block[]>();

    for (const block of blocks) same.set(block.lines.join('\n'), [...(same.get(block.lines.join('\n')) ?? []), block]);

    for (const group of same.values()) {
      const places = group.map((block) => `${fileOf.get(block)!.path}:${block.adds > 0 ? block.new : block.old}`);

      out.push(group.length === 1 ? `[${id}] ${fileOf.get(group[0]!)!.path} ${where(group[0]!)}` : `[${id}] ${group.length} blocks, same edit, at ${places.slice(0, 8).join(', ')}${places.length > 8 ? ', …' : ''}`);
      for (const line of shownLines(group[0]!).slice(0, cap)) out.push(line);
      group[0]!.lines.length > cap && out.push(`… ${group[0]!.lines.length - cap} more lines cut`);
    }
  }

  return out.join('\n');
}

/** The message: every class, its text cut to fit {@link BUDGET} (blocks to 30, 12 then 4 lines, then the largest classes to their header). */
export function message(facts: RangeFacts, files: readonly BlockFile[], classes: ReadonlyMap<string, Block[]>): { text: string; cut: boolean } | { error: string } {
  for (const cap of [Infinity, 30, 12, 4]) {
    const text = render(facts, files, classes, cap, new Set());

    if (Buffer.byteLength(text) <= BUDGET) return { text, cut: cap !== Infinity };
  }

  const size = (blocks: Block[]): number => blocks.reduce((sum, block) => sum + Math.min(block.lines.length, 4), 0);
  const largest = [...classes].sort((a, b) => size(b[1]) - size(a[1])).map(([id]) => id);
  const cutting = (count: number): string => render(facts, files, classes, 4, new Set(largest.slice(0, count)));
  // The fewest largest classes cut to their header that fit, found by halving.
  let [low, high] = [1, largest.length];

  if (Buffer.byteLength(cutting(high)) > BUDGET) {
    return { error: `This range is too large to group: its ${classes.size} classes alone pass ${BUDGET / 1000} KB.` };
  }

  while (low < high) {
    const mid = (low + high) >> 1;

    Buffer.byteLength(cutting(mid)) <= BUDGET ? (high = mid) : (low = mid + 1);
  }

  return { text: cutting(low), cut: true };
}

const RISK =
  'Risk: high means a likely serious failure if wrong: behaviour on a main path, stored data or its migration, security or permissions, a contract other code or users rely on, concurrency, or tests deleted or weakened. ' +
  'Rate high only when a reviewer should check it before merging; new optional types or contracts with no changed callers are low. ' +
  'Medium means a behaviour change with a contained effect. Low means no behaviour change: a rename, an identical-behaviour refactor, docs, formatting, tests that only add cases, or styling. ' +
  'Rate the code, not its importance or the chance of unseen bugs. When unsure between two tiers, choose the higher. ' +
  'The invariant is at most 100 characters: the property that must still hold, which a reviewer should try to break, such as "A link the query cannot see keeps no state rather than a wrong one", never "The code should work correctly". ' +
  "Evidence lists one to three of the intent's own class IDs that the invariant is about.";

/** The system prompt; `cut` adds that some text was cut. */
export function systemPrompt(cut: boolean): string {
  return [
    'Group the changes in this diff by intent: the purpose a reviewer would name, such as "Add the load sampler" or "Rename resolveStart to startTarget". ' +
      "A feature's tests, docs, fixtures and styles belong to that feature's intent; give tests, fixtures or docs an intent of their own only when no single change owns them, such as shared test infrastructure. " +
      "Do not split one feature by layer: its contract, server code, interface, tests and docs are one intent, even across packages, since an intent's files are shown in reading order; split only purposes a reviewer could accept or reject on their own. Do not make a catch-all cleanup intent. " +
      'Use 1 to 12 intents, the fewest that keep unrelated purposes apart; one intent is valid. Give every class an intent, and name a second intent in `also` only when a class clearly serves two. ' +
      'Order intents so contracts and types come before their users and tests and docs after what they describe. Summaries read in order must explain the change without the file list. ' +
      'Readers never see file or class IDs: refer to symbols and files by name. Commit subjects are hints, not groups. ' +
      "Rate each intent's risk by the damage a mistake would do, judged on the change and not its size, and state the invariant a reviewer should try to break.",
    RISK,
    ...(cut ? ['A class marked [text cut] was not shown, and a block ending "more lines cut" was shortened; do not describe what you cannot see.'] : []),
    'The diff follows as the user message.',
  ].join('\n\n');
}

/** The answer's schema, strict-mode safe, the class IDs named once as an enum. */
export function answerSchema(ids: readonly string[]) {
  const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
  const text = { type: 'string' };

  return object({
    intents: { type: 'array', items: object({ id: { type: 'integer' }, title: text, summary: text, risk: { type: 'string', enum: ['low', 'medium', 'high'] }, invariant: text, evidence: { type: 'array', items: text } }) },
    classes: { type: 'array', items: object({ class: { type: 'string', enum: ids }, intent: { type: 'integer' }, also: { type: ['integer', 'null'] } }) },
  });
}

/** The prompt's version: a hash of its text and the schema's shape, so a changed prompt is never mistaken for the old one. */
export const PROMPT_VERSION = createHash('sha1').update(`${systemPrompt(true)}\n${JSON.stringify(answerSchema([]))}`).digest('hex').slice(0, 12);

/** An answered intent, its texts with class IDs taken out. */
interface Answered {
  id: number;
  title: string;
  summary: string;
  risk: IntentRisk;
  invariant: string;
  /** The hashes of the blocks the invariant is about. */
  evidence: string[];
}

/** How the stored answer places blocks, by hash, with its counts before back-fill. */
export interface Placed {
  intents: Answered[];
  byHash: Map<string, { intent: number; also: number | null }>;
  audit: { missing: number; duplicated: number; invented: number };
}

const strip = (text: unknown): string => (typeof text === 'string' ? text.replace(/\s*\(?\bC\d+\b\)?/g, '').replace(/\s{2,}/g, ' ').trim() : '');

/**
 * The answer checked against the classes it was asked about: unknown IDs and duplicates dropped, intents with no class dropped, class IDs taken
 * out of the prose, `evidence` kept to the intent's own classes, and a Medium or High with none of them Not rated (null).
 */
export function placeAnswer(answer: unknown, classes: Readonly<Record<string, readonly string[]>>): Placed {
  const raw = (answer ?? {}) as { intents?: unknown; classes?: unknown };
  const listed = (Array.isArray(raw.intents) ? (raw.intents as unknown[]) : []).filter((one): one is Record<string, unknown> => typeof one === 'object' && one !== null);
  const ids = new Set(listed.map((one) => one['id']).filter((id): id is number => Number.isInteger(id) && (id as number) > 0));
  const owner = new Map<string, { intent: number; also: number | null }>();
  const audit = { missing: 0, duplicated: 0, invented: 0 };

  for (const entry of Array.isArray(raw.classes) ? (raw.classes as Record<string, unknown>[]) : []) {
    const id = entry?.['class'];
    const intent = entry?.['intent'];
    const also = entry?.['also'];

    if (typeof id !== 'string' || classes[id] === undefined) audit.invented++;
    else if (owner.has(id)) audit.duplicated++;
    else if (typeof intent === 'number' && ids.has(intent)) owner.set(id, { intent, also: typeof also === 'number' && also !== intent && ids.has(also) ? also : null });
  }

  audit.missing = Object.keys(classes).filter((id) => !owner.has(id)).length;

  const used = new Set([...owner.values()].map((one) => one.intent));

  // An intent that holds no class is dropped, and so is a link to it.
  for (const [id, placed] of owner) {
    if (placed.also !== null && !used.has(placed.also)) owner.set(id, { ...placed, also: null });
  }
  const intents = listed
    .filter((one, index) => used.has(one['id'] as number) && listed.findIndex((other) => other['id'] === one['id']) === index)
    .map((one): Answered => {
      const own = new Set([...owner].filter(([, placed]) => placed.intent === one['id']).map(([id]) => id));
      const evidence = (Array.isArray(one['evidence']) ? (one['evidence'] as unknown[]) : []).filter((id): id is string => typeof id === 'string' && own.has(id)).slice(0, 3).flatMap((id) => classes[id]!);
      const risk = one['risk'] === 'low' || ((one['risk'] === 'medium' || one['risk'] === 'high') && evidence.length > 0) ? (one['risk'] as IntentRisk) : null;

      return { id: one['id'] as number, title: strip(one['title']) || 'Untitled', summary: strip(one['summary']), risk, invariant: strip(one['invariant']), evidence };
    });
  const byHash = new Map<string, { intent: number; also: number | null }>();

  for (const [id, placed] of owner) {
    for (const hash of classes[id]!) byHash.set(hash, placed);
  }

  return { intents, byHash, audit };
}

/** A block's lines on the side its numbers count: its added lines, else its deleted ones. */
function linesOf(path: string, block: Block): IntentLines {
  return block.adds > 0 ? { path, side: 'additions', start: block.new, end: block.new + block.adds - 1 } : { path, side: 'deletions', start: block.old, end: block.old + block.dels - 1 };
}

/** A file part's patch: each run of its blocks with up to 3 unchanged lines either side, stopping short of a block that is not the part's. */
function partOf(file: BlockFile, mine: (block: Block) => boolean, intentOf: (block: Block) => number, alsoOf: (block: Block) => number | null): { patch: string | null; notes: IntentNote[]; additions: number; deletions: number } {
  const notes: IntentNote[] = [];
  const hunks: string[] = [];
  const blocks = file.blocks;
  const side = file.disp === 'deleted' ? 'deletions' : 'additions';
  const note = (kind: IntentNote['kind'], line: number, other: Block, intent: number): void => {
    const lines = linesOf(file.path, other);

    notes.push({ kind, side, line, intent, start: lines.start, end: lines.end });
  };
  let additions = 0;
  let deletions = 0;

  for (let i = 0; i < blocks.length; i++) {
    if (!mine(blocks[i]!)) continue;

    // A binary file or a rename with no changed line has no lines to show.
    if (blocks[i]!.lines.length === 0) continue;

    let j = i;

    while (j + 1 < blocks.length && blocks[j + 1]!.joined && mine(blocks[j + 1]!)) j++;

    const first = blocks[i]!;
    const lead = first.gap.slice(-3);
    const next = blocks[j + 1];
    const trail = next?.joined === true ? next.gap.slice(0, 3) : blocks[j]!.post.slice(0, 3);
    const body = [...lead.map((one) => ` ${one}`)];

    for (let k = i; k <= j; k++) {
      for (const line of k > i ? blocks[k]!.gap : []) body.push(` ${line}`);
      for (const line of blocks[k]!.lines) body.push(line);
    }

    for (const line of trail) body.push(` ${line}`);

    const oldCount = body.filter((one) => one[0] === ' ' || one[0] === '-').length;
    const newCount = body.filter((one) => one[0] === ' ' || one[0] === '+').length;
    const oldStart = first.old - lead.length;
    const newStart = first.new - lead.length;
    const [anchorStart, anchorEnd] = side === 'additions' ? [newStart, newStart + newCount - 1] : [oldStart, oldStart + oldCount - 1];

    hunks.push(`@@ -${oldCount === 0 ? oldStart - 1 : oldStart},${oldCount} +${newCount === 0 ? newStart - 1 : newStart},${newCount} @@`, ...body);

    if (first.joined && i > 0) note('next', anchorStart, blocks[i - 1]!, intentOf(blocks[i - 1]!));
    if (next?.joined === true) note('next', anchorEnd, next, intentOf(next));

    for (let k = i; k <= j; k++) {
      const also = alsoOf(blocks[k]!);
      const own = linesOf(file.path, blocks[k]!);

      if (also !== null) notes.push({ kind: 'also', side: own.side, line: own.end, intent: also, start: own.start, end: own.end });
      additions += blocks[k]!.adds;
      deletions += blocks[k]!.dels;
    }

    i = j;
  }

  if (hunks.length === 0) {
    return { patch: null, notes, additions, deletions };
  }

  const from = file.from ?? file.path;
  const head = file.disp === 'added' ? ['new file mode 100644', '--- /dev/null', `+++ b/${file.path}`] : file.disp === 'deleted' ? ['deleted file mode 100644', `--- a/${file.path}`, '+++ /dev/null'] : [...(file.from === undefined ? [] : [`rename from ${from}`, `rename to ${file.path}`]), `--- a/${from}`, `+++ b/${file.path}`];

  return { patch: [`diff --git a/${from} b/${file.path}`, ...head, ...hunks, ''].join('\n'), notes, additions, deletions };
}

/** The range's intents as the page draws them: Not grouped first when it holds a block, then the answer's in reading order, each with its file parts. */
export function intentsOf(files: readonly BlockFile[], placed: Placed): { intents: Intent[]; notGrouped: number } {
  const placeOf = (block: Block) => placed.byHash.get(block.hash);
  const intentOf = (block: Block): number => placeOf(block)?.intent ?? 0;
  const all = [{ id: 0, title: 'Not grouped', summary: '', risk: null, invariant: '', evidence: [] } as Answered, ...placed.intents];
  const partCounts = new Map(files.map((file) => [file.path, new Set(file.blocks.map(intentOf)).size]));
  const seen = new Map<string, number>();
  const intents: Intent[] = [];

  for (const answered of all) {
    const parts: IntentPart[] = [];
    const evidence: IntentLines[] = [];
    const also: (IntentLines & { intent: number })[] = [];
    let blocks = 0;

    for (const file of files) {
      const mine = (block: Block): boolean => intentOf(block) === answered.id;

      for (const block of file.blocks) {
        if (mine(block)) {
          blocks++;
          block.lines.length > 0 && answered.evidence.includes(block.hash) && evidence.length < 3 && evidence.push(linesOf(file.path, block));
        } else if (block.lines.length > 0 && placeOf(block)?.also === answered.id) {
          also.push({ ...linesOf(file.path, block), intent: intentOf(block) });
        }
      }

      if (file.blocks.some(mine)) {
        const at = (seen.get(file.path) ?? 0) + 1;

        seen.set(file.path, at);
        parts.push({ path: file.path, ...(file.from === undefined ? {} : { from: file.from }), ...partOf(file, mine, intentOf, (block) => placeOf(block)?.also ?? null), at, of: partCounts.get(file.path)! });
      }
    }

    if (blocks > 0) {
      intents.push({ id: answered.id, title: answered.title, summary: answered.summary, risk: answered.risk, invariant: answered.invariant, evidence, also, blocks, parts });
    }
  }

  return { intents, notGrouped: intents[0]?.id === 0 ? intents[0].blocks : 0 };
}
