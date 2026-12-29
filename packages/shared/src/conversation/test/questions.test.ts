import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { answerMessage, cardSteps, carriedQuestions, currentStep, parseQuestions, picked, questionLedger, questionLines, questionsProjection, resolveAnswers, skippedSteps, withdrawals, withoutTagged } from '../questions.js';
import type { LedgerItem, QuestionLedger } from '../questions.js';
import type { CardDraft, StoredAnswer } from '../../routes/questionRoutes.js';

/** A reply's questions as a session wrote them, from test/fixtures/questions. */
const fixture = (name: string): string => readFileSync(join(__dirname, 'fixtures', 'questions', name), 'utf8');

/** The shape the conversation rules show, with a second question. */
const ASKED = 'Two things before I start:\n\n1. Which port? {#port}\n   - A) 8765 (recommended)\n   - B) 8799\n2. **Keep the old route?** {#keep-old-route}\n   - A) Yes\n   - B) No, remove it\n   - C) Keep it behind a flag\n\nSay if neither fits.';

/** The shape the new rules ask for: ids, topics, context and options with descriptions. */
const NEW = [
  'Three decisions before I do the phone layout:',
  '',
  '1. **Source registration.** Register a source as soon as you save it, or only after its connection check passes? {#source-registered}',
  '   Today Save registers it at once. I keep building the phone layout whichever you pick.',
  "   - A) Register on save (recommended) — keeps today's behavior; a broken voice shows an error the first time it speaks.",
  '   - B) Register after the connection check — Save takes about 2 s longer.',
  '     A new source cannot be picked until its check plays.',
  '2. **Phone layout:** How should the source list look on a phone? {#phone-layout}',
  '   - A) One card per source -- about a day of work.',
  '   - B) Two-column table',
  '3. **Design first?** Mock up the phone layout before I build it? {#design-first}',
  '   - A) Design with mockups first',
  '   - B) Build it directly',
].join('\n');

const SIX_QUESTIONS = Array.from({ length: 6 }, (_, index) => `${index + 1}. Question ${index + 1}? {#question-${index + 1}}\n   - A) x\n   - B) y\n   - C) z\n   - D) w\n   - E) v`).join('\n');

