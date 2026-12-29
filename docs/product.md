# Volant Code

Volant Code is a control plane for one developer's coding agents. Its server runs on each of the operator's machines, an environment, and its web UI, opened on any paired device, reaches every environment the device added. It ingests tickets assigned to the operator (and unclaimed tickets from configured pools), triages each into a playbook, launches and observes background sessions in the harness CLIs, and presents all work on one web UI.

This document holds the product's purpose, limits, principles and terms. It is not a specification and lists no features: it changes only when the product's direction does. What a feature does is in the code and its tests, and how to use it is in the [guide](guide/README.md).

## Scope

- **One developer, local-first.** Volant Code runs on the operator's machines (Windows, Linux or macOS), each an environment with its own local state, and no accounts, team views or hosted service. Paired devices, and one environment's page reaching another, stay within the operator's tailnet.
- **Read-only toward sources and git.** Volant Code reads ticket sources and inspects git worktrees, but never writes to sources or changes git state. Only the skills that sessions run make external or repository changes. The one exception is the detached worktree a session asks for when it starts a child session.
- **Control plane, not harness.** The harness CLIs run the agents. Volant Code starts and observes the sessions it creates, and never discovers or adopts sessions started elsewhere.
- **Worktrees tracked, not managed.** Skills create worktrees and the operator removes them; Volant Code links and reads them.

## Goals

- Turn each assignment into running work: automatically when the operator trusts the playbook, and with one click when they do not.
- Show at a glance which work needs the operator: ready for review or approval, waiting on a question, blocked, or failed.
- Keep sources, playbooks and agent harnesses pluggable, so adding one does not change the core.
- Let skills and harness CLIs do the work while Volant Code schedules, observes and surfaces results.

## Non-goals

- Writing to ticket sources (status moves, comments, assignments, labels or claims) or changing git state (commits, branches, fetches, or worktree creation and removal), but for a child session's worktree.
- Multi-user operation, team boards, accounts, a shared store or cloud execution. Environments exchange only what [multi-environment.md](multi-environment.md) lists.
- Making permission decisions or choosing answers to a session's questions for the operator.
- Inferring state it did not observe (such as stuck-session heuristics) or silently retrying failed work.
- Reproducing a source's full ticket UI; Volant Code links out or embeds it alongside the conversation.
- Built-in playbooks or workflows; the operator supplies their own.
- Spoken output, or speech recognition in Volant Code itself: a plugin turns speech into words. The only sound is the alert sound.
- Heavy machinery for rare edge cases; show the failure clearly and let the operator resume, retry, mark done or fix configuration.

## Design rules

### How work runs

- **Skills and CLIs do the work.** When a capability requires writing to a source or repository, a session runs a skill rather than Volant Code writing directly.
- **Work item first, sessions second.** The operator manages work items; sessions are how work runs.
- **The operator decides.** Volant Code passes the operator's chosen permission mode, rules and answers to the harness, and shows every request that still needs a decision. The operator can set a default permission mode per harness, choose one at a start and change it in a running session, in every harness.
- **Least authority.** Unattended sessions get the least permission level under which they can finish.
- **Start local work automatically; ask before external writes.** Volant Code can automatically start work whose playbook only reads, drafts or commits locally. When a playbook pushes, posts, assigns or acts on unclear requests, Volant Code waits for the operator to press Start, or the session stops at an approval gate. The operator can turn off every automatic start in an environment at once.
- **Never cut off work.** Stop a session only when the operator asks or when the idle timeout allows, never for hitting a usage or rate limit.
- **Observed state only.** Show what sources, harnesses and session reports actually state. A failed or incomplete source poll changes nothing.
- **Visible failure, no silent retries.** Every failure appears on its work item with its cause.
- **The operator's settings, not the CLI's.** Volant Code names the model and effort of every session it starts. It never falls back to a CLI's own default, which changes whenever a terminal session switches models.

### How it looks and behaves

- **Simple first.** Prefer the simplest behavior that keeps common work correct. A rare case gets a clear failure, not extra code.
- **Do the expected action.** When the operator chooses something, the interface does it. A choice that cannot apply as it stands asks once, saying what will happen, then does it; it never refuses and sends the operator elsewhere.
- **Show only what is needed.** Defaults and current values show plainly, rare options stay one step away, and explanations sit behind a tooltip. Text stays only where the operator must act on it. Anything opened, revealed or switched on has a visible way back.
- **Answer every press at once.** A choice is named and selected before its content has loaded, and an action shows that it is running and how it ended.
- **Lasting answers over transient ones.** Offer answers that cut repeat prompts, such as a permission rule the agent keeps, over ones that will be asked again. The aim is fewer touches of the control plane.
- **A bar navigates; one menu holds the rest.** A toolbar is one row at every width and holds what is shown and how to move through it. Settings and rare actions go into one menu at its end. Choosing an option in a menu leaves it open; an action closes it.
- **Quiet buttons; color marks the few that matter.** A button is a gray outline unless it is the main action of its place, destroys or stops something, or starts something new. [shell.css](../packages/web/src/shell/shell.css) says which class each case takes.
- **Say it in one place.** The bell lists what the operator should fix, the toast says what passes, and an error beside the control it concerns stays there.
- **Show each fact once, with one word and one icon per concept.** Do not repeat group information on rows or an icon's meaning in text. A tooltip holds what its element does not show. Touch shows no tooltip, so the reason for a failure or a refusal is also text. Use sentence case and no contractions.
- **One page, any device.** Desktop, tablet and phone show the same work and can do the same things with it. Only what concerns a computer itself, such as its paths, plugins and paired devices, stays on that computer's page.

## Terms

The words used across the product. A term that one feature uses is defined in its code.

| Term | Meaning |
|---|---|
| Project | A group of sources, repositories, playbooks and schedules whose work shows together. |
| Environment | One install of Volant Code: its server, its Volant Code folder and its ID. |
| Managing environment | The environment that polls a project's sources, runs its schedules, and triages and starts its work by itself. Another environment that runs the project starts only what the operator starts there. |
| Source | Where tickets come from, such as GitHub, a plugin or a schedule. |
| Ticket | Volant Code's local record of a source item. |
| Pool | Unclaimed tickets in a source that are triaged in advance for the operator to pick. |
| Work item | One pass of work on a ticket; the unit Volant Code schedules and displays. |
| Playbook | A named prompt template and execution rules, such as its harness, auto-start and worktree requirement. |
| Triage | A one-shot classification of a ticket that selects a playbook. |
| Session | One agent conversation for a work item. |
| Child session | A session that another session of the work item, its parent, started to do part of its work. It is never the work item's current session. |
| Subagent | An agent a harness runs inside a session. Volant Code shows it read-only. |
| Harness | The CLI that runs a session's agent loop and that Volant Code starts and observes, such as Claude Code or Codex. |
| Model provider | The company that made a model, such as Anthropic or OpenAI. Always two words; "provider" alone is not used. |
| Model | One model as its provider names it, whichever harness runs it. |
| Permission mode | How freely a session acts without asking. Every harness offers the same ones. |
| Report | A structured signal a session sends Volant Code, such as progress, a link, a worktree, a review request or completion. |
| State | A session's one-line headline of where its work stands. |
| Artifact | A file a session announces to view beside the conversation. |
| Web UI | The only interface for work. The tray icon controls this computer's services and opens the page. |
