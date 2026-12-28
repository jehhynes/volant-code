// The Browser pane: in the extension's host, the address bar and the slot the host shows the website frame over, or, without the extension,
// the link offered in a browser tab and the extension's download.
import type { PageRow, SourceIcon } from '@volant/shared/routes/listHeaderRoutes';
import type { VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { IframeBrowser } from './iframeBrowser.js';
import { frameUrl, typedAddress } from './linkTab.js';
import type { FrameLink } from './linkTab.js';
import type { FrameLocation, LinksSlice } from './linksSlice.js';
import { LinkIcon } from './linkTabs.js';
import { CopyButton } from '../shell/copyButton.js';
import { copyText } from '../shell/clipboard.js';

/** What the Browser pane reads and does: the website frame, the links slice's extension answers, and the commands its buttons run. */
export interface BrowserPaneProps {
  iframe: Pick<IframeBrowser, 'ready' | 'hosted' | 'tabs' | 'selected' | 'follow' | 'slot' | 'renew' | 'go' | 'visit'>;
  links: Pick<LinksSlice, 'note' | 'reload' | 'asking' | 'drawn' | 'location'>;
  /** The row whose link tabs show: the work item's, or a pool ticket's; and whether its review links show. */
  row: PageRow | null;
  review: boolean;
  /** Opens a link in a browser tab. */
  external(url: string): void;
  /** Offers the extension's download. */
  getExtension(): void;
  /** The source kinds' declared logos by kind, for the address bar's link icon. */
  icons(): Readonly<Record<string, SourceIcon>>;
}

/**
 * The Browser pane for `row`: once the extension answered, the website frame's slot, which the pane gives the frame while it shows; before
 * that, why the frame cannot show, with the link in a browser tab, the extension's download and Retry, or Reload page once the page must reload.
 */
export function BrowserPane({ iframe, links, row, review, external, getExtension, icons }: BrowserPaneProps): VNode {
  const ready = iframe.ready;

  // The tabs follow the row shown, and a link opened for it is selected.
  useLayoutEffect(() => {
    if (ready) {
      iframe.follow(row, review);
      links.drawn();
    }
  });

  if (!ready) {
    const url = iframe.selected;
    const reload = links.reload();

    return (
      <>
        <p class="empty">{links.note()}</p>
        <div class="iframe-actions">
          {!reload && frameUrl(url) ? (
            <button type="button" onClick={() => external(url)}>
              Open in a browser tab
            </button>
          ) : null}
          {reload ? null : (
            <button type="button" onClick={getExtension}>
              Get the browser extension
            </button>
          )}
          <button
            type="button"
            aria-busy={links.asking() ? 'true' : undefined}
            onClick={(event) => {
              if (!links.reload()) return void iframe.renew();

              event.currentTarget.setAttribute('aria-busy', 'true');
              location.reload();
            }}
          >
            {reload ? 'Reload page' : 'Retry'}
          </button>
        </div>
      </>
    );
  }

  const link = iframe.hosted ? iframe.tabs.find((one) => one.url === iframe.selected) : undefined;

  return (
    <section class={iframe.hosted ? 'iframe-browser hosted' : 'iframe-browser'}>
      {link === undefined ? null : <AddressBar key={link.url} link={link} location={links.location(link.url)} icons={icons()} go={(to) => iframe.go(link.url, to)} visit={(to) => iframe.visit(link.url, to)} external={external} />}
      <Slot iframe={iframe} />
    </section>
  );
}

/** The address that loads `url` again: going to the same address with a `#fragment` only scrolls to it, so Reload goes without the fragment. */
const reloaded = (url: string): string => {
  const page = new URL(url);

  page.hash = '';
  return page.href;
};

/** Whether two URLs name the same page once parsed, so a host's case or a default port is no move. */
const samePage = (a: string, b: string): boolean => new URL(a).href === new URL(b).href;

/**
 * The address bar over a link tab's website: the page its frame shows now (`Address`); then Back to the link once the frame left it, Reload,
 * Copy and Open in browser. Where the frame could not show a page, a warning mark stands for the link's icon and a labeled Open in browser opens
 * that page. Without `location`, from an extension that does not say, it shows the link with Copy and Open in browser.
 */
function AddressBar({ link, location, icons, go, visit, external }: { link: FrameLink; location: FrameLocation | null; icons: Readonly<Record<string, SourceIcon>>; go(to: string): void; visit(to: string): void; external(url: string): void }): VNode {
  const at = location?.at ?? link.url;
  const failed = location?.refused === true;

  return (
    <div class="artifact-head address-bar">
      {failed ? <span class="codicon codicon-warning address-warning" role="img" aria-label="Did not load"></span> : <LinkIcon link={link} icons={icons} />}
      <Address at={at} visit={visit} />
      {failed ? <span class="address-note">Did not load</span> : null}
      {failed ? (
        <button class="address-open emphasis" type="button" onClick={() => external(at)}>
          Open in browser
        </button>
      ) : null}
      <span class="file-tools">
        {location === null || samePage(at, link.url) ? null : <BarButton icon="home" label="Back to the link" onClick={() => go(link.url)} />}
        {location === null ? null : <BarButton icon="refresh" label="Reload" onClick={() => go(reloaded(at))} />}
        <CopyButton class="icon" label="Copy link" onCopy={() => copyText(at)} />
        {failed ? null : <BarButton icon="link-external" label="Open in browser" onClick={() => external(at)} />}
      </span>
    </div>
  );
}

/**
 * The address shown: its host in the text color and the rest muted, cut at its end and whole in the tooltip, with the scheme only for HTTP. A
 * press makes it a field with the whole URL selected, to copy or to type another: Enter loads it, and Escape, or leaving it unchanged, ends the
 * edit. Changed text stays when the focus leaves, as when the operator copies the rest from another window.
 */
function Address({ at, visit }: { at: string; visit(to: string): void }): VNode {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The address as the edit began. */
  const before = useRef(at);
  const field = useRef<HTMLInputElement>(null);
  const editing = text !== null;
  const end = (): void => {
    setText(null);
    setError(null);
  };

  useLayoutEffect(() => {
    if (editing) field.current?.select();
  }, [editing]);

  if (!editing) {
    const url = new URL(at);
    const scheme = url.protocol === 'http:' ? 'http://' : '';
    const rest = `${url.pathname}${url.search}${url.hash}`;

    return (
      <button
        type="button"
        class="address"
        data-tip={`${scheme}${url.host}${rest}`}
        onClick={() => {
          before.current = at;
          setText(at);
        }}
      >
        {scheme}
        <span class="address-host">{url.host}</span>
        {rest}
      </button>
    );
  }

  return (
    <>
      <input
        ref={field}
        class="address"
        type="text"
        inputMode="url"
        aria-label="Address"
        aria-invalid={error === null ? undefined : 'true'}
        autocomplete="off"
        spellcheck={false}
        value={text}
        onInput={(event) => {
          setText(event.currentTarget.value);
          setError(null);
        }}
        onBlur={() => {
          if (text === before.current) end();
        }}
        onKeyDown={(event) => {
          if (event.isComposing) return;

          if (event.key === 'Escape') {
            event.stopPropagation();
            end();
          } else if (event.key === 'Enter') {
            const to = typedAddress(text);

            if (to === null) return setError('Not a web address');
            if (!frameUrl(to)) return setError('This address cannot open in a tab');
            visit(to);
            end();
          }
        }}
      />
      {error === null ? null : <span class="address-error" role="alert">{error}</span>}
    </>
  );
}

function BarButton({ icon, label, onClick }: { icon: string; label: string; onClick(): void }): VNode {
  return (
    <button class="icon" type="button" data-tip={label} aria-label={label} onClick={onClick}>
      <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
    </button>
  );
}

/** The website frame's slot, given to the frame while it is on the page. */
function Slot({ iframe }: { iframe: Pick<IframeBrowser, 'slot'> }): VNode {
  const slot = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    iframe.slot(slot.current);
    return () => iframe.slot(null);
  }, []);

  return <div class="iframe-slot" ref={slot}></div>;
}