describe('parsing questions', () => {
  it('reads the slug, topic, context, labels, descriptions and the recommendation the rules ask for', () => {
    const [first, second, third] = parseQuestions(NEW);

    expect(first).toEqual({
      number: 1,
      slug: 'source-registered',
      topic: 'Source registration',
      text: 'Register a source as soon as you save it, or only after its connection check passes?',
      context: 'Today Save registers it at once. I keep building the phone layout whichever you pick.',
      multi: false,
      options: [
        { letter: 'A', label: 'Register on save', description: "keeps today's behavior; a broken voice shows an error the first time it speaks.", recommended: true },
        { letter: 'B', label: 'Register after the connection check', description: 'Save takes about 2 s longer.\nA new source cannot be picked until its check plays.', recommended: false },
      ],
    });
    // A topic ending in ":" or "?", and an option split on " -- ".
    expect(second).toMatchObject({ slug: 'phone-layout', topic: 'Phone layout', text: 'How should the source list look on a phone?', context: '' });
    expect(second!.options[0]).toMatchObject({ label: 'One card per source', description: 'about a day of work.' });
    expect(second!.options[1]).toMatchObject({ label: 'Two-column table', description: '', recommended: false });
    expect(third).toMatchObject({ slug: 'design-first', topic: 'Design first?', text: 'Mock up the phone layout before I build it?' });
  });

  it('reads the shorter shape, with no topic, no context and label-only options', () => {
    const questions = parseQuestions(ASKED);

    expect(questions.map((question) => [question.number, question.slug, question.topic, question.text, question.context])).toEqual([
      [1, 'port', null, 'Which port?', ''],
      [2, 'keep-old-route', null, 'Keep the old route?', ''],
    ]);
    // "(recommended)" is lifted off an old option's label too.
    expect(questions[0]!.options).toEqual([
      { letter: 'A', label: '8765', description: '', recommended: true },
      { letter: 'B', label: '8799', description: '', recommended: false },
    ]);
  });

  it('asks only a question whose line ends in its slug, and suffixes a slug used twice in one reply (operator decision 2026-12-20)', () => {
    const twice = parseQuestions('1. Port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Port again? {#port-choice}\n   - A) 3\n   - B) 4\n3. Port? \n   - A) x\n   - B) y\n4. Port? \n   - A) x\n   - B) y');

    // Questions 3 and 4 have no slug, so their options are text.
    expect(twice.map((question) => question.slug)).toEqual(['port-choice', 'port-choice-2']);
    // A malformed id is no slug.
    expect(parseQuestions('1. Which? {#Q1}\n   - A) x\n   - B) y')).toEqual([]);
    // A numbered line with lettered options and no slug is a list.
    expect(parseQuestions('Steps:\n\n1. Pick a plan\n   - A) Basic\n   - B) Pro\n2. Pay')).toEqual([]);
    expect(questionLines('1. Which port?\n   - A) 8765\n   - B) 8799')).toBeNull();
    // A slug and two options, but no question text, asks nothing.
    expect(parseQuestions('1. {#port-choice}\n   - A) 8765\n   - B) 8799')).toEqual([]);
  });

  it('keeps a lettered list without a slug out of the card beside questions that have one', () => {
    const questions = parseQuestions('Options I looked at:\n\n1. Cache it\n   - A) In memory\n   - B) On disk\n\n2. **Cache.** Which should I build? {#cache-choice}\n   - A) Memory — fast.\n   - B) Disk — survives a restart.');

    expect(questions.map((question) => [question.number, question.slug, question.options.map((option) => option.label)])).toEqual([[2, 'cache-choice', ['Memory', 'Disk']]]);
    expect(questionLines('Options I looked at:\n\n1. Cache it\n   - A) In memory\n   - B) On disk\n\n2. **Cache.** Which should I build? {#cache-choice}\n   - A) Memory — fast.\n   - B) Disk — survives a restart.')).toEqual({ first: 6, last: 8 });
  });

  it('gives every question of a reply its own slug: a suffix fits within 40 characters and never takes a slug another question wrote', () => {
    const ask = (slugs: string[]): string => slugs.map((slug, index) => `${index + 1}. Which? {#${slug}}\n   - A) x\n   - B) y`).join('\n');
    const long = `a${'b'.repeat(38)}c`;
    const cut = `a${'b'.repeat(36)}-c`;

    expect(long).toHaveLength(40);
    expect(parseQuestions(ask([long, long, long])).map((question) => question.slug)).toEqual([long, `${long.slice(0, 38)}-2`, `${long.slice(0, 38)}-3`]);
    // A cut that ends on a hyphen loses it before the suffix.
    expect(parseQuestions(ask([cut, cut])).map((question) => question.slug)).toEqual([cut, `a${'b'.repeat(36)}-2`]);
    // A written `port-choice-2` keeps its slug; the repeated `port-choice` takes the next free one.
    expect(parseQuestions(ask(['port-choice', 'port-choice', 'port-choice-2'])).map((question) => question.slug)).toEqual(['port-choice', 'port-choice-3', 'port-choice-2']);
    expect(parseQuestions(ask(['port-choice', 'port-choice-2', 'port-choice', 'port-choice'])).map((question) => question.slug)).toEqual(['port-choice', 'port-choice-2', 'port-choice-3', 'port-choice-4']);

    // So the ledger holds each question once, under its own key.
    const ledger = questionLedger([reply('r1', ask(['port-choice', 'port-choice', 'port-choice-2']))]);

    expect(ledger.cards.get('reply:r1')!.questions.map((one) => one.key)).toEqual(['reply:r1#port-choice', 'reply:r1#port-choice-3', 'reply:r1#port-choice-2']);
    expect(ledger.open).toHaveLength(3);
    expect(new Set(ledger.open).size).toBe(3);
  });

  it('takes the option shapes Claude writes, a bold or parenthesized letter, a lower-case one, and lines that continue the context or an option', () => {
    const questions = parseQuestions('1) Scope {#scope}\n   for this run\n**A)** Only the inbox\n(b) Everything\n  including the dock\nc) Nothing\n\n2. Name? {#name}\n   A. Short\n   B: Long');

    expect(questions.map((question) => [question.number, question.text, question.context, question.options.map((option) => `${option.letter} ${option.label}|${option.description}`)])).toEqual([
      [1, 'Scope', 'for this run', ['A Only the inbox|', 'B Everything|including the dock', 'C Nothing|']],
      [2, 'Name?', '', ['A Short|', 'B Long|']],
    ]);
  });

  it('keeps a context written as Markdown, its list, blank line and paragraph, and the options after it (a session\'s reply)', () => {
    const text = fixture('state-merge.md');
    const [question] = parseQuestions(text);

    expect(question!.context).toBe(
      [
        'This also confirms the four recommendations applied earlier:',
        "- mid-turn `[state]` isn't relied on, and `report stage` handles updates between tool calls;",
        '- a state is asked for at each change of phase and at the end of a turn that changed it;',
        '- `n/total` is an optional prefix on the headline;',
        '- only a body change marks a state unread.',
        '',
        "Verify passes and Codex's three review findings are fixed. Merging migrates stored statuses and stages into the new states table on your server. I'll merge, reinstall and push.",
      ].join('\n'),
    );
    expect(question!.options.map((option) => [option.letter, option.label, option.description, option.recommended])).toEqual([
      ['A', 'Accept and merge', 'the stored data is migrated when the server restarts.', true],
      ['B', 'Change something first', 'tell me what to adjust.', false],
    ]);
    expect(questionLines(text)).toEqual({ first: 2, last: 11 });
  });

  it('ends a context list at the first lettered option on the same indent (a session\'s reply)', () => {
    const [question] = parseQuestions(fixture('settings-rest.md'));

    expect(question).toMatchObject({ number: 4, slug: 'settings-rest', topic: 'Other four' });
    expect(question!.context.split('\n')).toEqual(['They are:', '- spoken alerts on the Speaking page, with a link from Alerts and display;', '- Collapse details moved to Alerts and display;', '- two pitch-tuning values only in the settings file;', '- no sidebar search for now.']);
    expect(question!.options.map((option) => option.label)).toEqual(['Accept all four', 'Go through them']);
  });

  it('reads a numbered list indented under the question as context, keeps nested items and an option\'s own list, and starts the next question at its number', () => {
    const questions = parseQuestions(
      [
        '1. **Order.** Which order should the fixes land in? {#fix-order}',
        '   The plan has three steps:',
        '   1. move the parser;',
        '   2. draw the card;',
        '      - desktop first',
        '      - then the phone',
        '   3. update the docs.',
        '   - A) As listed (recommended) — docs last.',
        '   - B) Docs first — the review reads them first.',
        '     - costs a day',
        '     - needs a second review',
        '2. **Name.** Keep the name? {#keep-name}',
        '   - A) Keep — nothing changes.',
        '   - B) Rename — every link moves.',
      ].join('\n'),
    );

    expect(questions.map((question) => question.slug)).toEqual(['fix-order', 'keep-name']);
    expect(questions[0]!.context).toBe('The plan has three steps:\n1. move the parser;\n2. draw the card;\n   - desktop first\n   - then the phone\n3. update the docs.');
    expect(questions[0]!.options.map((option) => option.description)).toEqual(['docs last.', 'the review reads them first.\n- costs a day\n- needs a second review']);
    expect(questions[1]!.options.map((option) => option.label)).toEqual(['Keep', 'Rename']);
    // Not indented to its question's text, or ending in a slug, a numbered line is a question of its own, as before.
    expect(parseQuestions('1. Which? {#which-one}\n1. Other? {#other-one}\n   - A) One\n   - B) Two').map((question) => question.slug)).toEqual(['other-one']);
    expect(parseQuestions('1. Intro\n  2. Which port? {#port-choice}\n   - A) One\n   - B) Two').map((question) => [question.number, question.text, question.context])).toEqual([[2, 'Which port?', '']]);
    expect(parseQuestions('1. Intro\n   2. Which port? {#port-choice}\n   - A) One\n   - B) Two').map((question) => [question.number, question.slug, question.context])).toEqual([[2, 'port-choice', '']]);
    // A numbered list under an option stays its description.
    expect(parseQuestions('1. Which? {#which-one}\n   - A) One — two steps:\n     1. build\n     2. ship\n   - B) Two')[0]!.options[0]!.description).toBe('two steps:\n1. build\n2. ship');
    // Two trailing spaces still break a line, and a blank line under an option's own line starts a new paragraph.
    expect(parseQuestions('1. Which? {#which-one}\n   First line  \n   second line\n   - A) Go — first paragraph\n\n     second paragraph\n   - B) Wait')[0]).toMatchObject({
      context: 'First line  \nsecond line',
      options: [{ description: 'first paragraph\n\nsecond paragraph' }, { description: '' }],
    });
    expect(parseQuestions('1. Which? {#which-one}\n   - A) Go — first line  \n     second line\n   - B) Wait — alone  ')[0]!.options.map((option) => option.description)).toEqual(['first line  \nsecond line', 'alone']);
    // A request for several options split over the context's lines still counts.
    expect(parseQuestions('1. Which checks? {#which-checks}\n   Select all that\n   apply.\n   - A) Lint\n   - B) Tests')[0]!.multi).toBe(true);
  });

  it('reads a lone question with lettered options and no number when its line ends in its slug, but not across code', () => {
    const questions = parseQuestions('Which one should I keep? {#keep-one}\n\n- A) The first\n- B) The second');

    expect(questions).toMatchObject([{ number: null, slug: 'keep-one', text: 'Which one should I keep?' }]);
    expect(questionLines('Intro\n\nWhich one should I keep? {#keep-one}\n- A) The first\n- B) The second')).toEqual({ first: 2, last: 4 });
    // Options with no slugged line above them, or none at all, are text.
    expect(parseQuestions('Which one should I keep?\n\n- A) The first\n- B) The second')).toEqual([]);
    expect(parseQuestions('- A) The first\n- B) The second')).toEqual([]);
    // A withdraw line is no part of a question: one between a question and its options leaves them together and stays out of its context.
    expect(parseQuestions('1. Which port? {#port}\n   - A) 1\n   - B) 2\n2. Which name? {#name}\n   [withdraw: {#old-one}]\n[withdraw: other-one]\n   - A) x\n   - B) y').map((question) => [question.slug, question.context, question.options.length])).toEqual([['port', '', 2], ['name', '', 2]]);
    // An option line ending in a slug asks no run after it.
    expect(parseQuestions('- A) Documented anchor {#anchor}\n\n- A) Basic\n- B) Pro')).toEqual([]);
    // A slugged line before a code block asks nothing after it.
    expect(parseQuestions('## Which one? {#keep-one}\n\n```\nexample\n```\n- A) The first\n- B) The second')).toEqual([]);
  });

  it('marks a question that says it takes several options, in its text or its context', () => {
    expect(parseQuestions('1. Which checks should run? Pick any that apply. {#checks}\n   - A) Lint\n   - B) Tests')[0]?.multi).toBe(true);
    expect(parseQuestions('1. Which checks should run? {#checks}\n   Choose one or more.\n   - A) Lint\n   - B) Tests')[0]?.multi).toBe(true);
    expect(parseQuestions(ASKED)[0]?.multi).toBe(false);
  });

  it('finds no question in lists, prose, code or shapes whose answers could not be told apart', () => {
    expect(parseQuestions('1. Build\n2. Test\n3. Ship')).toEqual([]);
    expect(parseQuestions('1. Which? {#which-one}\n   - A) Only one')).toEqual([]);
    expect(parseQuestions('1. Which? {#which-one}\n   - B) One\n   - C) Two')).toEqual([]);
    expect(parseQuestions('1. Which? {#which-one}\n   - A) One\n   - C) Two')).toEqual([]);
    expect(parseQuestions('1. Which? {#which-one}\n   - A) One\n   - B) Two\n   - D) Four')).toEqual([]);
    expect(parseQuestions('Asked J. Smith and\nK. Jones about it.')).toEqual([]);
    expect(parseQuestions('```\n1. Which? {#which-one}\n   - A) One\n   - B) Two\n```')).toEqual([]);
    expect(parseQuestions('1. Which?\nI think so. {#think-so}\n- A) One\n- B) Two').map((question) => question.number)).toEqual([null]);
    expect(parseQuestions('1. One? {#one-q}\n   - A) x\n   - B) y\n1. Again? {#again-q}\n   - A) x\n   - B) y')).toEqual([]);
    expect(parseQuestions('1. One? {#one-q}\n   - A) x\n   - B) y\n\nAlso: {#also-q}\n\n- A) p\n- B) q')).toEqual([]);
    expect(parseQuestions('- A) p\n- B) q')).toEqual([]);
  });

  it('parses more than four questions and options past D, which the rules ask against, without dropping any', () => {
    const many = parseQuestions(SIX_QUESTIONS);

    expect(many).toHaveLength(6);
    expect(many[0]!.options.map((option) => option.letter)).toEqual(['A', 'B', 'C', 'D', 'E']);
  });
});

