// The pseudo-language's text, made from the English when the page is built.

const ACCENTED: Readonly<Record<string, string>> = Object.fromEntries([...'AÅBƁCÇDÐEÉFƑGĜHĤIÎJĴKĶLĻMṀNÑOÖPÞQǪRŔSŠTŢUÛVṼWŴXẊYÝZŽaåbƀcçdðeéfƒgĝhĥiîjĵkķlļmɱnñoöpþqǫrŕsštţuûvṽwŵxẋyýzž'].flatMap((letter, at, all) => (at % 2 === 0 ? [[letter, all[at + 1]!]] : [])));
/** How much longer than the English a text gets, as a translation often is. */
const LONGER = 0.4;
const FILLER = ' one two three four five six seven eight nine ten';

/** `text` with accented letters, its values' placeholders, link and bold tags and code kept, and filler to 40% more length, in brackets that show where it starts and ends. */
export function pseudoText(text: string): string {
  const accented = text.split(/(<code>.*?<\/code>|<\/?[ab]>|\{\{\w+\}\})/).map((part, at) => (at % 2 === 1 ? part : [...part].map((letter) => ACCENTED[letter] ?? letter).join(''))).join('');

  return `[${accented}${FILLER.repeat(Math.ceil((text.length * LONGER) / FILLER.length)).slice(0, Math.ceil(text.length * LONGER))}]`;
}
