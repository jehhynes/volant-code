# Writing a plugin

A plugin is a folder with a `volant-plugin.json` manifest. It can add source kinds, its own settings, server routes, and a page module that draws an app and a gauge in the page or turns speech into words for its mics. Its server code runs inside the Volant Code server, and its page module inside the page, each with your account's access, and nothing restricts either. Nothing in this contract is a compatibility promise: a plugin rebuilds against the Volant Code it runs in, and one that no longer fits fails to load, start or draw, which its card shows with "Update the plugin." See [product.md](../product.md) (Plugins) for what the operator sees, and [architecture.md](../architecture.md#extension-points-and-plugin-architecture) for how the server loads it.

## Folder and manifest

```json
{
  "id": "week-log",
  "name": "Week log",
  "version": "1.0.0",
  "server": "dist/index.mjs",
  "page": "dist/page.mjs",
  "fields": [{ "key": "days", "label": "Days to show", "type": "integer", "default": 7, "min": 1, "max": 14 }],
  "app": { "icon": { "codicon": "calendar" } }
}
```

| Key | Meaning |
|---|---|
| `id` | Lowercase letters, digits and hyphens. It is the key under `plugins` in settings.json and in every URL. |
| `name`, `version` | Shown in Settings › Plugins. The version is free text. |
| `icon` | Optional icon in Settings › Plugins (`{ "codicon": "<name>" }` or SVG data); falls back to `app.icon`, then a plug. |
| `server` | An ES module inside the folder, whose default export is a `PluginModule`. |
| `page` | One bundled `.mjs` file inside the folder: the page module (§ Page module). Only this file is served to the page. |
| `fields` | The plugin's own settings under `plugins.<id>`, drawn on its Settings page. Each field is declared as a source kind's: `key`, `label`, `type` (`text`, `integer`, `boolean`, `list`, `map`, `path`, `select` or `secret`), and optional `help`, `hint`, `default`, `min`, `max`, `options` and `advanced`. `path`, `off` and `release` are reserved, and a key may not hold a dot. A `secret`, such as an API key, is typed on the plugin's page, on a paired device too, and kept in that environment's store: no page shows it again, settings.json never holds it, and the server module reads it with `secret(key)`. |
| `app` | An icon-strip button whose view the page module's `App` draws; it needs `page`. The icon is `{ "codicon": "<name>" }` or SVG data as a source kind's icon. |
| `dictation` | `true` for a plugin whose page module gives a `dictation` provider; it needs `page`. Settings › Display's Dictation lists it while it is on. |
| `guide` | The https address of the plugin's setup guide, which its card in Settings › Plugins links. |
| `defaultOn` | For an included plugin: `true` turns it on in an environment that never turned it on or off. Other plugins ignore it. |

## Server module

The module's default export is `{ sources?, create?, parse? }`:

- `sources`: source kinds, each a `SourcePlugin` (`kind`, `label`, `settings: { fields, parse }`, `create`, and optional `icon`, `keyLabel` and `describe`). A source in settings.json whose `kind` names one is built with its `create`.
- `parse(options)`: checks across the plugin's own keys that the field types cannot express. It answers `{ value, issues: [] }`, or `{ value: null, issues: [{ path, text }] }`.
- `create(settings, { log, pages, usage, secret })`: runs when the plugin loads, again after its keys change, and after Reload of a changed module. It answers `{ routes?, stop? }`. `stop` ends what `create` started, such as timers and sockets, before the next `create` and at shutdown. `log.info`, `log.warn` and `log.error` write server log lines under the plugin's ID. `pages.opened(handler(key, send))` and `pages.closed(handler(key))` hear each page's stream open and close, `pages.pages()` lists those open now, and `pages.send(key, data)` or the handler's `send(data)` sends `data` to that page as the plugin's event; its handlers go when the instance stops. `usage.holder()` and `usage.sessions()` give Volant Code's own memory, which only the server knows. `secret(key)` gives the manifest's `secret` field as it is now, or null; read it at each use, and put it in no answer, error or log line.

A server module that adds one source kind, where `openTickets` and `describe` are your own calls to the tracker:

