# Update and uninstall

This page is for Volant Code installed with `npx volant-code@latest`. If you built it from its repository, update it [there](build-from-source.md).

## Update

When there is a new version, the bell shows it, with **Update…**. You can also find it in Settings › This environment › General.

1. Choose **Update…**, then **Update**.
2. Wait while Volant Code installs it. It restarts onto the new version as soon as it is idle, so that can come a little later. Open sessions keep running.
3. Each open page then shows **Update ready**. Finish what you are typing, then select **Reload**.

Or update from a terminal. Your settings and work stay:

```bash
npx volant-code@latest
```

## Turn off the update check

Volant Code asks npm once a day whether there is a new version. It sends nothing about you or your work, and installs nothing by itself.

To stop it, turn off **Check for updates** in Settings › This environment › General and select **Save**. **Check now** still works.

## Where your data lives

Everything is on your computer, in `~/.volant` (`%USERPROFILE%\.volant` on Windows):

| Path | Holds |
|---|---|
| `settings.json` | Your [settings](settings.md) |
| `volant.db` | Your work items and sessions |
| `themes/` | Themes you added |
| `plugins/` | Plugins you installed |
| `server.log`, `holder.log` | Logs |

If you moved the config folder, `settings.json` and `themes/` are there instead. Settings › Advanced shows where.

## Uninstall

```bash
npx volant-code@latest uninstall
```

This stops Volant Code and removes it, with its autostart and what it added to your agents' settings. Your work items, settings, plugins and logs stay in `~/.volant`. To remove them too, delete that folder, and your config folder if you moved it.

It refuses while sessions are open. Stop them first, or add `--yes` to end them. Some sessions, such as Codex's, block it even with `--yes` while they work or wait for an answer; stop those in Volant Code.
