# Conversations and tabs

Open a work item to see its conversation with the agent: Claude Code, Codex or Antigravity. Everything the agent made is in tabs beside the conversation.

## Send a message

- Type in the message box and press **Send**, or Enter. You can send a message while the agent works. The agent reads the message at the next opportunity.
- To add files, use the paper clip, paste them, or drop them on the page.
- To speak instead, use the mic. See [Dictation](dictation.md).
- To interrupt the agent, empty the box and press **Stop**. While the agent works, **Stop** shows in place of **Send**. The session stays open, so you can tell the agent what to do instead.

If a session has ended but the message box still takes a message, Volant resumes the session when you send the message, with the earlier conversation.

To read further back, select **Show earlier messages** at the top. Volant Code keeps the newest messages of each session and reads older ones from the agent's own record, so a very long conversation can take a few seconds.

An agent can delete its own record of a conversation. Claude Code does so 30 days after a session's last use, unless you set `cleanupPeriodDays` in its settings. The session then cannot continue, and the page shows a notice with only Volant Code's own notes and the messages that the agent never received.

## Use a slash command

Type `/` in a session's message box to list the session's commands. Select a command, add what the command needs, and send the message.

To add your own commands, for example commands that you do not want in a team's repository:

1. Make a folder with a file for each command, such as `fix-bug.md` or `fix-bug/SKILL.md`. Name each file in lowercase letters, digits and hyphens, and write in the file what the agent should do. The list shows the file's `description`, or its first heading.
2. In Settings, enter the folder's full path as **Command folder**: in **Repositories** for one repository, or on the project's **General** page for the whole project.
3. Press **Save**.

When you select your command, Volant adds a line with the file to your message, below the command, and the agent reads that file. If an agent's own command has the same name as your command, the list shows only the agent's command. If a repository and the project have a command with the same name, the list shows only the repository's command. Select the command in the list: if you only type the command, your message does not include the file.

## Artifacts

When an agent makes something for you to look at, such as a plan, a report or a mockup, the artifact opens as a tab. To find an older artifact, press **More** at the end of the tabs.

## Tabs

Right-click a tab, or press and hold the tab on a touch screen, for its menu:

- **Close**, **Close others**, **Close to the right** and **Close all** close tabs that have a close mark. Changes and Files stay open. An artifact's tab closes on all your devices, and **More** still lists the artifact.
- **Open in new window** shows only that tab, in a window of its own that updates as the agent works. Put the window beside the page or on another screen. The window stays open when you close the tab on the page. For a link, the window shows the website. The button of the same name above an artifact or a file opens the same window.
- **Open in browser** opens a link's page in a normal browser tab.
- **Copy path** or **Copy link** copies the file's full path or the link.

With a mouse, a middle click also closes a tab.

## History

History shows everything that happened to the ticket and its work items: when each work item started, what the agents reported, and what you approved. To open History, use **More**, or the row's menu in the list.

## Plugin tabs

A plugin can add a tab to work items, such as one that shows figures from another tool for the ticket. While the plugin is on, the plugin's tab shows on the work items that the plugin selects. To remove the tab, turn the plugin off in Settings › Plugins.

## Console

A terminal session has a Console: the agent's own terminal, live. Use the Console for anything the page does not offer, such as an agent's own commands. If the Console tab is closed, open the tab from **More**. Closing the tab does not end the session.
