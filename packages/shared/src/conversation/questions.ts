/** Parses a reply's questions and resolves their answers, withdrawals and replacements. */
import { SEND_ANSWERS, SLUG } from '../routes/questionRoutes.js';
import { isQuestionsLine, QUESTIONS_CLOSE, QUESTIONS_OPEN } from './replyTags.js';
import type { CardDraft, CardPick, LedgerCard, LedgerQuestion, Question, QuestionOption, QuestionsView, StoredAnswer } from '../routes/questionRoutes.js';

/** A numbered question, as "1. Which port?", "**2) Scope**" or "- 3. Name?". */
const QUESTION = /^\s{0,3}(?:[-*+]\s+)?(?:\*\*|__)?(\d{1,2})[.)](?:\*\*|__)?\s+(.*\S)\s*$/;
/**
 * A lettered option on a line of its own, as "- A) 8765", "(b) Later" or "C. Skip", optionally bold. Only A to H, and "X." only in capitals, so
 * initials such as "J. Smith" are not read as options.
 */
const OPTION = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?(?:\(([A-Ha-h])\)|([A-Ha-h])\)|([A-H])[.:])(?:\*\*|__)?\s+(.*\S)\s*$/;
/** A numbered question's marker and the space after it, up to its text. */
const QUESTION_MARK = /^(?:[-*+]\s+)?(?:\*\*|__)?\d{1,2}[.)](?:\*\*|__)?\s+/;
export const FENCE = /^\s*(`{3,}|~{3,})/;
/** A question that says it takes several options; the rules ask for "Select all that apply." (rules.ts). */
const MULTI = /\b(?:all that apply|any that apply|one or more|(?:choose|pick|select) (?:any|all|several|multiple|more than one)|multiple choices?)\b/i;
/** A question's id at the end of its line. */
const SLUG_MARK = /\s*\{#([a-z][a-z0-9-]{2,39})\}\s*$/;
/** A withdraw line: `[withdraw: slug, slug]` or `[withdraw: all]`, with an optional ` — reason` inside or after the brackets. */
export const WITHDRAW = /^\s{0,3}\[withdraw:\s*([^\]]*?)\s*\](?:\s*(?:—|--)\s*(.*\S))?\s*$/i;
/** How many questions of a card the stepper takes at a time; the rest follow once these are settled. */
export const BATCH = 4;

/** Removes bold marks around the whole text, or one a line's own regular expression left at an end, so "**A) Yes**" reads "Yes". */
function unbold(text: string): string {
  const marks = text.match(/\*\*|__/g)?.length ?? 0;
  const wrapped = /^(\*\*|__)([^*_].*?)\1$/.exec(text);

  return wrapped !== null && marks === 2 ? wrapped[2]!.trim() : marks % 2 === 1 ? text.replace(/^(\*\*|__)|(\*\*|__)$/, '').trim() : text;
}

interface Block {
  number: number | null;
  slug: string | null;
  topic: string | null;
  text: string;
  context: string;
  options: QuestionOption[];
  /** Where the question's text starts on its line: a numbered line indented this far, before the first option, is a list in its context. */
  offset: number;
  /** The context's lines as written, and each option's lines after its own, until the block closes. */
  lines: string[];
  more: Map<QuestionOption, string[]>;
  /** The block's first and last lines in the Markdown: its question, or the line a lone run asks, to its last option or continuation. */
  first: number;
  last: number;
}

/** A backticked slug that leads a question line before a dash or colon, as "`port-choice` — Which port?" or "**`port-choice`:** Which port?". */
export const TICK_SLUG = /^(?:\*\*|__)?`([a-z][a-z0-9-]{2,39})`(?:\*\*|__)?\s*(?:—|–|--|:)(?:\*\*|__)?\s+(\S.*)$/;

/** A question line's text split into its id, its bold topic and the question. A backticked slug leading the line is left out of the question. */
function questionHead(raw: string): { slug: string | null; topic: string | null; text: string } {
  let rest = raw;
  let slug: string | null = null;
  const mark = SLUG_MARK.exec(rest) ?? /\s*\{#([a-z][a-z0-9-]{2,39})\}\s*(\*\*|__)$/.exec(rest);

  if (mark !== null) {
    slug = mark[1]!;
    rest = (rest.slice(0, mark.index) + (mark[2] ?? '')).trimEnd();
  }

  const tick = TICK_SLUG.exec(rest);

  return headParts(slug, tick === null ? rest : tick[2]!);
}

/** A question line's text, its id taken off, split into its bold topic and the question. */
function headParts(slug: string | null, rest: string): { slug: string | null; topic: string | null; text: string } {
  // A bold lead of one to four words ending in ".", ":" or "?", inside or just after the bold marks.
  const lead = /^(\*\*|__)([^*_\n]{1,60}?)([.:?])\1\s+(\S.*)$/.exec(rest) ?? /^(\*\*|__)([^*_\n]{1,60}?)\1([.:?])\s+(\S.*)$/.exec(rest);

  if (lead !== null && lead[2]!.trim().split(/\s+/).length <= 4) {
    return { slug, topic: `${lead[2]!.trim()}${lead[3] === '?' ? '?' : ''}`, text: unbold(lead[4]!.trim()) };
  }

  return { slug, topic: null, text: unbold(rest) };
}

/**
 * An option's text split into its label, a description after " — " or " -- ", or after "(recommended): ", and a "(recommended)" mark lifted
 * off the label.
 */
function optionParts(letter: string, raw: string): QuestionOption {
  const marked = /\s*(?:\*\*)?\(recommended\)(?:\*\*)?:(?:\*\*)?\s+/i.exec(raw);
  const dashed = /\s+(?:—|--)\s+/.exec(raw);

  if (marked !== null && (dashed === null || marked.index < dashed.index)) {
    const label = unbold(raw.slice(0, marked.index).trim());

    return { letter, label, description: raw.slice(marked.index + marked[0].length).trim(), recommended: true };
  }

  const dash = dashed;
  let label = (dash === null ? raw : raw.slice(0, dash.index)).trim();
  const description = dash === null ? '' : raw.slice(dash.index + dash[0].length).trim();
  const mark = /\s*\(recommended\)\s*$/i.exec(label) ?? /\s*\*\*\(recommended\)\*\*\s*$/i.exec(label);

  if (mark !== null) {
    label = label.slice(0, mark.index).trim();
  }

  label = unbold(label);

  return { letter, label, description, recommended: mark !== null };
}

/**
 * Where each line is: a `tag` line of a `[questions]` … `[/questions]` block, `inside` one, or `text`. A block left open runs to the end, and
 * a tag in fenced code is text.
 */
export function taggedLines(lines: readonly string[]): Array<'tag' | 'inside' | 'text'> {
  let fence: string | null = null;
  let open = false;

  return lines.map((line) => {
    const fenced = FENCE.exec(line);

    if (fence !== null || fenced !== null) {
      fence = fence === null ? fenced![1]! : fenced !== null && fenced[1]!.startsWith(fence) ? null : fence;
    } else if ((open ? QUESTIONS_CLOSE : QUESTIONS_OPEN).test(line)) {
      open = !open;
      return 'tag';
    }

    return open ? 'inside' : 'text';
  });
}

/** Whether a reply marks its questions with the tag, so only a tagged line can ask one. */
export function hasTag(markdown: string): boolean {
  return taggedLines(markdown.replace(/\r/g, '').split('\n')).includes('tag');
}

/** A reply's Markdown without its `[questions]` tag lines, so its questions show as text where no card shows them. */
export function withoutTagLines(markdown: string): string {
  const lines = markdown.replace(/\r/g, '').split('\n');
  const marks = taggedLines(lines);

  return lines.filter((_, at) => marks[at] !== 'tag').join('\n').trim();
}

/**
 * A reply still being written, without what its `[questions]` blocks hold, its `[withdraw: …]` lines, which would close a card and drop its draft
 * though the reply may be cut off, or a last line that starts to spell the tag, so no question shows
 * before the reply is whole. An untagged question stays as text without its `{#slug}`, so it asks nothing yet: it may be an example above the
 * tagged one. The tag lines stay, as the reply has them once whole; empty when nothing else is left.
 */
export function withoutTagged(markdown: string): string {
  const lines = markdown.replace(/\r/g, '').split('\n');
  const marks = taggedLines(lines);
  const kept = lines.filter((line, at) => marks[at] !== 'inside' && !WITHDRAW.test(line));
  const last = lines.at(-1)!.trim().toLowerCase();

  if (marks.at(-1) === 'text' && last !== '' && '[questions]'.startsWith(last)) {
    kept.pop();
  }

  for (const { first } of parseBlocks(kept.join('\n'), false)) {
    kept[first] = kept[first]!.replace(/\s*\{#[a-z][a-z0-9-]{2,39}\}(\s*(?:\*\*|__)?)\s*$/, '$1');
  }

  return kept.every((line) => line.trim() === '' || isQuestionsLine(line)) ? '' : kept.join('\n');
}

/**
 * The questions a reply's Markdown asks, in its `[questions]` blocks, or anywhere in a reply without one, as sessions wrote them before the
 * tag. They are read outside fenced code: each question line that ends in `{#slug}` and is followed by at least two options
 * lettered from A in order, numbered, or an unnumbered line just above a lone run of options (operator decision 2026-12-20). Lettered options
 * under a line without a slug, or with no line asking them, are text. Indented lines between a question and its first option are its context;
 * indented lines under an option continue its description. Returns none when the shape is ambiguous: a number used twice, or an unnumbered
 * question beside other questions, whose answers could not be told apart. A slug the reply uses twice gets the first of `-2`, `-3`, … on its
 * later questions that no other question of the reply uses, within 40 characters.
 */
export function parseQuestions(markdown: string): Question[] {
  const blocks = parseBlocks(markdown);
  const bases = blocks.map((block) => block.slug!);
  // Each slug's first question keeps it, so a written `port-choice-2` is never taken by the second `port-choice`; a later one gets the first free suffix.
  const taken = new Set(bases);
  const first = new Set<string>();

  return blocks.map(({ number, topic, text, context, options, multi }, index) => {
    const base = bases[index]!;
    let id = base;

    if (first.has(base)) {
      for (let count = 2; taken.has(id); count++) {
        id = withSuffix(base, count);
      }

      taken.add(id);
    }

    first.add(base);
    return { number, slug: id, topic, text, context, multi, options };
  });
}

/** A slug with `-<count>`, its base cut first so the whole stays within 40 characters. */
function withSuffix(base: string, count: number): string {
  const suffix = `-${count}`;

  return `${base.slice(0, 40 - suffix.length).replace(/-+$/, '')}${suffix}`;
}

/**
 * The lines a card's questions take in the Markdown, from the first question, or the line a lone run asks, to the last option or its
 * continuation, as 0-based line indexes; null when it asks none. A view that draws the card can leave these lines out of the text.
 */
export function questionLines(markdown: string): { first: number; last: number } | null {
  const blocks = parseBlocks(markdown);

  return blocks.length === 0 ? null : { first: blocks[0]!.first, last: blocks.at(-1)!.last };
}

/** The questions with the lines they take; `tagged`: only a `[questions]` block asks, for a part of a reply that has one elsewhere. */
export function parseBlocks(markdown: string, tagged = hasTag(markdown)): Array<Block & { multi: boolean }> {
  const lines = markdown.replace(/\r/g, '').split('\n');
  const marks = tagged ? taggedLines(lines) : null;
  const blocks: Block[] = [];
  let open: Block | null = null;
  let last: QuestionOption | null = null;
  let previous = '';
  let previousAt = -1;
  let fence: string | null = null;

  const close = (): void => {
    // A question needs its slug, its text and two options; lettered options under any other line are text.
    if (open !== null && open.slug !== null && open.text !== '' && open.options.length >= 2) {
      const block: Block = open;

      block.context = markdownLines(block.lines);

      for (const option of block.options) {
        const more = block.more.get(option) ?? [];
        // A blank line between the option's line and the lines under it starts a new paragraph.
        const gap = more.findIndex((line) => line.trim() !== '') > 0 ? '\n\n' : '\n';

        option.description = [option.description, markdownLines(more)].filter((part) => part !== '').join(gap).trimEnd();
      }

      blocks.push(block);
    }

    open = null;
    last = null;
  };

  for (const [at, line] of lines.entries()) {
    const fenced = FENCE.exec(line);

    if (fence !== null) {
      fence = fenced !== null && fenced[1]!.startsWith(fence) ? null : fence;
      continue;
    }

    if (fenced !== null) {
      close();
      fence = fenced[1]!;
      // A line before the code asks no options after it.
      previous = '';
      previousAt = -1;
      continue;
    }

    if (marks !== null && marks[at] !== 'inside') {
      close();
      previous = '';
      previousAt = -1;
      continue;
    }

    // A withdraw line is for the session, not part of a question, and the views leave it out before they find questions.
    if (WITHDRAW.test(line)) {
      continue;
    }

    const option = OPTION.exec(line);

    if (option !== null) {
      const letter = (option[1] ?? option[2] ?? option[3]!).toUpperCase();
      const current: Block | null = open;

      if (current === null || letter !== String.fromCharCode(65 + current.options.length)) {
        // A letter out of order spoils the question it would belong to, rather than leaving it cut short.
        if (current !== null && letter !== 'A') {
          open = null;
          last = null;
        }

        close();

        if (letter !== 'A') {
          previous = line;
          previousAt = at;
          continue;
        }

        // A run of options with no numbered question above it asks the line before it, when that line ends in its slug and is no option.
        const asked = questionHead(OPTION.test(previous) ? '' : previous.replace(/^\s*(?:[-*+]\s+|#{1,6}\s+)?/, '').trim());

        open = { number: null, ...asked, context: '', options: [], offset: 0, lines: [], more: new Map(), first: previousAt, last: at };
      }

      last = optionParts(letter, option[4]!);
      // Two spaces at the end of a description's line break it from the lines under it.
      last.description += last.description !== '' && / {2,}$/.test(line) ? '  ' : '';
      open!.options.push(last);
      open!.last = at;
      previous = line;
      previousAt = at;
      continue;
    }

    // A numbered line indented as far as its question's text, before the first option and without a slug of its own, is a numbered list in
    // the context, as Markdown nests it.
    const listed = open !== null && last === null && (open as Block).number !== null && indentOf(line) >= (open as Block).offset && !SLUG_MARK.test(line);
    const question = listed ? null : QUESTION.exec(line);

    if (question !== null) {
      close();
      open = { number: Number(question[1]), ...questionHead(question[2]!), context: '', options: [], offset: indentOf(line.slice(0, line.length - line.trimStart().length)) + QUESTION_MARK.exec(line.trimStart())![0].length, lines: [], more: new Map(), first: at, last: at };
      previous = line;
      previousAt = at;
      continue;
    }

    // An indented line continues the option or the question above it, as written; any other line ends the question. A blank line inside
    // either is kept, as it separates paragraphs.
    const blank = line.trim() === '';

    if (blank && open === null) {
      continue;
    }

    if (open !== null && (blank || /^\s/.test(line))) {
      const block: Block = open;
      const option: QuestionOption | null = last;
      const lines = option === null ? block.lines : (block.more.get(option) ?? block.more.set(option, []).get(option)!);

      lines.push(line);

      if (blank) {
        continue;
      }

      block.last = at;
    } else {
      close();
    }

    previous = line;
    previousAt = at;
  }

  close();

  const numbered = blocks.map((block) => block.number).filter((number) => number !== null);

  if (blocks.length === 0 || new Set(numbered).size !== numbered.length || (numbered.length !== blocks.length && blocks.length > 1)) {
    return [];
  }

  return blocks.map((block) => ({ ...block, multi: MULTI.test(`${block.text} ${block.context}`.replace(/\s+/g, ' ')) }));
}

/** How far a line is indented, a tab counting as four spaces. */
function indentOf(line: string): number {
  return /^[ \t]*/.exec(line)![0].replace(/\t/g, '    ').length;
}

/**
 * Lines as Markdown: blank lines at either end dropped, runs of them kept as one, and the indentation they share removed. Trailing spaces stay,
 * as two of them break the line.
 */
function markdownLines(lines: readonly string[]): string {
  const kept = lines.map((line) => (line.trim() === '' ? '' : line.replace(/^[ \t]+/, (lead) => lead.replace(/\t/g, '    ')))).filter((line, index, all) => line !== '' || (index > 0 && all[index - 1] !== ''));
  const shared = Math.min(...kept.filter((line) => line !== '').map(indentOf));

  return kept
    .map((line) => line.slice(Number.isFinite(shared) ? shared : 0))
    .join('\n')
    .replace(/\n+$/, '');
}

/** A reply's `[withdraw: …]` lines, outside fenced code: the slugs each names, or `all`, and its reason, or null. */
export function withdrawals(markdown: string): Array<{ slugs: string[] | 'all'; reason: string | null }> {
  const found: Array<{ slugs: string[] | 'all'; reason: string | null }> = [];
  let fence: string | null = null;

  for (const line of markdown.replace(/\r/g, '').split('\n')) {
    const fenced = FENCE.exec(line);

    if (fence !== null) {
      fence = fenced !== null && fenced[1]!.startsWith(fence) ? null : fence;
      continue;
    }

    if (fenced !== null) {
      fence = fenced[1]!;
      continue;
    }

    const match = WITHDRAW.exec(line);

    if (match === null) {
      continue;
    }

    // A reason inside the brackets follows the slugs after a dash.
    const inside = /^(.*?)\s+(?:—|--)\s+(.*\S)$/.exec(match[1]!);
    const list = (inside === null ? match[1]! : inside[1]!).trim();
    const reason = (inside?.[2] ?? match[2] ?? '').trim();
    const slugs = list.split(/[,\s]+/).map((one) => one.trim().replace(/^\{?#/, '').replace(/\}$/, '').toLowerCase()).filter((one) => one !== '');

    if (slugs.length > 0) {
      found.push({ slugs: slugs.includes('all') ? 'all' : slugs, reason: reason === '' ? null : reason });
    }
  }

  return found;
}
// ---- Answers (the [answers] message) ----

/** The tag that starts the answer message the server writes; a Volant Code tag like `[voice]`. */
export const ANSWERS_TAG = '[answers]';

/** One line of an answer message: the question, and the letters and Other text chosen, or that it was dismissed. */
export interface AnswerEntry {
  question: Question;
  letters: readonly string[];
  other: string;
  dismissed?: boolean;
}

/** Inline Markdown as plain text for an answer line: link text without its target, and no bold, italic or code marks. */
export function plain(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/(^|[^\w*])\*(\S(?:.*?\S)?)\*(?!\w)/g, '$1$2')
    .trim();
}

/** What an entry answers, as its line ends: "A) Label; C) Label; Comment: text", "Comment: text" alone, or "No answer (dismissed)". */
export function answerSummary(question: Question, letters: readonly string[], other: string, dismissed = false): string {
  if (dismissed) {
    return 'No answer (dismissed)';
  }

  const picked = question.options.filter((option) => letters.includes(option.letter)).map((option) => `${option.letter}) ${plain(option.label)}`);
  const free = other.replace(/\s+/g, ' ').trim();

  return [...picked, ...(free === '' ? [] : [`Comment: ${free}`])].join('; ');
}

/**
 * The message the server writes for answers (design § 4): `[answers]`, then one line per question in the order given,
 * `- <slug>: <question as plain text> → <answer>`. Entries with no pick, no comment and no dismissal are left out; empty when none is left.
 */
export function answerMessage(entries: readonly AnswerEntry[]): string {
  const lines = entries.flatMap((entry) => {
    const answer = answerSummary(entry.question, entry.letters, entry.other, entry.dismissed === true);

    return answer === '' ? [] : [`- ${entry.question.slug}: ${plain(entry.question.text).replace(/\s+/g, ' ')} → ${answer}`];
  });

  return lines.length === 0 ? '' : [ANSWERS_TAG, ...lines].join('\n');
}

/** The tags Volant Code types before a message, which answers are read without. */
const LEAD_TAGS = /^\s*(?:\[voice\][ \t]*)+/i;

/** An open question as `resolveAnswers` reads it. */
export interface OpenQuestion {
  replyId: string;
  question: Question;
}

/** A pick a message gave a question, before it is stored with its `via`. */
export type ResolvedAnswer = Omit<StoredAnswer, 'via'>;

const LETTER_WORDS: Record<string, string> = { a: 'A', ay: 'A', eh: 'A', b: 'B', be: 'B', bee: 'B', c: 'C', see: 'C', sea: 'C', d: 'D', dee: 'D' };

/** A lone letter answer, as "B", "b.", "option B" or "(c)"; null for anything else. */
function loneLetter(text: string): string | null {
  const match = /^(?:option\s+)?\(?([a-h])\)?\s*[.!]?$/i.exec(text.trim());

  return match === null ? null : match[1]!.toUpperCase();
}

/**
 * The questions a message answers (design § 4), read once when the server stores it, against the questions open then (`open`, in ask order):
 * `[answers]` lines by slug, their comment after `Comment:`; `slug B`, `slug: B, C`, `slug comment: …`; a lone letter, "comment: …" for `current`, the open card's
 * current question, or the only open question; and "1A" against the newest card's open questions only. Letters a question
 * does not offer are dropped; empty when it answers none.
 */
export function resolveAnswers(message: string, open: readonly OpenQuestion[], current: { replyId: string; slug: string } | null = null): ResolvedAnswer[] {
  const text = message.replace(LEAD_TAGS, '').replace(/\r/g, '').trim();
  const found = new Map<string, ResolvedAnswer>();
  const bySlug = (slug: string): OpenQuestion | undefined => [...open].reverse().find((one) => one.question.slug === slug.toLowerCase());
  const put = (one: OpenQuestion, letters: string[], other: string, dismissed = false): void => {
    const valid = letters.filter((letter, index) => one.question.options.some((option) => option.letter === letter) && letters.indexOf(letter) === index);
    const free = other.replace(/\s+/g, ' ').trim();

    if (valid.length > 0 || free !== '' || dismissed) {
      found.set(`${one.replyId}#${one.question.slug}`, { replyId: one.replyId, slug: one.question.slug, letters: one.question.multi ? valid : valid.slice(0, 1), other: free, ...(dismissed ? { dismissed: true } : {}) });
    }
  };

  if (open.length === 0 || text === '') {
    return [];
  }

  if (text.toLowerCase().startsWith(ANSWERS_TAG)) {
    for (const line of text.slice(ANSWERS_TAG.length).split('\n')) {
      const match = /^\s*-\s*([a-z][a-z0-9-]{2,39}):\s*(.*)$/i.exec(line);
      const one = match === null ? undefined : bySlug(match[1]!);

      if (one === undefined) {
        continue;
      }

      // The question's own text may hold an arrow, so the answer starts after it when the line repeats it.
      const rest = match![2]!;
      const asked = plain(one.question.text).replace(/\s+/g, ' ');
      const after = rest.startsWith(asked) ? rest.slice(asked.length) : rest;
      const arrow = after.indexOf('→');
      const answer = (arrow === -1 ? after : after.slice(arrow + 1)).trim();

      if (/^no answer \(dismissed\)$/i.test(answer)) {
        put(one, [], '', true);
        continue;
      }

      const otherAt = /(?:^|;\s*)Comment:\s*/i.exec(answer);
      const picks = otherAt === null ? answer : answer.slice(0, otherAt.index);
      const letters = [...picks.matchAll(/(?:^|;\s*)([A-H])\)/g)].map((pick) => pick[1]!);

      put(one, letters, otherAt === null ? '' : answer.slice(otherAt.index + otherAt[0].length));
    }

    return [...found.values()];
  }

  // "slug B", "slug: B, C", "slug comment: text", one per line or comma-separated on one line.
  const slugs = open.map((one) => one.question.slug).sort((a, b) => b.length - a.length);
  const escaped = slugs.map((slug) => slug.replace(/[-]/g, '\\-')).join('|');
  const named = new RegExp(`(?:^|[\\s,;(])(${escaped}):?\\s+(?:([Cc]omment):?\\s*([^\\n]*)|((?:[A-H]|[a-h](?=\\s*(?:$|[,.;!\\n])))(?:\\s*(?:,|and|&|\\+)\\s*(?:[A-H]|[a-h](?=\\s*(?:$|[,.;!\\n]))))*)(?![\\w-]))`, 'gm');

  for (const match of text.matchAll(named)) {
    const one = bySlug(match[1]!);

    if (one !== undefined) {
      put(one, match[4] === undefined ? [] : [...match[4].matchAll(/[a-h]/gi)].map((letter) => letter[0].toUpperCase()), match[2] === undefined ? '' : (match[3] ?? ''));
    }
  }

  if (found.size > 0) {
    return [...found.values()];
  }

  // A lone letter, "comment: …" answers the open card's current question, or the only open question.
  const target = (current === null ? undefined : open.find((one) => one.replyId === current.replyId && one.question.slug === current.slug)) ?? (open.length === 1 ? open[0] : undefined);
  const lone = loneLetter(text) ?? (/^[a-z]+$/i.test(text) ? (LETTER_WORDS[text.toLowerCase()] ?? null) : null);
  const otherOnly = /^comment\s*[:,-]\s*([\s\S]+)$/i.exec(text);

  if (target !== undefined && (lone !== null || otherOnly !== null)) {
    put(target, lone === null ? [] : [lone], otherOnly?.[1] ?? '');
    return [...found.values()];
  }

  const newest = open.at(-1)!.replyId;
  const card = open.filter((one) => one.replyId === newest);
  const first = card[0]!;

  if (card.length === 1 && first.question.number === null) {
    const letters = text.split(/,|\n|\band\b/).flatMap((part) => {
      const letter = /^\s*\(?([A-Ha-h])\)?\s*[.!]?\s*$/.exec(part)?.[1];

      return letter === undefined ? [] : [letter.toUpperCase()];
    });

    put(first, letters, '');
    return [...found.values()];
  }

  // Numbered picks name the newest open card's questions.
  const picks = new Map<OpenQuestion, string[]>();

  for (const match of text.matchAll(/\b(\d{1,2})\s?([A-H])\b/g)) {
    const letter = match[2]!;
    const one = card.find((entry) => entry.question.number === Number(match[1]));

    if (one?.question.options.some((option) => option.letter === letter) === true) {
      picks.set(one, [...(picks.get(one) ?? []), letter]);
    }
  }

  for (const [one, letters] of picks) {
    put(one, letters, '');
  }

  return [...found.values()];
}

// ---- The ledger: each question's state ----

/** A conversation item as `questionLedger` reads it: a message with its text and stored answers, or a reply with the text a card is drawn from. */
export type LedgerItem =
  | { type: 'message'; id: string; text: string; withdrawn: boolean; delivery?: string | null; provisional?: boolean; at: number; answers?: StoredAnswer[] | null }
  | { type: 'reply'; id: string; kind: 'reply' | 'aside' | 'note'; opening: string; withdrawn: boolean; at: number };

/** A question whose reply retention deleted, kept with how it stood (`carriedQuestions`), so the ledger of the items after it starts from it. */
export type CarriedQuestion = LedgerQuestion;

export interface QuestionLedger {
  cards: Map<string, LedgerCard>;
  questions: Map<string, LedgerQuestion>;
  /** The open questions' keys, in ask order. */
  open: string[];
  /** The questions each message answered or dismissed, by message ID, in the order it gave them. */
  answers: Map<string, LedgerQuestion[]>;
}

/**
 * What a conversation's oldest items leave for the items after them once retention deletes them: each question that is still open,
 * or dismissed with no answer message telling the session yet (`untold`), as `questionLedger` leaves it over `carried` and these items. A dismissal made after one of these items applies after it, and one placed by its time, with no item or one
 * already deleted, applies before the first of them made after it, as over the whole conversation; one made after an item still kept
 * (`later`), or after all of these, is left for the items after.
 */
export function carriedQuestions(
  items: readonly LedgerItem[],
  options: {
    dismissed?: ReadonlyArray<{ key: string; at: number; after: string | null }>;
    carried?: readonly CarriedQuestion[];
    untold?: ReadonlySet<string>;
    later?: (id: string) => boolean;
  } = {},
): CarriedQuestion[] {
  const ids = new Set(items.map((item) => item.id));
  const dismissed = (options.dismissed ?? []).filter((one) => (one.after !== null && ids.has(one.after)) || one.after === null || options.later?.(one.after) !== true);
  const ledger = questionLedger(items, { dismissed, carried: options.carried ?? [], continues: true });

  return [...ledger.cards.values()]
    .flatMap((card) => card.questions)
    .filter((one) => one.state === 'open' || (one.state === 'dismissed' && options.untold?.has(one.key) === true));
}

/** The key of a reply's question. */
export const questionKey = (replyId: string, slug: string): string => `reply:${replyId}#${slug}`;

/** Whether a message counts for questions: not withdrawn, and not one that was never sent or that the transcript does not show, whose questions are answered again on their card. */
function counts(item: Extract<LedgerItem, { type: 'message' }>): boolean {
  return !item.withdrawn && item.delivery !== 'not-sent' && item.delivery !== 'refused' && item.delivery !== 'unconfirmed';
}

/**
 * Each question of a conversation and its state (design § 5.2), from its items in conversation order. A reply asks its questions open; a later
 * reply's `[withdraw: …]` withdraws them, and its question with the same slug replaces an open one. A message answers questions by the links stored
 * on it, or, for one stored without them, by its text against the questions open at that point (`resolveAnswers`). A message that answers
 * nothing changes nothing. `dismissed` holds the keys the operator dismissed.
 */
export function questionLedger(
  items: readonly LedgerItem[],
  options: { dismissed?: Iterable<string | { key: string; at: number; after?: string | null }>; carried?: readonly CarriedQuestion[]; continues?: boolean } = {},
): QuestionLedger {
  const cards = new Map<string, LedgerCard>();
  const questions = new Map<string, LedgerQuestion>();
  const answers = new Map<string, LedgerQuestion[]>();
  const open: LedgerQuestion[] = [];
  const close = (one: LedgerQuestion): void => {
    const at = open.indexOf(one);

    if (at !== -1) {
      open.splice(at, 1);
    }
  };
  const answer = (one: LedgerQuestion, message: Extract<LedgerItem, { type: 'message' }>, given: ResolvedAnswer, via: StoredAnswer['via']): void => {
    one.state = given.dismissed === true ? 'dismissed' : 'answered';
    one.answer = { messageId: message.id, letters: given.letters, other: given.other, via, sending: message.delivery === 'open' };
    close(one);
    answers.set(message.id, [...(answers.get(message.id) ?? []), one]);
  };
  // The operator's dismissals, each applied right after the item that was newest when it was made, or else by its time, so a later reply cannot
  // turn one into another state; a dismissal with neither applies at the end.
  const dismissals = [...(options.dismissed ?? [])].map((one) => (typeof one === 'string' ? { key: one, at: Number.POSITIVE_INFINITY, after: null } : { after: null, ...one })).sort((a, b) => a.at - b.at);
  const placed = new Set(items.map((item) => item.id));
  const dismissAfter = (id: string): void => {
    for (const dismissal of dismissals.filter((one) => one.after === id)) {
      const one = questions.get(dismissal.key);

      dismissals.splice(dismissals.indexOf(dismissal), 1);

      if (one !== undefined && one.state === 'open') {
        one.state = 'dismissed';
        close(one);
      }
    }
  };
  const dismissUpTo = (at: number): void => {
    for (const dismissal of dismissals.filter((one) => ((one.after === null || !placed.has(one.after)) && one.at < at) || at === Number.POSITIVE_INFINITY)) {
      const one = questions.get(dismissal.key);

      // One whose question is not asked yet, as when it was made as the reply was read, waits for it.
      if (one === undefined && at !== Number.POSITIVE_INFINITY) {
        continue;
      }

      dismissals.splice(dismissals.indexOf(dismissal), 1);

      if (one !== undefined && one.state === 'open') {
        one.state = 'dismissed';
        close(one);
      }
    }
  };
  // Carried questions come before every item, as they stood when their replies were deleted.
  for (const was of options.carried ?? []) {
    const one: LedgerQuestion = { ...was, answer: was.answer === null ? null : { ...was.answer } };
    const card = cards.get(one.card) ?? { key: one.card, replyId: one.replyId, questions: [] };

    card.questions.push(one);
    cards.set(card.key, card);
    questions.set(one.key, one);

    if (one.state === 'open') {
      open.push(one);
    }
  }

  let previous: string | null = null;

  for (const item of items) {
    if (previous !== null) {
      dismissAfter(previous);
    }

    previous = item.id;
    dismissUpTo(item.at);

    if (item.type === 'message') {
      if (!counts(item)) {
        continue;
      }

      if (item.answers != null) {
        for (const given of item.answers) {
          const one = questions.get(questionKey(given.replyId, given.slug));

          // A stored link wins over the state the text would give; a question already answered keeps its first answer, and a skip closes
          // only an open one.
          if (one !== undefined && (given.dismissed === true ? one.state === 'open' : one.state !== 'answered')) {
            answer(one, item, given, given.via);
          }
        }
      } else if (open.length > 0) {
        const resolved = resolveAnswers(item.text, open.map((one) => ({ replyId: one.replyId, question: one.question })));

        for (const given of resolved) {
          answer(questions.get(questionKey(given.replyId, given.slug))!, item, given, 'typed');
        }
      }

      continue;
    }


    if (item.kind !== 'reply' || item.withdrawn) {
      continue;
    }

    const dismissed = [...questions.values()].filter((one) => one.state === 'dismissed');

    for (const withdrawal of withdrawals(item.opening)) {
      const names = (one: LedgerQuestion): boolean => withdrawal.slugs === 'all' || withdrawal.slugs.includes(one.question.slug);

      for (const one of dismissed.filter(names)) {
        one.superseded = true;
      }

      for (const one of [...open]) {
        if (names(one)) {
          one.state = 'withdrawn';
          one.reason = withdrawal.reason;
          close(one);
        }
      }
    }

    const asked = parseQuestions(item.opening);
    const card: LedgerCard = { key: `reply:${item.id}`, replyId: item.id, questions: [] };

    for (const question of asked) {
      const key = questionKey(item.id, question.slug);
      const one: LedgerQuestion = { key, card: card.key, replyId: item.id, question, state: 'open', answer: null, reason: null, replacedBy: null };

      card.questions.push(one);
      questions.set(key, one);

      for (const was of dismissed.filter((other) => other.question.slug === question.slug)) {
        was.superseded = true;
      }

      for (const was of open.filter((other) => other.question.slug === question.slug)) {
        was.state = 'replaced';
        was.replacedBy = key;
        close(was);
      }

      open.push(one);
    }

    if (card.questions.length > 0) {
      cards.set(card.key, card);
    }
  }

  if (previous !== null) {
    dismissAfter(previous);
  }

  // More items follow these (`continues`): a dismissal still waiting is theirs to place.
  if (options.continues !== true) {
    dismissUpTo(Number.POSITIVE_INFINITY);
  }

  // Cards in conversation order.
  const order = new Map(items.map((item, index) => [item.id, index]));
  const sorted = new Map([...cards].sort(([, a], [, b]) => (order.get(a.replyId) ?? 0) - (order.get(b.replyId) ?? 0)));
  const openSorted = open.sort((a, b) => (order.get(a.replyId) ?? 0) - (order.get(b.replyId) ?? 0));

  return { cards: sorted, questions, open: openSorted.map((one) => one.key), answers };
}

/**
 * A conversation's questions as the server sends them to its pages: the open count, the oldest open card, every card as the ledger has
 * it, the cards carried past retention while one of their questions is open or an answer to them is still being sent, and the questions each
 * message answered. The page draws from these and reads no items against them.
 */
export function questionsProjection(ledger: QuestionLedger, carried: readonly CarriedQuestion[]): Omit<QuestionsView, 'sessionId' | 'drafts'> {
  const unsettled = (key: string): boolean => ledger.cards.get(key)?.questions.some((one) => one.state === 'open' || one.answer?.sending === true) === true;

  return {
    open: ledger.open.length,
    oldest: ledger.open.length === 0 ? null : ledger.questions.get(ledger.open[0]!)!.card,
    cards: [...ledger.cards.values()],
    carried: [...new Set(carried.map((one) => one.card))].filter(unsettled),
    answers: Object.fromEntries([...ledger.answers].map(([messageId, answered]) => [messageId, answered.map((one) => one.key)])),
  };
}

/** Whether a pick answers its question: a letter, a comment, or both. */
export const picked = (pick: { readonly letters: readonly string[]; readonly other: string | null } | undefined): boolean => pick !== undefined && (pick.letters.length > 0 || (pick.other ?? '').trim() !== '');

/** A card's skipped questions the operator can still answer: none while one of its questions is open or an answer of it is being sent. */
export function skippedSteps(card: LedgerCard): LedgerQuestion[] {
  return card.questions.some((one) => one.state === 'open' || one.answer?.sending === true) ? [] : card.questions.filter((one) => one.state === 'dismissed' && one.superseded !== true).slice(0, SEND_ANSWERS);
}

/**
 * The questions a card's stepper shows: its open questions, the first `BATCH` of them; with none open, its skipped ones while the draft opens
 * them again, until one of the draft's picks is an answer, so a Send folds the card and one that comes back not sent opens it again.
 */
export function cardSteps(card: LedgerCard, draft?: CardDraft): LedgerQuestion[] {
  const open = card.questions.filter((one) => one.state === 'open').slice(0, BATCH);
  const reopened = open.length === 0 && draft?.reopened === true && !card.questions.some((one) => one.state === 'answered' && picked(draft.picks[one.question.slug]));

  return reopened ? skippedSteps(card) : open;
}

/** The question the card shows: the draft's step while it is one of the card's steps, else the first with no pick, else the first. */
export function currentStep(card: LedgerCard, draft: CardDraft | undefined): LedgerQuestion | null {
  const steps = cardSteps(card, draft);

  return steps.find((one) => one.question.slug === draft?.step) ?? steps.find((one) => !picked(draft?.picks[one.question.slug])) ?? steps[0] ?? null;
}