describe('withdraw lines and the markup the views hide', () => {
  it('reads the slugs, all, and a reason inside or after the brackets, outside code', () => {
    expect(withdrawals('Done.\n[withdraw: source-registered, design-first]\n[withdraw: phone-layout — your message settled it]\n[withdraw: all] -- starting over\n```\n[withdraw: in-code]\n```\nSay [withdraw: inline] mid-line.')).toEqual([
      { slugs: ['source-registered', 'design-first'], reason: null },
      { slugs: ['phone-layout'], reason: 'your message settled it' },
      { slugs: 'all', reason: 'starting over' },
    ]);
  });

});

describe('the answer message the server writes (design § 4)', () => {
  const [first, second, third] = parseQuestions(NEW);

  it('writes one line per answered question with its slug, its text, and the label alone', () => {
    expect(answerMessage([{ question: first!, letters: ['A'], other: '' }, { question: second!, letters: [], other: '' }, { question: third!, letters: [], other: ' only for the list,\n  not the  sheet ' }])).toBe(
      '[answers]\n- source-registered: Register a source as soon as you save it, or only after its connection check passes? → A) Register on save\n- design-first: Mock up the phone layout before I build it? → Comment: only for the list, not the sheet',
    );
  });

  it('joins several picks with "; ", puts the comment last, writes a dismissal, and is empty with nothing answered', () => {
    const multi = parseQuestions('1. Where? Pick any that apply. {#where-shown}\n   - A) Web page\n   - B) Dock\n   - C) VS Code view')[0]!;

    expect(answerMessage([{ question: multi, letters: ['C', 'A'], other: 'and the phone' }])).toBe('[answers]\n- where-shown: Where? Pick any that apply. → A) Web page; C) VS Code view; Comment: and the phone');
    expect(answerMessage([{ question: first!, letters: ['B'], other: ' only for new sources ' }])).toBe('[answers]\n- source-registered: Register a source as soon as you save it, or only after its connection check passes? → B) Register after the connection check; Comment: only for new sources');
    expect(answerMessage([{ question: first!, letters: [], other: '', dismissed: true }])).toBe('[answers]\n- source-registered: Register a source as soon as you save it, or only after its connection check passes? → No answer (dismissed)');
    expect(answerMessage([{ question: first!, letters: [], other: '   ' }])).toBe('');
  });
});

