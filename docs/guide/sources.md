# Sources

A source is where your tickets come from: a GitHub project board, Zoho Desk, or another tracker through a [plugin](installing-plugins.md). Volant checks each source every few minutes, and creates a work item for each ticket that is yours.

Volant only reads your tickets. It never changes a status, comment, label or assignee. When a ticket needs such a change, a session makes the change with one of your skills.

New to this? [Connect your process](getting-started.md#let-an-agent-connect-your-process) has an agent set up a source and its playbooks together, and [Connect GitHub](connect-github.md) shows how to set up a source by hand. For a tracker that no plugin reads, [an agent can build a plugin](installing-plugins.md#have-an-agent-build-a-plugin).

## Add a GitHub source

A GitHub source reads the issues of one GitHub Projects board. You need the GitHub CLI (`gh`), signed in, and the repository added under Settings › Repositories as `owner/name`.

1. In Settings, select the project, then **New GitHub source** under **Sources**. If that entry is missing, select **New source** instead, type another **Name**, select **GitHub** under **Kind** and press **Create**.
2. Fill in the **Repository**, your GitHub **Logins**, and the board's **Project owner** and **Project number**. Both are in the board's address, such as `github.com/orgs/my-org/projects/1`.
3. Under **Assigned statuses**, list the board statuses that mean an issue is ready for you, such as Todo.
4. Select the **Triage playbook**. To limit which playbooks triage can choose, set a **Namespace**.
5. Press **Save**, then turn the source on with its icon above the list.

### Which issues become work items

An issue has to be:

- on the board, and open, unless you turn on **Include closed issues**;
- in one of the **Assigned statuses**. If you list no statuses, an issue can have any status or no status;
- assigned to one of your **Logins**.

To include issues that are unassigned or assigned to other people, turn off **Require assignee**.

Volant creates no work item for an issue while another open work item already covers the issue. This happens when a session reports that its work is for the issue, such as an issue that the session created for its fix. An issue that already has a session keeps its work item. When the other work item is done or deleted, the next check adds the issue if it still meets these conditions.

### Other settings

| Field | settings.json key | What it does |
|---|---|---|
| Labels | `labels` | Short names for the board's other repositories, such as `docs`. Volant lists issues from these repositories, but starts work on an issue only when you press **Start**. |
| Wait for blockers | `waitForBlockers` | Volant does not start work on an issue until the issues that block the issue are closed. Off by default. |
| Include closed issues | `includeClosed` | A closed issue in an assigned status is also included. Off by default. |
| Status field | `project.statusField` | The board's status field. The default is `Status`. |
| Worktree setup prompt | `setupPrompt` | How a session makes a worktree for an issue that has none. |
| Ignored folders to show | `explorerFolders` | Folders that git ignores but the **Files** tab should list. |
| Poll every | `pollIntervalSeconds` | Seconds between checks. The default is 300, and the minimum is 10. |

Under **Advanced**:

| Field | settings.json key | What it does |
|---|---|---|
| Kind | `kind` | The kind of source. The default is the source's name. |
| Branch pattern | `branchPattern` | How to find the issue number in a branch name, as a regular expression. The default, `^(\d+)-`, finds 12 in `12-fix-login`. |
| Roles file | `rolesFile` | A JSON file that tells triage who the commenters are, such as `{"login": {"roles": ["tester"]}}`. |
| gh path | `ghPath` | Where the `gh` program is, if it is not on your PATH. |
| Page limit | `maxPages` | The maximum number of pages that a check reads, with up to 100 issues on each page. If the search for the board's issues finds more pages, the check fails. The default is 5. |

### In settings.json

Each source is an entry under `sources` in `~/.volant/settings.json`. `projectKey` is the Volant project, and `project` is the GitHub board.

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

A Zoho Desk source reads open tickets. A custom field sets which tickets are included: a ticket is included when the **Scope field** of the ticket has the **Scope value**.

1. In Settings › Plugins, turn on **Zoho Desk**.
2. Select the project, then **New Zoho Desk source** under **Sources**. If that entry is missing, select **New source** instead, type another **Name**, select **Zoho Desk** under **Kind** and press **Create**.
3. Fill in the fields below, and the **Repository**, **Namespace** and **Triage playbook**.
4. Press **Save**, then turn the source on with its icon above the list.

| Field | settings.json key | What it is |
|---|---|---|
| Organization ID, Agent ID | `orgId`, `agentId` | Your organization's ID and your own ID in Zoho Desk. Tickets assigned to you in Zoho Desk are yours. |
| Token command | `tokenCommand` | A command that prints a Desk access token. Volant runs the command in Bash, which is Git Bash on Windows, and does not save the token. |
| Scope field, Scope value | `scopeField`, `scopeValue` | The custom field, such as `cf_tier`, and the value it must have. |
| Pool teams | `poolTeams` | The pool shows tickets that are unassigned, or assigned to members of these teams. |

Under **Advanced**:

| Field | settings.json key | What it does |
|---|---|---|
| Automation agent IDs | `automationAgentIds` | Agents that are not people. A ticket assigned to one of these agents counts as unclaimed. |
| Context fields | `contextFields` | Custom fields that triage reads. The default is the scope field. |
| History fields | `historyFields` | Fields whose changes triage reads. The default is Status, Case Owner and Team. |
| Scope history field | `scopeHistoryField` | What ticket history calls the scope field. |
| API base | `apiBase` | The default is `https://desk.zoho.com/api/v1`. |
| Page limit | `maxPages` | The maximum number of pages that a check reads. The default is 20. |

### Start work from the pool

The pool lists the open tickets in scope that you can take: tickets that are unassigned, and tickets assigned to a member of one of your **Pool teams** or to an automation agent. The triage model has already chosen a playbook for each ticket. Select a ticket to read or edit its prompt and to change its playbook, agent or model. Selecting a ticket does not claim it. To claim the ticket and start work, press **Start**. Volant then opens the new work item.

## Turn a source on and off

Each kind of source has an icon above the list, gray while it is off. Press the icon to turn the source on or off, or to choose among several sources of that kind. In a narrow window, the icon is under **More actions** (⋯). A new source is off until you turn the source on.

When a project runs on [several computers](several-computers.md), the icon turns checking for new tickets on and off on the managing computer. The other computers have no icon for the source, because they use the source only for tickets that you start work on from those computers.

To check for tickets now, open **More actions** (⋯) above the list and select **Check sources now**.

## When a check fails

Your work items do not change. If a check fails twice in a row, the bell shows the reason and a **Check again** button. If a setting is missing or wrong, the bell and Settings show which setting.
