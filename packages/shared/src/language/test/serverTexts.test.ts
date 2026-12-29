import { expect, it, onTestFinished } from 'vitest';
import { setServerLanguage, t } from '../serverTexts.js';

it('writes in the language the setting names, and under system in the computer\'s own, each at once', () => {
  onTestFinished(() => setServerLanguage('en'));
  expect(t('common.cancel.label')).toBe('Cancel');
  setServerLanguage('en-XA');
  expect(t('common.cancel.label')).toMatch(/^\[.*\]$/);
  setServerLanguage('system', 'en-GB');
  expect(t('common.cancel.label')).toBe('Cancel');
  // A language with no text yet.
  setServerLanguage('system', 'nl-NL');
  expect(t('common.cancel.label')).toBe('Cancel');
});
