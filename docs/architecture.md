# Volant Code architecture

Product vision and principles live in [product.md](product.md). Volant Code is the control plane; the harnesses, the CLIs `claude` and `codex`, run the agents. This document describes the high-level system design: structural rules, package boundaries, extension points, data ownership, and core contracts.

## Design rules

1. **Simplicity first.** Among designs that preserve required behavior, security, and recovery, the least complex one wins.
2. **Abstraction only where necessary.** Use an interface where multiple implementations exist or shared code must not know an implementation, and a registry where modules add entries. Single-implementation parts stay plain functions.
3. **No speculative members.** Every interface member serves an existing feature. Optional members exist only when one built implementation genuinely lacks a capability; no implementation stubs methods.
4. **No implementation names outside the implementation.** Shared code holds opaque IDs, looks them up, and calls what it finds. It never branches on a harness, source, or code host name, or declares a union of those names.
5. **Closed types for domain meaning.** Work item statuses, session states, list groups, report offers, delivery outcomes, and flow events stay discriminated unions with exhaustive handling.
6. **Narrow reach.** Each unit receives only the collaborators it uses; no service locator or god-context bag.
7. **One owner per fact.** Every fact has one authoritative owner; projections, caches, and History records derive from it.
8. **Dependencies point one way.** Lower layers never import upper layers, and nothing imports in a cycle.
9. **Invalid states cannot be written.** Use distinct discriminated shapes and SQLite constraints rather than loose flags and nullable combinations.
10. **Parse at each trust boundary.** Requests, settings, source payloads, and transcripts are parsed into typed values where they enter.
11. **Whatever starts something stops it.** Timers, listeners, streams, and tasks have one owner that cleans them up. No mutable module-level state.
12. **Failures have an owner.** Operations settle into explicit domain outcomes rather than logging and leaving stuck records.
13. **Evidence through the real boundary.** Test behavior through consumer boundaries and extension points with synthetic implementations.
14. **The server authorizes.** Hiding a UI control grants nothing; every action and read is authorized on the server against current state.

## Packages and boundaries

Volant Code is an npm workspace monorepo in strict TypeScript on Node >= 26.

