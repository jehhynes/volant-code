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
