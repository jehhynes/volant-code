// The picture viewer over the page: a reply's thumbnails, a Markdown document's pictures and a file's picture open it at the one pressed; it
// steps through the pictures around that one and zooms and pans the one shown (pictureZoom.ts). Pinch, a double tap or a double click,
// Ctrl+wheel and a trackpad pinch zoom; a drag pans the picture while it is zoomed. At fit, on a phone, a swipe steps and a pull down closes.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { t } from '../language/pageTexts.js';
import { mount, unmount } from '../shell/island.js';
import type { Layers } from '../shell/layers.js';
import { FIT, pan, pinch, settle, toggle, wheelScale, zoomTo, zoomed } from './pictureZoom.js';
import type { Point, ZoomFrame, ZoomView } from './pictureZoom.js';

/** A picture the viewer shows: its address, its alt text, and its target as a link to its file names it, null when it has none to open. */
export interface LightboxPicture {
  src: string;
  alt: string;
  target: string | null;
}

/** How far a finger moves before a press is a swipe or a pull, how far a swipe goes to step, and a pull to close, in CSS pixels. */
const GESTURE_START = 10;
const SWIPE_STEP = 50;
const PULL_CLOSE = 90;
/** How far a pull goes to fade the bars and the backdrop most. */
const PULL_FULL = 300;
/** Two taps this close in time and place are a double tap; a press that moves less than `TAP_MOVE` is a tap. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 30;
const TAP_MOVE = 6;
/** How long after a pinch ends the double click the browser may make from its taps is ignored. */
const AFTER_PINCH_MS = 400;
/** A key's zoom step and pan step. */
const KEY_ZOOM = 1.5;
const KEY_PAN = 80;

/** The Markdown output a picture's fellows are looked for in: its reply or its document. */
const GROUP = '.reply, .md-doc';

/**
 * The shown pictures around `picture`: in its reply or Markdown document, each picture that opens the viewer and loaded or still loads,
 * outside a closed fold, in order; a picture the page cannot show keeps its note and is left out.
 */
export function pictureGroup(picture: HTMLImageElement): HTMLImageElement[] {
  const holder = picture.closest(GROUP) ?? picture.parentElement;

  return [...(holder?.querySelectorAll<HTMLImageElement>('img[data-action="picture"]') ?? [])].filter((img) => !img.parentElement!.classList.contains('broken') && img.closest('details:not([open])') === null);
}

interface Gesture {
  kind: 'swipe' | 'pull' | null;
  dx: number;
  dy: number;
}

const RESTING: Gesture = { kind: null, dx: 0, dy: 0 };

/** The zoom gesture under way: a pinch by two pointers, from the view it started at, or a one-pointer pan. */
type Zooming = { kind: 'pinch'; ids: [number, number]; from: [Point, Point]; start: ZoomView } | { kind: 'pan'; id: number; x: number; y: number; start: ZoomView } | null;

interface ViewProps {
  pictures: readonly LightboxPicture[];
  at: number;
  phone(): boolean;
  step(to: number): void;
  close(): void;
  /** Opens the shown picture in a tab; null where its opener has no tab to open it in. */
  openInTab: (() => void) | null;
}

/**
 * The viewer: the count, the zoom, its buttons, Open in tab and Close in its top bar, the pictures in a strip that shows one, the arrows beside
 * it, the caption and, on a phone, a dot per picture. Escape, Close and a press outside the picture, the caption and the buttons close it; the
 * arrows and the Left and Right keys step, and pan instead while the picture is zoomed; `+`, `-` and `0` zoom.
 */
