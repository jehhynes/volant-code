// How the operator customizes a work item's look: its tile's colours, its letter, the icons the picker offers first, and how many work items
// can be pinned to the side bar.

/** The colours of a work item's tile, each drawn with a white icon or letter on it in both schemes (list.css). */
export const TILE_COLORS = ['blue', 'green', 'amber', 'red', 'purple', 'teal', 'pink', 'grey'] as const;

export type TileColor = (typeof TILE_COLORS)[number];

/** The colour of a tile whose work item has no colour chosen. */
export const DEFAULT_TILE_COLOR: TileColor = 'grey';

/** Whether `value` names a tile colour. */
export function isTileColor(value: string): value is TileColor {
  return (TILE_COLORS as readonly string[]).includes(value);
}

/** The most characters, as the eye counts them, a tile's letter keeps. */
export const MAX_LETTER_CHARS = 2;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** The characters of `text` as the eye counts them, an emoji with its joiners or a letter with its accents as one. */
export function characters(text: string): string[] {
  return Array.from(graphemes.segment(text), (part) => part.segment);
}

/** The letter a tile takes from what was typed: spaces dropped, capitals, the first `MAX_LETTER_CHARS` characters; '' for none. */
export function tileLetter(typed: string): string {
  return characters(typed.replace(/\s+/gu, '').toUpperCase()).slice(0, MAX_LETTER_CHARS).join('');
}

/** The letter a tile starts with: the title's first letter, else its first digit, in capitals; '' when it has neither. */
export function defaultLetter(title: string): string {
  return (title.match(/\p{L}/u) ?? title.match(/\p{N}/u))?.[0]?.toUpperCase() ?? '';
}

/** The icons the picker shows before any search, by their Lucide names: two whole rows of its grid. */
export const COMMON_ICONS: readonly string[] = ['rocket', 'bug', 'users', 'database', 'flask-conical', 'book-open', 'wrench', 'server', 'lightbulb', 'sparkles', 'zap', 'package', 'shield', 'globe', 'palette', 'layers'];

/** The most work items pinned to the side bar at once. */
export const MAX_PINNED = 5;

/** An icon's SVG elements on a 24 by 24 grid, drawn with `stroke="currentColor"`: each element's tag and attributes. */
export type IconShapes = ReadonlyArray<readonly [tag: string, attributes: Readonly<Record<string, string>>]>;

/**
 * The page's file of the work item icons (Lucide's, packages/web/assets.mjs): each icon by name, as its shapes and the words its search matches,
 * comma-separated; and Lucide's licence.
 */
export interface WorkIconFile {
  readonly license: string;
  readonly icons: Readonly<Record<string, readonly [shapes: IconShapes, tags: string]>>;
}