| Workspace | Layer | Responsibility |
|---|---|---|
| `packages/shared` | `shared` | Browser-safe wire contracts: route/event declarations (`routes/`), schemas, `Registry<T>`, and shared types/descriptors. Imports no other workspace or Node module. |
| `packages/domain` | `domain` | Pure domain model: types, settings/playbook parsing and rendering, report tools, state transitions, scheduler, link kinds, conversation rules, and plugin contracts (`contract/`). Imports only `shared` (no Node types, no route/event declarations). |
| `packages/core` | `core` | Shared Node utilities: process runner, logging, Volant Code folder paths, server config, answer lock, icon assets, and a root entry re-exporting the source-plugin contract for external plugins. |
| `packages/claude`, `packages/codex` | `module` | Harness modules: runners, classifiers, conversation adapters, and hooks. |
| `packages/github`, `packages/zoho` | `module` | Built-in ticket source (and GitHub code host / link kind) implementations. |
| `packages/holder` | `holder` | Persistent program host: pseudo-terminals (with `node-pty`) and pipe programs, and the native-free client/protocol. |
| `packages/web` | `web` | Preact SPA front end and theme served by the server. |
| `packages/server` | `server` | Core runtime: SQLite store (`db/`), flow and event log (`flow/`), transitions, source polling, HTTP/SSE server, conversation service, read-model snapshot worker, and holder supervision. |
| `apps/server` | `app` | Composition root and CLI (`server.js`): wires built-in modules into `packages/server` and builds the standalone installable bundle. |
| `extensions/chrome`, `extensions/firefox` | `extension` | Browser extension for GitHub project boards, tab groups, and embedded link tabs (Firefox builds from Chrome's source). |

### Boundaries

[tools/boundaries.mjs](../tools/boundaries.mjs) enforces three rules on `npm run verify` and pre-commit with no exceptions file:

- **Layer edges:** `shared` imports nothing; `domain` imports only `shared`; `core` imports `shared` and `domain`; `holder` imports `shared` and core's answer lock; modules (`claude`, `codex`, `github`, `zoho`) import `shared`, `domain`, core's Node subpaths, and `@volant/holder`; `server` imports `shared`, `domain`, `core`, `holder`, and web's asset list; `web` and extensions import `shared` and `domain`. No workspace imports `@volant/core`'s root entry (reserved for external source plugins).
- **Composition roots:** Only `apps/server` imports full modules. `packages/web/src/entry.ts` and the extensions' `entry.ts` may import only a module's browser-safe `links` subpath (such as `@volant/github/links`).
- **No implementation names:** Shared production code outside modules and composition roots cannot compare against, union, or pass literal implementation names (`'claude'`, `'codex'`, `'github'`, `'zoho'`, `'adhoc'`, `'schedule'`, `'app-server'`) or harness-specific flags.

### Platforms

Volant Code runs on Windows, Linux and macOS. Business logic never asks which OS it runs on; what differs is kept in two kinds of code:

- **Rule tables:** small pure functions of a `platform` argument that read a per-OS table, such as path comparison and case ([pathRules.ts](../packages/server/src/files/pathRules.ts), [pathCase.ts](../packages/domain/src/git/pathCase.ts), [hookFolders.ts](../packages/core/src/folders/hookFolders.ts)), lock addresses and kinds ([processLock.ts](../packages/server/src/lifecycle/processLock.ts), [supervise.ts](../packages/server/src/lifecycle/supervise.ts)), and temporary-folder quirks ([scratchpad.ts](../packages/claude/src/sessions/scratchpad.ts)). The argument defaults to `process.platform`; a test names another platform to check its rule on any host.
- **OS integrations:** one small interface per concern, with one file per OS (`windows.ts`, `linux.ts`, `macos.ts`) in the concern's folder and a selector that takes a platform: autostart and supervision registration ([install/autostart/](../packages/server/src/install/autostart/): Task Scheduler, systemd, launchd), opening a URL and VS Code ([launch/](../packages/server/src/launch/)), system notifications ([alerts/notifiers/](../packages/server/src/alerts/notifiers/)), the Tailscale CLI ([access/tailscale/](../packages/server/src/access/tailscale/)), the machine ID ([environment/machine/](../packages/server/src/environment/machine/)), the drives and folders New session offers ([files/places/](../packages/server/src/files/places/)), the bash that runs source commands ([sources/bash/](../packages/server/src/sources/bash/): Git Bash on Windows), process tables and tree kills ([holder processes/](../packages/holder/src/processes/)), and closing and freeing a pseudo-terminal ([holder terminals/](../packages/holder/src/terminals/)). The startup wiring (`apps/server/src/main.ts`, the holder's `main.ts`) picks each from `process.platform` and passes it in, or the server's composition root (`createServerApp` in [root.ts](../packages/server/src/root.ts)) picks it once, as it starts, through its selector's default; there is no single platform object.

[tools/platform-reads.mjs](../tools/platform-reads.mjs) enforces this on `npm run verify` and pre-commit: production code reads `process.platform`, or takes `platform` from process or os, only in the wiring, in the domain's `hostPlatform` (Node's platform or a browser's none), and as a parameter's default in the rule tables and selectors it lists. A class that uses an integration picks it once, when it is made.

## Extension points and plugin architecture

Extension points use two patterns: **interfaces** declared in `packages/domain/src/contract/` (types only, referencing no store, flow, or route types) and **`Registry<T>`** ([packages/shared/src/registry.ts](../packages/shared/src/registry.ts)), which registers entries in display order and rejects duplicate IDs.

