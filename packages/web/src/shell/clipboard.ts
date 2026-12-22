// Clipboard writes for copy buttons across the web page, and the composer's read of images.

/** How long a copy button shows its confirmation state before reverting. */
export const COPIED_MS = 1_500;

/** Copies `text` to the clipboard; true when the browser confirms the write, false when unavailable or refused. */
export function copyText(text: string): Promise<boolean> {
  if (typeof navigator.clipboard?.writeText !== 'function') {
    return Promise.resolve(false);
  }

  try {
    return Promise.resolve(navigator.clipboard.writeText(text)).then(
      () => true,
      () => false,
    );
  } catch {
    return Promise.resolve(false);
  }
}

/** The images the clipboard holds, as files; null when it is unavailable or the browser refused. Call it in a press, which Safari requires. */
export async function clipboardImages(): Promise<File[] | null> {
  try {
    const images: File[] = [];

    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((one) => one.startsWith('image/'));

      if (type !== undefined) {
        images.push(new File([await item.getType(type)], `image.${type.slice('image/'.length).replace(/\+.*/, '')}`, { type }));
      }
    }

    return images;
  } catch {
    return null;
  }
}
