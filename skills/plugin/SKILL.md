---
name: plugin
description: Build a Volant Code plugin that reads the user's tickets from a service. Use only when the first message of a Volant Code session names this file.
---

# Build a ticket source plugin

Build a plugin that lists the user's tickets from one service in Volant Code, and finish connecting it.

## Standing rules

- Only read from the service: send GET requests, or read-only queries where its API takes queries by POST.
- Direct the user to enter the service's key in Settings › Plugins, and never ask for it in the conversation or write it to a file.
- Keep keys and ticket content out of log lines and error messages.
- Record test data without names, addresses or customer data.
- Add the plugin to settings.json only after the user approves it, because its code runs with their account's access.
- Ask with question cards.

## Commands

Run these with the program your report command runs, such as `node "<folder>/server.js" settings check <file>`:

| Command | Result |
|---|---|
| `settings read <file>` | Writes the current settings.json to a new file, the draft, and prints its `version`. |
| `settings check <file>` | Prints each error and warning of a draft. |
| `settings save <file> --version <version>` | Saves the draft, or refuses when it has an error or settings.json changed since that version. |
| `plugin reload <id>` | Loads the plugin's files as they are now, and prints that it runs or why it does not. |
| `source check <name> <file>` | Lists the tickets a source of the draft reads now, as `assigned`, `pool` or `other`, and changes nothing. |

## References

- [Plugin guide](reference/plugins.md): the manifest, the server module, the development steps and the release layout
- [Source contract](reference/source.ts): what a source's `poll`, `context` and optional members take and answer
- [Settings reference](../setup/settings.md): the keys of a source and its playbooks

## Learn what to build

1. Take the service, the project, the triage playbook, the namespace and which tickets are the user's from the first message. Ask for each one it does not give.
2. Look for a plugin that already reads the service: one the settings already name, an included plugin, or one in the [plugin index](https://github.com/jehhynes/volant-plugin-index). When there is one, recommend it and stop building when the user chooses it.
3. Read the service's current API documentation for its sign-in, its ticket list with paging, its single ticket with comments, and its request limits.
4. Tell the user which kind of key to create, with the least access that reads their tickets.

## Build it

1. Copy the [template](template/) to `~/volant-plugins/<id>`. When that folder exists, read what it holds and ask the user before you change it.
2. Replace the ID, the names, the default address and each part marked `REPLACE` in `volant-plugin.json` and `server.mjs`. Keep the module one file without dependencies, and keep sending the key only to the address in the plugin's settings.
3. Make `poll` answer every ticket of the user's or fail, because Volant Code treats a ticket missing from a poll as no longer theirs.
4. Replace the recorded answer in `server.test.mjs` with one that matches the service's documentation, and run `node --test` in the folder.

## Connect it

1. Ask whether to add the plugin. State that its code runs with the user's account's access, that it only reads, and the address it sends the key to.
2. When the user agrees, run `settings read` to start a draft and add `plugins.<id>` with `path`, `~/volant-plugins/<id>`, and `url` when the address is not the default. Run `settings check` on the draft, then `settings save` with its version.
3. Run `plugin reload <id>` and correct the plugin until it runs.
4. Direct the user to enter the key in Settings › Plugins, on the plugin's page, and to press the Save beside it.
5. After the user entered the key, run `settings read` into another file for a new draft. Add the source with its project, triage playbook, namespace, and a `repository` when its tickets name none. Run `settings check` on the draft and correct each issue it reports.
6. Run `source check` on the draft. Ask in one question whether the tickets it lists are the user's and whether to add the source. Correct the plugin or the draft until they are, and run `plugin reload <id>` after each change to the plugin's files.
7. When the user agrees, run `settings save` on the draft with its version.
8. Compare the recorded answer in `server.test.mjs` with what the service answered, correct it, and run `node --test` again.
9. Direct the user to turn the source on with its icon above the work item list.

When `settings save` reports that settings.json changed, run `settings read` into another file, make the same change to it, check it and save it with its version.

## Finish

1. Report `review`, then reply with a summary that states:
   - what the plugin reads and where its folder is
   - that Settings › Plugins turns it off or removes it
   - that the folder is laid out for a release, which the [plugin guide](reference/plugins.md) describes under Release
2. Publish the plugin only when the user asks.
