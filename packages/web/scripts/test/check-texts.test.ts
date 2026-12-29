// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { codeTexts } from '../check-texts.mjs';

describe('check-texts', () => {
  it('refuses text in JSX, a text attribute, prop or property, a toast, and any string of words', () => {
    const text = [
      '<p>Wrap lines</p>;',
      '<button aria-label="Pause" />;',
      '<MenuRow label={on ? "Resume" : t(key)} />;',
      '<p>{empty ? "none" : null}</p>;',
      "const source = { value: 'server', label: 'Server' };",
      "showToast('Copied');",
      "const why = 'No log yet.';",
      'const count = `Showing ${n} lines`;',
      "<button aria-label={paused && 'Resume'} />;",
      "<MenuRow label={t(key)} note='Retry' />;",
      "<p>{why ?? 'unknown'}</p>;",
      "throw new Error('The log is gone.');",
      "item(state, one.name, one.on ? undefined : 'Off');",
      'const declares = [`Settings: ${fields}`];',
      "errors = [String(body.error ?? 'Auto-start was not changed.')];",
    ].join('\n');

    expect(codeTexts('a.tsx', text)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  });

  it('refuses wording in lower case, whole or around a value, wherever it is written', () => {
    const text = [
      "const side = old ? 'old side' : 'new side';",
      'const why = `${name} did not answer.`;',
      "facts.push('stacked under this branch');",
      'error ??= `${key} must be true or false.`;',
      'const said = `model must be an ID or {"follow": family}.`;',
      "const parts = [count, 'tool calls'].join(' ');",
      "toast.show('sign-in failed');",
      "toast.show('use {project} to continue');",
      "const detail = '(waiting for approval)';",
      "toast.show('set the field to mode=\"off\" first');",
      'const name = `environment ${id}`;',
      "const pane = { id: 'no work item', key: 'Not a key' };",
      `const copy = '<button class="copy" aria-label="Copy"></button>';`,
      'const note = `<span class="note">Missing: ${name}</span>`;',
      "if (body.note === 'Reading the file…') load();",
      "if (note.includes('changed since install')) load();",
    ].join('\n');

    expect(codeTexts('a.ts', text)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  });

  it('passes class names, selectors, styles, markup and texts that are looked for', () => {
    const text = [
      '<p class={open ? "row is open" : "row"} style="display: flex" />;',
      "host.querySelector('.settings-nav button.current, .settings-nav-entry');",
      "badge.className = 'codicon codicon-loading';",
      "const ref = at === 'HEAD' ? `HEAD ${id}` : 'HEAD';",
      'const html = `<a class="card link" href="${url}">`;',
      "const color = `--harness: light-dark(${light}, ${dark})`;",
      '<input type="radio" name={`field-${at}`} class={`menu glass ${menu}`.trim()} />;',
      "send({ method: 'POST', headers: { 'Content-Type': type } });",
      "type Place = Pick<List, 'Rows' | 'Form'>;",
      "soon(() => load(), 'The theme failure toast');",
      "if (['Tab', 'ArrowDown'].includes(event.key)) load();",
      "if (note.includes('changed') || said.startsWith('must ')) load();",
    ].join('\n');

    expect(codeTexts('a.tsx', text)).toEqual([]);
  });

  it('passes a line marked as no UI text, and refuses a mark that a line does not need', () => {
    expect(codeTexts('a.ts', "const why = 'the browser used the touch for something else'; // not UI text: a log line\nconst n = 1; // not UI text: a number\nconst two = 'two words'; // not UI text:\n")).toEqual([2, 3]);
  });

  it('refuses a text looked up while the file loads', () => {
    const text = ["const LABELS = { off: t('common.off.label') };", "const label = () => t('common.off.label');", "function name() { return t('common.off.label'); }", "const page = { view() { return t('common.off.label'); } };"].join('\n');

    expect(codeTexts('a.ts', text)).toEqual([1]);
  });

  it('passes keys, codes, classes, separators and comments', () => {
    const text = [
      "const view = () => <p class=\"server-log\" data-tip={t('log.wrap.label')}>{t('log.wrap.label')}</p>;",
      "<p>{' · '}{count}</p>;",
      "if (level === 'error') load('server');",
      '<div class={`chip level-${level}`} />;',
      "const level = { label: 'log.levels.error.label' };",
      '// Some text in a comment',
      "console.warn('The read ended.');",
      "if (kind && kind === 'text') load();",
      "if (event.key === 'Escape') close();",
    ].join('\n');

    expect(codeTexts('a.tsx', text)).toEqual([]);
  });
});
