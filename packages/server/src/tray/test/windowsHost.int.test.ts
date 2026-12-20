import { describe, expect, it } from 'vitest';
import { windowsHost } from '../hosts/windows.js';
import { TRAY_ICOS } from '../icons.js';
import { trayView } from '../state.js';
import { spawnHost } from '../tray.js';

describe.runIf(process.platform === 'win32')('the Windows tray host', () => {
  it('says it is ready, takes a view with its icon and menu, and exits when its stdin closes', async () => {
    const host = spawnHost(windowsHost(process.env));
    const messages: Record<string, unknown>[] = [];

    host.onMessage((message) => messages.push(message));

    try {
      await expect.poll(() => messages, { timeout: 30_000 }).toContainEqual({ ready: true });

      const view = trayView({ server: { kind: 'not-answering', pid: 18244 }, holder: { kind: 'not-answering', pid: 9120 }, autostart: true });

      host.send({ ...view, image: TRAY_ICOS[view.icon] });
      // Another icon state, so its image is decoded too.
      host.send({ ...view, icon: 'running', tip: 'Volant Code: server running & ready', image: TRAY_ICOS.running });
    } finally {
      host.close();
    }

    // A view the host could not show would have ended it with PowerShell's error instead.
    expect(await host.ended).toBe('it exited with code 0');
  }, 60_000);
});
