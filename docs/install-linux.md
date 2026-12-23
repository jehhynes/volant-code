# Install on Linux

This guide covers Ubuntu 26.04 x86_64 with GNOME on Wayland and PipeWire; other distributions need equivalent packages.

## Install

Install Node.js 24 or newer from [nodejs.org](https://nodejs.org/en/download) or a version manager where your distribution's package is older, Git, and the CLI of each agent you use, listed under [System dependencies](#system-dependencies), then run:

```bash
npx volant-code@latest
```

It installs into `~/.volant`, starts the server, turns on autostart at the first install, lists the programs it did not find and opens the web UI. `--no-autostart` and `--no-open` leave those steps out. Keep `@latest`: without it, npx can run an older copy it downloaded before. The server and its login start run on the Node.js that ran this command, so after removing that Node.js, as a version manager does, run it again and then `node ~/.volant/server.js autostart on`.

`npx volant-code@latest uninstall` stops Volant Code and removes the program, its login start and its hooks in the agent CLIs' settings, and keeps your work items, settings and logs in `~/.volant`. It refuses while sessions are open; `--yes` ends them, but a session at work in Codex you stop in the web UI first.

## Build from source

### System dependencies

Use Node.js 26 or newer, npm, Git and the CLI of each harness you use, and VS Code if you use the web UI's Open in VS Code. Older Codex CLIs may lack the app-server protocol Volant Code uses; [docs/research/acceptance-runs.md](research/acceptance-runs.md) records the versions tested on Linux.

On Ubuntu 26.04 the distribution repositories provide:

```bash
sudo apt update
sudo apt install git curl ca-certificates python3 build-essential \
  nodejs npm
```

For Open in VS Code, install [VS Code for Linux](https://code.visualstudio.com/docs/setup/linux). Install and sign in to the CLI of each harness you use, such as the [Codex CLI](https://developers.openai.com/codex/cli/) or the [Antigravity CLI](https://antigravity.google/docs/cli) (`curl -fsSL https://antigravity.google/cli/install.sh | bash`, then `agy login`); Claude is not needed for a Codex-only setup, and `npm ci` installs no harness CLI. For other sources, see [Node.js downloads](https://nodejs.org/en/download).

If Node.js comes from a version manager, keep that installation rather than adding a second one, and set `sessions.nodePath` to its absolute executable path when the server started at login cannot find `node` on PATH. Check the versions your shell uses:

```bash
node --version
npm --version
codex --version
# If using Claude:
claude --version
command -v node codex
# If using Claude:
command -v claude
```

### Build and install Volant Code

From the repository root:

```bash
npm ci
npm run verify
npm run install-local
```

`npm run install-local` builds Volant Code and installs the server, the terminal host, the web UI's assets and the browser extension into `~/.volant`; a running server restarts onto the new build once it is quiet, and the command waits for that. `node ~/.volant/server.js start` then starts the server, and `node ~/.volant/server.js autostart on` starts it at boot.

To start the server at boot, before anyone logs in, and from `volant:` links, and have it started again if it crashes, run `node ~/.volant/server.js autostart on` with the Node.js the server should use. It writes the XDG autostart entry, the link handler and the systemd user unit `volant-supervisor.service`, starts the unit, and turns on lingering (`loginctl enable-linger <user>`), so systemd starts this user's units at boot, the supervisor among them, which starts the server. Where lingering needs privileges this user lacks, `autostart on` says so, with the `sudo loginctl enable-linger <user>` to run; the rest is on and starts the server at login. A server started at boot has the systemd user instance's environment, not the desktop session's, so programs it opens on the desktop, such as VS Code, need the session's variables; `server.js --stop` and `server.js start` from a desktop terminal start it with them. `node ~/.volant/server.js autostart status` shows each entry, whether the supervisor runs and whether lingering is on; `systemctl --user status volant-supervisor.service` and `~/.volant/server.log` show what it did. `node ~/.volant/server.js autostart off` removes them, and turns lingering off only if `autostart on` turned it on, leaving the server running.

`server.js start` from the desktop, which the login entry runs, also starts the tray icon, which shows whether the server and the terminal host run, starts, stops and restarts the server, turns starting at boot on and off, and opens the web UI, its Settings, the logs and the Volant Code folder; its Sign in a browser on this computer signs this computer's browser in. On GNOME a left or right click shows its menu, and a double or middle click opens the web UI; on KDE a left click opens it. It runs in the system's Python (`/usr/bin/python3`) with its GTK 3 bindings, which Ubuntu's desktop includes (on a minimal install, `sudo apt install python3-gi gir1.2-gtk-3.0`), and serves its icon on the session bus as a StatusNotifierItem. It logs `tray:` lines to `server.log`, including why it ended when a package is missing. GNOME shows it only with the AppIndicator extension, which Ubuntu turns on (elsewhere, install "AppIndicator and KStatusNotifierItem Support"); KDE shows it as it is. A start at boot, by systemd, or from a shell without a desktop session (no `WAYLAND_DISPLAY` or `DISPLAY`, as over SSH) starts no tray. `node ~/.volant/server.js tray off` turns it off and `tray on` turns it on again.

Run `node ~/.volant/server.js web` for a sign-in link to the web UI, and open it in your browser. Reinstall after a change with `npm run install-local`; for checks, see [testing.md](testing.md).

Optional native npm dependencies must install: without `node-pty` the build has no terminal host native module, and `npm run install-local` refuses the release (exit code 3), leaving the installed Volant Code as it was. Install `node-pty` (with Python and a C++ toolchain where npm builds it from source), then run `npm run install-local` again. If npm blocks an install script, read its warning and approve that package before rebuilding; do not turn off script checks globally.

For browser integration:

```bash
npm run lint --workspace @volant/firefox
```

Load `extensions/chrome/dist` unpacked in Chrome, or `extensions/firefox/dist/manifest.json` temporarily from Firefox's `about:debugging`. A permanent Firefox install needs the signed build ([install-browser-extension.md § Building and releasing from the repository](install-browser-extension.md#building-and-releasing-from-the-repository)).

## Dictation

Dictation uses the plugin chosen in Settings › Display. The default, Browser dictation, uses the browser's own speech recognition, so it needs no models or audio packages on this computer: use the web UI in Google Chrome or Edge, whose recognition may send the audio to the browser vendor's service. Firefox has no speech recognition, so its page has no mic button with this plugin. To recognize speech on a computer of your own, see [Speech server](../plugins/speech-server/README.md); to use Google's live transcription with your own API key, see [Gemini dictation](../plugins/gemini-dictation/README.md). An earlier build's files under `~/.volant/voice/` are no longer used and can be deleted; its Nemotron model also runs in a speech server.

The page says why whenever dictation stops without its Stop, and Browser dictation writes one `Dictation ended:` line to the server log (Server › Server log) for each end, with its cause, length, browser and restarts, but not its words. Edge's speech service drops long dictation after about 30 seconds of speech, so in Edge the page starts a new recognition at the first pause after 25 seconds (`rollovers=1`). When the service drops dictation mid-speech in desktop Chrome or Edge, the page starts a new one with the words kept (`resumes=1`); after two resumes in a row that hear nothing, it stops and says why.

## Verification and troubleshooting

- `npm run verify` checks builds, types and isolated tests.
- Missing native library: run `ldd` on the failing `.node` or `.so` file and install the distribution package for each `not found` entry. Do not copy Windows DLLs into a Linux build.

See [testing.md](testing.md) and [docs/research/](research/README.md) for the recorded checks and their limits.
