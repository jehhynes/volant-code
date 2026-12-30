# Update and uninstall

This page is for Volant installed with `npx volant-code@latest`. If you built Volant from its repository, follow [Build from source](build-from-source.md) to update.

## Update

When there is a new version, the bell shows the version and an **Update…** button. The new version also shows in Settings › This environment › General.

1. Press **Update…**, then **Update**.
2. Wait while Volant installs the new version. The server restarts on the new version when the server finishes its current operations, so the restart can come a little later. Open sessions keep running.
3. Each open page then shows **Update ready**. Finish what you are typing, then press **Reload**.

You can also update from a terminal. The update does not remove your settings or your work:

```bash
npx volant-code@latest
```

## Turn off the update check

Volant asks npm once a day whether there is a new version. The request contains no information about you or your work, and Volant does not install the version automatically.

To stop the daily check, turn off **Check for updates** in Settings › This environment › General and press **Save**. **Check now** still works.

## Where your data is stored

Everything is on your computer, in `~/.volant` (`%USERPROFILE%\.volant` on Windows):

| Path | Holds |
|---|---|
| `settings.json` | Your [settings](settings.md) |
| `volant.db` | Your work items and sessions |
| `themes/` | Themes you added |
| `plugins/` | Plugins you installed |
| `server.log`, `holder.log` | Logs |

If you moved the config folder, `settings.json` and `themes/` are in that folder instead. Settings › Advanced shows the folder.

## Uninstall

```bash
npx volant-code@latest uninstall
```

This command stops Volant and removes it, with its autostart and what it added to your agents' settings. Your work items, settings, plugins and logs stay in `~/.volant`. To remove your data too, delete that folder.

If you moved the config folder, your settings and themes are in that folder. The config folder can contain other files, so delete only files that you know belong to Volant. Settings › Advanced shows where the folder is, so look before you uninstall.

The command does not uninstall Volant while sessions are open. First stop the sessions, or add `--yes` to end the sessions. Some sessions, such as Codex sessions, prevent the uninstall even with `--yes` while they work or wait for an answer. Stop those sessions in Volant.
