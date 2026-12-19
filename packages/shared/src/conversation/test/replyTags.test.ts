import { describe, expect, it } from 'vitest';
import { endsInOpenTag, parseReply, folderTag, isArtifactLine, isDetailsLine, isStateLine, splitArtifacts, splitHeard, splitPrimary, splitState, splitTitle, startsArtifactLine, stripAside, isTitleLine, TITLE_MAX } from '../replyTags.js';

describe('screen tag lines', () => {
  it.each([
    ['[state]', isStateLine],
    ['[status]', isStateLine],
    ['[details]', isDetailsLine],
  ] as const)('recognizes %s alone on a line, including at the edge of code indentation', (tag, matches) => {
    expect(matches(`   ${tag.toUpperCase()}\t`)).toBe(true);
    expect(matches(`    ${tag}`)).toBe(false);
    expect(matches(`See ${tag}`)).toBe(false);
    expect(matches(`${tag} here`)).toBe(false);
    expect(matches('[aside]')).toBe(false);
  });

  it('recognizes an artifact tag alone on a line, outside code indentation, and not one after text, which may be wrapped prose', () => {
    expect(isArtifactLine('   [ARTIFACT: report.md]\t')).toBe(true);
    expect(isArtifactLine('    [artifact: report.md]')).toBe(false);
    expect(isArtifactLine('See [artifact: report.md]')).toBe(false);
    expect(isArtifactLine('[artifact: report.md] here')).toBe(false);
  });

  it('recognizes the start of a wrapped artifact before the screen contains the whole tag', () => {
    const start = '   [ARTIFACT: docs/reports/';
    expect(startsArtifactLine(start)).toBe(true);
    expect(isArtifactLine(start)).toBe(false);
    expect(startsArtifactLine(`${start}summary.md]`)).toBe(true);
    expect(startsArtifactLine('    [artifact: report.md]')).toBe(false);
    expect(startsArtifactLine('See [artifact: report.md]')).toBe(false);
    expect(startsArtifactLine('[artifacts: report.md]')).toBe(false);
  });
});

