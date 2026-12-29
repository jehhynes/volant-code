# Install on Linux

Install Volant Code on Linux with one command, and run Claude Code, Codex and Antigravity from it. This page covers Ubuntu 26.04 with GNOME. Other distributions work with equivalent packages.

## Before you start

Install these:

- [Node.js](https://nodejs.org/en/download) 24 or newer. Where your distribution has an older one, use nodejs.org or a version manager.
- Git: `sudo apt install git`
- The agents you use, signed in: [Claude Code](https://docs.anthropic.com/en/docs/claude-code), [Codex](https://developers.openai.com/codex/cli/) or [Antigravity](https://antigravity.google/docs/cli)

## Install Volant Code

```bash
npx volant-code@latest
```

This installs Volant Code into `~/.volant` and starts it. The first install also sets it to start with your computer. It then lists any program it did not find, offers to open Volant Code on [your phone and other devices](devices.md) when Tailscale is signed in, prints a sign-in link and opens it in your browser. Over SSH, or in a shell without a desktop, open the printed link yourself.

- If you install a missing program later, run `node ~/.volant/server.js restart` in a new terminal, so that [Volant Code finds it](autostart-and-tray.md#if-a-program-is-not-found).
- To leave out steps, add `--no-autostart` or `--no-open`.
- Keep `@latest`: without it, npx can run an older copy it downloaded before.

## Next

- [Run your first session](getting-started.md).
- [Update or uninstall](update-and-uninstall.md) Volant Code.
- [Build from source](build-from-source.md), if you want to change Volant Code itself.
