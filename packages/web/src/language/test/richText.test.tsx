import { expect, it } from 'vitest';
import { t } from '../pageTexts.js';
import { RichText } from '../richText.js';
import { html } from '../../test/html.js';
import { showPseudo } from './showPseudo.js';

it('keeps the link and the code of a text in the pseudo-language', () => {
  showPseudo();

  const root = document.createElement('div');

  root.innerHTML = html(<><RichText text={t('settings.release.notScanned.note')} href="https://www.virustotal.com/gui/file/abc" /><RichText text={t('settings.extension.developerMode.note')} /></>);

  expect(root.querySelector('a')?.getAttribute('href')).toBe('https://www.virustotal.com/gui/file/abc');
  expect(root.querySelector('code')?.textContent).toBe('chrome://extensions');
  expect(root.textContent).not.toContain('<');
});