describe('resolving a message against the open questions (design § 4)', () => {
  const questions = parseQuestions(NEW);
  const open = questions.map((question) => ({ replyId: 'r1', question }));

  it('reads [answers] lines by slug, an arrow in the comment included, and a dismissal', () => {
    const text = '[voice] [answers]\n- source-registered: Register a source as soon as you save it, or only after its connection check passes? → B) Register after the connection check\n- design-first: Mock up the phone layout before I build it? → Comment: only → the list; not the sheet\n- phone-layout: How should the source list look on a phone? → No answer (dismissed)\n- unknown-slug: Gone? → A) x';

    expect(resolveAnswers(text, open)).toEqual([
      { replyId: 'r1', slug: 'source-registered', letters: ['B'], other: '' },
      { replyId: 'r1', slug: 'design-first', letters: [], other: 'only → the list; not the sheet' },
      { replyId: 'r1', slug: 'phone-layout', letters: [], other: '', dismissed: true },
    ]);
  });

  it('reads a pick with a comment, and a comment alone in [answers]', () => {
    const text = '[answers]\n- source-registered: Register a source as soon as you save it, or only after its connection check passes? → B) Register after the connection check; Comment: only for new ones\n- design-first: Mock up the phone layout before I build it? → Comment: list only\n- phone-layout: How should the source list look on a phone? → A) x';

    expect(resolveAnswers(text, open)).toEqual([
      { replyId: 'r1', slug: 'source-registered', letters: ['B'], other: 'only for new ones' },
      { replyId: 'r1', slug: 'design-first', letters: [], other: 'list only' },
      { replyId: 'r1', slug: 'phone-layout', letters: ['A'], other: '' },
    ]);
    expect(resolveAnswers('comment: list only', open, { replyId: 'r1', slug: 'design-first' })).toEqual([{ replyId: 'r1', slug: 'design-first', letters: [], other: 'list only' }]);
  });

  it('reads "slug B", "slug: B", several on one line, and "slug other: …"', () => {
    expect(resolveAnswers('source-registered B, phone-layout: a', open)).toEqual([
      { replyId: 'r1', slug: 'source-registered', letters: ['B'], other: '' },
      { replyId: 'r1', slug: 'phone-layout', letters: ['A'], other: '' },
    ]);
    expect(resolveAnswers('design-first comment: only the list', open)).toEqual([{ replyId: 'r1', slug: 'design-first', letters: [], other: 'only the list' }]);
    // A lower-case letter in running text is not a pick.
    expect(resolveAnswers('phone-layout a lot better now', open)).toEqual([]);
  });

  it('answers the current question with a lone letter or "comment: …", and the only open question without one', () => {
    expect(resolveAnswers('b.', open, { replyId: 'r1', slug: 'phone-layout' })).toEqual([{ replyId: 'r1', slug: 'phone-layout', letters: ['B'], other: '' }]);
    expect(resolveAnswers('[voice] Bee', open, { replyId: 'r1', slug: 'design-first' })).toEqual([{ replyId: 'r1', slug: 'design-first', letters: ['B'], other: '' }]);
    expect(resolveAnswers('Comment: mock the list only', open, { replyId: 'r1', slug: 'design-first' })).toEqual([{ replyId: 'r1', slug: 'design-first', letters: [], other: 'mock the list only' }]);
    expect(resolveAnswers('B', open.slice(1, 2))).toEqual([{ replyId: 'r1', slug: 'phone-layout', letters: ['B'], other: '' }]);
    // With several open and no current question, a lone letter answers nothing.
    expect(resolveAnswers('B', open)).toEqual([]);
    // A letter the question does not offer.
    expect(resolveAnswers('C', open, { replyId: 'r1', slug: 'phone-layout' })).toEqual([]);
  });

  it('takes several letters for one unnumbered question on the newest card', () => {
    const asked = parseQuestions('Which checks? Select all that apply. {#checks}\n- A) Build\n- B) Unit tests\n- C) Browser checks')[0]!;

    expect(resolveAnswers('A and C', [...open, { replyId: 'r2', question: asked }])).toEqual([
      { replyId: 'r2', slug: asked.slug, letters: ['A', 'C'], other: '' },
    ]);
  });

  it('reads numbered picks against the newest card only and leaves unrelated text alone', () => {
    const older = parseQuestions(ASKED).map((question) => ({ replyId: 'r0', question }));

    expect(resolveAnswers('1A, 3B', [...older, ...open])).toEqual([
      { replyId: 'r1', slug: 'source-registered', letters: ['A'], other: '' },
      { replyId: 'r1', slug: 'design-first', letters: ['B'], other: '' },
    ]);
    expect(resolveAnswers('Hold off on the voice check idea, it is flaky.', open)).toEqual([]);
    expect(resolveAnswers('anything', [])).toEqual([]);
  });
});

const reply = (id: string, opening: string, patch: Partial<Extract<LedgerItem, { type: 'reply' }>> = {}): LedgerItem => ({ type: 'reply', id, kind: 'reply', opening, withdrawn: false, at: 10, ...patch });
const message = (id: string, text: string, patch: Partial<Extract<LedgerItem, { type: 'message' }>> = {}): LedgerItem => ({ type: 'message', id, text, withdrawn: false, delivery: 'sent', at: 20, ...patch });
const stored = (replyId: string, slug: string, letters: string[], other = '', extra: Partial<StoredAnswer> = {}): StoredAnswer => ({ replyId, slug, letters, other, via: 'card', ...extra });
const states = (ledger: QuestionLedger): Record<string, string> => Object.fromEntries([...ledger.questions.values()].map((one) => [one.key, one.state]));

