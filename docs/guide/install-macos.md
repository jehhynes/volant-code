# Install on macOS

Install Volant Code on a Mac with one command, and run Claude Code, Codex and Antigravity from it. This page covers macOS 15 or newer, on Apple silicon or Intel.

## Before you start

Install these:

- [Node.js](https://nodejs.org/en/download) 24 or newer: `brew install node`
- Git: `brew install git`
- The agents you use, signed in: [Claude Code](https://docs.anthropic.com/en/docs/claude-code), [Codex](https://developers.openai.com/codex/cli/) or [Antigravity](https://antigravity.google/docs/cli)

## Install Volant Code

```bash
npx volant-code@latest
```

This installs Volant Code into `~/.volant` and starts it. The first install also sets it to start with your computer. It then lists any program it did not find, offers to open Volant Code on [your phone and other devices](devices.md) when Tailscale is signed in, prints a sign-in link and opens it in your browser.

- If you install a missing program later, run `node ~/.volant/server.js restart` in a new terminal, so that [Volant Code finds it](autostart-and-tray.md#if-a-program-is-not-found).
- To leave out steps, add `--no-autostart` or `--no-open`.
- Keep `@latest`: without it, npx can run an older copy it downloaded before.

## Folder access

macOS asks before a program reads Desktop, Documents, Downloads or a removable drive, and can refuse one that started in the background without asking. Keep your repositories outside those folders, or allow Node.js in System Settings › Privacy & Security.

## Troubleshooting

- **A session does not start and says `posix_spawnp failed`:** run `npx volant-code@latest` again.
- **Volant Code does not start by itself, or a `volant:` link does nothing:** run `node ~/.volant/server.js autostart on` again. `~/.volant/launchd.log` shows what went wrong.

## Next

- [Run your first session](getting-started.md).
- [Update or uninstall](update-and-uninstall.md) Volant Code.
- [Build from source](build-from-source.md), if you want to change Volant Code itself.