```js
export default {
  sources: [{
    kind: 'my-tracker',
    label: 'My tracker',
    settings: { fields: [], parse: () => ({ value: {}, issues: [] }) },
    create: (name) => ({
      name,
      poll: async () => ({ tickets: await openTickets() }),
      context: async (ticket) => ({ context: await describe(ticket) }),
    }),
  }],
};
```

`poll` answers every ticket now in scope, each a `PolledTicket`, and `context` the text triage and `{{ticket.context}}` read ([source.ts](../../packages/domain/src/contract/source.ts)).

A route is `async (input, call) => value`, which the page module calls by name. `call.projects` names the calling page's projects, `call.workItems.list({ groups?, since? })` reads their work items, and `call.local` is true only for this computer's page. A paired device's page can call every route, so a route that should answer only this computer checks `call.local`. A route has 15 seconds to answer, and its answer must be JSON of at most 1,000,000 characters.

The types come from `@volant/core`'s root entry. Depend on it as a types-only `file:` dependency on a Volant Code checkout's `packages/core`.

## Page module

The page imports the module from its own environment only, at `/page/plugin/<id>.mjs?h=<hash>`, where the hash names its bytes, so each build is a new module. It never runs a module another environment served, so an app whose plugin only another environment runs has no button there. The default export is `start(host)`, which answers what the plugin draws:

```js
export default function start(host) {
  host.style(css);
  return { App, gauge: { Strip, Line, note }, server: { label, Page } };
}
```

- `App({ environment, projects, phone })`: the app's view, for the environment its picker chose. Reload and a new choice draw it anew.
- `gauge`: `Strip` in the icon strip's gauge area, and optional `Line({ address })` above Server's sessions, inside Sessions' frame, which names its environment (a line laid out by `@container sessions`, compact under 700 px) and `note(address)` in Server's environment picker. Every plugin with a gauge draws its `Strip` in load order; the first with `Line` or `note` draws those.
- `server`: `{ label, Page }`, an entry named `label` in Server's navigation after Server log, on every layout, whose page draws `Page({ address })` for the environment Server log's picker chose, with no picker of its own in its bar, edge to edge with no side padding of the pane, so it lays out its own. A page whose plugin goes away shows Sessions in its place. Only the page's own environment's modules run, so the entry shows only where that environment runs the plugin; a module there that collects nothing itself can still draw what a paired environment sends.
- `dictation`: what turns speech into words for the page's mics once the operator chooses the plugin in Settings › Display, a `DictationProvider` ([dictationProvider.ts](../../packages/web/src/plugins/dictationProvider.ts)). The page draws the mics and places the words; the provider hears them. `start({ language }, events)` runs in the press itself, so it may open the microphone, and answers `{ stop, cancel }`. It tells the page `listening()`, `interim(text)`, the words that may still change, in place of those before, and `final(text)`, words that will not; then, once, `ended({ reason, error? })`, `stopped` after `stop` and the last words, `paused` when it stopped listening by itself, or `failed`. The page keeps the interim words left at an end. After `stop` it has to end by its own time limit; after `cancel` it says nothing more. A provider whose words trail the speech sets `trails`, so Send, a hold's release and a question card's Send wait for its last words first, and send nothing when it fails. `release()` lets go of what it holds between dictations once another provider is chosen. The page logs nothing about a dictation: a plugin that needs a record calls a route of its server module, whose `log` writes to the server log, and never puts words in it.
- `stop()`: ends what `start` began, before a new build starts and when the plugin goes off.

