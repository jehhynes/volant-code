# Volant Code

Volant Code is a control plane for one developer's coding agents. Its server runs on the operator's machine, while its web UI can be accessed locally or remotely from paired devices. It ingests tickets assigned to the operator (and unclaimed tickets from configured pools), triages each into a playbook, launches and observes background sessions in the provider CLIs (the agent harnesses), and presents all work on one web UI.

## Scope

- **One developer, local-first.** Volant Code runs on the operator's machine (Windows or Linux) with local state and no accounts, team views, or hosted service. Paired devices may reach the page over the operator's tailnet.
- **Read-only toward sources and git.** Volant Code reads ticket sources and inspects git worktrees, but never writes to sources or changes git state. Only the skills that sessions run make external or repository changes.
- **Control plane, not harness.** The provider CLIs (`claude`, `codex`) are the agent harnesses. Volant Code is the control plane that starts and observes sessions it creates, and never discovers or adopts sessions started elsewhere.
- **Worktrees tracked, not managed.** Skills create worktrees and the operator removes them; Volant Code only links and reads them.

## Goals

- Turn each assignment into running work: automatically when the operator trusts the playbook, and with one click when they do not.
- Show at a glance which work needs the operator: ready for review or approval, waiting on a question, blocked, or failed.
- Keep sources, playbooks, and agent providers pluggable so adding one does not change the core.
- Let skills and provider CLIs do the work while Volant Code schedules, observes, and surfaces results.

## Non-goals

- Writing to ticket sources (status moves, comments, assignments, labels, or claims) or changing git state (commits, branches, fetches, or worktree creation/removal).
- Multi-user operation, team boards, accounts, shared state, or cloud/remote execution.
- Answering a session's permission prompts or questions on the operator's behalf.
- Inferring state it did not observe (such as stuck-session heuristics) or silently retrying failed work.
- Reproducing a source's full ticket UI; Volant Code links out or embeds it alongside the conversation.
- Built-in playbooks or workflows; the operator supplies their own.
- Spoken output or local speech recognition. Dictation uses the browser's speech recognition; on iPhone and iPad it keeps the microphone open from the first dictation until 5 minutes without one or until the app is hidden, because WebKit hears only the first dictation after the app opens unless a microphone stream stays open; the only sound is the alert sound.
- Heavy machinery for rare edge cases; show the failure clearly and let the operator resume, retry, mark done, or fix configuration.

## Design rules

- **Skills and CLIs do the work; Volant Code is the control plane.** The provider CLI is the harness and skills drive the work. When a capability requires writing to a source or repository, a session runs a skill rather than Volant Code writing directly.
- **Least authority.** Unattended sessions get the least permission level under which they can finish.
- **Auto-start local work, wait for external writes.** Playbooks that only read, draft, or commit locally can auto-start. Playbooks that push, post, assign, or act on unclear requests wait for operator Start or stop at an approval gate. The list header's auto-start switch (`sessions.autoStart`) turns all automatic starts off at once; it holds no work the operator starts.
- **Work item first, sessions second.** The operator manages work items; sessions are how work runs.
- **Observed state only.** Show what sources, providers, and session reports actually state. A failed or incomplete source poll changes nothing.
- **Visible failure, no silent retries.** Every failure appears on its work item with its cause.
- **Never cut off work.** Stop a session only when the operator asks or when the idle timeout allows. Never kill a session for hitting a usage or rate limit.
- **Simple first.** Prefer the simplest behavior that keeps common work correct.
- **Show each fact once, with one word per concept.** Avoid repeating group info on rows or icon meaning in text. Use consistent terms across the product (sentence case, no contractions).

## Terms

| Term | Meaning |
|---|---|
| Source | A ticket provider: GitHub, Zoho Desk, external source plugins, ad-hoc prompts, or schedules. |
| Ticket | Volant Code's local record of a source item. |
| Assigned state | A source-defined condition meaning the ticket is the operator's to work. |
| Work item | One pass of work on a ticket; the unit Volant Code schedules and displays. |
| Pool | Unclaimed tickets in a source that are triaged in advance for the operator to pick. |
| Playbook | A named prompt template and execution rules (provider, auto-start, worktree requirement, allowed reports). |
| Triage | A one-shot classification of a ticket that selects a playbook. |
| Session | One agent conversation for a work item. |
| Report | A structured signal a session sends Volant Code (progress, links, worktrees, questions, approval requests, or completion). |
| State | A session's reported status summary describing what it is doing. |
| Web UI | The responsive interface — Volant Code's only primary UI. |
| Artifact | A file a session publishes to view beside the conversation (plans, reviews, HTML mockups, media). |

## How it works

