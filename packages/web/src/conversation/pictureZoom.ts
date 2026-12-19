// The picture viewer's zoom and pan (lightbox.tsx), as numbers only: where the shown picture sits and how large, from the gestures that move
// it. A view's scale is relative to the picture fitted to the stage (1 is fit); its x and y move the picture's center from the stage's, in CSS
// pixels. A point is given from the stage's center too.

/** A width and a height in CSS pixels. */
export interface Size {
  readonly width: number;
  readonly height: number;
}

/** A point from the stage's center, in CSS pixels. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Where the picture sits: its scale over fit, and its center's offset from the stage's. */
export interface ZoomView {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

/** The picture as the stage fits it (`fit`, its size at scale 1), its own size (`natural`) and the stage's size. */
export interface ZoomFrame {
  readonly fit: Size;
  readonly natural: Size;
  readonly stage: Size;
}

export const FIT: ZoomView = { scale: 1, x: 0, y: 0 };

/** The most a picture is enlarged over fit: four times, or its own size where that is more. */
const MOST = 4;
/** The level a double tap goes to: two and a half times fit, as PhotoSwipe's; a pinch goes further, up to the most. */
const CLOSE = 2.5;
/** How far past fit or the most a pinch may go before it lets go and springs back. */
const SPRING = 0.3;

/** Whether the view is enlarged past fit, beyond rounding. */
export const zoomed = (view: ZoomView): boolean => view.scale > 1.001;

/** The picture's own size over fit: 1 or more, since the stage never draws a picture larger than its own size. */
const own = ({ fit, natural }: ZoomFrame): number => (fit.width > 0 ? Math.max(1, natural.width / fit.width) : 1);

/** The most the picture is enlarged. */
export const most = (frame: ZoomFrame): number => Math.max(MOST, own(frame));

/** The level a double tap, a double click or `+` from fit goes to. */
export const close = (frame: ZoomFrame): number => Math.min(most(frame), CLOSE);

/** The view moved so the picture covers the stage where it is larger than it, and centered where it is not. */
export function clamp(view: ZoomView, { fit, stage }: ZoomFrame): ZoomView {
  const limit = (size: number, room: number, at: number): number => {
    const spare = Math.max(0, (size * view.scale - room) / 2);

    return Math.min(spare, Math.max(-spare, at));
  };

  return { scale: view.scale, x: limit(fit.width, stage.width, view.x), y: limit(fit.height, stage.height, view.y) };
}

/** The view at `scale`, keeping the picture's point under `at` where it is; unclamped, so a gesture under way can pass the edges. */
export function scaleAt(view: ZoomView, scale: number, at: Point): ZoomView {
  const ratio = scale / view.scale;

  return { scale, x: at.x - (at.x - view.x) * ratio, y: at.y - (at.y - view.y) * ratio };
}

/** The view a zoom to `scale` at `at` settles to: the scale kept between fit and the most, the picture clamped to the stage. */
export function zoomTo(view: ZoomView, scale: number, at: Point, frame: ZoomFrame): ZoomView {
  const kept = Math.min(most(frame), Math.max(1, scale));

  return kept <= 1 ? FIT : clamp(scaleAt(view, kept, at), frame);
}

/** The view after a gesture ends: back between fit and the most, at the point it was scaled about, and clamped. */
export function settle(view: ZoomView, at: Point, frame: ZoomFrame): ZoomView {
  return zoomTo(view, view.scale, at, frame);
}

/** A double tap or a double click at `at`: from fit to the close level there, and from any zoom back to fit. */
export function toggle(view: ZoomView, at: Point, frame: ZoomFrame): ZoomView {
  return zoomed(view) ? FIT : zoomTo(view, close(frame), at, frame);
}

/** Two fingers' positions at a pinch's start and now, from the stage's center. */
export interface Pinch {
  readonly from: readonly [Point, Point];
  readonly to: readonly [Point, Point];
}

const middle = ([a, b]: readonly [Point, Point]): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const apart = ([a, b]: readonly [Point, Point]): number => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * The view during a pinch that started at `start`: scaled by how far the fingers spread, about the point between them, and moved with that
 * point. Past fit or the most it moves a third as far and stops `SPRING` beyond, then springs back when it ends (`settle`).
 */
export function pinch(start: ZoomView, { from, to }: Pinch, frame: ZoomFrame): ZoomView {
  const wanted = start.scale * (apart(from) > 0 ? apart(to) / apart(from) : 1);
  const top = most(frame);
  const scale = wanted > top ? Math.min(top * (1 + SPRING), top + (wanted - top) / 3) : wanted < 1 ? Math.max(1 - SPRING, 1 - (1 - wanted) / 3) : wanted;
  const before = middle(from);
  const after = middle(to);
  const scaled = scaleAt(start, scale, before);

  return clamp({ ...scaled, x: scaled.x + after.x - before.x, y: scaled.y + after.y - before.y }, frame);
}

/** The view panned by a drag of `dx`, `dy` from `start`, kept over the stage. */
export function pan(start: ZoomView, dx: number, dy: number, frame: ZoomFrame): ZoomView {
  return clamp({ scale: start.scale, x: start.x + dx, y: start.y + dy }, frame);
}

/**
 * A Ctrl+wheel's change of scale. Chromium sends a trackpad pinch as wheels of `deltaY = -100 × ln(scale)`, so `e^(-deltaY / 100)` follows the
 * fingers exactly; a mouse's notch, about 100 px, is held to 50 px, a step of about 1.65 times.
 */
const WHEEL_STEP = 50;

export const wheelScale = (deltaY: number): number => Math.exp(-Math.max(-WHEEL_STEP, Math.min(WHEEL_STEP, deltaY)) / 100);
