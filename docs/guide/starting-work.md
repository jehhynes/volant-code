# Starting and scheduling work

You can start work yourself. Volant can also start work automatically, when a ticket is assigned to you or at a scheduled time.

## Start something of your own

Press **+** above the list, select the folder, describe the task and press **Start**, the arrow in the message box.

Volant does not keep a to-do list. To save work for later, make a ticket for it in your issue tracker.

## Start a work item

A new work item is in **Not started**, with the [playbook](playbooks.md) that the triage model chose for the ticket.

- Press **Start** in the row to start the work. If the button ends in **…**, it opens the draft first.
- To read or edit the prompt first, or to use another playbook, agent or model this time only, select the row, then press **Start** in the message box. In a narrow window that opens on the ticket's website, select the **Agent** tab to see the prompt.

**Session concurrency** in Settings › Sessions sets how many session slots there are. Volant starts queued work only when a slot is free. The default is 2. A playbook's own limit or a usage limit can also keep a work item queued, and each row shows the reason. When you approve a review, Volant continues the work even at the limit. To change how a queued work item will run, select **Change start…** in the row's menu.

## Start work automatically

Volant starts work automatically only when all three of these settings are on:

- **Auto-start** in Settings › Sessions, for this computer. On by default.
- **Auto-start** on the project's **General** page in Settings, for this computer. On by default. A change applies at once, without **Save**.
- **Auto-start** on the playbook. Off by default.

To pause automatic starts, turn off the **Auto-start** switch above the list. The switch changes the project setting for every project that the list shows. While the setting is off, new work items stay in **Not started**. Volant still starts the work items that are already queued.

## Schedules

With a schedule, Volant creates a work item with a playbook at set times, such as for a weekly cleanup.

1. In Settings, select the project, then **New schedule** under **Schedules**. Type a name for the schedule and press **Create**.
2. Select the **Playbook** and the **Repository**. Select a playbook that does not need a worktree.
3. Under **Runs**, select **Every day**, **Every week** or **Every month**, and set the day and time. Without a period, Volant creates no work items for the schedule.
4. Press **Save**.

At the set time, Volant creates a work item. If the three switches above are on, Volant also starts the work. Otherwise, the work item stays in **Not started** until you press **Start**.

- If Volant was not running at the set time, it creates one work item after it starts again. It creates none if the period, day or time of the schedule changed, or if an earlier work item for the schedule is still open.
- If an earlier work item for the schedule is still open, Volant does not create another work item.
- In a month without the selected day, Volant uses the month's last day.

In settings.json, a schedule is an entry under `schedules`; see the [example](playbooks.md#playbooks-in-settingsjson).