| Interface | Declared in | Role |
|---|---|---|
| `SourcePlugin` / `Source` | [contract/source.ts](../packages/domain/src/contract/source.ts) | Polls tickets, defines assigned/pool state, builds triage context, declares settings fields. Built-ins: GitHub, Zoho Desk; also loadable from external modules via `plugins` in settings. |
| `CodeHost` | [contract/codeHost.ts](../packages/domain/src/contract/codeHost.ts) | Recognizes repository remotes and pull request URLs and reads branch stacks. Built-in: GitHub. |
| `LinkKind` | [contract/linkKind.ts](../packages/domain/src/contract/linkKind.ts) | Canonicalizes, labels, and styles recognized URLs; unmatched URLs fall back to generic web links. |
| `HarnessContribution` / `HarnessRuntime` | [contract/harness.ts](../packages/domain/src/contract/harness.ts) | Starts, observes, resumes, and stops agent sessions and runs one-shot triage. Declares the session modes it runs (`modes`: terminal, structured, both together, or one at a time), which the server checks against its members at startup and reads from each session's view. Built-ins: Claude Code (one at a time, switched by the operator), Codex (both together). |
| `ConversationAdapter` | [contract/conversation.ts](../packages/domain/src/contract/conversation.ts) | Reads a harness's transcripts/screens/events into the shared conversation model and sends guarded input. |

### Loaded modules and security

- External modules are currently loaded for **source plugins** only (via module paths in `settings.json`). Code hosts, link kinds, and harnesses follow the same `Contribution` + port-injection design so they can become dynamically loadable without changing their interfaces.
- The web UI and browser extension never execute externally loaded plugin code. Everything a plugin renders in the UI is data sent by the server (labels, icons, colours, field schemas, links).

### Adding capabilities

Because modules register into composition roots rather than shared switches:

- **New harness:** Export a `HarnessContribution` and register it in `apps/server`'s `Contributions`.
- **New source kind:** Export a `SourcePlugin` (built-in or configured under `plugins`). Settings UI, toggles, rows, and triage follow from its declaration.
- **New code host / link kind:** Implement `CodeHost` or `LinkKind` and wire it in the composition roots.
- **New work item action / report tool / UI tab / file renderer:** Register in the corresponding registry or ordered list in its owning package.

## System overview

- **Server (`apps/server`, `packages/server`):** Single Node process per Volant Code folder (`~/.volant`). Runs source polling, the flow/transition engine, triage, session lifecycle, HTTP/SSE endpoints, and a snapshot worker thread that builds the read model off the main thread.
- **Store (`packages/server/src/db/`):** Single SQLite database (`volant.db`) in WAL mode via Node's built-in `node:sqlite`. One write transaction per flow step; the snapshot worker reads via a read-only connection. Schema is one current definition (`schema.ts`) checked against `PRAGMA user_version`; a database at version 112 or later runs the `MIGRATIONS` after it on open, and an older one first migrates via the `last-migrations` tag.
- **Harnesses (`packages/claude`, `packages/codex`):** Each harness manages its own CLI/daemon mechanics and stores harness-private recovery state in `Session.harnessRecord`, which shared code stores opaquely.
  - **Claude's modes:** a Claude session runs either its terminal app in a pseudo-terminal or `claude -p` with stream-json on both pipes (`--permission-prompt-tool stdio`) as a pipe program, as its record says (`harnesses.claude.mode` starts new ones; New session can choose). The structured leg's stdout is read by a stream reader (commands, `can_use_tool` requests, turn state, background tasks, text deltas and the running tool), which acks the holder's floor below the oldest unfinished command and every unsettled request; after a restart the harness replays the kept lines and asks `initialize` for the pending requests. Messages carry their ID's UUID; requests become the page's cards, and only the operator's answer writes a `control_response`. A reply shows as Claude writes it: a stream copy keyed by its API message ID, published at most every 250 ms, which the transcript copy of the same message replaces in place; the running tool is a live value of the session's view (`ConversationAdapter.activity`), never stored. A switch ends one leg under its launch at a quiet point and resumes the other under a new launch in steps the flow stores with the record (`mode-switch`), so a restart's recovery settles it without starting a process. A new terminal leg that shows a prompt before it starts, such as folder trust, leaves the session waiting on it, as a start does.
