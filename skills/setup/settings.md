# Settings reference

The keys of settings.json that a setup writes. [settings-example.json](settings-example.json) is a complete example for GitHub issues. `settings check` reports a key that is missing, unknown or wrong.

## Projects and repositories

- `projects.<key>`: `name`. The key is lowercase letters, digits and hyphens. A new install holds one project, `default`; keep its key and set its name, because changing a key is a separate action in Settings.
- `repos[]`: `projectKey`; `name`, which is `owner/name` as the source names the repository; `folder`, the absolute path of its main checkout; and `base`, the branch changes are compared against, when it is not the remote's default.

## Sources

`sources.<name>` holds these keys for every kind, and the kind's own keys beside them:

| Key | Meaning |
|---|---|
| `projectKey` | The project its tickets belong to. |
| `kind` | What reads it. Leave it out when the source's name is the kind, such as `github`. |
| `triagePlaybook` | The triage playbook that sorts its tickets. |
| `namespace` | Triage chooses among the task playbooks named `<namespace>:<name>`. |
| `repository` | The `repos` name its tickets run in, for a service whose tickets name no repository. |
| `setupPrompt` | What a session does to create the worktree of a ticket that has none, before a playbook that requires one. |

| Service | Kind | Needs |
|---|---|---|
| GitHub issues | `github`, built in | `gh` signed in, and a GitHub Projects board that holds the issues. Its keys are `repo`, `logins`, `project.owner`, `project.number`, and `assignedStatuses`, the board statuses in which an issue is the operator's. `requireAssignee: false` lets the status alone decide. |
| Zoho Desk | `zoho`, an included plugin that is off by default | The plugin turned on in Settings › Plugins. |

For a plugin's kind, read its keys from its Settings page or its README.

## Playbooks

`playbooks.<namespace>:<name>`, both lowercase letters, digits and hyphens:

| Key | Meaning |
|---|---|
| `projectKey` | The project it belongs to. |
| `kind` | `triage` for a triage playbook; left out for a task playbook. A triage playbook takes only `projectKey`, `kind`, `description` and `template`. |
| `description` | Which tickets it is for. Triage chooses by it. |
| `template` | The prompt. A line that starts with `/<skill>` runs the operator's skill. |
| `autoStart` | Whether it starts without the operator. |
| `requiresWorktree` | Whether a worktree is made first with the source's `setupPrompt`. |
| `harness` | `claude`, `codex` or `antigravity`; left out for the default one. |
| `reports` | What its session may report: `worktree`, `review` and `done`. |
| `approvalSends` | True when Approve publishes something, such as a push. |

Templates can use `{{ticket.ref}}`, `{{ticket.title}}`, `{{ticket.url}}`, `{{ticket.number}}`, `{{ticket.repo}}` and `{{ticket.context}}`, the ticket's text.

- **Approval:** To stop a skill before it publishes, end the template with an instruction to report `review` with a prompt that does the step. Approve sends that prompt.
- **Triage:** Triage runs in Claude Code or Codex, not in Antigravity. When the default harness is Antigravity and one of the others is signed in, set `triage.harness` to it. When neither is, leave out the triage playbook and the source's `triagePlaybook`; the operator then chooses the playbook of each of their tickets. A source that also offers unclaimed tickets, such as Zoho Desk, needs triage before one can be picked, so tell the operator to turn it on only once Claude Code or Codex is signed in.
