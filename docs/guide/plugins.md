# Writing a plugin

A plugin is a folder with a `volant-plugin.json` manifest. It can add source kinds, its own settings, server routes, and a page module that draws an app, a gauge, a page in Server or a tab in each work item, or turns speech into words for its mics.

Its server code runs inside the Volant Code server, and its page module inside the page, each with your account's access, and nothing restricts either.

The contract can change with any version of Volant Code. Rebuild your plugin against the version it runs in; one that no longer fits does not load, and its card says "Update the plugin."

For what a user sees, see [Installing plugins](installing-plugins.md); for how the server loads a plugin, [architecture.md](../architecture.md#extension-points-and-plugin-architecture).

To have an agent write a ticket source for you, see [Have an agent build one](installing-plugins.md#have-an-agent-build-one).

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
- `create(settings, { log, pages, usage, secret, environments, notice, run, server })`: runs when the plugin loads, after its keys change, and after Reload of a changed module. It answers `{ routes?, stop? }`. `stop` ends what `create` started, such as timers and sockets, before the next `create` and at shutdown.

`create` is given:

| Name | Use |
|---|---|
| `log.info`, `log.warn`, `log.error` | Write a line to the server log under the plugin's ID. |
| `pages.opened(handler(key, send))`, `pages.closed(handler(key))` | Hear each page connect and disconnect. The handlers go when the instance stops. |
| `pages.pages()` | The pages connected now. |
| `pages.send(key, data)`, or the handler's `send(data)` | Sends `data` to that page as the plugin's event. |
| `usage.holder()`, `usage.sessions()` | Volant Code's own memory use. |
| `secret(key)` | A `secret` field's value now, or null. Read it at each use, and never put it in an answer, an error or a log line. |
| `environments.send(data)` | Sends `data`, JSON of at most 15,000 characters, to the same plugin on every paired environment, once this server is up. It answers `{ machine, error }` for each: `error` is null, or why that one did not take it, such as the plugin being off there. Nothing is queued or sent again. |
| `environments.received(handler(machine, data))` | Hears what the same plugin on a paired environment sent. Check `data` as you would any request. |
| `notice(text)` | Shows `text` in the bell under the plugin's name, in place of its notice before. `null` takes it away. |
| `run(label, work)` | Runs `work` as one of the server's operations: a restart onto a new build waits for its end, and names `label` meanwhile. |
| `server` | `home`, the folder whose `.volant` holds this server; `build`, the build it runs; `installedBuild()`, the build it restarts onto once quiet; and `source`, the `checkout` and `commit` of a build from source, null for one from npm. |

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
  return { App, gauge: { Strip, Line, note }, server: { label, Page }, workItem: { label, icon, Tab, shows } };
}
```

- `App({ environment, projects, phone })`: the app's view, for the environment its picker chose. Reload and a new choice draw it anew.
- `gauge`: `Strip` in the icon strip's gauge area, and optional `Line({ address })` above Server's sessions, inside Sessions' frame, which names its environment (a line laid out by `@container sessions`, compact under 700 px) and `note(address)` in Server's environment picker. Every plugin with a gauge draws its `Strip` in load order; the first with `Line` or `note` draws those.
- `server`: `{ label, Page }`, an entry named `label` in Server's navigation, which draws `Page({ address })` for the chosen environment. The page has no padding of its own. It shows only where the page's own environment runs the plugin.
- `workItem`: `{ label, icon, Tab, shows? }`, a tab in each work item, after its artifact and file tabs. See [A work item tab](#a-work-item-tab).
- `dictation`: turns speech into words for the page's mics. See [A dictation provider](#a-dictation-provider).
- `stop()`: ends what `start` began, before a new build starts and when the plugin goes off.

`host` gives the module:

| Name | Use |
|---|---|
| `style(css)` | Adds the plugin's styles. |
| `slice(name, initial)` | State that is kept when the plugin restarts. |
| `call(route, input, address?)` | Calls a route of the server module. |
| `on(handler(environment, data))` | Hears the plugin's events from every environment the page reaches. |
| `hello(handler(environment, { key, host }))` | Hears each environment's page stream connect. |
| `environments()`, `choices()` | Every environment the page is connected to, and those Server's picker offers: every environment the page has, connected or not. The projects checked in the list's filter limit neither. |
| `connected(address)`, `state(address)` | Whether an environment is connected, and the plugin's state there: `on`, `off`, `problem`, `absent` or `older`. |
| `openServer(address)`, `openWorkItem(address, id)` | Go to Server or to a work item. |
| `projects()`, `phone()` | The checked projects, and whether this is the phone layout. |

Events that arrive while the module loads are given to it once it starts, the latest from each environment.

### A work item tab

Return `workItem: { label, icon, Tab, shows? }` to add a tab named `label`, with the codicon `icon`, to each work item it applies to. A tab shows what your plugin works out about the work item, such as figures from another tool for its ticket; the ticket's own page already opens in a link tab, so a tab does not repeat it.

```js
const Tab = ({ address, workItem }) => <p>{workItem.ticket.key} on {address}</p>;

export default function start(host) {
  return { workItem: { label: 'Week log', icon: 'calendar', Tab, shows: (workItem) => workItem.ticket.kind === 'github' } };
}
```

- `Tab({ address, workItem })` draws the tab's pane, edge to edge with no padding. `address` is the environment that holds the work item, and `workItem` the work item as the list shows it, read-only: `id`, `title`, `project`, `ticket` (`kind`, the source kind; `key`, as the list shows it; `url`; `ref`, such as `#18941`), `playbook`, `links` (`label`, `url`) and `branch`. A field the list lacks, as from an older Volant Code, is `null`. The type is `WorkItemTabItem` in [pluginPages.tsx](../../packages/web/src/plugins/pluginPages.tsx).
- `shows(workItem, address)` says which work items get the tab; without it every work item does. Keep it cheap, since the page asks at each draw.
- The tab is chosen, kept and linked to like the others: the address `#w=<id>&t=plugin:<id>` opens it, and the work item opens on it again while it still applies, unless a device kept another tab for it. On a phone a work item opens as it always does there, and the tab is in its tab strip or **More**.
- The page runs your module only from its own environment, so another environment's work item gets the tab only where the page's environment runs your plugin. Before calling a route at `address`, check `host.state(address)` is `on`; elsewhere, draw from `workItem` alone.
- A `Tab` that throws shows why in its pane and on its card in Settings › Plugins. A `shows` that throws hides the tab until the plugin starts again.

### A dictation provider

Set `"dictation": true` in the manifest and return a `DictationProvider` ([dictationProvider.ts](../../packages/web/src/plugins/dictationProvider.ts)) from the page module. Your provider turns speech into words; Volant Code shows the mics and inserts the text.

- `start({ language }, events)` runs in the press itself, so it may open the microphone. It answers `{ stop, cancel }`.
- The provider calls `listening()`; `interim(text)` for words that may still change, in place of those before; and `final(text)` for words that will not.
- It ends once, with `ended({ reason, error? })`: `stopped` after `stop` and the last words, `paused` when it stopped listening by itself, or `failed`. The page keeps any interim words.
- After `stop`, it must end within a time limit of its own. After `cancel`, it says nothing more.
- Set `trails` when the words come later than the speech, so that Send waits for the last of them.
- `release()` lets go of what it holds once another provider is chosen.

The page logs nothing about a dictation. If the plugin keeps a record, never put the words in it.

### Build the page module

The module renders with the page's own Preact. Build it with [tools/plugin-page.mjs](../../tools/plugin-page.mjs), which bundles everything else and reads `@volant/page`, `preact`, `preact/hooks` and `preact/jsx-runtime` from the page ([exports.ts](../../packages/web/src/plugins/exports.ts)); a `.css` import comes as text for `host.style`. A module that fails to import or start, or a contribution that throws while it draws, shows why in its place and in its row.

## Development loop

1. Build the server module into one file with its dependencies bundled, such as with esbuild, and the page module with `tools/plugin-page.mjs`. Only the server module's entry file is imported again on Reload; a rebuilt page module loads with its new hash.
2. In Settings › Plugins, choose Add plugin folder… and type the folder. Volant Code reads the manifest as data and shows what the plugin adds. A folder outside your home folder gets a link, `~/volant-plugins/<id>` (a junction on Windows), because settings.json names plugin folders under `~` so that environments sharing the file can each find theirs. Add puts the plugin in the draft, and Save loads it.
3. After each build, press Reload on the plugin's card in Settings › Plugins. The server imports the changed module again, without a restart, and makes its instance again. Node keeps each earlier import in memory until the server restarts.
4. The On switch turns a plugin off on Save: its keys stay, nothing of it loads or is served, and its sources warn that it is off. Remove… takes it out of settings.json on Save; its folder and link stay.

Good to know:

- Nothing of a new plugin runs until you save. If the saved settings turn out invalid, such as for a source kind that another plugin already has, Save says so and the earlier settings stay.
- Only Reload imports a rebuilt server module; saving does not. A rebuilt page module loads after either.

Add plugin folder…, the On switch, Reload and Remove… are on this computer's page only, because they choose the code the server runs. A paired device shows the plugins and edits their own fields.

## Testing

Test the module's routes and source kinds with Vitest in the plugin's repository, importing the contract types from the checkout. Use recorded, scrubbed fixtures for anything the plugin fetches. For the page module, open the plugin's app on an isolated server (see [testing.md](../testing.md#isolated-servers)).

## Release

Publish a release on GitHub, not a prerelease, with the tag `v<x.y.z>` and two files:

- `<id>-<x.y.z>.zip`, with `volant-plugin.json` at its root and the built files. Volant Code runs no build or package script.
- `checksums.txt`, in `sha256sum` format, listing the zip.

The zip must meet the rules in [archive.mjs](../../packages/server/src/plugins/archive.mjs):

- only files and folders, stored or deflated, with relative paths that Windows and macOS keep apart;
- at most 10 MB, 2,000 entries, and 30 MB unpacked;
- `server` is a `.mjs` file, or a `.js` file under a `package.json` with `"type": "module"`;
- `page` is a `.mjs` file in the zip.

Users can now install it with [Add from GitHub…](installing-plugins.md#add-a-plugin-that-is-not-listed), also from a private repository that their `gh` can read. While you develop, **Set release pin…** on the plugin's card pins a release for your other computers, and yours keeps running the folder.

## Listing

The [plugin index](https://github.com/jehhynes/volant-plugin-index) lists plugins by their repository's numeric GitHub ID; its README has the entry format and the checks, and the maintainer decides what is merged. Settings › Plugins › Browse shows the listed plugins. Volant Code installs a listed plugin's release only with a valid scan record, so scan each release from your release workflow at its tag:

```yaml
scan:
  needs: release
  permissions: { contents: read, id-token: write, attestations: write }
  uses: jehhynes/volant-code/.github/workflows/plugin-scan.yml@plugin-scan/v1
  with: { route: anthropic }
  secrets:
    ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

The [scan](../../tools/plugin-scan/) checks the zip against the rules above, reviews its text files with a Claude model and fixed checks, and signs the result for that zip, tag and commit. The user sees the result, with each finding, before installing.

A file the scan cannot read, such as a native module, `.wasm` or an archive, makes it incomplete, and the plugin can then only be installed unlisted. An unlisted plugin needs no scan.

## Plugins included with Volant Code

A plugin can ship inside Volant Code, built from its repository. It follows the same contract, so it can move to a repository of its own later. To add one:

1. Create `plugins/<id>/` with a private `package.json` named `@volant/plugin-<id>`, whose `build` script writes the plugin's folder to `plugins/<id>/dist/`.
2. Add `plugins/<id>` to the root `package.json` workspaces, and `@volant/plugin-<id>` to the dependencies of `apps/server/package.json`.

It is off until the user turns it on, unless its manifest says `"defaultOn": true`. [boundaries.mjs](../../tools/boundaries.mjs) limits what it may import to what an outside plugin could.

The plugins in [plugins/](../../plugins) are examples: the load meter draws a gauge, Zoho Desk adds a source kind, and Browser dictation is a dictation provider. For one that streams the microphone to a recognizer, use [packages/dictation](../../packages/dictation), as Speech server and Gemini dictation do.
