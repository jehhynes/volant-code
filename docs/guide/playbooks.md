# Playbooks

A playbook tells an agent how to do one kind of work, such as fixing a bug or reviewing a pull request. It holds the prompt, the agent and model to use, and how much the agent may do alone.

Volant Code comes with none, because the process is yours. For a first set made from the skills you already use, see [Connect your process](getting-started.md#let-an-agent-connect-your-process). To write them by hand, see [Connect GitHub](connect-github.md).

## Add a playbook

A playbook's name has two parts, such as `dev:fix-bug`. The first is its namespace, which groups playbooks for one kind of ticket. Use lowercase letters, digits and hyphens.

1. In Settings, choose the project, then **New playbook** under Playbooks.
2. Fill in the namespace and the **Name**.
3. In **Description**, say in one line when to use it. Triage chooses by this line.
4. In **Prompt**, write what the agent should do. You can start one of your skills, as in `/fix-bug {{ticket.ref}}`.
5. Select **Create**, then **Save**.

## What the prompt can include

Volant Code fills these in when the session starts:

| Placeholder | Becomes |
|---|---|
| `{{ticket.title}}`, `{{ticket.url}}` | The ticket's title and address |
| `{{ticket.ref}}`, `{{ticket.number}}` | Its reference, such as `#12`, and its number |
| `{{ticket.context}}` | Its text and comments |
| `{{ticket.repo}}` | Its repository |
| `{{ticket.source}}`, `{{ticket.sourceKey}}` | The source's name, and the ticket's key there |
| `{{session.id}}`, `{{report}}` | The session's ID, and the command that it reports with |

You do not have to explain how to report: Volant Code tells each session.

## Decide how much it does alone

| Field | settings.json key | What it does |
|---|---|---|
| Auto-start | `autoStart` | The work starts by itself. Off, it waits for you to press Start. When the ticket was worked before, the work starts by itself only if something new happened on the ticket. |
| Needs a worktree | `requiresWorktree` | The work item runs in the ticket's git worktree, away from your files. Off, it runs in the folder of the ticket's repository. |
| Session concurrency | `concurrency` | The most sessions of this playbook at once. |
| Permission mode | `permissionMode` | How often the agent asks you: `acceptEdits`, `auto` or `bypassPermissions`. See [Questions and permissions](questions-and-permissions.md#decide-how-often-an-agent-asks). |
| Model and harness | `harness`, `model`, `effort`, `speed` | The agent and model to use. What you leave out comes from Settings › Models and harnesses. |

## Decide how it ends

Under **Reports**, choose what the agent may tell Volant Code. In settings.json, the key is `reports`.

| Report | What happens |
|---|---|
| Review (`review`) | The work item waits for your review. The agent can propose a next step, which **Approve** runs. |
| Done (`done`) | The work item closes. If its ticket is still assigned to you, the work item is blocked instead, and you decide: **Mark done** closes it. |
| Worktree (`worktree`) | The ticket is linked to the worktree the agent reported. |
| Playbook (`playbook`) | The work item changes to another playbook in the namespace. |

With neither Review nor Done, the work item waits for your review whenever the agent stops.

These fields change how a review works. All but the last need Review, and the first needs Done too:

| Field | settings.json key | What it does |
|---|---|---|
| Review before done | `reviewBeforeDone` | The agent cannot close the work item before it has asked for a review. |
| Approve publishes | `approvalSends` | Marks the work item as one where Approve pushes or posts something. It is only a mark: the agent's proposed step decides what happens. |
| Approve in a new session | `approveInNewSession` | Approve runs the next step in a new session, which remembers nothing of this one. |
| Group changes when ready for review | `groupChanges` | Sorts the changes [by purpose](reviewing-work.md#group-a-large-change-by-purpose) before you look. |

## Advanced fields

| Field | settings.json key | What it does |
|---|---|---|
| Kind | `kind` | Task, or Triage for the playbook that [chooses the others](#how-triage-chooses-a-playbook). |
| Rework of | `returnOf` | The earlier playbooks that this one follows up on, such as `dev:review-pr` for `dev:review-pr-followup`. Earlier work on the ticket under them then counts as rework. |
| Page to open | `focus` | The page that the work item's Read first link opens: `ticket` or `pr`. |

## How triage chooses a playbook

When a ticket arrives, a model reads it and picks a playbook by its description. This is triage. It needs a playbook of its own, with instructions for choosing:

1. Add a playbook. Under **Advanced**, set **Kind** to Triage.
2. In **Classifier instructions**, say how to choose, and what to do when it is unclear. Volant Code adds the list of your playbooks at the end, or where you write `{{playbooks}}`.
3. On the [source](sources.md), choose it as the **Triage playbook**.

Turn on **Rate priority** only if your instructions say how to judge urgency and severity.

Settings › Triage sets the model, how many tickets are triaged at once (2 by default) and the time limit (180 seconds by default). Triage runs in Claude Code or Codex, not in Antigravity.

If triage fails, the work item says why, with **Retry**.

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

If you misspell a placeholder here, the work item fails when it starts and says why. Settings catches it when you save.
