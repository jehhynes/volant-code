import { linuxOpener } from '../../launch/linux.js';
import type { ShowAlerts } from '../systemAlerts.js';

/**
 * The shell script a Linux notification runs, detached from the server so that a click on a notification the message tray kept still opens its
 * URL after the server restarts. Its arguments: the program that opens the URL, the URL, then notify-send's arguments. A notify-send older than
 * libnotify 0.7.9 has no --action and fails, so the notification is shown again without one.
 */
export const NOTIFY_SCRIPT = [
  'open=$1; target=$2; shift 2',
  'if choice=$(notify-send --action=default=Open --wait "$@"); then',
  '  if [ "$choice" = default ]; then exec "$open" "$target"; fi',
  '  exit 0',
  'fi',
  'exec notify-send "$@"',
].join('\n');

/** Linux: `notify-send` per alert, run detached, whose Open action opens the URL. */
export const linuxAlerts: ShowAlerts = (alerts, sound, { detach, clean, failed }) => {
  for (const alert of alerts) {
    const { file, args } = linuxOpener.browserCommand(alert.url);
    const notify = ['--app-name=Volant Code', ...(sound ? [] : ['--hint=boolean:suppress-sound:true']), '--', alert.title, alert.reason];

    // Its exit is not seen, since the helper outlives the server; only a shell that cannot start is logged.
    detach('sh', ['-c', NOTIFY_SCRIPT, 'volant-notify', file, ...args, ...notify], clean, failed('notify-send'));
  }
};
