import type { PageRow } from '@volant/shared/routes/listHeaderRoutes';
import { BROWSER_EXTENSION_ID } from '@volant/shared/folders/serverRecord';
import { FRAME_HOLES_MAX } from '@volant/shared/routes/embedding';
import type { FrameControls, FrameHole, FrameLayers, FrameReport, FrameStep, PageMessage } from '@volant/shared/routes/embedding';
import { t } from '../language/pageTexts.js';
import { frameUrl } from './linkTab.js';
import type { FrameLink, LinkOwner, LinkSet } from './linkTab.js';
import type { LinksSlice } from './linksSlice.js';
import { lightScheme } from '../shell/scheme.js';

/** Must match the key-derived ID verified by extensions/chrome/src/test/manifest.test.ts. */
export const IFRAME_EXTENSION_ID = BROWSER_EXTENSION_ID;
export const IFRAME_RENEW_MS = 30_000;
/** How many refused addresses in a row a link tab follows without a page shown between them: a sign-in can pass several sites, and a loop must end. */
export const FOLLOW_MAX = 5;

/** Posts to the extension's host page, this page's parent when the host shows it. */
export function postToHost(message: PageMessage): void {
  window.parent.postMessage(message, `chrome-extension://${IFRAME_EXTENSION_ID}`);
}
/** What the page reads of the browser to tell whether it can install the extension: its user agent string and, where it has them, its client hints. */
export interface BrowserIdentity {
  userAgent: string;
  userAgentData?: { brands?: ReadonlyArray<{ brand: string }>; mobile?: boolean; platform?: string } | undefined;
  /** Whether any pointer is fine, a mouse or touchpad (`(any-pointer: fine)`); left out where unknown. */
  finePointer?: boolean;
}

/**
 * Whether this browser can install the Volant Code extension that embedded link tabs need: Chromium on a
 * desktop, as Chrome and Edge on Windows, macOS, Linux and ChromeOS. Safari, Firefox, every iOS and iPadOS browser and Chromium on Android cannot.
 * Read from User-Agent Client Hints where the browser has them (Chromium in a secure context), else from the user agent string; an iPad's Safari
 * names itself a Mac but never Chrome. Chrome on Android in desktop mode, the default on large tablets, names itself desktop Linux in both, so a
 * Linux browser counts only with a fine pointer, a mouse or touchpad, which a desktop has and a tablet seldom does.
 */
export function canInstallExtension(browser: BrowserIdentity): boolean {
  const hints = browser.userAgentData;
  const hinted = hints?.brands !== undefined && hints.brands.length > 0;
  const linux = hinted ? hints.platform === 'Linux' : /\bLinux\b/.test(browser.userAgent) && !/\bCrOS\b/.test(browser.userAgent);

  if (linux && browser.finePointer === false) {
    return false;
  }

  if (hinted) {
    return hints.brands!.some(({ brand }) => brand === 'Chromium') && hints.mobile !== true && hints.platform !== 'Android';
  }

  return /\bChrom(?:e|ium)\/\d/.test(browser.userAgent) && !/Android|Mobile|iPhone|iPad|iPod|CriOS|EdgiOS|FxiOS/.test(browser.userAgent);
}

/** What of the page draws over the website frame: the layers to cut out of it, and a modal backdrop's darkening, 0 to 1. */
export interface FrameCover extends FrameLayers {
  /** The frame cannot show: an opaque backdrop or more layers than the host takes. */
  hide: boolean;
}

const overlaps = (a: DOMRect, b: DOMRect): boolean => a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** A CSS color's alpha, as getComputedStyle gives it; 1 for one it cannot read, so an unknown backdrop hides the frame. */
export function colorAlpha(color: string): number {
  if (color === 'transparent') return 0;
  const match = /^rgba?\(([^)]*)\)$/.exec(color.trim());
  if (match === null) return 1;
  const parts = match[1]!.split(/[\s,/]+/).filter((part) => part !== '');
  if (parts.length === 3) return 1;
  const alpha = parts[3]!.endsWith('%') ? parseFloat(parts[3]!) / 100 : parseFloat(parts[3]!);
  return Number.isFinite(alpha) ? Math.min(1, Math.max(0, alpha)) : 1;
}

/**
 * What of the page covers the website frame's `slot`: each of `layers` that overlaps it becomes a hole, and each of `backdrops` that does makes
 * the frame modal and darkens it by the backdrop's alpha. A nearly opaque backdrop, as the phone's full-screen dialogs have, hides the frame.
 */
