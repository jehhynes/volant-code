import { FRAME_EPOCH_MAX, FRAME_STEPS, FRAME_TITLE_MAX, framePlacement, frameUrl } from '@volant/shared/routes/embedding';
import type { FramePlacement, FrameStep, HostMessage, PageMessage } from '@volant/shared/routes/embedding';
import type { FrameEvent, FrameHistory } from './frameHistory.js';

export interface HostControllerDeps {
  origin: string;
  appWindow(): unknown;
  now(): number;
  show(view: FramePlacement | null): void;
  title(value: string): void;
  /** Takes the work item shown, its links and the work items kept; true when kept frames show again (`IframeFrames.reconcile`). */
  reconcile(workItemId: number | null, urls: string[], keep: readonly number[]): boolean;
  /** Posts to the page. */
  tell(message: HostMessage): void;
  leave(): void;
  viewport(): { width: number; height: number };
  /** The color scheme the page shows, which the host's frames take; null for a page that names none. */
  scheme?(value: 'light' | 'dark' | null): void;
  /** Takes a navigation event of a frame; the link tab of the work item shown it is of, or null (`IframeFrames.moved`). */
  moved(frameId: number, url: string, event: FrameEvent): string | null;
  /** The history of link tab `url`'s frame, or null with no such frame (`IframeFrames.history`). */
  history(url: string): FrameHistory | null;
  /** Goes back or forward in link tab `url`'s frame, or reloads or stops its page (`IframeFrames.step`). */
  step(url: string, step: FrameStep): void;
  /** Loads `to` in link tab `url`'s frame in place of its page; false with no such frame (`IframeFrames.go`). */
  go(url: string, to: string): boolean;
}
/** Only the authenticated Volant Code child can control the sibling frame. */
export class IframeHostController {
  #allowed = false;
  #reported = 0;
  #seq = -1;
  #epoch = '';
  #workItemId: number | null = null;
  #oldEpochs = new Set<string>();
  constructor(private readonly deps: HostControllerDeps) {}
  allow(): void {
    if (this.#allowed) return;
    this.#allowed = true;
    this.#reported = this.deps.now();
  }
  block(): void {
    this.#allowed = false;
    this.deps.show(null);
  }
  message(event: { source: unknown; origin: string; data: unknown }): boolean {
    if (
      !this.#allowed ||
      event.source === null ||
      event.source !== this.deps.appWindow() ||
      event.origin !== this.deps.origin ||
      typeof event.data !== 'object' ||
      event.data === null
    )
      return false;
    const data = event.data as Record<string, unknown>;
    const is = (type: PageMessage['type']): boolean => data['type'] === type;
    if (is('volant-iframe-disabled')) {
      this.deps.show(null);
      this.deps.leave();
      return true;
    }
    if (is('volant-iframe-go')) return frameUrl(data['url'], this.deps.origin) && frameUrl(data['to'], this.deps.origin) && this.deps.go(data['url'], data['to']);
    if (is('volant-iframe-step')) {
      const { url, step } = data;
      if (!frameUrl(url, this.deps.origin) || !FRAME_STEPS.includes(step as FrameStep)) return false;
      this.deps.step(url, step as FrameStep);
      return true;
    }
    if (!is('volant-iframe')) return false;
    const seq = data['seq'], epoch = data['epoch'];
    if (typeof epoch !== 'string' || epoch.length < 1 || epoch.length > FRAME_EPOCH_MAX || this.#oldEpochs.has(epoch) || !Number.isSafeInteger(seq) || (epoch === this.#epoch && (seq as number) <= this.#seq)) return false;
    // The message's `item` field is the work item the page shows.
    const workItemId = data['item'];
    const tabs = data['tabs'];
    if (!(workItemId === null || (Number.isSafeInteger(workItemId) && (workItemId as number) > 0)) || !Array.isArray(tabs) || new Set(tabs).size !== tabs.length || !tabs.every((url) => frameUrl(url, this.deps.origin))) { this.deps.show(null); return false; }
    if (data['url'] !== undefined && (!frameUrl(data['url'], this.deps.origin) || !tabs.includes(data['url']))) { this.deps.show(null); return false; }
    const { width, height } = this.deps.viewport();
    const placement = framePlacement(data, width, height, this.deps.origin);
    if (data['url'] !== undefined && placement === null) { this.deps.show(null); return false; }
    if (epoch !== this.#epoch) {
      if (this.#epoch !== '') this.#oldEpochs.add(this.#epoch);
      this.#epoch = epoch;
      // Another page instance can show another environment, whose work items can have the same IDs.
      this.deps.reconcile(null, [], []);
    }
    this.#seq = seq as number;
    this.#workItemId = workItemId as number | null;
    const keep = Array.isArray(data['keep']) ? data['keep'].filter((item): item is number => Number.isSafeInteger(item)) : [];
    if (this.deps.reconcile(this.#workItemId, tabs as string[], keep)) {
      // The frames may have moved while the page followed another work item.
      for (const url of tabs as string[]) {
        const place = this.place(url);
        if (place !== null) this.deps.tell(place);
      }
    }
    this.#reported = this.deps.now();
    if (typeof data['title'] === 'string' && data['title'].length <= FRAME_TITLE_MAX) this.deps.title(data['title']);
    this.deps.scheme?.(data['scheme'] === 'light' || data['scheme'] === 'dark' ? data['scheme'] : null);
    this.deps.show(placement);
    return true;
  }
  /**
   * A navigation in the host's tab (`chrome.webNavigation`): for a link tab's frame, where it is now, for the page, also while the host is
   * blocked, so the page knows once the frame shows again; null for another frame or an address a frame may not load.
   */
  located(frameId: number, url: string, event: FrameEvent): HostMessage | null {
    if (!frameUrl(url, this.deps.origin)) return null;
    const link = this.deps.moved(frameId, url, event);
    return link === null ? null : this.place(link);
  }
  /** Where link tab `url`'s frame is, for the page; null before its first load. */
  place(url: string): HostMessage | null {
    const place = this.deps.history(url)?.place() ?? null;
    return place === null ? null : { type: 'volant-iframe-location', url, item: this.#workItemId, ...place };
  }
  tick(): void {
    if (this.#allowed && this.deps.now() - this.#reported > 15_000) this.deps.show(null);
  }
}