describe('question card steps', () => {
  it('counts a letter or a comment as an answer and ignores a blank draft', () => {
    expect(picked(undefined)).toBe(false);
    expect(picked({ letters: [], other: null })).toBe(false);
    expect(picked({ letters: [], other: ' \t' })).toBe(false);
    expect(picked({ letters: ['B'], other: null })).toBe(true);
    expect(picked({ letters: [], other: 'After the check.' })).toBe(true);
    expect(picked({ letters: ['B'], other: 'After the check.' })).toBe(true);
  });

  it('shows the first four open questions in reply order, advancing past settled questions', () => {
    const ledger = questionLedger([reply('r1', SIX_QUESTIONS), message('m1', 'question-2 B')]);
    const card = ledger.cards.get('reply:r1')!;

    expect(cardSteps(card).map(one => one.question.slug)).toEqual(['question-1', 'question-3', 'question-4', 'question-5']);
    expect(currentStep(card, { step: 'question-6', picks: {} })?.question.slug).toBe('question-1');
  });

  it('keeps the selected open step, then falls back to the first unpicked step or the first open step', () => {
    const asked = reply('r1', NEW);
    const card = questionLedger([asked, message('m1', 'source-registered B')]).cards.get('reply:r1')!;
    const pick = { letters: [], other: 'Use a grid.' };
    const picks = { 'phone-layout': pick };

    expect(currentStep(card, undefined)?.question.slug).toBe('phone-layout');
    expect(currentStep(card, { step: 'phone-layout', picks })?.question.slug).toBe('phone-layout');
    expect(currentStep(card, { step: 'source-registered', picks })?.question.slug).toBe('design-first');
    expect(currentStep(card, { step: null, picks: { ...picks, 'design-first': pick } })?.question.slug).toBe('phone-layout');

    const closed = questionLedger([asked, reply('r2', '[withdraw: all]')]).cards.get('reply:r1')!;
    expect(currentStep(closed, undefined)).toBeNull();
  });
});

describe('the question ledger (design § 5.2)', () => {
  it('keeps questions open across a message that answers nothing', () => {
    const ledger = questionLedger([reply('r1', NEW), message('m1', 'Hold off on the voice check idea.', { answers: [] })]);

    expect(ledger.open).toEqual(['reply:r1#source-registered', 'reply:r1#phone-layout', 'reply:r1#design-first']);
    expect(ledger.answers.size).toBe(0);
  });

  it('answers by the links stored on the message, which win over its text, and shows Sending while it is open', () => {
    const ledger = questionLedger([reply('r1', NEW), message('m1', 'source-registered A', { delivery: 'open', answers: [stored('r1', 'phone-layout', ['B'])] })]);

    expect(states(ledger)).toEqual({ 'reply:r1#source-registered': 'open', 'reply:r1#phone-layout': 'answered', 'reply:r1#design-first': 'open' });
    expect(ledger.questions.get('reply:r1#phone-layout')!.answer).toEqual({ messageId: 'm1', letters: ['B'], other: '', via: 'card', sending: true });
    expect(ledger.answers.get('m1')!.map((one) => one.key)).toEqual(['reply:r1#phone-layout']);
  });

  it('leaves the questions of an answer the transcript does not show open, to answer again on the card, until a line confirms it', () => {
    const answer = (delivery: 'unconfirmed' | 'sent') => questionLedger([reply('r1', NEW), message('m1', '[answers]', { delivery, answers: [stored('r1', 'phone-layout', ['B'])] })]);

    expect(states(answer('unconfirmed'))['reply:r1#phone-layout']).toBe('open');
    expect(states(answer('sent'))['reply:r1#phone-layout']).toBe('answered');
  });

  it('resolves a message stored without links by its text, and ignores one not sent', () => {
    const ledger = questionLedger([reply('r1', NEW), message('m0', 'design-first B', { delivery: 'not-sent' }), message('m1', 'source-registered B, design-first A')]);

    expect(states(ledger)).toEqual({ 'reply:r1#source-registered': 'answered', 'reply:r1#phone-layout': 'open', 'reply:r1#design-first': 'answered' });
    expect(ledger.questions.get('reply:r1#design-first')!.answer).toMatchObject({ messageId: 'm1', letters: ['A'], via: 'typed' });
  });

  it('withdraws by a withdraw line with its reason, by all, and asks nothing in an aside, a note or a withdrawn reply', () => {
    const one = questionLedger([reply('r1', NEW), reply('r2', 'Settled.\n[withdraw: source-registered — your message settled it]')]);

    expect(states(one)['reply:r1#source-registered']).toBe('withdrawn');
    expect(one.questions.get('reply:r1#source-registered')!.reason).toBe('your message settled it');
    expect(one.open).toHaveLength(2);
    expect(questionLedger([reply('r1', NEW), reply('r2', '[withdraw: all]')]).open).toEqual([]);
    expect(questionLedger([reply('r1', NEW, { kind: 'aside' }), reply('r2', NEW, { kind: 'note' }), reply('r3', NEW, { withdrawn: true })]).cards.size).toBe(0);
  });

  it('replaces an open question asked again by slug, and opens a new one for a slug reused after an answer', () => {
    const again = '1. **Design first?** Mock up only the list, or the list and the edit sheet? {#design-first}\n   - A) Only the list\n   - B) List and edit sheet';
    const ledger = questionLedger([reply('r1', NEW), reply('r2', again)]);

    expect(states(ledger)['reply:r1#design-first']).toBe('replaced');
    expect(ledger.questions.get('reply:r1#design-first')!.replacedBy).toBe('reply:r2#design-first');
    expect(ledger.open).toContain('reply:r2#design-first');

    const reused = questionLedger([reply('r1', NEW), message('m1', 'x', { answers: [stored('r1', 'design-first', ['A'])] }), reply('r2', again)]);

    expect(states(reused)['reply:r1#design-first']).toBe('answered');
    expect(states(reused)['reply:r2#design-first']).toBe('open');
  });

  it('dismisses the questions the operator dismissed, and records a dismissal an answer message reports', () => {
    expect(states(questionLedger([reply('r1', NEW)], { dismissed: ['reply:r1#phone-layout'] }))['reply:r1#phone-layout']).toBe('dismissed');

    const told = questionLedger([reply('r1', NEW), message('m1', '[answers]', { answers: [stored('r1', 'source-registered', ['A']), stored('r1', 'phone-layout', [], '', { dismissed: true })] })]);

    expect(states(told)['reply:r1#phone-layout']).toBe('dismissed');
    expect(told.questions.get('reply:r1#phone-layout')!.answer?.messageId).toBe('m1');
  });

  it('keeps a dismissal made before a later reply asks the slug again', () => {
    const again = '1. **Design first?** Only the list? {#design-first}\n   - A) Yes\n   - B) No';
    const ledger = questionLedger([reply('r1', NEW, { at: 10 }), reply('r2', again, { at: 30 })], { dismissed: [{ key: 'reply:r1#design-first', at: 20 }] });

    expect(states(ledger)['reply:r1#design-first']).toBe('dismissed');
    expect(states(ledger)['reply:r2#design-first']).toBe('open');

    // Placed after the item that was newest when it was made, whatever the times say.
    const same = questionLedger([reply('r1', NEW, { at: 10 }), reply('r2', again, { at: 10 })], { dismissed: [{ key: 'reply:r1#design-first', at: 10, after: 'r1' }] });

    expect(states(same)['reply:r1#design-first']).toBe('dismissed');
    expect(states(same)['reply:r2#design-first']).toBe('open');
  });

  it('lists the cards in conversation order', () => {
    const ledger = questionLedger([reply('r1', NEW), reply('r2', ASKED)]);

    expect([...ledger.cards.keys()]).toEqual(['reply:r1', 'reply:r2']);
  });
});

