import { describe, expect, it } from 'vitest';
import { FIT, clamp, close, most, pan, pinch, scaleAt, settle, toggle, wheelScale, zoomTo, zoomed } from '../pictureZoom.js';
import type { ZoomFrame } from '../pictureZoom.js';

// A 1600 x 1000 picture fitted at 800 x 500 on an 800 x 600 stage, and a 200 x 100 one drawn at its own size on the same stage.
const LARGE: ZoomFrame = { fit: { width: 800, height: 500 }, natural: { width: 1600, height: 1000 }, stage: { width: 800, height: 600 } };
const SMALL: ZoomFrame = { fit: { width: 200, height: 100 }, natural: { width: 200, height: 100 }, stage: { width: 800, height: 600 } };
// A 6000 px wide picture fitted at 800 px: its own size is 7.5 times fit.
const HUGE: ZoomFrame = { fit: { width: 800, height: 400 }, natural: { width: 6000, height: 3000 }, stage: { width: 800, height: 600 } };
const center = { x: 0, y: 0 };

describe('picture zoom (pictureZoom.ts)', () => {
  it('enlarges at most four times fit, or to the picture\'s own size where that is more', () => {
    expect(most(LARGE)).toBe(4);
    expect(most(SMALL)).toBe(4);
    expect(most(HUGE)).toBe(7.5);
  });

  it('takes a double tap to two and a half times fit, whatever the picture\'s own size, and back to fit from any zoom', () => {
    expect(close(LARGE)).toBe(2.5);
    expect(close(HUGE)).toBe(2.5);
    expect(toggle(FIT, center, LARGE).scale).toBe(2.5);
    expect(toggle({ scale: 3, x: 100, y: 0 }, center, LARGE)).toEqual(FIT);
  });

  it('keeps the point zoomed at where it is', () => {
    // The point 200 px right of the center is the picture's; at twice the scale it stays under the same place on the stage.
    const zoomedIn = scaleAt(FIT, 2, { x: 200, y: 0 });

    expect(zoomedIn).toEqual({ scale: 2, x: -200, y: 0 });
    // The picture's point under the stage's x = 200: 200 px from its center before, and (200 - x) / scale after.
    expect((200 - zoomedIn.x) / zoomedIn.scale).toBe(200);
  });

  it('keeps a picture larger than the stage over it, and one smaller centered, on each axis', () => {
    // At twice fit the picture is 1600 x 1000: 400 px spare each side across and 200 px up and down.
    expect(clamp({ scale: 2, x: 900, y: -900 }, LARGE)).toEqual({ scale: 2, x: 400, y: -200 });
    expect(clamp({ scale: 2, x: 120, y: 50 }, LARGE)).toEqual({ scale: 2, x: 120, y: 50 });
    // At 1.1 the picture is 550 px tall, less than the stage's 600, so it stays centered up and down.
    expect(clamp({ scale: 1.1, x: 0, y: 30 }, LARGE).y).toBe(0);
    expect(pan({ scale: 2, x: 0, y: 0 }, 1000, 10, LARGE)).toEqual({ scale: 2, x: 400, y: 10 });
  });

  it('zooms by a wheel or a key between fit and the most, and at fit gives back the fitted view', () => {
    expect(zoomTo(FIT, 10, center, LARGE).scale).toBe(4);
    expect(zoomTo({ scale: 2, x: 300, y: 0 }, 0.5, center, LARGE)).toEqual(FIT);
    // A trackpad pinch to twice the size, as Chromium sends it, zooms to twice; a mouse's notch, up or down, by the same smaller step.
    expect(wheelScale(-100 * Math.log(1.2))).toBeCloseTo(1.2, 10);
    expect(wheelScale(-100) * wheelScale(100)).toBeCloseTo(1, 10);
    expect(wheelScale(-100)).toBeCloseTo(Math.exp(0.5), 10);
  });

  it('scales a pinch by how far the fingers spread, about the point between them, moving with it', () => {
    const from = [{ x: -50, y: 0 }, { x: 50, y: 0 }] as const;
    // The fingers spread to twice as far apart, and their middle moves 20 px right.
    const view = pinch(FIT, { from, to: [{ x: -80, y: 0 }, { x: 120, y: 0 }] }, LARGE);

    expect(view).toEqual({ scale: 2, x: 20, y: 0 });
  });

  it('lets a pinch pass fit or the most only part of the way, then springs back when it ends', () => {
    const from = [{ x: -100, y: 0 }, { x: 100, y: 0 }] as const;
    const under = pinch(FIT, { from, to: [{ x: -40, y: 0 }, { x: 40, y: 0 }] }, LARGE);
    const over = pinch({ scale: 4, x: 0, y: 0 }, { from, to: [{ x: -200, y: 0 }, { x: 200, y: 0 }] }, LARGE);

    // Each goes part of the way the fingers ask, 0.4 and 8 times, and stops short of it.
    expect(under.scale).toBeGreaterThan(0.4);
    expect(under.scale).toBeLessThan(1);
    expect(over.scale).toBeGreaterThan(4);
    expect(over.scale).toBeLessThan(8);
    expect(settle(under, center, LARGE)).toEqual(FIT);
    expect(settle(over, center, LARGE).scale).toBe(4);
  });

  it('counts a view as zoomed only past fit', () => {
    expect(zoomed(FIT)).toBe(false);
    expect(zoomed({ scale: 1.0005, x: 0, y: 0 })).toBe(false);
    expect(zoomed({ scale: 1.5, x: 0, y: 0 })).toBe(true);
  });
});
