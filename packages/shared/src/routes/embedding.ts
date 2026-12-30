// The embedding wire between the web page and the browser extension's host page: the messages each
// posts to the other, which URLs a website frame may load, and the limits on what the page reports. Each side validates what it receives.
import { EXTENSION_PORT } from '../folders/serverRecord.js';

/** The longest URL a website frame loads or reports it is on, which a sign-in redirect's address can make long. */
export const FRAME_URL_MAX = 8192;
/** The most page layers the host cuts out of the website frame. */
export const FRAME_HOLES_MAX = 16;
/** The longest page title the host takes for its tab. */
export const FRAME_TITLE_MAX = 160;
/** The longest page instance ID (`epoch`) the host takes. */
export const FRAME_EPOCH_MAX = 100;
const HOLE_RADIUS_MAX = 1000;

/**
 * Whether a website frame may load `value`: a bounded HTTP or HTTPS URL without embedded credentials, neither the extension port nor the
 * Volant Code page at `server` (an address of its page), under either loopback name.
 */
export function frameUrl(value: unknown, server?: string): value is string {
  if (typeof value !== 'string' || value.length > FRAME_URL_MAX) return false;
  try {
    const url = new URL(value);
    const loopback = (host: string): boolean => host === '127.0.0.1' || host === 'localhost';
    if (loopback(url.hostname) && url.port === String(EXTENSION_PORT)) return false;
    if (server !== undefined) {
      const page = new URL(server);
      if (url.origin === page.origin || (loopback(url.hostname) && loopback(page.hostname) && url.protocol === page.protocol && url.port === page.port)) return false;
    }
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

/** A page layer over the website frame, in viewport pixels; the host cuts the frame out under it so the layer shows and takes the pointer. */
export interface FrameHole {
  left: number;
  top: number;
  width: number;
  height: number;
  radius: number;
}

/** What of the page draws over the website frame. */
export interface FrameLayers {
  holes: FrameHole[];
  /** How much a modal backdrop darkens the frame, 0 to 1. */
  dim: number;
  /** A modal layer is open: the frame passes the pointer to the page and cannot take focus. */
  modal: boolean;
}

/** Where the website frame shows, in viewport pixels, and the link it shows. */
export interface FramePlacement extends FrameLayers {
  url: string;
  left: number;
  top: number;
  width: number;
  height: number;
  /** The page zoom of the website, 1 when left out; an extension before 0.0.3 takes none. */
  zoom?: number;
}

/** The page zooms the address bar steps through. */
export const FRAME_ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;

/**
 * The page's link tabs, sent to the host on every change and as a heartbeat. `epoch` names the page instance and `seq` orders its reports;
 * `item` is a number for what the tabs are of, null for none: a work item's ID, or for a pool ticket and the work item started from it one no
 * work item has. `scheme` is the color scheme the page shows, which the host's frames take, as its device's setting does without one. `keep` has the numbers of those left whose frames stay loaded, hidden; the host removes those of any other, and
 * an extension before 0.0.4 keeps none. With `url` the selected tab shows at the rectangle, under the page's layers.
 */
export type FrameReport = {
  type: 'volant-iframe';
  epoch: string;
  seq: number;
  title: string;
  item: number | null;
  tabs: string[];
  keep?: number[];
  scheme?: 'light' | 'dark';
} & ({ url?: undefined } | FramePlacement);

/** What the address bar does with a link tab's frame, beside loading an address in it. */
export const FRAME_STEPS = ['back', 'forward', 'reload', 'stop'] as const;
export type FrameStep = (typeof FRAME_STEPS)[number];

/** What an extension from 0.0.3 on also says of a link tab's frame: whether Back and Forward have a page to go to, and whether it is loading. */
export interface FrameControls {
  readonly back: boolean;
  readonly forward: boolean;
  readonly loading: boolean;
}

/** Where a link tab's frame is: `at`, the page it shows, or with `refused` the page that did not load, and `error`, the browser's code for why. */
export interface FramePlace extends FrameControls {
  readonly at: string;
  readonly refused: boolean;
  readonly error?: string;
}

/**
 * What the page posts to its host: its tabs; that embedded link tabs are off, so the host leaves; `to` to load in place of the page of
 * the link tab `url`'s frame, as a typed address and Back to the link do; or a step of that frame, for a host that says its `FrameControls`.
 */
export type PageMessage = FrameReport | { type: 'volant-iframe-disabled' } | { type: 'volant-iframe-go'; url: string; to: string } | { type: 'volant-iframe-step'; url: string; step: FrameStep };

/**
 * What the host posts to the page: it came back to the foreground, its focus, a work item and link the operator opened through it, or where
 * the link tab `url`'s frame is now (`FramePlace`), of which an extension before 0.0.3 says only `at` and `refused`, and the work item it is of
 * (`item`), which one before 0.0.4 leaves out.
 */
export type HostMessage =
  | { type: 'volant-iframe-resume' }
  | { type: 'volant-iframe-focus'; focused: boolean }
  | { type: 'volant-iframe-select'; workItemId: number; url: string }
  | ({ type: 'volant-iframe-location'; url: string; item?: number | null } & (FramePlace | (Pick<FramePlace, 'at' | 'refused'> & { back?: undefined })));

function frameHoles(value: unknown, width: number, height: number): FrameHole[] | null {
  if (!Array.isArray(value) || value.length > FRAME_HOLES_MAX) return null;
  const holes: FrameHole[] = [];
  for (const hole of value) {
    if (typeof hole !== 'object' || hole === null) return null;
    const { left, top, width: w, height: h, radius } = hole as Record<string, unknown>;
    if (![left, top, w, h, radius].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
    if ((w as number) <= 0 || (h as number) <= 0 || (w as number) > width + 2 || (h as number) > height + 2 || Math.abs(left as number) > width + 2 || Math.abs(top as number) > height + 2 || (radius as number) < 0 || (radius as number) > HOLE_RADIUS_MAX) return null;
    holes.push({ left: left as number, top: top as number, width: w as number, height: h as number, radius: radius as number });
  }
  return holes;
}

/** The placement in a page report, inside a `width` by `height` viewport, or null for a report without a valid one. */
export function framePlacement(value: unknown, width: number, height: number, server?: string): FramePlacement | null {
  if (typeof value !== 'object' || value === null) return null;
  const data = value as Record<string, unknown>;
  if (data['type'] !== 'volant-iframe' || !frameUrl(data['url'], server)) return null;
  const { left, top, width: w, height: h } = data;
  if (
    ![left, top, w, h].every((n) => typeof n === 'number' && Number.isFinite(n)) ||
    (left as number) < -1 ||
    (top as number) < -1 ||
    (w as number) <= 0 ||
    (h as number) <= 0 ||
    (left as number) + (w as number) > width + 1 ||
    (top as number) + (h as number) > height + 1
  )
    return null;
  const holes = frameHoles(data['holes'], width, height);
  const { dim, modal, zoom } = data;
  if (holes === null || typeof dim !== 'number' || !(dim >= 0 && dim <= 1) || typeof modal !== 'boolean') return null;
  if (zoom !== undefined && !(FRAME_ZOOMS as readonly unknown[]).includes(zoom)) return null;
  return { url: data['url'], left: left as number, top: top as number, width: w as number, height: h as number, holes, dim, modal, ...(zoom === undefined ? {} : { zoom: zoom as number }) };
}

/** A message from the host, or null for one the page does not take; a selected or located link must be one a frame may load beside `server`. */
export function hostMessage(value: unknown, server: string): HostMessage | null {
  if (typeof value !== 'object' || value === null) return null;
  const data = value as Record<string, unknown>;
  switch (data['type']) {
    case 'volant-iframe-resume':
      return { type: data['type'] };
    case 'volant-iframe-focus':
      return typeof data['focused'] === 'boolean' ? { type: data['type'], focused: data['focused'] } : null;
    case 'volant-iframe-select': {
      const { workItemId, url } = data;
      if (!Number.isSafeInteger(workItemId) || (workItemId as number) <= 0 || !frameUrl(url, server)) return null;
      return { type: data['type'], workItemId: workItemId as number, url };
    }
    case 'volant-iframe-location': {
      const { url, at, refused, error, back, forward, loading } = data;
      const item = data['item'] === null || Number.isSafeInteger(data['item']) ? { item: data['item'] as number | null } : {};
      if (!frameUrl(url, server) || !frameUrl(at, server) || typeof refused !== 'boolean') return null;
      if (typeof back !== 'boolean' || typeof forward !== 'boolean' || typeof loading !== 'boolean') return { type: data['type'], url, ...item, at, refused };
      return { type: data['type'], url, ...item, at, refused, ...(typeof error === 'string' ? { error } : {}), back, forward, loading };
    }
    default:
      return null;
  }
}
