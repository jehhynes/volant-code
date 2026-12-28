# Sources

A source is where your tickets come from: a GitHub project board, Zoho Desk, or another tracker through a [plugin](installing-plugins.md). Volant Code checks it every few minutes, and each ticket that is yours becomes a work item.

Volant Code only reads your tickets. It never changes a status, comment, label or assignee; when work needs that, a session does it with a skill of yours.

New to this? [Connect your process](getting-started.md#let-an-agent-connect-your-process) has an agent set up a source and its playbooks together, and [Connect GitHub](connect-github.md) shows how to do it by hand. For a tracker that no plugin reads, [an agent can build one](installing-plugins.md#have-an-agent-build-one).

## Add a GitHub source

A GitHub source reads the issues of one GitHub Projects board. You need the GitHub CLI (`gh`), signed in, and the repository added under Settings › Repositories as `owner/name`.

1. In Settings, choose the project, then **New GitHub source** under Sources.
2. Fill in the **Repository**, your GitHub **Logins**, and the board's **Project owner** and **Project number**. Both are in the board's address, such as `github.com/orgs/my-org/projects/1`.
3. Under **Assigned statuses**, list the board statuses that mean an issue is ready for you, such as Todo.
4. Choose the **Triage playbook**. To limit which playbooks triage can choose, set a **Namespace**.
5. Select **Save**, then turn the source on with its icon above the list.

### Which issues become work items

An issue has to be:

- on the board, and open, unless you turn on **Include closed issues**;
- in one of the **Assigned statuses**. If you list none, any status will do, and so will no status;
- assigned to one of your **Logins**.

To take issues whoever they are assigned to, or nobody, turn off **Require assignee**.

An issue gets no work item of its own while another open work item's session reports that its work is for that issue, such as an issue the session created for its fix. An issue that already has a session keeps its work item. When the other work item is done or deleted, the next check adds the issue if it still meets these conditions.

### Other settings

| Field | settings.json key | What it does |
|---|---|---|
| Labels | `labels` | Short names for the board's other repositories, such as `docs`. Their issues are listed, but wait for you to press Start. |
| Wait for blockers | `waitForBlockers` | An issue does not start until the issues that block it are closed. Off by default. |
| Include closed issues | `includeClosed` | A closed issue in an assigned status counts too. Off by default. |
| Status field | `project.statusField` | The board's status field. The default is `Status`. |
| Worktree setup prompt | `setupPrompt` | How a session makes a worktree for an issue that has none. |
| Ignored folders to show | `explorerFolders` | Folders that git ignores but the Files tab should list. |
| Poll every | `pollIntervalSeconds` | Seconds between checks. The default is 300, and the least is 10. |

Under Advanced:

| Field | settings.json key | What it does |
|---|---|---|
| Kind | `kind` | The kind of source. The default is the source's name. |
| Branch pattern | `branchPattern` | How to find the issue number in a branch name, as a regular expression. The default, `^(\d+)-`, finds 12 in `12-fix-login`. |
| Roles file | `rolesFile` | A JSON file that tells triage who the commenters are, such as `{"login": {"roles": ["tester"]}}`. |
| gh path | `ghPath` | Where the `gh` program is, if it is not on your PATH. |
| Page limit | `maxPages` | The most pages of 100 issues to read. A larger board fails the check. The default is 5. |

### In settings.json

Each source is an entry under `sources` in `~/.volant/settings.json`. `projectKey` is the Volant Code project, and `project` is the GitHub board.

```json
{
  "sources": {
    "github": {
      "projectKey": "my-app",
      "repo": "my-org/my-app",
      "labels": { "my-org/my-docs": "docs" },
      "logins": ["my-login"],
      "requireAssignee": true,
      "waitForBlockers": false,
      "includeClosed": false,
      "project": { "owner": "my-org", "number": 1, "statusField": "Status" },
      "assignedStatuses": ["Todo", "In Progress"],
      "namespace": "dev",
      "triagePlaybook": "triage:github",
      "setupPrompt": "Create a git worktree for issue #{{ticket.number}} on a new branch named {{ticket.number}}-<short-title>, then report it to Volant Code.",
      "pollIntervalSeconds": 300
    }
  }
}
```

## Add a Zoho Desk source

A Zoho Desk source reads open tickets. You choose which ones with a custom field: a ticket counts when its **Scope field** has the **Scope value**.

1. In Settings › Plugins, turn on **Zoho Desk**.
2. Choose the project, then **New Zoho Desk source** under Sources.
3. Fill in the fields below, and the **Repository**, **Namespace** and **Triage playbook**.
4. Select **Save**, then turn the source on with its icon above the list.

| Field | settings.json key | What it is |
|---|---|---|
| Organization ID, Agent ID | `orgId`, `agentId` | Your organization's and your own ID in Zoho Desk. Tickets that you hold are yours to work. |
| Token command | `tokenCommand` | A command that prints a Desk access token. The token is not saved. |
| Scope field, Scope value | `scopeField`, `scopeValue` | The custom field, such as `cf_tier`, and the value it must have. |
| Pool teams | `poolTeams` | Tickets that nobody holds, or that members of these teams hold, are offered to you in the pool. |

Under Advanced:

| Field | settings.json key | What it does |
|---|---|---|
| Automation agent IDs | `automationAgentIds` | Agents that are not people. A ticket they hold counts as unclaimed. |
| Context fields | `contextFields` | Custom fields that triage reads. The default is the scope field. |
| History fields | `historyFields` | Fields whose changes triage reads. The default is Status, Case Owner and Team. |
| Scope history field | `scopeHistoryField` | What ticket history calls the scope field. |
| API base | `apiBase` | The default is `https://desk.zoho.com/api/v1`. |
| Page limit | `maxPages` | The most pages to read. The default is 20. |

### Pick from the pool

The pool lists tickets that nobody has claimed. Triage has already chosen a playbook for each. Select a ticket to read or edit its prompt and to change its playbook, agent or model. Selecting a ticket does not claim it. Press **Start** to take the ticket.

## Turn a source on and off

Each kind of source has an icon above the list, gray while it is off. Press it to turn the source on or off, or to choose among several of that kind. In a narrow window it is under **More actions** (⋯). A new source starts off.

When a project runs on [several computers](several-computers.md), the icon turns checking for new tickets on and off on the managing computer. The other computers need no switch: they use a source only for tickets you start work on there.

To check for tickets now, open **More actions** (⋯) above the list and choose **Check sources now**.

## When a check fails

Your work items stay as they were. If a check fails twice in a row, the bell shows why, with **Check again**. If a setting is missing or wrong, the bell and Settings say which.
