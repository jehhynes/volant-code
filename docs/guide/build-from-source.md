# Build from source

For working on Volant Code itself. To use it, install it on [Windows](install-windows.md), [Linux](install-linux.md) or [macOS](install-macos.md).

## What you need

- Node.js 26 or newer, with npm
- Git
- The CLI of each agent you use, signed in: [Claude Code](https://docs.anthropic.com/en/docs/claude-code), [Codex](https://developers.openai.com/codex/cli/) or [Antigravity](https://antigravity.google/docs/cli)
- Optional: the [GitHub CLI](https://cli.github.com/), for the GitHub source, and [VS Code](https://code.visualstudio.com/), for Open in VS Code

On Windows:

```powershell
winget install OpenJS.NodeJS Git.Git GitHub.cli
```

On Ubuntu 26.04:

```bash
sudo apt install git curl ca-certificates python3 build-essential nodejs npm
```

On macOS, with [Homebrew](https://brew.sh/):

```bash
brew install node git gh
```

If you use a Node.js version manager, set `sessions.nodePath` in settings.json to the full path of `node` where the server started at login cannot find it.

## Build and install

From the repository root:

```bash
npm ci
npm run verify
npm run install-local
```

`npm run verify` checks builds, types and isolated tests; [testing.md](../testing.md) covers the rest. `npm run install-local` builds Volant Code and installs it into `~/.volant` (`%USERPROFILE%\.volant` on Windows). A running server restarts onto the new build once it is quiet, and the command waits for that. Run it again after each change.

The first time, start the server and open the page. On Linux and macOS:

```bash
node ~/.volant/server.js start
node ~/.volant/server.js web
```

On Windows, in PowerShell:

```powershell
node "$HOME\.volant\server.js" start
node "$HOME\.volant\server.js" web
```

`web` prints a sign-in link for your browser. To start the server with your computer, see [Autostart and the tray icon](autostart-and-tray.md).

## When the build fails

- **`npm run install-local` ends with exit code 3:** `node-pty` is missing, so there is no terminal host. It comes prebuilt for Windows and macOS. Where npm has to build it, install Python and a C++ toolchain: the Visual Studio C++ build tools on Windows, `build-essential` on Linux, or `xcode-select --install` on macOS. Then run `npm ci` and `npm run install-local` again.
- **npm blocks an install script:** read its warning and approve that package. Do not turn off script checks everywhere.
- **A native library is missing on Linux:** run `ldd` on the `.node` or `.so` file that fails, and install the package for each `not found` line.
- **A source's command does not start on Windows:** these run in Git Bash, so check that Git for Windows is installed.
- **A source's command needs a newer bash on macOS:** run `brew install bash` and keep Homebrew's folder first on PATH.

[docs/research/](../research/README.md) records the checks made on each system and their limits.

## Build and release the browser extension

The build puts the extension in `extensions/chrome/dist` and `extensions/firefox/dist`. After a change, run:

```bash
npm run build
npm run lint --workspace @volant/firefox
```

- **Chrome and Edge:** load `extensions/chrome/dist` with **Load unpacked** in `chrome://extensions`, and reload it there after each build.
- **Firefox:** load `extensions/firefox/dist/manifest.json` temporarily in `about:debugging`. A permanent install needs a signed build.

To sign and release the Firefox build:

1. Push your commit to GitHub, and leave nothing uncommitted.
2. Sign in to the GitHub CLI (`gh`).
3. Set `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`, your addons.mozilla.org keys, in the environment or in `~/.volant/amo.env`. On Linux and macOS, run `chmod 600 ~/.volant/amo.env`: a file that others can read is refused.
4. Run `npm run sign --workspace @volant/firefox`.

Install the resulting `extensions/firefox/volant-firefox-signed.xpi` from `about:addons`.
