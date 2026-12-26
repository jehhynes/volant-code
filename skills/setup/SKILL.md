---
name: setup
description: Connect the operator's existing tickets, repositories and skills to Volant Code. Use only when the first message of a Volant Code session names this file.
---

# Connect the operator's process

Connect the process the operator already has to one Volant Code project.

## Standing rules

- Represent the operator's process as they describe it, without proposing changes to it.
- Recommend one answer to each question and give its reason in one sentence.
- Apply the operator's answer when it differs from the recommendation.
- Before the operator approves the setup, write only the settings draft and the proposal.
- Leave the operator's skills, repositories and tickets unchanged.
- Direct the operator to enter keys and passwords only in Settings or in the service's own sign-in command.
- Ask with question cards.
- Say "triage", "source" or "playbook" to the operator only with a short explanation at its first use.

## Commands

Run these with the program your report command runs, such as `node "<folder>/server.js" settings check <file>`:

| Command | Result |
|---|---|
| `settings read <file>` | Writes the current settings.json to a new file, the draft, and prints its `version`. |
| `settings check <file>` | Prints each error and warning of a draft. |
| `settings save <file> --version <version>` | Saves the draft, or refuses when it has an error or settings.json changed since that version. |
| `source check <name> <file>` | Lists the tickets a source of the draft reads now, as `assigned`, `pool` or `other`, and changes nothing. |

Write the draft and the proposal in a new folder of the system's temporary folder.

## Follow the chosen mode

The first message names the mode. Change the mode when the operator asks.

| Mode | Before the first question | During the interview |
|---|---|---|
| Suggest a setup for me | Before the first check, write one sentence that states what you will check. Check the items under [Checks](#checks), then list what you checked and found. | Ask the operator to confirm what a check answered, and ask only for what remains. |
| Walk me through each step | Check nothing. | Explain each topic in one sentence, then ask about it. Ask for permission before each check under [Checks](#checks); running `settings check` on your own draft needs none. |

### Checks

- `gh` sign-in, and the GitHub project boards it can read
- git checkouts in the folders where the operator keeps repositories
- names of the skills in the operator's and the repositories' skill folders
- the sources and playbooks already set up: run `settings read`, which starts the draft, and keep the version it prints
- the content of a skill the operator chose for tickets, and of no other skill

## Interview the operator

When a check found sources or playbooks, list them and ask what the operator wants to add or change.

1. **Tickets:** Ask which service holds their tickets and which assignee, status or board makes a ticket theirs.
2. **Source kind:** Find what reads that service: a built-in source, a plugin already loaded, an included plugin or a plugin of the [plugin index](https://github.com/jehhynes/volant-plugin-index). The [settings reference](settings.md#sources) lists the built-in and included ones.
   - For an included plugin that is off or a plugin of the index, direct the operator to turn it on or install it in Settings › Plugins, and state that this change takes effect immediately.
   - For a service with none of these, leave the source out of the settings draft.
3. **Project:** Ask for the project's name and its repositories. When the operator describes several processes, set up the main one and state that Settings adds the others.
4. **Skills and prompts:** Ask which skills or prompts they use on tickets and which kind of ticket each handles.
5. **Worktrees:** Ask how they create a branch or worktree for a ticket.
6. **Approval:** Ask where they want to approve work before it continues. Name each skill you read that pushes, posts or opens a pull request without stopping.
7. **Harness:** When more than one harness is signed in, ask which one runs each kind of work.

## Propose the setup

1. Read the [settings reference](settings.md).
2. When no check started the draft, run `settings read` to start it and keep the version it prints. In Walk me through each step, ask for permission first.
3. Complete the draft. Keep every value the operator did not ask to change, and add what is missing of:
   - the project, reusing one that settings.json already holds, with the operator's name for it
   - each repository, linked to the project
   - one task playbook for each chosen skill or prompt, with a description of the tickets it handles
   - one task playbook for every other ticket, which summarizes the ticket and asks the operator what to do
   - `autoStart: false` on each task playbook
   - an instruction to stop for approval in the prompt of each playbook whose skill does not stop where the operator wants to approve
   - the harness the operator chose for each kind of work, on its playbook
   - `requiresWorktree` on each playbook that needs a worktree, and the operator's way to create one as the source's `setupPrompt`
   - a triage playbook, unless Antigravity is the only harness signed in
   - the source, when its kind is loaded
4. Run `settings check` on the draft and correct each issue it reports.
5. When the draft adds or changes a source, run `source check` on the draft and ask whether the tickets it lists are the operator's. Correct the draft until they are.
6. Write the proposal as a one-page Markdown artifact that describes the setup without JSON.
7. Report `review` with the prompt `Apply this setup.` and the caption `Apply`.

## Apply the approved setup

1. Run `settings save` on the draft with the version you kept. When it reports that settings.json changed, run `settings read` into another file, add the approved changes to it, check it and save it with its version. Report `review` again when the setup differs from the approved one.
2. When the draft has a source that is off, direct the operator to turn it on with its icon above the work item list. Without a triage playbook, first follow [Triage](settings.md#playbooks) for a source that offers unclaimed tickets.
3. When the service has no plugin, ask whether to build one. When the operator agrees, run `session new` with `--title "Connect <service>"` and `--mode structured`, in your own folder. In its message, give:
   - the path of the [plugin skill](../plugin/SKILL.md), as the file to read and follow
   - the service, and which tickets are the operator's
   - the project, the triage playbook and the namespace of its task playbooks
4. Report `done`.
5. Reply with a summary that states:
   - what was set up
   - that triage sorts new tickets automatically, which uses the operator's harness, and that task sessions wait for Start; without a triage playbook, that the operator chooses the playbook of each ticket
   - that each playbook's page in Settings changes its Auto-start
   - at most one other feature that fits the operator's answers, such as opening Volant Code on their phone