export function frameCover(slot: DOMRect, layers: Iterable<Element>, backdrops: Iterable<Element>, modal = false): FrameCover {
  let clear = 1;
  for (const backdrop of backdrops) {
    if (!overlaps(backdrop.getBoundingClientRect(), slot)) continue;
    modal = true;
    clear *= 1 - colorAlpha(getComputedStyle(backdrop).backgroundColor);
  }
  const holes: FrameHole[] = [];
  for (const layer of new Set(layers)) {
    const box = layer.getBoundingClientRect();
    if (!overlaps(box, slot)) continue;
    holes.push({ left: box.left, top: box.top, width: box.width, height: box.height, radius: parseFloat(getComputedStyle(layer).borderTopLeftRadius) || 0 });
  }
  const dim = Math.round((1 - clear) * 1000) / 1000;
  return { holes: holes.slice(0, FRAME_HOLES_MAX), dim, modal, hide: dim > 0.9 || holes.length > FRAME_HOLES_MAX };
}

export interface IframeBrowserDeps {
  /** The link tabs' slice, which holds the tabs and what the extension answered. */
  tabs: LinksSlice;
  send(message: Record<string, unknown>): Promise<unknown>;
  external(url: string): void;
  now(): number;
  /** The work items that are Done, whose frames end once another work item shows. */
  done(): ReadonlySet<number>;
}

/**
 * The website frame: asks the extension to embed the link tabs' sites, keeps one frame across redraws and tells the extension's host where it
 * shows and which work items left keep their documents. The tabs and the extension's answers are the link tabs' slice's.
 */
