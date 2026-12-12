import type { ShowAlerts } from '../systemAlerts.js';

/** macOS: `osascript` per alert, whose notification opens nothing. */
export const macAlerts: ShowAlerts = (alerts, sound, { run, clean, failed }) => {
  for (const alert of alerts) {
    // The title and reason arrive as arguments, so no AppleScript string is built from them. The sound names a file in
    // /System/Library/Sounds; a name with no file there plays nothing.
    const script = `on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)${sound ? ' sound name "Glass"' : ''}\nend run`;

    void run('osascript', ['-e', script, alert.title, alert.reason], clean).then((result) => result.code === 0 || failed('osascript')(result), failed('osascript'));
  }
};