describe('questions carried past retention', () => {
  // Each item at its index, so a dismissal placed after an item and the carried questions line up with the whole conversation.
  const items: LedgerItem[] = [
    reply('r1', NEW),
    message('m1', '[answers]', { answers: [stored('r1', 'source-registered', ['A'])] }),
    reply('r2', 'Settled.\n[withdraw: phone-layout — not needed]'),
    reply('r3', '1. Design first, really? {#design-first}\n   - A) Yes\n   - B) No\n2. Which port? {#port-choice}\n   - A) 1\n   - B) 2'),
    message('m2', 'port-choice B'),
    reply('r4', '1. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove'),
    message('m3', 'keep-route A', { delivery: 'not-sent' }),
    reply('r5', '1. Keep the old route? {#keep-route}\n   - A) Keep\n   - B) Remove'),
    reply('r6', '1. Which color? {#color-choice}\n   - A) Red\n   - B) Blue'),
    message('m4', '[answers]', { answers: [stored('r6', 'color-choice', ['B'])] }),
    message('m5', 'Unrelated.'),
    reply('r8', '1. Which color now? {#color-choice}\n   - A) Red\n   - B) Blue'),
    reply('r9', '1. Ship it? {#ship-it}\n   - A) Yes\n   - B) No'),
    reply('r10', '1. Pick one? {#pick-one}\n   - A) x\n   - B) y'),
    message('m6', 'Unrelated.'),
    reply('r11', '1. Pick one, really? {#pick-one}\n   - A) x\n   - B) y'),
  ].map((item, index) => ({ ...item, at: index }));
  // The operator dismissed r3's design-first after m2, and r10's pick-one by its time alone, and has told the session of neither.
  const dismissed = [
    { key: 'reply:r3#design-first', at: 4, after: 'm2' },
    { key: 'reply:r10#pick-one', at: 13.5, after: null },
  ];
  const untold = new Set(['reply:r3#design-first', 'reply:r10#pick-one']);
  const whole = questionLedger(items, { dismissed });

  it('leaves the same open questions and states, wherever retention cut the conversation, as the whole conversation does', () => {
    expect(whole.open).toEqual(['reply:r5#keep-route', 'reply:r8#color-choice', 'reply:r9#ship-it', 'reply:r11#pick-one']);
    expect(states(whole)).toMatchObject({ 'reply:r3#design-first': 'dismissed', 'reply:r4#keep-route': 'replaced', 'reply:r6#color-choice': 'answered', 'reply:r3#port-choice': 'answered', 'reply:r10#pick-one': 'dismissed' });

    for (let cut = 0; cut <= items.length; cut++) {
      // Retention deletes the oldest items a few at a time, each batch folded into what the batch before carried.
      let carried: ReturnType<typeof carriedQuestions> = [];

      for (let at = 0; at < cut; at += 2) {
        const kept = new Set(items.slice(Math.min(at + 2, cut)).map((item) => item.id));

        carried = carriedQuestions(items.slice(at, Math.min(at + 2, cut)), { dismissed, carried, untold, later: (id) => kept.has(id) });
      }

      const after = questionLedger(items.slice(cut), { dismissed, carried });

      expect({ cut, open: after.open }).toEqual({ cut, open: whole.open });

      for (const key of ['reply:r3#design-first', 'reply:r5#keep-route', 'reply:r8#color-choice', 'reply:r9#ship-it', 'reply:r10#pick-one', 'reply:r11#pick-one']) {
        // A question whose reply was deleted is still known while it is unresolved; a settled one goes with its reply.
        const kept = whole.questions.get(key)!.state === 'open' || untold.has(key) || items.slice(cut).some((item) => key.startsWith(`reply:${item.id}#`));

        expect({ cut, key, state: after.questions.get(key)?.state }).toEqual({ cut, key, state: kept ? whole.questions.get(key)!.state : undefined });
      }
    }
  });

  it('places a dismissal by its time against the items as they come, whatever their times, as the whole conversation does', () => {
    // r2 asks r1's question again with an earlier time than r1; the dismissal by time falls between them, so it comes after r2 is read.
    const odd: LedgerItem[] = [reply('r1', '1. Pick? {#pick-one}\n   - A) x\n   - B) y', { at: 10 }), reply('r2', '1. Pick, really? {#pick-one}\n   - A) x\n   - B) y', { at: 1 }), message('m1', 'Later.', { at: 20 })];
    const late = [{ key: 'reply:r1#pick-one', at: 5, after: null }];
    const full = questionLedger(odd, { dismissed: late });

    expect(full.open).toEqual(['reply:r2#pick-one']);
    // r2 replaced r1's question before the dismissal applied, so it dismissed nothing.
    expect(full.questions.get('reply:r1#pick-one')).toMatchObject({ state: 'replaced', replacedBy: 'reply:r2#pick-one' });

    for (let cut = 1; cut <= odd.length; cut++) {
      let carried: ReturnType<typeof carriedQuestions> = [];

      for (let at = 0; at < cut; at++) {
        const kept = new Set(odd.slice(at + 1).map((item) => item.id));

        carried = carriedQuestions(odd.slice(at, at + 1), { dismissed: late, carried, untold: new Set(['reply:r1#pick-one']), later: (id) => kept.has(id) });
      }

      expect({ cut, open: questionLedger(odd.slice(cut), { dismissed: late, carried }).open }).toEqual({ cut, open: full.open });
    }
  });

  it('carries only what is unresolved: open, or dismissed and not told yet', () => {
    const carried = carriedQuestions(items.slice(0, 9), { dismissed, untold });

    expect(carried.map((one) => [one.key, one.state])).toEqual([
      ['reply:r3#design-first', 'dismissed'],
      ['reply:r5#keep-route', 'open'],
      ['reply:r6#color-choice', 'open'],
    ]);
    // Once the session is told of the dismissal, it is not carried again.
    expect(carriedQuestions(items.slice(0, 9), { dismissed }).map((one) => one.key)).not.toContain('reply:r3#design-first');
    // A carried question can be answered by a stored link, and leaves the carry once its answer is deleted too.
    const answered = questionLedger([message('m9', '[answers]', { answers: [stored('r5', 'keep-route', ['B'])], at: 30 })], { carried });

    expect(answered.questions.get('reply:r5#keep-route')).toMatchObject({ state: 'answered', answer: { messageId: 'm9', letters: ['B'] } });
    expect(carriedQuestions([message('m9', '[answers]', { answers: [stored('r5', 'keep-route', ['B'])], at: 30 })], { carried }).map((one) => one.key)).toEqual(['reply:r6#color-choice']);
  });
});

