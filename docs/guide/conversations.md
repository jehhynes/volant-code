# Conversations and tabs

Open a work item to see its conversation with the agent: Claude Code, Codex or Antigravity. Everything the agent made is in tabs beside it.

## Send a message

- Type in the message box and press **Send**, or Enter. You can send while the agent works; it reads your message when it can.
- To add files, use the paper clip, paste them, or drop them on the page.
- To speak instead, use the mic. See [Dictation](dictation.md).
- To interrupt the agent, empty the box and press **Stop**, which takes Send's place while the agent works. The session stays, so you can tell it what to do instead.

A message to a session that has ended starts it again where it left off.

## Use a slash command

Type `/` in a session's message box to list its commands, choose one, add what it needs, and send it.

To add your own, for example ones you do not want in a team's repository:

1. Make a folder with a file for each command, such as `fix-bug.md` or `fix-bug/SKILL.md`. Name it in lowercase letters, digits and hyphens, and write in it what the agent should do. The list shows the file's `description`, or its first heading.
2. In Settings, enter the folder's full path as **Command folder**: in **Repositories** for one repository, or on the project's **General** page for the whole project.
3. Select **Save**.

Choosing your command adds a line with the file to your message, below the command, and the agent reads that file. An agent's own command of the same name is listed instead of yours, and a repository's instead of its project's. Choose the command from the list, because one you only type names no file.

## Artifacts

When an agent makes something for you to look at, such as a plan, a report or a mockup, it opens as a tab. To find an older one, open **More** at the end of the tabs.

## History

History shows everything that happened to the ticket and its work items: when each work item started, what the agents reported, and what you approved. Open it from **More**, or from the row's menu in the list.

## Plugin tabs

A plugin can add a tab to work items, such as one that shows figures from another tool for the ticket. Its tab shows beside the others on the work items the plugin chooses, while the plugin is on; turn the plugin off in Settings › Plugins to remove it.

## Console

A terminal session has a Console: the agent's own terminal, live. Use it for anything the page does not offer, such as an agent's own commands. If its tab is closed, open it from **More**. Closing the tab does not end the session.
