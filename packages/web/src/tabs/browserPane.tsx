// The Browser pane: in the extension's host, the address bar and the slot the host shows the website frame over, or, without the extension,
// the link offered in a browser tab and the extension's download.
import { FRAME_ZOOMS } from '@volant/shared/routes/embedding';
import type { FrameStep } from '@volant/shared/routes/embedding';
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
import { MenuButton, MenuRow } from '../shell/menu.js';

/** What the Browser pane reads and does: the website frame, the links slice's extension answers, and the commands its buttons run. */
export interface BrowserPaneProps {
  iframe: Pick<IframeBrowser, 'ready' | 'hosted' | 'tabs' | 'selected' | 'follow' | 'slot' | 'renew' | 'go' | 'step' | 'visit'>;
  links: Pick<LinksSlice, 'note' | 'reload' | 'asking' | 'drawn' | 'location' | 'zoom' | 'zoomTo'>;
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
      {link === undefined ? null : <AddressBar key={link.url} link={link} location={links.location(link.url)} links={links} icons={icons()} go={(to) => iframe.go(link.url, to)} step={(step) => iframe.step(link.url, step)} visit={(to) => iframe.visit(link.url, to)} external={external} />}
      <Slot iframe={iframe} />
    </section>
  );
}

/** Why a page did not load, by the browser's error code; an unknown one is named, and an extension before 0.0.3 gives none. */
function failure(error: string | null): string {
  switch (error) {
    case null:
      return 'Did not load';
    case 'net::ERR_BLOCKED_BY_RESPONSE':
      return 'Refused here';
    case 'net::ERR_NAME_NOT_RESOLVED':
      return 'Address not found';
    case 'net::ERR_CONNECTION_REFUSED':
      return 'Connection refused';
    case 'net::ERR_INTERNET_DISCONNECTED':
      return 'Offline';
    case 'net::ERR_TIMED_OUT':
    case 'net::ERR_CONNECTION_TIMED_OUT':
      return 'Timed out';
    default:
      return error.startsWith('net::ERR_CERT_') ? 'Certificate not trusted' : `Did not load (${error.replace('net::', '')})`;
  }
}

/** For an extension before 0.0.3, the address that loads `url` again: going to the same address with a `#fragment` only scrolls to it, so Reload goes without the fragment. */
const reloaded = (url: string): string => {
  const page = new URL(url);

  page.hash = '';
  return page.href;
};

/** Whether two URLs name the same page once parsed, so a host's case or a default port is no move. */
const samePage = (a: string, b: string): boolean => new URL(a).href === new URL(b).href;

/**
 * The address bar over a link tab's website: Back, Forward and Reload, which is Stop while a page loads; the page its frame shows now
 * (`Address`); then Copy, Open in browser and the rest in one menu (`MoreMenu`). Where the frame could not show a page, a warning mark
 * stands for the link's icon, with the reason, and a labeled Open in browser opens that page. An extension before 0.0.3 has no Back, Forward and
 * Stop, and without `location`, before the extension says where the frame is, there is no Reload either.
 */
function AddressBar({ link, location, links, icons, go, step, visit, external }: { link: FrameLink; location: FrameLocation | null; links: Pick<LinksSlice, 'zoom' | 'zoomTo'>; icons: Readonly<Record<string, SourceIcon>>; go(to: string): void; step(step: FrameStep): void; visit(to: string): void; external(url: string): void }): VNode {
  const at = location?.at ?? link.url;
  const controls = location?.controls ?? null;
  const loading = controls?.loading === true;
  const failed = location?.refused === true && !loading;
  const reason = failure(location?.error ?? null);

  return (
    <div class="artifact-head address-bar">
      {location === null ? null : (
        <span class="file-tools address-steps">
          {controls === null ? null : <BarButton icon="arrow-left" label="Back" disabled={!controls.back} onClick={() => step('back')} />}
          {controls === null ? null : <BarButton icon="arrow-right" label="Forward" disabled={!controls.forward} onClick={() => step('forward')} />}
          {loading ? <BarButton icon="close" label="Stop" onClick={() => step('stop')} /> : <BarButton icon="refresh" label="Reload" onClick={() => (controls === null ? go(reloaded(at)) : step('reload'))} />}
        </span>
      )}
      {loading ? <span class="codicon codicon-loading codicon-modifier-spin" role="img" aria-label="Loading"></span> : failed ? <span class="codicon codicon-warning address-warning" role="img" aria-label={reason}></span> : <LinkIcon link={link} icons={icons} />}
      <Address at={at} visit={visit} />
      {failed ? <span class="address-note" data-tip={reason}>{reason}</span> : null}
      {failed ? (
        <button class="address-open emphasis" type="button" aria-label="Open in browser" onClick={() => external(at)}>
          <span class="codicon codicon-link-external" aria-hidden="true"></span>
          <span class="address-open-label">Open in browser</span>
        </button>
      ) : null}
      <span class="file-tools">
        <CopyButton class="icon" label="Copy link" onCopy={() => copyText(at)} />
        {failed ? null : <BarButton icon="link-external" label="Open in browser" onClick={() => external(at)} />}
        <MoreMenu zoom={controls === null ? null : links.zoom(at)} zoomTo={(zoom) => links.zoomTo(at, zoom)} home={location === null || samePage(at, link.url) ? null : () => go(link.url)} />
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

/** The address bar's More actions: the site's page zoom, null for an extension that has none; Back to the link (`home`) once the frame left it. */
function MoreMenu({ zoom, zoomTo, home }: { zoom: number | null; zoomTo(zoom: number): void; home: (() => void) | null }): VNode | null {
  if (zoom === null && home === null) return null;

  const row = (icon: string, label: string, to: number | undefined, note?: string): VNode => <MenuRow icon={icon} label={label} note={note} disabled={to === undefined || to === zoom} onClick={() => zoomTo(to!)} />;

  return (
    <MenuButton as="span" look="icon" class="address-more" action="address-more" name="More actions" title="More actions" icon="ellipsis" menu="address-menu">
      {(close) => (
        <>
          {zoom === null ? null : (
            <>
              {row('zoom-in', 'Zoom in', FRAME_ZOOMS.find((one) => one > zoom))}
              {row('zoom-out', 'Zoom out', FRAME_ZOOMS.filter((one) => one < zoom).at(-1))}
              {row('discard', 'Reset zoom', 1, `${Math.round(zoom * 100)}%`)}
            </>
          )}
          {home === null ? null : (
            <MenuRow
              icon="home"
              label="Back to the link"
              action="address-home"
              onClick={() => {
                home();
                close(true);
              }}
            />
          )}
        </>
      )}
    </MenuButton>
  );
}

function BarButton({ icon, label, disabled = false, onClick }: { icon: string; label: string; disabled?: boolean; onClick(): void }): VNode {
  return (
    <button class="icon" type="button" data-tip={label} aria-label={label} disabled={disabled} onClick={onClick}>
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