describe('the questions the server sends its pages', () => {
  const two = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';
  const one = '1. Which color? {#color-choice}\n   - A) Red\n   - B) Blue';
  const gone = (state: 'open' | 'answered', sending = false) =>
    parseQuestions('1. Which size? {#size-choice}\n   - A) Small\n   - B) Large').map((question) => ({ key: `reply:r0#${question.slug}`, card: 'reply:r0', replyId: 'r0', question, state, answer: state === 'open' ? null : { messageId: 'm0', letters: ['A'], other: '', via: 'card' as const, sending }, reason: null, replacedBy: null }));

  it('sends every card with its questions as they stand, the open count, the oldest open card and what each message answered', () => {
    const items = [reply('r1', two), message('m1', '[answers]', { answers: [stored('r1', 'keep-route', ['B']), stored('r1', 'port-choice', ['A'])] }), reply('r2', one, { at: 30 }), message('m2', 'Later.', { at: 40 })];
    const view = questionsProjection(questionLedger(items), []);

    expect(view.cards.map((card) => [card.key, card.questions.map((question) => [question.question.slug, question.state])])).toEqual([
      ['reply:r1', [['port-choice', 'answered'], ['keep-route', 'answered']]],
      ['reply:r2', [['color-choice', 'open']]],
    ]);
    expect(view).toMatchObject({ open: 1, oldest: 'reply:r2', carried: [] });
    // In the order the message gave them; a message that answers nothing is left out.
    expect(view.answers).toEqual({ m1: ['reply:r1#keep-route', 'reply:r1#port-choice'] });
    expect(questionsProjection(questionLedger([reply('r1', 'No questions.')]), [])).toEqual({ open: 0, oldest: null, cards: [], carried: [], answers: {} });
  });

  it('names a card carried past retention while a question of it is open or its answer is still being sent, first among the cards', () => {
    const items = [reply('r2', one, { at: 30 })];
    const carried = (questions: ReturnType<typeof gone>) => questionsProjection(questionLedger(items, { carried: questions }), questions);

    expect(carried(gone('open'))).toMatchObject({ carried: ['reply:r0'], oldest: 'reply:r0', open: 2 });
    expect(carried(gone('open')).cards.map((card) => card.key)).toEqual(['reply:r0', 'reply:r2']);
    expect(carried(gone('answered', true)).carried).toEqual(['reply:r0']);
    expect(carried(gone('answered')).carried).toEqual([]);
  });
});

describe('where the questions are', () => {
  const asked = 'Two things before I go on.\n\n1. Which port? {#port}\n   - A) 8765\n   - B) 8799\n2. Which checks? {#checks}\n   - A) Unit\n   - B) Live\n     and the smoke run';

  it('finds the lines from the first question to the last option or its continuation, and the line a lone run asks', () => {
    expect(questionLines(asked)).toEqual({ first: 2, last: 8 });
    expect(questionLines('Intro\n\nPick one: {#pick-one}\n- A) x\n- B) y\n\nThen more.')).toEqual({ first: 2, last: 4 });
    expect(questionLines('Intro\n\nPick one:\n- A) x\n- B) y\n\nThen more.')).toBeNull();
    expect(questionLines('No questions.')).toBeNull();
  });

});

describe('slugs and labels written loosely', () => {
  it('leaves a backticked slug before a dash or colon out of the question, and takes the {#slug} the line ends with as the id', () => {
    const dash = parseQuestions("Should it count?\n\n`row-actions-terminal` — The dock's row menu has two items. Its Console tab covers them. {#row-actions-terminal}\n- A) Count it\n- B) Add both")[0]!;
    const colon = parseQuestions('1. **`port-choice`:** Which port? {#port-choice}\n   - A) 8765\n   - B) 8799')[0]!;

    expect(dash).toMatchObject({ slug: 'row-actions-terminal', text: "The dock's row menu has two items. Its Console tab covers them." });
    expect(colon).toMatchObject({ slug: 'port-choice', text: 'Which port?' });
    expect(parseQuestions('1. `use-the-new-api` — **API choice.** Switch to it now? {#new-api}\n   - A) Yes\n   - B) No')[0]).toMatchObject({ slug: 'new-api', topic: 'API choice', text: 'Switch to it now?' });
    // A backticked lead alone is no slug.
    expect(parseQuestions('1. `use-the-new-api` — Switch to it now?\n   - A) Yes\n   - B) No')).toEqual([]);
  });

  it('keeps a backticked lead that is not a slug as question text, and a {#slug} the line ends with as the id', () => {
    expect(parseQuestions('1. `npm ci` — run it now? {#run-ci}\n   - A) Yes, now\n   - B) Later')[0]).toMatchObject({ slug: 'run-ci', text: '`npm ci` — run it now?' });
    expect(parseQuestions('1. `old-name` — rename it? {#rename-choice}\n   - A) Rename\n   - B) Keep')[0]).toMatchObject({ slug: 'rename-choice', text: 'rename it?' });
  });

  it('reads "(recommended): " as the end of an option\'s label and the start of its description', () => {
    const [option] = parseQuestions('1. Which? {#which-one}\n   - A) Start right away; remember the choice (recommended): what you type is answered at once\n   - B) Ask first')[0]!.options;

    expect(option).toMatchObject({ label: 'Start right away; remember the choice', description: 'what you type is answered at once', recommended: true });
    expect(parseQuestions('1. Which? {#which-one}\n   - A) **Start now (recommended):** begin today\n   - B) Later')[0]!.options[0]).toMatchObject({ label: 'Start now', description: 'begin today', recommended: true });
  });
});