- **Permission requests:** one harness-neutral model (`PermissionRequest`, `PermissionEnd` and `MessageHold` in `packages/domain/src/contract/permission.ts`, rules in `packages/domain/src/conversation/permissions.ts`) that each harness's adapter fills from its own evidence through `ConversationAdapter.permissions`: terminal Claude from a per-launch permission log the hooks append to (`activity/<launch>.permissions.jsonl`) and the screen, answered by keys its adapter writes one at a time with `writeSteps` and the holder's revision-checked write; structured Claude from `can_use_tool` requests, answered with a `control_response`; Codex from app-server approvals keyed by a random ID per connection, answered with the app-server reply. The server owns the `permission-answer` route (scope, launch, the session's `answer` lane and durable `opId` claims), the held-message queue, which asks the harness's `blocker` before releasing a message and the harness again under its reservation, and the one note per end (`permissionEnded`). Nothing is answered but by the operator's answer.
- **Terminal host (`packages/holder`):** Separate Node process per Volant Code folder that holds pseudo-terminals (`node-pty`) for Claude sessions and Codex consoles, and pipe programs for structured sessions. Sessions outlive browser closes and server restarts, replaying their screens to reattaching consoles.
  - **Pipe programs (protocol 4):** a program held with stdin and stdout pipes; the holder numbers its stdout lines per launch, keeps those above the client's ack floor whether or not a client follows them (up to `PIPE_CAP_BYTES`, then reported as a `gap`), and replays them to a `tail`. Writes, acks and tails name the launch and are refused for another. Ending one closes its stdin, then ends its process tree after the grace. The holder reads no line.
  - **Versions:** the client lists the protocols it supports (`SUPPORTED_PROTOCOLS`, 3 and 4). A holder of a supported protocol keeps serving after an upgrade, and each operation needs its own minimum, so pipe programs wait for a protocol-4 holder; one of another protocol is only listed, killed and shut down, and replaced once it holds no live session.
- **Conversation service:** Follows live sessions through each harness's `ConversationAdapter`, persists messages/replies/questions/unread state, and streams updates to connected pages.
- **Web UI (`packages/web`):** Responsive Preact SPA served by the server over HTTP/SSE. Renders work item rows from the server's read model so list rules live in one place. Supports local loopback access and paired remote devices over Tailscale. The page reaches each environment through its own connection and commands ([environments.ts](../packages/web/src/connection/environments.ts)), kept by the environment's address; a page key carries its environment, so every URL built from it goes there. The page's own environment is reached by relative paths; another, which the device adds by its address and a pairing code from it, at its address with its own cookie. A server answers CORS only for a page in its tailnet (one machine name under its Tailscale domain), binds the sign-in it gives such a page to that page's origin under a cookie named for it, and a page served at a tailnet name lists the tailnet in its content security policy. Another environment's connection pings first: a different environment ID or a protocol outside the page's window (`PROTOCOL` in pageRoutes.ts) opens no stream. The list slice merges the lists of the environments of the open project, by each row's `order`, and hides the rows of one commands cannot reach ([listSlice.ts](../packages/web/src/list/listSlice.ts)); it gives a managing environment's row where its ticket may start by one rule ([startTargets.ts](../packages/web/src/list/startTargets.ts)), from each connection's protocol capabilities and each header's sources, and a start sent to another environment is kept on the device until an answer settles it ([pendingStarts.ts](../packages/web/src/list/pendingStarts.ts)); the work item shown, with everything about it, belongs to one environment, the shown one, whose client the features take ([shownClient.ts](../packages/web/src/connection/shownClient.ts)) and whose stream alone changes it ([streamEvents.ts](../packages/web/src/shell/streamEvents.ts)). What the device keeps of a work item or session is keyed by its environment's ID with its own ([keptKeys.ts](../packages/web/src/shell/keptKeys.ts) moves the keys kept before), and the address names another environment's work item with `e=<ID>`.
- **Browser extension (`extensions/chrome`, `extensions/firefox`):** Manifest V3 extension talking to the server via the fixed loopback extension port (or the paired HTTPS origin on another device). Adds status pills, snooze toggles, and quick-open menus to GitHub boards; on Chromium, also manages a Volant Code tab group and hosts embedded link tabs.

## State ownership

Every piece of state has one authoritative owner; projections, caches, and History entries derive from it.

| State | Authoritative owner |
|---|---|
| Tickets, work items, approvals, triages, links, worktrees (a list per ticket, newest report first), comments, claims, snoozes, schedules, and History facts | Flow transitions in the SQLite store |
| Common session record (kind, harness, status, outcome) | Flow transitions from harness observations and server operations |
| Harness-private session recovery data | `Session.harnessRecord` (owned by its harness) |
| Live agent processes and threads | Harness CLI / Codex app-server / terminal host (failed reads never imply exit) |
| Open permission requests | The harness's live process (a terminal launch's permission log and screen, a structured leg's stream, a Codex connection), read by its adapter; only the end notes and answer claims are stored |
| Messages, replies, states, unread counts, questions, and delivery | Conversation service |
| Command idempotency (`opId`) | `operations` table (recorded atomically with the transition) |
| Source enabled/disabled toggles | `sourceStates` table (kept out of `settings.json`) |
| Sign-ins, paired devices, page keys, and scope generations | Server page-access layer |
| This environment's ID, with a hash of the machine ID it was created on and the ID it had before a copy to another computer | `environment` table, written once at server start ([identity.ts](../packages/server/src/environment/identity.ts)) |
| A work item's artifacts: each announced file by real path, its first and latest announcement and its former folder name (`artifacts`), and the work items whose artifact folder start has yet to read once (`artifactFolderMoves`) | Feature tables owned by the work item (`ON DELETE CASCADE`), followed by `AnnouncedArtifacts` while a page shows the work item |
| The link between environments: the grants a managing environment gave others (`linkGrants`, the token as its hash) and where each ticket was last worked (`ticketWork`); the pairings an environment holds with the environments that manage its projects (`linkPeers`) and the notices it queues for them (`linkNotices`), each kept under its own environment ID | Server link layer ([link/](../packages/server/src/link/)); a notice's claim and its answer are written by the flow in one transaction, the answer under `operations` |
| Per-work-item UI state (viewed ticks, kept per worktree; closed artifacts; shared tab; the picked worktree, the worktree state last seen and each worktree's base override, `worktreeViews`) | Feature tables owned by the work item (`ON DELETE CASCADE`) |
| Settings, projects and playbooks, including the list header's auto-start switch (`sessions.autoStart`), the default harness (`models.default.harness`) and each harness's own settings (`harnesses.<id>`, keys its declaration names; older `sessions` keys are read where these are absent, and a Settings save writes the current ones) | `settings.json` in the config folder (read/written only by the server) |
| Drafts, local tab sets, scroll positions, layout, seen artifact versions, when each artifact was last opened (which the archive reads), the environments added and the project shown | Browser device storage, keyed by environment ID and work item or session ID |

## Server lifecycle and security boundaries

- **Single instance and config folder:** One server runs per Volant Code folder (`~/.volant`), guarded by an OS lock (named pipe on Windows, socket on Linux and macOS) and described by `server.json`. `config.json` in the Volant Code folder points to the config folder holding `settings.json`, so settings can live in a separate git repo. `--home=<dir>` isolates the entire Volant Code folder for tests and acceptance runs.
- **Install and handover restart:** `npm run install-local` stages verified release files (checked by SHA-256) and installs the holder before the server bundle. A running server watches its bundle and hands over cleanly to the new build once quiet, without dropping open sessions. An optional supervisor (`server.js autostart on`) restarts crashed servers while respecting intentional stops.
- **Three network surfaces:**
  - **Local control port (ephemeral loopback):** Authenticated with a bearer token from `server.json` (used by CLI commands, hooks, and session reports).
  - **Web UI port (configured):** Serves the web UI and its authenticated API/SSE streams, locally or over Tailscale for paired devices. Every state-mutating request is authorized against the page's sign-in and current `scopeGen`, with `opId` idempotency. A Changes or Files read names its worktree (`wt`), which must be one of the shown work item's listed worktrees; the worktree browser's `browse/…` reads need no work item and are bounded to the `git worktree list` worktrees of the repositories in Settings, for paired devices too. Worktree status reads (`git status --porcelain=v2`, never taking git's optional locks) are shared server-wide per path, at most two at a time.
  - **Link routes on the web UI port (`/v1/link/pair`, `/v1/link/challenge`, `/v1/link/notice`):** Another environment's server calls them through `tailscale serve`, never with a page sign-in ([linkRoutes.ts](../packages/server/src/link/linkRoutes.ts)). `linkCaller` admits a call from an allowed host over HTTPS, not Funnel, from one Tailscale address that is not this machine's, and names the calling machine by `tailscale whois`: an untagged machine must carry an allowed login equal to whois's, a tagged one is known by its machine name. Pairing uses up a one-time link code, which is never a device's, given on this computer's own page for the projects it manages; the grant binds the sender's environment ID to the calling machine. The sender sends its token only after the challenge's proof, an HMAC of both environment IDs, the address it dialed, a fresh nonce and the protocol under the pairing's secret, holds, and refuses redirects. The token is accepted by the notice route alone, which takes the sender from the grant and checks the project, the managing role and the source before applying the notice as a claim.
  - **Start in another environment (`start-ticket`):** A page signed in to an environment that does not manage the project sends it a ticket of the managing environment's row ([startTicket.ts](../packages/server/src/link/startTicket.ts)). The environment requires its project to name another manager, looks the ticket up through the source's `lookup` in that source's serialized reads, and starts it only while it is assigned with an assignment key; the request ID's answer and the notice it queues are written in the flow transaction that makes the work item.
  - **Extension port (fixed loopback `127.0.0.1:47615`):** Read-only routes for the local browser extension, with no CORS headers and strict loopback `Host` checks against DNS rebinding.
- **Shutdown and cleanup:** Stopping the server pauses new work, waits boundedly for in-flight operations under an activity tracker, and closes the conversation service, snapshot worker, and store in order.

## Theme variables

The web UI's styles take every size and colour from `--vc-*` custom properties in three tiers, so a theme changes a few bases and everything derived from them follows. A theme is a stylesheet loaded after `page.css` that overrides variables on `:root`.

| Tier | Where | Examples | A theme changes it to |
|---|---|---|---|
| Bases | [tokens.css](../packages/web/src/tokens.css), [theme.css](../packages/web/src/theme.css) | `--vc-font-size`, `--vc-space`, `--vc-roundness`, `--vc-accent`, `--vc-tint` | Change the whole page's density, corners or accent. |
| Roles | the same files | `--vc-text-secondary`, `--vc-control-height`, `--vc-radius-popover`, `--vc-selected`, `--vc-shadow-popover` | Change one kind of thing everywhere it appears. |
| Component variables | each component's stylesheet | `--vc-tab-pad`, `--diffs-line-height`, the composer's and picker's colours | Change one component. |

- A role names what it styles (a card's corner, a field's padding), never a step on a scale; there is no `--vc-space-3` or `--vc-text-12`.
- A role derives from its base: a text size is `calc(var(--vc-font-size) * N / 13)`, a length a multiple of `--vc-space`, a radius a multiple of `--vc-roundness`. Each default computes to the same whole pixels the page drew before.
- A length that fits no role is written as a multiple of its base where it is used, such as `calc(var(--vc-space) * 2.5)`, so it still follows the base.
- The accent family derives from `--vc-accent` with fixed OKLCH offsets (`oklch(from var(--vc-accent) …)`) and alpha channels (`rgb(from … r g b / a)`); tints are ratios of `--vc-tint` inside `color-mix()`.
- The page shows the colour scheme `web.appearance.scheme` names: `system` (the default) follows the device's setting live through `color-scheme: light dark`; `light` or `dark` is html's `data-scheme`, which sets `color-scheme` (theme.css), so every `light-dark()` colour, the diff viewer's and the file icons' included, and the `prefers-color-scheme` of frames in the page follow it; the page's frame reports carry it to the extension's host, whose website frames take it. Script that picks colours by scheme (the console, Mermaid, the background image) reads `lightScheme()` in [scheme.ts](../packages/web/src/shell/scheme.ts), never `prefers-color-scheme`. Each device keeps the chosen scheme in local storage for boot.js, which sets `data-scheme` and the theme-color before the first paint.
- Each colour scheme has its own background image (`background-light.<ext>` and `background-dark.<ext>` in the Volant Code folder) with its own Dim and Blur (`web.background.light` and `web.background.dark`). While the scheme the page shows has an image, `html` carries `page-background` and the panes take translucent copies of their surfaces (`--vc-bar-translucent`, `--vc-content-translucent`, `--vc-chat-translucent`), which mix the surfaces with transparency, so a theme that changes a surface changes its copy too; theme.test.ts holds the copies' alphas to readable text over a bright and a dark image at the default Dim.
- Touch targets (`--vc-target`, `--vc-target-small`) are fixed and set only on a touch screen, so a denser theme never shrinks them.
- Not derived: layout widths, breakpoints, one-off geometry (a sash, a dot), the terminal's colours (consoleColors.ts reads literal `light-dark()` pairs) and the console's font size (xterm takes a number).
- A variable that TypeScript reads as a number is registered with `@property` as a `<length>`, so `getComputedStyle` returns pixels rather than an unevaluated `calc()`.

## Scrolling

- The page itself never scrolls or bounces (`html, body { overflow: hidden; overscroll-behavior: none }`); each pane, list, menu and dialog scrolls itself.
- A box that scrolls only up and down is listed in the shared rule in [shell.css](../packages/web/src/shell/shell.css), which sets `overflow: hidden auto`, `overscroll-behavior: contain` and `touch-action: pan-y pinch-zoom`, so a sideways drag neither scrolls it nor stretches it with elastic overscroll (Edge on Windows). Stylelint's `volant/scroll-axis` ([stylelint-scroll-axis.mjs](../packages/web/scripts/stylelint-scroll-axis.mjs)) refuses a rule that scrolls up and down without stating its sideways axis.
- Code blocks, tables, diffs, the unwrapped server log and the terminal's key row scroll sideways too and keep `overflow: auto` or `overflow-x: auto`.

- The picture viewer's stage ([lightbox.tsx](../packages/web/src/conversation/lightbox.tsx)) takes `touch-action: none`, so the page, not the browser, handles a pinch there (a browser pinch would cancel the page's pointers), and listens to `wheel` with `passive: false` so Ctrl+wheel and a trackpad pinch zoom the picture, not the page. Its zoom and pan are numbers only in [pictureZoom.ts](../packages/web/src/conversation/pictureZoom.ts); [lightbox.int.test.ts](../packages/web/src/conversation/test/lightbox.int.test.ts) drives them with Chromium's touch, pinch and wheel input.

