# The work list

The list shows the work items that match your filters, grouped by what they need from you. Look at the top first: the work that needs you is there.

## What the groups mean

| Group | What it means for you |
|---|---|
| Ready for review | The agent asked for a review, or stopped without saying how the work ended. The work item stays here while the agent works on your reply. Look at the work, then approve it, reply or mark it done. |
| Blocked on you | An agent asks a question, needs a permission, failed, or stopped without the **Review** or **Done** report that its [playbook](playbooks.md) offers. The agent does not continue until you act. |
| In progress | An agent is working, or is waiting for something that the agent started, such as a CI run. A conversation that you started also stays here between turns, until you mark it done. |
| Not started | The work has not started. You must press **Start**, triage is not finished or failed, or a limit is reached. The row shows the reason. If triage failed, press **Retry**. |
| Snoozed | You snoozed the ticket. |
| Done | The work is finished. |

An amber dot on a row's agent icon means that you have a question to answer. Press the dot to open the question.

## Find work in the list

Press the filter button above the list. The panel has these filters:

- **The search box** finds work by title, ticket number, pull request, playbook or branch.
- **Time range** sets how far back the list shows finished work. Work that is not finished always shows. The end of the list shows how far back Volant has loaded finished work. To load older work, press **Show more** at the end of the list.
- **Projects and sources** sets which projects to show, and which sources of each, such as GitHub or Ad-hoc. A dash means that only some of a project's sources are shown. Press the dash to show every source. Press a fully checked project to hide the project. With one project, the filter is named **Sources**, and the filter appears when your work comes from more than one source.

Each choice applies at once. On a phone, press **Show … work items** to close the filters.

While a filter applies, a line above the list shows the filter, such as **"refund" · Last month · Acme › GitHub · Home lab**. Press the line to change the filters, or its **×** to show everything again. An amber dot on the filter button means that a work item in a hidden project or source needs your attention.

Your sources, projects and time range stay on this device until you change them. The search text stays when you close the filters. The search text clears when you reload the page, press a group's icon on the icon strip, or press F8 to go to work that the search hides.

## Set work aside, or keep it at hand

Open a row's menu, or the menu in the work item's header:

- **Snooze…** snoozes the work item's ticket until a time you set. Until that time, Volant shows the ticket under **Snoozed**, does not start work on it and sends no alerts about it. To end the snooze early, select **Unsnooze**.
- **Pin…** keeps the work item at the top of the list and on the icon strip. You can pin five work items.
- **Customize…** gives the work item a name, an icon and a color of your own.
- **Add comment…** adds a note for yourself.

None of these changes the original issue or ticket in its source.

## Get an alert when you are needed

Press the bell above the list. Under **This device**, turn each kind of alert on or off for the device:

- **In-app alerts** shows a card on the page. On by default.
- **Alert sound** plays a chime, except while you dictate on the page. On by default.
- **Notifications** shows a system notification, also while you look at something else. Off by default; the browser asks for permission when you turn it on.

Volant has to be open on the device, in a browser or as an installed app. You get no alert for the conversation you are looking at.
