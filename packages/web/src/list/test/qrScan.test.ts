import qrcode from 'qrcode-generator';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pairingLink } from '../../connection/deviceEnvironments.js';
import { readQr } from '../qrEntry.js';
import { browserCamera, cameraError } from '../qrScan.js';

/** An RGBA picture of `text`'s QR code as Pair a device draws it: dark modules on white at level M, `scale` pixels each, in a quiet zone of 4. */
function picture(text: string, scale: number): { data: Uint8ClampedArray; size: number } {
  const qr = qrcode(0, 'M');

  qr.addData(text);
  qr.make();

  const count = qr.getModuleCount();
  const size = (count + 8) * scale;
  const data = new Uint8ClampedArray(size * size * 4).fill(255);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const row = Math.floor(y / scale) - 4;
      const col = Math.floor(x / scale) - 4;

      if (row >= 0 && col >= 0 && row < count && col < count && qr.isDark(row, col)) {
        data.fill(0, (y * size + x) * 4, (y * size + x) * 4 + 3);
      }
    }
  }

  return { data, size };
}

describe('Scan QR code (qrScan.tsx)', () => {
  it("reads a pairing link's QR code back to its environment address and code", () => {
    const link = `https://laptop.example.ts.net/page?t=${'0123456789abcdef'.repeat(4)}&c=KX4P-9TQM`;
    const { data, size } = picture(link, 4);

    expect(pairingLink(readQr(data, size, size)!)).toEqual({ address: 'https://laptop.example.ts.net', code: 'KX4P-9TQM' });
    expect(readQr(new Uint8ClampedArray(size * size * 4).fill(255), size, size)).toBeNull();
  });

  it('says why the camera did not start, by the error the browser gives', () => {
    expect(['NotAllowedError', 'NotFoundError', 'NotReadableError'].map((name) => cameraError(new DOMException('x', name)))).toEqual([
      "The browser did not allow the camera. Allow the camera in the browser's settings for this site and scan again, or type the address and code.",
      'This device has no camera. Type the address and code.',
      'Another app uses the camera. Close that app, then scan again.',
    ]);
    expect(cameraError(Object.assign(new Error('x'), { name: 'QrReaderError' }))).toBe('Could not load the QR reader. Type the address and code.');
    expect(cameraError(new TypeError('Failed to start'))).toBe('Could not start the camera: Failed to start. Scan again, or type the address and code.');
  });

  describe('the QR reader, loaded the first time Scan QR code… shows', () => {
    afterEach(() => {
      document.head.replaceChildren();
      vi.unstubAllGlobals();
      Reflect.deleteProperty(navigator, 'mediaDevices');
    });

    it("opens the camera only once the reader of the page's build has loaded, and loads it again on the next Scan after it failed to", async () => {
      const track = { stop: vi.fn() };
      const stream = { getTracks: () => [track] };
      const getUserMedia = vi.fn(async () => stream);

      vi.stubGlobal('__QR_JS__', 'qr-1234567890abcdef.js');
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });

      const video = document.createElement('video');
      const failed = browserCamera.start(video, () => {});
      const script = document.head.querySelector('script')!;

      expect(script.getAttribute('src')).toBe('/page/qr-1234567890abcdef.js');
      expect(getUserMedia).not.toHaveBeenCalled();
      script.dispatchEvent(new Event('error'));

      const error = await failed.then(() => null, (reason: unknown) => reason);

      expect([cameraError(error), getUserMedia.mock.calls.length]).toEqual(['Could not load the QR reader. Type the address and code.', 0]);

      // The next Scan loads the reader again; once it has, the camera opens, and the stop it answers ends it.
      const started = browserCamera.start(video, () => {});
      const again = document.head.querySelector('script')!;

      expect(again).not.toBe(script);
      vi.stubGlobal('volantQr', () => null);
      again.dispatchEvent(new Event('load'));

      const stop = await started;

      expect([getUserMedia.mock.calls.length, video.srcObject]).toEqual([1, stream]);
      stop();
      expect([track.stop.mock.calls.length, video.srcObject]).toEqual([1, null]);
    });
  });
});
