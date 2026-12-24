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

/** How long a refused clipboard read waits for the page's focus, short enough that the clipboard still holds what the operator meant to paste. */
const FOCUS_WAIT_MS = 2_000;

/**
 * Reads the clipboard. Chrome's permission prompt takes the focus, and in an app window Allow starts the read before the page has it back,
 * which refuses the read; so a read refused while the permission is granted runs once more, with the focus back.
 */
async function readClipboard(): Promise<ClipboardItems> {
  try {
    return await navigator.clipboard.read();
  } catch (error) {
    // Safari and Firefox have no such permission to ask about.
    const state = await navigator.permissions?.query({ name: 'clipboard-read' as PermissionName }).then((permission) => permission.state, () => null);

    if (state !== 'granted') throw error;

    const focused = document.hasFocus() || await new Promise<boolean>((resolve) => {
      window.addEventListener('focus', () => resolve(true), { once: true });
      setTimeout(() => resolve(false), FOCUS_WAIT_MS);
    });

    if (!focused) throw error;

    return navigator.clipboard.read();
  }
}

/** The images the clipboard holds, as files; rejects with the browser's error. Call it in a press, which Safari requires. */
export async function clipboardImages(): Promise<File[]> {
  const images: File[] = [];

  for (const item of await readClipboard()) {
    const type = item.types.find((one) => one.startsWith('image/'));

    if (type !== undefined) {
      images.push(new File([await item.getType(type)], `image.${type.slice('image/'.length).replace(/\+.*/, '')}`, { type }));
    }
  }

  return images;
}
