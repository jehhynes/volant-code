// The QR reader's own script, which the page loads the first time Scan QR code… shows, so jsQR never slows the page.
/*! jsQR 1.4.0 (https://github.com/cozmo/jsQR), a port of ZXing's QR code reader, is licensed under the Apache License, Version 2.0: http://www.apache.org/licenses/LICENSE-2.0 */
import jsQR from 'jsqr';

/** The text of the QR code in an RGBA picture; null for none. Codes drawn dark on light only, as Pair a device draws its own. */
export function readQr(data: Uint8ClampedArray, width: number, height: number): string | null {
  return jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data ?? null;
}

(globalThis as { volantQr?: typeof readQr }).volantQr = readQr;
