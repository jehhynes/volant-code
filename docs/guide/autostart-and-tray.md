# Autostart and the tray icon

Volant Code runs in the background. This page covers starting it with your computer, and the tray icon that shows and controls it.

The commands are for Linux and macOS. On Windows, write `"$HOME\.volant\server.js"` in place of `~/.volant/server.js`.

## Start with the computer

The first install turns on autostart, so Volant Code starts at login on Windows and macOS and at boot on Linux, and starts again if it stops unexpectedly. Later installs keep your choice, say whether start at login is on, and print the command that changes it.

- To install without it, run `npx volant-code@latest --no-autostart`.
- Turn it on and off with the tray icon's **Start automatically**.
- Or use a terminal:

```bash
node ~/.volant/server.js autostart        # show the current state
node ~/.volant/server.js autostart on
node ~/.volant/server.js autostart off
```

Turning autostart off leaves a running server running. To see what `on` or `off` would change without changing it, add `--dry-run`.

Volant Code runs on the Node.js you installed it with. If you remove that Node.js, as version managers do on an upgrade, run `npx volant-code@latest` again, then `autostart on`. `node ~/.volant/server.js autostart` says when that Node.js is missing.

With Homebrew's Node.js, autostart keeps working after `brew upgrade`. If `node ~/.volant/server.js autostart` shows a path that contains `/Cellar/`, an earlier version turned autostart on: run `autostart on` once to replace that path.

### On Linux

Starting before you log in can need permission. If `autostart on` says so, run the `sudo loginctl enable-linger` command it prints. Without it, Volant Code starts when you log in.

Programs that Volant Code opens on the desktop, such as VS Code, may not open when it started before you logged in. Restart it from a desktop terminal: `node ~/.volant/server.js --stop`, then `node ~/.volant/server.js start`.

### On macOS

macOS says that background items were added. Keep them allowed in System Settings › General › Login Items & Extensions.

When you log out of macOS, Volant Code stops, as on Windows, and your Claude and Antigravity sessions end. It starts again when you log in, and you can then resume those sessions. Locking the screen or switching to another user without logging out stops nothing.

Codex sessions run in Codex's own background process, which macOS keeps running after a logout, but without access to your new login. If Codex sessions then cannot reach GitHub or your saved logins, restart the Mac.

## If a program is not found

Volant Code looks for programs, such as Git, the GitHub CLI and your agents, on the PATH it started with. After you install a program while Volant Code runs, open a new terminal and run:

```bash
node ~/.volant/server.js restart
```

Volant Code restarts with that terminal's PATH as soon as it is idle, and open sessions keep running. On macOS and Linux, autostart remembers that PATH too.

**Restart server** in the tray icon's menu keeps the PATH Volant Code has, so it does not find the new program.

## The tray icon

On Windows, in the macOS menu bar and in a Linux desktop session, a tray icon shows whether Volant Code runs. On Windows and macOS, a left click opens Volant Code and a right click opens the menu; on macOS, so does a Control-click.

| Icon state | Meaning |
|---|---|
| Running | Volant Code runs. |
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
- **Quit tray** closes the icon and leaves the server running.

To remove the icon, run `node ~/.volant/server.js tray off`; `tray on` brings it back.

### If you do not see the icon

- **macOS:** a full menu bar hides icons, on some MacBooks behind the camera notch. Quit an app that has one to make room. On macOS 26 or newer, also check that System Settings › Menu Bar allows it.
- **Windows 11:** it may be under the **^** beside the clock. Drag it onto the taskbar to keep it in view.
- **GNOME:** it needs the "AppIndicator and KStatusNotifierItem Support" extension, which Ubuntu includes.
- **A minimal Ubuntu install:** run `sudo apt install python3-gi gir1.2-gtk-3.0`.
