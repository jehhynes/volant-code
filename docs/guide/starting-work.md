# Starting and scheduling work

Work can start when you press Start, by itself when a ticket arrives, or on a schedule.

## Start something of your own

Press **+** above the list, choose the folder, describe the task and press **Start**, the arrow in the message box.

Volant Code does not keep a to-do list. To save work for later, make a ticket for it in your issue tracker.

## Start a work item

A work item waits in Not started, with the [playbook](playbooks.md) that triage chose for its ticket.

- Press **Start** in the row to begin at once.
- To read or edit the prompt first, or to use another playbook, agent or model this once, select the row, then press **Start** there. In a narrow window that opens on the ticket's website, select the **Agent** tab to see the prompt.

Only so many sessions run at once: 2, unless you change **Session concurrency** in Settings › Sessions. The others wait in line, and each row says what it waits for. While one waits, **Change start…** in its menu changes how it will run.

## Let work start by itself

Work starts by itself only when all three of these are on:

- **Auto-start** in Settings › Sessions, for this computer. On by default.
- **Auto-start** on the project's General page in Settings, for this computer. On by default. A change applies at once, without **Save**.
- **Auto-start** on the playbook. Off by default.

To pause it for a while, use the auto-start switch above the list. It turns the project setting off, or on again, for every project that the list shows. New work then waits in Not started; work already in line still runs.

## Schedules

A schedule runs a playbook at set times, such as a weekly cleanup.

1. In Settings, choose the project, then **New schedule** under Schedules. Give it a name and select **Create**.
2. Choose its **Playbook** and **Repository**. The playbook cannot be one that needs a worktree.
3. Under **Runs**, choose Every day, Every week or Every month, and set the day and time. A schedule without a period does not run.
4. Select **Save**.

The run starts by itself if the three switches above are on; otherwise it waits for you in Not started.

- If your computer was off at the time, it runs once when Volant Code starts again.
- If the last run is still open, the next one is skipped.
- In a month without the chosen day, it runs on the month's last day.

In settings.json, a schedule is an entry under `schedules`; see the [example](playbooks.md#playbooks-in-settingsjson).
