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

/**
 * The texts and names `root` shows that hold a word outside every message's brackets, so that no language file holds: all but those inside
 * `data`, a selector of what the operator's own data or the server fills.
 */
export function untranslated(root: Element, data: string): string[] {
  const shown: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);

  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement!;

    // A text around a bold or code part is read whole.
    if (parent.closest(data) === null) shown.push(parent.querySelector(':scope > :is(b, strong, code)') === null ? walker.currentNode.textContent! : parent.textContent!);
  }
  for (const element of root.querySelectorAll('*')) {
    if (element.closest(data) === null) for (const name of ['aria-label', 'data-tip', 'placeholder', 'title', 'alt']) shown.push(element.getAttribute(name) ?? '');
  }

  return shown.filter((text) => {
    let rest = text;

    // A message can hold another as a value.
    while (/\[[^[\]]*\]/.test(rest)) rest = rest.replace(/\[[^[\]]*\]/g, '');
    return /\p{L}{2}/u.test(rest);
  });
}
