import type { NeedsItem } from '@volant/shared/routes/pageEvents';
import type { DeviceStorage } from '../shell/deviceStorage.js';

/** The two tones of the needs-you chime, in hertz and seconds. */
const CHIME = [
  { hz: 880, seconds: 0.11 },
  { hz: 1320, seconds: 0.16 },
];

/** Plays the needs-you chime with Web Audio; nothing where the browser has none or refuses to play before the operator used the page. */
export function playChime(): void {
  const Context = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;

  if (Context === undefined) {
    return;
  }

  try {
    const audio = new Context();
    let at = audio.currentTime;

    for (const tone of CHIME) {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();

      oscillator.frequency.value = tone.hz;
      // A short fade at each end, so the tone does not click.
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.25, at + 0.01);
      gain.gain.linearRampToValueAtTime(0, at + tone.seconds);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(at);
      oscillator.stop(at + tone.seconds);
      at += tone.seconds;
    }

    setTimeout(() => void audio.close(), (at - audio.currentTime) * 1000 + 100);
  } catch {
    // A page that may not play sound yet stays silent.
  }
}

/** Strips the wire `Volant Code: ` prefix from a needs-you message before showing it inside the page or as a browser notification body. */
export function needsText(message: string): string {
  return message.replace(/^Volant Code: /, '');
}

/**
 * Shows each message as a silent browser notification, one per work item, whose click brings the page forward and shows that work item; nothing
 * while the browser does not allow them. `tagOf` names a work item in its notification's tag, so equal IDs of two environments keep their own.
 * A browser with no `new Notification`, as a phone's, shows it through the page's service worker, whose click opens `urlOf` (sw.ts).
 */
export function notifyNeeds(items: readonly NeedsItem[], show: (workItemId: number) => void, tagOf: (workItemId: number) => string, urlOf: (workItemId: number) => string): void {
  const Notice = (globalThis as { Notification?: typeof Notification }).Notification;

  if (Notice?.permission !== 'granted') {
    return;
  }

  for (const item of items) {
    // Android draws the badge in its status bar from the image's alpha alone, so the badge is the V without the tile.
    const options = { body: needsText(item.message), tag: `volant-needs-${tagOf(item.workItemId)}`, silent: true, icon: 'icons/icon-192.png', badge: 'icons/badge-96.png' };

    try {
      const notice = new Notice('Volant Code', options);

      notice.onclick = () => {
        window.focus();
        notice.close();
        show(item.workItemId);
      };
    } catch {
      void navigator.serviceWorker?.ready.then((worker) => worker.showNotification('Volant Code', { ...options, data: { url: urlOf(item.workItemId) } })).catch(() => {});
    }
  }
}

/** Whether this device shows system notifications: turned on, and allowed by the browser now. */
export function notifying(alerts: DeviceAlerts): boolean {
  return alerts.notify && (globalThis as { Notification?: typeof Notification }).Notification?.permission === 'granted';
}

/** This device's alert switches, kept in its local storage for its tabs and installed app: the in-page toast, the chime, and system notifications. */
export interface DeviceAlerts {
  inApp: boolean;
  sound: boolean;
  notify: boolean;
}

const DEVICE_ALERTS = 'volant.alerts';

/** This device's alert switches: in-app alerts and the sound on, system notifications off, until the operator changes one. */
export function deviceAlerts(storage: Pick<DeviceStorage, 'readJson'>): DeviceAlerts {
  const kept = storage.readJson(DEVICE_ALERTS) as Partial<DeviceAlerts> | undefined;
  const on = (key: keyof DeviceAlerts, fallback: boolean): boolean => (typeof kept?.[key] === 'boolean' ? kept[key] : fallback);

  return { inApp: on('inApp', true), sound: on('sound', true), notify: on('notify', false) };
}

/** Keeps this device's alert switches. */
export function keepDeviceAlerts(storage: Pick<DeviceStorage, 'writeJson'>, alerts: DeviceAlerts): void {
  storage.writeJson(DEVICE_ALERTS, alerts);
}

/** Why this device cannot show system notifications; null while the browser allows them. */
export function notificationsRefused(): string | null {
  const Notice = (globalThis as { Notification?: typeof Notification }).Notification;

  return Notice === undefined ? NO_NOTIFICATIONS : Notice.permission === 'denied' ? NOTIFICATIONS_BLOCKED : null;
}

export const NO_NOTIFICATIONS = 'This browser shows no notifications here. On an iPhone or iPad, add Volant Code to the Home Screen first.';
export const NOTIFICATIONS_BLOCKED = 'Blocked by the browser: allow notifications for this site in its settings.';

/** Asks the browser to show notifications, in the press that turns them on: null once allowed, else why not. */
export async function allowNotifications(): Promise<string | null> {
  const Notice = (globalThis as { Notification?: typeof Notification }).Notification;

  if (Notice?.permission === 'default') {
    await Notice.requestPermission().catch(() => 'denied');
  }

  return Notice?.permission === 'granted' ? null : (notificationsRefused() ?? NOTIFICATIONS_BLOCKED);
}