function LightboxView({ pictures, at, phone, step, close, openInTab }: ViewProps) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [gesture, setGesture] = useState<Gesture>(RESTING);
  // The gesture as the last pointer event left it, which the next reads before the draw that shows it.
  const latest = useRef<Gesture>(RESTING);
  // The press under way, and whether the last one moved, so the click that ends a swipe, a pull, a pan or a pinch closes nothing.
  const press = useRef<{ id: number; x: number; y: number } | null>(null);
  const moved = useRef(false);
  const [view, setShownView] = useState<ZoomView>(FIT);
  const shownView = useRef<ZoomView>(FIT);
  // The pointers down on the stage that a gesture may use, where each began and is now; the zoom gesture they make; and whether the fingers
  // still down are to be ignored until they lift, after a pinch, a resize or a step.
  const pointers = useRef(new Map<number, { x: number; y: number; x0: number; y0: number; mouse: boolean }>());
  const zooming = useRef<Zooming>(null);
  const [active, setActive] = useState(false);
  const holdOff = useRef(false);
  const pinchEnded = useRef(-Infinity);
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null);
  const pointerType = useRef('mouse');
  // Whether the press under way began on the picture: a held pointer's later events go to the stage.
  const onPicture = useRef(false);
  const picture = pictures[at]!;
  const single = pictures.length === 1;
  const isZoomed = zoomed(view);

  const setView = (next: ZoomView): void => {
    shownView.current = next;
    setShownView(next);
  };

  useLayoutEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
  }, []);

  /** Returns to fit and drops any gesture under way, the fingers still down ignored until they lift. */
  const restart = (): void => {
    zooming.current = null;
    holdOff.current = pointers.current.size > 0;
    lastTap.current = null;
    setActive(false);
    setView(FIT);
  };

  // Each picture opens at fit, and a resize, which changes the fit, returns to it.
  useLayoutEffect(() => restart(), [at]);
  useEffect(() => {
    const fit = (): void => restart();

    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  /** The shown picture's fit, its own size and the stage's size; null before it is drawn. */
  const frame = (): ZoomFrame | null => {
    const box = stage.current;
    const img = box?.querySelectorAll<HTMLImageElement>('.lightbox-slide > img')[at];

    if (box === null || box === undefined || img === undefined) return null;

    return { fit: { width: img.offsetWidth, height: img.offsetHeight }, natural: { width: img.naturalWidth, height: img.naturalHeight }, stage: { width: box.clientWidth, height: box.clientHeight } };
  };
  /** A point on the screen from the stage's center. */
  const point = (x: number, y: number): Point => {
    const rect = stage.current!.getBoundingClientRect();

    return { x: x - rect.left - rect.width / 2, y: y - rect.top - rect.height / 2 };
  };
  const zoomBy = (factor: number, at: Point = { x: 0, y: 0 }): void => {
    const shown = frame();

    if (shown !== null) setView(zoomTo(shownView.current, shownView.current.scale * factor, at, shown));
  };

  // Ctrl+wheel and a trackpad pinch, which reaches the page as a wheel with Ctrl, zoom the picture at the pointer, not the page; a wheel
  // without Ctrl pans a zoomed picture and leaves a fitted one alone. Only a listener that is not passive may cancel the browser's zoom.
  useEffect(() => {
    const box = stage.current;

    if (box === null) return;

    const wheel = (event: WheelEvent): void => {
      const shown = frame();
      const lines = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? box.clientHeight : 1;

      if (shown === null) return;

      if (event.ctrlKey) {
        event.preventDefault();
        setView(zoomTo(shownView.current, shownView.current.scale * wheelScale(event.deltaY * lines), point(event.clientX, event.clientY), shown));
      } else if (zoomed(shownView.current)) {
        event.preventDefault();
        setView(pan(shownView.current, -event.deltaX * lines, -event.deltaY * lines, shown));
      }
    };

    box.addEventListener('wheel', wheel, { passive: false });
    return () => box.removeEventListener('wheel', wheel);
  });

  const keys = (event: KeyboardEvent): void => {
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey;
    const arrow = ({ ArrowLeft: [KEY_PAN, 0], ArrowRight: [-KEY_PAN, 0], ArrowUp: [0, KEY_PAN], ArrowDown: [0, -KEY_PAN] } as Record<string, [number, number]>)[event.key];
    const shown = frame();
    let handled = true;

    if (event.key === 'Escape') {
      close();
    } else if (arrow !== undefined && plain && zoomed(shownView.current) && shown !== null) {
      setView(pan(shownView.current, arrow[0], arrow[1], shown));
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && plain) {
      step(at + (event.key === 'ArrowLeft' ? -1 : 1));
    } else if ((event.key === '+' || event.key === '=') && plain) {
      zoomBy(KEY_ZOOM);
    } else if (event.key === '-' && plain) {
      zoomBy(1 / KEY_ZOOM);
    } else if (event.key === '0' && plain) {
      setView(FIT);
    } else {
      handled = false;
    }

    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const click = (event: MouseEvent): void => {
    const target = event.target as Element;

    if (moved.current) {
      moved.current = false;
      return;
    }

    // A held pointer's click goes to the stage itself, so there a press that began on the picture counts as one on it.
    if (target === stage.current ? !onPicture.current : target.closest('.lightbox-slide img, .lightbox-button, .lightbox-caption') === null) {
      close();
    }
  };
  /** Ends a swipe or a pull under way, its picture springing back. */
  const dropSwipe = (): void => {
    press.current = null;
    latest.current = RESTING;
    setGesture(RESTING);
  };
  const down = (event: PointerEvent): void => {
    const target = event.currentTarget as Element;
    const mouse = event.pointerType === 'mouse';

    // The arrows on the stage are buttons, not the picture: a press on one makes no gesture.
    if ((event.target as Element).closest('.lightbox-button') !== null) {
      return;
    }

    if (pointers.current.size === 0) {
      pointerType.current = event.pointerType;
      moved.current = false;
      onPicture.current = (event.target as Element).closest('.lightbox-slide img') !== null;
    }

    // A mouse makes a gesture only on a zoomed picture, which it pans, with its main button; it never joins a pinch.
    if (mouse && (event.button !== 0 || !zoomed(shownView.current) || pointers.current.size > 0)) {
      return;
    }

    if ([...pointers.current.values()].some((one) => one.mouse)) {
      return;
    }

    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY, x0: event.clientX, y0: event.clientY, mouse });

    // A second finger makes a pinch, whatever the first was doing.
    if (pointers.current.size === 2 && !holdOff.current) {
      const [a, b] = [...pointers.current.entries()];

      dropSwipe();
      zooming.current = { kind: 'pinch', ids: [a![0], b![0]], from: [point(a![1].x, a![1].y), point(b![1].x, b![1].y)], start: shownView.current };
      moved.current = true;
      setActive(true);

      for (const id of [a![0], b![0]]) target.setPointerCapture?.(id);
      return;
    }

    if (pointers.current.size !== 1 || holdOff.current) {
      return;
    }

    if (zoomed(shownView.current)) {
      zooming.current = { kind: 'pan', id: event.pointerId, x: event.clientX, y: event.clientY, start: shownView.current };
      target.setPointerCapture?.(event.pointerId);
      setActive(true);
      return;
    }

    if (!phone() || !event.isPrimary || press.current !== null) {
      return;
    }

    press.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  };
  const swipeMove = (event: PointerEvent): void => {
    const start = press.current;

    if (start === null || event.pointerId !== start.id) {
      return;
    }

    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    let kind = latest.current.kind;

    if (kind === null) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < GESTURE_START) {
        return;
      }

      // Across steps, down closes; a press that starts upward does neither.
      kind = Math.abs(dx) > Math.abs(dy) ? 'swipe' : dy > 0 ? 'pull' : null;

      if (kind === null) {
        press.current = null;
        return;
      }

      // Only a gesture holds the pointer: a held one retargets the click that ends a press, so a click on the picture would close the lightbox.
      (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
    }

    moved.current = true;
    // A swipe past the first or the last picture moves a third as far, so the end shows.
    const end = (dx > 0 && at === 0) || (dx < 0 && at === pictures.length - 1);

    latest.current = kind === 'swipe' ? { kind, dx: end ? dx / 3 : dx, dy: 0 } : { kind, dx: 0, dy: Math.max(0, dy) };
    setGesture(latest.current);
  };
  const move = (event: PointerEvent): void => {
    if (!pointers.current.has(event.pointerId)) {
      return;
    }

    const was = pointers.current.get(event.pointerId)!;

    pointers.current.set(event.pointerId, { ...was, x: event.clientX, y: event.clientY });

    // A press that moved is no tap, whatever gesture it makes.
    if (Math.hypot(event.clientX - was.x0, event.clientY - was.y0) >= TAP_MOVE) {
      moved.current = true;
      lastTap.current = null;
    }

    if (holdOff.current) {
      return;
    }

    const zoom = zooming.current;
    const shown = frame();

    if (zoom?.kind === 'pinch' && zoom.ids.includes(event.pointerId)) {
      const [a, b] = zoom.ids.map((id) => pointers.current.get(id)!);

      if (shown !== null) setView(pinch(zoom.start, { from: zoom.from, to: [point(a!.x, a!.y), point(b!.x, b!.y)] }, shown));
      return;
    }

    if (zoom?.kind === 'pan' && zoom.id === event.pointerId) {
      const dx = event.clientX - zoom.x;
      const dy = event.clientY - zoom.y;

      if (Math.hypot(dx, dy) >= TAP_MOVE) moved.current = true;
      if (shown !== null) setView(pan(zoom.start, dx, dy, shown));
      return;
    }

    swipeMove(event);
  };
  const swipeUp = (event: PointerEvent): void => {
    const start = press.current;

    if (start === null || event.pointerId !== start.id) {
      return;
    }

    const done = latest.current;

    dropSwipe();

    if (event.type === 'pointercancel') {
      return;
    }

    if (done.kind === 'swipe' && Math.abs(done.dx) >= SWIPE_STEP) {
      step(at + (done.dx < 0 ? 1 : -1));
    } else if (done.kind === 'pull' && done.dy >= PULL_CLOSE) {
      close();
    }
  };
  const up = (event: PointerEvent): void => {
    const was = pointers.current.get(event.pointerId);

    if (was === undefined) {
      return;
    }

    pointers.current.delete(event.pointerId);
    const zoom = zooming.current;
    const shown = frame();

    if (zoom?.kind === 'pinch' && zoom.ids.includes(event.pointerId)) {
      const other = pointers.current.get(zoom.ids.find((id) => id !== event.pointerId)!);
      const about = other !== undefined ? point((was.x + other.x) / 2, (was.y + other.y) / 2) : { x: 0, y: 0 };

      zooming.current = null;
      holdOff.current = pointers.current.size > 0;
      lastTap.current = null;
      pinchEnded.current = event.timeStamp;
      setActive(false);
      if (shown !== null) setView(settle(shownView.current, about, shown));
      return;
    }

    if (holdOff.current) {
      holdOff.current = pointers.current.size > 0;
      return;
    }

    if (event.type === 'pointercancel') {
      lastTap.current = null;
    }

    if (zoom?.kind === 'pan' && zoom.id === event.pointerId) {
      zooming.current = null;
      setActive(false);
    } else {
      swipeUp(event);
    }

    // A finger's double tap on the picture zooms in at it, and out from any zoom; a mouse's double click does the same (`doubleClick`).
    if (event.type === 'pointerup' && event.pointerType !== 'mouse' && !moved.current && pointers.current.size === 0 && onPicture.current) {
      const tap = lastTap.current;

      if (tap !== null && event.timeStamp - tap.at < DOUBLE_TAP_MS && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) < DOUBLE_TAP_PX) {
        lastTap.current = null;
        if (shown !== null) setView(toggle(shownView.current, point(event.clientX, event.clientY), shown));
      } else {
        lastTap.current = { at: event.timeStamp, x: event.clientX, y: event.clientY };
      }
    }
  };
  // A finger's double tap is taken from its pointers (`up`); the double click the browser also makes from it, or from a pinch's taps, is not.
  const doubleClick = (event: MouseEvent): void => {
    const shown = frame();

    const target = event.target as Element;
    const onIt = target === stage.current ? onPicture.current : target.closest('.lightbox-slide img') !== null;

    if (pointerType.current !== 'mouse' || event.timeStamp - pinchEnded.current < AFTER_PINCH_MS || !onIt || shown === null) {
      return;
    }

    setView(toggle(shownView.current, point(event.clientX, event.clientY), shown));
  };
  const pull = gesture.kind === 'pull' ? Math.min(1, gesture.dy / PULL_FULL) : 0;
  const placed = (index: number): Record<string, string> | undefined => {
    if (index !== at) return undefined;
    if (gesture.dy > 0) return { transform: `translateY(${gesture.dy}px) scale(${1 - pull * 0.15})` };
    return isZoomed || active ? { transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` } : undefined;
  };

  return (
    <div
      class={`lightbox${single ? ' single' : ''}${gesture.kind === null && !active ? '' : ' dragging'}${isZoomed ? ' zoomed' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={t('conversation.pictures.page.label')}
      tabIndex={-1}
      style={pull === 0 ? undefined : { '--vc-lightbox-pull': String(pull) }}
      onKeyDown={keys}
      onClick={click}
    >
      <div class="lightbox-bar">
        <span class="lightbox-count" aria-live="polite">
          {single ? '' : t('conversation.pictures.count.label', { at: at + 1, all: pictures.length })}
        </span>
        <span class="lightbox-zoom" aria-live="polite">
          {isZoomed ? `${Math.round(view.scale * 100)}%` : ''}
        </span>
        <button type="button" class="lightbox-button square zoom-out" data-tip={t('conversation.pictures.zoomOut.tip')} aria-label={t('conversation.pictures.zoomOut.label')} disabled={!isZoomed} onClick={() => zoomBy(1 / KEY_ZOOM)}>
          <span class="codicon codicon-zoom-out" aria-hidden="true"></span>
        </button>
        <button type="button" class="lightbox-button square zoom-in" data-tip={t('conversation.pictures.zoomIn.tip')} aria-label={t('conversation.pictures.zoomIn.label')} onClick={() => zoomBy(KEY_ZOOM)}>
          <span class="codicon codicon-zoom-in" aria-hidden="true"></span>
        </button>
        <button type="button" class="lightbox-button square zoom-fit" data-tip={t('conversation.pictures.fit.tip')} aria-label={t('conversation.pictures.fit.label')} disabled={!isZoomed} onClick={() => setView(FIT)}>
          <span class="codicon codicon-screen-normal" aria-hidden="true"></span>
        </button>
        {openInTab === null ? null : (
          <button type="button" class="lightbox-button open" data-tip={t('conversation.pictures.openTab.tip')} aria-label={t('conversation.pictures.openTab.label')} onClick={openInTab}>
            <span class="codicon codicon-link-external" aria-hidden="true"></span>
            <span class="label">{t('conversation.pictures.openTab.label')}</span>
          </button>
        )}
        <button ref={closeButton} type="button" class="lightbox-button square close" data-tip={t('conversation.pictures.close.tip')} aria-label={t('common.close.label')} onClick={close}>
          <span class="codicon codicon-close" aria-hidden="true"></span>
        </button>
      </div>
      <div ref={stage} class="lightbox-stage" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDblClick={doubleClick}>
        <div class="lightbox-track" style={{ transform: `translateX(calc(${-at * 100}% + ${gesture.dx}px))` }}>
          {pictures.map((one, index) => (
            <div class="lightbox-slide" key={index} aria-hidden={index === at ? undefined : 'true'}>
              <img src={one.src} alt={index === at ? one.alt : ''} draggable={false} style={placed(index)} />
            </div>
          ))}
        </div>
        <button type="button" class="lightbox-button lightbox-nav prev" aria-label={t('conversation.pictures.previous.label')} data-tip={t('conversation.pictures.previous.tip')} disabled={at === 0 || isZoomed} onClick={() => step(at - 1)}>
          <span class="codicon codicon-chevron-left" aria-hidden="true"></span>
        </button>
        <button type="button" class="lightbox-button lightbox-nav next" aria-label={t('conversation.pictures.next.label')} data-tip={t('conversation.pictures.next.tip')} disabled={at === pictures.length - 1 || isZoomed} onClick={() => step(at + 1)}>
          <span class="codicon codicon-chevron-right" aria-hidden="true"></span>
        </button>
      </div>
      <div class="lightbox-caption">{picture.alt}</div>
      <div class="lightbox-dots" aria-hidden="true">
        {pictures.map((_one, index) => (
          <i key={index} class={index === at ? 'on' : undefined}></i>
        ))}
      </div>
    </div>
  );
}

export interface LightboxDeps {
  /** The viewer's own host, a child of the page's root, so the page's layers make the rest of the page inert under it. */
  host: HTMLElement;
  /** The page's layers, told each time the viewer opens or closes. */
  layers: Pick<Layers, 'sync'>;
  /** Opens a reply's picture's file as the reply's link to it opens it: in a file tab. */
  openFile(target: string): void;
  /** Whether the page draws the phone's layout, where a swipe steps and a pull down closes. */
  phone(): boolean;
  signal: AbortSignal;
}

export interface Lightbox {
  /** Shows the pictures of the reply or Markdown document `picture` is in, from it. */
  open(picture: HTMLImageElement): void;
  /** Shows `picture` alone, as a file's view draws it, with no tab to open it in. */
  openOne(picture: HTMLImageElement): void;
  /** Closes the viewer, giving the focus back to the picture that opened it. */
  close(): void;
}

/** The page's picture viewer, drawn into its host while open, until `signal` ends. */
export function lightbox({ host, layers, openFile, phone, signal }: LightboxDeps): Lightbox {
  let shown: { pictures: LightboxPicture[]; at: number; opener: HTMLElement } | null = null;

  const draw = (): void => {
    if (shown === null) {
      unmount(host);
    } else {
      const { pictures, at } = shown;
      const target = pictures[at]!.target;

      mount(host, <LightboxView pictures={pictures} at={at} phone={phone} step={step} close={close} openInTab={target === null ? null : openInTab} />);
    }

    layers.sync();
  };
  const step = (to: number): void => {
    if (shown !== null && to >= 0 && to < shown.pictures.length && to !== shown.at) {
      shown = { ...shown, at: to };
      draw();
    }
  };
  const close = (): void => {
    if (shown === null) {
      return;
    }

    const { opener } = shown;

    shown = null;
    draw();

    if (opener.isConnected && document.activeElement !== opener) {
      opener.focus({ preventScroll: true });
    }
  };
  const openInTab = (): void => {
    const target = shown?.pictures[shown.at]?.target ?? null;

    close();

    if (target !== null) {
      openFile(target);
    }
  };
  const show = (pictures: LightboxPicture[], at: number, opener: HTMLElement): void => {
    if (at === -1 || signal.aborted) {
      return;
    }

    shown = { pictures, at, opener };
    draw();
  };

  signal.addEventListener('abort', () => {
    shown = null;
    unmount(host);
  });

  return {
    open: (picture) => {
      const group = pictureGroup(picture);
      // A reply's picture opens in a file tab as the reply's link to it does; a document's picture is relative to its own folder, which that
      // link does not know, so it has no tab to open in.
      const reply = picture.closest('.reply') !== null;

      show(
        group.map((img) => ({ src: img.getAttribute('src') ?? '', alt: img.alt, target: reply ? (img.dataset['target'] ?? null) : null })),
        group.indexOf(picture),
        picture,
      );
    },
    openOne: (picture) => show([{ src: picture.getAttribute('src') ?? '', alt: picture.alt, target: null }], 0, picture),
    close,
  };
}