describe('several options (rules.ts, "Select all that apply.")', () => {
  it('takes several options when the question asks for them, by the rules\' phrase or the older ones, and one otherwise', () => {
    const [asked, older, single] = parseQuestions(
      '1. Which pages need the header? Select all that apply. {#header-pages}\n   - A) List\n   - B) Settings\n2. Where? {#where-shown}\n   Pick one or more.\n   - A) Web\n   - B) Dock\n3. Which port? {#port-choice}\n   - A) 8765\n   - B) 8799',
    );

    expect([asked!.multi, older!.multi, single!.multi]).toEqual([true, true, false]);
    expect(asked!.text).toBe('Which pages need the header? Select all that apply.');
  });

});

describe("answering a card's skipped questions later", () => {
  const asked = '1. Which port? {#port-choice}\n   - A) 1\n   - B) 2\n2. Keep the route? {#keep-route}\n   - A) Keep\n   - B) Remove';
  const ask = (id: string, opening: string, at: number): LedgerItem => ({ type: 'reply', id, kind: 'reply', opening, withdrawn: false, at });
  const send = (id: string, at: number, delivery: 'open' | 'sent' | 'not-sent' | 'unconfirmed', given: Array<[string, string | null]>): LedgerItem => ({ type: 'message', id, text: '[answers]', withdrawn: false, delivery, at, answers: given.map(([slug, letter]) => ({ replyId: 'r1', slug, letters: letter === null ? [] : [letter], other: '', via: 'card' as const, ...(letter === null ? { dismissed: true } : {}) })) });
  const skipped = [ask('r1', asked, 1), send('m1', 2, 'sent', [['port-choice', null], ['keep-route', null]])];
  const draft = { step: null, picks: { 'port-choice': { letters: ['B'], other: null } }, reopened: true };
  const card = (items: LedgerItem[]) => questionLedger(items).cards.get('reply:r1')!;
  const steps = (items: LedgerItem[], given: CardDraft | null = draft) => cardSteps(card(items), given ?? undefined).map((one) => one.question.slug);

  it('asks them again only while the draft opens them, and counts none as open', () => {
    expect(steps(skipped)).toEqual(['port-choice', 'keep-route']);
    expect(steps(skipped, null)).toEqual([]);
    expect(steps(skipped, { ...draft, reopened: false })).toEqual([]);
    expect(questionLedger(skipped).open).toEqual([]);
    // One still open is all the card asks.
    expect(steps([skipped[0]!, send('m1', 2, 'sent', [['port-choice', null]])])).toEqual(['keep-route']);
  });

  it('answers a skipped question, folding the card while the message is on its way and after, and asks again when it is not sent', () => {
    for (const delivery of ['open', 'sent'] as const) {
      const items = [...skipped, send('m2', 3, delivery, [['port-choice', 'B']])];

      expect(card(items).questions.map((one) => [one.state, one.answer?.messageId])).toEqual([['answered', 'm2'], ['dismissed', 'm1']]);
      expect(steps(items)).toEqual([]);
      expect(skippedSteps(card(items)).map((one) => one.question.slug)).toEqual(delivery === 'open' ? [] : ['keep-route']);
    }

    for (const delivery of ['not-sent', 'unconfirmed'] as const) {
      expect(steps([...skipped, send('m2', 3, delivery, [['port-choice', 'B']])])).toEqual(['port-choice', 'keep-route']);
    }
  });

  it('keeps a skipped question the session withdraws or asks again skipped, with no later answer', () => {
    const items = [...skipped, ask('r2', '1. Which port now? {#port-choice}\n   - A) 1\n   - B) 2', 3)];

    expect(card(items).questions.map((one) => [one.state, one.superseded])).toEqual([['dismissed', true], ['dismissed', undefined]]);
    expect(steps(items)).toEqual(['keep-route']);
    expect(steps([...skipped, ask('r2', 'Settled.\n[withdraw: all]', 3)])).toEqual([]);
    // The skip placed after the withdrawal, as the transcript can place it, leaves the question withdrawn.
    expect(card([skipped[0]!, ask('r2', 'Settled.\n[withdraw: all]', 2), send('m1', 3, 'sent', [['port-choice', null]])]).questions.map((one) => one.state)).toEqual(['withdrawn', 'withdrawn']);
  });
});

describe('the [questions] tag', () => {
  const slugs = (markdown: string) => parseQuestions(markdown).map((question) => question.slug);
  const ask = (slug: string) => `1. Which? {#${slug}}\n   - A) One\n   - B) Two`;

  it('asks only what its block holds, and reads a reply without the tag as before', () => {
    expect(slugs(`An example:\n\n${ask('example')}\n\n[questions]\n${ask('real-one')}\n[/questions]\n\n${ask('later')}`)).toEqual(['real-one']);
    expect(slugs(ask('untagged'))).toEqual(['untagged']);
    // A tag in code is text, and a block left open runs to the end.
    expect(slugs(`\`\`\`\n[questions]\n\`\`\`\n${ask('untagged')}`)).toEqual(['untagged']);
    expect(slugs(`[questions]\n${ask('left-open')}`)).toEqual(['left-open']);
  });

  it('holds what a block holds and a last line that starts the tag, and keeps the text outside', () => {
    const whole = `Intro.\n\n[questions]\n${ask('real-one')}\n[/questions]\n\nAfter.`;

    expect(withoutTagged(whole)).toBe('Intro.\n\n[questions]\n[/questions]\n\nAfter.');
    expect(withoutTagged('Intro.\n[ques')).toBe('Intro.');
    expect(withoutTagged(`[questions]\n${ask('real-one')}`)).toBe('');
    expect(withoutTagged('No tag [here].')).toBe('No tag [here].');
    expect(withoutTagged('Decided.\n[withdraw: port — settled]\nGoing on.')).toBe('Decided.\nGoing on.');
  });

  it('asks nothing from a copy still being written, whose untagged example may come before its tagged question', () => {
    const whole = `An example:\n\n${ask('design-first')}\n\n[questions]\n${ask('real-one')}\n[/questions]`;
    const older = reply('r0', ask('design-first'));

    for (let end = 1; end <= whole.length; end++) {
      expect(questionLedger([older, reply('r1', withoutTagged(whole.slice(0, end)))]).open).toEqual(['reply:r0#design-first']);
    }

    expect(questionLedger([older, reply('r1', whole)]).open).toEqual(['reply:r0#design-first', 'reply:r1#real-one']);
  });
});
