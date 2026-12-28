# Several computers

Run Volant Code on more than one computer, and see all their work on one page. Use this when one computer is not enough, or when some work needs a particular one, such as Windows.

Volant Code calls each computer an environment. The examples here use two, named `desktop` and `laptop`.

## What you need

- Volant Code on each computer: [Windows](install-windows.md), [Linux](install-linux.md) or [macOS](install-macos.md). Keep them at about the same version.
- [Private access](devices.md#set-up-private-access) set up on each, with the same Tailscale account.

From now on, open Volant Code at a computer's Tailscale address, such as `https://desktop.example.ts.net`, also on that computer itself. Settings › This environment › General shows it. The page at `127.0.0.1` cannot reach other computers.

## Pair two computers

You need to be at both computers.

1. On `desktop`, in Settings › This environment › Devices, choose **Pair an environment…**. It shows an address and a code, which works for a few minutes.
2. On `laptop`, open the same panel, type that address and code, and select **Pair**.

That pairs them in both directions. **End pairing** ends the pairing on both computers.

If you use the [browser extension](install-browser-extension.md), download the extension again after you pair two computers or end a pairing. A downloaded copy works only on the pages of the computers that were paired at the download.

Two switches let sessions on one computer send messages to sessions on the other, or start work there. Leave them off unless you want that.

## See every computer on your phone

Choose one computer whose page you open on your phone, here `desktop`. Then let the others trust its devices:

1. Pair `desktop` and `laptop`, as above.
2. On `laptop`, in Settings › This environment › Devices, turn on **Auto pairing** under Remote access and select **Save**.
3. [Pair your phone](devices.md#pair-a-device) with `desktop`, and open `desktop`'s address on it. It signs in to `laptop` by itself.

This lets in the devices of every computer that `laptop` is paired with.

- To shut a device out, turn it off in `desktop`'s Devices list. `laptop` follows in about an hour. If you also paired the device with `laptop` itself, turn it off there too.
- Without Auto pairing, add each computer on each device: open **More actions** (⋯) above the list, choose **Your environments…**, select **Add an environment…**, enter its address and a code from its **Pair a device…**, and select **Add**.

## Run one project on several computers

One computer manages the project. The managing computer checks the project's sources for new tickets, triages new tickets and runs the project's schedules. When **Auto-start** is on, the managing computer can also start work automatically. Every other computer runs only the work you start on that computer. If two computers managed the same project, both would pick up the same tickets.

To add a project from `desktop` to `laptop`:

1. On `laptop`, open the project picker in Settings and choose **New project…**.
2. Under **Join a project another environment runs**, select **Join** beside the project. This copies the project's sources, playbooks, schedules and repositories from `desktop`.
3. Enter the folder of each repository on `laptop`, then select **Save**.
4. On `laptop`, open the project's **General** page. If **Managing environment** says **Not set on desktop**, select **Set on every environment**, then **Change**.
5. On `laptop`, sign in to the services the sources use, such as GitHub with `gh`.

**Join** copies the settings once. If you later change a setting on `desktop`, the setting on `laptop` stays the same. To copy settings that are still missing from `laptop`, open the project's **General** page on `laptop`, select **Copy settings from desktop**. Enter the folder of each repository the page adds, then select **Save**. Settings already on `laptop` stay the same.

If another project on `laptop` already uses the name of a source, playbook, schedule or repository, that entry is not copied, and the page lists the entry. Paths to programs and files, such as **gh path**, are never copied.

### Change which computer manages a project

1. Open Volant Code on any computer that runs the project. Use that computer's own browser, not a paired device.
2. Open the project's **General** page in Settings.
3. Under **Managing environment**, choose the new managing computer.
4. If the confirmation says that the page cannot reach a computer, make sure Volant Code is stopped on that computer. A computer that still runs Volant Code could keep managing the project.
5. Select **Change**. Volant Code tries to update every computer that runs the project and that the page can reach. If an update fails, the confirmation names the computer.
6. On the new managing computer, make sure the project's sources are turned on.
7. On the new managing computer, check the **Not started** list for work items whose tickets the old managing computer is already working on. Volant Code turns **Auto-start** off on the new managing computer, so that no work item starts automatically while you check. After checking, turn the project's **Auto-start** on if you want work to start automatically.

If a computer was off during the change, that computer keeps the old setting. When the computer is back on, the bell shows a notice if the computers have different managing computers set. Open the project's **General** page and select **Set on every environment**, then **Change**.

## See which build each computer runs

Open **More actions** (⋯) above the list and choose **Your environments…**. Each connected computer shows its version and when that version was built, such as `1.2.0 · Dec 20, 8:45 AM`. One [built from source](build-from-source.md) shows its commit and the commit's time instead. If the build had uncommitted changes, the commit is unknown and the build's own ID shows. Times are in the time zone of the device you are looking at.

## Choose where work runs

**Start** uses the computer that last worked on the ticket, if it can take it again, and otherwise the manager. The **Environment** choice shows which computer that is. In the row's menu, **Start** names the computer if it is not the one whose row you see, as in **Start in laptop**.

To choose yourself, use the **Environment** choice in the message box before you start. It is there for tickets and for new sessions. A work item starts the same way on every computer: with the playbook that triage chose and any files you attach. The playbook fills in the prompt and the model, and you can change both. The computer needs a playbook with the same name. A computer that cannot take the ticket says why.

Work stays on the computer it started on. Work that starts by itself runs on the manager. When a ticket comes back after being worked on another computer, its new work item waits for you to press Start.

## What stays separate

- **Work:** conversations and history stay on the computer that ran them.
- **Settings:** each computer has its own. While your page reaches several, the title says whose you are editing, such as "Settings · laptop".
- **Sign-ins:** sign in to your agents and sources on each computer.

## If a computer's work is missing

A line above the list says which computer is not shown. Select **Why?** for the reason:

| Reason | What to do |
|---|---|
| Not reachable | Check that the computer is on and runs Volant Code. |
| Not signed in | In **Your environments…**, select **Sign in…** and enter a new code from that computer's **Pair a device…**. |
| Turned off | On that computer, turn this device on in Settings › Devices. |
| Newer version or Older version | Update the computer that the notice names. |

Its agents keep working meanwhile.

If a computer says "Not paired with desktop", it runs a project that `desktop` manages. Choose **Pair…** to pair them.
