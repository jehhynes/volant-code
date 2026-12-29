// Open in new window for a Markdown document (fileView.tsx `FileHead`): the document as drawn, in a window of its own.

/**
 * Opens the Markdown document of the view whose Open in new window was pressed, as drawn, in a window of its own, with the page's styles and
 * without its buttons: a file tab's, an artifact's or the Changes tab's.
 */
export function openMarkdownWindow(button: HTMLElement): void {
  const shown = button.closest<HTMLElement>('.artifact-view, .diff-view');
  const doc = shown?.querySelector<HTMLElement>('.artifact-doc');

  if (shown === null || shown === undefined || doc === null || doc === undefined) {
    return;
  }

  const copy = doc.cloneNode(true) as HTMLElement;

  copy.querySelectorAll('.copy').forEach((button) => button.remove());
  // The window has no picture viewer, so its pictures are pictures, not buttons.
  copy.querySelectorAll<HTMLElement>('img[data-action="picture"]').forEach((node) => {
    for (const name of ['data-action', 'data-target', 'role', 'tabindex']) node.removeAttribute(name);
    node.parentElement?.classList.remove('thumb');
  });
  // A blob: document has no base for the page's own paths, so its pictures and links name the server in full.
  copy.querySelectorAll<HTMLElement>('[src^="/"], [href^="/"]').forEach((node) => {
    for (const name of ['src', 'href']) {
      const value = node.getAttribute(name);

      if (value?.startsWith('/') === true && !value.startsWith('//')) {
        node.setAttribute(name, `${location.origin}${value}`);
      }
    }

    node.removeAttribute('data-action');
  });
  // The window has no route in its address, so a link to a place in the document is a plain fragment link to an id there.
  copy.querySelectorAll<HTMLElement>('[data-anchor]').forEach((node) => (node.id = node.dataset['anchor']!));
  copy.querySelectorAll<HTMLElement>('a.anchor-link').forEach((node) => {
    node.setAttribute('href', `#${node.dataset['target'] ?? ''}`);
    node.removeAttribute('data-action');
  });

  // The window's document is built from nodes, so the title and the copied Markdown go in as they are, escaped by the serializer.
  const page = document.implementation.createHTMLDocument(button.dataset['title'] ?? shown.querySelector('.artifact-title')?.textContent ?? '');
  const meta = (attributes: Record<string, string>): void => {
    const node = page.createElement('meta');

    Object.entries(attributes).forEach(([name, value]) => node.setAttribute(name, value));
    page.head.append(node);
  };

  page.documentElement.lang = 'en';

  // The scheme Appearance chose, which the theme's colors and the icons' follow.
  const scheme = document.documentElement.getAttribute('data-scheme');

  if (scheme !== null) {
    page.documentElement.setAttribute('data-scheme', scheme);
  }

  meta({ charset: 'utf-8' });
  // At the device's width, so a phone draws it at the page's text size rather than zoomed out.
  meta({ name: 'viewport', content: 'width=device-width, initial-scale=1' }); // not UI text: markup
  meta({ name: 'referrer', content: 'no-referrer' }); // not UI text: markup

  for (const sheet of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
    if (!/^\/page\/(?:theme|codicon|page|appearance)-[0-9a-f]{16}\.css$/.test(new URL(sheet.href).pathname)) continue;

    const link = page.createElement('link');

    link.rel = 'stylesheet';
    link.href = sheet.href;
    page.head.append(link);
  }

  const view = page.createElement('div');
  const head = page.createElement('div');
  const title = page.createElement('span');

  page.body.className = 'artifact-window';
  view.className = 'artifact-view';
  head.className = 'artifact-head';
  title.className = 'artifact-title';
  title.textContent = page.title;
  // The window is not redrawn, so it shows when the artifact changed as the full time rather than an age that would go stale.
  const time = shown.querySelector('.artifact-age')?.cloneNode(true) as HTMLElement | undefined;

  if (time !== undefined) {
    time.textContent = time.dataset['tip'] ?? '';
  }

  // The icon of the head the button is in: an artifact view's or a file tab's head, or the Files or Changes tab's bar.
  const icon = button.closest('.artifact-head, .changes-file-head')?.querySelector<HTMLElement>('.artifact-type')?.cloneNode(true) as HTMLElement | undefined;

  head.append(...(icon === undefined ? [] : [icon]), title, ...(time === undefined ? [] : [time]));
  view.append(head, page.importNode(copy, true));
  page.body.append(view);
  // The window runs none of the page's scripts, so its tooltips are the browser's, which cannot tell whether their text is cut off: a tip that
  // only repeats its element's text, such as the time above or a path link named by its path, is left out.
  const words = (text: string | null): string => (text ?? '').replace(/\s+/g, ' ').trim();

  for (const one of page.querySelectorAll<HTMLElement>('[data-tip]')) {
    if (words(one.dataset['tip']!) !== words(one.textContent)) one.title = one.dataset['tip']!;
    one.removeAttribute('data-tip');
  }

  // The file type icons' font and classes as loaded now, the font's address made absolute, since a blob URL has no path. The head's icon is
  // copied as drawn: the generic file icon while they load.
  const styles = document.querySelector<HTMLStyleElement>('style[data-file-icons]');

  if (styles !== null) {
    const style = page.createElement('style');

    style.textContent = (styles.textContent ?? '').replaceAll("url('/page/", `url('${new URL('/page/', location.href).href}`);
    page.head.append(style);
  }

  const url = URL.createObjectURL(new Blob([`<!doctype html>${page.documentElement.outerHTML}`], { type: 'text/html' }));

  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  window.open(url, '_blank', 'noopener');
}
