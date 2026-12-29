# Phones and other devices

Use Volant Code from your phone, tablet or another computer, to follow and answer your Claude Code, Codex and Antigravity sessions from anywhere. There is no app to install: it opens in the browser. Your agents keep running on your own computer, so leave that on. On Windows and macOS, also stay logged in, because [Volant Code stops when you log out](autostart-and-tray.md#on-macos). You can lock the screen.

To run Volant Code itself on more than one computer, see [Several computers](several-computers.md).

## Set up private access

Your devices reach your computer through [Tailscale](https://tailscale.com/), a private network of your own devices.

1. Install [Tailscale](https://tailscale.com/download) on your computer and on the device, and sign in to the same account on both.
2. On your computer, in Settings › This environment › Devices, choose **Set up Tailscale**. The first `npx volant-code@latest` also offers this when Tailscale is already signed in.

Only devices on your Tailscale network can reach the page, and each has to be paired.

If it does not finish:

- **It shows a link:** your Tailscale network has to allow Serve once. Open the link, approve it, and choose **Set up Tailscale** again.
- **On Linux, only an administrator may change it:** run `sudo tailscale set --operator=$USER` once, then try again.
- **Tailscale already serves something else:** Volant Code leaves that as it is. Stop serving it at that address first.

### Set it up by hand

Turn on **Tailscale** on the same page and select **Save**. Then, in a terminal on your computer, run:

```bash
tailscale serve --bg 47616
```

On a Mac with only the Tailscale app, `tailscale` is not found; run this instead:

```bash
TAILSCALE_BE_CLI=1 /Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg 47616
```

If you changed Volant Code's port (`web.port`), use that number instead.

Do not use Tailscale Funnel, which puts the address on the public internet.

## Pair a device

1. On your computer, in Settings › This environment › Devices, choose **Pair a device…**.
2. Scan the QR code with your phone. On a device without a camera, open the address shown and type the code.

Each code works once, for a few minutes. Choose **New code** for another.

## Turn off or remove a device

The Devices page lists each device, with where it signs in from and when it was last used.

- To stop a device for now, turn off its switch.
- To remove a lost or old device, choose **Sign out**. It has to be paired again to get back in.
- To tell devices apart, choose **Rename**.

## If a device is refused

Under Advanced on the same page:

- **Allowed logins** lets in devices that use another Tailscale account.
- **Allowed hosts** adds other addresses that you open Volant Code at.
