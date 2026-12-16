// The fixed checks (design § 2.4, step 4): the pattern check over every text file, and GuardDog's JSON answer read into hits. Each hit gets
// an ID, which the model must account for.

/** The pattern check's hits in `text` files under `patterns` (patterns.json): one per rule and line. */
export function patternHits(text, patterns) {
  const rules = patterns.rules.map((rule) => ({ id: rule.id, test: new RegExp(rule.pattern, 'u') }));
  const hits = [];

  for (const file of text) {
    file.text.split(/\r?\n/).forEach((line, at) => {
      for (const rule of rules) if (rule.test.test(line)) hits.push({ tool: 'patterns', rule: rule.id, file: file.path, line: at + 1 });
    });
  }

  return hits;
}

const isPlain = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * GuardDog's hits from its `--output-format json` answer for the folder the archive was extracted into: each source rule's matches with their
 * `file:line`, and each metadata rule's message with no line. Throws where GuardDog reports errors or answers in a shape it was not seen to,
 * as a check that did not finish.
 */
export function guarddogHits(answer) {
  if (!isPlain(answer?.results) || !isPlain(answer.errors)) throw new Error('GuardDog gave no results.');

  const errors = Object.entries(answer.errors);

  if (errors.length > 0) throw new Error(`GuardDog did not finish: ${errors.map(([rule, message]) => `${rule}: ${message}`).join('; ')}`);

  return Object.entries(answer.results).flatMap(([rule, result]) => {
    // A rule with no match answers {} or "", a metadata rule's match a message, a source rule's matches a list.
    if ((isPlain(result) && Object.keys(result).length === 0) || result === '' || result === null) return [];
    if (typeof result === 'string') return [{ tool: 'guarddog', rule, file: null, line: null }];
    if (!Array.isArray(result)) throw new Error(`GuardDog's ${rule} answered ${JSON.stringify(result).slice(0, 200)}.`);

    return result.map((match) => {
      const at = /^(.+):(\d+)$/.exec(String(match?.location ?? ''));

      if (at === null) throw new Error(`GuardDog's ${rule} names no file and line: ${JSON.stringify(match?.location)}.`);
      return { tool: 'guarddog', rule, file: at[1], line: Number(at[2]) };
    });
  });
}

/** `hits` in file and line order, each with its ID: h1, h2 and so on. */
export function numbered(hits) {
  const key = (hit) => `${hit.file ?? ''}\u0000${String(hit.line ?? 0).padStart(9, '0')}\u0000${hit.tool}\u0000${hit.rule}`;

  return [...hits].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)).map((hit, at) => ({ id: `h${at + 1}`, ...hit }));
}