describe('reply tags', () => {
  it('reads an aside only at the very start', () => {
    expect(stripAside('[aside] Still working.')).toEqual({ aside: true, text: 'Still working.' });
    expect(stripAside('`[aside]` marks filler.')).toEqual({ aside: false, text: '`[aside]` marks filler.' });
    expect(stripAside('Use [aside] then.')).toEqual({ aside: false, text: 'Use [aside] then.' });
  });

  it('parses a reply into its kind, text and status, keeps any other bracketed word as text', () => {
    expect(parseReply('Done.\n[details]\nx')).toEqual({ kind: 'reply', opening: 'Done.\n\nx', state: null, primaryResponse: 'Done.', artifacts: [], title: null });
    expect(parseReply('[aside] Reading files.')).toEqual({ kind: 'aside', opening: 'Reading files.', state: null, primaryResponse: null, artifacts: [], title: null });
    expect(parseReply('Fixed.\n\n[status]\n## Done\n- the badge')).toEqual({ kind: 'reply', opening: 'Fixed.\n\n- the badge', state: 'Done', primaryResponse: 'Fixed.\n\n- the badge', artifacts: [], title: null });
    expect(parseReply('[state]\nAll green.')).toEqual({ kind: 'reply', opening: '', state: 'All green.', primaryResponse: null, artifacts: [], title: null });
  });

  it("drops the [rewrite] tag an earlier session's reply opens with, and keeps one anywhere else as text", () => {
    expect(parseReply('[rewrite] Both done.\n\n- a\n- b')).toEqual({ kind: 'reply', opening: 'Both done.\n\n- a\n- b', state: null, primaryResponse: 'Both done.\n\n- a\n- b', artifacts: [], title: null });
    expect(parseReply('[rewrite]\n[aside] Reading files.')).toMatchObject({ kind: 'aside', opening: 'Reading files.' });
    expect(parseReply('Use `[rewrite]` then.').opening).toBe('Use `[rewrite]` then.');
  });

  it('takes the primary response before a [details] line, and with none the whole reply', () => {
    // Everything before the [details] line is primary, everything after it details; the line itself is shown nowhere.
    expect(splitPrimary('Fixed the badge.\n\n[details]\n- one\n- two')).toEqual({ primary: 'Fixed the badge.', text: 'Fixed the badge.\n\n- one\n- two' });
    expect(parseReply('Two lines.\nStill primary.\n  [DETAILS]  \nMore.')).toMatchObject({ opening: 'Two lines.\nStill primary.\n\nMore.', primaryResponse: 'Two lines.\nStill primary.' });
    // A [details] line first leaves no primary response; one quoted inline, in code or indented as code is text.
    expect(splitPrimary('[details]\nOnly details.')).toEqual({ primary: null, text: 'Only details.' });
    expect(splitPrimary('Use the `[details]` line.')).toEqual({ primary: 'Use the `[details]` line.', text: 'Use the `[details]` line.' });
    expect(splitPrimary('```md\n[details]\n```')).toEqual({ primary: '```md\n[details]\n```', text: '```md\n[details]\n```' });
    expect(splitPrimary('Done.\n\n    [details]\n\nEnd.')).toEqual({ primary: 'Done.\n\n    [details]\n\nEnd.', text: 'Done.\n\n    [details]\n\nEnd.' });
    // No [details] line: the whole reply is primary, however long, and with lists, tables, code or questions, so none of it is details.
    const long = `Done, the badge is fixed.\n\n${'More words about it. '.repeat(40).trim()}`;

    expect(splitPrimary(long)).toEqual({ primary: long, text: long });
    for (const whole of ['Two files changed:\n- a.ts\n- b.ts', 'Done.\n\n| a | b |\n|---|---|', 'Done.\n\n```\nx\n```', '1. **Pick.** Which? {#pick}\n   - A) One\n   - B) Two', '## Heading\nText']) {
      expect(splitPrimary(whole)).toEqual({ primary: whole, text: whole });
    }

    // Only blank lines go from the start, so a first line indented as code stays code; an empty reply has no primary response.
    expect(splitPrimary('\n\n    const secret = 1\n\nDone.')).toEqual({ primary: '    const secret = 1\n\nDone.', text: '    const secret = 1\n\nDone.' });
    expect(splitPrimary(' \n ')).toEqual({ primary: null, text: '' });
    // An aside has none.
    expect(parseReply('[aside] Reading files.').primaryResponse).toBeNull();
  });

  it('leaves heard tags out of the text the view shows, and ignores one in code', () => {
    expect(parseReply('Ollama is running. <!--heard:a llama=Ollama-->')).toMatchObject({ opening: 'Ollama is running.' });
    expect(parseReply('Done.\n<!--heard:work train=worktree-->\n<!-- heard: nematron = Nemotron -->\nMore.')).toMatchObject({
      opening: 'Done.\nMore.',
    });
    expect(splitHeard('Write `<!--heard:a llama=Ollama-->` to teach it.')).toEqual({ heard: [], text: 'Write `<!--heard:a llama=Ollama-->` to teach it.' });
    expect(splitHeard('```\n<!--heard:x=Y-->\n```').heard).toEqual([]);
    expect(splitHeard('<!--heard:=Y--> <!--note-->').heard).toEqual([]);
  });

  it('splits a status at its own [status] line outside fenced code, never at a quoted or indented tag', () => {
    expect(splitState('Done.\n[state]\n2/5 fixing tests')).toEqual({ reply: 'Done.', state: '2/5 fixing tests' });
    // [status], which earlier sessions write, is the same tag.
    expect(splitState('Done.\n[status]\nWhere it stands')).toEqual({ reply: 'Done.', state: 'Where it stands' });
    expect(splitState('Done.\n  [STATE]  \nx')).toEqual({ reply: 'Done.', state: 'x' });
    expect(splitState('Done.\n[state]\n')).toEqual({ reply: 'Done.', state: null });
    expect(splitState('Write `[state]` on its own line.')).toEqual({ reply: 'Write `[state]` on its own line.', state: null });
    expect(splitState('See:\n```md\n[state]\nx\n```\nend')).toEqual({ reply: 'See:\n```md\n[state]\nx\n```\nend', state: null });
    expect(splitState('Code:\n    [state]\nx').state).toBeNull();
    expect(splitState('[state] Done').state).toBeNull();
    expect(splitState('[states]\nDone').state).toBeNull();
    expect(splitState('~~~\n```\n[state]\n~~~\n[status]\nafter')).toEqual({ reply: '~~~\n```\n[state]\n~~~', state: 'after' });
  });

  it("takes a state's first non-empty line, without leading Markdown marks, as its headline, and leaves the lines after it in the reply", () => {
    expect(splitState('Done.\n[state]\n\n## **Reviewing** the plan\n\n- one\n- two')).toEqual({ reply: 'Done.\n\n- one\n- two', state: 'Reviewing the plan' });
    expect(splitState('[state]\n- **3/4 verifying**\n  - sub')).toEqual({ reply: '  - sub', state: '3/4 verifying' });
    expect(splitState('[state]\n> quoted').state).toBe('quoted');
    // A line of marks alone stays as written rather than empty.
    expect(splitState('[state]\n***\nrest')).toEqual({ reply: 'rest', state: '***' });
    expect(splitState('Done.\n[state]\n  \n ')).toEqual({ reply: 'Done.', state: null });
    // An indented code block after the headline stays code, so a tag in it stays text.
    expect(splitState('Before\n[state]\nReady\n\n    [details]\n    sample')).toEqual({ reply: 'Before\n\n    [details]\n    sample', state: 'Ready' });
    expect(parseReply('Before\n[state]\nReady\n    [details]\n    sample').primaryResponse).toBe('Before\n\n    [details]\n    sample');
  });

  it('tells a tag or comment still being drawn', () => {
    expect(endsInOpenTag('Done. [asi')).toBe(true);
    expect(endsInOpenTag('Done.\n[sta')).toBe(true);
    expect(endsInOpenTag('Done. [deta')).toBe(true);
    expect(endsInOpenTag('Done. <!--x')).toBe(true);
    expect(endsInOpenTag('Done. <!')).toBe(true);
    expect(endsInOpenTag('Done. [ok]')).toBe(false);
    expect(endsInOpenTag('See [xyz')).toBe(false);
    expect(endsInOpenTag('Done. [spe')).toBe(false);
    expect(endsInOpenTag('Done.[/x')).toBe(false);
    expect(endsInOpenTag('Done.\n[artif')).toBe(true);
    expect(endsInOpenTag('Done.\n[artifact: D:/research/rep')).toBe(true);
    expect(endsInOpenTag('Done.\n[artifact: D:/research/report.md]')).toBe(false);
    expect(endsInOpenTag('Done.\nPlan: [artifact: D:/research/rep')).toBe(true);
    expect(endsInOpenTag('Done.\nPlan: [artifact: D:/research/report.md]')).toBe(false);
  });
});