## Core contracts

- **Managing environment:** Only the environment that manages the project polls, keeps a pool, runs schedules and starts work by itself (`managesHere`). Another one looks up each ticket it holds open work for at each poll interval, as a `poll` event with `lookup`, which changes only the tickets it lists; a ticket leaves only when a second lookup at once agrees ([service.ts](../packages/server/src/sources/service.ts)).
- **Flow and transitions:** External events (source polls, operator actions, session reports, harness observations, timers) enter the flow, execute pure domain transitions paired with atomic SQLite writes, record typed History facts, and trigger side effects (triage, session starts/stops, snapshot rebuilds). Deleting a work item cascades to all work-item-owned rows while preserving ticket links and worktrees.
- **Session reports:** Sessions communicate back to Volant Code through `server.js report` against the local control port. Every session has a contract declaring which reports its playbook permits; malformed or unauthorized reports are rejected and logged.
- **Settings and playbooks:** Settings and playbooks are validated on load and reload before taking effect; invalid edits are refused without disturbing active configuration or loaded plugins.
- **Base and upstream:** One resolver ([baseRef.ts](../packages/server/src/changes/baseRef.ts)) serves the `changes` and `stack` routes: the view's base (stored per work item and worktree, or the browser's `base` query), else the repository's `base` in Settings, else `origin/HEAD`, `origin/main`, `origin/master`; a named base the clone lacks or that shares no history falls back to those and is reported as `missing`. The upstream is the branch's configured upstream, else `origin/<branch>` (not tracked), from one `for-each-ref` without `%(upstream:track)`; the stack counts it with `rev-list --left-right --count` only when its git state changes. A list's stamp holds the base's and upstream's refs, so a push or a moved base reads again. Every git command runs with `GIT_NO_LAZY_FETCH=1`; nothing fetches.
- **External tool mechanics:** Version-sensitive details of Claude Code, Codex, terminals, browsers, and OS integrations are documented in [docs/research/](research/README.md).