- **Sources and pools:** Enabled sources poll on an interval. Tickets entering the assigned state create work items; pool tickets are triaged and wait to be picked. Ad-hoc prompts and calendar schedules create work items without an external ticket.
- **Triage and playbooks:** A one-shot classifier reads the ticket context and chooses a playbook. Playbooks either auto-start or wait in Not started, subject to concurrency limits and open blockers. While the auto-start switch is off, work from triage or a schedule waits in Not started with that reason; work already queued stays queued.
- **Sessions and providers:** Each playbook picks an agent provider and model. If a playbook requires a worktree and none is linked, a worktree setup session runs first. Sessions report progress, artifacts, links, questions, and approval requests back to Volant Code. An approval's draft, the text Approve publishes, is an artifact of the work item, in its artifact folder or a file elsewhere that the approval lists as one, and the row's Open report opens it in its artifact tab. A work item shows one current session, which drives its status, group, approvals and concurrency slot; its earlier sessions stay in the header's menu. A reply in an earlier task session makes it the current session and resumes it, beside the replaced session if that one is still in its turn, which is never stopped and is released when its turn ends; the earlier session's note warns what the reply does before it is sent. Viewing an earlier session changes nothing, setup sessions and sessions that cannot resume stay read-only, and no reply is taken while the work item is triaging, queued or setting up a worktree. A replaced session still in its turn is stopped from its own note, and while it waits on a prompt the work item shows in Blocked on you, and its questions mark opens it.
- **Worktrees:** A work item keeps a list of worktrees: each `worktree` report adds one, or moves one it already lists to the top, and a branch name a source poll finds links one. The session's own folder is always listed, last, unless it is one of them. A later task session of a playbook that requires a worktree starts in the newest listed worktree whose folder exists. A worktree whose folder is gone drops out of the list and comes back if the folder does; nothing is deleted. With two or more, the Changes tree starts with a REPOSITORIES section, newest report first, each row with its branch, its uncommitted files as a badge, `session` for the session's folder, and an amber dot while it has changes the operator has not seen; a worktree chip in the Changes bar (while the tree is not pinned) and the Files bar chooses among them too. Changes and Files show the same worktree: the newest, until the operator picks one, which every device then shows until another is picked. A choice shows in REPOSITORIES at once; the tabs keep showing the worktree before, dimmed, until the chosen one has been read, then show it in one change. Viewed ticks are kept per worktree.
- **Customize and pins:** Customize… gives a work item a name, an icon and a tile colour, and pins it; nothing is written to the source. The name shows in place of the ticket's title on every device, with the ticket's title in its tooltip, and polls keep updating the ticket's title without changing it. The icon, from the Lucide set, shows on a coloured tile before the title in the row and the header. Up to five pinned work items show in a Pinned group at the top of the list on every layout, and on the icon strip in the order pinned while the list is not beside the page (unpinned, or under the maximized column), each with an amber dot, never a count, while it needs the operator (while it is Blocked on you or has a question waiting in any group), and its tooltip says which; no other badge. A pinned work item's row shows only in the Pinned group, where a search that matches it shows it too, with the same dot while it is Blocked on you with no question waiting (the question mark says the rest); its status group's count and the strip's group badge leave it out. A pinned work item stays listed once done, until it is unpinned or deleted, and unpinning returns its row to its status group. Reset clears the name, icon and colour and keeps the pin.
- **Rows:** Line 1 is the source's logo, the title, the question mark and the time; line 3 the mark and what the work is doing. Line 2 names the repository with the `repo` icon, by its name alone, or `owner/name` where two repositories Volant Code knows share the name; an ad-hoc work item's repository is the listed repository whose folder holds its folder, else its folder's name. Then, while Show item numbers is on, the ticket's reference in its source, such as `#18941`, which opens it (while it is off, line 1's logo opens the ticket); then the linked pull requests and issues; and at its end the playbook in italic, once triage chose it or a run names it, while what stands in for one (`ad-hoc`, `session`, `registered`, a running triage) shows only in Go to Work Item and History, then the comment mark and Returned. When the line is short, the repository gives way first, then the playbook; the reference never does. A row with none of these has no line 2.
- **One page, any device:** The web UI groups work items by what needs attention (Ready for review, Blocked on you, In progress, Not started, Snoozed, Done), marks a work item with questions waiting on the operator with a "?" on amber after its title, never a count, which opens it at its questions, and shows the conversation, question cards, artifacts, git changes, files, history, and live console side by side. Outside the phone's layout, the left icon strip always shows a button for each status group but Done, with its count; it scrolls the list to its group, opening the group if collapsed, while the list is pinned beside the page, and opens the list as a drawer at its group while the list is unpinned or under the maximized column. It adapts for desktop, tablet, and phone, and supports browser dictation and optional Open in VS Code. In the installed app's window, Ctrl+W (Cmd+W on macOS) closes the selected tab when it has a close mark (a link, an artifact, a file or History) and never closes the window, except while the focus is in framed content (an HTML, SVG or PDF artifact or file, or a link tab's website), whose keys the page cannot read; in a browser tab the browser keeps Ctrl+W.
- **Worktree browser:** The icon strip's Worktrees button, and on a phone the bottom bar's fourth button, lists every worktree of the repositories in Settings › Repositories, grouped by repository with its main worktree first, each with its branch or detached HEAD, the work item that used it last and its uncommitted files. A worktree shows its Changes and Files read-only, with no Viewed ticks; Go to this work item opens that work item on that worktree as its pick, and Open in VS Code shows on this computer only. Paired devices can browse too, limited to those repositories' worktrees. The address names the browser and the worktree shown, so a reload shows them again while that worktree is listed; on a phone the browser's back steps out of the worktree, then closes the browser. The browser starts no work.
- **Browser extension:** An optional extension marks GitHub project boards with Volant Code status, hides snoozed cards, and, while Embedded browser tabs (`web.iframeBrowser`) is on and Volant Code is opened through the extension's host, as from its app shortcut, hosts embedded link tabs alongside conversations and opens in a Volant Code tab group the links they do not show. While it is off, and on a page outside the host (a browser tab, the installed app, a phone) whatever the setting, the page shows no Browser tab, opens no link unasked, and a clicked link opens in an ordinary browser tab, or the default browser from the installed app on this computer; while it is on, Settings says there that it applies only through the extension, and where the extension answers, the list's More actions offers Open in the extension, which opens Volant Code in the extension's host, or brings the open one to the front, and shows the extension's refusal in the toast.
