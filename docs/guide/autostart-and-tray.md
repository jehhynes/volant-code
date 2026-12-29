# Autostart and the tray icon

Volant runs in the background. This page covers how to start Volant with your computer, and the tray icon that shows and controls it.

The commands are for Linux and macOS. On Windows, write `"$HOME\.volant\server.js"` in place of `~/.volant/server.js`.

## Start with the computer

The first install turns on autostart, so Volant starts at login on Windows and macOS and at boot on Linux, and starts again if it stops unexpectedly. A later install does not change your choice. The install shows whether autostart is on, and the command that turns autostart on or off.

- To install without autostart, run `npx volant-code@latest --no-autostart`.
- To turn autostart on or off, use **Start automatically** in the tray icon's menu, or a terminal:

```bash
node ~/.volant/server.js autostart        # show the current state
node ~/.volant/server.js autostart on
node ~/.volant/server.js autostart off
```

When you turn autostart off, a running server keeps running. To see what `on` or `off` would change without making the change, add `--dry-run`.

Volant runs on the Node.js you installed it with. If you remove that Node.js, as version managers do on an upgrade, run `npx volant-code@latest` again, then `autostart on`. `node ~/.volant/server.js autostart` shows whether that Node.js is missing.

With Homebrew's Node.js, autostart keeps working after `brew upgrade`. If `node ~/.volant/server.js autostart` shows a path that contains `/Cellar/`, an earlier version turned autostart on: run `autostart on` once to replace that path.

### On Linux

Linux may require permission to start Volant before you log in. If `autostart on` prints a `sudo loginctl enable-linger` command, run that command. Without the permission, Volant starts when you log in.

Programs that Volant opens on the desktop, such as VS Code, may not open when Volant started before you logged in. Restart Volant from a desktop terminal: `node ~/.volant/server.js --stop`, then `node ~/.volant/server.js start`.

### On macOS

macOS shows a message that background items were added. Keep these items allowed in System Settings › General › Login Items & Extensions.

When you log out of macOS, Volant stops, as on Windows, and your Claude and Antigravity sessions end. It starts again when you log in, and you can then resume those sessions. Locking the screen or switching to another user without logging out stops nothing.

Codex sessions run in Codex's own background process, which macOS keeps running after a logout, but without access to your new login. If Codex sessions then cannot reach GitHub or your saved logins, restart the Mac.

## If a program is not found

Volant looks for programs, such as Git, the GitHub CLI and your agents, on the PATH it started with. After you install a program while Volant runs, open a new terminal and run:

```bash
node ~/.volant/server.js restart
```

Volant restarts with that terminal's PATH when the server finishes its current operations, and open sessions keep running. On macOS and Linux, autostart also uses that PATH from then on.

**Restart server** in the tray icon's menu keeps the PATH that Volant already uses, so it does not find the new program.

## The tray icon

On Windows, in the macOS menu bar and in a Linux desktop session, a tray icon shows whether Volant runs. On Windows and macOS, a left click opens Volant and a right click opens the menu; on macOS, so does a Control-click.

| Icon state | Meaning |
|---|---|
| Running | Volant runs. |
| Update waiting | A newer version is installed, but the server or the terminal host still runs the older one. |
| Starting | The server is starting. |
| Stopped | The server was stopped. |
| Error | The server did not start or does not answer, or the terminal host, which holds your sessions' terminals, does not answer. |

The menu:

- **Open Volant Code** and **Open settings** open the page.
- **Restart server** and **Stop server** show while the server runs, and **Start server** while it does not.
- **Start automatically** is checked while autostart is on.
- **Open server log** and **Open terminal host log** open the logs. When the server did not start, the menu shows why.
- **Open Volant Code folder** opens `~/.volant`.
- **Quit tray** removes the icon. The server keeps running.

To remove the icon, run `node ~/.volant/server.js tray off`; `tray on` shows the icon again.

### If you do not see the icon

- **macOS:** a full menu bar hides icons, on some MacBooks behind the camera notch. To make room, quit an app that shows an icon in the menu bar. On macOS 26 or newer, also check that System Settings › Menu Bar allows the Volant icon.
- **Windows 11:** the icon may be under the **^** beside the clock. To keep the icon in view, drag the icon onto the taskbar.
- **GNOME:** the icon needs the "AppIndicator and KStatusNotifierItem Support" extension, which Ubuntu includes.
- **A minimal Ubuntu install:** run `sudo apt install python3-gi gir1.2-gtk-3.0`.
