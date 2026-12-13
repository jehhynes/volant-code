// The Environments dialog's Scan QR code…: the rear camera's picture, read for a QR code about 5 times a second on the page's own thread.
import { useEffect, useRef } from 'preact/hooks';
import type { readQr } from './qrEntry.js';

/** The camera the dialog scans with. */
export interface Camera {
  /** Whether the browser can open a camera and lists one. */
  present(): Promise<boolean>;
  /** Shows the rear camera in `video` and reads its picture for QR codes, calling `read` with each one's text; resolves what stops it, or rejects as `getUserMedia` does. */
  start(video: HTMLVideoElement, read: (text: string) => void): Promise<() => void>;
}

/** The longest side, in pixels, a frame is read at: enough for a QR code held in the frame, and quick to read. */
const FRAME_PX = 480;
/** How often a frame is read. */
const READ_MS = 200;

/** The QR reader script's hashed name in the build this page was built with (`packages/web/assets.mjs`). */
declare const __QR_JS__: string;

/** The QR reader, while it loads or once it has. */
let qrReader: Promise<typeof readQr | null> | null = null;

/**
 * Loads the QR reader (src/list/qrEntry.ts) of the build this page was built with, the first time Scan QR code… shows; null when it cannot load,
 * as after a server update, which the next Scan tries again.
 */
function loadQrReader(): Promise<typeof readQr | null> {
  qrReader ??= new Promise<typeof readQr | null>((resolve) => {
    const script = document.createElement('script');

    script.src = `/page/${__QR_JS__}`;
    script.onload = () => resolve((globalThis as { volantQr?: typeof readQr }).volantQr ?? null);
    script.onerror = () => {
      script.remove();
      resolve(null);
    };
    document.head.append(script);
  }).then((loaded) => {
    if (loaded === null) {
      qrReader = null;
    }

    return loaded;
  });
  return qrReader;
}

/** Why scanning stopped when the QR reader did not load. */
class QrReaderError extends Error {
  override name = 'QrReaderError';
}

/** The browser's camera. */
export const browserCamera: Camera = {
  present: async () => {
    if (typeof navigator.mediaDevices?.getUserMedia !== 'function') {
      return false;
    }

    try {
      return (await navigator.mediaDevices.enumerateDevices()).some((device) => device.kind === 'videoinput');
    } catch {
      return false;
    }
  },
  start: async (video, read) => {
    // The reader loads before the camera opens, so a view closed meanwhile never leaves the camera on.
    const readQr = await loadQrReader();

    if (readQr === null) {
      throw new QrReaderError('The QR reader did not load');
    }

    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });

    // The video plays by its autoplay, so closing the view never waits on playback.
    video.srcObject = stream;

    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const timer = setInterval(() => {
      if (context === null || video.videoWidth === 0) {
        return;
      }

      const scale = Math.min(1, FRAME_PX / Math.max(video.videoWidth, video.videoHeight));

      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);

      const text = readQr(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);

      if (text !== null) {
        read(text);
      }
    }, READ_MS);

    return () => {
      clearInterval(timer);
      stream.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
    };
  },
};

/** What the operator sees when the camera does not start, by the `getUserMedia` error's name. */
export function cameraError(error: unknown): string {
  const name = error instanceof Error || error instanceof DOMException ? error.name : '';

  switch (name) {
    case 'QrReaderError':
      return 'The QR reader did not load; type the address and code.';
    case 'NotAllowedError':
    case 'SecurityError':
      return "The browser did not allow the camera. Allow it in this site's settings and scan again, or type the address and code.";
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'This device has no camera. Type the address and code.';
    case 'NotReadableError':
      return 'The camera is in use by another app. Close it and scan again.';
    default:
      return `The camera did not start${error instanceof Error && error.message !== '' ? `: ${error.message}` : ''}. Scan again, or type the address and code.`;
  }
}

/** Lucide's `scan-qr-code` (ISC licence, credited in the page's CSS with the extra icons), decorative beside its button's name. */
export function ScanIcon() {
  return (
    <svg class="scan-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M17 12v4a1 1 0 0 1-1 1h-4" />
      <path d="M17 3h2a2 2 0 0 1 2 2v2" />
      <path d="M17 8V7" />
      <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
      <path d="M3 7V5a2 2 0 0 1 2-2h2" />
      <path d="M7 17h.01" />
      <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
      <rect x="7" y="7" width="5" height="5" rx="1" />
    </svg>
  );
}

/**
 * The camera's picture with an aiming frame, while it shows: `read` gets the first QR code's text, after which the camera stops, and `failed` why
 * the camera did not start. The camera stops whenever the view closes.
 */
export function ScanView({ camera, read, failed }: { camera: Camera; read: (text: string) => void; failed: (error: unknown) => void }) {
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    let ended = false;
    let stop: (() => void) | null = null;

    camera.start(video.current!, (text) => {
      if (!ended) {
        ended = true;
        stop?.();
        stop = null;
        read(text);
      }
    }).then(
      (started) => (ended ? started() : (stop = started)),
      (error: unknown) => !ended && failed(error),
    );

    return () => {
      ended = true;
      stop?.();
    };
  }, []);

  return (
    <div class="scan">
      <p class="scan-help">Point the camera at the QR code in Pair a device on the other computer.</p>
      <div class="scan-view">
        <video ref={video} autoplay muted playsInline aria-label="Camera picture" />
        <div class="scan-frame" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </div>
      </div>
    </div>
  );
}
