# Writing a plugin

A plugin is a folder with a `volant-plugin.json` manifest. It can add source kinds, its own settings, server routes, and a page module that draws an app, a gauge, a page in **Server** or a tab in each work item, or turns speech into words for Volant's mics.

The plugin's server code runs inside the Volant server, with your account's access to the computer. The plugin's page module runs inside the page, with your sign-in. Nothing restricts either of them.

The contract can change with any version of Volant. Rebuild your plugin against the version of Volant that will run the plugin. A plugin that does not match the version does not load, and the plugin's card shows "Update the plugin."

For what a user sees, see [Installing plugins](installing-plugins.md); for how the server loads a plugin, [architecture.md](../architecture.md#extension-points-and-plugin-architecture).

To have an agent write a ticket source for you, see [Have an agent build a plugin](installing-plugins.md#have-an-agent-build-a-plugin).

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
| `id` | Lowercase letters, digits and hyphens. The ID is the key under `plugins` in settings.json and in every URL. |
| `name`, `version` | Shown in Settings › Plugins. The version is free text. |
| `icon` | Optional icon in Settings › Plugins (`{ "codicon": "<name>" }` or SVG data); falls back to `app.icon`, then a plug. |
| `server` | An ES module inside the folder, whose default export is a `PluginModule`. |
| `page` | One bundled `.mjs` file inside the folder: the page module (§ Page module). Only this file is served to the page. |
| `fields` | The plugin's own settings under `plugins.<id>`, drawn on its Settings page. Each field is declared as a source kind's: `key`, `label`, `type` (`text`, `integer`, `boolean`, `list`, `map`, `path`, `select` or `secret`), and optional `help`, `hint`, `default`, `min`, `max`, `options` and `advanced`. `path`, `off` and `release` are reserved, and a key may not contain a dot. A `secret`, such as an API key, is typed on the plugin's page, on a paired device too, and kept in that environment's store: no page shows it again, settings.json never holds it, and the server module reads it with `secret(key)`. |
| `app` | An icon-strip button whose view the page module's `App` draws. `app` needs `page`. The icon is `{ "codicon": "<name>" }` or SVG data as a source kind's icon. |
| `dictation` | `true` for a plugin whose page module provides a `dictation` provider. `dictation` needs `page`. While the plugin is on, **Dictation** in Settings › Display lists the plugin. |
| `guide` | The https address of the plugin's setup guide, which its card in Settings › Plugins links. |
| `defaultOn` | For an included plugin: `true` turns it on in an environment that never turned it on or off. Other plugins ignore it. |

## Server module

The module's default export is `{ sources?, create?, parse? }`:

- `sources`: source kinds, each a `SourcePlugin` (`kind`, `label`, `settings: { fields, parse }`, `create`, and optional `icon`, `keyLabel` and `describe`). For a source in settings.json with that `kind`, the server calls the `create` of the source kind.
- `parse(options)`: checks across the plugin's own keys that the field types cannot express. The function returns `{ value, issues: [] }`, or `{ value: null, issues: [{ path, text }] }`.
- `create(settings, { log, pages, usage, secret, environments, notice, run, server })`: runs when the plugin loads, after its keys change, and after **Reload** of a changed module. The function returns `{ routes?, stop? }`. `stop` ends what `create` started, such as timers and sockets, before the next `create` and at shutdown.

`create` is given:

| Name | Use |
|---|---|
| `log.info`, `log.warn`, `log.error` | Write a line to the server log under the plugin's ID. |
| `pages.opened(handler(key, send))`, `pages.closed(handler(key))` | Call a handler when a page connects and when a page disconnects. The handlers are removed when the instance stops. |
| `pages.pages()` | The pages connected now. |
| `pages.send(key, data)`, or the handler's `send(data)` | Sends `data` to that page as the plugin's event. |
| `usage.holder()`, `usage.sessions()` | Volant's own memory use. |
| `secret(key)` | A `secret` field's value now, or null. Read the value at each use, and never put the value in an answer, an error or a log line. |
| `environments.send(data)` | Sends `data`, JSON of at most 15,000 characters, to the same plugin on every paired environment, once this server is running. The call returns `{ machine, error }` for each environment. `error` is null, or why that environment did not receive the data, such as the plugin being off on that environment. Nothing is queued or sent again. |
| `environments.received(handler(machine, data))` | Receives what the same plugin on a paired environment sent. Check `data` as you would any request. |
| `notice(text)` | Shows `text` in the bell under the plugin's name, in place of the plugin's earlier notice. `null` removes the notice. |
| `run(label, work)` | Runs `work` as one of the server's operations: the server restarts on a new build only after `work` ends, and shows `label` as the reason until then. |
| `server` | `home`, the folder whose `.volant` contains this server; `build`, the build the server runs; `installedBuild()`, the build the server will restart on when it finishes its current operations; and `source`, the `checkout` and `commit` of a build from source, null for one from npm. |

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

`poll` returns every ticket now in scope, each a `PolledTicket`, and `context` returns the text that triage and `{{ticket.context}}` use ([source.ts](../../packages/domain/src/contract/source.ts)).

A route is `async (input, call) => value`, which the page module calls by name. `call.projects` names the calling page's projects, `call.workItems.list({ groups?, since? })` reads their work items, and `call.local` is true only for this computer's page. A paired device's page can call every route, so a route that should answer only this computer checks `call.local`. A route must return within 15 seconds, and the answer must be JSON of at most 1,000,000 characters.

The types come from `@volant/core`'s root entry. Depend on it as a types-only `file:` dependency on a Volant checkout's `packages/core`.

## Page module

The page imports the module from its own environment only, at `/page/plugin/<id>.mjs?h=<hash>`, where the hash is computed from the module's content, so each build is a new module. The page never runs a module that another environment served, so the page shows no button for an app whose plugin runs only on another environment. The default export is `start(host)`, which returns what the plugin draws:

```js
export default function start(host) {
  host.style(css);
  return { App, gauge: { Strip, Line, note }, server: { label, Page }, workItem: { label, icon, Tab, shows } };
}
```

- `App({ environment, projects, phone })`: the app's view, for the environment its picker chose. The view is drawn again after **Reload** and when the picker changes.
- `gauge`: `Strip` in the icon strip's gauge area, and optional `Line({ address })` above the sessions of the **Server** page, inside Sessions' frame, which names its environment (a line laid out by `@container sessions`, compact under 700 px) and `note(address)` in the environment picker of the **Server** page. Every plugin with a gauge draws its `Strip` in load order; the first with `Line` or `note` draws those.
- `server`: `{ label, Page }`, an entry named `label` in the navigation of the **Server** page, which draws `Page({ address })` for the chosen environment. The page has no padding of its own. The entry shows only where the page's own environment runs the plugin.
- `workItem`: `{ label, icon, Tab, shows? }`, a tab in each work item, after its artifact and file tabs. See [A work item tab](#a-work-item-tab).
- `dictation`: turns speech into words for the page's mics. See [A dictation provider](#a-dictation-provider).
- `stop()`: ends what `start` began, before a new build starts and when the plugin is turned off.

`host` gives the module:

| Name | Use |
|---|---|
| `style(css)` | Adds the plugin's styles. |
| `slice(name, initial)` | State that is kept when the plugin restarts. |
| `call(route, input, address?)` | Calls a route of the server module. |
| `on(handler(environment, data))` | Receives the plugin's events from every environment the page reaches. |
| `hello(handler(environment, { key, host }))` | Calls the handler when the page's stream to an environment connects. |
| `environments()`, `choices()` | Every environment the page is connected to, and those the picker of the **Server** page offers: every environment the page has, connected or not. The projects checked in the list's filter limit neither. |
| `connected(address)`, `state(address)` | Whether an environment is connected, and the plugin's state on that environment: `on`, `off`, `problem`, `absent` or `older`. |
| `openServer(address)`, `openWorkItem(address, id)` | Go to the **Server** page or to a work item. |
| `projects()`, `phone()` | The checked projects, and whether this is the phone layout. |

The page gives the module the events received during loading after the module starts, the latest from each environment.

### A work item tab

Return `workItem: { label, icon, Tab, shows? }` to add a tab named `label`, with the codicon `icon`, to each work item that `shows` accepts. A tab shows what your plugin works out about the work item, such as figures from another tool for its ticket; the ticket's own page already opens in a link tab, so a tab does not repeat it.

```js
const Tab = ({ address, workItem }) => <p>{workItem.ticket.key} on {address}</p>;

export default function start(host) {
  return { workItem: { label: 'Week log', icon: 'calendar', Tab, shows: (workItem) => workItem.ticket.kind === 'github' } };
}
```

- `Tab({ address, workItem })` draws the tab's pane, without padding. `address` is the environment that holds the work item, and `workItem` the work item as the list shows it, read-only: `id`, `title`, `project`, `ticket` (`kind`, the source kind; `key`, as the list shows it; `url`; `ref`, such as `#18941`), `playbook`, `links` (`label`, `url`) and `branch`. A field the list lacks, as from an older Volant, is `null`. The type is `WorkItemTabItem` in [pluginPages.tsx](../../packages/web/src/plugins/pluginPages.tsx).
- `shows(workItem, address)` says which work items get the tab; without it every work item does. Keep `shows` fast, because the page calls it at each draw.
- You can select the tab and link to the tab like the other tabs: the address `#w=<id>&t=plugin:<id>` opens the tab. The work item opens on the tab again while `shows` still accepts the work item, unless the device kept another tab for the work item. On a phone, the plugin tab does not change which tab the work item opens on, and the plugin tab is in the tab strip or under **More**.
- The page runs your module only from its own environment, so another environment's work item gets the tab only where the page's environment runs your plugin. Before calling a route at `address`, check `host.state(address)` is `on`; elsewhere, draw from `workItem` alone.
- A `Tab` that throws shows why in its pane and on its card in Settings › Plugins. A `shows` that throws hides the tab until the plugin starts again.

### A dictation provider

Set `"dictation": true` in the manifest and return a `DictationProvider` ([dictationProvider.ts](../../packages/web/src/plugins/dictationProvider.ts)) from the page module. Your provider turns speech into words; Volant shows the mics and inserts the text.

- `start({ language }, events)` runs during the press, so `start` can open the microphone. The function returns `{ stop, cancel }`.
- The provider calls `listening()`; `interim(text)` for words that may still change, in place of those before; and `final(text)` for words that will not.
- A dictation ends once, with `ended({ reason, error? })`: `stopped` after `stop` and the last words, `paused` when the provider stopped listening without a `stop`, or `failed`. The page keeps any interim words.
- After `stop`, the provider must end the dictation within its own time limit. After `cancel`, the provider sends no more events.
- Set `trails` when the provider returns words later than the speech, so that Volant waits for the last words before sending.
- `release()` must release the microphone and other resources when another provider is selected.

The page logs nothing about a dictation. If the plugin keeps a record, never put the words in it.

### Build the page module

The module renders with the page's own Preact. Build it with [tools/plugin-page.mjs](../../tools/plugin-page.mjs), which bundles everything else and reads `@volant/page`, `preact`, `preact/hooks` and `preact/jsx-runtime` from the page ([exports.ts](../../packages/web/src/plugins/exports.ts)); a `.css` import comes as text for `host.style`. A module that fails to import or start, or a contribution that throws while it draws, shows the reason in the place of the contribution and on the plugin's card.

## Development loop

1. Build the server module into one file with its dependencies bundled, such as with esbuild, and the page module with `tools/plugin-page.mjs`. Only the server module's entry file is imported again on **Reload**; a rebuilt page module loads with its new hash.
2. In Settings › Plugins, open the ⋯ menu, select **Add plugin folder…** and type the folder. Volant reads the manifest as data and shows what the plugin adds. A folder outside your home folder gets a link, `~/volant-plugins/<id>` (a junction on Windows), because settings.json names plugin folders under `~` so that environments sharing the file can each find theirs. **Add** puts the plugin in the draft, and **Save** loads the plugin.
3. After each build, press **Reload** on the plugin's card in Settings › Plugins. The server imports the changed module again, without a restart, and calls `create` again. Node keeps each earlier import in memory until the server restarts.
4. To turn a plugin off, turn off the plugin's switch and press **Save**. The plugin's keys stay, none of the plugin's code loads, and the plugin's sources show a warning that the plugin is off. To remove the plugin from settings.json, select **Remove…** and press **Save**. The plugin's folder and link stay.

Notes:

- Nothing of a new plugin runs until you save. If the saved settings turn out invalid, such as for a source kind that another plugin already has, Settings shows an error and the earlier settings stay.
- Only **Reload** imports a rebuilt server module. **Save** does not. A rebuilt page module loads after **Reload** or **Save**.

**Add plugin folder…**, the plugin's switch, **Reload** and **Remove…** are available only on this computer's page, because they change the code that the server runs. On a paired device, you can see the plugins and edit the plugins' own fields.

## Testing

Test the module's routes and source kinds with Vitest in the plugin's repository, importing the contract types from the checkout. Use recorded, scrubbed fixtures for anything the plugin fetches. For the page module, open the plugin's app on an isolated server (see [testing.md](../testing.md#isolated-servers)).

## Release

Publish a release on GitHub, not a prerelease, with the tag `v<x.y.z>` and two files:

- `<id>-<x.y.z>.zip`, with `volant-plugin.json` at its root and the built files. Volant runs no build or package script.
- `checksums.txt`, in `sha256sum` format, listing the zip.

The zip must meet the rules in [archive.mjs](../../packages/server/src/plugins/archive.mjs):

- only files and folders, stored or deflated, with relative paths that Windows and macOS keep apart;
- at most 10 MB, 2,000 entries, and 30 MB unpacked;
- `server` is a `.mjs` file, or a `.js` file under a `package.json` with `"type": "module"`;
- `page` is a `.mjs` file in the zip.

Users can now install the plugin with [Add from GitHub…](installing-plugins.md#add-a-plugin-that-is-not-listed), also from a private repository that their `gh` can read. While you develop, **Set release pin…** on the plugin's card pins a release for your other computers, and your computer keeps running the folder.

## Listing

The [plugin index](https://github.com/jehhynes/volant-plugin-index) lists plugins by their repository's numeric GitHub ID; its README has the entry format and the checks, and the maintainer decides what is merged. Settings › Plugins › Browse shows the listed plugins. Volant installs a listed plugin's release only with a valid scan record, so scan each release from your release workflow at its tag:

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

A file the scan cannot read, such as a native module, `.wasm` or an archive, makes the scan incomplete, and users can then install the plugin only as an unlisted plugin. An unlisted plugin needs no scan.

## Plugins included with Volant Code

A plugin can ship inside Volant, built from its repository. An included plugin follows the same contract, so you can later move the plugin to its own repository. To add an included plugin:

1. Create `plugins/<id>/` with a private `package.json` named `@volant/plugin-<id>`, whose `build` script writes the plugin's folder to `plugins/<id>/dist/`.
2. Add `plugins/<id>` to the root `package.json` workspaces, and `@volant/plugin-<id>` to the dependencies of `apps/server/package.json`.

The plugin is off until the user turns the plugin on, unless the manifest has `"defaultOn": true`. [boundaries.mjs](../../tools/boundaries.mjs) allows the plugin to import only what a plugin outside this repository can import.

The plugins in [plugins/](../../plugins) are examples: the load meter draws a gauge, Zoho Desk adds a source kind, and Browser dictation is a dictation provider. For a plugin that streams the microphone to a recognizer, use [packages/dictation](../../packages/dictation), as Speech server and Gemini dictation do.
