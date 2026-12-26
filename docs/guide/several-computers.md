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

That pairs them in both directions. **Forget** ends it, on both.

Two switches let sessions on one computer send messages to sessions on the other, or start work there. Leave them off unless you want that.

## See every computer on your phone

Choose one computer whose page you open on your phone, here `desktop`. Then let the others trust its devices:

1. Pair `desktop` and `laptop`, as above.
2. On `laptop`, in Settings › This environment › Devices, turn on **Auto pairing** under Remote access and select **Save**.
3. [Pair your phone](devices.md#pair-a-device) with `desktop`, and open `desktop`'s address on it. It signs in to `laptop` by itself.

This lets in the devices of every computer that `laptop` is paired with.

- To shut a device out, turn it off in `desktop`'s Devices list. `laptop` follows in about an hour. If you also paired the device with `laptop` itself, turn it off there too.
- Without Auto pairing, add each computer on each device: open **More actions** (⋯) above the list, choose **Environments…**, enter its address and a code from its **Pair a device…**, and select **Add**.

## Run one project on several computers

One computer manages the project: it checks the sources, triages new tickets, runs the schedules and starts work by itself. The others run what you start on them.

To add a project from `desktop` to `laptop`:

1. On `desktop`, open the project's General page in Settings. If Managing environment says "not named", select **Use this environment**, then **Save**.
2. On `laptop`, open the project picker in Settings and choose **New project…**.
3. Under "Join a project another environment runs", select **Join** beside the project.
4. Add what joining does not copy: the project's repositories, with their folders on `laptop`; its playbooks; and its sources, with the same names and kinds as on `desktop`.
5. Sign in to what the sources need on `laptop`, such as `gh` for GitHub.
6. Select **Save**.

To make another computer the manager, open the project's General page there and select **Use this environment**, then **Save**. Then, on every other computer that runs the project, change the project's `managedBy` in `settings.json` to match. Until they agree, the bell says so.

## Choose where work runs

**Start** uses the computer that last worked on the ticket, if it can take it again, and otherwise the manager. If that is not the computer whose row you see, the button names it, as in **Start in laptop**.

To choose yourself, use the **Environment** choice in the message box before you start. It is there for tickets and for new sessions. A computer that cannot take the ticket says why.

Work stays on the computer it started on. Work that starts by itself runs on the manager. A ticket that comes back after being worked on another computer waits for you to press Start.

## What stays separate

- **Work:** conversations and history stay on the computer that ran them.
- **Settings:** each computer has its own. While your page reaches several, the title says whose you are editing, such as "Settings · laptop".
- **Sign-ins:** sign in to your agents and sources on each computer.

## If a computer's work is missing

A line above the list says which computer is not shown. Select **Why?** for the reason:

| Reason | What to do |
|---|---|
| Not reachable | Check that the computer is on and runs Volant Code. |
| Not signed in | Add it again with a new code. |
| Turned off | On that computer, turn this device on in Settings › Devices. |
| Runs a newer or older Volant Code | Update the computer that the notice names. |

Its agents keep working meanwhile.

If a computer says "Not paired with desktop", it runs a project that `desktop` manages. Choose **Pair…** to pair them.
