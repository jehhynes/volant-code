import { PSEUDO } from '@volant/shared/language/language';
import { ENGLISH_MESSAGES } from '@volant/shared/language/messages';
import { pseudoText } from '@volant/shared/language/pseudo';
import { createTexts, english } from '@volant/shared/language/texts';
import { onTestFinished } from 'vitest';
import { startLanguage } from '../pageTexts.js';

/** Shows the page in the pseudo-language until the test ends, so a text that no language file holds stands out: it has no brackets. */
export function showPseudo(): void {
  startLanguage(createTexts(PSEUDO, Object.fromEntries(Object.entries(ENGLISH_MESSAGES).map(([key, text]) => [key, pseudoText(text)])), 'en-US'));
  onTestFinished(() => startLanguage(english));
}
