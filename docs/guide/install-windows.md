# Install on Windows

Install Volant on Windows with one command, and run Claude Code, Codex and Antigravity from it. This page covers Windows 11, on x64 or arm64.

## Before you start

Install these programs:

- [Node.js](https://nodejs.org/en/download) 24 or newer: `winget install OpenJS.NodeJS.LTS`
- [Git for Windows](https://git-scm.com/downloads/win): `winget install Git.Git`
- The agents you use, signed in: [Claude Code](https://docs.anthropic.com/en/docs/claude-code), [Codex](https://developers.openai.com/codex/cli/) or [Antigravity](https://antigravity.google/docs/cli)

## Install Volant Code

```powershell
npx volant-code@latest
```

This command installs Volant into `%USERPROFILE%\.volant` and starts it. The first install also sets Volant to start with your computer. The command then lists any missing program, offers to open Volant on [your phone and other devices](devices.md) when Tailscale is signed in, prints a sign-in link and opens the link in your browser.

- If you install a missing program later, run `node "$HOME\.volant\server.js" restart` in a new terminal, so that [Volant finds it](autostart-and-tray.md#if-a-program-is-not-found).
- To skip a step, add `--no-autostart` or `--no-open`.
- Keep `@latest`: without it, npx can run an older copy that it downloaded before.

## Next

- [Run your first session](getting-started.md).
- [Update or uninstall](update-and-uninstall.md) Volant.
- [Build from source](build-from-source.md), if you want to change Volant itself.
