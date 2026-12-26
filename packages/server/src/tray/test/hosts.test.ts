import { describe, expect, it } from 'vitest';
import { trayHost } from '../hosts.js';
import { TRAY_ICOS, TRAY_PNGS, TRAY_TEMPLATES } from '../icons.js';

describe('trayHost', () => {
  it('runs Windows PowerShell with the .ico files on Windows', () => {
    expect(trayHost({ SystemRoot: 'D:\\Windows' }, 'win32')).toMatchObject({ command: 'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', icons: TRAY_ICOS });
  });

  it('runs the system Python with the PNGs on Linux in a Wayland or X11 session', () => {
    for (const env of [{ WAYLAND_DISPLAY: 'wayland-0' }, { DISPLAY: ':0' }]) {
      expect(trayHost(env, 'linux')).toMatchObject({ command: '/usr/bin/python3', args: ['-I', '-u', '-c', expect.stringContaining('org.kde.StatusNotifierItem'), '30'], icons: TRAY_PNGS });
    }
  });

  it('runs osascript with the template images on macOS', () => {
    expect(trayHost({}, 'darwin')).toMatchObject({ command: '/usr/bin/osascript', args: ['-l', 'JavaScript', '-e', expect.stringContaining('NSStatusBar')], icons: TRAY_TEMPLATES });
  });

  it('has no host on Linux without a desktop session, as over SSH, or on another system', () => {
    expect(trayHost({ WAYLAND_DISPLAY: '', DISPLAY: '' }, 'linux')).toEqual({ unsupported: 'no desktop session (neither WAYLAND_DISPLAY nor DISPLAY is set)' });
    expect(trayHost({ DISPLAY: ':0' }, 'freebsd')).toEqual({ unsupported: 'the tray icon works on Windows, macOS and Linux, not on freebsd' });
  });
});
