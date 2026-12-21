// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { anchorFor, firstInView, keptOffset } from '../scrollAnchor.js';

/** A pane whose timeline holds m1, a turn's fold of a1 and a2, open or closed, then r1; each item 100 px tall from `tops`. */
function pane(open: boolean, tops: Record<string, [number, number]>): HTMLElement {
  const panel = document.createElement('div');

  panel.innerHTML = `<ol class="timeline"><li data-id="m1"></li><li class="turn" data-id="turn:m1"><details class="fold turn-fold"${open ? ' open' : ''}><summary>Worked for 2m · 2 updates</summary><ol class="turn-chapters"><li data-id="a1"></li><li data-id="a2"></li></ol></details></li><li data-id="r1"></li></ol>`;

  for (const item of panel.querySelectorAll<HTMLElement>('li[data-id]')) {
    const [top, bottom] = tops[item.dataset['id']!] ?? [0, 0];

    item.getBoundingClientRect = () => ({ top, bottom }) as DOMRect;
  }

  return panel;
}

const id = (item: HTMLElement | null | undefined): string | null => item?.dataset['id'] ?? null;

describe("a conversation's kept place", () => {
  it("names the first item in view: a closed fold by its line, an open fold's update rather than the fold", () => {
    // A closed fold's updates keep boxes in some browsers; they are not drawn, so they are never the place.
    const closed = pane(false, { m1: [-200, -100], 'turn:m1': [-100, 50], a1: [-80, 20], a2: [20, 50], r1: [50, 150] });

    expect(id(firstInView(closed, 0))).toBe('turn:m1');
    expect(id(firstInView(closed, 60))).toBe('r1');

    const open = pane(true, { m1: [-400, -300], 'turn:m1': [-300, 100], a1: [-250, -50], a2: [-50, 100], r1: [100, 200] });

    expect(id(firstInView(open, 0))).toBe('a2');
    expect(id(firstInView(open, 120))).toBe('r1');
    expect(firstInView(open, 500)).toBeUndefined();
  });

  it('finds a kept item as it is drawn now: itself, or the closed fold that holds it', () => {
    const closed = pane(false, {});
    const open = pane(true, {});

    expect([id(anchorFor(closed, 'r1')), id(anchorFor(closed, 'turn:m1')), id(anchorFor(open, 'a2'))]).toEqual(['r1', 'turn:m1', 'a2']);
    // An update kept while it showed, now folded into a closed turn: the turn's line.
    expect(id(anchorFor(closed, 'a2'))).toBe('turn:m1');
    expect(anchorFor(closed, 'gone')).toBeNull();
  });

  it('starts a kept item where it was, or at the top of the pane when it is now too short to show from there', () => {
    // 100 px tall: kept 40 px below the top, or with its first 80 px above it, it starts there again.
    expect([keptOffset(40, { top: 0, bottom: 100 }), keptOffset(-80, { top: 0, bottom: 100 })]).toEqual([40, -80]);
    // A reply kept 80 px above the top is now a closed fold's 36 px line, which would end at or above the top: it shows from its start.
    expect([keptOffset(-80, { top: 300, bottom: 336 }), keptOffset(-36, { top: 300, bottom: 336 }), keptOffset(-35, { top: 300, bottom: 336 })]).toEqual([0, 0, -35]);
  });
});
