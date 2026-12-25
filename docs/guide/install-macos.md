# Install on macOS

This guide covers macOS 15 or newer, on Apple silicon or Intel.

## Tested in CI only

macOS support is tested only on GitHub's `macos-latest` runner ([macos.yml](../../.github/workflows/macos.yml)), which runs the whole suite, including the terminal host's node-pty tests, and, on that runner alone, loads a launchd agent, opens a `volant:` link through the link app ([autostart.macos.int.test.ts](../../packages/server/src/install/test/autostart.macos.int.test.ts)). Nobody has yet used Volant Code on a real Mac, so these are unverified there:

- **Autostart:** the login agent starting the server at login, the supervisor agent starting it again after a crash, and the Background Items notice.
- **Tailscale:** the app's CLI at `/Applications/Tailscale.app/Contents/MacOS/Tailscale` answering `status --json`.
- **Terminal:** node-pty sessions in the terminal host with real harness CLIs, and Open in VS Code.
- **Notifications:** that the browser's notifications show once turned on in the bell, and what selecting one opens.

Report what you find in an issue.

## Install

Install Node.js 24 or newer (`brew install node`, or [nodejs.org](https://nodejs.org/en/download)), Git and the CLI of each agent you use, listed under [System dependencies](#system-dependencies), then run this from a shell whose PATH finds them:

```bash
npx volant-code@latest
```

It installs into `~/.volant`, starts the server, turns on autostart at the first install, lists the programs it did not find and opens the web UI. `--no-autostart` and `--no-open` leave those steps out. Keep `@latest`: without it, npx can run an older copy it downloaded before. The server and its login start run on the Node.js that ran this command, so after removing that Node.js, as a version manager does, run it again and then `node ~/.volant/server.js autostart on`.

`npx volant-code@latest uninstall` stops Volant Code and removes the program, its login start and its hooks in the agent CLIs' settings, and keeps your work items, settings and logs in `~/.volant`. It refuses while sessions are open; `--yes` ends them, but a session at work in Codex you stop in the web UI first.

## Build from source

### System dependencies

Use Node.js 26 or newer, npm, Git and the CLI of each harness you use (`claude`, `codex` or `agy`), signed in. If you use the GitHub source, install and sign in to the GitHub CLI (`gh`). Install VS Code if you use the web UI's Open in VS Code.

With [Homebrew](https://brew.sh/):

```bash
brew install node git gh
```

For other Node.js sources, see [Node.js downloads](https://nodejs.org/en/download). Install and sign in to the CLI of each harness you use, such as [Claude Code](https://docs.anthropic.com/en/docs/claude-code) or the [Codex CLI](https://developers.openai.com/codex/cli/); `npm ci` installs no harness CLI. For Open in VS Code, install [VS Code](https://code.visualstudio.com/) in Applications; Volant Code finds its `code` command there when `code` is not on PATH.

Source commands run with `bash`. macOS ships bash 3.2; if a source's commands need a newer bash, `brew install bash` and keep Homebrew's folder first on PATH.

If Node.js comes from a version manager, keep that installation rather than adding a second one, and set `sessions.nodePath` to its absolute executable path when the server started at login cannot find `node`. Check the versions your shell uses:

```bash
node --version
npm --version
git --version
claude --version
codex --version
command -v node claude codex git gh
```

### Build and install Volant Code

From the repository root:

```bash
npm ci
npm run verify
npm run install-local
```

`npm run install-local` builds Volant Code and installs the server, the terminal host, the web UI's assets and the browser extension into `~/.volant`; a running server restarts onto the new build once it is quiet, and the command waits for that. `node ~/.volant/server.js start` then starts the server.

To start the server at login and from `volant:` links, and have it started again if it crashes, run `node ~/.volant/server.js autostart on` with the Node.js the server should use, from a shell whose PATH finds your harness CLIs, Git and `gh`. It writes:

- the launchd agent `~/Library/LaunchAgents/com.volantcode.start.plist`, which runs `server.js start` at login;
- the app `~/Applications/Volant Code Link.app`, which handles `volant:` links, registered with Launch Services;
- the launchd agent `~/Library/LaunchAgents/com.volantcode.supervisor.plist`, which runs the supervisor, and loads it with `launchctl bootstrap gui/<uid>`.

Both agents run with the PATH of the shell that ran `autostart on`, since launchd's own PATH (`/usr/bin:/bin:/usr/sbin:/sbin`) lacks Homebrew's folders and the harness CLIs; run `autostart on` again after PATH changes. macOS shows a Background Items Added notice for the agents; keep them allowed in System Settings › General › Login Items & Extensions. `node ~/.volant/server.js autostart status` shows each entry and whether the supervisor runs; `launchctl print gui/$(id -u)/com.volantcode.supervisor`, `~/.volant/launchd.log` and `~/.volant/server.log` show what they did. `node ~/.volant/server.js autostart off` removes them, leaving the server running.

Run `node ~/.volant/server.js web` for a sign-in link to the web UI, and open it in your browser. Reinstall after a change with `npm run install-local`; for checks, see [testing.md](../testing.md).

Optional native npm dependencies must install: `node-pty` ships prebuilt binaries, with their `spawn-helper`, for macOS on Apple silicon and Intel. Without `node-pty`, the build has no terminal host native module and `npm run install-local` refuses the release (exit code 3), leaving the installed Volant Code as it was. Where npm builds it from source, install the Xcode Command Line Tools (`xcode-select --install`). If npm blocks an install script, read its warning and approve that package before rebuilding; do not turn off script checks globally.

For browser integration:

```bash
npm run lint --workspace @volant/firefox
```

Load `extensions/chrome/dist` unpacked in Chrome or Edge, or `extensions/firefox/dist/manifest.json` temporarily from Firefox's `about:debugging`. A permanent Firefox install needs the signed build ([install-browser-extension.md § Building and releasing from the repository](install-browser-extension.md#building-and-releasing-from-the-repository)). The app shortcut download makes Windows and Linux shortcuts only; on a Mac, open the hosted app window with More actions › Open in the extension.

## Remote access

For paired devices over Tailscale, install the [Tailscale app](https://tailscale.com/download/mac) in Applications. Volant Code runs `tailscale` from PATH, else the app's own `/Applications/Tailscale.app/Contents/MacOS/Tailscale`.

macOS asks before a program reads Desktop, Documents, Downloads or a removable volume. A server started at login may get no prompt and be refused, so keep repositories outside those folders, or allow the Node.js that runs the server in System Settings › Privacy & Security.

## Dictation

Dictation uses the plugin chosen in Settings › Display. The default, Browser dictation, uses the browser's own speech recognition, so it needs no models or audio packages on this computer: use the web UI in Google Chrome or Microsoft Edge, whose recognition may send audio to the browser vendor's service. Firefox has no speech recognition, so its page has no mic button with this plugin. To recognize speech on a computer of your own, see [Speech server](../../plugins/speech-server/README.md); to use Google's live transcription with your own API key, see [Gemini dictation](../../plugins/gemini-dictation/README.md).

## Verification and troubleshooting

- `npm run verify` checks builds, types and isolated tests.
- A session that will not start with `posix_spawnp failed`: node-pty's `spawn-helper` lost its execute bit; install again with `npx volant-code@latest`, or from source with `npm ci`, then `npm run install-local`.
- The supervisor does not run: check `launchctl print gui/$(id -u)/com.volantcode.supervisor` and `~/.volant/launchd.log`, then run `node ~/.volant/server.js autostart on` again.
- A `volant:` link does nothing: run `autostart status`, then `autostart on` again, which rebuilds and registers the link app.

See [testing.md](../testing.md) and [docs/research/](../research/README.md) for the recorded checks and their limits.
