# Several computers

Run Volant on more than one computer, and see all their work on one page. Use this when one computer is not enough, or when some work needs a particular computer, such as one that runs Windows.

Volant calls each computer an environment. The examples here use two, named `desktop` and `laptop`.

## What you need

- Volant on each computer: [Windows](install-windows.md), [Linux](install-linux.md) or [macOS](install-macos.md). Install about the same version of Volant on each computer.
- [Private access](devices.md#set-up-private-access) set up on each computer, with the same Tailscale account.

From now on, open Volant at a computer's Tailscale address, such as `https://desktop.example.ts.net`, also on that computer itself. Settings › This environment › General shows the address. The page at `127.0.0.1` cannot reach other computers.

## Pair two computers

You need to be at both computers.

1. On `desktop`, in Settings › This environment › Devices, press **Pair an environment…**. The page shows an address and a code. The code works for a few minutes.
2. On `laptop`, in Settings › This environment › Devices, press **Pair an environment…**. Type the address and code from `desktop`, and press **Pair**.

This pairs the computers in both directions. **End pairing** ends the pairing on both computers.

If you use the [browser extension](install-browser-extension.md), download the extension again after you pair two computers or end a pairing. A downloaded copy works only on the pages of the computers that were paired at the download.

Two switches let sessions on one computer send messages to sessions on the other computer, or start work on the other computer. Leave both switches off unless you want sessions on the other computer to message sessions on this computer, or to start work on this computer.

## See every computer on your phone

Choose one computer whose page you open on your phone, here `desktop`. Then set up the other computers to accept `desktop`'s devices:

1. Pair `desktop` and `laptop`, as above.
2. On `laptop`, in Settings › This environment › Devices, turn on **Auto pairing** under **Remote access** and press **Save**.
3. [Pair your phone](devices.md#pair-a-device) with `desktop`, and open `desktop`'s address on the phone. The phone signs in to `laptop` automatically.

With **Auto pairing** on, `laptop` accepts the devices of every computer that `laptop` is paired with.

- To stop a device from using both computers, turn the device off in `desktop`'s **Devices** list. The device is also turned off on `laptop` within about an hour. If you also paired the device with `laptop` directly, turn the device off in `laptop`'s **Devices** list too.
- Without **Auto pairing**, add each computer on each device: open **More actions** (⋯) above the list, select **Your environments…**, press **Add an environment…**, enter the computer's address and a code from **Pair a device…** on that computer, and press **Add**.

## Run one project on several computers

One computer manages the project. The managing computer checks the project's sources for new tickets, triages new tickets and runs the project's schedules. When **Auto-start** is on, the managing computer can also start work automatically. Every other computer runs only the work you start on that computer. If two computers managed the same project, both would pick up the same tickets.

To add a project from `desktop` to `laptop`:

1. On `laptop`, open the project picker in Settings and select **New project…**.
2. Under **Join a project another environment runs**, press **Join** beside the project. This copies the project's sources, playbooks, schedules and repositories from `desktop`.
3. Enter the folder of each repository on `laptop`, then press **Save**.
4. On `laptop`, open the project's **General** page. If **Managing environment** says **Not set on desktop**, press **Set on every environment**, then **Change**.
5. On `laptop`, sign in to the services the sources use, such as GitHub with `gh`.

**Join** copies the settings once. If you later change a setting on `desktop`, the setting on `laptop` stays the same. To copy settings that are still missing from `laptop`, open the project's **General** page on `laptop` and press **Copy settings from desktop**. Enter the folder of each repository the page adds, then press **Save**. Settings already on `laptop` stay the same.

If another project on `laptop` already uses the name of a source, playbook, schedule or repository, that entry is not copied, and the page lists the entry. Paths to programs and files, such as **gh path**, are never copied.

### Change which computer manages a project

1. Open Volant on any computer that runs the project. Use that computer's own browser, not a paired device.
2. Open the project's **General** page in Settings.
3. Under **Managing environment**, select the new managing computer.
4. If the confirmation says that the page cannot reach a computer, make sure Volant is stopped on that computer. A computer that still runs Volant could keep managing the project.
5. Press **Change**. Volant tries to update every computer that runs the project and that the page can reach. If an update fails, the confirmation names the computer.
6. On the new managing computer, make sure the project's sources are turned on.
7. On the new managing computer, check the **Not started** list for work items whose tickets the old managing computer is already working on. Volant turns **Auto-start** off on the new managing computer, so that Volant starts no work item automatically while you check. After checking, turn the project's **Auto-start** on if you want work to start automatically.

If a computer was off during the change, that computer keeps the old setting. When the computer is back on, the bell shows a notice if the computers have different managing computers set. Open the project's **General** page and press **Set on every environment**, then **Change**.

## See which build each computer runs

Open **More actions** (⋯) above the list and select **Your environments…**. Each connected computer shows its version and when that version was built, such as `1.2.0 · Dec 20, 8:45 AM`. A computer whose Volant was [built from source](build-from-source.md) shows the commit and the commit's time instead. If the build had uncommitted changes, the commit is unknown and the build's own ID shows. Times are in the time zone of the device you are looking at.

## Choose where work runs

**Start** starts the work on the computer that last worked on the ticket. If that computer cannot work on the ticket now, **Start** uses the managing computer. The **Environment** choice shows which computer that is. In the row's menu, **Start** names the computer if it is not the one whose row you see, as in **Start in laptop**.

To choose the computer yourself, use the **Environment** choice in the message box before you start. The choice shows for tickets and for new sessions. Volant starts a work item the same way on every computer: with the playbook that the triage model chose and any files you attach. The playbook fills in the prompt and the model, and you can change both. The computer needs a playbook with the same name. If a computer cannot start work on the ticket, the **Environment** choice shows the reason.

A work item stays on the computer where the work started. The managing computer runs the work that Volant starts automatically. When a ticket is assigned to you again after another computer worked on the ticket, Volant does not start the new work item automatically. Press **Start** to start the work.

## What stays separate

- **Work:** conversations and history stay on the computer that ran them.
- **Settings:** each computer has its own settings. While your page reaches several computers, the title shows whose settings you are editing, such as "Settings · laptop".
- **Sign-ins:** sign in to your agents and sources on each computer.

## If a computer's work is missing

A line above the list shows which computer is not shown. Press **Why?** for the reason:

| Reason | What to do |
|---|---|
| Not reachable | Check that the computer is on and runs Volant. |
| Not signed in | In **Your environments…**, press **Sign in…** and enter a new code from that computer's **Pair a device…**. |
| Turned off | On that computer, turn this device on in Settings › Devices. |
| Newer version | Update Volant on the computer whose page you have open. |
| Older version | Update Volant on the other computer. |

If the missing computer is on, its agents keep working.

If a computer shows "Not paired with desktop", that computer runs a project that `desktop` manages. To pair the two computers, press **Pair…**.