describe('artifact tags', () => {
  it('reads each tag alone on its line, with its title and kind, and removes its line from the reply and the status', () => {
    const text = 'Report written.\n[artifact: D:/git/research/topic/2026-11-23/report/summary.md]\n  [artifact: `plans/a plan.md` | title: The plan | kind: plan]\nNext.\n[status]\nWorking.\n[ARTIFACT: <C:/x y/z.html> | kind: page]';

    expect(splitArtifacts(text).artifacts).toEqual([
      { path: 'D:/git/research/topic/2026-11-23/report/summary.md', title: null, kind: null },
      { path: 'plans/a plan.md', title: 'The plan', kind: 'plan' },
      { path: 'C:/x y/z.html', title: null, kind: 'page' },
    ]);
    expect(parseReply(text)).toMatchObject({ opening: 'Report written.\nNext.', state: 'Working.', artifacts: [{ path: 'D:/git/research/topic/2026-11-23/report/summary.md' }, { path: 'plans/a plan.md' }, { path: 'C:/x y/z.html' }] });
  });

  it('leaves a tag in a fenced or indented code block, in inline code or inside a sentence as text, and one with no path', () => {
    const text = 'Write the tag like this:\n```\n[artifact: D:/a.md]\n```\n    [artifact: D:/b.md]\nUse `[artifact: D:/c.md]` or see [artifact: D:/d.md] here.\n[artifact: ]\n~~~md\n[artifact: D:/e.md]\n~~~';

    expect(splitArtifacts(text)).toEqual({ artifacts: [], text });
    expect(parseReply(text).artifacts).toEqual([]);
  });

  it('reads a tag between lines ending in CRLF, and leaves a tag inside a code span that runs across lines as text', () => {
    expect(splitArtifacts('Done.\r\n[artifact: report.html]\r\nNext.')).toEqual({ artifacts: [{ path: 'report.html', title: null, kind: null }], text: 'Done.\r\nNext.' });

    const quoted = 'Write `\n[artifact: secret.md]\n` to list one.';

    expect(splitArtifacts(quoted)).toEqual({ artifacts: [], text: quoted });
    // A span closed on an earlier line leaves a later tag a tag.
    expect(splitArtifacts('Use `a\nb` here.\n[artifact: x.md]').artifacts).toEqual([{ path: 'x.md', title: null, kind: null }]);
    expect(splitArtifacts('An escaped \\` mark.\n[artifact: y.md]\nAnother \\` mark.').artifacts).toEqual([{ path: 'y.md', title: null, kind: null }]);
  });

  it("keeps the rest of the text as written, a code block's blank lines too, dropping only the blank line a removed tag doubles", () => {
    const code = '```py\ns = """a\n\n\n\nb"""\n```';

    expect(splitArtifacts(`${code}\n\n[artifact: D:/r.md]\n\nNext.`).text).toBe(`${code}\n\nNext.`);
    expect(splitArtifacts('[artifact: D:/r.md]\n\nNext.').text).toBe('Next.');
  });

  it('reads a tag that ends a line after a label, keeping the label with a link to the file in place of the tag', () => {
    const text = 'Done.\nRound record: [artifact: .wip/review/round-2/notes.md | title: Round 2 notes]\n- Folder: [artifact: D:/w/out/]\nNext.';

    expect(splitArtifacts(text)).toEqual({
      artifacts: [{ path: '.wip/review/round-2/notes.md', title: 'Round 2 notes', kind: null }],
      text: 'Done.\nRound record: [Round 2 notes](<.wip/review/round-2/notes.md>)\n- Folder: [D:/w/out/](<D:/w/out/>)\nNext.',
    });
    expect(parseReply('Saved.\n\nPlan: [artifact: plan.md]')).toMatchObject({ opening: 'Saved.\n\nPlan: [plan.md](<plan.md>)', artifacts: [{ path: 'plan.md' }] });
  });

  it('leaves a tag ending a line as text inside a code span, a fence or a code block', () => {
    const text = 'Write `Plan: [artifact: a.md]\nlike this` to list one.\n```\nPlan: [artifact: b.md]\n```\n    Plan: [artifact: c.md]\nWrite `Plan: [artifact: d.md]`';

    expect(splitArtifacts(text)).toEqual({ artifacts: [], text });
  });

  it('reads a tag after a closed code block', () => {
    expect(splitArtifacts('```\ncode\n```\n[artifact: ./out/report.md]\nDone.')).toEqual({ artifacts: [{ path: './out/report.md', title: null, kind: null }], text: '```\ncode\n```\nDone.' });
  });

  it('keeps an artifact tag naming a folder as a link to the folder', () => {
    const text = 'Done.\n[artifact: D:/git/research/topic/]\n[artifact: docs | title: The docs]\n[artifact: D:/w/.wip]\n[artifact: D:/r/report.md]\nNext.';

    expect(splitArtifacts(text)).toEqual({ artifacts: [{ path: 'D:/r/report.md', title: null, kind: null }], text: 'Done.\n[D:/git/research/topic/](<D:/git/research/topic/>)\n[The docs](<docs>)\n[D:/w/.wip](<D:/w/.wip>)\nNext.' });
    expect(splitArtifacts('[artifact: <my docs>]').text).toBe('[my docs](<my docs>)');
    expect(splitArtifacts('[artifact: C:\\work\\out]').text).toBe('[C:\\\\work\\\\out](<C:\\work\\out>)');
    expect(folderTag('notes.md')).toBe(false);
    expect(folderTag('.wip')).toBe(true);
    expect(folderTag('src/')).toBe(true);
  });
});

