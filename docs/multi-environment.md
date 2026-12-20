# Running a project in several environments

This design builds on the architecture [architecture.md](architecture.md) describes, and is built in the order of [Build order](#build-order): environment IDs and projects, the page's per-environment connection, cross-origin sign-in with the version check, the merged list with alerts across environments and the dialogs' environment switchers, pairing between environments with the notice, and the ticket lookup with Start in another environment and the held automatic start. [product.md](product.md)'s opening, Scope and Non-goals describe it.

The priority is simplicity. A simpler design that meets the goals replaces this one.

## Goals

- One web UI works with several environments that each run Volant Code.
- Work is grouped into projects. The page shows the work items of the projects checked in its selector, from every environment that runs them, and nothing of an unchecked project.
- A project's work items can run in different environments, for more capacity and for work only one environment can do, such as work that needs its computer's operating system or a local checkout.
- The operator's tailnet stays the boundary, as it is for paired devices today ([product.md § Scope](product.md#scope)). Nothing is reachable from outside it.

Separating projects is for order, not security: one environment and one store may hold several projects.

## Operator decisions

- **One pairing works both ways, and Forget ends it on both sides** (2026-12-13): two environments pair once, with one code, for both directions and every project they share; a pairing's end is the one change one environment makes in another.
- **Auto pairing uses the existing device pairing, and the main environment only passes the code through** (2026-12-13): "I thought we were just going to use the existing mechanism for trusting client devices, and the main server is just a pass-through." A relayed sign-in is an ordinary device sign-in, with an ordinary sign-in's lifetime; there is no expiry, token type or exchange path of its own. Turning a device off or signing it out on the main environment reaches the others by an hourly check that they make, which the operator chose over a message from the main environment.

- **A work item in another environment opens in the current page** (2026-12-11), never by switching to that environment's page. The page keeps one connection per environment and sends each request to the environment that holds the work item.
- **The second environment is a Linux machine on the operator's tailnet** (2026-12-11).
- **At first, one project** (2026-12-11): today's sources, repositories and playbooks form one project, which the operator names in Settings.
- **One session in a turn per ticket and moving rows within Ready for review are withdrawn** (2026-12-02); see [Requirements this changes](#requirements-this-changes).
- **A work item's own earlier session still holds its next one** (2026-12-12): a queued work item waits while its own earlier session is in a turn, because both work in one worktree in one environment.
- **The page on this computer opens at its tailnet name** (2026-12-12), as on every other device, so one sign-in works for every environment; the local `127.0.0.1` page reaches only its own environment.
- **One environment per computer** (2026-12-12). Two Volant Code folders on one computer are out of scope for now.
- **A tagged machine is refused** (2026-12-13), replacing the decision of 2026-12-12 that identified one by its machine name: a tagged machine carries no Tailscale login, so every remote caller, a page or another environment, must carry an allowed login. The refusal says to remove the machine's tags.
- **Build toward the end design** (2026-12-12). While only one project runs in one environment, no build step handles the transitional states between steps.
- **A project names its managing environment by the environment's ID** (2026-12-12), with its address only as a hint. Each environment gets an ID when its server first opens its store, so a renamed machine or one at a new address still matches, and a Volant Code folder copied to another computer is detected as a copy and takes its own ID ([Environment identity](#environment-identity)).
- **`managedBy` is optional while one environment runs a project** (2026-12-12); left out, the environment that loads it manages it.
- **The Projects settings page is this computer's alone** (2026-12-12), as Devices and Advanced are, and **a project's key is fixed once created**, as a schedule's name is.
- **An unreachable environment's rows are hidden** (2026-12-12), with a notice naming the environment, for simplicity.
- **A start in another environment is sent once** (2026-12-12): "Why should this be any different from sending on the current machine? Isn't it sending directly from the client to the destination machine, whatever that URL might be?" The page keeps no start on the device and has no Check or Dismiss; the merged list shows what happened.
- **No control per environment** (2026-12-12): "I don't want to have a separate menu item for each environment, 'Start in laptop', etc. That's not a scalable design. Environment should be a selection on actions that require it." The row's menu dropped Start in <machine>…; the start draft's Environment chip chooses the environment.
- **The rule that decides the assigned state does not change how a ticket behaves** (2026-12-12): a GitHub issue assigned by its board status alone, with Require assignee off, shows in Not started, takes claims and notices, and starts in another environment as one assigned through an operator assignee does, because its source keys its assignment by that status.

## Terms

| Term | Meaning |
|---|---|
| Environment | One install of Volant Code: one server with its own Volant Code folder, store and settings, reached at its own page address. One computer runs one. |
| Environment ID | The identity an environment's server creates when it first opens its store and keeps there. It never changes with the machine's name or address; a copy of the Volant Code folder on another computer takes a new one. |
| Project | A group of sources, repositories, playbooks and schedules, identified by its key in the settings file, such as `acme-storefront`, and shown by its name, such as "ACME Storefront". Every ticket and work item belongs to one project. The same key in two environments' settings files is the same project. |
| Managing environment | The one environment that polls a project's sources for new work, triages its tickets, runs its schedules and starts its work automatically. The project's settings name it. |
| Ticket lookup | A source's read of one ticket, which says of it what a poll would: whether it is in the assigned state, for which assignment, and its blockers. |
| Notice | The record a server sends the managing environment: that the sending environment handles a ticket's current assignment. |

## Design

### Environments stay independent

Every environment runs the whole server as it is today: one server per Volant Code folder, one store, read-only sources. An environment's own page, opened with no other environment added, shows that environment's work alone.

Two things connect environments, and no others:

- **The page** reaches each environment directly, routes each request to the one that holds the work item, and merges their lists. It carries no fact from one server to another and starts nothing the operator did not ask for.
- **Servers** exchange the [notice](#the-link-between-servers), the end of their pairing, for [auto pairing](#auto-pairing) a device's pairing code and whether a device is still on, and [a session's message](#session-messages) and the list of sessions it may message.

### Projects

- A project is a domain record, defined in settings and identified by its settings key, as a source and a playbook are. The key is a meaningful, hyphen-delimited name the operator chooses, never a generated ID. Every `sources`, `repos`, `playbooks` and `schedules` entry names its project as `projectKey` (not `project`, which a GitHub source uses for its board), and a source's or schedule's repository and playbook must be in its own project:

  ```json
  "projects": {
    "acme-storefront": {
      "name": "ACME Storefront",
      "color": "teal",
      "abbreviation": "AS",
      "managedBy": { "id": "6f0d2c4e-8a1b-4c3d-9e5f-0a1b2c3d4e5f", "address": "https://desktop.example.ts.net" },
      "autoStart": false
    }
  },
  "sources": {
    "acme-board": { "kind": "github", "projectKey": "acme-storefront", "triagePlaybook": "triage:github" }
  }
  ```

- A project's `name` is what the page shows, in the switcher and wherever it names the project. It is a label only: changing it changes no identity, and nothing compares it. Where two environments give one key different names, the page shows the name from the environment that served it. Its tile's optional `color` (a tile color) and `abbreviation` (one or two characters) travel with the name, in the list header and the project catalog, and Join copies them.
- The key is all that relates a project across environments: each environment has its own store and IDs. Environments mean the same project because they load the same definition, from one settings file shared in git or from a copy.
- Work item and session IDs are never compared across environments. A ticket is the same ticket in two environments by its source's identity for it, its source kind and key, which neither store assigns.
- The page warns when two environments give one key a different `managedBy`, because two would then manage one project. It does not compare what their sources read: a source declares too little of that to compare. A project whose key is changed in one environment shows as two projects.
- **Rename…** (beside the Key on a project's General page, this computer's page only) gives a project a new key in one environment: its tickets and settings.json together, behind a confirm that environments sharing the key stop sharing it. It is refused while a notice for the key waits. It is how two environments that both took the key `default` part.
- Each source belongs to exactly one project, so each source ticket does. A prompt or schedule ticket names its project. Each ticket keeps its project in `tickets.project`, set when it is made: a source's ticket takes its source's, a schedule's run its schedule's, a prompt or New session the project its draft chose (the one checked, or its Project chip's while several are), and Start in another environment the request's.
- Triage, Start and Change start… offer only the task playbooks of the work's own project, with those of its playbook's namespace or its source's.
- Auto-start is per environment and per project: work starts by itself only while the environment's `sessions.autoStart` is on and `projects.<key>.autoStart` is not off, read at run time. The list header's switch sets the project's; each header says whether its environment allows auto-start (`autoStartAllowed`), and the switch shows only while some environment the page reaches does.
- The list, its groups and search cover the projects checked in the filter row's Projects menu, kept on the device as `volant.projects`, never pruned; a device with none checks every project. The page tells each environment that set, whole (`page-projects`, on the existing stream; the `projects` capability), and each environment keeps those it runs: it sends that page only their rows, header and needs-you alerts, with the projects it runs and whether each has work waiting (`projects` in `hello` and `list`), ends the page's selection of another project's work item, refuses to open one ("This work item is in a project you haven't selected."), and checks what each page route names, a work item, session, ticket, source, schedule or project key, against them (`Access.project` in [route.ts](../packages/shared/src/routes/route.ts)). A page that names none, as one of an earlier build, is shown the first project. A route that creates in a project or sets its auto-start (New session, its folders, the auto-start switch) names it (`inProject`); left out, the page's first project here. Each project keeps its own recent folders (`pagePrefs` `recentFolders:<key>`), which Rename key moves.
- Session slots (`sessions.concurrency`) stay per environment and are shared by its projects.
- Customizing and pinning belong to the work item, so to the environment that holds it. The Pinned group shows the checked projects' pinned work items from every environment.

### Managing a project

A project's `managedBy` names its managing environment by its [environment ID](#environment-identity), with the page address where it was last seen as a hint. An environment manages a project when `managedBy` holds its own ID, or when `managedBy` is left out, which is allowed while one environment runs the project. One shared definition therefore gives a project exactly one managing environment, and tells every other environment where to reach it.

### Environment identity

- **Created once.** An environment's server creates a random ID the first time it opens its store and keeps it there, with a hash of the computer's own machine ID (`MachineGuid` on Windows, `/etc/machine-id` on Linux).
- **Kept through renames and moves.** The machine's name, its tailnet address and the folder's path are not part of the identity, so a renamed or readdressed machine still manages the projects that name it. The address in `managedBy` is where other environments and the page reach it first; an environment that answers there with another ID is not it.
- **A copy takes its own ID.** When the store opens on a computer whose machine ID differs from the one kept, the folder was copied: the server takes a new ID, remembers the one it was copied from, and logs it. Settings › This environment's Environment ID says so, and the copy manages no project that names the original.
- **Shown in Settings.** Settings › This environment › General shows this environment's ID and tailnet address, each with Copy, and a project's General page sets `managedBy` to them in one press (Use this environment).

| The environment | Does |
|---|---|
| Manages the project | Polls its sources, triages arrivals, shows its pool, runs its schedules and starts work items whose playbook has `autoStart`. A playbook without `autoStart` still waits for the operator. |
| Runs the project without managing it | Creates no work by itself and never polls. At each poll interval it looks up each ticket it holds an open work item for, so it learns that one left the assigned state, checks that a ticket is no longer assigned when its session reports done (when that check's second lookup fails too, the work item is blocked with the cause, and the next lookup or Mark done settles it), and sees its blockers, and no other assigned or pool ticket reaches it. |
| Does not name the project | Takes no part in it. |

The ticket lookup is a new, optional member of the source interface. Three rules keep it equal to a poll:

- It decides the assigned state with the code the source's poll uses for one ticket, so the two cannot disagree.
- It answers assigned, not assigned or failed, and a failed lookup changes nothing, as a failed poll does. A ticket leaves only on a second lookup that confirms it, as a source confirms with a read of its own before a poll reports a ticket gone.
- A source without it cannot have its tickets run outside the managing environment, and the page offers no other environment for them.

Different environments can manage different projects. The operator moves a project by changing `managedBy`. Once a second environment runs a project, every environment's definition names the managing environment explicitly: an environment that does not manage the project refuses a start while its own leaves `managedBy` out, and the page offers Start in another environment only while every environment it reaches names the same one, and asks for the missing ones in the list.

What only the managing environment does:

- **Pool tickets and picking them.**
- **Schedule runs.** A schedule's rule that it skips while a run is open needs one environment to hold its runs.
- **Starting work without the operator.**

An ad-hoc prompt and a standalone session, both made in New session, run in the environment and project the operator chooses when creating them. Neither has a source ticket, so neither sends a notice.

### The link between servers

Servers exchange only what the design cannot do without: the notice, the end of a pairing, the two requests of [auto pairing](#auto-pairing), a plugin release install the operator asked for, and a session's message to a session on the other environment with the list of sessions it may message ([Session messages](#session-messages)).

- **The notice is a claim from another environment.** A claim holds another ticket's current assignment, so that no duplicate work is made for it, as a session's `claim` report did before it was removed (operator decision 2026-12-14). The notice is such a claim, sent by an environment, with the same effects and refusals.
- **When it is sent.** An environment that does not manage a project sends it when it creates a work item for a ticket of that project: when the operator starts the ticket there.
- **What it holds.** A request ID the sender creates, the project's key, the source, the ticket's identity and the assignment it is for, as the source identifies that assignment. The managing environment takes the sender from the sign-in, never from the message.
- **Once per request ID.** The managing environment records each request ID with its answer, and answers a repeat with that answer, so a notice sent again after a lost answer has its effect once.
- **What the managing environment does with it.** While the ticket's assignment stays the one named, it makes no duplicate work for it and removes a duplicate work item that has never had a session. It refuses the notice when its own open work item for the ticket has had a session or has a start in flight; both work items then show, each with its environment, and the operator ends one. A notice for an assignment that is no longer the ticket's current one changes nothing.
- **Where a ticket was last worked** is kept apart from that: the managing environment remembers, per ticket, the last environment a notice named, and uses it only to choose a default and to hold an automatic start ([Where a work item runs](#where-a-work-item-runs)).
- **Both directions.** Either environment of a pairing calls the other: the one that does not manage a project sends that project's notices to the one that does.
- **A record, not a command.** No environment starts, stops or changes anything in another through the link, with two exceptions: Forget ends the pairing on both sides, and a plugin update with "Also update my other environments" checked (operator decision 2026-12-15) asks each paired environment to install the same release pin (`/v1/link/plugin-install`). The asked environment installs it only where its own settings.json pins that plugin from the same repository, by GitHub's repository ID, it runs the release rather than a development folder, and the tag's commit and the zip's SHA-256 are the ones named; it then installs it as its own Update here would, and answers what happened. Nothing is queued or retried.
- **Not a lock.** The sender starts its work without waiting for the notice to arrive. While the managing environment is unreachable, or its answer is lost, the sender keeps the notice and sends it again with the same request ID.
- **Pairing.** Two environments pair once, for both directions and every project they share: the operator takes a code from one environment's own page (Settings › Devices › Pair an environment…) and enters it with that environment's address on the other's own page, or in a project's Managing environment row or Join row, which also names the environment expected. Both steps need the operator at that computer, and both need tailscale serve. The exchange is one round trip: the side that enters the code sends the token the other will present to it; the other uses up the code only once the expected environment, if named, is its own, binds the pairing to the calling machine, and answers the token it will take and the pairing's secret. Each side keeps one row per paired environment (`linkPairs`): the other's ID and machine, the token it presents there, the SHA-256 of the token it takes, and the secret; it lists the row in Devices and forgets it there. The side that gave the code tells its own pages (`environment-paired`, as `device-paired` for a device), so the page that shows the code closes it and lists the pairing. A call from the paired environment on another machine is refused with 403, "Paired with <ID> on <machine>, not <caller>. Forget and pair again.", never as revoked. A side drops its row on a 401 revoked only from `https://<machine>`, while the row still holds the token sent, and only for a token sent after the proof held or for the challenge itself. An older build, without `pair-both`, is refused either way: "<machine> runs an older Volant Code. Update Volant Code on <machine>."
- **What the pairing allows.** Each side's token is accepted, only from the other side's machine, for the notice, the end of the pairing, the device check, a plugin release install, while the side asked has `web.autoPair` on a device's pairing code ([Auto pairing](#auto-pairing)), and while it lets that pairing's sessions message its own, a session's message and the session list ([Session messages](#session-messages)): the session list is the one read it reaches, and it reaches no other route. A request still passes the checks of any remote request, an allowed host and an allowed Tailscale login. A side always dials the other at `https://<its machine>`, with redirects refused, and sends its token only after the other proves it holds the pairing's secret there, not merely its ID, which settings files show.
- **Forget** on either side proves the pairing to the other, tells it the pairing ended (`/v1/link/forget`, with the token), and drops its own row whether or not the other answered. A side that was not told learns it at its next call or challenge, which is refused as revoked, and drops its own row then.
- **An environment not yet paired** with a project's managing environment shows that on its page and still runs the work the operator starts there; its notices wait for the pairing.

A later need is added here only as another record that an environment writes or reads, never as an instruction from one server to another.

### Session messages

A session can list the sessions of its project on a paired environment and message one of them, as it messages a session of another work item on its own environment. The message is the third record that crosses the link: the receiving environment accepts or refuses it by its own rules, as the managing environment does a notice.

- **The receiving side opts in.** Settings › Devices shows, on each paired environment, the switch "Sessions on <machine> can message sessions here", off by default. It is kept on the pairing (`linkPairs.takesMessages`), set off by a new pairing and dropped by Forget. Off, `/v1/link/session-list` and `/v1/link/session-message` are refused with that switch named.
- **The list** (`/v1/link/session-list`) answers the current session of each work item of the named project that is not done and has started, never a child, with its harness, state and title. It is the one read a pairing token reaches.
- **The message** (`/v1/link/session-message`) names the sending session, its harness, its work item's title, the project and the target. The target must be in that project and take a message as from another work item's session here: not a child, its work item's current session, the work item not done, the session started and its harness ready. It goes on the message path under `[from <harness> session <id> on <machine> · <title>]`, counts as a session's message and never the operator's, so the page folds it as one line, "From Codex s-9 on laptop · <title>" with the remote mark and nothing here to open, and the receiving work item's History records it. The receiver answers `sent`, or `queued` while the target session holds it until its turn ends, with the target session, its harness and its work item's title; or why not. The link sends it once and never queues or resends it. A refusal with its reason means it was not delivered; no answer, a server error or an answer in another form means it may have been.
- **A reply needs no approval.** Once the receiving session's harness takes such a message, or its transcript holds it, that session may message the sending session back (`messageReplies`); a queued or taken-back message does not count.
- **The sending side.** `session list --environment <machine>` lists them as `<machine>:<id>` lines, and `session send <machine>:<id>` sends to one; `<machine>` is the paired environment's machine name, its first label or its environment ID, and a first label two pairings share names neither. Lines, cards, History and the line that names a sender use the first label, or the full machine name while another pairing shares that label, so the name shown is one `send` takes. The command is sent once, within 9 seconds of arriving (`PEER_COMMAND_MS`) and 0.5 seconds before the CLI stops waiting (`answerBy`, which `list` and `send` carry), caller check included. A failure before the message goes out (no pairing, the challenge, an unreachable machine, no time left, a refusal with its reason) says it was not sent; one after it went out (no answer, a lost connection, a server error, an answer in another form) says it may have arrived, and so does the CLI when the running server does not answer a `send` to `<machine>:<id>` in time. A sent message is recorded in the sending work item's History and noted in its conversation, naming the target with its machine.
- **A first message waits for the operator's Allow.** A message from a work item to an environment it may not yet message, and that is no reply, is held (`messageApprovals`, one per session; a second is refused) and the command prints `waiting for the operator's Allow`. The session's conversation shows it as a card, "Let this work item message sessions on <machine>?", with the target, the message, "Allow for this work item", a lasting grant that takes one press (operator decision 2026-12-20: "Trust the initial press"), and Deny. It is answered with `message-approval-answer`, without the harness or the session's input, so an idle-released or ended session's card can be answered. While it waits, the work item is in Blocked on you with the permission mark and the needs-you alert. The answer takes the held message out, and for Allow writes the work item's grant (`messageGrants`), in one transaction before anything is sent, so a second answer, from another device too, finds it answered and the message goes once. Allow then sends it as above; the session hears the outcome, as it hears a Deny, in a message from Volant Code (`[from Volant Code]` and the outcome on the next line, folded on the page as "From Volant Code" with the info mark), which resumes an idle-released session, or a note says it could not be told. Later messages from that work item to that environment need no card. A held message whose session a newer one replaced, or whose work item is done, is dropped with a note. A held message survives a restart; an Allow cut off by one after its answer keeps its grant and is not sent again.
- **Both sides name `session-message`** in their protocol; an older build is refused, naming the machine to update.

### Auto pairing

Without it, each device pairs with each environment by hand ([The page and its environments](#the-page-and-its-environments)). With it, the operator pairs a new environment once with the environment whose page the devices open, the main environment (M), and each device's page then signs in to the new one (N) by itself.

- **The switch is N's.** `web.autoPair`, Settings › Devices › Auto pairing, off by default, decides whether N gives out device sign-ins without the operator at N's computer. One switch covers every environment paired with N.
- **The page learns M's pairings.** M's `hello` lists the environments it is paired with (`paired`), and M's own page reaches them too, one connection per environment ID, without keeping them on the device; a `hello` that drops one closes its connection. The `127.0.0.1` page reaches no other environment.
- **The relay.** When N's ping says the page is not signed in, not turned off, and both M and N name the `auto-pair` capability, the page asks M once for that signed-out state (`page-pair-code`). M proves the pairing with the challenge, as before a notice, and asks N (`/v1/link/pair-code`) for a code for the page key's own sign-in, named by its device ID in M's Devices, never one the page names. A relay goes one hop: M refuses a page whose own sign-in on M was itself relayed ("This page signed in here through desk. Open Volant Code on desk's page, or pair this device here with a code."). With the switch on, N answers the same code Pair a device makes, which also carries `via`, the pairing's other side and that device ID; with it off, N refuses, and the Environments dialog says so with Try again. The page redeems the code with the existing pairing of another environment's page; N keeps `via` with the sign-in. A relayed code signs in only another environment's page, and does not replace a sign-in of that page whose device is turned off: a device turned off cannot undo it through a relay.
- **M is the one place to turn a relayed device off or on.** Every hour, and when it starts, N asks each environment a stored `via` names (`/v1/link/devices`) about those devices, with the challenge and then its token, as for a notice. M answers each from its Devices list, `on`, `off` or `gone`. N turns the matching sign-ins on or off, or forgets them, and ends their open pages. While M cannot be reached or refuses, or N is no longer paired with it, N keeps them as they are and asks again at the next hour, logging the failure once. On N, a relayed device's On switch is read-only and names M while N is paired with M, and N's own once the pairing ends; Rename and Sign out still work.
- **What it leaves out.** A push from M, so a change on M reaches N within an hour; ending relayed sign-ins when the pairing ends; a switch per pairing. Every mix of older and newer builds falls back to manual pairing.

### The page and its environments

- **The device holds the list of environments.** The operator adds an environment on the page by its address and a pairing code from that environment. The page stores the address, and the environment keeps the device's sign-in in its own cookie. The page also reaches the environments its own environment holds a pairing with ([Auto pairing](#auto-pairing)), which it keeps nowhere; each still holds the device's own sign-in.
- **Each device pairs with each environment,** as it pairs with one today. Pairing still starts only on the environment's own computer and still needs an allowed host and Tailscale login. An environment's Devices list shows and revokes the sign-in as any other.
- **A sign-in for another environment's page is bound to the origin that paired for it.** Each environment keeps its own `SameSite=Strict` cookie, which the browser sends because every tailnet name is same-site ([Loading another environment's content](#loading-another-environments-content)); the server accepts a cross-origin request only from the origin the sign-in was paired for.
- **A work item opens in the current page** (operator decision). Everything about a work item — its conversation, artifacts and approval drafts, files, changes, console, History and commands — goes directly to the environment that holds it. The page keeps one connection per environment and never switches to another environment's page to show a work item.
- **The list is the one merged view.** The page merges the rows of the checked projects from every added environment that runs one. The rows of an environment that is unreachable, not paired or on an incompatible build are hidden (operator decision 2026-12-12), and a notice names the environment and says why.
- **Alerts cover the project the page shows.** The page announces a work item that becomes the operator's turn in the project it shows, in any added environment; another project's work only marks the filter with the amber dot. Each device shows the alert as its own switches in the bell say. The existing rules hold for each environment's connection: its first list announces nothing, so adding an environment or reaching one again repeats no alert, and each event is announced once. A work item lives in one environment, so no two environments announce the same one.
- **Versions meet in a window.** The page and each environment exchange a version at the connection's handshake: each side states its own protocol version, the oldest version of the other side it works with, and the capability names it supports, such as `start-elsewhere`, `start-choice` or `notice`. Builds need not match. When either side is outside the other's window, the environment is incompatible, and the notice names the machine to update: this page's computer or that environment's. Within the window, the page offers a feature only where the environment names its capability. Servers check each other's version the same way before a notice.
- **Local-only actions stay local.** What a paired device cannot do today, pairing and Open in VS Code among them, is refused from another environment's page, as from any remote device. Another environment's Settings are edited within a paired device's limits.
- **The page's look is its own environment's.** View settings such as each color scheme's background (`web.background.light`, `web.background.dark`) come from the environment that served the page.

### Where a work item runs

A work item runs in one environment. The operator's Start chooses that environment at the work item's first start, and every session of it then runs there, so one environment holds its status, sessions, conversations and History, and no two environments' statuses need reconciling. A started work item is not moved.

Start uses the environment where the ticket was last worked when that environment can start it, because its worktree and earlier conversations are there, and otherwise the managing environment. The start draft's Environment chip chooses any other environment that can take the ticket, for each new work item, such as when a ticket returns to the operator.

This choice exists only for a work item the operator starts. A work item that starts by `autoStart` always runs in the managing environment, the only one that starts work by itself, until [delegation](#later-delegation) exists.

One case is held back. When a ticket returns, its playbook has `autoStart`, and the ticket was last worked in another environment, the managing environment does not start the new work item. It stays not started, and its row names that environment and says the work would have started automatically and waits only for the operator's Start, which defaults to that environment.

### Starting a ticket in another environment

Only a ticket in the assigned state can be started in another environment, and only while it is not snoozed. The page starts such a row alone in another environment; the chosen environment cannot see a snooze, which the managing environment holds.

1. The page sends the chosen environment, over its own connection to it, a request ID it creates for the press, the project's key, the source, the ticket's identity and what the operator's Start carried: the playbook they chose, if any, their guidance, and their harness and model choice, which only an environment that names `start-choice` takes; the request ID covers the choice. The page sends no mode, so a start runs in its harness's Mode setting; an environment still takes a `mode` an earlier page sends. An environment refuses a chosen harness it cannot run, as a Start in its own environment does, and an inherited one queues there until it can. The environment records the request ID with the work item it made and answers a repeat of the same request with it, so a request delivered twice makes one work item; the page offers no second Start while the answer is out, so a double press sends once.
2. That environment looks the ticket up through that source. When the lookup says it is assigned, it arrives there as any ticket does: a work item, a triage unless the operator chose the playbook, then the start under the usual checks, blockers included. When the lookup fails or says otherwise, the environment refuses the start with the reason and keeps nothing.
3. That environment sends the managing environment its notice.

The page sends the start once, as it sends a Start in its own environment (operator decision 2026-12-12). While the answer is out, the row says where the start went and offers no Start. A refusal, such as a lookup that found the ticket no longer assigned, shows its reason; with no answer, the page says that the environment did not answer and that its list shows whether the work started. Either way the row offers Start again, and the merged list shows what happened.

The merged list shows one row per work item, from the environment that runs it. The managing environment's own work item for the ticket, never started, is removed by the notice. Until the notice arrives the page shows both, and where the managing environment refused the notice it keeps showing both.

This needs the chosen environment to have the project's source configured and signed in, and the source to have the ticket lookup and to give the ticket's current assignment a key, which the notice names. The GitHub source keys every assigned issue: by the operator's assignment while Require assignee is on, and by its board status while it is off.

## The web UI

With one environment and one project, the page is as it is today: nothing below shows.

| Place | Change |
|---|---|
| List header | The filter, pressed while its row is open or a project is unchecked, with the amber dot while an unchecked project has work waiting on the operator; its row's Projects button, with two or more projects, reads "All projects" or "N of M projects" and opens a menu of the projects, on a phone too, where a click on a row checks or unchecks it and leaves the menu open. A filter by environment in a menu. The bell lists the notices of every environment of a checked project, each naming its environment while two or more run it, and sends each notice's ×, Dismiss all and action to the environment that sent it; Restart and resume and Open Settings stay on that environment's own page. The header merges each checked project's sources and schedules from that project's managing environment (`managingOf`), each source line naming its project while several are checked; each source toggle and the auto-start switch (each project's `autoStart`, from the `projects` catalog) act on that project's managing environment; the switch leaves out a project whose managing environment does not allow auto-start, shows mixed while the rest disagree, and hides while no environment the page reaches allows it. An Environments dialog, outside Settings so that a paired device reaches it, to add an environment by its address and pairing code, see each one's state and remove it. Where the page finds a camera, its Scan QR code… reads the QR code of that environment's Pair a device, whose link carries the code as `c`, and adds the environment at once. An environment the page's own environment lists shows "through desktop", with no Remove, "Pairing through desktop…" while the page asks for its code, and a refusal's reason with Try again; Add on an environment the page reaches but is not signed in to pairs it again by its code. On the `127.0.0.1` page the dialog shows, in place of the form, that environments are added from this computer's page at its tailnet name. |
| List | A notice for each environment that is unreachable, not paired or incompatible, naming the environment, saying its work items are not shown, and what fixes it, such as which machine to update. Only the page's own environment takes over the page when it cannot be reached. |
| Row | The environment that runs the work item, shown when the project has more than one. Queue reasons name the environment whose slots they wait for. A held automatic start says so and names where the ticket was last worked. |
| Start | Start keeps one press and uses the default environment on the rows [Starting a ticket in another environment](#starting-a-ticket-in-another-environment) allows; the header's and the row menu's Start read "Start in laptop" when it starts in an environment other than the row's own, and the composer's Start names it in its tooltip, as the Environment chip does. The start draft's Environment chip, on a managing environment's work item while two or more environments run its project, as New session's, lists the environments of the project the page reaches: those that can take the ticket ("managing", "last worked here"), and the others disabled with the first reason that applies (Needs a newer Volant Code, Cannot look up <source> tickets); an unreachable environment is left out, and the list's notice names it. A chosen environment that can no longer take the ticket stays chosen and stops Start with why, until another is chosen or Reset restores the default. When only the managing environment can take it, for a reason of the ticket's (snoozed, not assigned, already had a session, a source that cannot start it elsewhere) or the project's (an environment that does not name the managing environment), the chip still lists the others, disabled with that reason (operator decision 2026-12-19, which replaced the hidden chip of 2026-12-12). The Playbook chip leaves the playbook to the chosen environment's triage unless the operator chooses one; the Model and harness chip reads that environment's harnesses, with its notes naming the environment, and is read-only where the environment does not name `start-choice`. No control names each environment ([Operator decisions](#operator-decisions)). |
| New session | One composer draft per device, whose first chip, while several projects are checked, is the project, empty until chosen; then the environment, among the chosen project's environments the page reaches, shown only while there are two or more (operator decision 2026-12-12). The folders, recent folders, harnesses and models it offers are those of the chosen environment, and the page sends the new session to that environment, as it sends each environment its own commands. A schedule's Run now runs in its project's managing environment. |
| Pinned group and icon strip | The checked projects' pinned work items from every environment. |
| Dialogs of one environment | The server log, the worktree browser, the terminal host's notice and the update card each belong to one environment; Server's Sessions lists the open sessions of every environment its picker checks, each row naming its environment while more than one shows. Server log, in its bar, and the worktree browser take the environment picker, and Sessions a picker of check boxes in its bar: the environment's icon, its name and a chevron, no label, drawn while two or more environments run a checked project. Its menu lists the page's own environment and every one whose last list named a checked project, marks this computer, and disables one the page does not reach ("Not reached"). |
| Environment icon | Each environment chooses its icon in Settings › This environment › General, from 16: the Windows, macOS and Linux marks, then Desktop, Laptop, Server, Cloud, Home, Office, School, Travel, Personal, Test, Build, Demo and Shared. One that chose none shows its system's mark (`os.platform()`; Desktop on another system), which the server resolves, so devices need no default. It is kept in the environment's store, not settings.json, which machines may share, and `/page/ping` and each `hello` carry it, so every device shows it beside the environment's name. |
| REPOSITORIES | A work item's REPOSITORIES names the environment that holds it, its icon and name, while two or more environments run a checked project. |
| Open in VS Code | Offered only on a page opened on the computer of the environment that holds the work item, since it opens there. |
| Settings | Each project's General page, on this computer's page only: its key, name, tile, auto-start and managing environment, with Not paired and the code that pairs them while this environment is not paired with it; This environment › General shows this environment's ID and address. Create writes `managedBy` naming this environment. New project also offers Join for each project another environment the page reaches runs that this machine does not: it copies the key and name and writes `managedBy` naming the managing environment, by its ID and the address the page reaches it at, so the machine never manages the project by default. Join on a managing environment this one is not paired with first asks for its code in the row, and Pair and join does both. Join copies no source, so the joined project's page asks for its sources by hand, with the same names and kinds, while it has none. Settings › Devices lists the paired environments, and Pair an environment… pairs either way. Settings stay local to an environment, and while the page reaches two or more, Settings' title names the one it edits ("Settings · laptop"). |

The conversation, artifact, Changes, Files, History and Console tabs do not change: each talks to the environment that holds the work item.

## Requirements this changes

- **One session in a turn per ticket is withdrawn** (operator decision 2026-12-02). A ticket may have more than one session in a turn, so no environment needs to know what another runs for a ticket. Today the scheduler holds a queued work item while another session of its ticket is in a turn, and its row shows that session as a wait reason (`queueWaits` in [starts.ts](../packages/domain/src/transitions/starts.ts)); it drops that rule and that wait reason. The rule's reason was that a ticket's work items share one worktree: two sessions in different environments work in different checkouts, and two in one environment's worktree are the operator's to keep apart. The wait on the queued work item's own earlier session stays (operator decision 2026-12-12): both sessions are in one environment and one worktree, which can always see both.
- **Moving a row within Ready for review is withdrawn** (operator decision 2026-12-02), because an order the operator sets would be kept per environment, and two environments' orders cannot be merged. This is already built: the group is ordered by when each work item became ready, and History still shows the moves an earlier server recorded.
- [product.md](product.md)'s opening, Scope and Non-goals change as this document's first paragraph says, and its Terms gain the terms above.

## What stays as it is

The domain's transitions, harnesses and their session modes, the terminal host with its pseudo-terminals and pipe programs, the source and code host interfaces, the conversation service and the store need no change in kind. Each environment remains a complete Volant Code.

## Known gaps

- **Triage in a new environment does not know what was already handled.** Triage acts only on activity newer than the ticket's earlier work item. A returning ticket started in an environment other than the one that worked it before is triaged there without the earlier work item's time and playbook, so old activity can read as new. Starting it where it was last worked, the default, avoids this.
- **A claim a session reports is not passed on.** When a session in an environment that does not manage the project claims another ticket's assignment, the managing environment does not learn it.
- **A ticket two sources list** is owned by the source that first stored it, in each environment separately. A start whose source the chosen environment does not hold the ticket under is refused.
- **The browser extension asks one server,** so its status pills and hidden snoozed cards on GitHub boards reflect that environment alone, and Open in the extension opens that environment's page.
- **No retry elsewhere.** A work item whose environment is off waits for it.

## Loading another environment's content

Decided (operator decision 2026-12-11): the page stays in place and loads each environment's content directly from that environment, as [The page and its environments](#the-page-and-its-environments) says. A spike (2026-12-11) measured how in Chromium, Firefox and WebKit:

- **Every tailnet machine name is same-site with every other,** because `ts.net` is on the Public Suffix List. A page served from a tailnet name therefore sends each environment's own `HttpOnly; SameSite=Strict` cookie with its requests, its live update stream, its pictures, artifact frames and downloads, once the environment answers CORS for the page's origin and the page's content security policy lists the environment. No token is readable by the page's script.
- **The local page, `http://127.0.0.1:<port>`, is cross-site** with every tailnet environment, so no environment's cookie reaches it. On this computer the multi-environment page opens at its tailnet name instead (operator decision 2026-12-12), and a serve request from this computer's own tailnet address still counts as local.
- **Two environments on one computer** differ only by port, and cookies ignore ports, so they would sign each other out; that case is out of scope (operator decision 2026-12-12).
- **Tailscale names the calling machine.** Serve replaces any client-sent `X-Forwarded-For` and `Tailscale-User-*` header, so `tailscale whois` on `X-Forwarded-For` names the requesting machine, its owner or its tags, and cannot be spoofed through serve. A tagged machine sends no login and is refused (operator decision 2026-12-13).

## Later: delegation

The managing environment may later hand work to other environments without the operator choosing, which also ends the held automatic start. It fits the link as a second record and keeps its direction: the managing environment records that a ticket is for an environment, and that environment reads the records addressed to it and starts them as it starts a ticket the operator sent. That adds a rule that chooses the environment, and what the managing environment must know of the other's capacity. None of it is designed here.

## Alternatives not taken

| Alternative | Why not |
|---|---|
| Every environment a full peer with signed, replicated logs and a movable coordinator role (the `environments` branch, where an environment is such a peer) | It keeps work running through the loss of any environment, which these goals do not ask for, at the cost of replication, forks, key management and relays. |
| One central store for a project's tickets, work items and statuses, with environments running sessions against it | It removes the notice and the merged list, but no environment works while the store is unreachable, and one store per Volant Code folder cannot be shared over a network. |
| The page carries facts between servers | It works only while a page is open, and each added duty makes the page a coordinator. |
| A channel on which one server instructs another | Each new need becomes a new command. Records an environment writes or reads keep every decision in the environment that acts on it. |
| A notice that names only the ticket and hides the managing environment's work item | A late notice would hide a later assignment's work, and one arriving after an automatic start would hide a running session. |
| Reading the one ticket by its URL to start it elsewhere | That read gives no assigned state and no blockers. |
| An environment that does not manage a project runs the ordinary poll and keeps only its own tickets | Every environment would read the whole board at each interval on the operator's one source sign-in, and each thing a poll does, from arrivals to the pool, would need its own filter. |
| A marker on the ticket in its source | Volant Code never writes to sources, and each source would need its own marker. |
| The managing state kept in each environment's store | Nothing then prevents two managing environments or none, and no environment knows where the managing one is. |
| A master that holds the list of environments a device uses and signs devices in for them | The device must hold a sign-in per environment anyway, so a second list could only disagree with it. The page's own environment lists only the environments it is paired with, and each environment still gives the device its own sign-in ([Auto pairing](#auto-pairing)). |
| A master that merges the list or relays requests | The page already reaches every environment directly; merging on a server adds traffic and trust between servers for one view. |
| Every environment polls every source for new work | Each ticket is triaged once per environment, and its not-started copies and their snoozes and comments diverge. |

## Build order

1. Projects within one server, with `managedBy` naming the one environment by its environment ID.
2. The page's connection and client take an environment, with one environment.
3. Cross-origin sign-in and loading, adding environments on a device, and the version check.
4. The merged list, alerts across environments and the dialogs' environment switchers.
5. Pairing between environments and the notice.
6. The ticket lookup, starting a ticket in another environment, and the held automatic start.
