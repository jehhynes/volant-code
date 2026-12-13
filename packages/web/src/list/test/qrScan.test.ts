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
      "The browser did not allow the camera. Allow it in this site's settings and scan again, or type the address and code.",
      'This device has no camera. Type the address and code.',
      'The camera is in use by another app. Close it and scan again.',
    ]);
    expect(cameraError(Object.assign(new Error('x'), { name: 'QrReaderError' }))).toBe('The QR reader did not load; type the address and code.');
    expect(cameraError(new TypeError('Failed to start'))).toBe('The camera did not start: Failed to start. Scan again, or type the address and code.');
  });

  describe('the QR reader, loaded the first time Scan QR code… shows', () => {
    afterEach(() => {
      document.head.replaceChildren();
      vi.unstubAllGlobals();
      Reflect.deleteProperty(navigator, 'mediaDevices');
    });

    it("shows the camera while the reader of the page's build loads, and stops it with the reader's own error when the reader fails to load", async () => {
      const track = { stop: vi.fn() };
      const stream = { getTracks: () => [track] };
      const getUserMedia = vi.fn(async () => stream);

      vi.stubGlobal('__QR_JS__', 'qr-1234567890abcdef.js');
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });

      const video = document.createElement('video');
      const started = browserCamera.start(video, () => {});
      const script = document.head.querySelector('script')!;

      expect(script.getAttribute('src')).toBe('/page/qr-1234567890abcdef.js');
      await vi.waitFor(() => expect(video.srcObject).toBe(stream));
      expect(track.stop).not.toHaveBeenCalled();

      script.dispatchEvent(new Event('error'));

      const error = await started.then(() => null, (reason: unknown) => reason);

      expect([cameraError(error), track.stop.mock.calls.length, video.srcObject]).toEqual(['The QR reader did not load; type the address and code.', 1, null]);
    });
  });
});