`host` holds `slice(name, initial)` (a store slice kept across restarts), `style(css)`, `choices()` (the environments Server's picker offers, which run a checked project), `environments()` (every one the page is connected to), `connected(address)`, `state(address)` (`on`, `off`, `problem`, `absent` or `older`), `on(handler(environment, data))` for the plugin's events from every reached environment, `hello(handler(environment, { key, host }))`, `call(route, input, address?)`, `openServer(address)`, `openWorkItem(address, id)`, `projects()` and `phone()`. Events and `hello`s that arrive while the module imports are given to it, the latest of each environment, once it starts.

The module renders with the page's own Preact. Build it with [tools/plugin-page.mjs](../../tools/plugin-page.mjs), which bundles everything else and reads `@volant/page`, `preact`, `preact/hooks` and `preact/jsx-runtime` from the page ([exports.ts](../../packages/web/src/plugins/exports.ts)); a `.css` import comes as text for `host.style`. A module that fails to import or start, or a contribution that throws while it draws, shows why in its place and in its row.

## Development loop

1. Build the server module into one file with its dependencies bundled, such as with esbuild, and the page module with `tools/plugin-page.mjs`. Only the server module's entry file is imported again on Reload; a rebuilt page module loads with its new hash.
2. In Settings › Plugins, choose Add plugin folder… and type the folder. Volant Code reads the manifest as data and shows what the plugin adds. A folder outside your home folder gets a link, `~/volant-plugins/<id>` (a junction on Windows), because settings.json names plugin folders under `~` so that environments sharing the file can each find theirs. Add puts the plugin in the draft, and Save loads it.
3. After each build, press Reload on the plugin's card in Settings › Plugins. The server imports the changed module again, without a restart, and makes its instance again. Node keeps each earlier import in memory until the server restarts.
4. The On switch turns a plugin off on Save: its keys stay, nothing of it loads or is served, and its sources warn that it is off. Remove… takes it out of settings.json on Save; its folder and link stay.

Settings checks a draft as data only. Until Save puts a new, moved or turned-on plugin in force, its module is not imported or run, and a source of a kind it adds shows a warning that the plugin loads when settings are saved. If the saved file then turns out invalid, such as for a source kind that clashes with another plugin's, Save says so and the settings before it stay in force. Only Reload imports a rebuilt server module; a save, or a change to settings.json, keeps that build in force. A rebuilt page module is read again whenever the plugins load, a save included, and the page imports it by its new hash.

Add plugin folder…, the On switch, Reload and Remove… are on this computer's page only, because they choose the code the server runs. A paired device shows the plugins and edits their own fields.

## Included plugins

A plugin can ship inside Volant Code's install, built from this repository, with the contract above, so it can move to its own repository later unchanged. To add one:

1. Create `plugins/<id>/` with a `package.json` named `@volant/plugin-<id>`, private, whose `build` script writes the plugin's folder to `plugins/<id>/dist/` (its `volant-plugin.json`, a bundled server module and its files).
2. Add `plugins/<id>` to the root `package.json` workspaces and `@volant/plugin-<id>` to `apps/server/package.json` dependencies, so `npm run build` builds it before the server.

A plugin that streams the microphone to a recognizer bundles `@volant/dictation` ([packages/dictation](../../packages/dictation)): its page module calls `registerCapture()` as it loads and gives `streamedDictation(host, import.meta.url, name)`, and its server module's `create` answers `dictationServer(recognizer, log)`. Its messages reach the operator and the server log, so a `Recognizer` puts no address or remote message that may hold a key in them.

The server's carried build ([carried.cjs](../../apps/server/carried.cjs)) copies each `plugins/*/dist` into its `included/<id>`, with Volant Code's version in the manifest, and fails without a built manifest of that ID; `npm run install-local` and the release build install them in `~/.volant/included/<build>`. An included plugin is off in each environment until turned on in Settings › Plugins, unless its manifest says `"defaultOn": true`. The load meter ([plugins/load-meter](../../plugins/load-meter)) draws a gauge, Zoho Desk ([plugins/zoho](../../plugins/zoho)), off by default, adds the `zoho` source kind, and Browser dictation ([plugins/browser-dictation](../../plugins/browser-dictation)) dictates with the browser's speech recognition. Speech server ([plugins/speech-server](../../plugins/speech-server/README.md)), off by default, dictates through a sherpa-onnx streaming server, and Gemini dictation ([plugins/gemini-dictation](../../plugins/gemini-dictation/README.md)), off by default, through Google's live transcription. Their tests run with the other workspaces', and [boundaries.mjs](../../tools/boundaries.mjs) holds an included plugin to what a plugin of its own repository has: `@volant/page`, `preact`, `preact/hooks`, `preact/jsx-runtime`, the bundled `@volant/dictation` and Node's modules, and as types `@volant/core`'s root and `packages/web/src`.

## Testing

Test the module's routes and source kinds with Vitest in the plugin's repository, importing the contract types from the checkout. Use recorded, scrubbed fixtures for anything the plugin fetches. For the page module, open the plugin's app on an isolated server (see [testing.md](../testing.md#isolated-servers)).

## Release

Publish a release on GitHub that is not a prerelease, with the tag `v<x.y.z>` and two files: `<id>-<x.y.z>.zip`, holding `volant-plugin.json` at its root and the built files (Volant Code runs no build or package script), and `checksums.txt` in `sha256sum` format listing the zip. The zip must meet the archive rules in [archive.mjs](../../packages/server/src/plugins/archive.mjs): only files and folders, stored or deflated; relative paths that Windows and macOS keep apart; at most 10 MB, 2,000 entries and 30 MB unpacked; `server` a `.mjs` file, or a `.js` file under a `package.json` with `"type": "module"`; `page` a `.mjs` file in the zip.

To install a release that the plugin index does not list, such as a private repository's, choose Add from GitHub… in the ⋯ menu of Settings › Plugins on the computer that runs Volant Code and type the repository as `owner/name`: your `gh` must read it and its latest release must be a plugin release. It adds the repository to Browse (settings.json's `pluginRepositories`, which environments sharing the file each read with their own `gh`) and installs nothing. Its listing page reads the latest release, checks and unpacks it without running it, and its Install… shows what it holds. Install and turn on installs it into `~/.volant/plugins/<id>/<zip SHA-256>` and pins the release in settings.json. Installing a later release of the same repository replaces the one installed, and the earlier one runs again where the later one fails to start. A plugin may keep its development folder beside its release; each computer runs the one it chose on the plugin's card. Set release pin… on a development plugin's card pins a release beside its folder without installing it here, for the environments that run the release.

