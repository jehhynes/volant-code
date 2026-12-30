# Playbooks

A playbook tells an agent how to do one kind of work, such as fixing a bug or reviewing a pull request. A playbook contains the prompt, the agent and model to use, and how much the agent may do alone.

Volant comes with no playbooks, because the process is yours. For a first set made from the skills you already use, see [Connect your process](getting-started.md#let-an-agent-connect-your-process). To write playbooks by hand, see [Connect GitHub](connect-github.md).

## Add a playbook

A playbook's name has two parts, such as `dev:fix-bug`. The first part is the namespace, which groups the playbooks for one kind of ticket. Use lowercase letters, digits and hyphens.

1. In Settings, select the project, then **New playbook** under **Playbooks**.
2. Fill in the **Namespace** and the **Name**.
3. In **Description**, say in one line when to use the playbook. Triage chooses by this line.
4. In **Prompt**, write what the agent should do. You can start one of your skills, as in `/fix-bug {{ticket.ref}}`.
5. Press **Create**, then **Save**.

## What the prompt can include

Volant fills in these placeholders when the session starts:

| Placeholder | Becomes |
|---|---|
| `{{ticket.title}}`, `{{ticket.url}}` | The ticket's title and address |
| `{{ticket.ref}}`, `{{ticket.number}}` | The ticket's reference, such as `#12`, and the ticket's number |
| `{{ticket.context}}` | The ticket's text and comments |
| `{{ticket.repo}}` | The ticket's repository |
| `{{ticket.source}}`, `{{ticket.sourceKey}}` | The source's name, and the ticket's key in that source |
| `{{session.id}}`, `{{report}}` | The session's ID, and the command that the session reports with |

You do not have to explain how to report: Volant tells each session.

## Decide how much the agent does alone

| Field | settings.json key | What it does |
|---|---|---|
| Auto-start | `autoStart` | Volant starts the work automatically, if **Auto-start** is also on for the project and in Settings › Sessions. See [Start work automatically](starting-work.md#start-work-automatically). When off, the work item stays in **Not started** until you press **Start**. If the ticket has an earlier work item, Volant starts the work automatically only when the ticket has newer activity. |
| Needs a worktree | `requiresWorktree` | The session runs in the ticket's git worktree, away from your files. When off, the session runs in the folder of the ticket's repository. |
| Session concurrency | `concurrency` | The number of session slots for this playbook. Volant starts queued work with the playbook only when one of these slots is free. |
| Permission mode | `permissionMode` | How often the agent asks you: `acceptEdits`, `auto` or `bypassPermissions`. See [Questions and permissions](questions-and-permissions.md#decide-how-often-an-agent-asks). |
| Model and harness | `harness`, `model`, `effort`, `speed` | The agent and model to use. Anything you leave out comes from Settings › Models and harnesses. |

## Decide how the work ends

Under **Reports**, select what the agent may tell Volant. In settings.json, the key is `reports`.

| Report | What happens |
|---|---|
| Review (`review`) | Volant lists the work item under **Ready for review**. The agent can propose a next step. When you press **Approve**, Volant sends the step to the agent. |
| Done (`done`) | Volant marks the work item done. If the ticket is still assigned to you, the work item is blocked instead. To close the work item, select **Mark done**. |
| Worktree (`worktree`) | The ticket is linked to the worktree the agent reported. |
| Playbook (`playbook`) | The agent can change the work item to another playbook in the namespace. |

With neither **Review** nor **Done**, Volant lists the work item under **Ready for review** whenever the agent stops.

These fields change how a review works. All but the last need **Review**, and the first needs **Done** too:

| Field | settings.json key | What it does |
|---|---|---|
| Review before done | `reviewBeforeDone` | The agent cannot close the work item before the agent has asked for a review. |
| Show "Approve to send" | `approvalSends` | Marks each review that has a proposed step as **Approve to send**. Turn this on for a playbook whose agents propose to publish the work, such as with a push or a posted reply. The mark does not change what **Approve** does, so check the proposed step before you approve. |
| Approve in a new session | `approveInNewSession` | When you press **Approve**, Volant sends the next step to a new session, which does not have the earlier conversation. When off, Volant sends the step to the session that asked for the review. |
| Group changes when ready for review | `groupChanges` | Sorts the changes [by purpose](reviewing-work.md#group-a-large-change-by-purpose) before you look. |

## Advanced fields

| Field | settings.json key | What it does |
|---|---|---|
| Kind | `kind` | **Task**, or **Triage** for the playbook that [chooses the others](#how-triage-chooses-a-playbook). |
| Rework of | `returnOf` | The playbooks whose work this playbook follows up on, such as `dev:review-pr` for `dev:review-pr-followup`. The ticket's earlier work items with those playbooks then count as rework. |
| Page to open | `focus` | The page that the work item's **Read first** link opens: `ticket` or `pr`. |

## How triage chooses a playbook

For each new ticket, a model reads the ticket and chooses a playbook by the playbook's description. This step is called triage. Triage needs its own playbook, with instructions for choosing:

1. Add a playbook. Under **Advanced**, select **Triage** under **Kind**.
2. In **Classifier instructions**, say how to choose, and what to do when the choice is unclear. Volant adds the list of your playbooks at the end, or where you write `{{playbooks}}`.
3. On the [source](sources.md), select the new playbook as the **Triage playbook**.

Turn on **Rate priority** only if your instructions say how to judge urgency and severity.

Settings › Triage sets the model, how many tickets are triaged at once (2 by default) and the time limit (180 seconds by default). Triage runs in Claude Code or Codex, not in Antigravity.

If triage fails, the work item shows the reason and a **Retry** button.

## Playbooks in settings.json

Playbooks are entries under `playbooks` in `~/.volant/settings.json`, and schedules under `schedules`. `projectKey` is the project.

```json
{
  "playbooks": {
    "ops:cleanup": {
      "projectKey": "my-app",
      "description": "List the worktrees whose branches are merged.",
      "autoStart": true,
      "reports": ["done"],
      "template": "List this repository's worktrees whose branch is merged, with any uncommitted changes in each. Remove nothing."
    },
    "dev:fix-bug": {
      "projectKey": "my-app",
      "description": "Something is broken: reproduce it with a failing test, fix it and commit.",
      "autoStart": true,
      "requiresWorktree": true,
      "concurrency": 2,
      "reports": ["done", "review", "worktree"],
      "approvalSends": true,
      "reviewBeforeDone": true,
      "groupChanges": true,
      "harness": "codex",
      "permissionMode": "auto",
      "template": "/fix-bug {{ticket.ref}}: {{ticket.title}}\n\n{{ticket.context}}"
    }
  },
  "schedules": {
    "cleanup-worktrees": {
      "projectKey": "my-app",
      "playbook": "ops:cleanup",
      "repo": "my-org/my-app",
      "every": "week",
      "day": "mon",
      "at": "09:00"
    }
  }
}
```

If you misspell a placeholder in settings.json, Volant cannot start the work item, and the work item shows the reason. If you edit the playbook in Settings, Settings shows the mistake when you save.
