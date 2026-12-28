import type { FramePlace } from '@volant/shared/routes/embedding';

/**
 * What a frame did, from the browser's navigation events (`chrome.webNavigation`): it began to load a page, showed one (`adds`: as a new history
 * entry), moved within its page (`pushState`, `replaceState`, a fragment), failed or gave up a load, or finished loading.
 */
export type FrameEvent =
  | { readonly type: 'begins' }
  | { readonly type: 'shows'; readonly adds: boolean }
  | { readonly type: 'moves'; readonly adds: boolean }
  | { readonly type: 'fails'; readonly error: string }
  | { readonly type: 'ends' };

/**
 * A link tab's own history and where its frame is. The browser keeps one history for all of a tab's frames: a sandboxed frame's `history.back()`
 * does nothing once another link tab went on, and the host's could move another tab or the page. So the host lists each frame's pages and loads
 * one again in place, which does not bring back a form's text.
 */
export class FrameHistory {
  #entries: string[] = [];
  #at = -1;
  /** The load the host started, whose entry the list takes only once it shows or fails: `index` the entry it goes to, null for a new one. */
  #started: { readonly url: string; readonly index: number | null; begun: boolean } | null = null;
  /** The page being loaded; null for none. */
  #loading: string | null = null;
  #shown: { readonly at: string; readonly error?: string } | null = null;

  /** Where the frame is; null before its first load. */
  place(): FramePlace | null {
    return this.#shown === null ? null : { at: this.#shown.at, refused: this.#shown.error !== undefined, ...(this.#shown.error === undefined ? {} : { error: this.#shown.error }), back: this.#at > 0, forward: this.#at < this.#entries.length - 1, loading: this.#loading !== null };
  }

  /** The host loads `url` in the frame: again when the frame is on it, else as a new entry. */
  loads(url: string): void {
    // The browser's events give an address in its parsed form.
    const parsed = new URL(url).href;
    this.#started = { url: parsed, index: parsed === this.#entries[this.#at] ? this.#at : null, begun: false };
  }

  /** The host goes one entry back (-1) or forward (1): the address to load, or null at that end. */
  steps(by: -1 | 1): string | null {
    const index = this.#at + by;
    const url = this.#entries[index];
    if (url === undefined) return null;
    this.#started = { url, index, begun: false };
    return url;
  }

  /** The host stopped the load. `blank`: it had to empty the frame, so Reload is to load the page that was being loaded. */
  stops(blank: boolean): void {
    if (blank && this.#loading !== null) this.#shown = { at: this.#loading };
    this.#started = null;
    this.#loading = null;
  }

  event(url: string, event: FrameEvent): void {
    switch (event.type) {
      case 'begins':
        if (this.#started !== null) {
          if (!this.#started.begun && this.#started.url === url) this.#started.begun = true;
          else this.#started = null;
        }
        this.#loading = url;
        this.#shown ??= { at: url };
        return;
      case 'shows':
        this.#enter(url, event.adds, this.#started?.begun === true);
        this.#shown = { at: url };
        return;
      case 'moves':
        // A load the host started that only changes the fragment begins no load.
        this.#enter(url, event.adds, this.#started?.begun === false && this.#started.url === url);
        this.#shown = { at: url };
        return;
      case 'fails':
        // Given up, as when a newer load replaced it, whose own beginning comes after this, or for a download: the page before still shows.
        if (event.error === 'net::ERR_ABORTED') {
          if (this.#started?.begun === true) this.#started = null;
        } else {
          this.#enter(url, true, this.#started?.begun === true);
          this.#shown = { at: url, error: event.error };
        }
        this.#loading = null;
        return;
      case 'ends':
        this.#loading = null;
    }
  }

  /** Takes `url` into the list: at the entry the host's own load goes to (`started`), else as the page's own navigation. */
  #enter(url: string, adds: boolean, started: boolean): void {
    const index = started ? this.#started!.index : null;
    if (started) this.#started = null;

    if (index !== null) {
      this.#at = index;
      this.#entries[index] = url;
    } else if (url === this.#entries[this.#at]) {
      return;
    } else if (adds || started || this.#at === -1) {
      this.#entries.splice(this.#at + 1, Infinity, url);
      this.#at++;
    } else {
      // Chrome reports the page's own history.back() as it does a replaced entry, so an address the list has is taken as a move to it.
      const back = this.#entries.lastIndexOf(url, this.#at);
      const forward = this.#entries.indexOf(url, this.#at);
      const nearest = back === -1 || (forward !== -1 && forward - this.#at < this.#at - back) ? forward : back;

      if (nearest === -1) this.#entries[this.#at] = url;
      else this.#at = nearest;
    }
  }
}