describe('title tags', () => {
  it('names the session with the last tag alone on its line, and removes the tags from the reply', () => {
    expect(splitTitle('Done.\n\n[title: First name]\n\nMore.\n[TITLE:   Fix   the plug icon  ]')).toEqual({ title: 'Fix the plug icon', text: 'Done.\n\nMore.' });
    expect(parseReply('Planned.\n\n[title: Agent-written conversation titles]\n\n[state]\nplan ready')).toMatchObject({ opening: 'Planned.', state: 'plan ready', title: 'Agent-written conversation titles' });
    expect(parseReply('No tag here.').title).toBeNull();
  });

  it('leaves a tag in code, in a code span across lines, inside a sentence or indented as code as text', () => {
    for (const text of ['```\n[title: Quoted]\n```', 'Write `[title: Quoted]` to name it.', 'Write `\n[title: Quoted]\n` to name it.', '    [title: Quoted]', 'See [title: Quoted] here.']) {
      expect(splitTitle(text)).toEqual({ title: null, text });
    }

    // Another tag removed from the reply leaves the code block indented.
    expect(parseReply('    [title: Code]\n\n[artifact: a.txt]')).toMatchObject({ title: null, artifacts: [{ path: 'a.txt' }] });
    expect(splitTitle('[title: Named]\n\n    indented code')).toEqual({ title: 'Named', text: '    indented code' });
  });

  it('removes an empty tag without naming the session, and cuts a long title at a word', () => {
    expect(splitTitle('Done.\n[title: ]')).toEqual({ title: null, text: 'Done.' });
    const long = splitTitle(`[title: ${'word '.repeat(30)}]`).title!;
    expect(long.length).toBeLessThanOrEqual(TITLE_MAX);
    expect(long.endsWith('word')).toBe(true);
    expect(splitTitle(`[title: ${'x'.repeat(100)}]`).title).toHaveLength(TITLE_MAX);
  });

  it('hides a title tag still being drawn on the last line, and keeps a completed reply that only mentions one', () => {
    for (const open of ['[t', '[tit', '[title', '[title:', '[title: Fix the']) {
      expect(splitTitle(`Done.\n\n${open}`)).toEqual({ title: null, text: 'Done.' });
      expect(parseReply(`Done.\n\n${open}`).opening).toBe('Done.');
      expect(endsInOpenTag(`Done.\n${open}`)).toBe(true);
    }

    expect(splitTitle('[t] is a footnote.\nDone.').text).toBe('[t] is a footnote.\nDone.');
    expect(splitTitle('Done. [tit').text).toBe('Done. [tit');
  });

  it('recognizes a title line alone, for the screen reader', () => {
    expect(isTitleLine('  [title: Fix it]')).toBe(true);
    expect(isTitleLine('See [title: Fix it]')).toBe(false);
    expect(isTitleLine('    [title: Fix it]')).toBe(false);
  });
});
