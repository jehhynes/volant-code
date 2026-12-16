# Writing a plugin

A plugin is a folder with a `volant-plugin.json` manifest. It can add source kinds, its own settings, server routes and one app, which is a frame in the page. Its server code runs inside the Volant Code server with your account's access, and nothing restricts it. Its frame runs in the page's sandbox and reaches only the routes it declares. See [product.md](product.md) (Plugins) for what the operator sees, and [architecture.md](architecture.md#extension-points-and-plugin-architecture) for how the server loads it.

## Folder and manifest

```json
{
  "id": "week-log",
  "name": "Week log",
  "version": "1.0.0",
  "protocol": 1,
  "server": "dist/index.mjs",
  "ui": "ui",
  "fields": [{ "key": "days", "label": "Days to show", "type": "integer", "default": 7, "min": 1, "max": 14 }],
  "routes": { "summary": { "scope": "page" } },
  "app": { "icon": { "codicon": "calendar" }, "entry": "ui/app.html" }
}
```

| Key | Meaning |
|---|---|
| `id` | Lowercase letters, digits and hyphens. It is the key under `plugins` in settings.json and in every URL. |
| `name`, `version` | Shown in Settings › Plugins. The version is free text. |
| `protocol` | The plugin protocol, `1`. Volant Code refuses any other value with "update Volant Code" or "update the plugin". Keys added within protocol 1 are optional; an older Volant Code warns of a key it does not know. |
| `server` | An ES module inside the folder, whose default export is a `PluginModule`. |
| `ui` | A folder inside the plugin's folder that the frame's files are served from. |
| `fields` | The plugin's own settings under `plugins.<id>`, drawn on its Settings page. Each field is declared as a source kind's: `key`, `label`, `type` (`text`, `integer`, `boolean`, `list`, `map`, `path` or `select`), and optional `help`, `hint`, `default`, `min`, `max`, `options` and `advanced`. `path`, `off` and `release` are reserved, and a key may not hold a dot. |
| `routes` | The routes the frame calls, each `{ "scope": "page" }`. |
| `app` | An icon-strip button whose view is the frame at `entry`, a file under `ui`. The icon is `{ "codicon": "<name>" }` or SVG data as a source kind's icon. |
| `defaultOn` | For an included plugin: `true` turns it on in an environment that never turned it on or off. Other plugins ignore it. |

## Server module

The module's default export is `{ sources?, create?, parse? }`:

- `sources`: source kinds, each a `SourcePlugin` (`kind`, `label`, `settings: { fields, parse }`, `create`, and optional `icon`, `keyLabel` and `describe`). A source in settings.json whose `kind` names one is built with its `create`.
- `parse(options)`: checks across the plugin's own keys that the field types cannot express. It answers `{ value, issues: [] }`, or `{ value: null, issues: [{ path, text }] }`.
- `create(settings, { log })`: runs when the plugin loads, again after its keys change, and after Reload of a changed module. It answers `{ routes?, stop? }`. `stop` ends what `create` started, such as timers and sockets, before the next `create` and at shutdown. `log.info`, `log.warn` and `log.error` write server log lines under the plugin's ID.

A route is `async (input, call) => value`. `call.projects` names the calling page's projects, `call.workItems.list({ groups?, since? })` reads their work items, and `call.local` is true only for this computer's page. A paired device's page can call every route, so a route that should answer only this computer checks `call.local`. A route has 15 seconds to answer, and its answer must be JSON of at most 1,000,000 characters.

The types come from `@volant/core`'s root entry. Depend on it as a types-only `file:` dependency on a Volant Code checkout's `packages/core`.

## Frame

The frame is `ui/<entry>`, in a sandbox with an opaque origin and a CSP that lets its scripts fetch nothing. It loads `_volant/ui.js` and `_volant/base.css` from beside its own files:

```html
<link rel="stylesheet" href="_volant/base.css" />
<script src="_volant/ui.js"></script>
<script>
  volant.ready(async (context) => {
    const summary = await volant.call('summary', {});
    // …draw it…
  });
</script>
```

`window.volant` holds `ready(handler)`, `call(route, input)`, `open(target)` (a link or a work item, at the operator's press only), `copy(text)` and `on('context' | 'theme', handler)`. The context names the environment, the page's checked projects and whether the page has a phone's layout. `base.css` styles text, buttons and fields with the page's theme variables.

## Development loop

1. Build the server module into one file with its dependencies bundled, such as with esbuild. Only the entry file is imported again on Reload.
2. In Settings › Plugins, choose Add plugin… and type the folder. Volant Code reads the manifest as data and shows what the plugin adds. A folder outside your home folder gets a link, `~/volant-plugins/<id>` (a junction on Windows), because settings.json names plugin folders under `~` so that environments sharing the file can each find theirs. Add puts the plugin in the draft, and Save loads it.
3. After each build, press Reload on the plugin's page. The server imports the changed module again, without a restart, and makes its instance again. Node keeps each earlier import in memory until the server restarts.
4. The On switch turns a plugin off on Save: its keys stay, nothing of it loads or is served, and its sources warn that it is off. Remove… takes it out of settings.json on Save; its folder and link stay.

Settings checks a draft as data only. Until Save puts a new, moved or turned-on plugin in force, its module is not imported or run, and a source of a kind it adds shows a warning that the plugin loads when settings are saved. If the saved file then turns out invalid, such as for a source kind that clashes with another plugin's, Save says so and the settings before it stay in force. Only Reload imports a rebuilt module; a save, or a change to settings.json, keeps the build in force.

Add plugin…, the On switch, Reload and Remove… are on this computer's page only, because they choose the code the server runs. A paired device shows the plugins and edits their own fields.

## Included plugins

A plugin can ship inside Volant Code's install, built from this repository, with the contract above, so it can move to its own repository later unchanged. To add one:

1. Create `plugins/<id>/` with a `package.json` named `@volant/plugin-<id>`, private, whose `build` script writes the plugin's folder to `plugins/<id>/dist/` (its `volant-plugin.json`, a bundled server module and its files).
2. Add `plugins/<id>` to the root `package.json` workspaces and `@volant/plugin-<id>` to `apps/server/package.json` dependencies, so `npm run build` builds it before the server.

The server's carried build ([carried.cjs](../apps/server/carried.cjs)) copies each `plugins/*/dist` into its `included/<id>`, with Volant Code's version in the manifest, and fails without a built manifest of that ID; `npm run install-local` and the release build install them in `~/.volant/included/<build>`. An included plugin is off in each environment until turned on in Settings › Plugins, unless its manifest says `"defaultOn": true`.

## Testing

Test the module's routes and source kinds with Vitest in the plugin's repository, importing the contract types from the checkout. Use recorded, scrubbed fixtures for anything the plugin fetches. For the frame, open the plugin's app on an isolated server (see [testing.md](testing.md#isolated-servers)).

## Release

Publish a release on GitHub that is not a prerelease, with the tag `v<x.y.z>` and two files: `<id>-<x.y.z>.zip`, holding `volant-plugin.json` at its root and the built files (Volant Code runs no build or package script), and `checksums.txt` in `sha256sum` format listing the zip. The zip must meet the archive rules in [archive.mjs](../packages/server/src/plugins/archive.mjs): only files and folders, stored or deflated; relative paths that Windows and macOS keep apart; at most 10 MB, 2,000 entries and 30 MB unpacked; `server` a `.mjs` file, or a `.js` file under a `package.json` with `"type": "module"`.

Settings › Plugins › Install from GitHub… on the computer that runs Volant Code reads the repository's latest release with your `gh` (a private repository needs your `gh` account's access), checks and unpacks it without running it, and shows what it holds. Install and turn on installs it into `~/.volant/plugins/<id>/<zip SHA-256>` and pins the release in settings.json. Installing a later release of the same repository replaces the one installed, and the earlier one runs again where the later one fails to start. A plugin may keep its development folder beside its release; each computer runs the one it chose on the plugin's page. Set release pin… on a development plugin's page pins a release beside its folder without installing it here, for the environments that run the release.

Each plugin's page checks the repository's latest release when it opens, and Settings › Plugins at most once a day, and offers Update to a later one; nothing updates by itself. Since environments share settings.json, a computer whose release is not the pinned one says so, such as "Runs v1.0.0; settings pin v1.1.0", with Update here or Install here, which install the pinned tag; a tag or zip changed since it was pinned or installed is shown with both digests before it installs. The confirm's "Also update my other environments", unchecked by default, installs the same pin on each paired environment once it runs here; each one installs it only where its own settings.json pins the plugin from that repository and it runs the release, and the outcome lists what each did.

## Listing

The [plugin index](https://github.com/jehhynes/volant-plugin-index) lists plugins by their repository's numeric GitHub ID; its README has the entry format and its bot's checks, and its maintainer merges entries at his discretion. Settings › Plugins › Browse… shows the listed plugins, each with its availability and its open, unverified reports. Volant Code installs a listed plugin's release only with a valid scan record, so scan each release from your release workflow at its tag:

```yaml
scan:
  needs: release
  permissions: { contents: read, id-token: write, attestations: write }
  uses: jehhynes/volant-code/.github/workflows/plugin-scan.yml@plugin-scan/v1
  with: { route: anthropic }
  secrets:
    ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

The [scan](../tools/plugin-scan/) checks the zip under the archive rules, reads every text file with one Claude Opus 5.5 pass and fixed checks, and attests the result for that zip, tag and commit. A file it cannot read (a native module, `.wasm`, an archive or another binary that is not an image or a font) makes the scan incomplete, so such a plugin can only be installed unlisted. The confirm of a listed release shows the scan line, such as "Author-run automated scan (v1, Claude Opus 5.5 via Anthropic) reported no findings", with each finding, unexplained hit and unread file, the scan version and the policy revision this Volant Code bundles ([scan-versions.json](../tools/plugin-scan/scan-versions.json)). Without a valid record, or with one from a withdrawn or unknown scan version, it says why and installs nothing. An unlisted plugin needs no scan.