A plugin's page, for one with its own settings, checks the repository's latest release when it opens, and Settings › Plugins at most once a day, and offers Update to a later one; nothing updates by itself. Since environments share settings.json, a computer whose release is not the pinned one says so, such as "Runs v1.0.0; settings pin v1.1.0", with Update here or Install here, which install the pinned tag; a tag or zip changed since it was pinned or installed is shown with both digests before it installs. The confirm's "Also update my other environments", unchecked by default, installs the same pin on each paired environment once it runs here; each one installs it only where its own settings.json pins the plugin from that repository and it runs the release, and the outcome lists what each did.

## Listing

The [plugin index](https://github.com/jehhynes/volant-plugin-index) lists plugins by their repository's numeric GitHub ID; its README has the entry format and its bot's checks, and its maintainer merges entries at his discretion. Settings › Plugins › Browse shows the listed plugins, each with its availability and its open, unverified reports. Volant Code installs a listed plugin's release only with a valid scan record, so scan each release from your release workflow at its tag:

```yaml
scan:
  needs: release
  permissions: { contents: read, id-token: write, attestations: write }
  uses: jehhynes/volant-code/.github/workflows/plugin-scan.yml@plugin-scan/v1
  with: { route: anthropic }
  secrets:
    ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

The [scan](../../tools/plugin-scan/) checks the zip under the archive rules, reads every text file with one Claude Opus 5.5 pass and fixed checks, and attests the result for that zip, tag and commit. A file it cannot read (a native module, `.wasm`, an archive or another binary that is not an image or a font) makes the scan incomplete, so such a plugin can only be installed unlisted. The confirm of a listed release shows the scan line, such as "Author-run automated scan (v1, Claude Opus 5.5 via Anthropic) reported no findings", with each finding, unexplained hit and unread file, the scan version and the policy revision this Volant Code bundles ([scan-versions.json](../../tools/plugin-scan/scan-versions.json)). Without a valid record, or with one from a withdrawn or unknown scan version, it says why and installs nothing. An unlisted plugin needs no scan.