export class IframeBrowser {
  #enabled = false;
  #generation = 0;
  #requestedSites = '';
  /**
   * The addresses typed in the followed row's address bars, and one of each other site its link tabs went to: the extension embeds their sites
   * too, for as long as the row is followed.
   */
  readonly #typed = new Set<string>();
  /** Per link tab, the address to load once the extension embeds its site: a typed one, or with `follows` one the tab went to and was refused. */
  readonly #visits = new Map<string, { readonly to: string; readonly follows: boolean }>();
  /** Per link tab, the refused addresses it followed since it last showed a page or took a typed address. */
  readonly #followed = new Map<string, number>();
  /** Every address whose site the extension embeds. */
  #urls(): string[] { return [...new Set([...this.tabs.map((link) => link.url), ...this.#typed])]; }
  #sites(): string { return JSON.stringify([...new Set(this.#urls().map((url) => new URL(url).host))].sort()); }
  #sync(): void {
    const sites = this.#sites();
    if (this.#hosted && this.#enabled && sites !== this.#requestedSites) { this.#requestedSites = sites; this.deps.tabs.newSites(); void this.renew(); }
  }
  #slot: HTMLElement | null = null;
  #seq = 0;
  readonly #epoch = crypto.randomUUID();
  /** Whether the host keeps the frames of work items left: it names the work item of a location, as an extension from 0.0.4 on does. */
  #keeps = false;
  readonly #hosted = window.parent !== window;
  constructor(private readonly deps: IframeBrowserDeps) {}
  get ready(): boolean {
    return this.deps.tabs.ready();
  }
  /** Whether a link opens in its tab: the extension answered. */
  get available(): boolean { return this.deps.tabs.available(); }
  /** Whether the extension's host shows this page, the only place a link tab shows its website. */
  get hosted(): boolean { return this.#hosted; }
  /** What the host is told the tabs are of, a number it only tells frames apart by (`frames` in linksSlice.ts). */
  #hostItem(): number | null { return this.deps.tabs.frames(); }
  get tabs(): readonly FrameLink[] { return this.deps.tabs.tabs(); }
  get selected(): string { return this.deps.tabs.selected(); }
  follow(row: PageRow | null, review = false): void {
    if (this.deps.tabs.follow(row, review, this.#keeps ? this.deps.now() : null)) {
      const item = this.#hostItem();
      this.#forgetTyped();
      // This report names no work item, so the one shown next is named to keep, or the host removes its frames just before it shows them.
      this.#discardFrame(item === null ? this.#keep() : [...this.#keep(), item]);
    }
    this.#sync();
  }
  /**
   * Selects a link tab of the work item's without the extension, which cannot show it: its pane offers it in a browser tab (`draw`). False for a
   * link the work item has no tab for.
   */
  select(url: string): boolean {
    return this.deps.tabs.select(url);
  }
  /** The link tabs of `item` as they are, or as left when it is not the one followed; null for one never followed. */
  kept(item: number): LinkSet | null {
    return this.deps.tabs.kept(item);
  }
  /** Puts back a work item's link tabs, now for the one followed, else once it is followed. */
  restore(item: number, set: LinkSet): void {
    if (this.deps.tabs.restore(item, set)) this.#sync();
  }
  /** Closes a link tab; the page's draw that follows tells the host where the frame shows now. */
  close(url: string): void {
    this.deps.tabs.close(url);
    this.#sync();
    this.deps.tabs.closed();
  }
  configure(enabled: boolean): void {
    if (this.#enabled === enabled) return;
    this.#enabled = enabled;
    this.#generation++;
    this.#requestedSites = '';
    this.deps.tabs.connecting();
    this.#discard();
    if (enabled) void this.renew();
    else void this.deps.send({ type: 'iframe-disable' }).catch(() => undefined);
  }
  async renew(): Promise<void> {
    if (!this.#enabled || this.deps.tabs.asking()) return;
    this.deps.tabs.asks(true);
    const generation = this.#generation;
    const sites = this.#sites();
    const urls = this.#urls();
    let reply: { ok?: unknown; error?: unknown } | null = null;
    try {
      reply = (await this.deps.send(this.#hosted ? { type: 'iframe-enable', urls } : { type: 'iframe-check' })) as { ok?: unknown; error?: unknown } | null;
    } catch {
      /* Extension absent or reloading. */
    }
    this.deps.tabs.asks(false);
    if (generation !== this.#generation) {
      if (this.#enabled) void this.renew();
      return;
    }
    if (this.#hosted && sites !== this.#sites()) { void this.renew(); return; }
    this.#requestedSites = sites;
    const ok = reply?.ok === true;
    this.deps.tabs.answered(ok, ok ? '' : String(reply?.error ?? t('tabs.extension.install.error')));
    this.#settleVisits(ok);
  }
  /**
   * Loads each address waiting for the extension's answer, unless its tab closed meanwhile, or for one the tab follows, went elsewhere; a refusal,
   * which the pane shows, drops them.
   */
  #settleVisits(ok: boolean): void {
    const visits = [...this.#visits];
    this.#visits.clear();
    if (!ok) return;
    for (const [url, { to, follows }] of visits) {
      if (this.tabs.some((link) => link.url === url) && (!follows || this.#refusedAt(url, to))) this.go(url, to);
    }
  }
  #refusedAt(url: string, at: string): boolean {
    const location = this.deps.tabs.location(url);
    return location !== null && location.refused && location.controls?.loading !== true && location.at === at;
  }
  #forgetTyped(): void {
    this.#typed.clear();
    this.#visits.clear();
    this.#followed.clear();
  }
  /** The operator moves link tab `url`'s frame: an address it was to follow no longer loads. */
  #stopFollowing(url: string): void {
    if (this.#visits.get(url)?.follows === true) this.#visits.delete(url);
  }
  /** Lets go of the tabs, kept for when their work item is followed again, as after the host's reconnect, which discards the frame. */
  #discard(): void {
    this.deps.tabs.leave();
    this.#forgetTyped();
    this.#discardFrame();
  }
  /** The work items left whose frames the host keeps now. */
  #keep(): number[] { return this.deps.tabs.retire(this.deps.now(), this.deps.done); }
  /** The page shows another environment's work items, whose IDs can be the same: every frame goes, but a followed pool ticket's. */
  forgetItems(): void {
    this.deps.tabs.forgetItems();
    if (this.deps.tabs.item() === null) this.#discardFrame();
  }
  /** Takes the shown frame down; those of the work items in `keep` stay loaded. */
  #discardFrame(keep: number[] = this.#keep()): void {
    if (this.#hosted) postToHost({ type: 'volant-iframe', epoch: this.#epoch, seq: ++this.#seq, title: document.title, item: null, tabs: [], keep, scheme: lightScheme().matches ? 'light' : 'dark' });
  }
  requireReload(): void {
    this.configure(false);
    this.deps.tabs.reloadNeeded();
  }
  /** Opens a link in its tab, adding one named `name` (`frameLink`) for a link the work item has none for; false without the extension. */
  open(url: string, item: LinkOwner | null = this.deps.tabs.item(), name = ''): boolean {
    if (!this.available || !frameUrl(url)) return false;
    this.deps.tabs.open(url, item, name);
    this.#sync();
    return true;
  }
  /**
   * The extension's host said where link tab `url`'s frame is. A tab may go to any site, by a link, a redirect or a sign-in (operator decision
   * 2026-12-28): the extension embeds the site it is on from then on, and a page refused for its framing limits loads again once it does. `item`
   * is the work item the frame is of, left out by an extension before 0.0.4; one of a work item left since is not taken.
   */
  located(url: string, at: string, refused: boolean, error: string | null = null, controls: FrameControls | null = null, item?: number | null): void {
    if (item !== undefined) {
      this.#keeps = true;
      if (item !== this.#hostItem()) return;
    }
    this.deps.tabs.located(url, at, refused, error, controls);
    if (!this.#hosted || !this.#enabled || controls?.loading === true || !this.tabs.some((link) => link.url === url)) return;
    if (!refused) {
      this.#followed.delete(url);
      if (!this.#urls().some((one) => new URL(one).host === new URL(at).host)) this.#embed(at);
      return;
    }
    const followed = this.#followed.get(url) ?? 0;
    if (error !== 'net::ERR_BLOCKED_BY_RESPONSE' || this.#visits.has(url) || followed === FOLLOW_MAX) return;
    this.#followed.set(url, followed + 1);
    this.#visits.set(url, { to: at, follows: true });
    this.#embed(at);
  }
  /** Has the extension embed `address`'s site too, with the website shown meanwhile. */
  #embed(address: string): void {
    this.#typed.add(address);
    // `follow` then does not take the frame down for the new site; an ask already under way asks again for it, or answers for it.
    this.#requestedSites = this.#sites();
    void this.renew();
  }
  /** Loads `to`, an address the operator typed, in link tab `url`'s frame, once the extension embeds its site, as it does a link's. */
  visit(url: string, to: string): void {
    if (!this.#hosted) return;
    this.#followed.delete(url);
    this.#visits.set(url, { to, follows: false });
    this.#embed(to);
  }
  /** Goes back or forward in link tab `url`'s frame, or reloads or stops its page, for an extension that says its `FrameControls`. */
  step(url: string, step: FrameStep): void {
    this.#stopFollowing(url);
    if (this.#hosted) postToHost({ type: 'volant-iframe-step', url, step });
  }
  /** Loads `to` in link tab `url`'s frame, as the address bar's Back to the link does, and its Reload with an extension before 0.0.3. */
  go(url: string, to: string): void {
    this.#stopFollowing(url);
    if (this.#hosted) postToHost({ type: 'volant-iframe-go', url, to });
  }
  /** The slot the Browser pane gives the website frame while it shows one (`BrowserPane`), or null once it shows none. */
  slot(element: HTMLElement | null): void {
    this.#slot = element;
  }
  /**
   * Asks the extension to open Volant Code in its host page, or bring the open one to the front, as More actions' Open in the extension does;
   * resolves to why it could not, or null.
   */
  async launch(): Promise<string | null> {
    try {
      const answer = (await this.deps.send({ type: 'iframe-launch', workItemId: null, url: null })) as { ok?: unknown; error?: unknown } | null;
      return answer?.ok === true ? null : String(answer?.error ?? t('tabs.extension.unreachable.error'));
    } catch {
      return t('tabs.extension.unreachable.error');
    }
  }
  /** Where the website frame's slot lies on the page, while it is in the page, for the layers that would draw under the sibling frame. */
  slotRect(): DOMRect | null {
    return this.#slot?.isConnected === true ? this.#slot.getBoundingClientRect() : null;
  }
  /**
   * Reports the tabs to the extension's host, which owns a sibling frame so websites have an extension top-level page for its cookie exemptions.
   * With `cover`, the layers over the slot, the selected tab shows there; null shows none.
   */
  place(cover: FrameCover | null): void {
    if (!this.#hosted) return;
    const rect = cover !== null && !cover.hide && this.ready && this.#slot?.isConnected === true ? this.#slot.getBoundingClientRect() : null;
    const tabs: FrameReport = { type: 'volant-iframe', epoch: this.#epoch, seq: ++this.#seq, title: document.title, item: this.#hostItem(), tabs: this.tabs.map((link) => link.url), keep: this.#keep(), scheme: lightScheme().matches ? 'light' : 'dark' };
    const location = this.deps.tabs.location(this.selected);
    // An extension before 0.0.3, which says no `controls`, zooms nothing.
    const zoom = location === null || location.controls === null ? 1 : this.deps.tabs.zoom(location.at);
    postToHost(rect === null || cover === null ? tabs : { ...tabs, ...(zoom === 1 ? {} : { zoom }), url: this.selected, left: rect.left, top: rect.top, width: rect.width, height: rect.height, holes: cover.holes, dim: cover.dim, modal: cover.modal });
  }
  dispose(): void {
    this.configure(false);
    this.#discard();
  }
}
