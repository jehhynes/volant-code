// Focus mode's reply fade: where a folded reply's details are cut, measured from the lines of
// text the page drew.

/** A line of text, from the top of the box it is drawn in. */
export interface TextLine {
  top: number;
  bottom: number;
}

/** Where the fade cuts a folded reply's details: its height, and how far down it the text stays wholly opaque. */
export interface FadeCut {
  height: number;
  solid: number;
}

/** The most lines of details that show in full: a fold of fewer would save little room for its click. */
const WHOLE_LINES = 10;

/** The cut for details drawn as `lines`: the first two lines whole, the third fading out below them. Null for up to `WHOLE_LINES`, which show in full. */
export function fadeCut(lines: TextLine[]): FadeCut | null {
  return lines.length <= WHOLE_LINES ? null : { height: Math.ceil(lines[2]!.bottom), solid: Math.round(lines[1]!.bottom) };
}

/** The lines of text `box` draws, top down, from its top: the text boxes that share a row are one line, whatever blocks they are in. */
export function textLines(box: HTMLElement): TextLine[] {
  const top = box.getBoundingClientRect().top;
  const boxes: TextLine[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);

  for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
    if (text.textContent?.trim() === '') {
      continue;
    }

    const range = document.createRange();

    range.selectNodeContents(text);
    for (const one of range.getClientRects()) {
      if (one.width > 0 && one.height > 0) {
        boxes.push({ top: one.top - top, bottom: one.bottom - top });
      }
    }
  }

  boxes.sort((a, b) => a.top - b.top);
  const lines: TextLine[] = [];

  for (const one of boxes) {
    const last = lines.at(-1);

    // A box whose middle is above the line's bottom shares its row, as a link or bold text in a line of plain text does.
    if (last !== undefined && (one.top + one.bottom) / 2 < last.bottom) {
      last.top = Math.min(last.top, one.top);
      last.bottom = Math.max(last.bottom, one.bottom);
    } else {
      lines.push({ ...one });
    }
  }

  return lines;
}

/**
 * Fits a folded reply's fade (`.reply-fade`) to its details: sets its height and solid part, or answers false when the details should show in
 * full; true too when nothing is drawn to measure, as in a hidden tab, which leaves the fade as it was.
 */
export function fitFade(fade: HTMLElement): boolean {
  const text = fade.firstElementChild as HTMLElement | null;

  if (text === null) {
    return true;
  }

  const lines = textLines(text);

  if (lines.length === 0) {
    return true;
  }

  const cut = fadeCut(lines);

  if (cut === null) {
    return false;
  }

  fade.style.setProperty('--vc-fade-height', `${cut.height}px`);
  fade.style.setProperty('--vc-fade-solid', `${cut.solid}px`);
  return true;
}
